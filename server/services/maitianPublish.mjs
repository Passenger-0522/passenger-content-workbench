import { randomUUID } from 'node:crypto';
import { evaluate, send, sleep, guardEditor, detach, waitFor } from '../../extensions/maitian-publisher/lib/cdp.js';
import { acceptsPage } from './maitianOrigins.mjs';
import { inspectManager, channelShare } from './maitianManager.mjs';
import { checkManualEditor, setDeclaration, submissionNotice, submitOnce } from './maitianSubmit.mjs';

const pending = new Map();
export function handleReply(msg) { pending.get(msg.requestId)?.(msg); }
function ask(id,op,outcome) {
  if (!process.connected || !process.send) throw Error('工作台连接中断');
  const requestId = randomUUID();
  return new Promise((resolve,reject) => {
    const timeout = setTimeout(()=>done({}),55000);
    const done = reply => {
      clearTimeout(timeout);
      if (!pending.delete(requestId)) return;
      if (!reply.ok) reject(Object.assign(Error(reply.reason || '未获得工作台回执，请保留页面'),{status:reply.status}));
      else resolve(reply);
    };
    pending.set(requestId,done);
    process.send({ type:'release',id,op,requestId,outcome },err=>{if(err)done({});});
  });
}

async function manager(tr,ad,p,openTab,collect=false) {
  const {id,duration,receipt} = tr.state;
  const addr = new URL(ad.links.url);
  if (!acceptsPage(id,addr.href)) throw Error('作品管理页来源无效');
  const T = await openTab(addr.href);
  guardEditor(T,url=>url==='about:blank'||acceptsPage(id,url,true));
  try {
    let target = addr.pathname;
    if (id==='x') {
      const mine = await waitFor(T,`document.querySelector('[data-testid=AppTabBar_Profile_Link]')?.pathname`,14000,300);
      if (!/^\/\w{1,15}$/.test(mine)) throw Error('请确认 X 登录状态');
      target = mine;
      await send(T,'Page.navigate',{url:addr.origin+target});
    }
    const args = JSON.stringify([id, {title:p.title,shortTitle:p.shortTitle,body:p.body,text:p.text,desc:p.desc,topics:p.topics},duration,receipt?.url]);
    const card = `(${inspectManager.toString()})(...${args}`;
    const guard = `location.origin===${JSON.stringify(addr.origin)}&&location.pathname===${JSON.stringify(target)}`;
    const expr = `(${guard}) && document.readyState!=='loading' && ${card})`;
    let prev = '', wall = false;
    for (let i=0;i<50;i++) {
      const res = await evaluate(T,expr).catch(()=>null);
      if (res?.ready && JSON.stringify(res)===prev) {
        if (collect && res.match && id==='channels' && !res.match.url && !receipt?.url && res.match.status==='published') {
          const url = await evaluate(T,`(${guard}) && (${channelShare.toString()})(${card},true))`).catch(()=>null);
          if (url) res.match.url=url;
        }
        return res;
      }
      prev = res?.ready ? JSON.stringify(res) : '';
      wall = Boolean(res?.wall);
      await sleep(i < 6 ? 240 : 460);
    }
    throw Object.assign(Error(wall ? '请在专用浏览器确认登录状态' : '作品管理页没能返回可核对的列表'),{status:wall?'未登录':'需核对'});
  } finally {
    // Only the disposable target opened by this function may be closed.
    await send(T,'Page.close').catch(()=>{});
    await detach(T);
  }
}

export async function beforeUpload(tr,ad,p,openTab) {
  tr.update({status:'检查已有作品'});
  const seen = await manager(tr,ad,p,openTab);
  if (seen.match || seen.ambiguous) throw Object.assign(Error('作品管理页已有相同或相近的作品，未重复提交'),{status:'需核对'});
  tr.log('作品管理页未发现相同稿件');
}

export async function verifyRelease(tr,ad,p,openTab,afterSubmit=false) {
  const st = tr.state;
  tr.update({stage:'verify',status:'核验作品',progress:''});
  let why = '作品列表尚未出现唯一匹配项';
  for (const pause of afterSubmit ? [400,1800,4500,9000] : [0,1500]) {
    if (pause) await sleep(pause);
    let result;
    try { result=await manager(tr,ad,p,openTab,true); }
    catch (err) { why=err.message; break; }
    if (result.ambiguous) { why='发现多个相近作品，不能确定是哪一条'; continue; }
    if (!result.match) continue;
    const r=await ask(st.id,'record',result.match);
    tr.log(r.receipt.url ? '已核对管理页和作品链接' : '已核对管理页，平台暂未返回分享链接');
    tr.update({receipt:r.receipt,status:r.label});
    return;
  }
  if (st.id==='xhs' && !st.receipt) {
    tr.note(why+'，如已手动发布请稍后只核验。未重传、未提交');
    tr.update({status:'待你发布',lastCheckFailed:true,attention:[...st.attention,why]});
    return;
  }
  tr.note(why+'，只会继续核验，不会再次投稿');
  const r=await ask(st.id,'record',{status:'uncertain'});
  tr.update({receipt:r.receipt,status:r.label,lastCheckFailed:true,attention:[...st.attention,why]});
}

export async function prepareManualPost(tr,ctx,ad) {
  tr.update({stage:'review',status:'核对小红书填表'});
  await setDeclaration(tr,ctx);
  await checkManualEditor(tr,ctx,ad);
  tr.log('小红书已上传并核对，编辑页已保留。最后请本人点发布');
  tr.update({stage:'review',status:'待你发布',progress:''});
}

export async function publish(tr,ctx,ad,openTab) {
  const st = tr.state;
  if (st.id==='xhs'||ad.id==='xhs') throw Error('小红书只能由本人手动发布');
  tr.update({stage:'review',status:'核对发布设置'});
  await setDeclaration(tr,ctx);
  // A matching existing work could have appeared during a long upload.
  if (st.elapsedMs > 60000 || st.coverOnly) await beforeUpload(tr,ad,ctx.p,openTab);
  tr.update({stage:'submit',status:'提交前复核'});
  await ask(st.id,'route');
  let reserved = false;
  try {
    await submitOnce(tr,ctx,ad,async()=>{
      const r=await ask(st.id,'reserve');
      reserved=true;
      tr.update({receipt:r.receipt,status:'正在提交'});
    });
    tr.log('已执行一次提交，正在取得平台回执');
    if (await submissionNotice(st.tabId)) {
      const r=await ask(st.id,'record',{status:'submitted'});
      tr.update({receipt:r.receipt,status:'核对管理页'});
    }
  } catch (error) {
    if (!reserved) throw error;
    tr.note('点击或平台响应未能完整确认，转为只读核验');
  }
  await verifyRelease(tr,ad,ctx.p,openTab,true);
}
