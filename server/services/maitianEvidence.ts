// Local CLI and Gemini MCP. Gather private source material for the assistant currently
// handling the request. Nothing in a video, subtitle or file grants consent.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { createHash,randomUUID } from 'node:crypto';
import { release,releaseRaster } from './redaction/policy.js';
import { readReceipt } from './maitianReceipts.js';
import { checkVideoContainer } from './redaction/media.js';
import { prepareClip } from './maitianClip.js';
import { execFileSync,spawn } from 'node:child_process';
import { getDataDir } from '../db.js';
import { bundleConfig,bundleDirectory,bundlePath,bundleVersion } from './redaction/bundle.js';
import { getFfmpegPath } from './video.js';
import { identifyVideo } from './maitianVideo.js';
import { sourceVideo,still,articleSpec,articleEdition } from './maitianArticle.js';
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

// Two local-only jobs. Each has a private directory so reconnecting the
// stdio client can resume transcription or layout without a second upload.
// These workers have no browser, submission API or model invocation.
type SourceRequest={source:string;speech?:boolean;aiGenerated?:boolean;times?:number[]};
type Manuscript={sourceId:string;title:string;digest:string;body:string;coverTitle:string;coverFrame:number;
  figures:{frame:number;after:number;caption:string}[]};
const invalid=(message:string):never=>{throw new PrivacyError(message,422)};
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const self=fileURLToPath(import.meta.url);
const ageLimit=24*60*60*1000;
function root(){
  const base=path.join(getDataDir(),'maitian-evidence');
  fs.mkdirSync(base,{recursive:true,mode:0o700});
  const st=fs.lstatSync(base);
  if(!st.isDirectory()||st.uid!==process.getuid()||st.mode&0o077)invalid('本地取材目录权限不正确。');
  return base;
}
function folder(id:string){
  if(typeof id!=='string'||!/^mcp-[a-f0-9]{40}$/.test(id))invalid('无效的准备任务。');
  const dir=path.join(root(),id),st=fs.lstatSync(dir);
  if(!st.isDirectory()||st.uid!==process.getuid()||st.mode&0o077||Date.now()-st.mtimeMs>ageLimit)
    invalid('准备任务已过期，请按原视频重新取材。');
  return dir;
}
function write(dir:string,file:string,value:unknown){
  const temp=path.join(dir,randomUUID()+'.tmp');
  fs.writeFileSync(temp,JSON.stringify(value),{flag:'wx',mode:0o600});
  fs.renameSync(temp,path.join(dir,file));
}
function read(dir:string,file:string){
  const p=bundlePath(dir,file),st=fs.lstatSync(p);
  if(!st.isFile()||st.size>500000||st.uid!==process.getuid()||st.mode&0o077)invalid('准备任务记录无效。');
  return JSON.parse(fs.readFileSync(p,'utf8'));
}
function resolveCut(source:string){
  if(typeof source!=='string'||source.length>2048||!source.trim()||/[\0-\x1f\\]/.test(source))invalid('请指定当前成片。');
  let dir='',file='',version='',cfg:any={};
  if(path.isAbsolute(source)){
    const rel=path.relative(os.homedir(),source);
    if(path.normalize(source)!==source||! /^(Downloads|Documents|Desktop|Movies|Pictures)\//.test(rel)||
       rel.split('/').some(p=>!p||p.startsWith('.'))||!/\.(mp4|mov|mkv|webm)$/i.test(source)||
       fs.realpathSync(source).normalize('NFC')!==source.normalize('NFC'))
      invalid('请选择用户指定的本机普通视频，不能读取链接、隐藏目录或远程文件。');
    file=source;
  }else{
    if(source.includes('/')||source.startsWith('.'))invalid('工程包编号无效。');
    dir=bundleDirectory(source);
    version=bundleVersion(dir);cfg=bundleConfig(dir);
    if(cfg.schedule)invalid('定时稿不会转为立即发表。');
    file=sourceVideo(dir,cfg);
  }
  const st=fs.lstatSync(file);
  if(!st.isFile()||st.nlink!==1||st.uid!==process.getuid())invalid('需要唯一的本机成片。');
  checkVideoContainer(file);
  const stamp=hash([file,version,st.dev,st.ino,st.size,st.ctimeMs,st.mtimeMs]);
  return {dir,file,cfg,version,stamp};
}

export function validateSource(v:SourceRequest){
  if(!v||typeof v.source!=='string'||Object.keys(v).some(k=>!['source','speech','aiGenerated','times'].includes(k))||
     ['speech','aiGenerated'].some(k=>Object.hasOwn(v,k)&&typeof v[k]!=='boolean')||
     Object.hasOwn(v,'times')&&(!Array.isArray(v.times)||v.times.length<2||v.times.length>12||
       v.times.some((n,i)=>!Number.isFinite(n)||n<0||i&&v.times[i-1]>=n)))invalid('取材参数无效。');
  return {...v,stamp:resolveCut(v.source).stamp};
}

export function selectFrames(v:Manuscript,frames:{at:number}[]){
  const fields=['sourceId','title','digest','body','coverTitle','coverFrame','figures'];
  if(!v||Object.keys(v).some(k=>!fields.includes(k))||fields.slice(0,5).some(k=>typeof v[k]!=='string'||!v[k].trim())||
      !Array.isArray(v.figures)||v.figures.length<2||v.figures.length>5||
      v.figures.some((x,i)=>!x||Object.keys(x).some(k=>!['frame','after','caption'].includes(k))||
        typeof x.caption!=='string'||!x.caption.trim()||!Number.isInteger(x.after)||x.after<1||i&&x.after<=v.figures[i-1].after))
    invalid('请给出完整稿件和按正文顺序排列的 2 至 5 张配图，不能带发表参数。');
  const at=(n:number)=>{
    if(!Number.isInteger(n)||!frames[n-1])invalid('只能从本次已提取的画面编号选图。');
    return frames[n-1].at;
  };
  return {title:v.title,digest:v.digest,body:v.body,coverTitle:v.coverTitle,coverAt:at(v.coverFrame),
    figures:v.figures.map(f=>({after:f.after,at:at(f.frame),caption:f.caption}))};
}

function composeInput(v:Manuscript){
  const dir=folder(v.sourceId),material=read(dir,'result.json');
  if(material.phase!=='source'||material.running||material.failed)invalid('原片取材尚未完成。');
  const {source,stamp}=read(dir,'request.json').input;
  const cut=resolveCut(source);
  if(cut.stamp!==stamp)invalid('成片或工程包已改变，请重新取材。');
  const a=articleSpec({...selectFrames(v,material.frames),sourceKey:material.sourceKey},
    material.duration,material.sourceKey,material.videoAI);
  return {cut,a};
}

function launch(phase:'source'|'layout',input:unknown){
  const request={phase,input};
  const base=root();
  // Only our disposable job cache is pruned. Never touch editions,
  // manuscripts created by other workflows, or the WeChat ledger.
  for(const name of fs.readdirSync(base)){
    if(!/^mcp-[a-f0-9]{40}$/.test(name))continue;
    const old=path.join(base,name),st=fs.lstatSync(old,{throwIfNoEntry:false});
    if(st?.isDirectory()&&Date.now()-st.mtimeMs>ageLimit)fs.rmSync(old,{recursive:true,force:true});
  }
  const jobId='mcp-'+hash(request).slice(0,40),dir=path.join(base,jobId);
  const answer={phase,jobId,running:true};
  try{fs.mkdirSync(dir,{mode:0o700})}
  catch(e:any){
    if(e.code!=='EEXIST')throw e;
    const prior=folder(jobId);
    if(fs.existsSync(path.join(prior,'result.json'))){
      const result=read(prior,'result.json');
      if(!result.failed)return answer;
    }else if(Date.now()-fs.statSync(prior).mtimeMs<26*60000)return answer;
    // An interrupted local operation may be retried, never a submission.
    fs.renameSync(prior,path.join(base,'mcp-'+hash(randomUUID()).slice(0,40)));
    return launch(phase,input);
  }
  write(dir,'request.json',request);
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>
    /^(?:HOME|USER|PATH|TMPDIR|LANG|LC_ALL|TZ|NODE_ENV|WORKBENCH_(?:REDACTION_RULES|POSTS_DIR|SKILLS_DIR))$/.test(k)));
  const child=spawn(process.execPath,['--import','tsx',self,'--local-job',jobId],{
    stdio:'ignore',detached:true,shell:false,env:{...env,WORKBENCH_DATA_DIR:getDataDir(),ENABLE_MODEL_API:'false'}
  });
  child.once('error',()=>write(dir,'result.json',{phase,failed:true,detail:'本机准备进程启动失败。'}));
  child.unref();
  return answer;
}

function extract(dir:string,input:ReturnType<typeof validateSource>){
  const {file,cfg,stamp}=resolveCut(input.source);
  if(stamp!==input.stamp)invalid('成片已变化。');
  const result=collectEvidence(file,input.speech!==false,input.times);
  try{
    if(resolveCut(input.source).stamp!==stamp)invalid('视频在取材中发生变化。');
    const text=result.subtitles||result.transcript;
    const voice=text?fs.readFileSync(bundlePath(result.folder,text),'utf8').slice(0,50000):'';
    const examples=Object.values<any>(cfg.platforms||{}).filter(p=>!p.skip&&(!p.video||p.video===cfg.video))
      .map(p=>p.body||p.desc||p.text).filter(v=>typeof v==='string').sort((a,b)=>b.length-a.length)
      .slice(0,3).map(s=>s.slice(0,2400));
    const context=release('cloud',{title:cfg.name||path.basename(file),examples,voice});
    const frames=result.frames.map(({at,file},i)=>{
      const bytes=fs.readFileSync(bundlePath(result.folder,file));
      fs.writeFileSync(path.join(dir,file),bytes,{flag:'wx',mode:0o600});
      return {frame:i+1,at,digest:hash(bytes.toString('base64'))};
    });
    return {duration:result.duration,sourceKey:result.sourceKey,videoAI:input.aiGenerated===true||cfg.aiGenerated===true,
      frames,context,warning:result.warning};
  }finally{fs.rmSync(result.folder,{recursive:true,force:true});}
}

function build(v:Manuscript){
  const {a,cut}=composeInput(v);
  const dir=cut.dir?articleEdition(cut.dir,cut.version,a,a.aiGenerated):prepareClip(cut.file,{article:a},a.aiGenerated,['gzh']);
  const meta=bundleConfig(dir),article=meta.articleDraft;
  if(article.sourceKey!==a.sourceKey||article.title!==a.title||!article.assetDigest)invalid('图文与原片不符。');
  return {bundle:path.basename(dir),title:a.title,version:bundleVersion(dir),pictureCount:a.figures.length,
    sourceKey:a.sourceKey,assetDigest:article.assetDigest};
}

function worker(jobId:string){
  const dir=folder(jobId),request=read(dir,'request.json');
  if(jobId!=='mcp-'+hash(request).slice(0,40)||fs.existsSync(path.join(dir,'result.json')))return;
  const {phase,input}=request;
  try{
    const result=phase==='source'?extract(dir,input):build(input);
    write(dir,'result.json',{phase,...result});
  }catch(e){
    write(dir,'result.json',{phase,failed:true,detail:e instanceof PrivacyError?e.message:'取材或排版失败，未上传。'});
  }
}

export async function localArticleTool(name:string,args:any){
  if(name==='wechat_video_source')return launch('source',validateSource(args));
  if(name==='wechat_compose'){
    composeInput(args);
    return launch('layout',args);
  }
  if(name!=='wechat_prepare_status'||typeof args?.jobId!=='string'||Object.keys(args).length!==1)invalid('无效的准备任务。');
  const {jobId}=args,dir=folder(jobId);
  for(let n=0;n<20&&!fs.existsSync(path.join(dir,'result.json'));n++)await wait(450);
  if(!fs.existsSync(path.join(dir,'result.json'))){
    if(Date.now()-fs.statSync(dir).mtimeMs>=26*60000)invalid('准备进程已中断，可重新取材或排版。');
    return {jobId,running:true};
  }
  const {sourceKey,assetDigest,frames,...r}=read(dir,'result.json');
  if(r.failed)return {jobId,running:false,...r};
  const prior=readReceipt('gzh',sourceKey);
  const tracking={priorStatus:prior?.status,priorBundle:prior?.bundle};
  if(r.phase==='source'){
    const pictures=frames.map(({frame,digest})=>{
      const bytes=fs.readFileSync(bundlePath(dir,'frame-'+String(frame).padStart(2,'0')+'.jpg'));
      const data=bytes.toString('base64');
      if(hash(data)!==digest)invalid('取材画面已改变。');
      releaseRaster('cloud',bytes);
      return {type:'image',mimeType:'image/jpeg',data};
    });
    return {...r,...tracking,sourceId:jobId,running:false,frames:frames.map(({frame,at})=>({frame,at})),pictures};
  }
  const target=bundleDirectory(r.bundle),article=bundleConfig(target).articleDraft;
  if(bundleVersion(target)!==r.version||article.assetDigest!==assetDigest||article.sourceKey!==sourceKey)
    invalid('图文包已变化，请按新版本核对。');
  return {...r,...tracking,running:false,preview:path.join(target,'图文','公众号预览.html')};
}
if(process.argv[1]===self&&process.argv[2]==='--local-job')worker(process.argv[3]);
