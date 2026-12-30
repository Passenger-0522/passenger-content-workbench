import { describe,expect,it } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getDataDir } from '../server/db';
import { normalizeArticle,renderArticle,validateArticle,mediaURL } from '../src/maitianArticle';
import { validateSource,selectFrames } from '../server/services/maitianEvidence';
import { articleSpec } from '../server/services/maitianArticle';
import { figureMatches } from '../server/services/maitianWeChatPortal';
import { runArticle,type ArticleJob } from '../server/services/maitianWeChat';
import { prepareWechatAuthorization,verifiedWechatFlow,officialAccount,serviceProbe,WechatPause,wechatNews,matchesNews,newsProof,canFreePublish } from '../server/services/maitianWeChatApi';
import { publicWechatLink,readReceipt,validWorkUrl,bundleReceipts } from '../server/services/maitianReceipts';
import { parseArticleAnswer } from '../server/services/maitianArticleWriter';
import { handoff,articleTool } from '../scripts/maitian.mjs';

const body=['## 到渡口','下午绕到小路上才发现，坐在桥下只能看见水面，想看清整条河，还得从第二级台阶走上去，朝石桥的方向看',
  '## 走过桥','我在桥头停了一会，迎面走来的两个人各提一把伞，风顺着桥洞钻过来，他们把伞往前倾了倾，正好让出后面的旧屋',
  '**回来的时候又看了一次**，水面这头已经没有太阳了，对岸的屋顶还亮着，截下来这一帧，我才看清上面那排瓦'].join('\n\n');
const raw={title:'河边的傍晚',digest:'沿着河堤走回家',body,coverTitle:'河边的|傍晚'};
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const valid='https://mp.weixin.qq.com/s/abcDEfghij_23456789';
const cdn='https://mmbiz.qpic.cn/mmbiz_jpg/';
let n=0;
function example(){
  const num='case-'+(++n),source=hash(num);
  const article=normalizeArticle(raw,65,source,true);
  const digest=hash(JSON.stringify(article));
  const images=Object.fromEntries(['wxmaster','wxframe1','wxframe2','wxframe3'].map(k=>[k,Buffer.from('fake'+k)]));
  const calls:string[]=[],messages:string[]=[];
  const state:any={api:true,replies:[0],live:true,publishClicks:0};
  const response=(op:string,value:any)=>{
    calls.push(op);
    if(op===state.fail)throw new WechatPause('失败','需核对',state.code||0);
    switch(op){
      case 'media/uploadimg':return {url:cdn+value.toString()+'/0?wx_fmt=jpeg'};
      case 'material/add_material':return {media_id:'coverId'};
      case 'openapi/quota/get':
        expect(value.cgi_path).toBe('/cgi-bin/freepublish/submit');
        if(!state.api)throw new WechatPause('权限未开放','需核对',76022);
        return {quota:{daily_limit:10,remain:state.limit??8}};
      case 'draft/add':
        expect(value.articles.length).toBe(1);
        state.news=value.articles[0];
        if(state.lost)throw Error('lost draft');
        return {media_id:'draftId'};
      case 'draft/batchget':return {item:[{media_id:'draftId',content:{news_item:[state.news]}}]};
      case 'draft/get':
        expect(value.media_id).toBe('draftId');
        return {news_item:[state.mutate?.(structuredClone(state.news))||state.news]};
      case 'freepublish/submit':
        expect(value).toEqual({media_id:'draftId'});
        if(state.drop)throw Error('lost reply');
        return {publish_id:'124567890123456789012'};
      case 'freepublish/get':
        expect(value.publish_id).toBe('124567890123456789012');
        return {publish_id:value.publish_id,publish_status:state.replies.shift(),article_id:'articleId',article_detail:{item:[{article_url:state.url||valid}]}};
      case 'freepublish/getarticle':return {news_item:[state.news]};
      case 'freepublish/batchget':return {total_count:state.found?1:0,item:state.found?[{content:{news_item:[{...state.news,url:valid}]}}]:[]};
      default:throw Error('Unexpected WeChat operation '+op);
    }
  };
  const ctx:ArticleJob={edition:{article,images,digest},mode:'publish',job:num,bundle:num,signal:new AbortController().signal,
    account:{fingerprint:hash('account'),request:async(op,value)=>response(op,value)},pauseMs:[0,0],progress:(status,msg)=>messages.push(status+' '+msg),
    guard:async final=>{if(final&&state.block)throw new WechatPause('线路变化','网络待确认');},
    portal:{publish:async (proof,check,reserve,submit)=>{
        expect(proof.title).toBe(raw.title);await check();
        if(state.login)throw new WechatPause('登录','未登录');
        await reserve();expect(readReceipt('gzh',source)?.status).toBe('reserved');
        state.publishClicks++;if(state.qr)throw new WechatPause('扫码','需要本人确认');
        submit();
      },find:async()=>state.find||{url:valid},live:async(url,proof)=>url===valid&&state.live&&proof.images.length===3}};
  const run=(mode:ArticleJob['mode']='publish')=>runArticle({...ctx,mode});
  return {run,ctx,state,messages,source,calls,article};
}
describe('单篇公众号图文',()=>{
  it('核对标题、独立正文、取帧时间、来源和两个封面位置',()=>{
    const {article}=example();
    expect(article.figures.map(f=>f.after)).toEqual([1,2,3]);
    expect(()=>normalizeArticle({...raw,body:'一条视频简介'},62,article.sourceKey,false)).toThrow();
    expect(()=>normalizeArticle({...raw,body:'<img src=x>'+body},62,article.sourceKey,false)).toThrow();
    expect(()=>normalizeArticle({...raw,figures:[{after:1,at:62}]},62,article.sourceKey,false)).toThrow();
    expect(()=>articleSpec({...raw,sourceKey:hash('different')},65,article.sourceKey,true)).toThrow();
    expect(()=>validateArticle({...article,coverKeys:{}})).toThrow();
    expect(()=>renderArticle(article,{wxframe1:'file:///tmp/private'})).toThrow();
    expect(mediaURL('https://mmbiz.qpic.cn.example.invalid/file')).toBe(false);
    const pictures={thumb:'master',urls:Object.fromEntries(article.figures.map(f=>[f.key,cdn+f.key+'/0']))};
    const want=wechatNews(article,pictures);
    expect(want.content).toContain('视频含 AI 生成内容');
    expect(want.content).not.toMatch(/script|file:|data:image/);
    expect(newsProof(want).images).toHaveLength(3);
    expect(matchesNews(want,want)).toBe(true);
    expect(matchesNews({...want,content:want.content.replace('wxframe2','wxframe1')},want)).toBe(false);
    expect(matchesNews({...want,cover_info:{}},want)).toBe(false);
    expect(matchesNews({...want,content:want.content+'额外内容'},want)).toBe(false);
  });
  it('微信草稿可以混用两种 JPEG 路径，同一位置须保留原目录和图片编号',()=>{
    const {article}=example();
    const urls=Object.fromEntries(article.figures.map((f,i)=>[f.key,
      cdn.replace('/mmbiz_jpg/',i===1?'/mmbiz_jpg/':'/sz_mmbiz_jpg/')+f.key+'/0?wx_fmt=jpeg']));
    const want=wechatNews(article,{thumb:'master',urls});
    const resized=want.content.replaceAll('/0?','/640?');
    expect(matchesNews({...want,content:resized},want)).toBe(true);
    expect(matchesNews(want,{...want,content:resized})).toBe(true);
    expect(newsProof(want).imagePaths[0]).toEqual(['/sz_mmbiz_jpg/wxframe1/0','/sz_mmbiz_jpg/wxframe1/640']);
    for(const content of [
      resized.replace('sz_mmbiz_jpg','mmbiz_jpg'),resized.replace('sz_mmbiz_jpg','other_mmbiz_jpg'),
      resized.replace('wxframe1','wxframe3'),resized.replace('/640?','/320?'),
      resized.replace('wxframe1','tmp').replace('wxframe3','wxframe1').replace('tmp','wxframe3')
    ])expect(matchesNews({...want,content},want)).toBe(false);
  });
  it('接受微信 JPEG 原图与 640 尺寸互换，仍按顺序核对每一张图的标识',async()=>{
    const {article,state,calls,run}=example();
    const want=wechatNews(article,{thumb:'master',urls:Object.fromEntries(article.figures.map(f=>[f.key,cdn+f.key+'/0?wx_fmt=jpeg']))});
    const resized=want.content.replaceAll('/0?','/640?');
    expect(resized).not.toEqual(want.content);
    expect(matchesNews({...want,content:resized},want)).toBe(true);
    expect(matchesNews(want,{...want,content:resized})).toBe(true);
    expect(newsProof(want).imagePaths[0]).toEqual(['/mmbiz_jpg/wxframe1/0','/mmbiz_jpg/wxframe1/640']);
    const marker='<mp-style-type data-value="10000"></mp-style-type>';
    expect(matchesNews({...want,content:resized+marker},want)).toBe(true);
    for(const changed of [
      resized+marker+marker,resized+marker.replace('10000','1'),resized+marker.replace('></','>正文</'),
      resized+marker.replace('data-value','onclick'),resized+'<mp-video></mp-video>',
      resized.replace('/640?','/641?'),resized.replace('/640?','/640/extra?'),
      resized.replace('wxframe1','wxframe2'),resized.replace('wxframe1','other'),
      resized.replace('mmbiz_jpg','mmbiz_png'),resized.replace('mmbiz.qpic.cn','mmbiz.qpic.cn.invalid'),
      resized.replace('wxframe1','tmp').replace('wxframe2','wxframe1').replace('tmp','wxframe2'),
      resized.replace(/<img\b[^>]*>/,'')
    ])expect(matchesNews({...want,content:changed},want)).toBe(false);
    state.mutate=v=>({...v,content:v.content.replaceAll('/0?','/640?')});
    expect((await run('draft')).draft).toBe(true);
    calls.length=0;
    expect((await run('draft')).draft).toBe(true);
    expect(calls).toEqual(['draft/get']);
    state.found=true;
    state.news=state.mutate(state.news);
    expect((await run()).row.status).toBe('published');
    expect(calls).not.toContain('freepublish/submit');
  });
  it('只接受微信当前连接的唯一 DIRECT 规则，拒绝代理、错端口和重叠连接',async()=>{
    const flow={type:'TCP',host:'api.weixin.qq.com',port:'31899',target:'443',direct:true,rule:true};
    expect(verifiedWechatFlow([flow],31899)).toBe('direct');
    expect(verifiedWechatFlow([flow],31900)).toBe('pending');
    expect(verifiedWechatFlow([flow,flow],31899)).toBe('blocked');
    for(const bad of [{rule:false},{direct:false},{host:'api.weixin.qq.com.invalid'},{type:'UDP'},{target:'80'}])
      expect(verifiedWechatFlow([{...flow,...bad}],31899)).not.toBe('direct');
    await expect(prepareWechatAuthorization(new AbortController().signal)).rejects.toThrow('隔离测试');
  });
  it('白名单拒绝后不重复上传或改走代理，不会写草稿或提交',async()=>{
    const {state,run,calls}=example();
    state.fail='media/uploadimg';state.code=40164;
    await expect(run('draft')).rejects.toMatchObject({code:40164});
    expect(calls).toEqual(['media/uploadimg']);
  });

  it('只接受已取材秒数，模型不能指定平台、素材路径或触发发布',()=>{
    const {source}=example(),input={...raw,coverAt:1,figures:[{after:1,at:2,caption:'水面'},{after:2,at:3,caption:'桥头'}],action:'publish',articleMode:'publish',sourceKey:'wrong'};
    const material={duration:30,sourceKey:source,frames:[1,2,3].map(at=>({at,file:'frame-'+at+'.jpg'}))};
    const parsed=parseArticleAnswer(JSON.stringify(input)+'\n\n[接下来] test',material,false);
    expect(parsed.sourceKey).toBe(source);expect(parsed).not.toHaveProperty('action');expect(parsed).not.toHaveProperty('articleMode');
    expect(()=>parseArticleAnswer(JSON.stringify({...input,coverAt:10}),material,false)).toThrow();
    expect(()=>parseArticleAnswer('{"insufficient":true}',material,false)).toThrow();
  });
  it('不接受临时链接、凭证、短链跳转或同名站点，保留规范化永久链接',()=>{
    for(const v of [valid+'.evil',valid+'?ticket=hidden',valid.replace('com','com.invalid'),valid+'?preview=1',valid.replace('/s/','/cgi-bin/')])
      expect(publicWechatLink(v)).toBeUndefined();
    expect(validWorkUrl('gzh',valid)).toBe(true);expect(publicWechatLink(valid+'?scene=12#rd')).toBe(valid);
    const long='https://mp.weixin.qq.com/s?__biz=Abcdefgh%3D%3D&mid=12345&idx=1&sn='+'a'.repeat(32);
    expect(publicWechatLink(long+'&scene=1')).toBe(long);
    expect(publicWechatLink(long+'&idx=2')).toBeUndefined();
  });
  it('草稿回读后立即结束，重试不新增草稿或上传配图',async()=>{
    const {run,source,calls,state}=example();
    expect((await run('draft')).draft).toBe(true);
    expect(readReceipt('gzh',source)).toBeUndefined();
    expect(state.news.cover_info.crop_percent_list).toHaveLength(2);
    calls.length=0;await run('draft');expect(calls).toEqual(['draft/get']);
    expect(fs.readFileSync(path.join(getDataDir(),'maitian-wechat',hash(JSON.stringify(normalizeArticle(raw,65,source,true)))+'.json'),'utf8')).not.toContain(raw.title);
  });
  it('断线存稿先找原稿，核对正文和封面',async()=>{
    const {run,state,calls}=example();state.lost=true;
    await expect(run('draft')).rejects.toThrow('lost draft');
    calls.length=0;await run('draft');expect(calls).toEqual(['draft/batchget','draft/get']);
  });
  it.each(['title','digest','content','thumb_media_id','cover_info'])('微信远端字段被修改时禁止发表 %s',async field=>{
    const {run,state,calls}=example();state.mutate=v=>({...v,[field]:'changed'});
    await expect(run()).rejects.toThrow('不一致');expect(calls).not.toContain('freepublish/submit');
  });
  it('初次提交等待成功与公开页面，重复指令和仅核验均不重复发',async()=>{
    const {run,state,calls,ctx}=example();state.replies=[1,0];
    const r=await run();expect(r.row?.status).toBe('published');
    expect(r.row?.url).toBe(valid);expect(bundleReceipts(ctx.bundle)[0].id).toBe('gzh');
    expect(calls.filter(c=>c==='freepublish/submit')).toHaveLength(1);
    calls.length=0;await run();await run('verify');expect(calls).toEqual([]);
    state.live=false;expect((await run('verify')).failedCheck).toBe(true);
    expect(state.publishClicks).toBe(0);
  });
  it('提交结果丢失不允许再发，原记录找回后才确认',async()=>{
    const {run,state,calls,source}=example();state.drop=true;
    await expect(run()).rejects.toThrow('lost reply');
    expect(readReceipt('gzh',source)?.status).toBe('reserved');
    calls.length=0;state.found=true;
    expect((await run()).row.status).toBe('published');
    expect(calls).toEqual(['freepublish/batchget']);expect(state.publishClicks).toBe(0);
  });
  it.each([2,3,4,5,6])('识别官方失败或撤下状态 %i',async status=>{
    const {run,state}=example();state.replies=[status];expect((await run()).row.status).toBe('rejected');
  });
  it('不把审核中或仅接口成功当成已发布',async()=>{
    const a=example();a.state.replies=[1,1];expect((await a.run()).row.status).toBe('submitted');
    const b=example();b.state.live=false;const x=await b.run();expect(x.row.status).not.toBe('published');expect(x.failedCheck).toBe(true);
    const c=example();c.state.url='https://example.invalid/unsafe';expect((await c.run()).row.status).not.toBe('published');
  });
  it('权限不足由正常页面发表，等待登录时保留草稿，扫码后只能查证',async()=>{
    const {run,state,source,calls}=example();state.api=false;state.login=true;
    await expect(run()).rejects.toThrow('登录');expect(readReceipt('gzh',source)).toBeUndefined();
    calls.length=0;state.login=false;state.qr=true;
    await expect(run()).rejects.toThrow('扫码');expect(readReceipt('gzh',source).status).toBe('reserved');
    state.find={status:'review'};expect((await run('verify')).row.status).toBe('review');
    state.find={url:valid};expect((await run('verify')).row.status).toBe('published');
    expect(state.publishClicks).toBe(1);expect(calls).not.toContain('draft/add');expect(calls).not.toContain('freepublish/submit');
  });
  it('线路变化、额度耗尽及无回执只查均不能投稿',async()=>{
    const {run,state,source,calls,ctx}=example();
    await expect(run('verify')).rejects.toThrow('未找到');expect(calls).toHaveLength(0);
    state.block=true;await expect(run()).rejects.toThrow('线路');expect(readReceipt('gzh',source)).toBeUndefined();
    state.limit=0;await expect(canFreePublish(ctx.account)).rejects.toThrow('额度');
    expect(calls).not.toContain('freepublish/submit');expect(state.publishClicks).toBe(0);
  });
  it('公开页转码后逐图比较，拒绝错序、模糊匹配和缺图',()=>{
    const one=Buffer.alloc(96*64*3,28),two=Buffer.alloc(96*64*3,210),close=Buffer.alloc(one.length,31);
    expect(figureMatches(close,[one,two],0)).toBe(true);
    expect(figureMatches(close,[one,two],1)).toBe(false);
    expect(figureMatches(two,[one,two],0)).toBe(false);
    expect(figureMatches(close,[one,one],0)).toBe(false);
    expect(figureMatches(Buffer.alloc(0),[one,two],0)).toBe(false);
  });
  it('视频取材只接收成片，图文稿只选择已提取的画面，不允许附加外部操作',async()=>{
    for(const source of ['../file.mp4','/etc/passwd','https://example.invalid/v.mp4','~/.env','/tmp/nonvideo.mp4'])
      expect(()=>validateSource({source})).toThrow();
    const frames=[{at:1},{at:4.25},{at:12}];
    const manuscript={...raw,sourceId:'source',coverFrame:2,figures:[
      {frame:3,after:1,caption:'桥'},{frame:1,after:2,caption:'船'}]};
    const chosen=selectFrames(manuscript,frames);
    expect(chosen.coverAt).toBe(4.25);
    expect(chosen.figures.map(f=>f.at)).toEqual([12,1]);
    for(const extra of [{coverFrame:4},{publish:true},{notify:true},{source:'/tmp/a.mp4'},
      {figures:[{frame:1,after:1,caption:'a'},{frame:7,after:2,caption:'b'}]}])
      expect(()=>selectFrames({...manuscript,...extra},frames)).toThrow();
    for(const tool of ['wechat_video_source','wechat_compose','wechat_prepare_status'])
      await expect(articleTool(tool,{...manuscript,action:'publish'},async()=>{throw Error('no network')})).rejects.toThrow('参数无效');
  });
  it('已发表成片只允许另存新稿，原文回执、原稿和公开发表锁保持不变',async()=>{
    const {run,ctx,source,calls,state}=example();
    const receipt=(await run()).row;
    expect(receipt.status).toBe('published');
    calls.length=0;
    await expect(run('draft')).rejects.toThrow('未再存稿');
    const changed={...ctx.edition.article,title:'另一篇独立新稿'};
    ctx.edition={...ctx.edition,article:changed,digest:hash(JSON.stringify(changed))};
    expect((await run('draft')).draft).toBe(true);
    expect(calls.filter(op=>op==='draft/add')).toHaveLength(1);
    expect(calls.every(op=>['draft/get','media/uploadimg','material/add_material','draft/add'].includes(op))).toBe(true);
    calls.length=0;await run('draft');expect(calls).toEqual(['draft/get']);
    calls.length=0;
    await expect(run()).rejects.toThrow('阻止再次发表');
    await expect(run('verify')).rejects.toThrow('阻止再次发表');
    expect(calls).toEqual([]);expect(state.publishClicks).toBe(0);
    expect(readReceipt('gzh',source)).toEqual(receipt);
  });
  it('未确认送审结果期间也不能另存相同成片的新版本',async()=>{
    const {run,ctx,state}=example();
    state.drop=true;await expect(run()).rejects.toThrow('lost reply');
    ctx.edition={...ctx.edition,digest:hash('other')};
    await expect(run('draft')).rejects.toThrow('未再存稿');
  });
  it('Gemini 单篇工具严格锁定版本、标题与公众号，有回执只核验',async()=>{
    const spec={bundle:'article-test',title:'河堤上的路灯',version:'v1'};
    let previous=false;
    const submitted:any[]=[];
    const job={jobId:'sample',states:[{id:'gzh',status:'已发布',receipt:{status:'published',url:valid}}],action:'publish',running:false};
    const api=async(route:string,data:any)=>{
      if(route==='maitian/bundles')return [{bundleDir:spec.bundle,updatedAt:spec.version,publishJson:{
        articleDraft:{format:'illustrated-v1',body:'晚霞',title:spec.title}
      }}];
      if(route==='maitian/publish/receipts')return {receipts:previous?[{id:'gzh',status:'reserved'}]:[]};
      if(route==='maitian/publish/job')return {job};
      if(route!=='maitian/publish/release')throw Error(route);
      submitted.push(data);return {job};
    };
    const run=(args:any)=>articleTool('wechat_publish_single',args,api);
    for(const args of [{...spec,notify:true},{...spec,massSend:false},{...spec,version:'old'},{...spec,title:'另一篇'},{...spec,bundle:'../../tmp'}])
      await expect(run(args)).rejects.toThrow();
    expect(await articleTool('wechat_find',{query:'晚霞'},api)).toMatchObject({count:1,matches:[spec]});
    await expect(articleTool('wechat_status',{jobId:'different'},api)).rejects.toThrow();
    expect(submitted).toHaveLength(0);
    await articleTool('wechat_save_draft',spec,api);
    expect(submitted.pop()).toEqual({bundleDir:spec.bundle,expectedVersion:'v1',platforms:['gzh'],action:'publish',articleMode:'draft'});
    await run(spec);
    previous=true;
    await expect(articleTool('wechat_save_draft',spec,api)).rejects.toThrow('未重复存稿');
    await run(spec);
    expect(submitted).toEqual([{bundleDir:spec.bundle,expectedVersion:'v1',platforms:['gzh'],action:'publish',articleMode:'publish'},
      {bundleDir:spec.bundle,expectedVersion:'v1',platforms:['gzh'],action:'verify'}]);
    expect(await articleTool('wechat_status',{jobId:'sample'},api)).toMatchObject({verified:true,link:valid});
    Object.assign(job.states[0],{lastCheckFailed:true});
    expect(await articleTool('wechat_status',{jobId:'sample'},api)).toMatchObject({verified:false,link:undefined});
  });
  it('公众号服务端独立检查出口，浏览器直连不能替代接口线路',()=>{
    const enc=(v:string)=>new TextEncoder().encode(v);
    expect(serviceProbe(0,enc(JSON.stringify({ip:'192.0.2.1',addr:'中国 江苏'})))).toBe(true);
    expect(serviceProbe(1,enc('当前 IP 192.0.2.1 来自于：中国 广东'))).toBe(true);
    expect(serviceProbe(0,enc('unavailable'))).toBe(false);
    expect(serviceProbe(1,enc('当前 IP 192.0.2.1 来自于：中国 香港'))).toBe(false);
    expect(serviceProbe(1,enc('当前 IP 192.0.2.1 来自于：美国'))).toBe(false);
  });
  it('测试环境不碰真实凭据，混用草稿、预览、发布和群发标记均应被拒绝',async()=>{
    expect(()=>officialAccount(new AbortController().signal,async()=>{})).toThrow('隔离测试');
    for(const flags of [['--article-draft','--publish'],['--article-source','--publish'],['--article-draft','--preview'],['--publish','--notify'],['--article=x','--verify']]){
      await expect(handoff(['clip.mp4','gzh',...flags])).rejects.toThrow();
    }
  });
});
