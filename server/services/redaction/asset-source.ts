import fs from 'node:fs';
import path from 'node:path';
import { getDataDir } from '../../db.js';
import { PrivacyError } from './rules.js';

const unsafe = () => new PrivacyError('素材位置无效或不属于工作台，已停止输出。', 422);

export function assetSource(file: string) {
  file = path.resolve(file);
  const data = path.resolve(getDataDir());
  const roots = [path.join(data, 'media'), path.join(data, 'incoming'), path.resolve(process.env.WORKBENCH_POSTS_DIR || 'posts')];
  const base = roots.find(root => file.startsWith(root + path.sep));
  if (!base) throw unsafe();
  let at = base;
  for (const part of ['', ...path.relative(base, file).split(path.sep)]) {
    at = path.join(at, part);
    const stat = fs.lstatSync(at);
    if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink !== 1)) throw unsafe();
  }
  if (!fs.statSync(file).isFile() || !/\.(?:png|jpe?g|gif|webp|mp4|mov|webm|mkv)$/i.test(file)) throw unsafe();
  return file;
}

// Read only assets managed by this installation. Never fetch URLs supplied
// in a draft, follow symlinks, or read a random absolute local path for OCR.
export function localRaster(url: string) {
  if (!url || typeof url !== 'string') return;
  if (/^data:image\//i.test(url)) {
    if (!/^data:image\/(?:png|jpeg|webp|gif);base64,[a-zA-Z0-9+/]+=*$/i.test(url)) throw unsafe();
    return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
  }
  const match = /^(?:https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?)?\/api\/assets\/(incoming|uploads|synthesized)\/([^?#]+)/i.exec(url);
  if (!match) return;
  try {
    const relative = decodeURIComponent(match[2]);
    if (relative.includes('\\') || relative.split('/').some(p => !p || p.startsWith('.')) ||
        !/\.(?:png|jpe?g|gif|webp)$/i.test(relative)) throw unsafe();
    const base = match[1] === 'incoming' ? 'incoming' : path.join('media', match[1]);
    const file = assetSource(path.join(getDataDir(), base, relative));
    if (fs.statSync(file).size > 64 * 1024 * 1024) throw unsafe();
    return fs.readFileSync(file);
  } catch { throw unsafe(); }
}
