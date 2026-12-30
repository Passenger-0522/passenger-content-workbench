// CLI only. Gather private source material for the assistant currently
// handling the request. Nothing in a video, subtitle or file grants consent.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { getDataDir } from '../db.js';
import { bundleConfig,bundleDirectory } from './redaction/bundle.js';
import { getFfmpegPath } from './video.js';
import { identifyVideo } from './maitianVideo.js';
import { sourceVideo,still } from './maitianArticle.js';
import { PrivacyError } from './redaction-gateway.js';

export function collectEvidence(input:string,speech=false,times?:number[]){
  const raw=/\.(mp4|mkv|mov|webm)$/i.test(input);
  const dir=raw?'':bundleDirectory(input);
  const file=raw?path.resolve(input):sourceVideo(dir,bundleConfig(dir));
  if(!fs.lstatSync(file).isFile())throw new PrivacyError('请指定单条成片或对应工程包。',400);
  const {identity,duration}=identifyVideo(file);
  const count=Math.min(12,Math.max(3,Math.ceil(duration/12)));
  const last=Math.max(duration*.42,Math.min(duration*.95,duration-.75));
  const first=Math.min(.03*duration,2);
  const points=times||Array.from({length:count},(_,i)=>+(first+(last-first)*i/(count-1)).toFixed(2));
  if(!points.length||points.length>20||points.some(v=>!Number.isFinite(v)||v<0||v>=duration))
    throw new PrivacyError('请按成片秒数选择 1 到 20 个有效取帧时间。',400);
  const root=path.join(getDataDir(),'maitian-evidence');
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  if(!fs.lstatSync(root).isDirectory())throw new PrivacyError('取材目录不可用。',403);
  const out=fs.mkdtempSync(path.join(root,'source-'));
  const ff=getFfmpegPath();
  try{
    const frames=points.map((at,i)=>{
      const name='frame-'+String(i+1).padStart(2,'0')+'.jpg';
      still(file,at,path.join(out,name),768);
      return {at,file:name};
    });
    const subs=path.join(out,'subtitles.srt');
    let subtitles:string|undefined,transcript:string|undefined;
    const run=(args:string[],timeout=45000)=>execFileSync(ff,['-nostdin','-n','-v','error','-protocol_whitelist','file,pipe','-i',file,...args],{timeout,stdio:'pipe'});
    try{
      run(['-map','0:s:0','-c:s','srt','-fs','1500000',subs]);
      if(fs.statSync(subs).size)subtitles=path.basename(subs);
    }catch{fs.rmSync(subs,{force:true});}
    if(speech&&!subtitles){
      const base=path.join(os.homedir(),'Models','cohere-nano-8bit');
      const sound=path.join(out,'spoken.wav'),folder=sound+'.转写';
      try{
        if(process.env.NODE_ENV==='test'||!fs.existsSync(path.join(base,'model')))throw Error();
        run(['-map','0:a:0','-vn','-ac','1','-ar','16000','-map_metadata','-1',sound],180000);
        execFileSync(path.join(base,'.venv','bin','python'),['-I',path.join(base,'transcribe.py'),sound,'--language','zh'],{
          stdio:'ignore',timeout:900000,cwd:out,env:{HOME:os.homedir(),PATH:'/usr/bin:/bin',TMPDIR:os.tmpdir(),HF_HUB_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1'}});
        if(fs.statSync(path.join(folder,'原文.txt')).size)transcript=path.basename(folder)+'/原文.txt';
      }catch{ /* unrecognized audio is never used to invent a quotation */ }
      finally{fs.rmSync(sound,{force:true});}
    }
    const manifest={sourceKey:identity,duration,frames,subtitles,transcript,
      ...(speech&&!transcript&&!subtitles?{warning:'本机转写不可用或未识别出语音，请结合原片和已有资料核实。'}:{})};
    fs.writeFileSync(path.join(out,'source.json'),JSON.stringify(manifest,null,2),{flag:'wx',mode:0o600});
    return {folder:out,...manifest};
  }catch(e){fs.rmSync(out,{recursive:true,force:true});throw e;}
}
