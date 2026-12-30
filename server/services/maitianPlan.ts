import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { channels, domestic, names, platformDraft, videoRequired, type Channel } from '../../src/maitian.js';
import { isIllustrated } from '../../src/maitianArticle.js';
import { bundlePath, selectedMedia } from './redaction/bundle.js';
import { validateMaitianBundleObject } from './maitianBundle.js';
import { PrivacyError } from './redaction-gateway.js';

export function requestedPlatforms(config: any, requested?: string[]): Channel[] {
  if (requested !== undefined && (!Array.isArray(requested) || !requested.length)) throw new PrivacyError('请至少选择一个平台。', 400);
  const ids = requested ? requested.map(id => ({ xiaohongshu: 'xhs', twitter: 'x', yt: 'youtube', wechat: 'gzh', mp: 'gzh' }[id] || id))
    : channels.filter(id => (config.platforms[id] || (id === 'gzh' && config.articleDraft)) && !platformDraft(config, id)?.skip);
  if (!ids.length || ids.some(id => !channels.includes(id as Channel))) throw new PrivacyError('没有可用的目标平台，请检查选择。', 400);
  return [...new Set(ids as Channel[])];
}

export interface Target {
  id: Channel; video: string | null; bytes: number; fingerprint: string;
  problem?: string; coverOnly?: boolean; inspectOnly?: boolean; videoStamp?: string;
  identity?: string; duration?: number; reconcile?: boolean; direct?: boolean;
}

// This is a deduplication key, never a substitute for the output checks.
// Check again in the media process before and after staging a batch.
export function planTarget(dir: string, config: any, id: Channel, direct = false): Target {
  try { return inspectPlatform(dir, config, id, direct); }
  catch (error: any) {
    if (error instanceof PrivacyError || ['EACCES', 'EPERM', 'ENOENT', 'ENOTDIR', 'ELOOP'].includes(error?.code)) {
      return { id, video: null, bytes: 0, fingerprint: '', problem: '视频或封面引用无效，请在原工程包核对素材。' };
    }
    throw error;
  }
}

function inspectPlatform(dir: string, config: any, id: Channel, direct: boolean): Target {
  const problem = (why: string): Target => ({ id, video: null, bytes: 0, fingerprint: '', problem: why });
  const entry = platformDraft(config, id);
  if (!entry || entry.skip) return problem('这个包没有启用该平台，请更换素材或重新生成。');
  if (direct && id==='gzh' && (!isIllustrated(entry)||(entry as any).derivedFrom||!(entry as any).assetDigest))
    return problem('请先根据视频生成公众号长文与配图，不能用视频简介发表。');
  const b = selectedMedia(config, [id], false, direct);
  const p = b.platforms[id];
  if (!p.video && videoRequired(id)) return problem('缺少视频，请在原项目中关联成片。');
  if (id === 'gzh' && (typeof p.title !== 'string' || !p.title.trim() || typeof p.body !== 'string' || !p.body.trim())) return problem('需要公众号标题和正文。');
  if (id === 'x' && ['article', 'article+quote'].includes(p.mode)) return problem('X 长文请使用原扩展的长文入口，避免误填成短帖。');
  const errors = validateMaitianBundleObject(b).errors;
  if (errors.length) return problem(errors[0].replace(/^.{1,10}：/, '').slice(0, 120));
  const stamp = createHash('sha256').update(JSON.stringify(b));
  let bytes = 0, videoStamp: string | undefined;
  // Track the article's source cut for races, without sending video
  // bytes to WeChat or to the browser upload worker.
  const articleSource=direct && id==='gzh' ? config.video : undefined;
  if(articleSource)stamp.update(articleSource);
  for (const file of new Set([p.video, articleSource, ...Object.values(b.covers)])) {
    if (!file) continue;
    const st = fs.statSync(bundlePath(dir, file), { throwIfNoEntry: false });
    if (!st?.isFile() || !st.size) return problem(file === p.video ? '视频文件不存在或为空，请检查成片。' : '缺少封面文件，请在原项目中补齐。');
    stamp.update(JSON.stringify([st.size, st.ino, st.mtimeMs, st.ctimeMs]));
    if (file === p.video) {
      bytes = st.size;
      videoStamp = createHash('sha256').update(JSON.stringify([file, st.size, st.ino, st.mtimeMs, st.ctimeMs])).digest('hex');
    }
  }
  return { id, video: p.video, bytes, videoStamp, direct, fingerprint: stamp.digest('hex') };
}

export function assertTargets(dir: string, config: any, targets: Target[]) {
  for (const target of targets) {
    if (!target.fingerprint || planTarget(dir, config, target.id, target.direct).fingerprint !== target.fingerprint) {
      throw new PrivacyError(`${names[target.id]}的文案或素材已变化，请检查后重新开始。`, 409);
    }
  }
}

// Short videos and text are ready first. Share one snapshot of each cut
// among its platforms, while they independently fill and monitor their tabs.
export function groupTargets(targets: Target[]) {
  const groups = new Map<string, Target[]>();
  for (const target of targets.filter(t => !t.problem)) {
    const key = JSON.stringify([!!target.coverOnly, target.video, target.direct && target.id==='gzh']);
    const group = groups.get(key) || [];
    group.push(target);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) =>
    (a[0].coverOnly ? 0 : a[0].bytes) - (b[0].coverOnly ? 0 : b[0].bytes) ||
    Number(domestic(a[0].id)) - Number(domestic(b[0].id)));
}
