import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { collectEvidence } from './maitianEvidence.js';
import { articleEdition,articleAssets,sourceVideo } from './maitianArticle.js';
import { isIllustrated } from '../../src/maitianArticle.js';
import { adaptVideoSnapshot, identifyVideo } from './maitianVideo.js';
import { adapt, extractCoverFrame, formats } from './maitianCovers.js';
import { inspectImageDimensions } from './handoff.js';
import { getFfmpegPath } from './video.js';
import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getDataDir } from '../db.js';
import { bundleConfig, bundleDirectory, bundlePath, bundleVersion, checkedBundle, snapshotForWorker } from './redaction/bundle.js';
import { checkVideoContainer, inspectBundleAsset, writeVideo } from './redaction/media.js';
import { PrivacyError } from './redaction-gateway.js';
import { privacyFailure, RedactionBlocked, release } from './redaction/policy.js';
import { exportProjectToMaitianBundle, probeVideoDurationSec, type ExportMaitianBundleOptions, type MaitianExportResult } from './maitianBundle.js';
import { assertTargets, type Target } from './maitianPlan.js';

type Request =
  | { op: 'ingest'; file: string; output: string }
  | { op: 'export'; id: string; options: ExportMaitianBundleOptions }
  | { op:'evidence';dir:string;version:string }
  | { op:'article'; dir:string; version:string; payload?:any; ai:boolean }
  | { op: 'identify'; dir:string; targets:Target[] }
  | { op: 'snapshot'; dir: string; targets: Target[] }
  | { op: 'open'; dir: string; platforms: string[] }
  | { op: 'preview'; dir: string; key: string; ratio?: string };

// Reuse the same adapter for preview and upload. Only a private snapshot
// may be extended, never a manually assembled source bundle.
function materializeArticle(dir: string, config: any) {
  const article = config.platforms.gzh;
  if (!article?.coverKeys || isIllustrated(article)) return;
  for (const ratio of ['235x100', '1x1'] as const) {
    const source = article.coverKeys?.[ratio];
    if (!source || source === ratio) continue;
    const rel = 'article-' + ratio + '.jpg';
    const dest = bundlePath(dir, rel);
    if (fs.existsSync(dest)) throw new PrivacyError('封面文件名冲突，请检查工程包。', 409);
    adapt(bundlePath(dir, config.covers[source]), dest, ratio, getFfmpegPath());
    config.covers[ratio] = rel;
    article.coverKeys[ratio] = ratio;
  }
  fs.writeFileSync(bundlePath(dir, 'publish.json'), JSON.stringify(release('autofill', config)), { mode: 0o600 });
}

function prepare(req: Request) {
  if (req.op === 'ingest') {
    const ffmpeg = getFfmpegPath();
    writeVideo(req.file, req.output, ffmpeg);
    return { durationSec: probeVideoDurationSec(req.output, ffmpeg) };
  }
  if (req.op === 'export') return exportProjectToMaitianBundle(req.id, req.options);
  const dir = bundleDirectory(req.dir);
  if (req.op==='evidence'){
    if(bundleVersion(dir)!==req.version)throw new PrivacyError('工程包已变化，未开始取材。',409);
    return collectEvidence(dir,true);
  }
  if (req.op === 'article') return articleEdition(dir,req.version,req.payload,req.ai);
  if (req.op === 'open') return checkedBundle(dir, 'bundle-open', { platforms: req.platforms }).config;
  if (req.op === 'preview') {
    const b = bundleConfig(dir);
    const frame=/^frame:(xhs|douyin|channels|bilibili)$/.exec(req.key)?.[1];
    if (frame && ['3x4','4x3'].includes(req.ratio)) {
      const p=b.platforms[frame];
      if (!p || p.skip) throw new PrivacyError('找不到该平台的成片。',404);
      const video=bundlePath(dir,p.video||b.video);
      checkVideoContainer(video);
      const temp=fs.mkdtempSync(path.join(os.tmpdir(),'maitian-preview-'));
      try {
        const src=path.join(temp,'frame.png'),dest=path.join(temp,'cover.jpg'),ff=getFfmpegPath();
        extractCoverFrame(video,probeVideoDurationSec(video,ff)||0,src,ff);
        adapt(src,dest,req.ratio as '3x4'|'4x3',ff,true);
        return {image:'data:image/jpeg;base64,'+fs.readFileSync(dest).toString('base64')};
      } finally { fs.rmSync(temp,{recursive:true,force:true}); }
    }
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(req.key) || !Object.hasOwn(b.covers || {}, req.key)) throw new PrivacyError('找不到这张封面。', 404);
    const file = bundlePath(dir, b.covers[req.key]);
    inspectBundleAsset(file, false, 'bundle-open');
    const ratio=req.ratio as keyof typeof formats;
    const size=inspectImageDimensions(file);
    const dims=Object.hasOwn(formats,ratio) ? formats[ratio] : null;
    if (dims && (Math.abs(size.width/size.height-dims[0]/dims[1]) >= .002 || size.width < dims[0]/2 ||
        size.height < dims[1]/2 || fs.statSync(file).size > 3*1024**2 ||
        (['235x100','1x1'].includes(ratio) && req.ratio!==req.key && !/^wx(wide|square)$/.test(req.key)))) {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maitian-preview-'));
      try {
        const dest = path.join(tmp, 'cover.jpg');
        adapt(file, dest, ratio, getFfmpegPath(),true);
        return { image: 'data:image/jpeg;base64,' + fs.readFileSync(dest).toString('base64') };
      } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    }
    const mime = { jpg: 'jpeg', jpeg: 'jpeg', png: 'png', webp: 'webp', gif: 'gif' }[path.extname(file).slice(1).toLowerCase()];
    if (!mime) throw new PrivacyError('封面格式不受支持。', 422);
    return { image: `data:image/${mime};base64,${fs.readFileSync(file).toString('base64')}` };
  }
  assertTargets(dir, bundleConfig(dir), req.targets);
  if (req.op === 'identify') {
    const info = identifyVideo(bundlePath(dir,req.targets[0].video));
    assertTargets(dir, bundleConfig(dir), req.targets);
    return info;
  }
  const inspected = checkedBundle(dir, 'autofill', {
    platforms: req.targets.map(t => t.id), forSnapshot: true, coverOnly: req.targets.every(t => t.reconcile || (t.coverOnly && !t.direct)), direct:req.targets.some(t=>t.direct),
  });
  const snapshot = snapshotForWorker(inspected);
  try {
    materializeArticle(snapshot.dir, inspected.config);
    const article=inspected.config.platforms.gzh;
    if (isIllustrated(article)) {
      if ((article as any).assetDigest!==articleAssets(snapshot.dir,inspected.config,true).digest)
        throw new PrivacyError('文章和配图已经变化，请重新排版。',409);
      if (req.targets.some(t=>t.id==='gzh' && t.direct && !t.reconcile)) {
        const info=identifyVideo(sourceVideo(dir,bundleConfig(dir)));
        if(info.identity!==article.sourceKey || info.duration!==article.duration)
          throw new PrivacyError('文章和当前成片不一致，请重新取帧。',409);
      }
    }
    const direct = req.targets.find(t => t.id!=='gzh' && t.direct && !t.reconcile);
    if (direct) adaptVideoSnapshot(snapshot.dir,inspected.config,direct.duration);
    assertTargets(dir, bundleConfig(dir), req.targets);
    return snapshot.dir;
  } catch (error) { snapshot.cleanup(); throw error; }
}

// A short-lived local process isolates ffmpeg, optical checks and file copies
// from the UI / health / stop endpoints. It has no network or browser duties.
const self = fileURLToPath(import.meta.url);
if (process.send && process.argv[1] === self) {
  process.once('disconnect', () => process.exit(0));
  process.on('message', (req: Request) => {
    try {
      const result = prepare(req);
      if (process.connected) process.send!({ result });
      else if (req.op === 'snapshot') removeSnapshot(result);
    } catch (error) {
      if (process.connected) process.send!({ ...privacyFailure(error),
        blockedCovers: req.op === 'snapshot' ? (error as any)?.blockedCovers : undefined,
        status: error instanceof PrivacyError ? error.statusCode : 500 });
    }
  });
}

let child: ChildProcess | undefined;
let idleTimer: NodeJS.Timeout | undefined;
let tail: Promise<unknown> = Promise.resolve();
let owner = '';

export function removeSnapshot(dir: string) {
  if (path.dirname(dir) !== path.join(getDataDir(), 'maitian-bundles') || !/^\.autofill-[a-zA-Z0-9]+$/.test(path.basename(dir))) return;
  fs.rmSync(dir, { recursive: true, force: true });
}

function request<T>(req: Request, signal?: AbortSignal): Promise<T> {
  const task = tail.then(() => new Promise<T>((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('已停止'));
    const key = JSON.stringify([getDataDir(), process.env.WORKBENCH_REDACTION_RULES, process.env.WORKBENCH_POSTS_DIR]);
    clearTimeout(idleTimer);
    if (child && key !== owner && child.connected) child.disconnect();
    if (!child?.connected) {
      const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
        /^(?:HOME|USER|PATH|TMPDIR|LANG|LC_ALL|TZ|NODE_ENV|WORKBENCH_(?:DATA_DIR|REDACTION_RULES|POSTS_DIR|SKILLS_DIR))$/.test(k)));
      child = fork(self, [], { execArgv: ['--import', 'tsx'], env: { ...env, WORKBENCH_DATA_DIR: getDataDir(), ENABLE_MODEL_API: 'false' },
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
      owner = key;
      child.on('error', () => {});
    }
    const worker = child;
    worker.ref();
    worker.channel?.ref();
    let ended = false;
    const finish = () => {
      if (ended) return false;
      ended = true;
      clearTimeout(timer);
      worker.removeListener('message', receive);
      worker.removeListener('error', failed);
      worker.removeListener('exit', failed);
      worker.unref();
      worker.channel?.unref();
      idleTimer = setTimeout(() => { if (worker.connected) worker.disconnect(); }, 5 * 60 * 1000);
      idleTimer.unref();
      return true;
    };
    function failed() {
      if (!finish()) return;
      if (child === worker) child = undefined;
      if (worker.connected) worker.kill();
      reject(new PrivacyError('素材准备进程中断，请重试该平台。', 503));
    }
    function receive(msg: any) {
      if (!finish()) return;
      if (msg.error) {
        const error = msg.counts && /^REDACTION_(MEDIA_)?BLOCKED$/.test(msg.code)
          ? new RedactionBlocked(msg.counts, msg.code === 'REDACTION_MEDIA_BLOCKED')
          : new PrivacyError(msg.error, msg.status, msg.code);
        if (req.op === 'snapshot' && Array.isArray(msg.blockedCovers)) Object.assign(error, { blockedCovers: msg.blockedCovers });
        return reject(error);
      }
      if (signal?.aborted) {
        if (req.op === 'snapshot') removeSnapshot(msg.result);
        return reject(new Error('已停止'));
      }
      resolve(msg.result);
    }
    const timer = setTimeout(failed, (req.op==='evidence'?25:10) * 60 * 1000);
    worker.once('message', receive);
    worker.once('exit', failed);
    worker.once('error', failed);
    worker.send(req, err => { if (err) failed(); });
  }));
  tail = task.catch(() => {});
  return task;
}

const exportsInProgress = new Map<string, Promise<MaitianExportResult>>();
export function exportingProject(id: string) {
  return [...exportsInProgress.keys()].some(key => JSON.parse(key)[1] === id);
}
export function prepareExport(id: string, options: ExportMaitianBundleOptions) {
  const key = JSON.stringify([getDataDir(), id, options]);
  const pending = exportsInProgress.get(key);
  if (pending) return pending;
  const task = request<MaitianExportResult>({ op: 'export', id, options }).finally(() => exportsInProgress.delete(key));
  exportsInProgress.set(key, task);
  return task;
}
export const prepareEvidence = (dir:string,version:string) =>
  request<ReturnType<typeof collectEvidence>>({op:'evidence',dir,version});
export const prepareArticle = (dir:string,version:string,payload?:any,ai=false) =>
  request<string>({op:'article',dir,version,payload,ai});
export const prepareIngest = (file: string, output: string) =>
  request<{ durationSec?: number }>({ op: 'ingest', file, output });
export const prepareIdentity = (dir: string, targets:Target[], signal: AbortSignal) =>
  request<{identity:string;duration:number}>({op:'identify',dir,targets},signal);
export const prepareSnapshot = (dir: string, targets: Target[], signal: AbortSignal) =>
  request<string>({ op: 'snapshot', dir, targets }, signal);
export const prepareOpen = (dir: string, platforms: string[]) => request<any>({ op: 'open', dir, platforms });
export const previewCover = (dir: string, key: string, ratio?: string) => request<{ image: string }>({ op: 'preview', dir, key, ratio });
