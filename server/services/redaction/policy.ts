import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { getDataDir, type PlatformVariant } from '../../db.js';
import { localRaster } from './asset-source.js';
import { inspectRaster } from './optical.js';
import { PrivacyError, safePayload, type Counts, type RedactionReport } from '../redaction-gateway.js';

type Channel = 'markdown' | 'today' | 'matrix' | 'handoff' | 'source' | 'bundle' | 'bundle-open' |
  'autofill' | 'ready' | 'publish' | 'clipboard' | 'download' | 'share' | 'voice' | 'image' | 'cloud' | 'search';
export class RedactionBlocked extends PrivacyError {
  constructor(public counts: Counts, image = false) {
    super(image ? '图片含疑似敏感文字或二维码，请更换安全图片后重试。'
      : '检测到敏感内容，已拦截。请先在脱敏复核面板中应用匿名文本。', 422, image ? 'REDACTION_MEDIA_BLOCKED' : 'REDACTION_BLOCKED');
  }
}

function audit(channel: Channel, counts: Counts, decision: 'blocked' | 'anonymized' | 'warning') {
  // No user-supplied reason, document IDs, paths, excerpts, prompts, or hashes.
  const record = { eventId: randomUUID(), at: new Date().toISOString(), channel, decision, counts };
  let fd: number | undefined;
  try {
    const file = path.join(getDataDir(), 'redaction-audit.jsonl');
    const flags = fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
    fd = fs.openSync(file, flags, 0o600);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error();
    fs.writeFileSync(fd, JSON.stringify(record) + '\n');
    fs.fsyncSync(fd);
  } catch {
    throw new PrivacyError('脱敏审计不可用，已停止输出。', 503, 'REDACTION_AUDIT_UNAVAILABLE');
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}

// A text confirmation cannot remove identifiers from pixels.
export function releaseRaster(channel: Channel, bytes: Buffer) {
  const counts = inspectRaster(bytes);
  if (!Object.keys(counts).length) return;
  audit(channel, counts, 'blocked');
  throw new RedactionBlocked(counts, true);
}

function checkImageUrls(channel: Channel, urls: string[]) {
  for (const url of new Set(urls)) {
    const bytes = localRaster(url);
    if (bytes) releaseRaster(channel, bytes);
  }
}

// Confirmation permits only a re-scanned, anonymous copy. No branch can override
// the gate to send the original. All calls precede file, network and KPI writes.
export function release<T>(channel: Channel, payload: T, confirmed = false): T {
  const result = safePayload(payload);
  if (result.level === 'BLOCK') {
    audit(channel, result.counts, confirmed === true ? 'anonymized' : 'blocked');
    if (confirmed !== true) throw new RedactionBlocked(result.counts);
  } else if (result.level === 'WARN') audit(channel, result.counts, 'warning');
  if (!['image', 'search', 'voice', 'cloud'].includes(channel)) {
    const urls: string[] = [];
    function collect(content: unknown) {
      if (content && typeof content === 'object') return Object.values(content).forEach(collect);
      if (typeof content !== 'string' || (!content.includes('![') && !/<img/i.test(content))) return;
      for (const hit of content.matchAll(/<img\b[^<>]*?\ssrc\s*=\s*(?:"([^"<>]+)"|'([^'<>]+)'|([^\s"'<>]+))|!\[[^\]\n]*\]\(\s*<?([^)>\s]+)/gi)) {
        urls.push(hit[1] || hit[2] || hit[3] || hit[4]);
      }
    }
    collect(payload);
    checkImageUrls(channel, urls);
  }
  return result.value;
}

export function checkVariant(variant: Partial<PlatformVariant>, projectTitle: string, externalUrl?: string) {
  if (variant.status !== 'ready' && variant.status !== 'published') return;
  const { title, content, candidateTitles, tags, threadPosts, cardTexts, cardPageTexts, covers, bodyImages, videoName, videoUrl, channelsProfiles } = variant;
  release(variant.status === 'published' ? 'publish' : 'ready', {
    title: title || projectTitle, content, candidateTitles, tags, threadPosts, cardTexts, cardPageTexts,
    covers, bodyImages, videoName, videoUrl, channelsProfiles, externalUrl, quote: variant.notes?.startsWith('引用链接: ') ? variant.notes : undefined,
  });
  checkImageUrls(variant.status === 'published' ? 'publish' : 'ready', [...(covers || []), ...(bodyImages || [])].map(item => item.url));
}

export function privacyFailure(error: unknown) {
  if (error instanceof RedactionBlocked) return { error: error.message, code: error.code, level: 'BLOCK', counts: error.counts };
  if (error instanceof PrivacyError) return { error: error.message, code: error.code };
  return { error: '脱敏检查失败，已停止输出。', code: 'REDACTION_FAILED' };
}

// A local reviewer needs positions, not a second copy of a secret. Preserve
// line numbering while removing all credential spans from the "before" side.
export function reviewReport(report: RedactionReport) {
  const secrets = new Map<number, RedactionReport['hits']>();
  for (const hit of report.hits) {
    if (hit.category !== 'credential') continue;
    if (!secrets.has(hit.line)) secrets.set(hit.line, []);
    secrets.get(hit.line)!.push(hit);
  }
  const hidden = '••••••';
  return {
    ...report,
    hits: report.hits.map(hit => hit.category === 'credential' ? { ...hit, original: hidden } : hit),
    diff: report.diff.map(row => {
      const hits = secrets.get(row.line);
      if (!hits) return row;
      const chunks: string[] = [];
      let cursor = 0;
      for (const hit of hits) {
        const offset = hit.column - 1;
        chunks.push(row.before.slice(cursor, offset), hidden);
        cursor = offset + hit.original.length;
      }
      chunks.push(row.before.slice(cursor));
      return { ...row, before: chunks.join('') };
    }),
  };
}
