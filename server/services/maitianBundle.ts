import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { db, getDataDir, type PlatformVariant, type VariantCover } from '../db.js';
import { getFfmpegPath } from './video.js';
import { extractCoverFrame, makeCovers, type CoverInput } from './maitianCovers.js';
import { coverKey } from '../../src/maitian.js';
import { assetSource, writeVideo } from './redaction/media.js';
import { bundleConfig, bundleDirectory, bundlePath, bundleVersion, stageBundle } from './redaction/bundle.js';
import { release } from './redaction/policy.js';
import { PrivacyError } from './redaction-gateway.js';

export interface MaitianPlatformSpec {
  name: string;
  fields: Record<string, [number, number]>;
  links: boolean;
  topics?: boolean;
  maxTopics?: number;
  tags?: { max?: number; each?: number; total?: number };
  noAngle?: boolean;
  maxHashtags?: number;
  maxSec?: number;
}

export const PLATFORMS: Record<string, MaitianPlatformSpec> = {
  gzh: { name: '公众号', fields: { title: [1, 64], body: [1, 200000] }, links: true },
  bilibili: { name: 'B 站', fields: { title: [1, 80], desc: [0, 2000] }, tags: { max: 10, each: 20 }, links: true },
  xhs: { name: '小红书', fields: { title: [1, 20], body: [1, 1000] }, topics: true, links: false },
  douyin: { name: '抖音', fields: { title: [1, 30], body: [0, 1000] }, topics: true, maxTopics: 5, links: false },
  channels: { name: '视频号', fields: { shortTitle: [6, 16], body: [0, 1000] }, topics: true, links: false },
  youtube: { name: 'YouTube', fields: { title: [1, 100], desc: [0, 5000] }, tags: { total: 500 }, links: true, noAngle: true },
  x: { name: 'X', fields: { text: [1, 25000] }, links: true },
  instagram: { name: 'Instagram', fields: { caption: [1, 2200] }, links: true, maxHashtags: 30, maxSec: 1200 },
};

const PLATFORM_ALIASES: Record<string, string> = {
  gzh: 'gzh', 公众号: 'gzh', wechat: 'gzh', mp: 'gzh',
  bilibili: 'bilibili', b站: 'bilibili', xhs: 'xhs', xiaohongshu: 'xhs', 小红书: 'xhs',
  douyin: 'douyin', 抖音: 'douyin', channels: 'channels', wechat_channels: 'channels', 视频号: 'channels',
  youtube: 'youtube', yt: 'youtube', x: 'x', twitter: 'x', instagram: 'instagram', ig: 'instagram',
};

// 小红书、抖音、视频号反限流正则
const LEAD_REGEX = /知识站|课程站|文档库|飞书|主页.{0,8}(搜|看|找)|评论区.{0,8}(链接|领|拿)|点链接|戳链接/;
const URL_REGEX = /https?:\/\/|www\.|\.(com|cn|club|net|org|io|ai|me|cc|top|xyz)\b/i;
const WECHAT_ID_REGEX = /(?:微信|vx|v信|wx)\s*[:：号]?\s*[A-Za-z][-_A-Za-z0-9]{4,}|(?:微信号|vx号|wx号)\s*[:：]?\s*[-_A-Za-z0-9]{5,}|加微/i;
const OVERSEAS_MODEL_REGEX = /Claude|Codex|ChatGPT|GPT-?\d|Gemini|Anthropic|OpenAI|DeepSeek/gi;
const CJK_OR_EMOJI_RE = /[\u1100-\u11ff\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]|\p{Extended_Pictographic}/u;

export const codePointLen = (s?: string | null): number => [...(s || '')].length;
const sliceCp = (s: string, max: number): string => [...s].slice(0, max).join('');
const isNonEmptyFile = (p: string) => fs.existsSync(p) && fs.statSync(p).size > 0;
const isExistingFile = (p: string) => fs.existsSync(p) && fs.statSync(p).isFile();

export function normalizeMaitianPlatform(platform: string): string {
  const key = String(platform || '').trim().toLowerCase();
  return PLATFORM_ALIASES[key] || key;
}

/** Exact X weight: http(s) URL = 23, CJK/Emoji = 2, fast-path ASCII (<0x80) = 1. */
export function xWeight(text: string): number {
  if (!text) return 0;
  let n = 0;
  const rest = String(text).replace(/https?:\/\/\S+/g, () => { n += 23; return ''; });
  for (const ch of rest) n += ch.charCodeAt(0) < 0x80 ? 1 : (CJK_OR_EMOJI_RE.test(ch) ? 2 : 1);
  return n;
}

export interface MaitianPlatformCopyInput {
  title?: string; shortTitle?: string; body?: string; desc?: string; text?: string; caption?: string; content?: string;
  topics?: string[]; tags?: string[]; requiredTags?: string[]; mode?: string; article?: string; schedule?: string;
}

export interface MaitianBundleValidationResult { valid: boolean; errors: string[]; warnings: string[]; }
export interface MaitianPlatformValidationResult extends MaitianBundleValidationResult { xCharWeight?: number; }
export interface ExportMaitianBundleOptions { forArticle?: boolean; expectedUpdatedAt?: string; schedule?: string; episode?: number; requiredTags?: string[] | string; platforms?: string[]; redactionConfirmed?: boolean; }

export interface MaitianPublishJson {
  version: 1; id: string; episode?: number; name: string; source_backup: string; video: string | null;
  articleDraft?: { title: string; body: string; covers: string[] }; sourceUpdatedAt?: string; coverFromVideo?: boolean;
  durationSec?: number; requiredTags: string[]; schedule?: string; covers: Record<string, string>; platforms: Record<string, any>;
}

export interface MaitianExportResult {
  projectId: string; projectTitle: string; bundleDir: string; publishJsonPath: string; markdownPath: string;
  publishJson: MaitianPublishJson; hasVideo: boolean; coversCopied: string[]; platforms: string[];
  schedule?: string; episode?: number; validation: MaitianBundleValidationResult; updatedAt: string;
}

export interface MaitianBundleSummary extends MaitianExportResult {
  id: string; name: string; hasMarkdown: boolean; videoFile: string | null; covers: Record<string, string>;
}

function validatePlatformEntryInternal(
  id: string,
  entry: Record<string, any>,
  opts: { strictMissingFields: boolean; requiredTags?: string[]; schedule?: string; durationSec?: number }
): MaitianPlatformValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const spec = Object.hasOwn(PLATFORMS, id) ? PLATFORMS[id] : undefined;
  if (!spec) return { valid: true, errors, warnings: [`未知平台 ${id}，会跳过`] };

  const tag = spec.name;
  if (entry.skip) return { valid: true, errors, warnings: [`${tag}：跳过（${entry.skip}）`] };

  // A malformed field in a hand-edited v1 platform must not stop the
  // remaining editors or hide the whole package from the workbench.
  for (const key of Object.keys(spec.fields)) {
    if (entry[key] != null && typeof entry[key] !== 'string') errors.push(`${tag}：${key} 需要是文本，请在预览里调整文案`);
  }
  for (const key of ['topics', 'tags']) {
    if (entry[key] != null && (!Array.isArray(entry[key]) || entry[key].some((t: unknown) => typeof t !== 'string'))) {
      errors.push(`${tag}：${key} 需要是文字列表，请在预览里调整标签`);
    }
  }
  if (errors.length) return { valid: false, errors, warnings };
  const hasBodyLike = ['body', 'desc', 'text', 'caption'].some(k => entry[k] !== undefined);
  for (const [f, [min, max]] of Object.entries(spec.fields)) {
    const rawVal = entry[f];
    if (!opts.strictMissingFields && rawVal === undefined && (f === 'title' || f === 'shortTitle') && hasBodyLike) {
      warnings.push(`${tag}：未提供 ${f}，仅按正文规则校验`);
      continue;
    }
    // INV-MT-02: whitespace-only values must not satisfy min-length
    const trimmedLen = codePointLen(typeof rawVal === 'string' ? rawVal.trim() : rawVal);
    if (trimmedLen < min) errors.push(`${tag}：${f} ${trimmedLen ? `只有 ${trimmedLen} 字，至少 ${min} 字` : '为空'}`);
    const rawLen = codePointLen(rawVal);
    if (rawLen > max) errors.push(`${tag}：${f} ${rawLen} 字，超过上限 ${max}`);
  }

  const all = [
    ...Object.keys(spec.fields).map(f => entry[f] || ''),
    ...(entry.topics?.length ? [entry.topics.join(' ')] : []),
    ...(entry.tags?.length ? [entry.tags.join(' ')] : []),
  ].join('\n');

  if (!spec.links) {
    if (URL_REGEX.test(all)) errors.push(`${tag}：正文里有链接，这个平台不能放`);
    if (WECHAT_ID_REGEX.test(all)) errors.push(`${tag}：正文里有微信号，这个平台不能放`);
    else if (/微信/.test(all)) warnings.push(`${tag}：正文提到了「微信」，确认不是在引流`);
    const lead = all.match(LEAD_REGEX);
    if (lead) errors.push(`${tag}：正文在引流（「${lead[0]}」），这个平台最多写「整理成文档了，私信我」`);
    const models = Array.from(new Set(all.match(OVERSEAS_MODEL_REGEX) || []));
    if (models.length) errors.push(`${tag}：出现了模型/厂商名「${models.join('、')}」，这个平台要换成 Agent、CC、AI 这类代称`);
    if (/Grok/i.test(all.replace(/Grok\s?Bot/gi, ''))) warnings.push(`${tag}：出现了单独的「Grok」，确认指的是 Grok Bot 而不是模型`);
  }

  const list: string[] | undefined = entry.tags || entry.topics;
  if (Array.isArray(list) && opts.requiredTags?.length) {
    for (const req of opts.requiredTags) if (req && !list.includes(req)) errors.push(`${tag}：缺少「${req}」标签`);
  }
  if (spec.maxTopics && Array.isArray(entry.topics) && entry.topics.length > spec.maxTopics) {
    errors.push(`${tag}：话题 ${entry.topics.length} 个，最多 ${spec.maxTopics} 个（多出来的不会变成话题）`);
  }
  if (spec.noAngle && /[<>]/.test(all)) errors.push(`${tag}：标题或简介里不能有 < 或 >`);
  if (spec.tags) {
    const t: string[] = Array.isArray(entry.tags) ? entry.tags : [];
    if (spec.tags.max && t.length > spec.tags.max) errors.push(`${tag}：标签 ${t.length} 个，最多 ${spec.tags.max} 个`);
    if (spec.tags.each) for (const item of t) if (codePointLen(item) > spec.tags.each) errors.push(`${tag}：标签「${item}」超过 ${spec.tags.each} 字`);
    if (spec.tags.total && t.join(',').length > spec.tags.total) errors.push(`${tag}：标签总长超过 ${spec.tags.total}`);
  }
  if (spec.maxHashtags) {
    const count = (all.match(/#[^\s#]+/g) || []).length;
    if (count > spec.maxHashtags) errors.push(`${tag}：话题标签 ${count} 个，最多 ${spec.maxHashtags} 个`);
  }
  if (spec.maxSec && opts.durationSec && opts.durationSec > spec.maxSec) {
    errors.push(`${tag}：视频 ${Math.round(opts.durationSec / 60)} 分钟，网页上传最长 ${spec.maxSec / 60} 分钟`);
  }
  if (id === 'instagram' && /https?:\/\//.test(all)) warnings.push('Instagram：配文里的链接点不了，可以改成「主页简介里的链接」');

  let xCharWeight: number | undefined;
  if (id === 'x') {
    xCharWeight = xWeight(entry.text || '');
    if (xCharWeight > 280) warnings.push(`X：正文按 X 规则计 ${xCharWeight}，超过 280，需要 Premium 才能发`);
    if (entry.mode === 'article+quote') {
      if (!/^https:\/\/x\.com\/compose\/articles\/edit\/\d+$/.test(entry.article || '')) errors.push('X：长文模式需要 article（长文草稿编辑页地址）');
      if (!opts.schedule) errors.push('X：长文模式需要定时（schedule），麦田在定时前 20 分钟开始准备');
      warnings.push('X：长文 + 视频帖引用长文，由麦田在定时前调度（发布助手侧边栏不处理这一项）');
    }
  }
  return { valid: errors.length === 0, errors, warnings, ...(xCharWeight !== undefined ? { xCharWeight } : {}) };
}

export function validateMaitianPlatformCopy(platform: string, input: MaitianPlatformCopyInput = {}): MaitianPlatformValidationResult {
  const id = normalizeMaitianPlatform(platform);
  if (!PLATFORMS[id]) return { valid: false, errors: [`不支持的麦田校验平台：${platform}`], warnings: [] };

  const cleanList = (arr?: string[]) => Array.isArray(arr) ? arr.map(s => String(s).replace(/^#+/, '').trim()).filter(Boolean) : undefined;
  const entry: Record<string, any> = { mode: input.mode, article: input.article };
  if (id === 'gzh') Object.assign(entry, { title: input.title, body: input.body ?? input.content ?? input.desc ?? input.text });
  else if (id === 'xhs' || id === 'douyin') Object.assign(entry, { title: input.title, body: input.body ?? input.content ?? input.desc ?? input.text, topics: cleanList(input.topics ?? input.tags) });
  else if (id === 'channels') Object.assign(entry, { shortTitle: input.shortTitle ?? input.title, body: input.body ?? input.desc ?? input.content ?? input.text, topics: cleanList(input.topics ?? input.tags) });
  else if (id === 'bilibili' || id === 'youtube') Object.assign(entry, { title: input.title, desc: input.desc ?? input.body ?? input.content ?? input.text, tags: cleanList(input.tags ?? input.topics) });
  else if (id === 'x') entry.text = input.text ?? input.content ?? input.body ?? input.desc ?? '';
  else if (id === 'instagram') entry.caption = input.caption ?? input.content ?? input.body ?? input.text;

  return validatePlatformEntryInternal(id, entry, { strictMissingFields: false, requiredTags: cleanList(input.requiredTags), schedule: input.schedule });
}

export function validateMaitianBundleObject(publishJson: any, existingFiles?: Set<string>): MaitianBundleValidationResult {
  if (!publishJson || typeof publishJson !== 'object') return { valid: false, errors: ['publish.json 内容为空或格式无效'], warnings: [] };
  const errors: string[] = [];
  const warnings: string[] = [];
  const has = (rel: string) => !existingFiles || existingFiles.has(rel);

  if (publishJson.version !== 1) errors.push(`不认识的 version：${publishJson.version}`);
  if (!publishJson.video) warnings.push('尚未绑定视频成片（成片.mp4）：纯图文或 X 推文/长文可直接填表，视频平台上传前请先绑定或合成视频');
  else if (!has(publishJson.video)) errors.push(`找不到视频：${publishJson.video}`);

  for (const [k, rel] of Object.entries<string>(publishJson.covers || {})) {
    if (rel && !has(rel)) errors.push(`找不到封面 ${k}：${rel}`);
  }
  if (publishJson.schedule) {
    const t = Date.parse(publishJson.schedule), now = Date.now();
    if (Number.isNaN(t)) errors.push(`定时发布时间看不懂：${publishJson.schedule}（格式示例：2026-11-20T18:00:00+08:00）`);
    else if (t < now + 2 * 3600e3) errors.push(`定时发布要晚于现在 2 小时以上：${publishJson.schedule}`);
    else if (t > now + 14 * 86400e3) errors.push(`定时发布最多 14 天以内：${publishJson.schedule}`);
  }

  if (publishJson.requiredTags != null && (!Array.isArray(publishJson.requiredTags) ||
      publishJson.requiredTags.some((t: unknown) => typeof t !== 'string'))) errors.push('必填标签需要是文字列表');
  const variants = publishJson.articleDraft ? { ...publishJson.platforms, gzh: publishJson.articleDraft } : publishJson.platforms;
  for (const [rawId, p] of Object.entries<any>(variants || {})) {
    const id = normalizeMaitianPlatform(rawId);
    const spec = Object.hasOwn(PLATFORMS, id) ? PLATFORMS[id] : undefined;
    if (!p || typeof p !== 'object' || Array.isArray(p)) { errors.push(`${spec?.name || id}：平台内容格式有误`); continue; }
    if (!spec) { warnings.push(`未知平台 ${rawId}，会跳过`); continue; }
    if (p.skip) { warnings.push(`${spec.name}：跳过（${p.skip}）`); continue; }
    if (p.covers != null && (!Array.isArray(p.covers) || p.covers.some((c: unknown) => typeof c !== 'string'))) {
      errors.push(`${spec.name}：封面列表格式有误`);
    } else for (const c of p.covers || []) if (!(publishJson.covers || {})[coverKey(p, c)]) errors.push(`${spec.name}：封面 ${c} 没有在 covers 里定义`);
    if (p.video && !has(p.video)) errors.push(`${spec.name}：找不到这个平台单独指定的视频 ${p.video}`);
    const res = validatePlatformEntryInternal(id, p, {
      strictMissingFields: true, requiredTags: Array.isArray(publishJson.requiredTags) ? publishJson.requiredTags : undefined, schedule: publishJson.schedule, durationSec: publishJson.durationSec,
    });
    errors.push(...res.errors);
    warnings.push(...res.warnings);
  }
  return { valid: errors.length === 0, errors, warnings };
}

function checkMp4Faststart(filePath: string): { isMp4: boolean; faststart: boolean } {
  try {
    const { size } = fs.statSync(filePath);
    if (size < 16) return { isMp4: false, faststart: true };
    const buf = Buffer.alloc(Math.min(size, 1 << 20));
    const fd = fs.openSync(filePath, 'r');
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    if (bytesRead < 8 || buf.toString('latin1', 4, 8) !== 'ftyp') return { isMp4: false, faststart: true };

    for (let off = 0; off + 8 <= bytesRead; ) {
      let boxSize = buf.readUInt32BE(off);
      const type = buf.toString('latin1', off + 4, off + 8);
      if (type === 'moov' || type === 'mdat') return { isMp4: true, faststart: type !== 'mdat' };
      if (boxSize === 1) { if (off + 16 > bytesRead) break; boxSize = Number(buf.readBigUInt64BE(off + 8)); }
      if (boxSize < 8) break;
      off += boxSize;
    }
    return { isMp4: true, faststart: true };
  } catch {
    return { isMp4: false, faststart: true };
  }
}

function isSafeSubPath(rootDir: string, candidatePath: string): boolean {
  const root = path.resolve(rootDir), target = path.resolve(candidatePath);
  if (!target.startsWith(root + path.sep)) return false;
  try { return !fs.existsSync(target) || fs.realpathSync(target).startsWith(fs.realpathSync(root) + path.sep); } catch { return false; }
}

function resolveWorkbenchAssetToDisk(rawUrlOrPath?: string | null): string | null {
  if (!rawUrlOrPath || typeof rawUrlOrPath !== 'string') return null;
  let cleaned = rawUrlOrPath.trim().replace(/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(?=\/api\/assets\/)/i, '');
  if (!cleaned) return null;
  if (cleaned.startsWith('/api/assets/')) cleaned = cleaned.split('?')[0];

  const dataDir = getDataDir();
  for (const [prefix, base] of [
    ['/api/assets/uploads/', path.join(dataDir, 'media', 'uploads')],
    ['/api/assets/synthesized/', path.join(dataDir, 'media', 'synthesized')],
    ['/api/assets/incoming/', path.join(dataDir, 'incoming')],
  ] as const) {
    if (cleaned.startsWith(prefix)) {
      let relative: string;
      try { relative = decodeURIComponent(cleaned.slice(prefix.length)); }
      catch { throw new PrivacyError('素材地址无效。', 422); }
      const target = path.resolve(base, relative);
      if (relative.includes('\0') || relative.includes('\\') || relative.split('/').some(part => part === '..') ||
          path.isAbsolute(relative) || !isSafeSubPath(base, target)) throw new PrivacyError('素材地址不安全。', 403);
      if (!isExistingFile(target)) throw new PrivacyError('引用的工作台素材不存在。', 422);
      return assetSource(target);
    }
  }
  if (/^https?:\/\//i.test(cleaned) || cleaned.startsWith('data:')) return null;
  if (path.isAbsolute(cleaned)) return isExistingFile(cleaned) ? assetSource(path.resolve(cleaned)) : null;
  for (const root of [dataDir, process.cwd()]) {
    const target = path.resolve(root, cleaned);
    if (isSafeSubPath(root, target) && isExistingFile(target)) return assetSource(target);
  }
  return null;
}

function normalizeScheduleInput(raw?: string): string | undefined {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return undefined;
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/.test(s)) return `${s.replace(' ', 'T')}:00+08:00`;
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(s)) return `${s.replace(' ', 'T')}+08:00`;
  return s;
}

function splitTrailingTopics(rawBody: string): { body: string; topics: string[] } {
  const text = String(rawBody || '').replace(/\r\n/g, '\n').trim();
  if (!text) return { body: '', topics: [] };
  const lines = text.split('\n');
  const last = lines[lines.length - 1].trim();
  if (last && last.split(/\s+/).every(w => w.startsWith('#') && w.length > 1)) {
    return { body: lines.slice(0, -1).map(l => l.replace(/\s+$/, '')).join('\n').trim(), topics: (last.match(/#[^\s#]+/g) || []).map(t => t.slice(1)) };
  }
  return { body: text, topics: [] };
}

function mergeTagsUnique(...lists: Array<string[] | undefined>): string[] {
  const seen = new Set<string>();
  return lists.flatMap(l => (Array.isArray(l) ? l : []))
    .map(raw => String(raw || '').replace(/^#+/, '').trim())
    .filter(t => t && !seen.has(t) && (seen.add(t), true));
}

function walkRelativeFiles(rootDir: string): Set<string> {
  const files = new Set<string>();
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) files.add(path.relative(rootDir, full).split(path.sep).join('/'));
    }
  };
  walk(rootDir);
  return files;
}

export function probeVideoDurationSec(videoPath: string, ffmpegPath: string | null): number | undefined {
  const bins = [...(ffmpegPath ? [path.join(path.dirname(ffmpegPath), 'ffprobe')].filter(p => fs.existsSync(p)) : []), '/opt/homebrew/bin/ffprobe', '/usr/local/bin/ffprobe', 'ffprobe'];
  for (const bin of bins) {
    try {
      const sec = Math.round(Number(execFileSync(bin, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', videoPath], { stdio: 'pipe', timeout: 10000 }).toString().trim()));
      if (Number.isFinite(sec) && sec > 0) return sec;
    } catch {}
  }
  return undefined;
}

function classifyCoverBucket(cover: VariantCover): '3x4' | '4x3' | '16x9' | null {
  const r = String(cover.ratio || '').trim().toLowerCase();
  if (r === '3:4' || r === '3x4' || r === '9:16' || cover.usage === 'channels_vertical') return '3x4';
  if (r === '4:3' || r === '4x3' || r === '1:1' || cover.usage === 'channels_horizontal') return '4x3';
  if (r === '16:9' || r === '16x9' || r === '2.35:1') return '16x9';
  if (cover.width && cover.height && cover.height > 0) {
    const aspect = cover.width / cover.height;
    return aspect < 0.92 ? '3x4' : aspect >= 1.55 ? '16x9' : '4x3';
  }
  return null;
}

export function buildSourceMarkdown(params: { title: string; episode?: number; schedule?: string; hasVideo: boolean; platforms: Record<string, any>; wechat?: { title: string; body: string } }): string {
  const lines: string[] = [`# ${params.title}`, ''];
  if (params.episode) lines.push(`> 序号：${params.episode}`);
  if (params.schedule) lines.push(`> 定时发布：${params.schedule}`);
  if (params.hasVideo) lines.push('> 成品视频：成片.mp4');
  if (params.episode || params.schedule || params.hasVideo) lines.push('');

  const p = params.platforms;
  const hashLine = (arr?: string[]) => (arr?.length ? [arr.map(t => `#${t}`).join(' ')] : []);
  if (params.wechat) lines.push('## 公众号（手动发布）', '', '### ' + params.wechat.title, '', params.wechat.body, '');
  const sections: Array<[any, string, () => string[]]> = [
    [p.bilibili, '## 三、B站', () => ['**标题：**', p.bilibili.title || '', '**简介：**', p.bilibili.desc || '', '**标签：**', (p.bilibili.tags || []).map((t: string) => `#${t}`).join(' ')]],
    [p.xhs, '## 四、小红书', () => ['**标题：**', p.xhs.title || '', '**正文：**', p.xhs.body || '', ...hashLine(p.xhs.topics)]],
    [p.douyin, '## 五、抖音', () => ['**标题：**', p.douyin.title || '', '**正文：**', p.douyin.body || '', ...hashLine(p.douyin.topics)]],
    [p.channels, '## 六、视频号', () => ['**短标题：**', p.channels.shortTitle || '', '**描述：**', p.channels.body || '', ...hashLine(p.channels.topics)]],
    [p.youtube, '## 七、YouTube', () => ['**标题：**', p.youtube.title || '', '**简介：**', p.youtube.desc || '', '**标签：**', (p.youtube.tags || []).join(', ')]],
    [p.x, '## 八、X', () => [p.x.text || '']],
    [p.instagram, '## 九、Instagram', () => [p.instagram.caption || '']],
  ];
  for (const [data, heading, render] of sections) if (data) lines.push(heading, ...render(), '');
  return lines.join('\n').trimEnd() + '\n';
}

function validateWithFaststart(publishJson: MaitianPublishJson, bundleDir: string, existingFiles: Set<string>, videoRel: string | null): MaitianBundleValidationResult {
  const validation = validateMaitianBundleObject(publishJson, existingFiles);
  if (videoRel) {
    const fsCheck = checkMp4Faststart(path.join(bundleDir, videoRel));
    if (fsCheck.isMp4 && !fsCheck.faststart) {
      validation.errors.push(`成片 ${videoRel} 不是 faststart（moov 在文件尾），请用 ffmpeg -c copy -movflags +faststart 重新封装`);
      validation.valid = false;
    }
  }
  return validation;
}

/** Exports a Workbench ContentProject into `<dataDir>/maitian-bundles/<projectId>/` (v1 bundle). */
export function exportProjectToMaitianBundle(
  projectId: string,
  options: ExportMaitianBundleOptions = {},
  batch?: { title: string; variantIds: Set<string> },
): MaitianExportResult {
  if (!projectId || typeof projectId !== 'string' || /[/\\]|\.\./.test(projectId)) {
    throw Object.assign(new Error(`Invalid projectId: ${projectId}`), { statusCode: 400 });
  }
  const raw = db.getProject(projectId);
  if (!raw) throw Object.assign(new Error('未找到对应的内容项目'), { statusCode: 404 });
  if (options.expectedUpdatedAt && options.expectedUpdatedAt !== raw.updatedAt) throw new PrivacyError('项目已更新，请刷新后使用最新稿。', 409);
  if (options.platforms && !options.platforms.length) throw new PrivacyError('请至少选择一个平台。', 400);
  const destination = bundleDirectory(projectId);
  const publishJsonPath = bundlePath(destination, 'publish.json');
  const markdownPath = bundlePath(destination, '发布素材.md');
  const previous = fs.existsSync(publishJsonPath) ? bundleConfig(destination) : null;
  const skip = Object.fromEntries(Object.entries<any>(previous?.platforms || {}).filter(([, p]) => p?.skip).map(([k, p]) => [k, p.skip]));
  // Only the server-side compiler may select a generated batch. The ordinary
  // export endpoint keeps its original project scope and checks the raw title.
  const allVariants = (raw.variants || []).filter(v => !batch || batch.variantIds.has(v.id));
  const requested = options.platforms?.length ? new Set(options.platforms.map(normalizeMaitianPlatform)) : null;
  if (requested && [...requested].some(id => id !== 'gzh' && !Object.hasOwn(PLATFORMS, id))) {
    throw new PrivacyError('工程包包含不支持的目标平台。', 400);
  }
  const shouldInclude = (id: string, hasDirect: boolean) => (requested ? requested.has(id) : hasDirect);
  const latest = (platform: PlatformVariant['platform']) => {
    const v = allVariants.filter(v => v.platform === platform).sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0];
    return v && { id: v.id, title: v.title, content: v.content, threadPosts: v.threadPosts, tags: v.tags };
  };
  const selected = {
    xhs: shouldInclude('xhs', true) || requested?.has('instagram') ? latest('xiaohongshu') : undefined,
    douyin: shouldInclude('douyin', true) ? latest('douyin') : undefined,
    channels: shouldInclude('channels', true) ? latest('channels') : undefined,
    x: shouldInclude('x', true) || requested?.has('instagram') ? latest('x') : undefined,
    gzh: requested?.has('gzh') || requested?.has('youtube') || requested?.has('bilibili') ? latest('gzh') : undefined,
  };
  const selectedIds = new Set(Object.values(selected).map(v => v?.id).filter(Boolean));
  const variants = allVariants.filter(v => selectedIds.has(v.id));
  const needsMaster = requested ? [...requested].some(k => {
    if (k === 'instagram') return !selected.xhs?.content && !selected.x?.content;
    if (k === 'youtube' || k === 'bilibili') return !selected.gzh?.content;
    return !selected[k] || (!selected[k].content && !selected[k].threadPosts?.length);
  }) : !Object.values(selected).some(Boolean);
  const revs = raw.masterDraft.revisions;
  const current = (revs.find(r => r.rev === raw.masterDraft.currentRev) || revs[0])?.content || '';
  // Inspect full text BEFORE title/description truncation and before touching an old bundle.
  const safe = release('bundle', {
    id: raw.id, title: batch?.title ?? raw.title, selected, masterText: needsMaster ? current.trim() : '',
    requiredTags: options.requiredTags, schedule: options.schedule, skip,
  }, options.redactionConfirmed);
  const { masterText, selected: { xhs: xhsVar, douyin: douyinVar, channels: channelsVar, x: xVar, gzh: gzhVar } } = safe;
  const proj = { ...raw, title: safe.title };
  return stageBundle(destination, bundleDir => {
    fs.mkdirSync(bundlePath(bundleDir, '封面'), { recursive: true, mode: 0o700 });

    const ffmpeg = getFfmpegPath();

    const mediaIds = [...(requested || new Set(Object.keys(selected).filter(id => selected[id])))];
    if (!mediaIds.length) mediaIds.push('xhs', 'x');
    const videoFor = (id: string) => {
      const owner = variants.find(v => v.id === selected[id]?.id);
      return owner && [owner.videoPath, owner.videoUrl].map(resolveWorkbenchAssetToDisk).find(Boolean);
    };
    const useVideo = mediaIds.some(id => id !== 'gzh') || (options.forArticle===true && mediaIds.includes('gzh'));
    const resolvedVideo = useVideo ? [proj.baseVideo?.path, proj.baseVideo?.url].map(resolveWorkbenchAssetToDisk).find(Boolean)
      || mediaIds.map(videoFor).find(Boolean) || null : null;
    const targetVideo = path.join(bundleDir, '成片.mp4');
    const videoCopies = new Map<string, string>();
    if (resolvedVideo) {
      writeVideo(resolvedVideo, targetVideo, ffmpeg);
      videoCopies.set(resolvedVideo, '成片.mp4');
    }
    const hasVideo = Boolean(resolvedVideo && isNonEmptyFile(targetVideo));
    const durationSec = hasVideo ? probeVideoDurationSec(targetVideo, ffmpeg) || variants.find(v => v.duration > 0)?.duration : undefined;
    const inputs: CoverInput[] = [];
    for (const v of variants) for (const cov of v.covers || []) {
      if (cov.usage === 'body_image') continue;
      const file = resolveWorkbenchAssetToDisk(cov.url);
      if (file) inputs.push({ file, owner: normalizeMaitianPlatform(v.platform), preferred: classifyCoverBucket(cov) });
    }
    const extract = !inputs.length && hasVideo && mediaIds.some(id => id !== 'x');
    const frame = path.join(bundleDir, '.frame.png');
    if (extract) {
      extractCoverFrame(targetVideo, durationSec || 0, frame, ffmpeg);
      inputs.push({ file: frame, owner: 'frame' });
    }
    const { covers: coversMap, byPlatform } = makeCovers(bundleDir, inputs, mediaIds, ffmpeg);
    if (extract) fs.rmSync(frame);
    const coversCopied = Object.values(coversMap);

    const platformsOut: Record<string, any> = {};

    if (shouldInclude('bilibili', false)) {
      const split = splitTrailingTopics((gzhVar?.content || masterText || '').trim());
      platformsOut.bilibili = { title: sliceCp((gzhVar?.title || proj.title || '').trim(), 80), desc: sliceCp(split.body, 2000), tags: mergeTagsUnique(gzhVar?.tags, split.topics).slice(0, 10).map(t => sliceCp(t, 20)) };
    }
    if (shouldInclude('xhs', Boolean(xhsVar))) {
      const split = splitTrailingTopics(xhsVar ? xhsVar.content || '' : masterText);
      platformsOut.xhs = { title: xhsVar ? (xhsVar.title || proj.title || '').trim() : sliceCp((proj.title || '').trim(), 20), body: xhsVar ? split.body : sliceCp(split.body || proj.title || '', 980), topics: mergeTagsUnique(xhsVar?.tags, split.topics) };
    }
    if (shouldInclude('douyin', Boolean(douyinVar))) {
      const split = splitTrailingTopics(douyinVar ? douyinVar.content || '' : masterText);
      const topics = mergeTagsUnique(douyinVar?.tags, split.topics);
      platformsOut.douyin = { title: douyinVar ? (douyinVar.title || proj.title || '').trim() : sliceCp((proj.title || '').trim(), 30), body: douyinVar ? split.body : sliceCp(split.body, 980), topics: douyinVar ? topics : topics.slice(0, 5) };
    }
    if (shouldInclude('channels', Boolean(channelsVar))) {
      const split = splitTrailingTopics(channelsVar ? channelsVar.content || '' : masterText);
      let st = sliceCp((proj.title || '').trim(), 16);
      if (codePointLen(st) > 0 && codePointLen(st) < 6) st = sliceCp(`${st}｜实测分享`, 16);
      platformsOut.channels = { shortTitle: channelsVar ? (channelsVar.title || proj.title || '').trim() : st, body: channelsVar ? split.body : sliceCp(split.body, 980), topics: mergeTagsUnique(channelsVar?.tags, split.topics) };
    }
    if (shouldInclude('youtube', false)) {
      const split = splitTrailingTopics((gzhVar?.content || masterText || '').replace(/^>\s?/gm, '').replace(/[<>]/g, '').trim());
      const tags: string[] = [];
      for (const t of mergeTagsUnique(gzhVar?.tags, split.topics)) { if ([...tags, t].join(',').length > 500) break; tags.push(t); }
      platformsOut.youtube = { title: sliceCp((gzhVar?.title || proj.title || '').replace(/[<>]/g, '').trim(), 100), desc: sliceCp(split.body, 5000), tags };
    }
    if (shouldInclude('x', Boolean(xVar))) {
      platformsOut.x = { covers: [], text: (xVar ? xVar.content || (Array.isArray(xVar.threadPosts) ? xVar.threadPosts.join('\n\n') : '') || xVar.title : masterText || proj.title || '').trim() };
    }
    if (shouldInclude('instagram', false)) {
      platformsOut.instagram = { caption: sliceCp((xhsVar?.content || xVar?.content || masterText || proj.title || '').trim(), 2200) };
    }
    const wechat = requested?.has('gzh')
      ? { title: sliceCp(gzhVar?.title || proj.title, 64), body: gzhVar?.content || masterText, ...byPlatform.gzh } : undefined;
    if (!Object.keys(platformsOut).length && !wechat) {
      const fallbackText = (masterText || proj.title || '').trim();
      const split = splitTrailingTopics(fallbackText);
      platformsOut.x = { covers: [], text: fallbackText };
      platformsOut.xhs = { title: sliceCp((proj.title || '未命名项目').trim(), 20), body: sliceCp(split.body || proj.title || '草稿内容', 980), topics: split.topics };
    }

    const requiredTags = (typeof safe.requiredTags === 'string' ? safe.requiredTags.split(/[,，\s]+/) : safe.requiredTags || [])
      .map(t => String(t).replace(/^#+/, '').trim()).filter(Boolean);
    for (const [id, entry] of Object.entries(platformsOut)) {
      Object.assign(entry, byPlatform[id] || { covers: [] });
      const src = videoFor(id);
      if (src && src !== resolvedVideo) {
        if (!videoCopies.has(src)) {
          const rel = `成片-${id}.mp4`;
          writeVideo(src, path.join(bundleDir, rel), ffmpeg);
          videoCopies.set(src, rel);
        }
        entry.video = videoCopies.get(src);
      }
      for (const field of ['topics', 'tags']) {
        if (Array.isArray(entry[field]) && requiredTags.length) {
          const spec = PLATFORMS[id];
          const limit = spec.maxTopics || spec.tags?.max || Infinity;
          entry[field] = mergeTagsUnique(requiredTags, entry[field]).slice(0, Math.max(limit, requiredTags.length));
        }
      }
    }
    const schedule = normalizeScheduleInput(safe.schedule);
    const episode = typeof options.episode === 'number' && Number.isFinite(options.episode) && options.episode > 0 ? Math.floor(options.episode) : undefined;
    for (const [k, flag] of Object.entries(safe.skip)) if (Object.hasOwn(platformsOut, k)) platformsOut[k].skip = flag;
    const prepared: MaitianPublishJson = {
      version: 1, id: proj.id, ...(wechat ? { articleDraft: wechat } : {}), ...(extract ? { coverFromVideo: true } : {}),
      ...(!batch ? { sourceUpdatedAt: raw.updatedAt } : {}), ...(episode ? { episode } : {}), name: proj.title, source_backup: '发布素材.md',
      video: hasVideo ? '成片.mp4' : null, ...(durationSec ? { durationSec } : {}), requiredTags,
      ...(schedule ? { schedule } : {}), covers: coversMap, platforms: platformsOut,
    };
    const { publishJson, markdown } = release('bundle', {
      publishJson: prepared, markdown: buildSourceMarkdown({ title: proj.title, episode, schedule, hasVideo, platforms: platformsOut, wechat }),
    }, options.redactionConfirmed);
    fs.writeFileSync(path.join(bundleDir, '发布素材.md'), markdown, { mode: 0o600, flag: 'wx' });
    fs.writeFileSync(path.join(bundleDir, 'publish.json'), JSON.stringify(publishJson, null, 2) + '\n', { mode: 0o600, flag: 'wx' });

    const validation = validateWithFaststart(publishJson, bundleDir, walkRelativeFiles(bundleDir), hasVideo ? '成片.mp4' : null);
    if (extract) validation.warnings.push('封面由视频取帧生成，请检查各个比例的画面。');
    return {
      projectId: proj.id, projectTitle: proj.title, bundleDir: destination, publishJsonPath, markdownPath, publishJson,
      hasVideo, coversCopied, platforms: [...Object.keys(platformsOut), ...(wechat ? ['gzh'] : [])], ...(schedule ? { schedule } : {}), ...(episode ? { episode } : {}),
      validation, updatedAt: bundleVersion(bundleDir),
    };
  });
}

/** Scans `<dataDir>/maitian-bundles`, validates against disk files, and returns newest-first summaries. */
export function listMaitianBundles(): MaitianBundleSummary[] {
  const bundlesRoot = path.join(getDataDir(), 'maitian-bundles');
  if (!fs.existsSync(bundlesRoot)) return [];

  const summaries: MaitianBundleSummary[] = [];
  for (const entry of fs.readdirSync(bundlesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const bundleDir = path.join(bundlesRoot, entry.name);
    const publishJsonPath = path.join(bundleDir, 'publish.json');
    if (!fs.existsSync(publishJsonPath)) continue;

    try {
      const updatedAt = bundleVersion(bundleDir);
      const publishJson = bundleConfig(bundleDirectory(bundleDir)) as MaitianPublishJson;
      const existingFiles = walkRelativeFiles(bundleDir);
      const hasVideo = Boolean(publishJson.video && existingFiles.has(publishJson.video));
      const validation = validateWithFaststart(publishJson, bundleDir, existingFiles, hasVideo ? publishJson.video : null);
      const covers = publishJson.covers || {};
      const projectId = publishJson.id || entry.name;
      const projectTitle = publishJson.name || db.getProject(projectId)?.title || projectId;

      summaries.push({
        id: projectId, projectId, projectTitle, name: projectTitle,
        ...(publishJson.episode ? { episode: publishJson.episode } : {}),
        ...(publishJson.schedule ? { schedule: publishJson.schedule } : {}),
        bundleDir, publishJsonPath, markdownPath: path.join(bundleDir, '发布素材.md'),
        hasMarkdown: existingFiles.has('发布素材.md'), hasVideo, videoFile: hasVideo ? publishJson.video : null,
        covers, coversCopied: Object.values(covers).filter(rel => rel && existingFiles.has(rel)),
        platforms: [...Object.keys(publishJson.platforms || {}).filter(id => !publishJson.platforms[id]?.skip), ...(publishJson.articleDraft ? ['gzh'] : [])], publishJson, validation,
        updatedAt,
      });
    } catch {}
  }
  return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
