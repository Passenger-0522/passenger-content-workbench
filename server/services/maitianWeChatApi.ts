// Official WeChat endpoints only. There is deliberately no mass messaging,
// deletion, editing, callback, third-party proxy or caller-defined host.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parseEnv } from 'node:util';
import { mediaURL,renderArticle,type WechatArticle } from '../../src/maitianArticle.js';
import { isChinaLocationText } from './maitianRunner.js';
import { publicWechatLink } from './maitianReceipts.js';

export class WechatPause extends Error {
  constructor(message:string,readonly status='需核对',readonly code=0){super(message);}
}
export function pause(message:string,status='需核对'):never{throw new WechatPause(message,status);}
const paths=['draft/get','draft/add','draft/batchget','material/add_material','media/uploadimg','openapi/quota/get',
  'freepublish/batchget','freepublish/get','freepublish/getarticle','freepublish/submit'] as const;
type Endpoint=typeof paths[number];
export interface OfficialAccount {
  fingerprint:string;
  request:(api:Endpoint,body:any)=>Promise<any>;
}
const sha=(v:string)=>createHash('sha256').update(v).digest('hex');
export const entryId=(v:any):v is string=>typeof v==='string'&&/^[A-Za-z0-9_=-]{1,180}$/.test(v);

// API uploads originate in Node, not the dedicated Chrome profile.
// Require two fresh mainland observations on this transport as well.
export function serviceProbe(index:number,bytes:Uint8Array){
  if(bytes.length>32000)return false;
  const utf=new TextDecoder().decode(bytes);
  const raw=utf.includes('�')?new TextDecoder('gb18030').decode(bytes):utf;
  const address=/\b(?:\d{1,3}\.){3}\d{1,3}\b/;
  try{
    if(index===0){
      const info=JSON.parse(raw.trim());
      const site=[info.pro,info.city,info.addr].filter(Boolean).join(' ');
      return address.test(info.ip||'')&&!site.includes('�')&&isChinaLocationText(site);
    }
    const site=raw.split('来自于').at(1)?.trim().slice(0,75)||'';
    return address.test(raw)&&!!site&&!site.includes('�')&&isChinaLocationText(site);
  }catch{return false;}
}
async function accountRoute(signal:AbortSignal){
  const endpoints=['https://whois.pconline.com.cn/ipJson.jsp?json=true','https://myip.ipip.net/'];
  const checks=await Promise.all(endpoints.map(async(url,i)=>{
    try{
      const r=await fetch(url,{redirect:'error',credentials:'omit',headers:{connection:'close'},cache:'no-store',
        signal:AbortSignal.any([signal,AbortSignal.timeout(7500)])});
      return r.ok&&serviceProbe(i,new Uint8Array(await r.arrayBuffer()));
    }catch{return false;}
  }));
  signal.throwIfAborted();
  if(!checks.every(Boolean))pause('公众号接口服务未确认大陆出口，未继续上传或发表。','网络待确认');
}
function credentials(){
  try{
    const file=path.join(os.homedir(),'.config','wenyan-md','wechat.env');
    const st=fs.lstatSync(file);
    if(!st.isFile()||st.nlink!==1||st.size>16384||st.uid!==process.getuid()||(st.mode&0o077)||fs.realpathSync(file)!==file)throw Error();
    const env=parseEnv(fs.readFileSync(file,'utf8'));
    const appid=env.WECHAT_APP_ID, secret=env.WECHAT_APP_SECRET;
    if(!/^wx[\w-]{10,32}$/.test(appid)||!/^[\w-]{8,100}$/.test(secret))throw Error();
    return {appid,secret};
  }catch{pause('未找到受保护的公众号配置，请在本机检查账号配置和文件权限。');}
}
function apiError(code:number){
  const msg=code===40164?'当前出口未列入公众号接口白名单，请在微信后台核对网络。':
    [40001,40013,40125,42001,40014].includes(code)?'公众号接口凭据无效或已过期，请在本机核对配置。':
    [45009,45011,45028].includes(code)?'微信调用额度已用完，请稍后核查原稿。':
    code===40007?'微信未找到原草稿或素材，请先核对微信草稿箱和发表记录。':
    [48001,76022].includes(code)?'这个公众号未开放该接口。':'微信未确认本次操作，请核实原记录。';
  return new WechatPause(msg+'（微信 '+code+'）',code===40164?'网络待确认':'需核对',code);
}
export function officialAccount(signal:AbortSignal,guard:()=>Promise<void>):OfficialAccount {
  if(process.env.NODE_ENV==='test'||process.env.VITEST)pause('隔离测试不会连接真实公众号。');
  const cfg=credentials();
  let access='',lastExit=0;
  async function transport(){
    await guard();
    if(Date.now()-lastExit>12000){await accountRoute(signal);lastExit=Date.now();}
  }
  async function call(api:Endpoint|'stable_token',payload:any){
    signal.throwIfAborted();
    if(api!=='stable_token'&&!paths.includes(api))pause('未授权的接口。');
    const url=new URL('https://api.weixin.qq.com/cgi-bin/'+api);
    if(api!=='stable_token')url.searchParams.set('access_token',access);
    if(api==='material/add_material')url.searchParams.set('type','image');
    try{
      let body:string|FormData;
      if(Buffer.isBuffer(payload)){
        const form=new FormData();
        form.append('media',new Blob([new Uint8Array(payload)],{type:'image/jpeg'}),'image.jpg');
        body=form;
      }else body=JSON.stringify(payload);
      const response=await fetch(url,{method:'POST',body,headers:typeof body==='string'?{'content-type':'application/json; charset=utf-8',connection:'close'}:{connection:'close'},
        cache:'no-store',credentials:'omit',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(25000)])});
      if(!response.ok)throw Error();
      // WeChat sometimes returns a large numeric publish_id. Preserve it
      // as a string before JS can round it.
      const raw=await response.text();
      if(raw.length>4000000)throw Error();
      const obj=JSON.parse(raw.replace(/("publish_id"\s*:\s*)(\d+)(?=\s*[,}])/g,'$1"$2"'));
      if(!obj||typeof obj!=='object'||Array.isArray(obj))throw Error();
      if(obj.errcode!=null && Number(obj.errcode)!==0)throw apiError(Number(obj.errcode)||-1);
      return obj;
    }catch(e){
      signal.throwIfAborted();
      if(e instanceof WechatPause)throw e;
      pause('微信接口未返回可核对的结果，请查原记录，不能重复提交。','连接中断');
    }
  }
  return {
    fingerprint:sha(cfg.appid),
    async request(api,payload){
      if(!access){
        await transport();
        const result=await call('stable_token',{...cfg,grant_type:'client_credential',force_refresh:false});
        if(typeof result.access_token!=='string'||!result.access_token)pause('微信未确认公众号身份。');
        access=result.access_token;
      }
      if(['media/uploadimg','material/add_material','draft/add','freepublish/submit'].includes(api))await transport();
      return call(api,payload);
    }
  };
}

export const wechatCrop=[
  {ratio:'2.35_1',x1:'0',y1:'0',x2:'0.701493',y2:'1'},
  {ratio:'1_1',x1:'0.701493',y1:'0',x2:'1',y2:'1'},
];
export type Pictures={thumb?:string; urls:Record<string,string>};
export function wechatNews(a:WechatArticle,p:Pictures){
  if(!entryId(p.thumb))pause('封面未获得微信永久素材编号。');
  return {article_type:'news',title:a.title,digest:a.digest,content:renderArticle(a,p.urls),
    thumb_media_id:p.thumb,cover_info:{crop_percent_list:wechatCrop}};
}
export function decodeText(s:string) {
  return s.replace(/&(#(?:x[\da-f]{1,6}|\d{1,7})|nbsp|lt|gt|amp|apos|quot);/gi,(_,code:string)=>{
    if(code.startsWith('#')){
      const i=code[1].toLowerCase()==='x'?parseInt(code.slice(2),16):Number(code.slice(1));
      return i>0&&i<=0x10ffff?String.fromCodePoint(i):'';
    }
    return ({nbsp:' ',lt:'<',gt:'>',amp:'&',apos:"'",quot:'"'})[code.toLowerCase()];
  });
}
export const compact=(s:string)=>s.normalize('NFC').replace(/[\s\u200b\ufeff]/g,'');
export function markupProof(html:string){
  if(typeof html!=='string'||html.length>500000||/<(?:iframe|video|audio|script|a|object|form|style|input|embed|mp-[\w-]+)\b|\son[a-z]+\s*=/i.test(html))return;
  const images=Array.from(html.matchAll(/<img\b[^>]*>/gi),m=>decodeText(
    /(?:^|\s)data-src\s*=\s*["']([^"']+)["']/i.exec(m[0])?.[1]||/(?:^|\s)src\s*=\s*["']([^"']+)["']/i.exec(m[0])?.[1]||''));
  const text=compact(decodeText(html.replace(/<[^>]*>/g,'')));
  if(!text||!images.length||images.some(v=>!mediaURL(v)))return;
  return {text,images:images.map(s=>new URL(s).pathname)};
}
export function matchesNews(got:any,want:ReturnType<typeof wechatNews>,crop=true){
  if(!got||got.title!==want.title||got.digest!==want.digest||got.thumb_media_id!==want.thumb_media_id||
     got.article_type && got.article_type!=='news'||got.content_source_url)return false;
  if(crop){
    const actual=got.cover_info?.crop_percent_list;
    if(!Array.isArray(actual)||actual.length!==2||!wechatCrop.every(w=>actual.some(z=>z?.ratio===w.ratio&&
        ['x1','y1','x2','y2'].every(k=>z[k]!=null&&z[k]!==''&&Math.abs(Number(z[k])-Number(w[k]))<=.001))))return false;
  }
  const one=markupProof(got.content),two=markupProof(want.content);
  return Boolean(one&&two&&one.text===two.text&&JSON.stringify(one.images)===JSON.stringify(two.images));
}
export function newsProof(want:ReturnType<typeof wechatNews>){
  const proof=markupProof(want.content);
  if(!proof)pause('图文内容校验失败。');
  return {title:want.title,digest:want.digest,...proof};
}
export type NewsProof=ReturnType<typeof newsProof>;
export async function canFreePublish(w:OfficialAccount){
  try{
    const quota=(await w.request('openapi/quota/get',{cgi_path:'/cgi-bin/freepublish/submit'})).quota;
    if(!(quota?.daily_limit>0))return false;
    if(quota.remain!=null&&Number(quota.remain)<=0)pause('微信今日发表额度已用完，已保留草稿。');
    return true;
  }catch(e){
    if(e instanceof WechatPause&&[48001,76022].includes(e.code))return false;
    throw e;
  }
}
export async function findPublished(w:OfficialAccount,want:ReturnType<typeof wechatNews>){
  const got=await w.request('freepublish/batchget',{offset:0,count:20,no_content:0});
  if(!Array.isArray(got.item)&&got.total_count!==0)pause('未能核实公众号发表记录。');
  const list=(got.item||[]).flatMap(n=>n.content?.news_item||[]).filter(n=>n.title===want.title);
  if(list.length===0)return;
  const url=list.length===1&&matchesNews(list[0],want,false)&&publicWechatLink(list[0].url);
  if(!url)pause('最近发表记录里已有同名内容，未重复发表。');
  return url as string;
}
