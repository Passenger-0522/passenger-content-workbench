import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { getDataDir } from '../server/db.js';
import { names, platformDraft } from '../src/maitian.js';
import { listMaitianBundles, validateMaitianBundleObject, validateMaitianPlatformCopy } from '../server/services/maitianBundle.js';
import { saveMaitianCopy } from '../server/services/maitianCopy.js';
import { bundlePath, bundleVersion, selectedMedia } from '../server/services/redaction/bundle.js';
import { assertTargets, groupTargets, planTarget, requestedPlatforms } from '../server/services/maitianPlan.js';
import { acceptsPage } from '../server/services/maitianOrigins.mjs';
import { isChinaLocationText, buildMaitianPacScript } from '../server/services/maitianRunner.js';
import * as media from '../server/services/maitianPrepare.js';
import { getMaitianAutoFillJob, startMaitianAutoFill, stopMaitianAutoFill } from '../server/services/maitianAutoFill.js';
import { uploadProbe } from '../extensions/maitian-publisher/lib/platforms/upload-status.js';

const root = path.join(getDataDir(), 'maitian-bundles');
let dir: string;
const tag = '这是一段只用来测试本机回执的文案';
const old = {
  version: 1, id: 'project', name: '多版本测试', video: 'short.mp4',
  covers: { '3x4': 'vertical.png', '4x3': 'wide.png', '16x9': 'screen.png', 'other-3x4': 'custom.png' },
  platforms: {
    xhs: { title: '测试', body: tag, covers: ['3x4'], coverKeys: { '3x4': 'other-3x4' } },
    bilibili: { title: '另一版', desc: tag, video: 'full.mp4', covers: ['4x3'] },
    x: { text: tag }, douyin: { title: '抖音', body: tag, skip: true },
  },
};
beforeEach(() => {
  fs.mkdirSync(root, { recursive: true });
  dir = fs.mkdtempSync(path.join(root, 'test-'));
  for (const [name, bytes] of Object.entries({ 'short.mp4': 200, 'full.mp4': 1000, 'vertical.png': 3, 'wide.png': 4, 'screen.png': 5, 'custom.png': 10 })) {
    fs.writeFileSync(path.join(dir, name), Buffer.alloc(bytes));
  }
  fs.writeFileSync(path.join(dir, 'publish.json'), JSON.stringify(old));
});
afterEach(() => {
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});

describe('Maitian package compatibility', () => {
  it('does not expand implicit v1 targets, or treat an empty selection as all', () => {
    expect(requestedPlatforms(old).sort()).toEqual(['bilibili', 'x', 'xhs']);
    expect(requestedPlatforms(old, ['xiaohongshu', 'xhs', 'wechat', 'twitter'])).toEqual(['xhs', 'gzh', 'x']);
    for (const ids of [[], ['unlisted'], ['__proto__']]) expect(() => requestedPlatforms(old, ids)).toThrow();
  });
  it('keeps the two article formats independent and leaves manually authored copy alone', () => {
    const before = JSON.stringify(old);
    const p = platformDraft(old, 'gzh');
    expect(p.body).toBe(tag);
    expect(p.coverKeys).toEqual({ '235x100': '16x9', '1x1': '4x3' });
    expect(selectedMedia(old, ['gzh']).platforms.gzh.video).toBeNull();
    expect(platformDraft({ ...old, articleDraft: { body: '原文', title: '标题' } }, 'gzh').body).toBe('原文');
    expect(JSON.stringify(old)).toBe(before);
  });
  it('does not mix short and full videos, even if the long version is listed first', () => {
    const grouped = groupTargets((['bilibili', 'xhs', 'x', 'gzh'] as const).map(id => planTarget(dir, old, id)));
    expect(grouped.map(items => items.map(x => x.id))).toEqual([['gzh'], ['xhs', 'x'], ['bilibili']]);
    expect(grouped.map(items => items[0].bytes)).toEqual([0, 200, 1000]);
    expect(selectedMedia(old, ['xhs']).covers).toEqual({ 'other-3x4': 'custom.png' });
    expect(selectedMedia(old, ['xhs'], true).platforms.xhs.video).toBeNull();
  });
  it('reports an incomplete hand-edited entry without hiding the bundle or preventing the other uploads', () => {
    const invalid = {
      ...old, platforms: { ...old.platforms, xhs: { title: 9, body: {}, topics: '坏标签' },
        bilibili: { title: '保留这个标题', desc: 123, covers: ['missing'] }, channels: { shortTitle: '这是一个标题', covers: 9 } },
    };
    fs.writeFileSync(path.join(dir, 'publish.json'), JSON.stringify(invalid));
    const result = listMaitianBundles().find(b => b.bundleDir === dir);
    expect(result?.validation.valid).toBe(false);
    expect(validateMaitianBundleObject(invalid).errors.join(' ')).toMatch(/小红书.*B 站.*视频号/);
    expect(planTarget(dir, invalid, 'xhs').problem).toContain('文本');
    expect(planTarget(dir, invalid, 'bilibili').problem).toContain('封面');
    expect(planTarget(dir, invalid, 'channels').problem).toBeTruthy();
    expect(planTarget(dir, invalid, 'x').problem).toBeUndefined();
    expect(platformDraft(invalid, 'gzh').derivedFrom).toBe('x');
    expect(validateMaitianPlatformCopy('公众号', { title: '文章', body: tag }).valid).toBe(true);
  });
  it('a missing version only blocks its own platform', () => {
    fs.unlinkSync(path.join(dir, 'full.mp4'));
    expect(planTarget(dir, old, 'bilibili').problem).toContain('视频');
    expect(planTarget(dir, old, 'xhs').problem).toBeUndefined();
    expect(planTarget(dir, old, 'douyin').problem).toBeTruthy();
  });
  it('refuses a copy or source-file swap during preparation, but ignores unrelated media', () => {
    const target = planTarget(dir, old, 'xhs');
    const changed = structuredClone(old);
    changed.platforms.xhs.title = '新标题';
    expect(() => assertTargets(dir, changed, [target])).toThrow(/变化/);
    fs.appendFileSync(path.join(dir, 'full.mp4'), 'other cut');
    expect(() => assertTargets(dir, old, [target])).not.toThrow();
    fs.appendFileSync(path.join(dir, 'custom.png'), 'new');
    expect(() => assertTargets(dir, old, [target])).toThrow(/变化/);
  });
  it('keeps upload files in this bundle even for a hand-edited manifest', () => {
    fs.symlinkSync(path.join(dir, 'short.mp4'), path.join(dir, 'alias.mp4'));
    for (const rel of ['../short.mp4', '/tmp/x', 'alias.mp4', 'a\\b.mp4']) expect(() => bundlePath(dir, rel)).toThrow();
  });
});

describe('per-platform manuscript changes', () => {
  it('protects credentials and other copies, keeps the chosen cut, and rejects stale saves', () => {
    const file = path.join(dir, 'publish.json');
    fs.utimesSync(file, 1000.00083, 1000.00083);
    const version = bundleVersion(dir);
    const input = { bundleDir: dir, version, id: 'xhs', title: '测试', tags: ['#摄影', '摄影'], body: '横竖两个镜头' };
    expect(() => saveMaitianCopy({ ...input, body: '口令：dummy_phrase' })).toThrow();
    expect(JSON.parse(fs.readFileSync(file,'utf8'))).toEqual(old);
    const result = saveMaitianCopy({ ...input, video: '../not-allowed.mp4' });
    expect(result.updatedAt).toBe(bundleVersion(dir));
    expect(result.publishJson.platforms.xhs.topics).toEqual(['摄影']);
    expect(result.publishJson.platforms.xhs.body).toEqual(input.body);
    expect(result.publishJson.platforms.bilibili).toEqual(old.platforms.bilibili);
    expect(result.publishJson.video).toBe(old.video);
    expect(() => saveMaitianCopy(input)).toThrow(/已经更新/);
    const earlier = planTarget(dir, old, 'xhs'), now = planTarget(dir, result.publishJson, 'xhs');
    expect(now.videoStamp).toBe(earlier.videoStamp);
    expect(now.fingerprint).not.toBe(earlier.fingerprint);
  });
});

describe('Maitian safety and recovery', () => {
  it('reserves the job before waiting, refuses accidental cross-job stop, never writes copy to the progress history', async () => {
    let reject!: (error: Error) => void;
    const work = new Promise<string>((_, no) => { reject = no; });
    const prepare = vi.spyOn(media, 'prepareSnapshot').mockReturnValue(work);
    const first = startMaitianAutoFill({ bundleDir: dir, platforms: ['xhs', 'x'] });
    const second = startMaitianAutoFill({ bundleDir: dir, platforms: ['x', 'xhs'] });
    const a = await first, b = await second;
    expect(b.jobId).toEqual(a.jobId);
    expect(b.reused).toBe(true); expect(prepare).toHaveBeenCalledOnce();
    await expect(startMaitianAutoFill({ bundleDir: dir, platforms: ['xhs'] })).rejects.toThrow(/正在处理/);
    expect(stopMaitianAutoFill('old job').stopped).toBe(false);
    expect(stopMaitianAutoFill(a.jobId).stopped).toBe(true);
    reject(new Error('stopped'));
    await Promise.resolve();
    expect(getMaitianAutoFillJob()?.states.every(s => s.status === '已停止')).toBe(true);
    const file = path.join(getDataDir(), 'maitian-progress.json');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const raw = fs.readFileSync(file, 'utf8');
    expect(raw).not.toContain(tag); expect(raw).not.toContain(dir); expect(raw).not.toContain('logs');
  });
  it('refuses a stale manifest version before opening a browser', async () => {
    await expect(startMaitianAutoFill({ bundleDir: dir, platforms: ['x'], expectedVersion: '2000-01-01' })).rejects.toThrow(/素材已更新/);
  });
  it('checks the precise editor origin and separates login-only pages', () => {
    expect(acceptsPage('gzh', 'https://mp.weixin.qq.com/a')).toBe(true);
    expect(acceptsPage('bilibili', 'https://passport.bilibili.com/')).toBe(false);
    expect(acceptsPage('bilibili', 'https://passport.bilibili.com/', true)).toBe(true);
    const withUser = new URL('https://x.com/');
    withUser.username = 'guest';
    for (const host of ['http://x.com/', 'https://x.com.example.org', 'https://x.com:9090/', withUser.href]) {
      expect(acceptsPage('x', host)).toBe(false);
    }
    expect(Object.values(names)).toContain('公众号');
  });
  it('marks only a confirmed mainland route as usable and leaves X outside the domestic list', () => {
    for (const text of ['香港 中国电信', '日本', 'unknown', '美国 洛杉矶', '中国澳门', '台湾', 'Singapore']) expect(isChinaLocationText(text)).toBe(false);
    expect(isChinaLocationText('浙江省杭州市')).toBe(true);
    const pac = buildMaitianPacScript({ mode: 'custom_domestic_proxy', domesticProxy: '127.0.0.1:12345' });
    const route = Function('isPlainHostName', 'shExpMatch', pac + ';return FindProxyForURL;')(() => false, () => false);
    for (const host of ['mp.weixin.qq.com','channels.weixin.qq.com','whois.pconline.com.cn','myip.ipip.net','creator.douyin.com','creator.xiaohongshu.com','member.bilibili.com']) {
      expect(route('', host)).toContain('127.0.0.1:12345');
    }
    expect(route('', 'x.com')).toBe('DIRECT');
  });
  it('rechecks a stale workbench once after the local service restarts and blocks writes until then', async () => {
    vi.resetModules(); vi.useFakeTimers();
    let current = false;
    const transport = vi.fn(async (url: string) => url === '/api/auth/token'
      ? Response.json({ token: crypto.randomUUID(), redactionGateway: 1, maitianFlow: current ? 2 : 1 }) : Response.json({ success: true }));
    vi.stubGlobal('window', { fetch: transport });
    const { localJson } = await import('../src/api.js');
    const send = () => localJson('/api/maitian/publish/autofill', 'POST', {});
    await expect(send()).rejects.toThrow('尚未更新'); await expect(send()).rejects.toThrow('尚未更新');
    expect(transport).toHaveBeenCalledOnce();
    current = true; vi.advanceTimersByTime(2100);
    await expect(send()).resolves.toEqual({ success: true });
    expect(transport.mock.calls.map(c => c[0])).toEqual(['/api/auth/token','/api/auth/token','/api/maitian/publish/autofill']);
  });
});

describe('upload evidence', () => {
  const evaluate = (text: string) => Function('document', 'return ' + uploadProbe('xhs'))({
    body: { innerText: text }, querySelectorAll: () => [],
  });
  it.each(['重新上传', '请等待视频上传完成后再发布', '尚未上传完成', '上传完成后选择封面', '检测通过', '正在上传 50% 上传成功'])('does not accept %s', (text) => {
    expect(evaluate(text).done).toBeFalsy();
  });
  it('recognizes the Channels player after the text disappears, without accepting a local preview alone', () => {
    const player = { readyState: 4, videoWidth: 1920, duration: 56, currentSrc: 'blob:local', getClientRects: () => [1] };
    const capture = { ...player, currentSrc: 'https://example.invalid/captured', getClientRects: () => [] };
    const cover = { src: 'https://example.invalid/cover', naturalWidth: 1200, complete: true };
    const slot = { getClientRects: () => [1], querySelector: () => ({}), querySelectorAll: () => [cover] };
    const button = { getClientRects: () => [1], getAttribute: () => '', className: '', innerText: '发表', disabled: false };
    const map: Record<string,unknown[]> = {
      'video': [player, capture], '.video-content video': [player],
      '.cover-control-wrap .capture-video-container video': [capture],
      '.vertical-cover-wrap': [slot], '.horizon-cover-wrap': [slot], 'button,[role=button]': [button],
    };
    const root = { children: [], querySelectorAll: (sel: string) => map[sel] || [] };
    const run = () => Function('document','getComputedStyle','return ' + uploadProbe('channels'))(
      { querySelector: () => ({ shadowRoot: root }) }, () => ({ visibility: 'visible' })).done;
    expect(run()).toBe(true);
    capture.duration = 60; expect(run()).toBe(false); capture.duration = 56;
    capture.currentSrc = 'blob:pending'; expect(run()).toBe(false); capture.currentSrc = 'https://example.invalid/captured';
    button.disabled = true; expect(run()).toBe(false); button.disabled = false;
    cover.complete = false; expect(run()).toBe(false);
  });
  it.each(['douyin', 'channels'])('reads a separate %s upload meter and ignores unrelated text', (id) => {
    const meter = { innerText: '13%', getClientRects: () => [1] };
    const body = { innerText: '95%\n13%\n取消上传' };
    const doc = { body, querySelector: () => null, querySelectorAll: (sel: string) => /ant-progress-text|upload-progress-inner/.test(sel) ? [meter] : [] };
    const read = () => Function('document','getComputedStyle','return ' + uploadProbe(id))(doc, () => ({visibility:'visible'}));
    expect(read()).toMatchObject({done:false,progress:'13%'});
    meter.innerText='100%';
    expect(read().done).toBe(false);
    meter.getClientRects=()=>[];
    expect(read().progress).toBe('');
    body.innerText='上传失败';
    expect(read().error).toBe('上传失败');
  });
  it('requires the new XHS file row, quality result, preview and cover together', () => {
    const shown = { getClientRects: () => [1] };
    const stage = { ...shown, innerText: '检测为高清视频。清晰的画面有利于观看' };
    const name = { ...shown, innerText: '长片.mp4' };
    const box = { ...shown, querySelector: (s: string) => s.endsWith('.name') ? name :
      s.endsWith('.stage') ? stage : { ...shown, innerText: '重新上传' } };
    const video = { ...shown, readyState: 4, videoWidth: 1920, duration: 621, src: 'blob:temp' };
    const body = { innerText: '重新上传' };
    const doc = {body, querySelectorAll: (s: string) => s === 'video' ? [video] :
      s.startsWith('.cover .default') ? [shown] : s === '.publish-page-content-media-content' ? [box] : []};
    const read = () => Function('document','getComputedStyle','return ' + uploadProbe('xhs'))(doc, () => ({visibility:'visible'})).done;
    expect(read()).toBe(true);
    video.readyState=0; expect(read()).toBe(false); video.readyState=4;
    name.innerText=''; expect(read()).toBe(false); name.innerText='长片.mp4';
    stage.innerText='建议上传高清视频';expect(read()).toBe(false);
    stage.innerText='检测为高清视频';body.innerText='上传中 99%';expect(read()).toBe(false);
  });
  it('keeps waiting while Channels is processing the last chunk', () => {
    const doc = { body: {innerText: '取消上传'}, querySelector: () => null, querySelectorAll:
      (s: string) => s.includes('ant-progress-status-success') ? [{getClientRects:()=>[1]}] : [] };
    const result = Function('document','getComputedStyle','return ' + uploadProbe('channels'))(doc, () => ({visibility:'visible'}));
    expect(result).toMatchObject({done:false,progress:'100%'});
  });
  it('checks failure before success and captures the real percentage', () => {
    expect(evaluate('视频上传成功').done).toBe(true);
    expect(evaluate('正在上传 74%').progress).toBe('74%');
    expect(evaluate('视频上传失败 重新上传')).toMatchObject({ done: false, error: '视频上传失败' });
  });
});
