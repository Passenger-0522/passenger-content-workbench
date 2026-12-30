// One article, one account, one reversible draft. A failed/ambiguous
// submission is always read-only on subsequent attempts.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { getDataDir } from '../db.js';
import { mediaURL,type WechatArticle } from '../../src/maitianArticle.js';
import type { ArticleMode } from '../../src/maitian.js';
import { readReceipt,recordOutcome,reserveReceipt,publicWechatLink,importReceipt,type ReleaseRow } from './maitianReceipts.js';
import { pause,matchesNews,newsProof,entryId,wechatNews,findPublished,canFreePublish,WechatPause,
  type Pictures,type NewsProof,type OfficialAccount } from './maitianWeChatApi.js';

export type Portal = {
  publish:(proof:NewsProof,checkDraft:()=>Promise<void>,reserve:()=>Promise<void>,submitted:()=>void)=>Promise<void>;
  find:(proof:NewsProof)=>Promise<{url?:string;status?:'review'|'rejected'|'submitted'}|undefined>;
  live:(url:string,proof:NewsProof,images?:Buffer[])=>Promise<boolean>;
};
export type ArticleJob = {
  edition:{article:WechatArticle; images:Record<string,Buffer>; digest:string};
  account:OfficialAccount; portal:Portal; signal:AbortSignal;
  mode:ArticleMode|'verify'; job:string; bundle:string;
  guard:(final:boolean)=>Promise<void>;
  progress:(status:string,msg:string,tab?:string)=>void;
  pauseMs?:number[];
};
type RecordFile=Pictures & {
  fingerprint:string; digest:string; creatingAt?:number; draft?:string;
  method?:'api'|'page'; publish?:string;
};
const bad=():never=>pause('本地微信草稿凭据不完整或已更换公众号，请核对原稿，未重复上传。');
function openRecord(digest:string,fingerprint:string){
  if(!/^[a-f0-9]{64}$/.test(digest)||!/^[a-f0-9]{64}$/.test(fingerprint))bad();
  const root=path.join(getDataDir(),'maitian-wechat');
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  const folder=fs.lstatSync(root);
  if(!folder.isDirectory()||folder.uid!==process.getuid()||folder.mode&0o077)bad();
  const target=path.join(root,digest+'.json');
  const st=fs.lstatSync(target,{throwIfNoEntry:false});
  let local:RecordFile={digest,fingerprint,urls:{}};
  if(st){
    if(!st.isFile()||st.nlink!==1||st.size>32000||st.uid!==process.getuid()||st.mode&0o077)bad();
    try{local=JSON.parse(fs.readFileSync(target,'utf8'));}catch{bad();}
    if(!local||local.digest!==digest||local.fingerprint!==fingerprint||!local.urls||typeof local.urls!=='object'||
       Object.entries(local.urls).some(([k,v])=>!/^wxframe[1-8]$/.test(k)||typeof v!=='string'||!mediaURL(v))||
       [local.draft,local.publish,local.thumb].some(v=>v!=null&&!entryId(v))||
       (local.creatingAt!=null&&!Number.isSafeInteger(local.creatingAt))||
       (local.method!=null&&!['api','page'].includes(local.method)))bad();
  }
  function save(){
    const tmp=target+'.'+randomUUID();
    try{
      const fd=fs.openSync(tmp,'wx',0o600);
      try{fs.writeFileSync(fd,JSON.stringify(local));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
      fs.renameSync(tmp,target);
      const dir=fs.openSync(root,'r');
      try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
    }catch{bad();}
  }
  return {local,save};
}

type Want=ReturnType<typeof wechatNews>;
async function checkRemote(account:OfficialAccount,local:RecordFile,want:Want) {
  const result=await account.request('draft/get',{media_id:local.draft});
  if(!Array.isArray(result.news_item)||result.news_item.length!==1||!matchesNews(result.news_item[0],want))
    pause('微信草稿的标题、摘要、正文、配图或双封面与本机不一致，保留原稿，未发表。');
}
async function prepareDraft(ctx:ArticleJob,local:RecordFile,save:()=>void){
  const {account,progress,edition:{article:a,images},signal}=ctx;
  if(local.draft||local.creatingAt){
    if(!local.thumb||a.figures.some(f=>!local.urls[f.key]))bad();
    progress('核对原稿','复用微信原素材和草稿，不重复上传。');
  }else{
    for(const [index,p] of a.figures.entries()){
      if(local.urls[p.key])continue;
      signal.throwIfAborted();
      progress('上传配图','正在传第 '+(index+1)+' 张，共 '+a.figures.length+' 张。');
      const {url}=await account.request('media/uploadimg',images[p.key]);
      if(typeof url!=='string'||!mediaURL(url))pause('微信未返回可用的配图地址。');
      local.urls[p.key]=url; save();
    }
    if(!local.thumb){
      signal.throwIfAborted();
      progress('上传封面','上传横封面和方封面的组合原图。');
      const cover=await account.request('material/add_material',images[a.master]);
      if(!entryId(cover.media_id))pause('微信未返回封面编号。');
      local.thumb=cover.media_id; save();
    }
  }
  const want=wechatNews(a,local);
  if(!local.draft){
    signal.throwIfAborted();
    if(local.creatingAt){
      const recent=await account.request('draft/batchget',{offset:0,count:20,no_content:0});
      const candidates=recent.item?.filter(v=>v.content?.news_item?.length===1&&matchesNews(v.content.news_item[0],want));
      if(candidates?.length!==1||!entryId(candidates[0].media_id))
        pause('上次存稿结果不明，未创建第二篇，请核对草稿箱。');
      local.draft=candidates[0].media_id;
    }else{
      progress('保存草稿','写入单篇图文，不通知粉丝。');
      await ctx.guard(false);
      local.creatingAt=Date.now();save();
      let result;
      try{result=await account.request('draft/add',{articles:[want]});}
      catch(e){
        // A definitive API refusal is different from a lost reply.
        if(e instanceof WechatPause && e.code>0){delete local.creatingAt;save();}
        throw e;
      }
      if(!entryId(result.media_id))pause('未能确认草稿编号，重试时将只查找原稿。');
      local.draft=result.media_id;
    }
    delete local.creatingAt;save();
  }
  await checkRemote(account,local,want);
  progress('图文已核对','微信已回读单篇标题、摘要、正文、所有配图和两种封面裁切。');
  return want;
}

async function fromOfficial(api:OfficialAccount,local:RecordFile,want:Want){
  if(!local.publish) {
    const url=await findPublished(api,want);
    return url?{url}:undefined;
  }
  const result=await api.request('freepublish/get',{publish_id:local.publish});
  if(String(result.publish_id)!==local.publish)pause('微信返回了另一条发表记录，未确认结果。');
  const s=result.publish_status;
  if(s===1)return {status:'submitted' as const};
  if([2,3,4,5,6].includes(s))return {status:'rejected' as const};
  if(s!==0||result.article_detail?.item?.length!==1)return;
  const url=publicWechatLink(result.article_detail.item[0].article_url);
  if(!url)return;
  if(entryId(result.article_id)){
    const published=await api.request('freepublish/getarticle',{article_id:result.article_id});
    if(published.news_item?.length!==1||!matchesNews(published.news_item[0],want,false))pause('已发表图文与本机稿不匹配，请核对发表记录。');
  }
  return {url};
}

export async function runArticle(ctx:ArticleJob):Promise<{draft?:true;row?:ReleaseRow;failedCheck?:boolean}> {
  const {account,portal,mode,signal,guard,progress,edition:{article,digest}}=ctx;
  const identity=article.sourceKey;
  const meta={id:'gzh' as const,identity,draft:digest,bundle:ctx.bundle,job:ctx.job,ai:article.aiGenerated};
  const history=readReceipt('gzh',identity);
  // A distinct manuscript of an already published cut can be saved as a
  // draft. Never replace or bypass the cut-level release lock for posting.
  if(mode==='draft'){
    if(history&&(history.status!=='published'||history.draft===digest))
      pause('已有相同稿件或尚未核清的提交，未再存稿。');
    const {local,save}=openRecord(digest,account.fingerprint);
    await guard(false);
    signal.throwIfAborted();
    await prepareDraft(ctx,local,save);
    return {draft:true};
  }
  const prior=history;
  const record=(status:ReleaseRow['status'],url?:string)=>recordOutcome('gzh',identity,digest,{status,url});
  if(prior){
    if(prior.draft!==digest)pause('同一条成片已有其他图文的提交记录，已阻止再次发表。');
    if(mode!=='verify'&&['published','rejected'].includes(prior.status))return {row:prior};
  }else if(mode==='verify')pause('未找到这条成片的提交记录，没有上传或发表。');
  const {local,save}=openRecord(digest,account.fingerprint);
  if(prior&&(!local.thumb||!local.draft||!local.method))bad();
  await guard(false);
  signal.throwIfAborted();
  const want=prior?wechatNews(article,local):await prepareDraft(ctx,local,save);
  const proof=newsProof(want,article.aiGenerated);
  const originals=article.figures.map(f=>ctx.edition.images[f.key]);
  const checkDraft=()=>checkRemote(account,local,want);
  let reserved=!!prior,accepted=false;
  const reserve=async()=>{
    if(reserved||mode!=='publish')pause('这篇文章已有提交记录，未再次发表。');
    await guard(true);
    signal.throwIfAborted();
    reserveReceipt(meta);reserved=true;
    progress('提交中','已锁定这条成片，只允许一次单篇发表。');
  };
  const submitted=()=>{
    if(!reserved||accepted)pause('未能确认原稿提交状态。');
    record('submitted');accepted=true;
    progress('核验中','微信已收到提交，正在回读发表记录和公开文章。');
  };
  if(!prior){
    local.method=(await canFreePublish(account))?'api':'page';
    save();
    if(local.method==='api'){
      const existing=await findPublished(account,want);
      if(existing){
        if(!(await portal.live(existing,proof,originals)))pause('找到同名记录，公开页面未能核对，已拦截重复发表。');
        const at=new Date().toISOString();
        return {row:importReceipt({...meta,at,checkedAt:at,status:'published',url:existing})};
      }
      await checkDraft();
      await reserve();
      // Never fall through to a web click on unknown/negative API results.
      let result;
      try{result=await account.request('freepublish/submit',{media_id:local.draft});}
      catch(e){
        if(e instanceof WechatPause&&e.code>0)return {row:record('rejected')};
        throw e;
      }
      const id=String(result.publish_id??'');
      if(!/^[0-9]{1,24}$/.test(id))return {row:record('uncertain'),failedCheck:true};
      local.publish=id;save();submitted();
    }else{
      progress('打开公众号后台','当前公众号没有开放发表接口，将在微信后台核对原稿，只发表，不群发。');
      await portal.publish(proof,checkDraft,reserve,submitted);
      if(!reserved)pause('没有找到可确认的单篇发表操作，微信草稿已保留。');
    }
  }else progress('核验中','已有提交记录，本次只回读，不再次上传、存稿或发表。');

  let candidate=prior?.url,readbacks=0;
  let last:ReleaseRow['status']|undefined;
  for(const ms of ctx.pauseMs||[0,2000,5000,9000,15000,22000,30000,45000,60000,90000]){
    signal.throwIfAborted();
    if(ms)await delay(ms,undefined,{signal});
    await guard(false);
    if(!candidate){
      const found=local.method==='api'?await fromOfficial(account,local,want):await portal.find(proof);
      if(found?.status==='rejected')return {row:record('rejected')};
      if(found?.status){
        if(found.status==='review'&&last!=='review'){
          record('review');
          ctx.progress('核验中','微信审核中，等待正式链接，临时预览不会作为发表回执。');
        }
        last=found.status;
      }
      candidate=publicWechatLink(found?.url);
    }
    if(candidate){
      if(await portal.live(candidate,proof,originals))return {row:record('published',candidate)};
      // Review may take minutes. A definitive URL with a mismatched page
      // only gets a short retry window and never a fresh submission.
      if(++readbacks>=3)break;
    }
  }
  if(last==='review')return {row:record('review')};
  if(last==='submitted')return {row:record('submitted')};
  return {row:record('uncertain'),failedCheck:true};
}
