// An edition is bound to one cut, a reviewed manuscript, frame positions,
// two cover designs, and the exact bytes that make it into the article.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash,randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { bundleConfig,bundlePath,bundleDirectory,bundleVersion,stageBundle } from './redaction/bundle.js';
import { inspectBundleAsset,checkVideoContainer } from './redaction/media.js';
import { getFfmpegPath } from './video.js';
import { identifyVideo } from './maitianVideo.js';
import { release } from './redaction/policy.js';
import { PrivacyError } from './redaction-gateway.js';
import { inspectImageDimensions } from './handoff.js';
import { type WechatArticle, normalizeArticle, escapeArticle, renderArticle, validateArticle, isIllustrated } from '../../src/maitianArticle.js';

const fail=(m:string):never=>{ throw new PrivacyError(m,422); };
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
function ff(args:string[]){
  const exe=getFfmpegPath();
  if(!exe)fail('缺少 FFmpeg，无法提取文章配图。');
  try{execFileSync(exe,['-nostdin','-v','error','-n','-protocol_whitelist','file,pipe',...args],{stdio:'pipe',timeout:35000});}
  catch{fail('画面提取失败，请核对视频和配图时间。');}
}
export function still(video:string, at:number, target:string, width=1080){
  if(!Number.isFinite(at)||at<0)fail('无效的配图时间。');
  ff(['-ss',String(at),'-i',video,'-map','0:V:0','-map_metadata','-1','-map_chapters','-1','-vf',
    'scale=w='+width+':h='+Math.round(width*1.4)+':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1',
    '-frames:v','1','-q:v','3',target]);
  if(!fs.existsSync(target))fail('在所选时间没有找到画面。');
  fs.chmodSync(target,0o600);
  inspectBundleAsset(target,false,'bundle');
}
const label=(sec:number)=>'视频手记   /   '+String(Math.floor(sec/60)).padStart(2,'0')+'′'+String(Math.floor(sec%60)).padStart(2,'0')+'″';
function drawCover(folder:string,background:string,headline:string,duration:number){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'maitian-illustration-'));
  try{
    const binary=path.join(tmp,'cover'),temp=path.join(tmp,'master.png');
    const source=fileURLToPath(new URL('./maitianArticleCover.m',import.meta.url));
    if(process.platform!=='darwin')fail('当前图文封面需要原 Mac 工作台的系统字体和图像工具。');
    try{
      execFileSync('/usr/bin/clang',['-fno-modules','-fobjc-arc',source,'-framework','AppKit','-framework','Foundation','-o',binary],
        {timeout:22000,stdio:'pipe'});
      execFileSync(binary,[background,temp],{input:JSON.stringify({headline,label:label(duration)}),timeout:12000,stdio:'pipe'});
    }catch{fail('双封面制作失败，请检查系统命令行工具或缩短封面标题。');}
    for(const [key,filter]of [['wxmaster','null'],['wxwide','crop=1410:600:0:0'],['wxsquare','crop=600:600:1410:0']]){
      const dest=path.join(folder,key+'.jpg');
      ff(['-i',temp,'-map_metadata','-1','-vf',filter,'-frames:v','1','-q:v','2',dest]);
      fs.chmodSync(dest,0o600);
      inspectBundleAsset(dest,false,'bundle');
    }
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
}

export function articleSpec(raw:any,duration:number,identity:string,ai:boolean){
  let a:WechatArticle;
  try{
    if(raw?.sourceKey && raw.sourceKey!==identity)fail('文稿所用的视频已经变化，请按本次成片重写。');
    a=normalizeArticle(raw,duration,identity,ai||raw?.aiGenerated===true);
    if(a.coverTitle.replace(/\|/g,'').trim().length===0||a.coverTitle.split('|').length>3)fail('请检查封面标题分行。');
    renderArticle(a,Object.fromEntries(a.figures.map(v=>[v.key,'https://mmbiz.qpic.cn/mmbiz_jpg/'+v.key+'/0?wx_fmt=jpeg'])));
  }catch(e:any){fail(e.message||'图文格式有误。');}
  return release('bundle',a!);
}
export function articleKeys(a:WechatArticle) {
  return [a.master,'wxwide','wxsquare',...a.figures.map(v=>v.key)];
}
export function articleAssets(dir:string,b:any,inspected=false){
  const a=validateArticle(b.articleDraft??b.platforms?.gzh);
  const images:Record<string,Buffer>={};
  const dims={wxmaster:[2010,600],wxwide:[1410,600],wxsquare:[600,600]};
  for (const k of articleKeys(a)){
    const file=bundlePath(dir,b.covers[k]);
    if(!inspected)inspectBundleAsset(file,false,'autofill');
    const info=inspectImageDimensions(file);
    if(!info.valid || dims[k] && (info.width!==dims[k][0]||info.height!==dims[k][1]))fail('公众号封面或配图尺寸有误。');
    const content=fs.readFileSync(file);
    if(content[0]!==255||content[1]!==216||content.length>(k==='wxmaster'?2000000:990000))fail('公众号图片格式或大小超出限制。');
    images[k]=content;
  }
  const digest=hash([a,Object.entries(images).map(([k,v])=>[k,createHash('sha256').update(v).digest('hex')])]);
  return {article:a,images,digest};
}

export function composeArticle(out:string,video:string,a:WechatArticle,covers:Record<string,string>,hint?:number) {
  const folder=path.join(out,'图文');
  fs.mkdirSync(folder,{mode:0o700});
  const keys=articleKeys(a);
  for(const k of keys){
    if(Object.hasOwn(covers,k))fail('工程包已经包含同名图文素材。');
    covers[k]='图文/'+k+'.jpg';
  }
  for(const fig of a.figures)still(video,fig.at,path.join(folder,fig.key+'.jpg'));
  const source=hint==null?path.join(folder,a.figures[0].key+'.jpg'):path.join(folder,'.poster.jpg');
  if(hint!=null){
    if(!Number.isFinite(hint)||hint<0||hint>=a.duration)fail('封面取帧超出成片时长。');
    still(video,hint,source,1600);
  }
  drawCover(folder,source,a.coverTitle,a.duration);
  if(hint!=null)fs.unlinkSync(source);
  const {images,digest}=articleAssets(out,{articleDraft:a,covers},true);
  const urls=Object.fromEntries(Object.entries(images).map(([k,bytes])=>[k,'data:image/jpeg;base64,'+bytes.toString('base64')]));
  const fragment=renderArticle(a,urls,true);
  const preview=`<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>${escapeArticle(a.title)}</title><body style="margin:0;background:#f4f4f5;color:#18181b;font-family:-apple-system,BlinkMacSystemFont,sans-serif"><main style="box-sizing:border-box;max-width:711px;padding:24px 17px;margin:0 auto;background:white"><img style="width:100%;border-radius:10px" alt="横版封面" src="${urls.wxwide}"><h1 style="font-size:23px;margin:26px 10px 12px;line-height:1.4;text-wrap:balance">${escapeArticle(a.title)}</h1><p style="margin:0 10px 27px;color:#71717a;line-height:1.8;font-size:14px">${escapeArticle(a.digest)}</p>${fragment}</main></body></html>`;
  for(const [name,content] of [['公众号正文.html',fragment],['公众号预览.html',preview],['公众号文章.md','# '+a.title+'\n\n'+a.body+'\n']]){
    fs.writeFileSync(path.join(folder,name),content,{flag:'wx',mode:0o600});
  }
  return {...a,assetDigest:digest};
}

export function sourceVideo(dir:string,b:any){
  const choices=[...new Set<string>([b.video,...Object.values<any>(b.platforms||{}).map(p=>p?.video)].filter(Boolean))];
  const rel=b.video || (choices.length===1&&choices[0]);
  if(!rel)fail('请指定文章对应的唯一成片。');
  const file=bundlePath(dir,rel);
  checkVideoContainer(file);
  return file;
}

// Build a separate edition for a handoff or project. Never mutate a prior
// release, inherit a different cut, or copy a whole private folder.
export function articleEdition(input:string,version:string,payload:any,ai=false) {
  const dir=bundleDirectory(input),cfg=bundleConfig(dir);
  if(!version||bundleVersion(dir)!==version)fail('原工程包已变化，请重新核对。');
  if(isIllustrated(cfg.articleDraft)&&!payload&&(!ai||cfg.articleDraft.aiGenerated)){
    // The locked publish snapshot will still hash the actual video and
    // verify every asset. Do not re-read a multi-GB cut in the CLI too.
    validateArticle(cfg.articleDraft);
    return dir;
  }
  const video=sourceVideo(dir,cfg),source=identifyVideo(video);
  const spec=payload||cfg.articleDraft||cfg.platforms?.gzh;
  if(spec?.derivedFrom)fail('公众号需独立长文，已保留原视频简介。');
  const a=articleSpec(spec,source.duration,source.identity,ai||cfg.aiGenerated===true);
  if(isIllustrated(cfg.articleDraft)&&!payload&&isDeepStrictEqual(a,validateArticle(cfg.articleDraft)))return dir;
  const id='article-'+hash([2,path.basename(dir),version,a,spec?.coverAt??null]).slice(0,24);
  const target=bundleDirectory(id);
  if(fs.existsSync(target)){
    const prev=bundleConfig(target);
    if(!isDeepStrictEqual(validateArticle(prev.articleDraft),a)||prev.articleDraft.assetDigest!==articleAssets(target,prev).digest)fail('已保存的图文版本有变化，请保留原稿。');
    return target;
  }
  const stage=path.join(path.dirname(dir),'.article-'+randomUUID());
  try {
    stageBundle(stage,out=>{
      const covers={...cfg.covers};
      const platforms={...cfg.platforms};
      delete platforms.gzh;
      for(const k of Object.keys(covers))if(/^wx(?:master|square|wide|frame\d+)$/.test(k))delete covers[k];
      const names=new Set([cfg.video,...Object.values<any>(platforms).map(v=>v.video),...Object.values(covers)].filter(Boolean));
      for(const rel of names){
        if(!/\.(?:mp4|mov|mkv|webm|jpe?g|png|webp|gif)$/i.test(rel))fail('素材类型不受支持。');
        const src=bundlePath(dir,rel),dest=bundlePath(out,rel);
        if(!fs.statSync(src).isFile())fail('原工程包素材不完整。');
        fs.mkdirSync(path.dirname(dest),{recursive:true,mode:0o700});
        fs.copyFileSync(src,dest,fs.constants.COPYFILE_FICLONE|fs.constants.COPYFILE_EXCL);
      }
      const file=sourceVideo(out,{...cfg,platforms});
      if(identifyVideo(file).identity!==source.identity)fail('成片已变化，已停止生成文章。');
      const articleDraft=composeArticle(out,file,a,covers,spec?.coverAt);
      const b=release('bundle',{...cfg,id,name:'公众号 · '+a.title,source_backup:undefined,platforms,covers,articleDraft,aiGenerated:a.aiGenerated});
      fs.writeFileSync(path.join(out,'publish.json'),JSON.stringify(b,null,2),{flag:'wx',mode:0o600});
      if(bundleVersion(dir)!==version)fail('原工程包已变化，已停止。');
    });
    fs.renameSync(stage,target);
  }finally{if(fs.existsSync(stage))fs.rmSync(stage,{recursive:true,force:true});}
  return target;
}
