// Official WeChat endpoints only. There is deliberately no mass messaging,
// deletion, editing, callback, third-party proxy or caller-defined host.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import tls from 'node:tls';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { controller,controllerId } from './maitianSplit.mjs';
import { createHash,randomUUID } from 'node:crypto';
import { parseEnv } from 'node:util';
import { mediaURL,renderArticle,type WechatArticle } from '../../src/maitianArticle.js';
import { isChinaLocationText,getMaitianProxyConfig } from './maitianRunner.js';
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
const host='api.weixin.qq.com';
const unavailable=():never=>pause('未确认微信接口连接为国内直连，已停止，未改用代理上传。','网络待确认');

// A successful token request does not authorize a content route. Only this
// fixed request may run before the split. Its reply lives for one job only.
type Ticket={owner:string;access:string;until:number};
const tickets=new WeakMap<AbortSignal,Ticket>();
function parseReply(raw:string){
  if(raw.length>4000000)throw Error();
  // Preserve numeric publish IDs before JavaScript rounds them.
  const obj=JSON.parse(raw.replace(/("publish_id"\s*:\s*)(\d+)(?=\s*[,}])/g,'$1"$2"'));
  if(!obj||typeof obj!=='object'||Array.isArray(obj))throw Error();
  if(obj.errcode!=null&&Number(obj.errcode)!==0)throw apiError(Number(obj.errcode)||-1);
  return obj;
}
function tokenBody(cfg:ReturnType<typeof credentials>){
  return JSON.stringify({grant_type:'client_credential',appid:cfg.appid,secret:cfg.secret,force_refresh:false});
}
function ticket(cfg:ReturnType<typeof credentials>,obj:any):Ticket{
  if(typeof obj.access_token!=='string'||!obj.access_token)pause('微信未确认公众号身份。');
  const ttl=Number(obj.expires_in);
  return {owner:sha(tokenBody(cfg)),access:obj.access_token,
    until:Date.now()+1000*(Number.isFinite(ttl)?Math.max(0,Math.min(ttl-60,7000)):300)};
}
export async function prepareWechatAuthorization(signal:AbortSignal){
  if(signal.aborted)return;
  if(process.env.NODE_ENV==='test'||process.env.VITEST)pause('隔离测试不会连接真实公众号。');
  // With no active split, authenticate on the checked direct connection.
  // Failure here can only lead to a fresh token request on that connection.
  try{
    const key=controllerId();
    if(!key||getMaitianProxyConfig().mode!=='bypass_domestic')return;
    const state:any=await controller('read',null,key);
    if(!state.tun||state.mode!=='global')return;
    const cfg=credentials();
    const r=await fetch('https://api.weixin.qq.com/cgi-bin/stable_token',{
      method:'POST',headers:{'content-type':'application/json; charset=utf-8',connection:'close'},
      body:tokenBody(cfg),credentials:'omit',redirect:'error',cache:'no-store',
      signal:AbortSignal.any([signal,AbortSignal.timeout(9500)])});
    if(!r.ok)return;
    const auth=ticket(cfg,parseReply(await r.text()));
    signal.throwIfAborted();
    tickets.set(signal,auth);
    signal.addEventListener('abort',()=>tickets.delete(signal),{once:true});
  }catch{ /* Retry authentication only on the verified direct connection. */ }
}

// Require the exact TLS socket, not just a successful probe of some other
// hostname or an older connection. The request has not been written yet.
type WechatFlow={type:string;port:string;target:string;host:string;direct:boolean;rule:boolean};
export function verifiedWechatFlow(flows:WechatFlow[],port:number){
  const candidates=flows.filter(f=>f.type==='TCP'&&f.port===String(port)&&f.target==='443');
  if(!candidates.length)return 'pending';
  const f=candidates[0];
  return candidates.length===1&&f.host===host&&f.direct===true&&f.rule===true?'direct':'blocked';
}
async function checkSocket(socket:tls.TLSSocket,key:string,signal:AbortSignal){
  if(!socket.authorized||!socket.localPort||socket.destroyed||key!==controllerId())unavailable();
  if(key){
    const state:any=await controller('read',null,key);
    if(state.tun){
      if(state.mode!=='rule')unavailable();
      for(let i=0;i<5;i++){
        const verdict=verifiedWechatFlow(await controller('list',null,key) as WechatFlow[],socket.localPort);
        if(verdict==='direct')return;
        if(verdict==='blocked')unavailable();
        await delay(120,undefined,{signal});
      }
      unavailable();
    }
  }
  // Native macOS without a TUN. Reject virtual interfaces and unknown routes.
  if(process.platform!=='darwin'||!socket.remoteAddress)unavailable();
  const family=socket.remoteFamily==='IPv6'?'-inet6':'-inet';
  const {stdout}=await promisify(execFile)('/sbin/route',['-n','get',family,socket.remoteAddress],{signal,timeout:2500});
  if(!/^\s*interface:\s*en\d+\s*$/m.test(stdout))unavailable();
}

async function directCall(url:URL,payload:any,signal:AbortSignal,guard:()=>Promise<void>){
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(25000)]);
  deadline.throwIfAborted();
  const key=controllerId();
  const socket=tls.connect({host,servername:host,port:443,rejectUnauthorized:true,ALPNProtocols:['http/1.1']});
  const cancel=()=>socket.destroy();
  deadline.addEventListener('abort',cancel,{once:true});
  const agent=new https.Agent({keepAlive:false,maxSockets:1});
  // A disconnect during the asynchronous route check must not become
  // an uncaught EventEmitter error or cause a reconnect on another route.
  socket.on('error',()=>{});
  try{
    await new Promise<void>((resolve,reject)=>{
      socket.once('secureConnect',resolve);
      socket.once('error',reject);
      socket.once('close',()=>reject(Error()));
    });
    await guard();
    try{await checkSocket(socket,key,deadline);}catch{unavailable();}
    deadline.throwIfAborted();
    if(socket.destroyed||key!==controllerId())unavailable();
    let body:Buffer,contentType:string;
    if(Buffer.isBuffer(payload)){
      const boundary='wx'+randomUUID().replaceAll('-','');
      contentType='multipart/form-data; boundary='+boundary;
      body=Buffer.concat([Buffer.from('--'+boundary+'\r\nContent-Disposition: form-data; name="media"; filename="image.jpg"\r\nContent-Type: image/jpeg\r\n\r\n'),payload,Buffer.from('\r\n--'+boundary+'--\r\n')]);
    }else{
      contentType='application/json; charset=utf-8';
      body=Buffer.from(JSON.stringify(payload));
    }
    let used=false;
    agent.createConnection=()=>{
      if(used||socket.destroyed)unavailable();
      used=true;return socket;
    };
    const raw=await new Promise<string>((resolve,reject)=>{
      const req=https.request(url,{method:'POST',agent,signal:deadline,
        headers:{'content-type':contentType,'content-length':body.length,connection:'close'}},r=>{
        const chunks:Buffer[]=[];
        let bytes=0;
        r.on('error',reject);
        if(r.statusCode!==200){r.destroy();return reject(Error());}
        r.on('data',(chunk:Buffer)=>{
          bytes+=chunk.length;
          if(bytes>4000000)r.destroy(Error());
          else chunks.push(chunk);
        });
        r.once('end',()=>resolve(Buffer.concat(chunks).toString('utf8')));
      });
      req.once('error',reject);
      req.once('socket',s=>{
        if(s!==socket||!socket.authorized||socket.destroyed||deadline.aborted){req.destroy();return reject(Error());}
        req.end(body);
      });
    });
    return parseReply(raw);
  }finally{deadline.removeEventListener('abort',cancel);agent.destroy();socket.destroy();}
}
export function officialAccount(signal:AbortSignal,guard:()=>Promise<void>):OfficialAccount {
  if(process.env.NODE_ENV==='test'||process.env.VITEST)pause('隔离测试不会连接真实公众号。');
  const cfg=credentials();
  const warmed=tickets.get(signal);
  tickets.delete(signal);
  if(warmed&&warmed.owner!==sha(tokenBody(cfg)))pause('任务中公众号配置已变化，已停止。');
  let auth=warmed;
  let lastExit=0;
  async function call(api:Endpoint|'stable_token',payload:any){
    signal.throwIfAborted();
    if(api!=='stable_token'&&!paths.includes(api))pause('未授权的接口。');
    await guard();
    if(Date.now()-lastExit>12000){await accountRoute(signal);lastExit=Date.now();}
    const url=new URL('https://api.weixin.qq.com/cgi-bin/'+api);
    if(api!=='stable_token')url.searchParams.set('access_token',auth!.access);
    if(api==='material/add_material')url.searchParams.set('type','image');
    try{return await directCall(url,payload,signal,guard);}
    catch(e){
      signal.throwIfAborted();
      if(e instanceof WechatPause)throw e;
      pause('微信接口未返回可核对的结果，请查原记录，不能重复提交。','连接中断');
    }
  }
  return {
    fingerprint:sha(cfg.appid),
    async request(api,payload){
      if(!paths.includes(api))pause('未授权的接口。');
      if(!auth||Date.now()>=auth.until)
        auth=ticket(cfg,await call('stable_token',JSON.parse(tokenBody(cfg))));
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
  if(typeof html!=='string'||html.length>500000)return;
  // The web editor inserts one inert marker on autosave. Reject all other
  // mp-* elements, attributes, marker payloads and duplicates as before.
  html=html.replace('<mp-style-type data-value="10000"></mp-style-type>','');
  if(/<(?:iframe|video|audio|script|a|object|form|style|input|embed|mp-[\w-]+)\b|\son[a-z]+\s*=/i.test(html))return;
  const images=Array.from(html.matchAll(/<img\b[^>]*>/gi),m=>decodeText(
    /(?:^|\s)data-src\s*=\s*["']([^"']+)["']/i.exec(m[0])?.[1]||/(?:^|\s)src\s*=\s*["']([^"']+)["']/i.exec(m[0])?.[1]||''));
  const text=compact(decodeText(html.replace(/<[^>]*>/g,'')));
  if(!text||!images.length||images.some(v=>!mediaURL(v)))return;
  return {text,images:images.map(s=>new URL(s).pathname)};
}
// WeChat changes the final image size segment when saving a JPEG.
// Preserve the complete namespace and asset ID. Never strip arbitrary
// trailing numbers or match a set of URLs without respecting their order.
function variants(pathname:string){
  const match=/^(\/(?:sz_)?mmbiz_jpg\/[a-zA-Z0-9_-]+\/)(0|640)$/.exec(pathname);
  return match?[match[1]+'0',match[1]+'640']:[pathname];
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
  return Boolean(one&&two&&one.text===two.text&&one.images.length===two.images.length&&
    one.images.every((image,i)=>variants(two.images[i]).includes(image)));
}
export function newsProof(want:ReturnType<typeof wechatNews>,aiGenerated=false){
  const proof=markupProof(want.content);
  if(!proof)pause('图文内容校验失败。');
  return {aiGenerated,title:want.title,digest:want.digest,...proof,imagePaths:proof.images.map(variants)};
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
