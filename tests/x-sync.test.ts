import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { db, invalidateDbCache } from '../server/db.ts';
import {
  extractTweetIdFromUrl,
  getXSyncState,
  isHighValueVoiceExemplar,
  normalizeXHandle,
  parseExternalTweetsFromText,
  reconcileExternalXTweets,
  saveXSyncState,
  type ExternalXTweet,
} from '../server/services/xSyncEngine.ts';
import { getEvolutionProposals, promoteExemplarDirect, removeGoldenExemplar } from '../server/services/evolveEngine.ts';
import { isSafePublicHttpUrl } from '../server/services/intelEngine.ts';
import { loadVoiceRules } from '../server/services/skillRuntime.ts';

describe('External X Auto-Sync Engine Properties & Invariants', () => {
  let tmpData: string;
  let tmpSkills: string;
  let prevData: string | undefined;
  let prevSkills: string | undefined;

  beforeEach(() => {
    prevData = process.env.WORKBENCH_DATA_DIR;
    prevSkills = process.env.WORKBENCH_SKILLS_DIR;
    tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-xsync-data-'));
    tmpSkills = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-xsync-skills-'));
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

  it('Property: normalizeXHandle always outputs clean alphanumeric/underscore handle without @ or URL prefix', () => {
    const handleArb = fc.stringMatching(/^[a-zA-Z0-9_]{1,15}$/);
    fc.assert(
      fc.property(handleArb, fc.constantFrom('', '@', '@@', 'https://x.com/', 'https://twitter.com/'), (h, prefix) => {
        expect(normalizeXHandle(`${prefix}${h}?s=20`)).toBe(h);
      }),
      { numRuns: 100 }
    );
    fc.assert(
      fc.property(fc.string(), (raw) => {
        expect(normalizeXHandle(raw)).toMatch(/^[a-zA-Z0-9_]*$/);
      }),
      { numRuns: 100 }
    );
  });

  it('Property: extractTweetIdFromUrl extracts exact 10-25 digit status IDs and never throws', () => {
    const idArb = fc.stringMatching(/^[1-9][0-9]{14,18}$/);
    fc.assert(
      fc.property(idArb, (id) => {
        expect(extractTweetIdFromUrl(`https://x.com/xiaop/status/${id}?s=20`)).toBe(id);
      }),
      { numRuns: 80 }
    );
    fc.assert(
      fc.property(fc.string(), (s) => {
        const res = extractTweetIdFromUrl(s);
        expect(res === null || /^\d{10,25}$/.test(res)).toBe(true);
      }),
      { numRuns: 80 }
    );
  });

  it('parseExternalTweetsFromText unwraps Grok CLI JSON envelope, filters replies/@bot mentions, deduplicates IDs, and infers format', () => {
    const longText = 'A'.repeat(320);
    const grokStdout = JSON.stringify({
      type: 'result',
      result: `Here are the recent posts:\n${JSON.stringify([
        { id: '1900000000000000001', url: 'https://x.com/xiaop/status/1900000000000000001', created_at: '2026-12-07T02:00:00Z', text: '卧槽！刚把 AI Agent 自动选题跑通了', is_reply: false },
        { id: '1900000000000000001', url: 'https://x.com/xiaop/status/1900000000000000001', created_at: '2026-12-07T02:00:00Z', text: 'duplicate should be dropped', is_reply: false },
        { id: '1900000000000000002', url: '', created_at: '2026-12-07T02:05:00Z', text: 'RT @karpathy: LLM coding agents are compounding', is_reply: false },
        { id: '1900000000000000003', url: 'https://x.com/xiaop/status/1900000000000000003', created_at: '2026-12-07T02:10:00Z', text: longText, is_reply: false },
        { id: '1900000000000000004', url: 'https://x.com/xiaop/status/1900000000000000004', created_at: '2026-12-07T02:11:00Z', text: '@bot 帮我总结一下', is_reply: false },
        { id: '1900000000000000005', url: 'https://x.com/xiaop/status/1900000000000000005', created_at: '2026-12-07T02:12:00Z', text: 'tks！', is_reply: true },
      ])}`,
    });

    const parsed = parseExternalTweetsFromText(grokStdout, 'xiaop');
    expect(parsed).toHaveLength(3);
    expect(parsed[0].format).toBe('short_post');
    expect(parsed[1].format).toBe('repost');
    expect(parsed[1].url).toBe('https://x.com/xiaop/status/1900000000000000002');
    expect(parsed[2].format).toBe('long_post');
  });

  it('Invariant: reconcileExternalXTweets is strictly idempotent across repeated syncs and respects real created_at date', async () => {
    const nowIso = new Date().toISOString();
    const threeDaysAgoIso = new Date(Date.now() - 3 * 86400e3).toISOString();
    const batch: ExternalXTweet[] = [
      {
        id: '1911111111111111111',
        url: 'https://x.com/xiaop/status/1911111111111111111',
        created_at: nowIso,
        text: '卧槽！今天直接在 X 上随手发了一条硬核 AI 出海复盘，工作台自动帮我记账进今日 KPI 了，彻底不用手动复制粘贴',
        format: 'short_post',
      },
      {
        id: '1911111111111111112',
        url: 'https://x.com/xiaop/status/1911111111111111112',
        created_at: threeDaysAgoIso,
        text: '三天前发的老推文不应该被算进今天的 KPI，只应该按真实发布时间落库归档',
        format: 'short_post',
      },
    ];

    const beforeProjects = db.getProjects().length;
    const first = await reconcileExternalXTweets(batch, { xHandle: 'xiaop', channel: 'grok_cli', feedWriteLikeMe: true });
    expect(first.newlyRecorded).toBe(2);
    expect(first.skippedDuplicates).toBe(0);
    expect(first.todayCountAfterSync).toBe(1); // Only today's tweet counts toward today's KPI!

    // Second and third runs with the exact same batch must produce ZERO new records or projects
    const second = await reconcileExternalXTweets(batch, { xHandle: 'xiaop', channel: 'grok_cli', feedWriteLikeMe: true });
    const third = await reconcileExternalXTweets(batch, { xHandle: 'xiaop', channel: 'grok_cli', feedWriteLikeMe: true });
    expect(second.newlyRecorded).toBe(0);
    expect(second.skippedDuplicates).toBe(2);
    expect(second.todayCountAfterSync).toBe(1);
    expect(third.newlyRecorded).toBe(0);
    expect(db.getPublishRecords()).toHaveLength(2);
    expect(db.getProjects()).toHaveLength(beforeProjects + 2);
  });

  it('Invariant: matching an unpublished workbench X draft flips it to published without creating a duplicate project', async () => {
    const draftText = '刚测试完本地无密钥情报流，把 AIHOT、HN 和 GitHub 聚合在一起跑通后，每天早上五分钟就能把当天出海选题筛完';
    const proj = db.addProject({ title: '每日无密钥情报流实测', masterContent: draftText });
    const variant = db.addVariant(proj.id, {
      platform: 'x',
      format: 'short_post',
      title: '每日无密钥情报流实测',
      candidateTitles: ['每日无密钥情报流实测'],
      content: draftText,
      tags: ['AI', '出海'],
      covers: [],
      status: 'ready',
    });

    const projCountAfterDraft = db.getProjects().length;
    const nowIso = new Date().toISOString();
    const res = await reconcileExternalXTweets(
      [{
        id: '1922222222222222222',
        url: 'https://x.com/xiaop/status/1922222222222222222',
        created_at: nowIso,
        text: draftText + '，效率拉满',
        format: 'short_post',
      }],
      { xHandle: 'xiaop', channel: 'grok_cli', feedWriteLikeMe: true }
    );

    expect(res.matchedExistingDrafts).toBe(1);
    expect(res.newlyRecorded).toBe(0);
    expect(res.todayCountAfterSync).toBe(1);
    expect(db.getProjects()).toHaveLength(projCountAfterDraft); // No duplicate project created!
    const updatedProj = db.getProject(proj.id)!;
    const updatedVar = updatedProj.variants.find(v => v.id === variant.id)!;
    expect(updatedVar.status).toBe('published');
    expect(db.getPublishRecords()[0].externalUrl).toBe('https://x.com/xiaop/status/1922222222222222222');
  });

  it('Invariant: ONLY multi-paragraph long-form original tweets (>=160 chars) auto-feed write-like-me; short tweets & reposts do not', async () => {
    const nowIso = new Date().toISOString();
    const longEssay = [
      '给自家工厂当 FDE 第五天，原型在 Cloudflare 上跑顺了，正式切回国内生产环境，直接用企业实名拿下了阿里云 99 计划里的 ECS 实例，跑报价、自动跟单和数据库绰绰有余',
      '结果准备提交备案时顺手踩了个无数传统工厂都会遇到的隐形大坑，以前帮厂里做推广的外包手里捏着旧官网域名和备案账号，产权压根不在自家手上，果断拍板拿自家营业执照重新买独立域名走企业备案',
      '备案期间正式域名按规定不能解析页面，刚好前几天搭的测试域继续顶班，等审核一过直接切 DNS，工厂一线使用零中断',
    ].join('\n\n');
    const shortCasual = '一不小心开多了子agent\n\nclaude 5h额度到顶了\n\n不会明天就给我弹个kyc吧';

    expect(isHighValueVoiceExemplar(longEssay, 'long_post')).toBe(true);
    expect(isHighValueVoiceExemplar(shortCasual, 'short_post')).toBe(false);
    expect(isHighValueVoiceExemplar(longEssay, 'repost')).toBe(false);

    const res = await reconcileExternalXTweets(
      [
        {
          id: '1933333333333333331',
          url: 'https://x.com/xiaop/status/1933333333333333331',
          created_at: nowIso,
          text: longEssay,
          format: 'long_post',
        },
        {
          id: '1933333333333333333',
          url: 'https://x.com/xiaop/status/1933333333333333333',
          created_at: nowIso,
          text: shortCasual,
          format: 'short_post',
        },
        {
          id: '1933333333333333332',
          url: 'https://x.com/xiaop/status/1933333333333333332',
          created_at: nowIso,
          text: 'RT @someone: This is a repost that should never become a personal voice exemplar in write-like-me skill',
          format: 'repost',
        },
      ],
      { xHandle: 'xiaop', channel: 'grok_cli', feedWriteLikeMe: true }
    );

    expect(res.exemplarProposalsCreated).toBe(1);
    const proposals = getEvolutionProposals('pending');
    expect(proposals.some(p => p.skill === 'write-like-me' && p.action === 'promote_golden_exemplar')).toBe(true);
    expect(proposals.every(p => !JSON.stringify(p.payload).includes('RT @someone'))).toBe(true);
    expect(proposals.every(p => !JSON.stringify(p.payload).includes('kyc'))).toBe(true);

    // Direct manual pin & remove roundtrip
    const added = promoteExemplarDirect({ text: shortCasual, platform: 'x', hookType: 'short_post' });
    expect(added.added).toBe(true);
    const saved = loadVoiceRules().goldenExemplars.find(e => e.text === shortCasual);
    expect(saved).toBeTruthy();
    const removed = removeGoldenExemplar(saved!.id);
    expect(removed.removed).toBe(true);
  });

  it('Security Invariant: isSafePublicHttpUrl blocks loopback/private SSRF targets and allows public web URLs', () => {
    expect(isSafePublicHttpUrl('https://openrouter.ai/blog/insights/deepseek-vs-claude/')).toBe(true);
    expect(isSafePublicHttpUrl('https://aihot.news/items/abc')).toBe(true);
    expect(isSafePublicHttpUrl('http://127.0.0.1:3001/api/settings')).toBe(false);
    expect(isSafePublicHttpUrl('http://localhost:5173/')).toBe(false);
    expect(isSafePublicHttpUrl('http://169.254.169.254/latest/meta-data/')).toBe(false);
    expect(isSafePublicHttpUrl('http://192.168.1.1/admin')).toBe(false);
    expect(isSafePublicHttpUrl('file:///etc/passwd')).toBe(false);
  });

  it('Invariant: saveXSyncState clamps schedule hours/minutes and persists normalized handle', () => {
    const saved = saveXSyncState({
      xHandle: 'https://x.com/xiaop_ai?tab=posts',
      nightlyAutoEnabled: true,
      nightlyHour: 99,
      nightlyMinute: -5,
      preferredChannel: 'grok_cli',
    });
    expect(saved.xHandle).toBe('xiaop_ai');
    expect(saved.nightlyHour).toBe(23);
    expect(saved.nightlyMinute).toBe(0);
    expect(getXSyncState().xHandle).toBe('xiaop_ai');
  });
});
