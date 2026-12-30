// Local CLI intake only. The HTTP service never accepts a filesystem path
// supplied by a web page. Produce the same v1 package as a content project.
import path from 'node:path';
import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { getDataDir } from '../db.js';
import { defaultVideoChannels, directChannels, type Channel } from '../../src/maitian.js';
import { bundleConfig, bundleDirectory, bundlePath, stageBundle } from './redaction/bundle.js';
import { mediaDigest, writeVideo } from './redaction/media.js';
import { release } from './redaction/policy.js';
import { PrivacyError } from './redaction-gateway.js';
import { makeCovers, extractCoverFrame } from './maitianCovers.js';
import { getFfmpegPath } from './video.js';
import { articleSpec,composeArticle,articleAssets } from './maitianArticle.js';
import { identifyVideo } from './maitianVideo.js';
import { buildSourceMarkdown, validateMaitianBundleObject } from './maitianBundle.js';

const cut=(s:string,n:number)=>Array.from(s).slice(0,n).join('').trim();
const clean=(s:any)=>typeof s==='string'?s.trim():'';
export function clipCopy(name:string, copy:any, ids:Channel[], duration:number) {
  const title=clean(copy.title)||name.replace(/[_-](?:final|1080p|720p|4k|完整版|成片|v\d+)\b/ig,' ').replace(/[_-]+/g,' ').trim();
  if (!title || /^(?:成片|原片|视频|录屏|导出|output|final|img|mov|untitled|video|dsc|clip|test|export|render|screen recording)[ \d_.-]*$/i.test(title) ||
      !/[a-z\p{Script=Han}]/iu.test(title)) throw new PrivacyError('请按视频内容生成标题和文案，已避免使用通用文件名投稿。',422);
  const length=duration>=60 ? `${Math.floor(duration/60)} 分${duration%60 ? ' '+duration%60+' 秒':''}` : duration+' 秒';
  const body=clean(copy.body)||`《${title}》，全片 ${length}`;
  const tags=(a:any)=>Array.isArray(a)?[...new Set<string>(a.map(clean).map(s=>s.replace(/^#+/,'')).filter(Boolean))]:[];
  const out:Record<string,any>={};
  for (const id of ids) {
    const local=copy.platforms?.[id]||{};
    const t=clean(local.title || local.shortTitle)||title;
    const text=clean(local.desc || local.text || local.body)||body;
    const list=tags(local.tags||local.topics||copy.tags);
    if (id==='bilibili') {
      const category=clean(local.category||copy.category);
      out[id]={title:cut(t,80),desc:cut(text,2000),tags:(list.length?list:[t]).slice(0,10).map(v=>cut(v,20)),...(category?{category}:{})};
    } else if (id==='x') out[id]={text:clean(local.text)||cut(text,135)};
    else {
      const topics=list.slice(0,id==='douyin'?5:10);
      const short=cut(t.replace(/[^\p{Letter}\p{Number}]/gu,''),16);
      const shortTitle=Array.from(short).length<6?cut(short+'完整视频记录',16):short;
      out[id]={...(id==='channels'?{shortTitle}:{title:cut(t,id==='xhs'?20:30)}),body:cut(text,Math.max(1,980-topics.join(' #').length)),topics};
    }
  }
  return release('bundle',{title,platforms:out});
}

export function prepareClip(source:string, copy:any={}, ai=false, ids:Channel[]=defaultVideoChannels, cover?:string) {
  const video=path.resolve(source);
  if (!ids.length || ids.some(id=>!directChannels.includes(id)) || !fs.lstatSync(video).isFile()) throw new PrivacyError('请指定成片文件和支持的视频平台。',400);
  const ext=path.extname(video);
  const {identity,duration}=identifyVideo(video);
  const videoIds=ids.filter(id=>id!=='gzh');
  const raw=copy.article??copy.platforms?.gzh;
  const article=ids.includes('gzh')?articleSpec(raw,duration,identity,ai||copy.aiGenerated===true):undefined;
  const {title,platforms}=videoIds.length?clipCopy(path.basename(video,ext),copy,videoIds,duration):{title:article.title,platforms:{}};
  const ff=getFfmpegPath();
  const aiGenerated=ai || copy.aiGenerated===true || article?.aiGenerated===true;
  const inputs=cover ? [{file:path.resolve(cover),owner:''}] : [];
  const key=createHash('sha256').update(JSON.stringify([identity,title,platforms,aiGenerated,inputs.map(i=>mediaDigest(i.file)),...(article?[article,raw?.coverAt??null]:[])])).digest('hex');
  const id='clip-'+key.slice(0,24),dir=bundleDirectory(id);
  if (fs.existsSync(dir)) {
    const existing=bundleConfig(dir);
    if (existing.id !== id || existing.video!=='成片.mp4' || identifyVideo(bundlePath(dir,existing.video)).identity!==identity)
      throw new PrivacyError('原工程包的视频已变动，已保留原稿。',409);
    // A previous preview can be edited by hand. Never send another
    // caption or per-platform cut in place of the one requested now.
    const prior=article&&existing.articleDraft?articleAssets(dir,existing):null;
    if (existing.aiGenerated!==aiGenerated || existing.schedule ||
        (article && (!prior || !isDeepStrictEqual(prior.article,article) || existing.articleDraft.assetDigest!==prior.digest)) ||
        videoIds.some(id=>{
          const draft=existing.platforms?.[id];
          if (!draft || draft.video && draft.video!==existing.video) return true;
          const { covers,coverKeys,video,...fields }=draft;
          return !isDeepStrictEqual(fields,platforms[id]);
        })) throw new PrivacyError('之前的预览已被修改，已保留原稿。请核对后使用对应工程包。',409);
    return dir;
  }
  const validation=validateMaitianBundleObject({version:1,id,platforms,covers:{}});
  if (validation.errors.length) throw new PrivacyError(validation.errors[0],422);
  const root=path.join(getDataDir(),'maitian-bundles');
  const stage=path.join(root,'.clip-'+randomUUID());
  try {
    stageBundle(stage,out=>{
      const clean=path.join(out,'成片.mp4');
      writeVideo(video,clean,ff);
      if (identifyVideo(clean).identity!==identity) throw new PrivacyError('封装前后的视频流不一致，未投稿。',422);
      fs.mkdirSync(path.join(out,'封面'),{mode:0o700});
      const frame=path.join(out,'frame.png');
      if (!inputs.length && videoIds.some(id=>id!=='x')) {
        extractCoverFrame(clean,duration,frame,ff);
        inputs.push({file:frame,owner:''});
      }
      const {covers,byPlatform}=makeCovers(out,inputs,videoIds,ff);
      if (fs.existsSync(frame)) fs.unlinkSync(frame);
      for (const platform of videoIds) Object.assign(platforms[platform],byPlatform[platform]);
      const articleDraft=article?composeArticle(out,clean,article,covers,raw?.coverAt):undefined;
      const b=release('bundle',{version:1,id,...(articleDraft?{articleDraft}:{}),name:title,video:'成片.mp4',durationSec:duration,covers,platforms,aiGenerated,coverFromVideo:!cover});
      const text=release('bundle',buildSourceMarkdown({title,hasVideo:true,platforms,wechat:articleDraft}));
      fs.writeFileSync(path.join(out,'发布素材.md'),text,{mode:0o600,flag:'wx'});
      fs.writeFileSync(path.join(out,'publish.json'),JSON.stringify(b,null,2),{mode:0o600,flag:'wx'});
    });
    fs.renameSync(stage,dir);
  } finally { if(fs.existsSync(stage)) fs.rmSync(stage,{recursive:true,force:true}); }
  return dir;
}
