import fs from 'node:fs';
import path from 'node:path';
import { isIllustrated, validateArticle } from '../../../src/maitianArticle.js';
import { platformDraft, coverKey } from '../../../src/maitian.js';
import { getDataDir } from '../../db.js';
import { PrivacyError } from '../redaction-gateway.js';
import { release } from './policy.js';
import { inspectBundleAsset, writeVideo, checkVideoContainer } from './media.js';
import { getFfmpegPath } from '../video.js';

const forbidden = () => new PrivacyError('工程包或素材路径不安全，已停止分发。', 403);
export function bundleDirectory(target: string) {
  const root = path.resolve(getDataDir(), 'maitian-bundles');
  const dir = path.isAbsolute(target) ? path.resolve(target) : path.resolve(root, target);
  if (path.dirname(dir) !== root || path.basename(dir).startsWith('.') ||
      fs.lstatSync(root, { throwIfNoEntry: false })?.isSymbolicLink() ||
      fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) throw forbidden();
  return dir;
}

export function bundlePath(dir: string, relative: string) {
  if (!relative || typeof relative !== 'string' || path.isAbsolute(relative) || relative.includes('\\') ||
      relative.split('/').some(part => !part || part === '.' || part === '..')) throw forbidden();
  let current = dir;
  for (const part of relative.split('/')) {
    current = path.join(current, part);
    const st = fs.lstatSync(current, { throwIfNoEntry: false });
    if (st?.isSymbolicLink() || (st?.isFile() && st.nlink > 1)) throw forbidden();
  }
  return current;
}

// Date-valued mtime rounds to the nearest ms on macOS. Always use
// mtimeMs for both the optimistic lock and the value sent to clients.
export function bundleVersion(dir: string) {
  return new Date(fs.statSync(bundlePath(dir, 'publish.json')).mtimeMs).toISOString();
}

export function bundleConfig(dir: string) {
  const file = bundlePath(dir, 'publish.json');
  if (!fs.existsSync(file)) throw new PrivacyError('未找到发布工程配置。', 404);
  try {
    if (fs.statSync(file).size > 4 * 1024 * 1024) throw new Error();
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!value || !value.platforms || typeof value.platforms !== 'object') throw new Error();
    return value;
  } catch { throw new PrivacyError('发布工程配置损坏，已停止分发。', 422); }
}

export function selectedMedia(source: any, ids: string[], coverOnly = false, direct = false) {
  const platforms: Record<string, any> = {};
  const covers: Record<string, string> = {};
  if (!ids.length) throw forbidden();
  for (const id of ids) {
    const entry = platformDraft(source, id);
    if (!entry || entry.skip || !/^(bilibili|xhs|douyin|channels|youtube|x|gzh)$/.test(id)) throw forbidden();
    const video = coverOnly || id === 'gzh' ? null : entry.video || source.video || null;
    let keys = entry.covers ?? [];
    // Older handoffs can provide global designs without declaring a slot
    // per editor. Resolve only known cover keys within this same package.
    if (direct && Array.isArray(keys) && id !== 'x' && id !== 'gzh') {
      const needed = id === 'xhs' ? ['3x4'] : id === 'bilibili' ? ['4x3'] : ['4x3','3x4'];
      const extra = needed.filter(k => !keys.includes(k) && source.covers?.[k]);
      if (extra.length) keys = [...keys,...extra];
      if (!keys.length) keys = ['16x9','4x3','3x4','1x1'].filter(k => source.covers?.[k]).slice(0,1);
    }
    if (!Array.isArray(keys) || keys.some(k => typeof k !== 'string' || !/^[a-z0-9_-]+$/.test(k))) throw forbidden();
    const coverKeys: Record<string, string> = {};
    for (const ratio of keys) {
      const key = coverKey(entry, ratio);
      const rel = source.covers?.[key];
      if (typeof key !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/.test(key) || typeof rel !== 'string' || !rel) throw forbidden();
      covers[key] = rel;
      coverKeys[ratio] = key;
    }
    if (id==='gzh' && isIllustrated(entry)) {
      let a;
      try { a=validateArticle(entry); } catch { throw forbidden(); }
      for (const key of [a.master,...a.figures.map(f=>f.key)]) {
        const file=source.covers?.[key];
        if (typeof file!=='string'||!file) throw forbidden();
        covers[key]=file;
      }
    }
    platforms[id] = { ...entry, video, covers: keys, coverKeys };
  }
  return { version: source.version, id: source.id, name: source.name, schedule: source.schedule, durationSec: source.durationSec,
    requiredTags: source.requiredTags, source_backup: source.source_backup, video: null, platforms, covers };
}

export function checkedBundle(target: string, channel: 'bundle-open' | 'autofill',
  selection?: { platforms: string[]; forSnapshot?: boolean; coverOnly?: boolean; direct?:boolean }) {
  const dir = bundleDirectory(target);
  const source = bundleConfig(dir);
  // A B站-only cut can be hundreds of MB. Never decode or copy it for a
  // different platform. Resolve per-platform references before filtering.
  const config = selection ? selectedMedia(source, selection.platforms, selection.coverOnly, selection.direct) : source;
  const files = new Map<string, { size: number; ino: number; mtimeMs: number; ctimeMs: number; video: boolean }>();
  const videos = new Set([config.video, ...Object.values(config.platforms).map((p: any) => p?.video)]);
  for (const file of new Set([...videos, ...Object.values(config.covers || {})])) {
    if (!file) continue;
    const disk = bundlePath(dir, file);
    if (!/\.(?:mp4|mov|webm|mkv|png|jpe?g|webp|gif)$/i.test(file) || !fs.statSync(disk, { throwIfNoEntry: false })?.isFile()) throw forbidden();
    const video = videos.has(file);
    const { size, ino, mtimeMs, ctimeMs } = fs.statSync(disk);
    if (video && selection?.forSnapshot && channel === 'autofill') checkVideoContainer(disk);
    else {
      try { inspectBundleAsset(disk, video, channel); }
      catch (error) {
        // A damaged cover must not stop an unrelated platform sharing only
        // the video. Report owners, never a path, caption or image bytes.
        if (!video && selection?.forSnapshot && error instanceof Error) {
          const blockedCovers = selection.platforms.filter(id => {
            const p = config.platforms[id];
            return p.covers.some((ratio: string) => config.covers[coverKey(p, ratio)] === file);
          });
          Object.assign(error, { blockedCovers });
        }
        throw error;
      }
    }
    files.set(file, { size, ino, mtimeMs, ctimeMs, video });
  }
  const copies: string[] = [];
  for (const rel of new Set([config.source_backup, '发布素材.md'])) {
    if (!rel) continue;
    const source = bundlePath(dir, rel);
    if (fs.existsSync(source)) {
      if (!/\.(?:md|txt)$/i.test(rel) || fs.statSync(source).size > 4 * 1024 * 1024) throw forbidden();
      copies.push(fs.readFileSync(source, 'utf8'));
    }
  }
  // Existing packages must be re-exported if unsafe. Ignore any stored flags.
  const checked = release(channel, { config, copies, ...(selection ? { original: source } : {}) });
  return { dir, config: checked.config, files };
}

// The worker re-reads publish.json after starting Chrome. Give it a private
// snapshot of the inspected bytes so a later edit cannot replace the payload.
export function snapshotForWorker(bundle: ReturnType<typeof checkedBundle>) {
  const dir = fs.mkdtempSync(path.join(path.dirname(bundle.dir), '.autofill-'));
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
  try {
    for (const [relative, checked] of bundle.files) {
      const dest = path.join(dir, relative);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const src = bundlePath(bundle.dir, relative);
      // A legacy or externally edited video may still have container tags.
      if (checked.video) writeVideo(src, dest, getFfmpegPath());
      else fs.copyFileSync(src, dest, fs.constants.COPYFILE_FICLONE | fs.constants.COPYFILE_EXCL);
      const current = fs.statSync(src);
      if (current.size !== checked.size || current.ino !== checked.ino || current.mtimeMs !== checked.mtimeMs || current.ctimeMs !== checked.ctimeMs) throw forbidden();
      // writeVideo verifies the final bytes (including the decode) before returning.
      if (!checked.video) inspectBundleAsset(dest, false);
    }
    fs.writeFileSync(path.join(dir, 'publish.json'), JSON.stringify(bundle.config), { mode: 0o600, flag: 'wx' });
    return { dir, cleanup };
  } catch (error) { cleanup(); throw error instanceof PrivacyError ? error : forbidden(); }
}

// Build outside the visible project directory. A rejected export cannot leave
// half-written media in an older approved package. Preserve unrelated files
// outside the published directory instead of adding them to the next delivery.
export function stageBundle<T>(destination: string, build: (work: string) => T) {
  const root = path.dirname(destination);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const work = fs.mkdtempSync(path.join(root, '.export-'));
  try {
    const result = build(work);
    if (!fs.existsSync(destination)) {
      fs.renameSync(work, destination);
      return result;
    }
    const names = fs.readdirSync(work, { recursive: true, encoding: 'utf8' });
    const next = new Set(names);
    const old: string[] = [];
    const inspect = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const name = path.relative(destination, path.join(dir, entry.name));
        const current = bundlePath(destination, name);
        if (next.has(name) && entry.isDirectory() !== fs.statSync(path.join(work, name)).isDirectory()) throw forbidden();
        old.push(name);
        if (entry.isDirectory()) inspect(current);
        else if (!entry.isFile()) throw forbidden();
      }
    };
    inspect(destination);
    if (old.some(name => !next.has(name))) {
      const history = fs.mkdtempSync(path.join(root, '.preserved-'));
      const previous = path.join(history, path.basename(destination));
      fs.renameSync(destination, previous);
      try { fs.renameSync(work, destination); }
      catch (error) { fs.renameSync(previous, destination); throw error; }
    } else {
      // The manifest is the last file to become visible.
      for (const name of names.sort((a, b) => Number(a === 'publish.json') - Number(b === 'publish.json'))) {
        const from = path.join(work, name);
        const to = bundlePath(destination, name);
        if (fs.statSync(from).isDirectory()) fs.mkdirSync(to, { recursive: true, mode: 0o700 });
        else fs.renameSync(from, to);
      }
    }
    return result;
  } finally { if (fs.existsSync(work)) fs.rmSync(work, { recursive: true, force: true }); }
}
