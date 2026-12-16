import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { db, invalidateDbCache } from '../server/db.ts';
import {
  compileTranscriptToPlatforms,
  detectVideoPlatform,
  extractVideoUrlFromInput,
  parseSubtitleToPlainText,
} from '../server/services/videoTranscriptEngine.ts';

describe('Video URL -> Transcript -> Multi-Platform Pipeline Invariants', () => {
  let tmpData: string;
  let tmpSkills: string;
  let prevData: string | undefined;
  let prevSkills: string | undefined;

  beforeEach(() => {
    prevData = process.env.WORKBENCH_DATA_DIR;
    prevSkills = process.env.WORKBENCH_SKILLS_DIR;
    tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-vtr-data-'));
    tmpSkills = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-vtr-skills-'));
    process.env.WORKBENCH_DATA_DIR = tmpData;
    process.env.WORKBENCH_SKILLS_DIR = tmpSkills;
    invalidateDbCache();

    for (const s of ['taste-filter', 'write-like-me', 'viral-playbook']) {
      const srcDir = path.resolve(process.cwd(), '.agents/skills', s);
      const dstDir = path.join(tmpSkills, s);
      fs.mkdirSync(dstDir, { recursive: true });
      for (const f of ['rules.json', 'SKILL.md']) {
        fs.copyFileSync(path.join(srcDir, f), path.join(dstDir, f));
      }
    }
  });

  afterEach(() => {
    if (prevData === undefined) delete process.env.WORKBENCH_DATA_DIR;
    else process.env.WORKBENCH_DATA_DIR = prevData;
    if (prevSkills === undefined) delete process.env.WORKBENCH_SKILLS_DIR;
    else process.env.WORKBENCH_SKILLS_DIR = prevSkills;
    invalidateDbCache();
    try { fs.rmSync(tmpData, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(tmpSkills, { recursive: true, force: true }); } catch {}
  });

  it('extractVideoUrlFromInput cleanly extracts URLs from mobile share texts and blocks private/loopback SSRF URLs', () => {
    const cases: Array<[string, string, string]> = [
      ['4.82 复制打开抖音，看看【出海实战】的作品 https://v.douyin.com/iY8abc123/ 复制此链接', 'https://v.douyin.com/iY8abc123/', 'douyin'],
      ['【太强了】 https://b23.tv/BV1xx411c7mD 快来看！', 'https://b23.tv/BV1xx411c7mD', 'bilibili'],
      ['Watch this https://youtu.be/dQw4w9WgXcQ?t=10.', 'https://youtu.be/dQw4w9WgXcQ?t=10', 'youtube'],
      ['小红书分享 http://xhslink.com/a/abc123）', 'http://xhslink.com/a/abc123', 'xiaohongshu'],
      ['Check https://x.com/Passenger0522/status/2129794955942170838', 'https://x.com/Passenger0522/status/2129794955942170838', 'x'],
    ];
    for (const [raw, expectedUrl, expectedPlatform] of cases) {
      const res = extractVideoUrlFromInput(raw);
      expect(res.url).toBe(expectedUrl);
      expect(res.platform).toBe(expectedPlatform);
    }

    // SSRF guard
    expect(extractVideoUrlFromInput('http://127.0.0.1:3001/api/settings').url).toBeNull();
    expect(extractVideoUrlFromInput('http://localhost:5173/').url).toBeNull();
    expect(extractVideoUrlFromInput('http://192.168.1.1/video.mp4').url).toBeNull();
    expect(extractVideoUrlFromInput('没有链接的纯文本').url).toBeNull();

    // Property: never throws on arbitrary input
    fc.assert(
      fc.property(fc.string(), (s) => {
        const out = extractVideoUrlFromInput(s);
        expect(typeof out.platform).toBe('string');
        if (out.url) expect(detectVideoPlatform(out.url)).toBe(out.platform);
      }),
      { numRuns: 100 }
    );
  });

  it('parseSubtitleToPlainText strips VTT/SRT timestamps, HTML tags, and rolling duplicates', () => {
    const vtt = [
      'WEBVTT',
      'Kind: captions',
      'Language: zh-Hans',
      '',
      '00:00:01.000 --> 00:00:04.000',
      '<c>今天分享一个一人公司自动化工作流</c>',
      '',
      '00:00:04.000 --> 00:00:07.000',
      '今天分享一个一人公司自动化工作流',
      '每天只需要五分钟就能搞定全平台选题',
      '',
      '00:00:07.000 --> 00:00:10.000',
      '每天只需要五分钟就能搞定全平台选题',
    ].join('\n');

    const plain = parseSubtitleToPlainText(vtt);
    expect(plain).toBe('今天分享一个一人公司自动化工作流\n每天只需要五分钟就能搞定全平台选题');
    expect(plain).not.toContain('-->');
    expect(plain).not.toContain('<c>');
  });

  it('compileTranscriptToPlatforms persists a project and compiles all gated multi-platform variants cleanly', async () => {
    const sampleTranscript = [
      '今天聊一个很多人做 AI 自动化最容易踩的坑，花了一堆 API 钱却没跑出正反馈',
      '其实核心就两步，先把 Claude 和 DeepSeek 按任务复杂度分层，打杂清洗用 0.02 美元的小模型，架构攻坚再切大模型',
      '我在自己工作台跑通之后算力账单直接省了 90%，而且全流程零人工搬运，详情可以看 https://example.com/demo',
    ].join('\n\n');

    const { project, compiled } = await compileTranscriptToPlatforms({
      title: '一人公司 AI 算力省钱实操',
      transcript: sampleTranscript,
      url: 'https://youtu.be/demo1234567',
      author: '测试博主',
      userAngle: '按复杂度分层调度比盲目追新模型值钱得多',
      platforms: ['x', 'xiaohongshu', 'douyin'],
      useModel: false,
    });

    expect(project.id).toBeTruthy();
    expect(db.getProject(project.id)).toBeTruthy();
    expect(compiled.variantCount).toBe(3);
    expect(compiled.allGatesGreen).toBe(true);

    const xhs = compiled.variants.find(v => v.platform === 'xiaohongshu')!;
    expect(xhs.content).not.toContain('https://');
    expect(xhs.content).not.toMatch(/\bClaude\b|\bDeepSeek\b/i);
    expect(xhs.guardReport.passedBlacklist).toBe(true);
    expect(xhs.maitianValidation.valid).toBe(true);
  });
});
