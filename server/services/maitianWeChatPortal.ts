import { setTimeout as delay } from 'node:timers/promises';
import { CdpSocketClient,openCdpNewTab,assertMaitianProfile,closeCdpTab,listCdpTargets,withTempCdpTab } from './maitianRunner.js';
import { preferredOwner,publicWechatLink } from './maitianReceipts.js';
import { acceptsPage } from './maitianOrigins.mjs';
import { wechatAction } from './maitianWeChatPage.mjs';
import { pause,type NewsProof } from './maitianWeChatApi.js';
import type { ArticleJob,Portal } from './maitianWeChat.js';

type Result={kind:string;url?:string};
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
      return await client.evaluate<Result>(code(step,proof,owner),6000,undefined,true);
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
    }while(Date.now()-start<(told?150000:until));
    if(told)pause('请在已打开的公众号页登录，草稿已保留，再次指定这篇文章会复用原稿。','未登录');
    pause('公众号页面没有出现预期的稿件或控件，请在保留的页面核对。',human);
  }
  async function follow(id:string,old:Set<string>){
    // Follow only the tab opened by our own action, never an editor the
    // user already had open. Same-tab navigation is also supported.
    await sleep(850);
    const next=(await listCdpTargets(port)).filter(t=>!old.has(t.id)&&t.type==='page'&&(t as any).openerId===id&&acceptsPage('gzh',t.url));
    if(next.length>1)pause('微信同时打开多个页面，未选择其他稿件。',human);
    return next[0]?.id||id;
  }
  const before=async()=>new Set((await listCdpTargets(port)).map(t=>t.id));
  return {
    async publish(proof,checkDraft,reserve,submitted){
      let id=await tab();
      progress('核对微信账号','只打开本次微信草稿，不修改其他稿件。',id);
      const initial=await before();
      if(await waitStep(id,'drafts',proof,18000,true)!=='drafts-open')pause('没有找到草稿箱入口。',human);
      id=await follow(id,initial);
      progress('核对微信草稿','查找唯一同名稿件并逐段验证编辑器。',id);
      const draftTabs=await before();
      const edit=await waitStep(id,'edit',proof);
      if(edit==='editing')id=await follow(id,draftTabs);
      else if(edit!=='editor')pause('没有找到这篇公众号文章。',human);
      progress('检查发表选项','核对编辑器原文和配图，检查是否仅发表。',id);
      if(await waitStep(id,'editor',proof)!=='editor')pause('微信未载入目标文章。',human);
      await checkDraft();await guard(true);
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
      let sawChallenge=false;
      do{
        await sleep(sawChallenge?1000:420);
        const status=await evalTab(id,'status',proof);
        if(status.kind==='confirm'||status.kind==='login'){
          if(!sawChallenge)progress('等你验证','微信要求本人扫码确认，验证后自动回查，不会再次发表。',id);
          sawChallenge=true;
          continue;
        }
        const kind=ensure(status);
        if(kind==='submitted'||kind==='review'){submitted();return;}
        if(kind==='rejected')pause('微信提示发表失败，请核对原记录。');
        if(sawChallenge)return; // redirect or closed tab: verify from history only
      }while(Date.now()-start<(sawChallenge?150000:7800));
      if(sawChallenge)pause('微信仍在等待本人扫码，请在保留的页面处理，再查原记录。',human);
    },
    async find(proof){
      let id=await tab(),leave=false;
      try{
        await sleep(1600);
        const pages=await before();
        let r=await evalTab(id,'records',proof);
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
    async live(url,proof){
      if(!url||publicWechatLink(url)!==url)return false;
      signal.throwIfAborted();
      await assertMaitianProfile(port);
      try{
        return await withTempCdpTab(port,url,async page=>{
          for(let i=0;i<4;i++){
            if(publicWechatLink(await page.getCurrentUrl())!==url)return false;
            const r=await page.evaluate<Result>(code('live',proof,owner));
            if(r?.kind==='live')return true;
            if(r?.kind==='blocked')return false;
            await sleep(470);
          }
          return false;
        },{settleMs:900});
      }catch{signal.throwIfAborted();return false;}
    }
  };
}
