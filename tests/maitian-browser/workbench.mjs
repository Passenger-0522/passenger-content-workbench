import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {promisify} from 'node:util';
import {spawn,execFile,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
import { installArticleFixture,exerciseArticle } from './article.mjs';
import { exerciseRelease } from './release.mjs';
import { chromium } from './driver.mjs';
import {fixture,hosts} from './pages.mjs';
const q=fs.mkdtempSync(path.join(os.tmpdir(),'maitian-workbench-test-'));
const root=process.cwd(), copy=path.join(q,'ui-fixture'), data=path.join(copy,'data');
process.on('exit',()=>fs.rmSync(q,{recursive:true,force:true}));
fs.mkdirSync(data,{recursive:true,mode:0o700});
for(const dir of ['server','src','extensions','package.json','tsconfig.json'])fs.cpSync(path.join(root,dir),path.join(copy,dir),{recursive:true});
fs.symlinkSync(path.join(root,'node_modules'),path.join(copy,'node_modules'));
fs.mkdirSync(path.join(copy,'scripts'));
for(const file of ['maitian.mjs','maitian-sync.mjs','maitian-policy.mjs'])
  fs.copyFileSync(path.join(root,'scripts',file),path.join(copy,'scripts',file));
fs.symlinkSync(path.resolve(process.env.MAITIAN_TEST_DIST||'dist'),path.join(copy,'dist'));
const rootProfile=path.join(copy,'sandbox-profile');
const flags=['--remote-debugging-port=0','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--no-proxy-server'];
const editor=await chromium.launchPersistentContext(rootProfile,{headless:true,args:flags});
const port=fs.readFileSync(path.join(rootProfile,'DevToolsActivePort'),'utf8').split('\n')[0];
let selected={},foreign=false,probeCount=0,browsed=[],errors=[];
const browser=await chromium.launch({headless:true,args:flags.slice(1)});
const ui=await browser.newContext({viewport:{width:1440,height:950},deviceScaleFactor:1,permissions:['clipboard-read','clipboard-write']});
let service,base;
try{
  await editor.route('**/*',route=>{
    const req=route.request(), url=new URL(req.url());
    if(req.resourceType()!=='document')return route.abort();
    if(url.hostname==='whois.pconline.com.cn'){probeCount++;return route.fulfill({status:200,contentType:'application/json',json:{ip:'192.0.2.10',addr:foreign?'新加坡':'中国 浙江省'}})}
    const id=hosts[url.hostname];if(!id)return route.abort();
    browsed.push(id);return route.fulfill({status:200,contentType:'text/html;charset=utf-8',body:fixture(id,selected[id])});
  });
  // Replace *only* the isolated copy's Chrome discovery with the synthetic
  // browser. No system Chrome or account access, no calls to outside hosts.
  const runner=path.join(copy,'server/services/maitianRunner.ts');
  let source=fs.readFileSync(runner,'utf8');
  assert(port!=='9333'&&/^\d+$/.test(port));
  source=source.replace(/const DEFAULT_CHROME_BIN = .*?;/,'const DEFAULT_CHROME_BIN = process.execPath;').replace(/export function normalizeCdpPort\([^]+?\n\}/,'export function normalizeCdpPort(n?: number){return '+port+';}')
    .replace(/export async function assertMaitianProfile\([^]+?\n\}/,'export async function assertMaitianProfile(port:number){if(port!=='+port+')throw new Error("not fixture");}')
    .replace("if (!versionInfo) {\n    const args", "if (!versionInfo) throw new Error('no synthetic chrome');\n  if (!versionInfo) {\n    const args")
    .replace('spawn(DEFAULT_CHROME_BIN,','spawn("/usr/bin/false",');
  assert(!source.includes('spawn(DEFAULT_CHROME_BIN'));assert(source.includes('return '+port+';'));assert(!source.includes('/Applications/Google Chrome.app'));
  fs.writeFileSync(runner,source);
  installArticleFixture(copy);
  const incoming=path.join(data,'media','uploads');fs.mkdirSync(incoming,{recursive:true});
  const runFF=(...args)=>execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-nostdin','-f','lavfi','-i',...args],{stdio:'pipe'});
  runFF('testsrc2=duration=1:size=480x270:rate=10','-c:v','libx264','-threads','1','-movflags','+faststart',path.join(incoming,'main.mp4'));
  runFF('color=c=teal:s=480x640:d=1','-frames:v','1',path.join(incoming,'first.png'));
  runFF('color=c=navy:s=640x480:d=1','-frames:v','1',path.join(incoming,'second.png'));
  const title='把一次拍摄整理成多平台素材';
  const prose='一段在河边拍下的散步记录，剪完先看每张封面的构图\n\n横屏留给远景，竖屏留给脚下的小路';
  const date='2026-12-26T10:12:34.000Z';
  const project={id:'proj_local_example',title,createdAt:date,updatedAt:date,status:'draft',baseVideo:{path:'/api/assets/uploads/main.mp4',name:'原片.mp4',url:'/api/assets/uploads/main.mp4'},masterDraft:{currentRev:1,revisions:[{rev:1,createdAt:date,author:'user',changeNote:'',content:prose}]},sources:[],variants:[{id:'v1',platform:'xiaohongshu',projectId:'proj_local_example',title:'河边散步的一分钟',content:prose,tags:[],format:'video',status:'draft',createdAt:date,updatedAt:date,covers:[{id:'c1',name:'封面',ratio:'3:4',usage:'primary',url:'/api/assets/uploads/first.png',prompt:''}]},{id:'v2',platform:'douyin',projectId:'proj_local_example',title:'用一分钟记录傍晚的河岸',content:prose,tags:[],format:'video',status:'draft',createdAt:date,updatedAt:date,covers:[{id:'c2',name:'封面',ratio:'4:3',usage:'primary',url:'/api/assets/uploads/second.png',prompt:''}]}]};
  fs.writeFileSync(path.join(data,'projects.json'),JSON.stringify([project]));
  const orphan=path.join(data,'maitian-bundles','ready-clip');fs.mkdirSync(orphan,{recursive:true});
  for(const [src,name] of [['main.mp4','短版.mp4'],['main.mp4','完整版.mp4'],['first.png','竖.png'],['second.png','横.png']])fs.copyFileSync(path.join(incoming,src),path.join(orphan,name));
  const bundle={id:'ready-clip',version:1,name:'河岸漫步 · 一次拍摄，两种剪法',video:'短版.mp4',covers:{'3x4':'竖.png','4x3':'横.png'},platforms:{
    xhs:{title,body:prose,covers:['3x4']},channels:{shortTitle:title,body:prose,covers:['3x4','4x3']},douyin:{title,body:prose,covers:['4x3','3x4']},bilibili:{title,desc:prose,covers:['4x3'],video:'完整版.mp4'},x:{text:prose},youtube:{title,desc:prose,video:'完整版.mp4'}
  }};
  fs.writeFileSync(path.join(orphan,'publish.json'),JSON.stringify(bundle));
  const empty=path.join(data,'maitian-bundles','needs-clip');fs.mkdirSync(empty);
  const prior={...bundle,video:null,id:'needs-clip',name:'还没有成片',covers:{},platforms:{xhs:{title,body:prose},x:{text:prose}}};
  fs.writeFileSync(path.join(empty,'publish.json'),JSON.stringify(prior));fs.utimesSync(path.join(empty,'publish.json'),10,10);
  const bigger=path.join(copy,'large.mp4');
  const padding=Buffer.alloc(18*1024*1024);padding.writeUInt32BE(padding.length,0);padding.write('free',4);
  fs.writeFileSync(bigger,Buffer.concat([fs.readFileSync(path.join(incoming,'main.mp4')),padding]));
  async function start(){
    const child=service=spawn(process.execPath,['--import','tsx','server/index.ts'],{cwd:copy,env:{PATH:process.env.PATH,HOME:process.env.HOME,PORT:'0',NODE_ENV:'test',DISABLE_MOBILE_GATEWAY:'true',ENABLE_MODEL_API:'false',WORKBENCH_DATA_DIR:data,WORKBENCH_SKILLS_DIR:path.join(copy,'skills'),WORKBENCH_POSTS_DIR:path.join(copy,'posts'),WORKBENCH_REDACTION_RULES:path.join(copy,'test-rules.json')},stdio:['ignore','pipe','pipe']});
    let log='';for(const stream of [child.stdout,child.stderr])stream.on('data',d=>log+=d.toString());
    for(let i=0;i<200;i++){base=log.match(/http:\/\/127.0.0.1:\d+/)?.[0];if(base)return;await delay(30)}
    throw Error('server start failed: '+log.slice(-300));
  }
  const end=async()=>{if(service&&service.exitCode==null){let stopped=once(service,'exit'); service.kill('SIGTERM');await stopped}};
  await start();
  let token=(await (await fetch(base+'/api/auth/token')).json()).token;
  async function post(url,body){const res=await fetch(base+'/api/maitian/'+url,{method:'POST',headers:{'x-workbench-token':token,'content-type':'application/json'},body:JSON.stringify(body)});return {code:res.status,body:await res.json()};}
  async function job(){return (await (await fetch(base+'/api/maitian/publish/job')).json()).job}
  async function finished(){for(let i=0;i<220;i++){const j=await job();if(j && !j.running)return j;await delay(200)}throw Error('job timeout: '+JSON.stringify((await job()).states.map(s=>[s.id,s.status,s.logs.at(-1)])))}
  const cli=async(...args)=>{
    const result=await promisify(execFile)(process.execPath,args,{cwd:copy,env:{PATH:process.env.PATH,HOME:copy,PORT:new URL(base).port,NODE_ENV:'test',CDP_PORT:port,WORKBENCH_DATA_DIR:data,WORKBENCH_REDACTION_RULES:path.join(copy,'test-rules.json')},timeout:100000});
    assert(!result.stdout.includes(token));
    return result.stdout.trim().split('\n').map(line=>JSON.parse(line))
  };
  if(!process.env.MAITIAN_ONLY_RELEASE&&!process.env.MAITIAN_ONLY_ARTICLE){
  assert.equal((await cli('scripts/maitian.mjs','--status'))[0].running,false);
  assert((await cli('scripts/maitian.mjs',orphan,'--preview'))[0].valid);
  selected={gzh:{qr:true}};
  const scanned=await (await fetch(base+'/api/maitian/chrome/logins?platforms=gzh')).json();
  assert.equal(scanned.states.gzh.loggedIn,false);
  assert.match(scanned.states.gzh.note,/扫码登录/);
  assert.deepEqual(browsed,['gzh']);
  selected={};browsed=[];
  const p=await ui.newPage();
  const previewReads=[];
  p.on('request',r=>{
    if(new URL(r.url()).pathname==='/api/maitian/bundles/preview-cover') {
      const {key,ratio}=r.postDataJSON(); previewReads.push([key,ratio].join('/'));
    }
  });
  p.on('pageerror',e=>errors.push(e.message));p.on('response',r=>{if(r.status()>=400)console.log('response',new URL(r.url()).pathname,r.status())});
  await ui.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
  p.setDefaultTimeout(14000);
  const shot=async label=>{await delay(250);if(process.env.MAITIAN_QA_IMAGES)await p.screenshot({path:path.join(process.env.MAITIAN_QA_IMAGES,label+'.png')})};
  const btn=name=>p.getByRole('button',{name,exact:true});const platform=name=>p.getByRole('checkbox',{name,exact:true});
  await p.goto(base+'/#maitian'); await p.getByText('现成工程包 · 直接填表').waitFor();
  assert.equal(await p.locator('input[type=checkbox]:checked:visible').count(),6);
  await shot('home-dark');
  await p.setViewportSize({width:390,height:850});
  await shot('mobile');
  assert(await p.evaluate(()=>document.body.scrollWidth<=window.innerWidth));
  await p.setViewportSize({width:1400,height:940});
  await p.evaluate(()=>localStorage.setItem('workbench_dark_mode','false'));await p.reload();
  await p.getByText('现成工程包 · 直接填表').waitFor();await shot('home-light');
  await platform('X').uncheck();await p.reload();await p.getByText('现成工程包 · 直接填表').waitFor();assert(!await platform('X').isChecked());
  await platform('X').check();
  console.log('home, phone, preferences and deep link pass');
  await p.getByLabel('工程包或内容项目').selectOption('b:'+empty);
  const add=p.getByLabel('添加成片');await add.waitFor({state:'attached'});
  assert(await platform('小红书').isDisabled());
  const submit=async(buf,auth,query='')=>fetch(base+'/api/media/video?ext=mp4'+query,{method:'POST',body:buf,headers:{'x-workbench-token':auth,'content-type':'application/octet-stream'}});
  assert.equal((await submit(Buffer.alloc(256),'bad')).status,401);
  assert.equal((await submit(Buffer.alloc(256),token)).status,422);
  assert.equal((await submit(Buffer.alloc(256),token,'&bundle=needs-clip&version=bad')).status,409);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(empty,'publish.json'))),prior);
  const store=await submit(fs.readFileSync(bigger),token); assert.equal(store.status,200);
  const stored=await store.json();assert(fs.readFileSync(stored.path).equals(fs.readFileSync(bigger)));
  await add.setInputFiles(bigger);
  await p.getByText('视频已关联').waitFor();assert(await platform('小红书').isEnabled());
  const changed=JSON.parse(fs.readFileSync(path.join(empty,'publish.json')));
  assert(fs.statSync(path.join(empty,changed.video)).size < 1000000);assert.deepEqual(changed.platforms,prior.platforms);
  assert.equal(fs.readdirSync(incoming).filter(n=>n.startsWith('.video-')).length,0);
  console.log('18MiB streaming original + old bundle attach + invalid/unauthorized/stale rejection passed');
  await p.getByLabel('工程包或内容项目').selectOption('b:'+orphan);
  await btn('先看文案和封面').click();
  await p.getByAltText('小红书 竖版 3:4').waitFor();await shot('preview');
  await p.getByLabel('各平台文案和封面').getByRole('button',{name:'公众号'}).click();
  for(const [name,aspect] of [['公众号 方图 1:1',1],['公众号 头图 2.35:1',2.35]]) {
    const image=p.getByAltText(name);await image.waitFor();await image.evaluate(img=>img.decode());
    assert.equal(await image.evaluate(img=>img.naturalWidth / img.naturalHeight),aspect);
  }
  const previewTabs=p.getByLabel('各平台文案和封面');
  for(const [name,n] of [['小红书',1],['抖音',2],['视频号',2],['B站',1],['公众号',2]]){
    await previewTabs.getByRole('button',{name,exact:true}).click();
    await previewTabs.locator('img').nth(n-1).waitFor();
  }
  assert.equal(previewReads.length,4);
  assert.equal(new Set(previewReads).size,4);
  console.log('8 slots, 4 unique checked images, 4 reads despite repeated tab switches');
  assert.equal(browsed.length,0);
  const savedFile=path.join(orphan,'publish.json'),priorVersion=new Date(fs.statSync(savedFile).mtimeMs).toISOString();
  await btn('调整文案').click();
  const articleText='为公众号保留整段河岸的远景，单独换一个开头';
  await p.getByLabel('平台正文').fill(articleText);
  await shot('adjust-copy');await btn('保存这一版').click();
  await p.getByRole('dialog').waitFor({state:'detached'});
  await p.getByText(articleText,{exact:true}).waitFor();
  const revised=JSON.parse(fs.readFileSync(savedFile));
  assert.equal(revised.articleDraft.body,articleText);assert(!revised.articleDraft.derivedFrom);
  assert.deepEqual(revised.platforms,bundle.platforms);
  assert.equal((await post('bundles/copy',{id:'x',title:'',body:'再次编辑',tags:[],bundleDir:orphan,version:priorVersion})).code,409);
  assert.equal(browsed.length,0);
  await btn('收起预览').click();
  const first=Date.now();await btn('一键上传并填表').click();
  await p.getByRole('region',{name:'分发进度'}).waitFor();
  console.log('first UI response',Date.now()-first,'ms');
  const simultaneous=await post('publish/autofill',{bundleDir:orphan,platforms:['xhs','douyin','channels','bilibili','gzh','x']});
  assert.equal(simultaneous.code,200);assert(simultaneous.body.job.reused);
  const one=await finished();console.log('orphan result',one.states.map(s=>[s.id,s.status,s.logs.at(-1)?.msg]),'probeCount',probeCount,'browsed',browsed);
  assert(one.states.every(s=>s.status==='待你检查'||s.status==='需补充'));
  assert.equal(browsed.length,6);assert.equal(probeCount,1);
  assert.deepEqual(one.states.find(s=>s.id==='gzh').completedCovers,['235x100']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(orphan,'publish.json'))),revised);
  const probe=await (await fetch(base+'/api/maitian/chrome/logins?platforms=gzh')).json();
  assert.deepEqual(Object.keys(probe.states),['gzh']);assert(probe.states.gzh.loggedIn);
  const homes=await post('chrome/launch',{openLoginTabs:true,loginPlatforms:['gzh']});
  assert.deepEqual(homes.body.openedUrls,[]);
  await p.getByText(/上次分发 · /).waitFor();
  await p.getByRole('region',{name:'分发进度'}).scrollIntoViewIfNeeded();await shot('result');
  const original=await cli('--import','./extensions/maitian-publisher/tools/adapter-loader.mjs','./server/services/maitianAutoFillWorker.mjs',orphan,'["bilibili","xhs","douyin","channels"]');
  assert(original[0].reused);assert.equal(original.at(-1).published,false);assert.equal(browsed.length,6);
  assert.equal((await job()).jobId,one.jobId);assert.equal((await job()).states.length,6);
  console.log('Gemini legacy command used original service and skipped four completed tabs');
  const changedX=await post('bundles/copy',{id:'xhs',title:'河岸日常',body:'小红书单独改一行',tags:[],bundleDir:orphan,version:new Date(fs.statSync(savedFile).mtimeMs).toISOString()});
  assert.equal(changedX.code,200);
  const again=await post('publish/autofill',{bundleDir:orphan,platforms:['xhs','douyin','channels','bilibili','gzh','x']});
  assert.equal(again.body.job.states.find(s=>s.id==='xhs').status,'需核对');assert.equal(browsed.length,6);
  console.log('revised copy, no duplicate upload, selected login scope passed');
  await p.getByLabel('工程包或内容项目').selectOption('p:proj_local_example');
  await btn('先看文案和封面').click();
  await p.getByAltText('小红书 竖版 3:4').waitFor({timeout:30000});
  const compiled=JSON.parse(fs.readFileSync(path.join(data,'maitian-bundles',project.id,'publish.json')));
  assert.deepEqual(compiled.articleDraft.covers,['235x100','1x1']);assert(compiled.platforms.douyin.coverKeys['3x4']);
  console.log('project preview generated',Object.keys(compiled.covers));
  await p.getByLabel('各平台文案和封面').getByRole('button',{name:'公众号'}).click();await p.getByAltText('公众号 方图 1:1').waitFor();await p.getByText('复制工程包目录').scrollIntoViewIfNeeded();await shot('article-preview');
  await btn('收起预览').click();
  foreign=true;browsed=[];
  await btn('一键上传并填表').click();
  await delay(300);
  const two=await finished();
  console.log('foreign IP',two.states.map(s=>[s.id,s.status]),browsed);
  assert.deepEqual(browsed,['x']);
  assert(two.states.filter(s=>s.status==='网络待确认').length===5);
  foreign=false;await p.getByText('只重试未完成的 5 项').waitFor();
  await p.getByText('只重试未完成的 5 项').click();await delay(400);
  const three=await finished();
  console.log('recover',three.states.map(s=>[s.id,s.status,s.logs.at(-1)?.msg]),browsed);
  assert(three.states.every(s=>s.status==='待你检查'||s.status==='需补充'));
  assert.equal(browsed.length,6);
  const filename=path.join(data,'maitian-bundles',project.id,'publish.json');
  const version=fs.statSync(filename).mtimeMs;
  await p.reload();await p.getByText('现成工程包 · 直接填表').waitFor();
  await p.getByLabel('工程包或内容项目').selectOption('p:proj_local_example');
  await platform('X').uncheck();
  await btn('一键上传并填表').click();await delay(750);
  assert.equal(fs.statSync(filename).mtimeMs,version);
  assert.equal((await job()).jobId,three.jobId);assert.equal(browsed.length,6);
  console.log('remounted project reuses verified bundle without extra upload');
  await p.getByText('编辑原项目', {exact:false}).first().click();
  const textEntry=p.getByPlaceholder('输入该平台的定制文案...');
  await textEntry.waitFor();
  await textEntry.fill('这次拍摄还有一个小细节，横屏用远景');
  await p.getByRole('button',{name:'保存并送入麦田多平台填表'}).click();
  await p.getByLabel('工程包或内容项目').waitFor();
  assert.equal(await p.getByLabel('工程包或内容项目').inputValue(),'p:proj_local_example');
  const updatedProject=await (await fetch(base+'/api/projects/proj_local_example')).json();
  assert(updatedProject.variants.some(v=>v.content==='这次拍摄还有一个小细节，横屏用远景'));
  console.log('ProjectStudio direct handoff retained the latest edit');
  await end();await start();
  token=(await (await fetch(base+'/api/auth/token')).json()).token;
  const old=await job();assert.equal(old.jobId,three.jobId);
  const same=await post('publish/autofill',{bundleDir:three.bundleDir,platforms:['xhs','douyin','channels','bilibili','gzh','x']});
  assert(same.body.job.reused);assert.equal(browsed.length,6);
  selected={douyin:{login:true}};let pushed=await post('publish/autofill',{bundleDir:three.bundleDir,platforms:['douyin'],force:true,previousJobId:same.body.job.jobId});
  assert.equal(pushed.code,200);
  for(let i=0;i<70;i++){if((await job()).states[0]?.status==='等你验证')break;await delay(130)}
  assert.equal((await job()).states[0].status,'等你验证');
  const wrong=await post('publish/stop',{jobId:'invalid'});assert.equal(wrong.body.stopped,false);
  const stop=await post('publish/stop',{jobId:pushed.body.job.jobId});assert(stop.body.stopped);
  const stopped=await finished();assert.equal(stopped.states[0].status,'已停止');
  await delay(700);assert.equal((await job()).states[0].status,'已停止');
  selected={};browsed=[];
  const broken=path.join(data,'maitian-bundles','one-bad-cover');
  fs.cpSync(orphan,broken,{recursive:true});
  fs.writeFileSync(path.join(broken,'竖.png'),'not an image');
  const partial=await post('publish/autofill',{bundleDir:broken,platforms:['xhs','douyin','x']});
  assert.equal(partial.code,200);
  const isolate=await finished();
  assert.deepEqual(isolate.states.map(s=>s.status),['素材待补','素材待补','待你检查']);
  assert.deepEqual(browsed,['x']);console.log('a corrupt shared cover blocked its two owners and allowed the independent video post');
  const leftovers=fs.readdirSync(path.join(data,'maitian-bundles')).filter(s=>s.startsWith('.autofill-'));assert.deepEqual(leftovers,[]);
  assert.deepEqual(errors,[]);console.log('OK: UI, export, sessions, duplicate protection, IP split, retry, restart, stable stop and cleanup');
  }
  const context={editor,data,copy,incoming,post,job,finished,cli,ui,base,
    restart:async()=>{await end();await start();token=(await (await fetch(base+'/api/auth/token')).json()).token},
    shot:async(p,label)=>{if(process.env.MAITIAN_QA_IMAGES)await p.screenshot({path:path.join(process.env.MAITIAN_QA_IMAGES,label+'.png')})}
  };
  if(!process.env.MAITIAN_ONLY_ARTICLE)await exerciseRelease(context);
  if(!process.env.MAITIAN_ONLY_RELEASE)await exerciseArticle({...context,base});
} catch(err) {
  const p=ui.pages()[0];if(p){await p.screenshot({path:path.join(q,'failure.png')}).catch(()=>{});console.log('ui:',(await p.locator('body').innerText().catch(()=>'' )).slice(0,620));}
  console.log('error list',errors);throw err;
} finally {
  if(service&&service.exitCode==null)service.kill('SIGTERM');
  await browser.close();await editor.close();
}
