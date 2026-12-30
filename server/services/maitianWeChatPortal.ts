import {execFileSync} from 'node:child_process';
import {getFfmpegPath} from './video.js';
import { setTimeout as delay } from 'node:timers/promises';
import { type TempPageHandle,CdpSocketClient,activateCdpTab,openCdpNewTab,assertMaitianProfile,closeCdpTab,listCdpTargets,withTempCdpTab } from './maitianRunner.js';
import { preferredOwner,publicWechatLink } from './maitianReceipts.js';
import { acceptsPage } from './maitianOrigins.mjs';
import { wechatAction } from './maitianWeChatPage.mjs';
import { pause,type NewsProof } from './maitianWeChatApi.js';
import type { ArticleJob,Portal } from './maitianWeChat.js';

type Result={kind:string;url?:string;x?:number;y?:number};
const home='https://mp.weixin.qq.com/';
const human='需要本人确认';
const code=(step:string,p:NewsProof,owner?:string)=>'('+wechatAction.toString()+')('+[step,p,owner||''].map(v=>JSON.stringify(v)).join(',')+')';
function ensure(result:Result){
  const kind=result?.kind;
  if(kind==='login')pause('已保留微信原稿，请在麦田专用浏览器扫码登录公众号。','未登录');
  if(kind==='confirm')pause('微信要求扫码或管理员本人确认，请在微信页面处理，再核验原记录。',human);
  if(kind==='wrong-owner')pause('微信账号与本机绑定的公众号不符，未操作。');
  if(kind==='unsafe')pause('无法确认群发通知已关闭，已保留微信草稿，未继续发表。',human);
  if(kind==='ambiguous')pause('微信后台有多个同名候选或多个对话框，无法安全选择。',human);
  if(kind==='mismatch')pause('编辑页上的标题、正文或配图与已核对的草稿不同。',human);
  if(kind==='blocked')pause('微信页面不符合已验证的单篇发表步骤，请在原页核对。',human);
  return kind;
}
// Published articles can be re-encoded under entirely new CDN IDs. In
// that case compare only the rendered images inside the verified body.
// Keep local pixels out of the page and all screenshots out of the ledger.
function sample(data:Buffer){
  const exe=getFfmpegPath();
  if(!exe||data.length>16000000)throw Error('图片无法核对');
  const rgb=execFileSync(exe,['-nostdin','-v','error','-protocol_whitelist','pipe','-i','pipe:0',
    '-frames:v','1','-vf','scale=96:64:flags=area,format=rgb24','-f','rawvideo','pipe:1'],
    {input:data,timeout:5000,stdio:'pipe'});
  if(rgb.length!==96*64*3)throw Error('图像不完整');
  return rgb;
}

// Compare colour at fixed positions, allowing a narrow crop offset from
// browser scrollbar rounding. Both absolute error and figure order matter.
export function figureMatches(actual:Buffer,sources:Buffer[],index:number){
  if(!sources[index]||[actual,...sources].some(b=>b.length!==96*64*3))return false;
  const errors=sources.map(src=>{
    let best=Infinity;
    for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++){
      let sum=0,large=0;
      for(let y=2;y<62;y++)for(let x=2;x<94;x++)for(let c=0;c<3;c++){
        const diff=Math.abs(src[(y*96+x)*3+c]-actual[((y+dy)*96+x+dx)*3+c]);
        sum+=diff;
        if(diff>40)large++;
      }
      const pixels=60*92*3;
      if(large/pixels<.06)best=Math.min(best,sum/pixels);
    }
    return best;
  });
  return errors[index]<10&&errors.every((err,j)=>j===index||err>errors[index]+1);
}

async function checkFigures(page:TempPageHandle,url:string,images:Buffer[],signal:AbortSignal){
  const originals=images.map(sample);
  for(let i=0;i<images.length;i++){
    const locate=async(scroll:boolean)=>page.evaluate<any>('('+((index:number,move:boolean)=>{
      if(location.origin!=='https://mp.weixin.qq.com')return;
      const im=document.querySelectorAll<HTMLImageElement>('#js_content img')[index];
      if(!im)return;
      if(move)im.scrollIntoView({block:'center',behavior:'instant'});
      if(!im.complete||im.naturalWidth<64||im.naturalHeight<64)return;
      const src=new URL(im.currentSrc,location.href);
      if(src.origin!=='https://mmbiz.qpic.cn'||src.username||src.password)return;
      const r=im.getBoundingClientRect();
      if(r.width<64||r.height<64||r.width>2048||r.height>4096||r.x<0||r.x+r.width>innerWidth||
         Math.abs((r.width/r.height)/(im.naturalWidth/im.naturalHeight)-1)>.02||
         document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)!==im)return;
      return {x:r.x+scrollX,y:r.y+scrollY,width:r.width,height:r.height,scale:1};
    }).toString()+')('+i+','+scroll+')');
    await locate(true);
    let clip;
    for(let n=0;n<12&&!clip;n++){
      await delay(n?260:620,undefined,{signal});
      clip=await locate(false);
    }
    if(!clip||publicWechatLink(await page.getCurrentUrl())!==url)return false;
    const shot=await page.send<{data:string}>('Page.captureScreenshot',{format:'png',clip,captureBeyondViewport:true});
    if(!figureMatches(sample(Buffer.from(shot.data,'base64')),originals,i))return false;
  }
  return publicWechatLink(await page.getCurrentUrl())===url;
}

export function wechatPortal(port:number,signal:AbortSignal,progress:ArticleJob['progress'],guard:ArticleJob['guard']):Portal {
  const owner=preferredOwner('gzh');
  const sleep=(ms:number)=>delay(ms,undefined,{signal});
  async function tab(){
    signal.throwIfAborted();
    await assertMaitianProfile(port);
    const target=await openCdpNewTab(port,home);
    if(!target?.id)pause('未能打开麦田专用公众号页。','连接中断');
    return target.id;
  }
  async function evalTab(id:string,step:string,proof:NewsProof):Promise<Result>{
    signal.throwIfAborted();
    const current=(await listCdpTargets(port)).find(t=>t.id===id&&t.type==='page');
    if(!current?.webSocketDebuggerUrl||!current.url||current.url==='about:blank')return {kind:'loading'};
    if(!acceptsPage('gzh',current.url))return {kind:acceptsPage('gzh',current.url,true)?'login':'blocked'};
    const client=await CdpSocketClient.connect(current.webSocketDebuggerUrl,port,3000,false);
    try{
      signal.throwIfAborted();
      const r=await client.evaluate<Result>(code(step,proof,owner),6000,undefined,true);
      if(step==='hover'&&r.kind==='hover'&&Number.isFinite(r.x)&&Number.isFinite(r.y)){
        await client.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:r.x,y:r.y},3000);
      }
      return r;
    }finally{client.close();}
  }
  async function waitStep(id:string,step:string,proof:NewsProof,until=12000,allowLogin=false){
    const start=Date.now();
    let told=false;
    do{
      const r=await evalTab(id,step,proof);
      if(r?.kind==='login'&&allowLogin){
        if(!told)progress('等你验证','请在麦田专用浏览器扫码登录公众号，验证后自动继续。',id);
        told=true;
      }else if(!['missing','loading'].includes(r?.kind)&&!(step==='editor'&&r?.kind==='mismatch'&&Date.now()-start<6000))return ensure(r);
      await sleep(told?1000:360);
    }while(Date.now()-start<(told?600000:until));
    if(told)pause('请在已打开的公众号页登录，草稿已保留，再次指定这篇文章会复用原稿。','未登录');
    pause('公众号页面没有出现预期的稿件或控件，请在保留的页面核对。',human);
  }
  async function follow(id:string,old:Set<string>){
    // Follow only the tab opened by our own action, never an editor the
    // user already had open. Same-tab navigation is also supported.
    for(let n=0;n<15;n++){
      await sleep(300);
      const pages=(await listCdpTargets(port)).filter(t=>t.type==='page'&&acceptsPage('gzh',t.url));
      // Chrome's /json/list sometimes omits openerId for noopener links.
      const next=pages.filter(t=>!old.has(t.id)&&(!(t as any).openerId||(t as any).openerId===id)&&
        /^\/cgi-bin\/(?:appmsg|appmsg_edit|appmsgdraft|drafts|records|appmsgpublish)$/.test(new URL(t.url!).pathname));
      if(next.length>1)pause('微信同时打开多个页面，未选择其他稿件。',human);
      if(next.length===1)return next[0].id;
      const current=pages.find(t=>t.id===id);
      if(current&&/\/(?:appmsg|appmsg_edit|records|appmsgpublish)$/.test(new URL(current.url!).pathname))return id;
    }
    return id;
  }
  const before=async()=>new Set((await listCdpTargets(port)).map(t=>t.id));
  return {
    async publish(proof,checkDraft,reserve,submitted){
      let id=await tab();
      progress('核对微信账号','只打开本次微信草稿，不修改其他稿件。',id);
      const initial=await before();
      const entry=await waitStep(id,'drafts',proof,18000,true);
      if(entry==='drafts-open')id=await follow(id,initial);
      else if(entry!=='recent')pause('没有找到草稿箱入口。',human);
      await guard(true);
      await activateCdpTab(port,id);
      progress('核对微信草稿','查找唯一同名稿件并逐段验证编辑器。',id);
      const draftTabs=await before();
      if(ensure(await evalTab(id,'hover',proof))==='hover')await sleep(550);
      const edit=await waitStep(id,'edit',proof);
      if(edit==='editing')id=await follow(id,draftTabs);
      else if(edit!=='editor')pause('没有找到这篇公众号文章。',human);
      progress('检查发表选项','核对编辑器原文和配图，检查是否仅发表。',id);
      if(await waitStep(id,'editor',proof)!=='editor')pause('微信未载入目标文章。',human);
      await activateCdpTab(port,id);
      await checkDraft();await guard(true);
      if(proof.aiGenerated){
        const stages=['source-open','source-chosen','source-saved'];
        let last=-1;
        for(;;){
          const step=ensure(await evalTab(id,'source',proof));
          if(step==='declared')break;
          const pos=stages.indexOf(step);
          if(pos<=last)pause('微信创作来源未能确认，仅保留草稿。',human);
          last=pos;
          await sleep(700);
        }
      }
      const opened=ensure(await evalTab(id,'panel',proof));
      if(!['opening','safe'].includes(opened))pause('微信发表选项不可确认。',human);
      let result=await waitStep(id,'choose',proof);
      if(result==='no-original'){await sleep(450);result=await waitStep(id,'choose',proof);}
      if(result==='disabled'){await sleep(480);result=await waitStep(id,'check',proof);}
      if(result!=='safe')pause('尚未确认群发通知关闭，已停止。',human);
      await checkDraft();
      await reserve();
      // Re-read the full editor and notification controls in exactly the
      // same JS turn as the single final click, after the durable lock.
      if(ensure(await evalTab(id,'commit',proof))!=='clicked')pause('未取得确认，后续只核验原记录。');
      progress('等待微信确认','已执行一次仅发表操作，等待平台回执。',id);
      const start=Date.now();
      let challengeAt=0,continuedAt=0;
      do{
        await sleep(challengeAt?1100:420);
        const status=await evalTab(id,'status',proof).catch(()=>({kind:'loading'}));
        if(status.kind==='continue'){
          if(continuedAt)continue;
          await guard(true);
          if(ensure(await evalTab(id,'continue',proof))!=='continued')pause('未能确认微信仅发表提示。',human);
          continuedAt=Date.now();
          continue;
        }
        if(status.kind==='confirm'||status.kind==='login'){
          if(!challengeAt){
            challengeAt=Date.now();
            await activateCdpTab(port,id);
            progress('等你验证','微信要求本人扫码确认发表，请在麦田浏览器扫码。完成后自动核验，不用再次点发表。',id);
          }
          continue;
        }
        const kind=ensure(status);
        if(kind==='submitted'||kind==='review'){submitted();return;}
        if(kind==='rejected')pause('微信提示发表失败，请核对原记录。');
        if(challengeAt&&kind!=='loading')break;
      }while(Date.now()-(challengeAt||continuedAt||start)<(challengeAt?600000:15000));
      progress('核验中','正在核对原发表记录，不会重复提交。',id);
    },
    async find(proof){
      let id=await tab(),leave=false;
      try{
        await sleep(1600);
        const pages=await before();
        let r=await evalTab(id,'records',proof);
        for(let i=0;i<6&&['missing','loading'].includes(r.kind);i++){
          await sleep(600);
          r=await evalTab(id,'records',proof);
        }
        if(r.kind==='login'){
          await waitStep(id,'status',proof,12000,true);
          await guard(true);
          r=await evalTab(id,'records',proof);
        }
        if(r.kind==='records-open'){
          const prev=id;
          id=await follow(prev,pages);
          if(id!==prev)await closeCdpTab(port,prev);
          await sleep(850);
          r=await evalTab(id,'records',proof);
        }
        if(['login','confirm'].includes(r.kind)){
          leave=true;progress('等你验证','微信要求本人验证后才能查看发表记录。',id);
        }
        ensure(r);
        if(r.kind==='found')return {url:publicWechatLink(r.url)};
        if(r.kind==='review'||r.kind==='rejected')return {status:r.kind};
        if(r.kind==='matched')return {status:'submitted'};
      }finally{if(!leave)await closeCdpTab(port,id);}
    },
    async live(url,proof,images){
      if(!url||publicWechatLink(url)!==url)return false;
      signal.throwIfAborted();
      await assertMaitianProfile(port);
      try{
        return await withTempCdpTab(port,url,async page=>{
          for(let i=0;i<4;i++){
            if(publicWechatLink(await page.getCurrentUrl())!==url)return false;
            const r=await page.evaluate<Result>(code('live',proof,owner));
            if(r?.kind==='live')return true;
            if(r?.kind==='compare-figures'){
              if(!images||images.length!==proof.images.length||!await checkFigures(page,url,images,signal))return false;
              return (await page.evaluate<Result>(code('live',proof,owner)))?.kind==='compare-figures';
            }
            if(r?.kind==='blocked')return false;
            await sleep(470);
          }
          return false;
        },{settleMs:900});
      }catch{signal.throwIfAborted();return false;}
    }
  };
}
