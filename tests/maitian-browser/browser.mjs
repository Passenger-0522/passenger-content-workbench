import { chromium } from './driver.mjs';
import fs from 'node:fs';import path from 'node:path';import {fork} from 'node:child_process';import {pathToFileURL} from 'node:url';import os from 'node:os';
import assert from 'node:assert/strict';
import {fixture,hosts} from './pages.mjs';
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'wb-maitian-test-'));
const profile=path.join(tmp,'browser');
const ctx=await chromium.launchPersistentContext(profile,{headless:true,args:['--remote-debugging-port=0','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND','--disable-background-networking']});
const port=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0];
const dir=path.join(tmp,'b'); fs.mkdirSync(dir);
const title='记录一段日常', body='拖进同一个工程包\n先看看封面，再调整文案';
const b={version:1,video:'成片.mp4',covers:{'3x4':'竖.png','4x3':'横.png','16x9':'宽.jpg','235x100':'文章.jpg'},platforms:{
 xhs:{title,body,covers:['3x4'],topics:['同名话题','不匹配']},
 douyin:{title,body,covers:['4x3','3x4'],topics:['同名话题']},
 channels:{shortTitle:title,body,covers:['4x3','3x4']},
 x:{text:body},bilibili:{title,desc:body,covers:['4x3'],tags:['日常'],video:'原片.mp4'},
 gzh:{title,body,covers:['235x100']},youtube:{title,desc:body,covers:['16x9']}
}};
for(const file of [...Object.values(b.covers),b.video,'原片.mp4'])fs.writeFileSync(path.join(dir,file),'stub');
fs.writeFileSync(path.join(dir,'publish.json'),JSON.stringify(b));
let cases={};const pages={};let count=0;
function collect(){for(const p of ctx.pages()){if(!p.url())continue; const id=hosts[new URL(p.url()).hostname];if(id)pages[id]=p}}
ctx.on('page',p=>{
 p.on('framenavigated',f=>{if(f===p.mainFrame()){const id=hosts[new URL(f.url()).hostname]; if(id)pages[id]=p;}});
 p.on('pageerror',e=>console.error('pageerror',e.message));
});
await ctx.route('**/*',async route=>{
 const req=route.request(), id=hosts[new URL(req.url()).hostname];
 if(!id||req.resourceType()!=='document')return route.abort();
 count++;
 await route.fulfill({status:200,contentType:'text/html; charset=utf-8',body:fixture(id,cases[id])});
});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const done=['需补充','待你检查','异常','页面超时','上传超时','上传失败','需核对','封面待补','未登录','连接中断'];
async function run(states, cb, timeout=24000) {
 const worker=fork('./server/services/maitianAutoFillWorker.mjs',[],{execArgv:['--import',pathToFileURL(path.resolve('extensions/maitian-publisher/tools/adapter-loader.mjs')).href],env:{CDP_PORT:port,PATH:process.env.PATH}});
 const last={};let countEnd=0;const start=Date.now();
 worker.on('message',m=>{if(m.type!=='state'){if(m.type==='fatal')console.error('fatal');return}
   collect();const s=m.state; last[s.id]=s;
   if(done.includes(s.status)){console.log(s.id,s.status,Math.round(Date.now()-start)+'ms',s.logs.at(-1).msg,s.attention);countEnd++}
   if(cb)cb(s,last,worker);
 });
 worker.send({type:'batch',dir,states});worker.send({type:'finish'});
 const stop=setTimeout(()=>worker.kill('SIGTERM'),timeout);
 await new Promise(resolve=>worker.once('exit',code=>{clearTimeout(stop);resolve()}));
 if(countEnd<states.length)console.log('unfinished',Object.values(last).filter(s=>!done.includes(s.status)).map(s=>[s.id,s.status,s.logs.at(-1)?.msg]));
 return last;
}
try{
 cases={gzh:{qr:true},douyin:{login:true}};
 let beforeQR=false,scheduled=false,articleScan=false;
 const last=await run(Object.keys(b.platforms).map(id=>({id})),(s,map)=>{
   if(pages.gzh && map.gzh?.status==='等你验证' && !articleScan){
      articleScan=true;
      pages.gzh.evaluate(()=>window.scanArticle());
   }
   if(pages.douyin && map.x?.status==='待你检查' && map.douyin?.status==='等你验证' && !scheduled) {
      beforeQR=true;scheduled=true;console.log('scan after X ready');pages.douyin.evaluate(()=>window.proceed());
   }
 });
 for(const [id,p] of Object.entries(pages)){const r=await p.evaluate(()=>window.stats);console.log(id,JSON.stringify(r))}
 assert(beforeQR);assert(articleScan);assert.equal(count,7);
 for(const id of Object.keys(b.platforms)){
  const stats=await pages[id].evaluate(()=>window.stats);
  assert.equal(stats.sent,0,id);assert.equal(stats.stale,0,id);assert.equal(stats.picked,id==='gzh'?0:1,id);
  assert.equal(stats.video,id==='gzh'?undefined:id==='bilibili'?'原片.mp4':'成片.mp4',id);
  assert.ok(['待你检查','需补充'].includes(last[id]?.status),id);
  assert.equal(stats.covers.length,b.platforms[id].covers?.length||0,id);
  if(id==='channels')assert.equal(stats.hiddenLocation,true);
  if(id==='douyin'||id==='xhs')assert.deepEqual(stats.choices,['同名话题']);
 }
 if(!process.argv.includes('--short')){
   cases={xhs:{error:true},x:{old:true},gzh:{old:true},channels:{failSecond:true}};
   const fail=await run(['xhs','x','gzh','channels'].map(id=>({id})));
   assert.equal(fail.xhs.status,'上传失败');
   assert.equal(fail.channels.status,'封面待补');
   assert.deepEqual(fail.channels.completedCovers,['3x4']);
   assert.equal(await pages.x.locator('[data-testid=tweetTextarea_0]').innerText(),'原稿');
   assert.equal(await pages.gzh.locator('#ueditor_0').innerText(),'保留的旧稿');
   const n=count;
   await pages.channels.evaluate(()=>window.repair());
   const {id,tabId,sent,formDone,uploaded,completedCovers}=fail.channels;
   const result=await run([{id,tabId,sent,formDone,uploaded,completedCovers,coverOnly:true}]);
   assert.equal(count,n);assert.equal(result.channels.status,'待你检查');
   const stat=await pages.channels.evaluate(()=>window.stats);
   assert.equal(stat.picked,1);assert.deepEqual(stat.covers,['竖.png','横.png']);assert.equal(stat.stale,0);
   const readOnly = { id, tabId, sent: true, formDone: false, coverOnly: true, inspectOnly: true };
   const rechecked = await run([readOnly]);
   assert.equal(rechecked.channels.status,'需补充');
   assert.equal(rechecked.channels.uploaded,true);
   assert.equal(rechecked.channels.formDone,true);
   assert.deepEqual(await pages.channels.evaluate(()=>window.stats),stat);
   await pages.channels.getByPlaceholder('短标题').fill('手动更改的短标题');
   assert.equal((await run([readOnly])).channels.status,'需核对');
   assert.equal(await pages.channels.getByPlaceholder('短标题').inputValue(),'手动更改的短标题');
   assert.equal((await run([{...readOnly,tabId:'missing'}])).channels.status,'需核对');
   assert.equal(count,n);
   cases={gzh:{home:true}};
   const home=await ctx.newPage();await home.goto('https://mp.weixin.qq.com/cgi-bin/home');
   const before=count;const reused=await run([{id:'gzh'}]);
   assert.equal(count,before);assert.equal(reused.gzh.status,'需补充');
   assert.deepEqual(await home.evaluate(()=>window.stats.covers),['文章.jpg']);
   await home.close();
   cases={gzh:{blank:true}};
   const link=await ctx.newPage();await link.goto('https://mp.weixin.qq.com/cgi-bin/home');
   const open=ctx.pages().length;const article=await run([{id:'gzh'}]);
   assert.equal(article.gzh.status,'需补充');
   assert.equal(ctx.pages().length,open);assert.equal(new URL(link.url()).pathname,'/cgi-bin/appmsg_edit');
   await link.close();
   cases={xhs:{pending:true},douyin:{pending:true,instruction:true}};
   const hang=await run([{id:'xhs'},{id:'douyin'}],null,5200);
   assert.equal(hang.xhs.status,'上传中');assert.equal(hang.douyin.status,'上传中');
 }
 console.log('OK: no real network requests, no final clicks, no duplicate video or stale dialog');
}finally{await ctx.close();fs.rmSync(tmp,{recursive:true,force:true})}
