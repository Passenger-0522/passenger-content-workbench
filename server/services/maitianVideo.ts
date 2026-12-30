import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { getFfmpegPath } from './video.js';
import { bundlePath } from './redaction/bundle.js';
import { checkVideoContainer, inspectBundleAsset } from './redaction/media.js';
import { release } from './redaction/policy.js';
import { PrivacyError } from './redaction-gateway.js';
import { adapt, extractCoverFrame, formats, needs } from './maitianCovers.js';
import { inspectImageDimensions } from './handoff.js';
import { probeVideoDurationSec } from './maitianBundle.js';

// Exclude file names, tags, posters, and the MP4 header. Match the exact
// compressed streams delivered by writeVideo, including a changed soundtrack.
export function identifyVideo(file: string) {
  const ff = getFfmpegPath();
  if (!ff) throw new PrivacyError('缺少 FFmpeg，无法识别成片。',422);
  checkVideoContainer(file);
  const st = fs.statSync(file);
  try {
    const hashes = execFileSync(ff, ['-v','error','-nostdin','-xerror','-protocol_whitelist','file,pipe',
      '-i',file,'-map','0:V:0','-map','0:a:0?','-c','copy','-f','streamhash','-hash','sha256','-'],
    { encoding:'utf8', timeout:180000, maxBuffer:4096, stdio:['ignore','pipe','pipe'] }).trim();
    if (!/^0,v,SHA256=[a-f0-9]{64}(\n1,a,SHA256=[a-f0-9]{64})?$/i.test(hashes)) throw Error();
    const duration = probeVideoDurationSec(file, ff);
    const end = fs.statSync(file);
    if (!duration || st.ino !== end.ino || st.size !== end.size || st.ctimeMs !== end.ctimeMs) throw Error();
    return { identity:createHash('sha256').update(hashes).digest('hex'), duration };
  } catch { throw new PrivacyError('成片读取不完整，未能可靠查重。',422); }
}

// Extend only an isolated, inspected copy. Prefer the author's custom
// design. Never crop the foreground to force it into the wrong card.
export function adaptVideoSnapshot(dir: string, b: any, duration: number) {
  const ff = getFfmpegPath();
  const made = new Map<string,string>();
  const staging = fs.mkdtempSync(path.join(dir, '.covers-'));
  let frame: string;
  for (const [id,p] of Object.entries<any>(b.platforms)) {
    if (id === 'gzh' || !needs[id]?.length) continue;
    const before = p.covers;
    const keys: Record<string,string> = {};
    for (const ratio of needs[id]) {
      const [w,h] = formats[ratio];
      const key = p.coverKeys?.[ratio] || (before.includes(ratio) ? ratio : '') ||
        p.coverKeys?.[before[0]] || before[0];
      let src = key && b.covers[key] && bundlePath(dir,b.covers[key]);
      if (!src) {
        if (!frame) {
          frame = path.join(staging,'frame.png');
          extractCoverFrame(bundlePath(dir,p.video),duration,frame,ff);
        }
        src = frame;
      }
      const size = inspectImageDimensions(src);
      const good = size.valid && Math.abs(size.width / size.height - w / h) < 0.002 &&
        size.width >= w / 2 && size.height >= h / 2 && fs.statSync(src).size <= 3 * 1024 ** 2;
      if (good && key) { keys[ratio] = key; continue; }
      const keyForFile = JSON.stringify([src,ratio]);
      if (!made.has(keyForFile)) {
        const name = `auto-${id}-${ratio}`;
        const dest = path.join(staging,name + '.jpg');
        adapt(src,dest,ratio,ff,true);
        const d = inspectImageDimensions(dest);
        if (!d.valid || d.width !== w || d.height !== h || fs.statSync(dest).size > 3 * 1024 ** 2)
          throw new PrivacyError('生成的封面尺寸或大小不合适。',422);
        inspectBundleAsset(dest,false);
        if (Object.hasOwn(b.covers,name)) throw new PrivacyError('封面标识重复，请核对素材。',422);
        b.covers[name] = path.relative(dir,dest);
        made.set(keyForFile,name);
      }
      keys[ratio] = made.get(keyForFile);
    }
    p.covers = needs[id];
    p.coverKeys = keys;
  }
  b.durationSec = duration;
  fs.writeFileSync(bundlePath(dir,'publish.json'),JSON.stringify(release('autofill',b)),{mode:0o600});
}
