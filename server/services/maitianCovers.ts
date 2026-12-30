import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { inspectImageDimensions } from './handoff.js';
import { inspectBundleAsset, writeCover } from './redaction/media.js';
import { PrivacyError } from './redaction-gateway.js';

export const formats = {
  '3x4': [1080, 1440], '4x3': [1440, 1080], '16x9': [1920, 1080],
  '235x100': [1410, 600], '1x1': [1080, 1080],
} as const;
type Ratio = keyof typeof formats;
export const needs: Record<string, Ratio[]> = {
  xhs: ['3x4'], douyin: ['4x3', '3x4'], channels: ['4x3', '3x4'], bilibili: ['4x3'],
  youtube: ['16x9'], instagram: ['16x9'], gzh: ['235x100', '1x1'],
};

export function adapt(src: string, dest: string, ratio: Ratio, ffmpeg: string | null, normalize = false) {
  const [w, h] = formats[ratio];
  const size = inspectImageDimensions(src);
  if (!size.valid) throw new PrivacyError('封面图片无法读取，请检查原图。', 422);
  if (!normalize && Math.abs(size.width / size.height - w / h) < 0.002) return writeCover(src, dest, ffmpeg);
  if (!ffmpeg) throw new PrivacyError('缺少 FFmpeg，无法适配封面。', 422);
  // Keep every pixel of the foreground. Only the dark, blurred backdrop
  // is cropped. Check the original and the final raster before releasing.
  const temp = dest + '.original.png';
  writeCover(src, temp, ffmpeg);
  try {
    execFileSync(ffmpeg, ['-nostdin', '-v', 'error', '-n', '-i', temp,
      '-filter_complex', `[0]split=2[base][front];[base]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},boxblur=32:2,eq=brightness=-0.12[bg];[front]scale=${w}:${h}:force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1`,
      '-map_metadata', '-1', '-frames:v', '1', '-q:v', '2', dest], { timeout: 30000, stdio: 'pipe' });
  } catch { throw new PrivacyError(`无法适配 ${ratio} 封面，请检查原图。`, 422); }
  finally { fs.rmSync(temp, { force: true }); }
  inspectBundleAsset(dest, false, 'bundle');
}

// Compare lightweight luminance samples, penalizing blank/near-black
// frames and rewarding visible detail near the middle of a phone preview.
export function coverScore(buf:Uint8Array) {
  if (buf.length!==160*90) return -Infinity;
  let sum=0,squared=0,detail=0,clipped=0;
  for(let i=0;i<buf.length;i++){
    const px=buf[i],x=i%160,y=Math.floor(i/160);
    sum+=px;squared+=px*px;
    if(px<14||px>243)clipped++;
    if (x>0&&y>0) {
      const w=x>30&&x<130&&y>14&&y<76?1.6:.6;
      detail+=w*Math.min(48,Math.abs(px-buf[i-1])+Math.abs(px-buf[i-160]));
    }
  }
  const mean=sum/buf.length;
  return Math.sqrt(Math.max(0,squared/buf.length-mean*mean))+detail*2/buf.length-
    Math.abs(mean-118)*.18-clipped*60/buf.length;
}

// Use an existing design first. A frame is only a fallback for a video
// without any cover. The extracting file never leaves the staging area.
export function extractCoverFrame(video: string, duration: number, output: string, ffmpeg: string | null) {
  if (!ffmpeg) throw new PrivacyError('缺少 FFmpeg。', 422);
  try {
    const sample = (time:number)=>['-nostdin','-v','error','-n','-ss',String(time),'-protocol_whitelist','file,pipe','-i',video,'-map','0:V:0'];
    let best=-Infinity, at=Math.max(0,Math.min(6,duration*.25));
    if (duration>2) for (const fraction of [.12,.32,.54,.78]) {
      const time=Number((duration*fraction).toFixed(2));
      try {
        const buf=execFileSync(ffmpeg,[...sample(time),'-vf','scale=160:90,format=gray','-frames:v','1','-f','rawvideo','pipe:1'],
          {stdio:'pipe',timeout:5000,maxBuffer:64000});
        const score=coverScore(buf);
        if (score>best) {best=score;at=time;}
      } catch { /* A different seek can still yield a checked cover. */ }
    }
    execFileSync(ffmpeg, [...sample(at),'-frames:v','1','-map_metadata','-1',output],
    { stdio: 'pipe', timeout: 15000 });
  } catch { throw new PrivacyError('无法从视频取帧，请给项目配一张封面。', 422); }
  inspectBundleAsset(output, false, 'bundle');
}

export interface CoverInput { file: string; owner: string; preferred?: string }
export function makeCovers(out: string, inputs: CoverInput[], ids: string[], ffmpeg: string | null) {
  const covers: Record<string, string> = {};
  const byPlatform: Record<string, { covers: Ratio[]; coverKeys?: Record<string, string> }> = {};
  const seen = new Map<string, string>();
  const pool = inputs.map(item => {
    const { width, height, valid } = inspectImageDimensions(item.file);
    if (!valid) throw new PrivacyError('封面损坏或格式不兼容。', 422);
    return { ...item, aspect: width / height };
  });
  const select = (id: string, ratio: Ratio) => {
    const [w, h] = formats[ratio];
    const score = (c: typeof pool[number]) => (c.owner === id ? 0 : 4) +
      Math.abs(Math.log(c.aspect / (w / h))) + (c.preferred === ratio ? -.01 : 0);
    return [...pool].sort((a, b) => score(a) - score(b))[0];
  };
  for (const id of ids) {
    const ratios = pool.length ? needs[id] || [] : [];
    const overrides: Record<string, string> = {};
    for (const ratio of ratios) {
      const src = select(id, ratio).file;
      const seed = JSON.stringify([ratio, src]);
      let key = seen.get(seed);
      if (!key) {
        key = covers[ratio] ? id + '-' + ratio : ratio;
        const rel = '封面/cover-' + key + (ratio === '3x4' || ratio === '4x3' ? '.png' : '.jpg');
        adapt(src, path.join(out, rel), ratio, ffmpeg);
        covers[key] = rel;
        seen.set(seed, key);
      }
      if (ratio !== key) overrides[ratio] = key;
    }
    byPlatform[id] = { covers: ratios, ...(Object.keys(overrides).length ? { coverKeys: overrides } : {}) };
  }
  return { covers, byPlatform };
}
