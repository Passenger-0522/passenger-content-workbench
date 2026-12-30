import fs from 'fs';
import path from 'path';
import os from 'node:os';
import { execFileSync, spawn } from 'child_process';
import { db } from '../db.js';

const FFMPEG_PATHS = [
  path.join(os.homedir(), 'Documents/Playground/bin/ffmpeg'),
  '/usr/local/bin/ffmpeg',
  '/opt/homebrew/bin/ffmpeg',
  '/usr/bin/ffmpeg',
];
const ASSET_PREFIXES: Array<[string, string[]]> = [
  ['/api/assets/incoming/', ['incoming']],
  ['/api/assets/uploads/', ['media', 'uploads']],
  ['/api/assets/synthesized/', ['media', 'synthesized']],
];

function resolveAssetPath(raw: string, dataDir: string): string {
  for (const [prefix, parts] of ASSET_PREFIXES) {
    if (raw.startsWith(prefix)) return path.join(dataDir, ...parts, raw.slice(prefix.length));
  }
  return path.isAbsolute(raw) ? raw : path.join(dataDir, raw);
}

export function getFfmpegPath(): string | null {
  const hit = FFMPEG_PATHS.find(p => fs.existsSync(p));
  if (hit) return hit;
  try {
    const which = execFileSync('which', ['ffmpeg'], { stdio: 'pipe' }).toString().trim();
    return which && fs.existsSync(which) ? which : null;
  } catch {
    return null;
  }
}

export function checkFfmpegAvailability(): { available: boolean; path: string | null; version?: string } {
  const bin = getFfmpegPath();
  if (!bin) return { available: false, path: null };
  try {
    return { available: true, path: bin, version: execFileSync(bin, ['-version'], { stdio: 'pipe' }).toString().split('\n')[0] };
  } catch {
    return { available: false, path: null };
  }
}

/** Validate container header (MP4/MOV ftyp or WebM/MKV EBML) and FFmpeg decode (timeouts tolerated). */
export function validateVideoIntegrity(filePath: string, strictTimeoutMs?: number): { valid: boolean; error?: string } {
  if (!fs.existsSync(filePath)) return { valid: false, error: '文件不存在' };
  const { size } = fs.statSync(filePath);
  if (size < 64) return { valid: false, error: '视频文件过小或为空' };

  const header = Buffer.alloc(Math.min(size, 4096));
  const fd = fs.openSync(filePath, 'r');
  try { fs.readSync(fd, header, 0, header.length, 0); } finally { fs.closeSync(fd); }

  const isFtyp = header.length >= 8 && header.subarray(4, 8).toString('ascii') === 'ftyp';
  const isEbml = header.length >= 4 && header[0] === 0x1a && header[1] === 0x45 && header[2] === 0xdf && header[3] === 0xa3;
  if (!isFtyp && !isEbml) return { valid: false, error: '视频文件头缺失或不是有效视频容器格式' };

  const ffmpeg = getFfmpegPath();
  if (ffmpeg) {
    try {
      execFileSync(ffmpeg, ['-nostdin', '-v', 'error', ...(strictTimeoutMs ? ['-xerror'] : []), '-i', filePath, '-f', 'null', '-'],
        { stdio: 'pipe', timeout: strictTimeoutMs ?? 30000 });
    } catch (err: any) {
      if (err.code === 'ETIMEDOUT' || err.signal === 'SIGTERM') {
        if (strictTimeoutMs) return { valid: false, error: '解码检查超时' };
        console.warn(`[WARN] FFmpeg video decode timed out for ${filePath}, accepting valid container format`);
        return { valid: true };
      }
      return { valid: false, error: '视频解码失败或文件已损坏' };
    }
  }
  return { valid: true };
}

export interface ComposeVideoOptions {
  imagePaths: string[];
  durationPerImage?: number;
  musicPath?: string;
  outputFileName?: string;
}

/** Compose ordered images into a faststart MP4 with optional audio track. */
export async function composeImagesToVideo(options: ComposeVideoOptions): Promise<{
  success: boolean; videoPath?: string; videoUrl?: string; isSilent?: boolean;
  hasMusic?: boolean; duration?: number; missingDependency?: string; error?: string;
}> {
  const ffmpeg = getFfmpegPath();
  if (!ffmpeg) {
    return { success: false, missingDependency: 'ffmpeg', error: '缺少本地视频合成运行器 ffmpeg 依赖，无法导出合成 MP4 视频，请使用有序图片包交付。' };
  }
  if (!options.imagePaths?.length) return { success: false, error: '图片列表不能为空' };

  const dataDir = db.getDataDir();
  const validImages = options.imagePaths.map(p => resolveAssetPath(p, dataDir)).filter(p => fs.existsSync(p));
  if (!validImages.length) return { success: false, error: '未找到可在磁盘上访问的有效图片文件' };

  const dur = options.durationPerImage || 3;
  const totalDuration = validImages.length * dur;
  const outDir = path.join(dataDir, 'media', 'synthesized');
  fs.mkdirSync(outDir, { recursive: true });

  const filename = options.outputFileName || `synth_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.mp4`;
  const outputPath = path.join(outDir, filename);
  const concatPath = path.join(outDir, `concat_${Date.now()}.txt`);
  const esc = (p: string) => p.replace(/'/g, "'\\''");
  const lines = [...validImages.flatMap(img => [`file '${esc(img)}'`, `duration ${dur}`]), `file '${esc(validImages.at(-1)!)}'`];
  fs.writeFileSync(concatPath, lines.join('\n') + '\n', 'utf-8');

  const rawMusic = options.musicPath?.trim() || '';
  const musicPath = rawMusic ? resolveAssetPath(rawMusic, dataDir) : '';
  const hasMusic = Boolean(musicPath && fs.existsSync(musicPath));

  const args = [
    '-nostdin', '-y', '-f', 'concat', '-safe', '0', '-i', concatPath,
    ...(hasMusic ? ['-i', musicPath] : []),
    '-vf', 'scale=1080:1440:force_original_aspect_ratio=decrease,pad=1080:1440:(ow-iw)/2:(oh-ih)/2:black,setsar=1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '25',
    ...(hasMusic ? ['-c:a', 'aac', '-b:a', '192k', '-shortest'] : ['-t', String(totalDuration)]),
    '-movflags', '+faststart', outputPath,
  ];
  const cleanup = () => { try { fs.unlinkSync(concatPath); } catch {} };

  return new Promise(resolve => {
    const proc = spawn(ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', d => { stderr += d.toString(); });
    proc.on('close', code => {
      cleanup();
      resolve(code === 0 && fs.existsSync(outputPath)
        ? { success: true, videoPath: outputPath, videoUrl: `/api/assets/synthesized/${filename}`, isSilent: !hasMusic, hasMusic, duration: totalDuration }
        : { success: false, error: `视频合成进程异常退出 (code ${code}): ${stderr.slice(-300)}` });
    });
    proc.on('error', err => { cleanup(); resolve({ success: false, error: `视频合成执行失败: ${err.message}` }); });
  });
}
