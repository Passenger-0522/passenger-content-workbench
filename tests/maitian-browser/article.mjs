// Runs only inside the ephemeral server + isolated Chromium from workbench.mjs.
// No real WeChat credentials, public routes, publishing controls or personal browser.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { wechatAction } from '../../server/services/maitianWeChatPage.mjs';

export function installArticleFixture(copy){
  assert(path.basename(copy)==='ui-fixture'&&!fs.existsSync(path.join(copy,'.git')));
  const file=path.join(copy,'server/services/maitianWeChatApi.ts');
  const original=fs.readFileSync(file,'utf8');
  const from=original.indexOf('async function accountRoute('),end=original.indexOf('export const wechatCrop=');
  assert(from>0&&end>from);
  const fake=String.raw`
const warmed=new WeakSet();
export async function prepareWechatAuthorization(signal){
  if(process.env.NODE_ENV!=='test')throw Error('not isolated');
  warmed.add(signal);
}
export function officialAccount(signal,guard){
  if(!warmed.delete(signal))throw Error('missing per-job auth');
  if(process.env.NODE_ENV!=='test')throw Error('not isolated');
  const root=process.env.WORKBENCH_DATA_DIR;
  const file=path.join(root,'fixture-news.json');
  const log=path.join(root,'fixture-calls.txt');
  return {fingerprint:sha('non-real'),async request(op,value){
    signal.throwIfAborted();
    fs.appendFileSync(log,op+'\n');
    if(op==='media/uploadimg'||op==='material/add_material'){
      if(!Buffer.isBuffer(value)||value[0]!==255||value[1]!==216)throw Error('JPEG expected');
      const count=fs.readFileSync(log,'utf8').split('media/uploadimg').length-1;
      const dir=count%2?'sz_mmbiz_jpg':'mmbiz_jpg';
      return op==='media/uploadimg'?{url:'https://mmbiz.qpic.cn/'+dir+'/'+createHash('sha256').update(value).digest('hex')+'/0?wx_fmt=jpeg'}:{media_id:'fake-cover'};
    }
    if(op==='draft/add'){
      if(value.articles?.length!==1)throw Error('single item expected');
      const items=value.articles.map(a=>({...a,content:a.content.replaceAll('/0?wx_fmt=jpeg','/640?wx_fmt=jpeg')+'<mp-style-type data-value="10000"></mp-style-type>' }));
      fs.writeFileSync(file,JSON.stringify({news_item:items}),{flag:'wx',mode:0o600});
      return {media_id:'fake-draft'};
    }
    if(op==='draft/get'&&value.media_id==='fake-draft')return JSON.parse(fs.readFileSync(file,'utf8'));
    if(op==='openapi/quota/get')throw new WechatPause('no publish interface','需核对',76022);
    throw Error('unexpected API write or missing fixture');
  }};
}
`;
  const patched=original.slice(0,from)+fake+original.slice(end);
  assert(!patched.includes('fetch(')&&!patched.includes('wechat.env'));
  fs.writeFileSync(file,patched);
  // Replace only the Agent Cast process boundary. Exercise the rest of the
  // writer from private evidence gathering to strict JSON and new edition.
  const writer=path.join(copy,'server/services/maitianArticleWriter.ts');
  const body=fs.readFileSync(writer,'utf8');
  const i=body.indexOf('async function agentCast('),j=body.indexOf('let writing:');
  assert(i>0&&j>i);
  const stub=`async function agentCast(folder,record){
    if(process.env.NODE_ENV!=='test')throw Error('not isolated');
    const names=fs.readdirSync(folder);
    if(names.some(n=>!/^frame-[0-9]+[.]jpg$|^context[.]txt$|^source[.]json$/.test(n)))throw Error('unrelated context');
    const source=JSON.parse(fs.readFileSync(path.join(folder,'source.json'),'utf8'));
    const response=${JSON.stringify(article)};
    response.coverAt=source.frames[0].at;
    response.figures=response.figures.slice(0,2).map((v,i)=>({...v,at:source.frames[i].at}));
    const answer=JSON.stringify(response);
    fs.writeFileSync(path.join(record,'fixture.txt'),answer,{mode:0o600});
    return answer;
  }\n`;
  const out=body.slice(0,i)+stub+body.slice(j);
  assert(!out.includes('spawn('));
  fs.writeFileSync(writer,out);
}
const article={
  title:'沿河走过三个路口',digest:'傍晚从小路出发，穿过石桥，走到对岸的旧屋',coverTitle:'沿河走|三个路口',coverAt:.2,
  body:['沿河走到第一个路口，车灯把地上的一小滩水照亮了，绕过去的几步路，正好看见从石桥上走下来的人',
  '## 从桥头能看见什么','桥边的小摊还没收，行人从遮阳伞下面挤过去，等人群散了才发现，桥头的石头被推车磨出了一道浅印',
  '走到对岸回头看，河面接住了路灯的影子，**水里的灯光**被船尾的波纹分成一段一段，船已经开到石桥后面了'].join('\n\n'),
  figures:[{at:.25,after:1,caption:'第一处路口'},{at:.55,after:2,caption:'桥边的摊位'},{at:.75,after:3,caption:'对岸的路灯'}],
};
const testLink='https://mp.weixin.qq.com/s/mock-article-123456';
const layout=(news,content=news.content)=>'<!doctype html><meta charset="utf-8"><body><h1 id="activity-name">'+news.title+'</h1><div id="js_content">'+content+'</div></body>';
function composePage(news,mode){
  const title=news.title;
  const post=layout(news);
  if(mode==='records')return '<main class="publish_list"><article class="publish_record">已发表<a href="'+testLink+'">'+title+'</a></article></main>';
  if(mode==='live')return post;
  if(mode==='login')return '<div class="login_panel">登录</div>';
  const draft='<article class="weui-desktop-card"><h3>'+title+'</h3><button id="edit">编辑</button></article>';
  if(mode==='multiple')return draft+draft;
  if(mode==='draft')return draft+'<script>edit.onclick=()=>location.href="/cgi-bin/appmsg_edit"</script>';
  const panel='<div role="dialog" style="position:fixed;z-index:20;inset:15% 15%;background:white"><h3 class="article-title">'+title+'</h3>'+
    (mode==='unknown'?'请留意通知设置':mode==='mass'?'确认群发':mode==='exclusive'?'仅发表，不通知粉丝':'<label><input type="checkbox" checked id="notify">群发通知</label>')+
    '<button id="final">'+(mode==='exclusive'?'仅发表':'确认发表')+'</button></div>';
  return '<body><input id="title" value="'+title+'"><div id="ueditor_0"><div class="ProseMirror" contenteditable="true">'+news.content+
    '</div></div><button aria-haspopup="dialog" id="wxopen">发表</button><script>'+
    'window.wxClicks=0;wxopen.onclick=()=>{document.body.insertAdjacentHTML("beforeend",'+JSON.stringify(panel)+');'+
    'document.querySelector("#final").onclick=async()=>{window.wxClicks++;await window.fakeSubmit(document.querySelector("#notify")?.checked===true);'+
    'const state=document.querySelector("[role=dialog]");state.innerHTML="管理员扫码确认";setTimeout(()=>{state.innerHTML="发表成功"},1100)}};</script></body>';
}
function currentHome(news,stage){
  const link=stage==='review'?'https://mp.weixin.qq.com/s?tempkey=demo':testLink.replace('https:','http:');
  return '<style>.weui-desktop-card{padding:20px}.weui-desktop-card:not(:hover) .edit{visibility:hidden}</style>'+
    '<section class="weui-desktop-panel">全部草稿<div class="weui-desktop-card">'+
    '<a class="weui-desktop-publish__cover__title" href="/s/preview"><span>'+news.title+'</span></a>'+
    '<span class="edit"><a class="weui-desktop-icon-btn" href="/cgi-bin/appmsg" target="_blank">编辑</a></span></div></section>'+
    (stage?'<div class="publish_record_index">近期发表记录<div class="weui-desktop-mass__content"><div class="publish_hover_content">'+
      (stage==='review'?'审核中':'已发表')+'<a class="weui-desktop-mass-appmsg__title" href="'+link+'"><span>'+news.title+'</span></a></div></div></div>':'');
}
function currentEditor(news){
  return `<style>.weui-desktop-dialog,.dialog{position:fixed;inset:20%;background:white;z-index:9}
  input+span{display:inline-block;width:36px;height:20px;background:rgb(177,178,179)}input:checked+span{background:green}</style>
  <div class="title-editor__input"><div class="ProseMirror">${news.title}</div></div>
  <div class="view rich_media_content"><div class="ProseMirror" contenteditable="true">${news.content.replaceAll('<img ','<img class="ProseMirror-separator"><img ')}</div></div>
  <textarea id="js_description">${news.digest}</textarea>
  <div id="source">创作来源<a href="#" id="declare">去声明</a></div>
  <div class="tool_bar"><div id="js_send"><button type="button" id="openPanel">发表</button></div></div>
  <template id="options">发表<div class="weui-desktop-form__control-group">群发通知<label class="mass_send__notify"><input type="checkbox" id="notify" checked><span></span></label></div>
  北京时间12月30日还有1次通知次数<div class="weui-desktop-form__control-group">定时发表<input type="checkbox" id="timer"><span></span></div>
  <button class="weui-desktop-btn_primary" id="publish">发表</button><button>取消</button></template>
  <div class="weui-desktop-dialog" hidden id="modal"></div>
  <script>
    declare.onclick=()=>{modal.hidden=false;modal.innerHTML='创作来源<label><input type="radio">含AI生成内容</label><button id="save">确认</button>';
      save.onclick=()=>{if(modal.querySelector('input').checked){source.innerText='创作来源 含 AI 生成内容';modal.hidden=true;modal.innerHTML=''}}};
    openPanel.onclick=()=>{modal.hidden=false;modal.innerHTML=options.innerHTML;
      publish.onclick=async()=>{await window.fakeSubmit(notify.checked||timer.checked);
        modal.innerHTML='发表 未开启群发通知 内容将展示在公众号主页，若允许平台推荐，内容有可能被推荐至看一看或其他推荐场景。查看详情<button id="proceed" class="weui-desktop-btn_primary">继续发表</button><button>取消</button>';
        proceed.onclick=async()=>{await window.fakeContinue();modal.className='dialog';modal.innerText='微信验证 扫码后，请联系管理员进行验证';
          setTimeout(()=>location.replace('/cgi-bin/home'),1600)}
      }};
  </script>`;
}
export async function exerciseArticle({editor,data,copy,incoming,post,cli,ui,base,restart,shot}){
  let attempts=0,notices=0,abroad=false;
  const errors=[],events=[];
  const read=()=>JSON.parse(fs.readFileSync(path.join(data,'fixture-news.json'),'utf8')).news_item[0];
  const ops=()=>fs.readFileSync(path.join(data,'fixture-calls.txt'),'utf8').trim().split('\n');
  await editor.unrouteAll({behavior:'wait'});
  let continues=0,reads=0;
  const reencoded=new Map();
  await editor.exposeFunction('fakeContinue',()=>{continues++});
  await editor.exposeFunction('fakeSubmit',mass=>{attempts++;if(mass)notices++;});
  await editor.route('**/*',route=>{
    const request=route.request(),u=new URL(request.url());
    if(request.resourceType()==='image'&&reencoded.has(u.href))
      return route.fulfill({contentType:'image/jpeg',body:reencoded.get(u.href)});
    if(request.resourceType()!=='document')return route.abort();
    const render=body=>route.fulfill({status:200,contentType:'text/html;charset=utf-8',body});
    if(u.hostname==='whois.pconline.com.cn')return route.fulfill({json:{ip:'192.0.2.1',addr:'中国 浙江'}});
    if(u.hostname==='myip.ipip.net')return render('当前 IP：192.0.2.1 来自于：'+(abroad?'新加坡':'中国 浙江'));
    if(u.hostname!=='mp.weixin.qq.com'){errors.push(u.hostname);return route.abort();}
    events.push(u.pathname);
    if(u.pathname==='/')return render(currentHome(read(),continues?(++reads===1?'review':'published'):null));
    if(u.pathname==='/cgi-bin/home')return render(currentHome(read(),'review'));
    if(u.pathname==='/cgi-bin/appmsg')return render(currentEditor(read()));
    if(u.href===testLink){
      if(!reencoded.size)return render(composePage(read(),'live'));
      const news=read(),urls=[...reencoded.keys()];
      let i=0;
      return render(layout(news,news.content.replace(/https:\/\/mmbiz\.qpic\.cn\/(?:sz_)?mmbiz_jpg\/[^"]+/g,()=>urls[i++])));
    }
    return render(composePage(read(),({'/cgi-bin/drafts':'draft','/cgi-bin/appmsg_edit':'edit','/cgi-bin/records':'records'})[u.pathname]||'login'));
  });
  const original=path.join(data,'maitian-bundles','ready-clip'),old=fs.readFileSync(path.join(original,'publish.json'));
  const text=path.join(copy,'article-input.json');
  fs.writeFileSync(text,JSON.stringify(article));
  const args=['scripts/maitian.mjs'];
  // Launch in a different directory, as a Gemini client does. Start a
  // fresh stdio connection on each call to exercise disconnect recovery.
  const {execFile}=await import('node:child_process');
  const home=fs.realpathSync(copy);
  const mcp=(name,input)=>new Promise((resolve,reject)=>{
    const child=execFile(process.execPath,[path.join(home,'scripts','maitian.mjs'),'--wechat-mcp'],{
      cwd:incoming,env:{PATH:process.env.PATH,HOME:home,NODE_ENV:'test',WORKBENCH_DATA_DIR:data,
        WORKBENCH_REDACTION_RULES:path.join(copy,'test-rules.json')},timeout:30000,maxBuffer:6000000
    },(err,out)=>{
      if(err)return reject(err);
      try{resolve(JSON.parse(out).result)}catch(e){reject(e)}
    });
    child.stdin.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:input}})+'\n');
  });
  const localTask=async(name,args)=>{
    const start=await mcp(name,args);
    assert(!start.isError,JSON.stringify(start));
    const {jobId}=JSON.parse(start.content[0].text);
    assert.match(jobId,/^mcp-[a-f0-9]{40}$/);
    for(let i=0;i<15;i++){
      const status=await mcp('wechat_prepare_status',{jobId});
      assert(!status.isError,JSON.stringify(status));
      const result=JSON.parse(status.content[0].text);
      if(result.running)continue;
      assert(!result.failed,result.detail);
      return {result,media:status.content.slice(1)};
    }
    throw Error('local preparation timeout');
  };
  const rawDir=path.join(home,'Movies');
  fs.mkdirSync(rawDir,{recursive:true});
  const movie=path.join(rawDir,'河岸.mp4');
  fs.copyFileSync(path.join(incoming,'main.mp4'),movie);
  const sourceArgs={source:movie,speech:false,aiGenerated:true,times:[.25,.55,.75]};
  const {result:material,media}=await localTask('wechat_video_source',sourceArgs);
  assert.equal(media.length,3);
  assert(media.every(x=>x.type==='image'&&x.mimeType==='image/jpeg'&&Buffer.from(x.data,'base64')[0]===255));
  assert(!JSON.stringify(material).includes(movie));
  const manuscript={title:article.title,digest:article.digest,body:article.body,coverTitle:article.coverTitle,
    sourceId:material.sourceId,coverFrame:1,figures:article.figures.map(({after,caption},i)=>({after,caption,frame:i+1}))};
  const {result:arranged}=await localTask('wechat_compose',manuscript);
  assert.equal(arranged.pictureCount,3);
  assert(fs.existsSync(arranged.preview));
  const ready=JSON.parse(fs.readFileSync(path.join(data,'maitian-bundles',arranged.bundle,'publish.json'),'utf8'));
  assert.equal(ready.articleDraft.aiGenerated,true);
  assert.deepEqual(ready.articleDraft.figures.map(v=>v.at),sourceArgs.times);
  assert.deepEqual(Object.keys(ready.platforms),[]);
  assert((await mcp('wechat_compose',{...manuscript,publish:true})).isError);
  assert((await mcp('wechat_video_source',{source:movie,notify:true})).isError);
  fs.appendFileSync(movie,'changed');
  assert((await mcp('wechat_compose',manuscript)).isError);
  assert.deepEqual(events,[]);assert.equal(attempts,0);
  console.log('Gemini stdio: raw video, selected frames, restart, dual covers, preview only, stale source and mixed intent rejected');
  const source=(await cli(...args,original,'--article-source','--times=0.25,0.55,0.75'))[0];
  assert.equal(source.frames.length,3);assert(source.sourceKey);
  const writer=await post('bundles/write-article',{bundleDir:original,expectedVersion:new Date(fs.statSync(path.join(original,'publish.json')).mtimeMs).toISOString(),ai:true,writer:'agent-cast:antigravity',intent:'compose-only'});
  assert.equal(writer.code,200,JSON.stringify(writer.body));
  const written=JSON.parse(fs.readFileSync(path.join(writer.body.bundleDir,'publish.json'),'utf8'));
  assert.equal(written.articleDraft.figures.length,2);
  assert.equal(written.articleDraft.sourceKey,source.sourceKey);
  assert.notEqual(written.articleDraft.assetDigest,undefined);
  assert(!fs.existsSync(path.join(data,'fixture-news.json')));assert.equal(attempts,0);
  console.log('Local writing flow: isolated provider response, no video file shared, private edition without posting');
  const local=(await cli(...args,original,'gzh','--ai','--article='+text,'--preview')).at(-1);
  assert(local.valid);assert(fs.existsSync(local.articlePreview));const d=local.bundleDir;
  assert(!fs.existsSync(path.join(data,'fixture-news.json')));assert.deepEqual(events,[]);
  const json=path.join(d,'publish.json'),meta=JSON.parse(fs.readFileSync(json,'utf8'));
  assert.equal(meta.articleDraft.sourceKey,source.sourceKey);assert.deepEqual(old,fs.readFileSync(path.join(original,'publish.json')));
  const spec={action:'publish',platforms:['gzh'],bundleDir:d,expectedVersion:new Date(fs.statSync(json).mtimeMs).toISOString()};
  for(const bad of [{},{articleMode:'notify'},{articleMode:'draft',platforms:['gzh','xhs']},{articleMode:'publish',notify:true},{articleMode:'draft',action:'verify'}])
    assert.equal((await post('publish/release',{...spec,...bad})).code,400);
  assert.equal((await post('bundles/write-article',{bundleDir:d,expectedVersion:spec.expectedVersion,ai:false})).code,400);
  assert.equal((await post('bundles/article',{bundleDir:d,expectedVersion:'old'})).code,422);
  const p=await ui.newPage();
  await ui.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
  p.on('pageerror',e=>errors.push(e.message));
  await p.goto(base+'/#maitian');
  await p.getByLabel('工程包或内容项目').selectOption('b:'+d);
  await p.getByRole('button',{name:'清空',exact:true}).click();
  await p.getByRole('checkbox',{name:'公众号',exact:true}).check();
  await p.getByRole('button',{name:'仅发表公众号',exact:true}).waitFor();
  await p.getByRole('button',{name:'先看文案和封面',exact:true}).click();
  const view=p.frameLocator('iframe[title="公众号手机排版预览"]');
  await view.getByText(article.figures.at(-1).caption,{exact:true}).waitFor();
  assert.equal(await view.locator('img').count(),article.figures.length);
  assert(await view.locator('img').evaluateAll(f=>f.every(v=>v.naturalWidth>1)));
  await p.getByLabel('各平台文案和封面').scrollIntoViewIfNeeded();
  await shot(p,'wechat-edition');
  assert.deepEqual(events,[]);
  const draft=(await cli(...args,d,'gzh','--article-draft')).at(-1);
  assert(draft.draftVerified&&!draft.published);assert.equal(attempts,0);
  assert.equal(ops().filter(n=>n==='draft/add').length,1);
  const news=read();
  assert(news.content.includes('/640?wx_fmt=jpeg'));
  assert(news.content.includes('/sz_mmbiz_jpg/')&&news.content.includes('/mmbiz_jpg/'));
  assert.equal(news.cover_info.crop_percent_list.length,2);
  assert(!news.content.includes('base64'));assert(!news.content.includes('file:'));
  console.log('WeChat preview, mobile markup, original preserved, isolated official draft + crops verified');
  const submission=await cli(...args,d,'gzh','--publish');
  assert(submission.some(e=>e.state?.status==='等你验证'));
  const result=submission.at(-1);
  assert.equal(continues,1);assert(reads>=2);assert(!events.includes('/s/preview'));
  assert.equal(result.published,true);assert.equal(attempts,1);assert.equal(notices,0);assert.equal(result.receipts[0].url,testLink);
  assert.equal(ops().filter(n=>n==='draft/add').length,1);
  const initial=ops();await restart();
  for(const [i,fig] of meta.articleDraft.figures.entries()){
    const img=fs.readFileSync(path.join(d,meta.covers[fig.key]));
    reencoded.set('https://mmbiz.qpic.cn/sz_mmbiz_jpg/encodedImage'+i+'/640',img);
  }
  const verified=(await cli(...args,d,'gzh','--verify')).at(-1);
  assert(verified.published&&verified.receipts[0].url===testLink);
  const reused=(await cli(...args,d,'gzh','--publish')).at(-1);
  assert(reused.published);assert.deepEqual(initial,ops());assert.equal(attempts,1);
  const edit=await editor.newPage();await edit.goto('https://mp.weixin.qq.com/cgi-bin/appmsg_edit');
  const check=async step=>edit.evaluate('('+wechatAction.toString()+')('+JSON.stringify(step)+',window.testProof,"")').then(r=>r.kind);
  for(const mode of ['unknown','mass','exclusive','unsafe','qr','changed']){
    await edit.setContent(composePage(news,mode));
    await edit.evaluate(()=>{
      const root=document.querySelector('.ProseMirror');
      window.testProof={title:document.querySelector('#title').value,text:root.textContent.replace(/\s/g,''),images:[...root.querySelectorAll('img')].map(i=>new URL(i.src).pathname)};
    });
    assert.equal(await check('panel'),'opening');
    if(mode==='qr')await edit.evaluate(()=>document.querySelector('[role=dialog]').innerText='管理员扫码确认');
    if(mode==='changed')await edit.evaluate(()=>document.querySelector('.ProseMirror').append('变化'));
    if(mode==='exclusive')assert.equal(await check('check'),'safe');
    else assert(['unsafe','blocked','mismatch','confirm'].includes(await check('commit')));
    assert.equal(await edit.evaluate(()=>window.wxClicks),0);
  }
  await edit.goto('https://mp.weixin.qq.com/cgi-bin/appmsg');
  await edit.evaluate(()=>{
    const body=document.querySelector('.rich_media_content .ProseMirror');
    window.testProof={title:document.querySelector('.title-editor__input').innerText,digest:document.querySelector('#js_description').value,
      text:body.textContent.replace(/\s/g,''),images:[...body.querySelectorAll('img[src]')].map(i=>new URL(i.src).pathname),aiGenerated:true};
  });
  assert.equal(await check('panel'),'blocked');
  await edit.evaluate(()=>document.querySelector('#source').innerText='创作来源 含AI生成内容');
  assert.equal(await check('panel'),'opening');
  assert.equal(await check('commit'),'unsafe');
  assert.equal(await check('choose'),'disabled');
  assert.equal(await check('check'),'safe');
  await edit.evaluate(()=>document.querySelector('#timer').checked=true);
  assert.equal(await check('commit'),'unsafe');
  await edit.evaluate(()=>{document.querySelector('#timer').checked=false;document.querySelector('#notify').indeterminate=true});
  assert.equal(await check('commit'),'unsafe');
  await edit.evaluate(()=>{document.querySelector('#notify').indeterminate=false;document.querySelector('#notify').checked=true});
  assert.equal(await check('commit'),'unsafe');
  await edit.evaluate(()=>document.querySelector('#modal').innerHTML='已开启群发通知<button class="weui-desktop-btn_primary">继续发表</button>');
  assert.equal(await check('continue'),'unsafe');
  await edit.evaluate(()=>document.querySelector('.ProseMirror-separator').setAttribute('data-src','https://example.invalid/a'));
  assert.equal(await check('editor'),'mismatch');
  await edit.setContent(currentHome(news,'published').replace('http://mp.weixin.qq.com/s/mock-article-123456','https://mp.weixin.qq.com/s?tempkey=demo'));
  assert.equal(await check('records'),'matched');
  await edit.setContent(currentHome(news,'review'));assert.equal(await check('records'),'review');
  await edit.setContent(currentHome(news,'published')+currentHome(news,'published'));
  assert.equal(await check('records'),'ambiguous');assert.equal(await check('drafts'),'ambiguous');
  assert.equal(continues,1);
  await edit.setContent(composePage(news,'login'));assert.equal(await check('edit'),'login');
  await edit.setContent(composePage(news,'multiple'));assert.equal(await check('edit'),'ambiguous');
  assert.equal(attempts,1);assert.equal(notices,0);
  assert.deepEqual(errors,[]);assert(!ops().some(n=>n.includes('mass')));
  await edit.close();await p.close();
  console.log('WeChat simulated editor only: 1 publish, 0 notifications, full post readback + restart, 0 resubmits, login/QR/multi-draft/unsafe stopped');
}
