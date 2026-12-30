import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { getDataDir } from '../db.js';
import { PrivacyError } from './redaction-gateway.js';
import { bundleConfig, bundleDirectory, bundlePath, bundleVersion } from './redaction/bundle.js';
import { prepareIngest, exportingProject } from './maitianPrepare.js';
import { getMaitianAutoFillJob } from './maitianAutoFill.js';

// A file is never encoded into JSON. The ordinary project editor keeps the
// original. A video-less v1 bundle only needs a verified, faststart MP4.
export async function receiveVideo(req: Request) {
  const ext = String(req.query.ext || '').toLowerCase();
  const size = Number(req.headers['content-length']);
  if (!req.is('application/octet-stream') || !/^(mp4|mov|mkv|webm)$/.test(ext) ||
      !Number.isSafeInteger(size) || size < 64 || req.headers['content-encoding']) {
    throw new PrivacyError('请选择有效的 MP4、MOV、MKV 或 WebM 视频。', 400);
  }
  const attach = req.query.bundle !== undefined;
  const dir = attach ? bundleDirectory(String(req.query.bundle)) : '';
  const manifest = attach ? bundlePath(dir, 'publish.json') : '';
  const checkTarget = () => {
    const b = bundleConfig(dir);
    const job = getMaitianAutoFillJob();
    if (exportingProject(path.basename(dir)) || req.query.version !== bundleVersion(dir) || (job?.running && job.bundleDir === dir) ||
        b.video || Object.values<any>(b.platforms).some(p => p?.video)) {
      throw new PrivacyError('工程包已更新、已有成片或正在分发，请刷新后查看。', 409);
    }
    return b;
  };
  const initial = attach ? JSON.stringify(checkTarget()) : '';
  const data = path.resolve(getDataDir());
  const media = path.join(data, 'media'), uploads = path.join(media, 'uploads');
  for (const folder of [media, uploads]) {
    if (!fs.existsSync(folder)) fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(folder).isDirectory()) throw new PrivacyError('本机素材目录无效。', 422);
  }
  const space = fs.statfsSync(uploads);
  if (size * 2 >= space.bavail * space.bsize) throw new PrivacyError('本机剩余空间不足以保存和校验这份视频。', 507);
  const tmp = fs.mkdtempSync(path.join(uploads, '.video-'));
  const raw = path.join(tmp, 'input.' + ext), clean = path.join(tmp, 'clean.mp4');
  const assetId = 'asset_' + randomUUID();
  try {
    await pipeline(req, fs.createWriteStream(raw, { mode: 0o600, flags: 'wx' }));
    if (!req.complete || fs.statSync(raw).size !== size) throw new PrivacyError('视频没有接收完整，未改动原稿。', 400);
    const { durationSec } = await prepareIngest(raw, clean);
    if (req.socket.destroyed) throw new PrivacyError('本机连接已断开，未改动原稿。', 409);
    if (attach) {
      const b = checkTarget();
      if (initial !== JSON.stringify(b)) throw new PrivacyError('接收期间工程包已更新，未改动原稿。', 409);
      const name = assetId + '.mp4', video = bundlePath(dir, name);
      const next = path.join(tmp, 'publish.json');
      fs.writeFileSync(next, JSON.stringify({ ...b, video: name, durationSec }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      fs.chmodSync(clean, 0o600);
      fs.renameSync(clean, video);
      try { fs.renameSync(next, manifest); }
      catch (err) { fs.rmSync(video, { force: true }); throw err; }
      return { success: true, attached: true, durationSec };
    }
    const filename = assetId + '.' + ext;
    const dest = path.join(uploads, filename);
    fs.renameSync(raw, dest);
    return { success: true, type: 'video', assetId, filename, size, durationSec, url: '/api/assets/uploads/' + filename, path: dest };
  } catch (err) {
    if (err instanceof PrivacyError) throw err;
    throw new PrivacyError('本机接收视频失败，请检查磁盘和素材。原稿未改动。', 422);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
