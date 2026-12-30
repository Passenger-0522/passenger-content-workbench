import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { fixture,hosts } from './pages.mjs';

const videoSites=['bilibili','xhs','douyin','channels'];
const listings=['/platform/upload-manager/article','/new/note-manager','/creator-micro/content/manage','/platform/post/list','/fixture_user'];

function editorHTML(id,mode) {
  // All the surrounding upload, form and cropping code comes from the
  // existing fill-only fixtures, including the unrelated first 发布 button.
  const html=fixture(id,mode);
  const controls=String.raw`
    const mockImage=(ratio)=>'data:image/svg+xml,'+encodeURIComponent('<svg width="'+ratio[0]+'" height="'+ratio[1]+'" xmlns="http://www.w3.org/2000/svg"><rect fill="green" height="80" width="80"/></svg>');
    const fixturePost=async ()=>{
      const t=root.querySelector('input[placeholder*=标题]')?.value;
      const body=root.querySelector('[contenteditable=true]')?.innerText;
      stats.release=(stats.release||0)+1;
      await window.recordSubmit(id,t,body,stats,m);
      const toast=el('div',{role:'alert'},'发布成功');root.append(toast);
    };
    const player=el('video');root.append(player);
    Object.defineProperties(player,{videoWidth:{value:480},duration:{value:m.duration||1}});
    if(id==='xhs'){
      const host=el('xhs-publish-btn',{style:'display:flex;justify-content:center;height:70px;width:510px'});
      root.append(host);
      const shadow=host.attachShadow({mode:'closed'});
      shadow.append(btn('暂存离开',stale),btn('发布',fixturePost));
      if(m.duplicate)shadow.append(btn('发布',stale));
      Object.assign(root.querySelector('.cover .default').style,{width:'120px',height:'160px'});
      const d=add(root,'<div class="d-select-content">添加内容类型声明</div>');d.className='declaration-control';
      d.firstChild.onclick=()=>{const option=el('div',{class:'d-option-name'},'笔记含AI合成内容');root.append(option);option.onclick=()=>{d.innerText=option.innerText;option.remove();stats.ai=true}};
      add(root,'<div>公开可见</div><div class="post-time-switch-container"><input type=checkbox '+(m.scheduled?'checked':'')+'></div>');
    }
    if(id==='douyin'){
      history.replaceState(null,'','/creator-micro/content/post/video');
      const slots=add(root,'<div class="coverControl-a">横封面<img></div><div class="coverControl-b">竖封面<img></div>');
      const pics=slots.querySelectorAll('img');
      pics[0].src=img('old');pics[1].src=img('old');
      const old=root.querySelector('.cover-container img');
      new MutationObserver(()=>{pics[0].src=mockImage([400,300]);pics[1].src=mockImage([300,400])}).observe(old,{attributes:true});
      add(root,'<label><input type=radio checked>公开</label><div><label><input type=radio>仅自己可见</label></div><label><input type=radio checked>立即发布</label>');
      const form=add(root,'');form.className='content-confirm-container-fixture';form.append(btn('发布',fixturePost));
      const d=el('div',{class:'selectBox-main'},'请选择自主声明');root.append(d);
      d.onclick=()=>{
        const dialog=add(root,'对作品内容添加声明<div>请选择声明类型（单选）</div><label class="semi-radio">内容由AI生成</label><span></span>');
        dialog.className='semi-modal-content';
        dialog.querySelector('label').onclick=()=>dialog.querySelector('span').innerText='作者声明：内容由AI生成';
        dialog.append(btn('确定',()=>{d.innerText='内容由AI生成';stats.ai=true;dialog.remove()}));
      };
    }
    if(id==='bilibili'){
      add(root,'<div class="submit-container"><div class="submit-button-anchor"><button class="submit-add">立即投稿</button></div></div>');
      root.querySelector('.submit-add').onclick=fixturePost;
      const pick=add(root,'<div class="statement-content"><input placeholder="请选择"></div>').querySelector('input');
      pick.onclick=()=>{const item=el('div',{class:'bcc-select-item'},'含AI生成内容');root.append(item);item.onclick=()=>{pick.value=item.innerText;item.remove();stats.ai=true}};
    }
    if(id==='channels'){
      add(root,'<label><input type=radio checked>不定时</label><div class="form-btns"><button class="weui-desktop-btn_primary">发表</button></div>');
      root.querySelector('.position-display-wrap').classList.add('position-display');
      root.querySelector('.form-btns button').onclick=fixturePost;
      for(const dir of ['vertical','horizon']){
        const pic=root.querySelector('.'+dir+'-cover-wrap img');
        const listener=new MutationObserver(()=>{
          listener.disconnect();
          pic.src=mockImage(dir==='vertical'?[300,400]:[400,300]);
        });
        listener.observe(pic,{attributes:true});
      }
      const d=add(root,'<div class="select-display">选择视频标注</div>');d.className='mark-tag-select';
      d.firstChild.onclick=()=>{const item=el('div',{class:'mark-tag-option'},'含AI生成内容');root.append(item);item.onclick=()=>{d.innerText=item.innerText;item.remove();stats.ai=true}};
    }
    if(id==='x'){
      const d=add(root,'<button data-testid="tweetButton">Post</button>');d.setAttribute('role','dialog');
      d.querySelector('button').onclick=fixturePost;
    }
    if(m.change) setTimeout(()=>root.querySelector('[contenteditable=true]').innerText+='额外正文',1000);
  `;
  return html.replace('setTimeout(()=>{ if(m.pending)',controls+'\nsetTimeout(()=>{ if(m.pending)');
}

function managementHTML(id,record,status) {
  if(!record) return '<!doctype html><body>暂无作品</body>';
  const {title:t,body:b}=record;
  const rows={
    xhs:`<div class="note-card" data-impression='{"noteTarget":{"value":{"noteId":"1234567890abcd1234567890"}}}'>00:01<br>${status}<br>${t}<br>2026-12-30 12:01</div>`,
    douyin:`<div class="creator-work-card-fixture video-card-main">00:01<br>${t} ${b}<br>${status}<br>播放</div><script>document.querySelector('div').__reactFiberTest={memoizedProps:{data:{aweme_id:'7612345678901234567',desc:'',status:{in_reviewing:false}}}}</script>`,
    bilibili:`<section>00:00:01<div><div class="meta-wrp"><a href="https://www.bilibili.com/video/BV1234567890/">${t}</a></div><span>${status}</span></div></section>`,
    channels:`<iframe src="/share-helper" hidden></iframe><div class="post-feed-item">${b}<br>2026年12月30日 12:01<br>${status}<div class="opr-item-wrap"><button class="more-actions" onclick="this.nextElementSibling.hidden=false;setTimeout(()=>this.nextElementSibling.disabled=false,350)">更多</button><button hidden disabled class="action-item" onclick="window.frames[0].navigator.clipboard.writeText('https://weixin.qq.com/sph/LocalTest9')">复制视频链接</button></div></div>`,
    x:`<a data-testid="AppTabBar_Profile_Link" href="/fixture_user">Me</a><article data-testid="tweet"><a href="/fixture_user/status/1234567890123456789"><time>Now</time></a><div data-testid="tweetText">${b}</div><video></video></article>`,
  };
  return '<!doctype html><body>'+rows[id]+'</body>';
}


export async function exerciseRelease({editor,data,copy,incoming,post,job,finished,cli,restart,ui,base,shot}) {
  let abroad=false,reviewing=true,mode={},delayed=false;
  const posted=new Map(),clicks=[],opened=[],errors=[];
  editor.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
  await editor.exposeFunction('recordSubmit',(id,title,body,stats,m)=>{
    const folder=path.join(data,'maitian-releases');
    const reserved=fs.readdirSync(folder).filter(s=>s.startsWith(id+'-')).map(s=>JSON.parse(fs.readFileSync(path.join(folder,s),'utf8'))).filter(r=>r.status==='reserved');
    if(reserved.length!==1)errors.push('missing reservation '+id);
    if(stats.sent||stats.stale||!stats.picked)errors.push('wrong button or no file '+id);
    if(!m.noAI&&id!=='x'&&!stats.ai)errors.push('missing declaration '+id);
    clicks.push([id,stats.release,stats.covers]);
    posted.set(id,{title,body});
  });
  await editor.route('**/*',route=>{
    const req=route.request(), u=new URL(req.url());
    if(req.resourceType()!=='document')return route.abort();
    const render=body=>route.fulfill({status:200,contentType:'text/html;charset=utf-8',body});
    if(u.hostname==='whois.pconline.com.cn')return route.fulfill({json:{ip:'192.0.2.1',addr:'中国 浙江'}});
    if(u.hostname==='myip.ipip.net')return render('当前 IP：192.0.2.1 来自于：'+(abroad?'新加坡':'中国 浙江'));
    const id=hosts[u.hostname];
    if(!id)return route.abort();
    if(id==='x'&&u.pathname==='/home')return render('<a data-testid="AppTabBar_Profile_Link" href="/fixture_user">Me</a>');
    if(id==='channels'&&u.pathname==='/share-helper')return render('<!doctype html><body></body>');
    if(listings.includes(u.pathname))return render(managementHTML(id,delayed?null:posted.get(id),reviewing&&['xhs','douyin'].includes(id)?'审核中':'已发布'));
    opened.push(id);
    return render(editorHTML(id,mode));
  });
  const clip=path.join(incoming,'main.mp4'),meta=path.join(copy,'demo-copy.json');
  fs.writeFileSync(meta,JSON.stringify({title:'雨后青山一路漫步',body:'走过一条山间小路',tags:[],platforms:{bilibili:{tags:['山路']}}}));
  const args=['scripts/maitian.mjs',clip,'--ai','--copy='+meta];
  const bundleDir=(await cli(...args,'--preview'))[0].bundleDir;
  assert(bundleDir&&fs.existsSync(path.join(bundleDir,'publish.json')));
  const ver=d=>new Date(fs.statSync(path.join(d,'publish.json')).mtimeMs).toISOString();
  const release=(d=bundleDir,ids=videoSites,action='publish',extra={})=>post('publish/release',{action,bundleDir:d,platforms:ids,expectedVersion:ver(d),...extra});
  assert.equal((await release(bundleDir,videoSites,'publish',{checkNetwork:false})).code,400);
  assert.equal((await release(bundleDir,['gzh'])).code,400);
  assert.equal((await release(bundleDir,videoSites,'publish',{expectedVersion:'stale'})).code,409);
  assert.equal((await release(bundleDir,videoSites,'autofill')).code,400);
  assert.equal((await release(bundleDir,videoSites,'verify')).code,200);
  const empty=await finished();
  assert(empty.states.every(s=>s.status==='需核对'));assert.equal(opened.length,0);
  abroad=true;
  assert.equal((await release()).code,200);
  const stopped=await finished();
  assert.deepEqual(stopped.states.map(s=>s.status),videoSites.map(()=>'网络待确认'));
  assert.equal(opened.length,0);abroad=false;
  console.log('release checks · clean local clip, version, explicit intent, verify without upload and conflicting IP probes pass');
  const p=await ui.newPage();
  await p.goto(base+'/#maitian');
  await p.getByLabel('工程包或内容项目').selectOption('b:'+bundleDir);
  await p.getByRole('button',{name:'视频四站',exact:true}).click();
  const uiPost=p.getByRole('button',{name:'发布 3 站 · 小红书仅填表',exact:true});
  await uiPost.waitFor();
  const headline=await p.getByText(/^公开发布到 /).innerText();
  assert.deepEqual(headline.slice('公开发布到 '.length).split('、').sort(),['抖音','视频号','B站'].sort());
  await uiPost.click();
  for(let n=0;n<80&&(await job())?.jobId===stopped.jobId;n++)await delay(100);
  const started=await job();
  assert.equal(started.action,'publish');assert.notEqual(started.jobId,stopped.jobId);
  const parallel=await release();
  assert.equal(parallel.body.job.jobId,started.jobId);
  assert.equal((await post('publish/autofill',{bundleDir,platforms:videoSites})).code,409);
  const summarize=j=>j.states.map(s=>[s.id,s.status,s.logs.at(-1)?.msg]);
  const first=await finished();
  console.log('direct',summarize(first),clicks,'errors',errors);
  const manual=first.states.find(s=>s.id==='xhs');
  assert.equal(manual.status,'待你发布',JSON.stringify(summarize(first)));
  assert(manual.uploaded && manual.formDone && manual.tabId && !manual.receipt);
  assert.deepEqual(manual.completedCovers,['3x4']);
  // Earlier fill-only tests deliberately leave other notes open at the same URL.
  let noteEditor;
  for (const page of editor.pages()) {
    if (!page.url().startsWith('https://creator.xiaohongshu.com/publish/')) continue;
    const session=await editor.newCDPSession(page);
    try {
      const {targetInfo}=await session.send('Target.getTargetInfo');
      if (targetInfo.targetId===manual.tabId) {noteEditor=page;break;}
    } finally {await session.detach();}
  }
  assert(noteEditor,'missing the original editor for this exact XHS job');
  const checkNote=async()=>{
    const stats=await noteEditor.evaluate(()=>window.stats);
    assert.equal(stats.picked,1);
    assert.equal(stats.ai,true);
    assert.equal(stats.covers.length,1);
    assert.equal(stats.sent+stats.stale+(stats.release||0),0);
    assert.equal(clicks.some(([id])=>id==='xhs'),false);
    assert(!fs.readdirSync(path.join(data,'maitian-releases')).some(f=>f.startsWith('xhs-')));
  };
  await checkNote();
  assert.equal(first.states.filter(s=>s.status==='审核中').length,1);
  assert.equal(first.states.filter(s=>s.status==='已发布').length,2);
  assert(first.states.filter(s=>s.id!=='xhs').every(s=>s.receipt?.url&&s.receipt.ai));
  assert.deepEqual(clicks.map(r=>r[0]).sort(),videoSites.filter(id=>id!=='xhs').sort());
  assert.deepEqual(clicks.map(r=>r[2].length).sort(),[1,2,2]);
  assert.deepEqual(errors,[]);
  await p.getByRole('button',{name:'只核验回执'}).waitFor({timeout:4000});
  await p.getByRole('button',{name:'我已手动发布，核验小红书'}).waitFor({timeout:4000});
  await p.getByRole('button',{name:'打开小红书原页'}).waitFor();
  assert.equal(await p.getByRole('link',{name:'作品链接'}).count(),3);
  await shot(p,'release');
  await p.setViewportSize({width:390,height:850});
  assert(await p.evaluate(()=>document.body.scrollWidth<=window.innerWidth));
  await shot(p,'release-mobile');
  await p.close();
  await restart();
  const restored=await job();
  assert.equal(restored.states.find(s=>s.id==='xhs').status,'待你发布');
  assert(restored.states.filter(s=>s.id!=='xhs').every(s=>s.receipt?.url));
  const repeated=(await cli('scripts/maitian.mjs',bundleDir,'--publish')).at(-1);
  assert.deepEqual(repeated.manualPublish,['xhs']);
  assert.deepEqual(repeated.unresolved,[]);assert(!repeated.published);
  assert.equal(repeated.receipts.length,3);assert.equal(opened.length,4);
  assert.equal((await release(bundleDir,['xhs'],'verify')).code,200);
  const notYet=(await finished()).states[0];
  assert(notYet.lastCheckFailed&&!notYet.receipt&&notYet.tabId===manual.tabId);
  await checkNote();
  // Simulate the user posting outside the automation. The worker only
  // gets a management card, and never receives permission to click.
  posted.set('xhs',{title:'雨后青山一路漫步',body:'走过一条山间小路'});
  reviewing=false;
  console.log('XHS handoff: uploaded once, cover, AI, zero clicks, no reservation, restart and read-only miss verified');
  const recheck=await cli('scripts/maitian.mjs',bundleDir,'--verify');
  assert.equal(recheck.at(-1).published,true);
  assert.equal(recheck.at(-1).receipts.length,4);
  assert.equal(recheck.at(-1).receipts.find(s=>s.id==='xhs').ai,true);
  const oldCheck=recheck.at(-1).receipts.find(s=>s.id==='xhs').checkedAt;
  abroad=true;
  assert.equal((await release(bundleDir,['xhs'],'verify')).code,200);
  const stale=(await finished()).states[0];
  assert.equal(stale.status,'网络待确认');
  assert.equal(stale.receipt.checkedAt,oldCheck);
  assert.equal(stale.lastCheckFailed,true);
  await restart();
  assert.equal((await job()).states[0].lastCheckFailed,true);
  abroad=false;
  assert.equal((await release(bundleDir,['xhs'],'verify')).code,200);
  const fresh=(await finished()).states[0];
  assert.equal(fresh.status,'已发布');
  assert(!fresh.lastCheckFailed && fresh.receipt.checkedAt>oldCheck);
  console.log('release checks · a blocked route keeps the old receipt marked stale across restarts, online check refreshes it');
  const other=path.join(data,'maitian-bundles','renamed');
  fs.cpSync(bundleDir,other,{recursive:true});
  fs.renameSync(path.join(other,'成片.mp4'),path.join(other,'改名.mp4'));
  const file=path.join(other,'publish.json'),b=JSON.parse(fs.readFileSync(file));
  b.video='改名.mp4';b.platforms.xhs.title='再换一个标题';
  fs.writeFileSync(file,JSON.stringify(b));
  const again=await cli('scripts/maitian.mjs',other,'--publish','--ai');
  assert.equal(again.at(-1).receipts.length,4);
  assert.equal(clicks.length,3);
  assert.equal(opened.length,4);
  console.log('release checks · receipt links, UI, restarts, approval updates and renamed video deduplication pass');
  const make=async(title,ids)=>{
    fs.writeFileSync(meta,JSON.stringify({title,body:'一条短片'}));
    const fresh=(await cli('scripts/maitian.mjs',clip,ids,'--copy='+meta,'--preview'))[0].bundleDir;
    return fresh;
  };
  const xBundle=await make('一条山路记录','x');
  abroad=true;
  const x=await release(xBundle,['x']);
  assert.equal(x.code,200);
  const xResult=await finished();console.log('X only',summarize(xResult));
  assert.equal(xResult.states[0].status,'已发布');
  assert(!xResult.network);
  const xRecheck=await cli('scripts/maitian.mjs',xBundle,'--verify');
  assert.deepEqual(xRecheck[0].platforms,['x']);
  assert.equal(xRecheck.at(-1).published,true);
  assert(!xRecheck.at(-1).network);
  assert.equal(clicks.length,4);
  abroad=false;
  assert.deepEqual(errors,[]);
  console.log('release checks · X is separate and requires its own profile link and exact post text');
  let number=0;
  function variant() {
    const d=path.join(data,'maitian-bundles','local-'+(++number));
    fs.cpSync(bundleDir,d,{recursive:true});
    const ff=(...args)=>execFileSync('ffmpeg',['-v','error','-nostdin','-n','-f','lavfi','-i',...args],{stdio:'pipe'});
    ff('color=c=0x0000'+(number*21+22).toString(16)+':s=480x270:d=1','-c:v','libx264',path.join(d,'新视频.mp4'));
    const f=path.join(d,'publish.json');
    const c=JSON.parse(fs.readFileSync(f));
    c.video='新视频.mp4';c.id=path.basename(d);
    c.platforms.xhs.title='这次走到山边'+number;
    fs.writeFileSync(f,JSON.stringify(c));return d;
  }
  posted.clear();
  for(const bad of [{duplicate:true},{scheduled:true},{duration:7},{change:true}]) {
    mode=bad;
    const d=variant();
    assert.equal((await release(d,['xhs'])).code,200);
    const j=await finished();
    console.log('blocked',bad,summarize(j));
    assert.equal(j.states[0].status,bad.duplicate?'待你发布':'需核对');
    assert.equal(clicks.length,4);assert(!j.states[0].receipt);
  }
  // Different cut but an identical title in management requires review.
  mode={};const collision=variant();
  posted.set('xhs',{title:'这次走到山边'+number,body:'无关作品'});
  assert.equal((await release(collision,['xhs'])).code,200);
  const sameTitle=await finished();assert.equal(sameTitle.states[0].status,'需核对');assert(!sameTitle.states[0].sent);
  posted.clear();assert.equal(clicks.length,4);
  const prepared=variant();
  await post('publish/autofill',{bundleDir:prepared,platforms:['xhs']});
  const ready=await finished();
  assert.equal(ready.states[0].status,'待你检查');
  const openCount=opened.length;
  assert.equal((await release(prepared,['xhs'])).code,200);
  const reused=await finished();
  assert.equal(reused.states[0].status,'待你发布',JSON.stringify(summarize(reused)));
  assert.equal(reused.states[0].tabId,ready.states[0].tabId);
  assert.equal(opened.length,openCount);assert.equal(clicks.length,4);
  console.log('release checks · XHS manual only even with multiple buttons, timer, edited cut/text, title collision or previous fill');
  // Stop after the click, before the manager catches up. Across restart,
  // the existing receipt makes even --publish a read-only operation.
  posted.clear();mode={};delayed=true;
  const late=variant();
  const launched=await release(late,['douyin']);assert.equal(launched.code,200);
  for (let i=0; i<260 && clicks.length<5; i++) {if(!(await job()).running)break; await delay(100);}
  assert.equal(clicks.length,5,JSON.stringify(summarize(await job())));
  const once=await post('publish/stop',{jobId:launched.body.job.jobId});
  assert(once.body.stopped);
  const stoppedAfter=await finished();
  assert(stoppedAfter.states[0].receipt,'missing reservation after stop');
  const beforeRestart=opened.length;
  await restart();
  delayed=false;
  assert.equal((await release(late,['douyin'])).code,200);
  const result=await finished();
  assert.equal(result.states[0].status,'已发布',JSON.stringify(summarize(result)));
  assert(!clicks.some(([id])=>id==='xhs'));
  assert.equal(opened.length,beforeRestart);assert.equal(clicks.length,5);
  assert.deepEqual(errors,[]);
  console.log('release checks · interrupted after click, restart and another publish request caused no second upload or click');
}
