import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { releaseRaster } from './policy.js';
export { assetSource } from './asset-source.js';
import { inspectImageDimensions } from '../handoff.js';
import { validateVideoIntegrity } from '../video.js';
import { PrivacyError } from './rules.js';

const unsafe = () => new PrivacyError('媒体格式、路径或元数据检查失败，请用工作台素材重新导出。', 422);
const pngHeader = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

// Copy only rendering chunks, without recompressing a PNG or forwarding text,
// EXIF, local paths, embedded profiles, or trailing bytes after IEND.
function cleanPng(bytes: Buffer) {
  if (!bytes.subarray(0, 8).equals(pngHeader)) throw unsafe();
  const chunks: Buffer[] = [pngHeader];
  for (let i = 8; i + 12 <= bytes.length;) {
    const next = i + 12 + bytes.readUInt32BE(i);
    const type = bytes.toString('ascii', i + 4, i + 8);
    if (next > bytes.length) throw unsafe();
    if (/^(?:IHDR|PLTE|IDAT|IEND|tRNS|gAMA|sRGB|cHRM|pHYs)$/.test(type)) chunks.push(bytes.subarray(i, next));
    if (type === 'IEND') return Buffer.concat(chunks);
    i = next;
  }
  throw unsafe();
}

function inspectCover(file: string) {
  if (fs.statSync(file).size > 64 * 1024 * 1024 || !inspectImageDimensions(file).valid) throw unsafe();
}

export function writeCover(src: string, dest: string, ffmpeg: string | null) {
  inspectCover(src);
  if (/\.png$/i.test(src) && /\.png$/i.test(dest)) {
    fs.writeFileSync(dest, cleanPng(fs.readFileSync(src)), { flag: 'wx', mode: 0o600 });
  } else {
    if (!ffmpeg) throw unsafe();
    try {
      execFileSync(ffmpeg, ['-nostdin', '-v', 'error', '-n', '-i', src, '-map', '0:v:0',
        '-map_metadata', '-1', '-map_chapters', '-1', '-frames:v', '1', '-q:v', '2', dest],
      { stdio: 'pipe', timeout: 20000 });
    } catch { throw unsafe(); }
  }
  inspectCover(dest);
  releaseRaster('bundle', fs.readFileSync(dest));
}

// A successful media check is reusable only for the exact bytes and only
// within this process. Never treat a previous path/mtime or a manifest as proof
// that a video was stripped, and never cache approval of text, OCR or a job.
const cleanVideos = new Set<string>();
export function mediaDigest(file: string) {
  const hash = createHash('sha256');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const before = fs.fstatSync(fd);
    if (!before.isFile() || before.nlink !== 1 || !before.size) throw unsafe();
    const chunk = Buffer.allocUnsafe(Math.min(1024 * 1024, before.size));
    let n = 0;
    while ((n = fs.readSync(fd, chunk, 0, chunk.length, null))) hash.update(chunk.subarray(0, n));
    const after = fs.statSync(file);
    if (after.size !== before.size || after.ino !== before.ino || after.ctimeMs !== before.ctimeMs) throw unsafe();
    return hash.digest('hex');
  } finally { fs.closeSync(fd); }
}

// Check the input container before handing it to ffmpeg. The costly decode
// belongs on the final, isolated file that the browser will actually receive.
export function checkVideoContainer(file: string) {
  if (!/\.(?:mp4|mov|webm|mkv)$/i.test(file)) throw unsafe();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const header = Buffer.alloc(12);
    if (fs.fstatSync(fd).size < 64 || fs.readSync(fd, header, 0, 12, 0) !== 12 ||
        (header.toString('ascii', 4, 8) !== 'ftyp' && header.readUInt32BE(0) !== 0x1a45dfa3)) throw unsafe();
  } finally { fs.closeSync(fd); }
}

export function writeVideo(src: string, dest: string, ffmpeg: string | null) {
  if (!ffmpeg) throw unsafe();
  checkVideoContainer(src);
  try {
    // APFS copy-on-write. Only copies we made and verified may skip remuxing.
    // Hash the destination again to prevent a source swap between reads.
    const known = cleanVideos.size ? mediaDigest(src) : '';
    if (known && cleanVideos.has(known)) {
      fs.copyFileSync(src, dest, fs.constants.COPYFILE_FICLONE | fs.constants.COPYFILE_EXCL);
      if (mediaDigest(dest) !== known) throw unsafe();
      return known;
    }
    execFileSync(ffmpeg, ['-nostdin', '-v', 'error', '-xerror', '-n', '-protocol_whitelist', 'file,pipe',
      '-i', src, '-map', '0:V:0', '-map', '0:a:0?',
      '-map_metadata', '-1', '-map_metadata:s', '-1', '-map_chapters', '-1', '-c', 'copy', '-movflags', '+faststart', dest],
    // A long 1080p60 file can take over a minute to remux on a busy
    // Mac. Keep a finite limit, and always decode the finished file below.
    { stdio: 'pipe', timeout: fs.statSync(src).size >= 1024 ** 3 ? 180000 : 60000 });
    const digest = mediaDigest(dest);
    if (!cleanVideos.has(digest)) {
      if (!validateVideoIntegrity(dest, 300000).valid) throw unsafe();
      if (cleanVideos.size >= 24) cleanVideos.delete(cleanVideos.values().next().value!);
      cleanVideos.add(digest);
    }
    return digest;
  } catch { throw unsafe(); }
}

export function inspectBundleAsset(file: string, video: boolean, channel: 'bundle' | 'bundle-open' | 'autofill' = 'autofill') {
  if (video) {
    if (!/\.(?:mp4|mov|webm|mkv)$/i.test(file) || !validateVideoIntegrity(file).valid) throw unsafe();
  } else {
    if (!/\.(?:png|jpe?g|webp|gif)$/i.test(file)) throw unsafe();
    inspectCover(file);
    const bytes = fs.readFileSync(file);
    releaseRaster(channel, bytes);
    if (bytes.subarray(0, 8).equals(pngHeader) && !cleanPng(bytes).equals(bytes)) throw unsafe();
    if (bytes.includes(Buffer.from('Exif\x00\x00')) || bytes.includes(Buffer.from('http://ns.adobe.com/xap/'))) throw unsafe();
  }
}
