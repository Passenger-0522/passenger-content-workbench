import { beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { getDataDir } from '../server/db';
import { blockedSites, proxyFlows, routeVerdict } from '../server/services/maitianNetwork';
import { controllerId, leaseManager } from '../server/services/maitianSplit.mjs';
import { readReceipt, recordOutcome, recordManualResult, reserveReceipt, draftKey, validWorkUrl } from '../server/services/maitianReceipts';
import { identifyVideo } from '../server/services/maitianVideo';
import { clipCopy, prepareClip } from '../server/services/maitianClip';
import { startMaitianAutoFill } from '../server/services/maitianAutoFill';
import { defaultVideoChannels } from '../src/maitian';

const dir=getDataDir();
describe('临时规则分流',()=>{
  const file=path.join(dir,'route.lock');
  let state:any,events:string[];
  const mock=async (cmd:string,mode:string)=> {
    if(cmd==='read') return {...state};
    events.push(mode); state.mode=mode;
  };
  beforeEach(()=>{
    expect(controllerId()).toBe('');
    state={key:'local',tun:true,mode:'global'};
    events=[];
    fs.rmSync(file,{force:true});
  });
  it('同一服务只切一次，最终恢复，重复清理无副作用',async()=>{
    const a=leaseManager(file,mock), b=leaseManager(file,mock);
    await a.acquire('local');
    expect(state.mode).toBe('rule');
    expect(await b.restore(true)).toBe('busy');
    await expect(b.acquire('local')).rejects.toThrow();
    expect(await a.restore()).toBe('restored');
    expect(await a.restore()).toBe('unchanged');
    expect(events).toEqual(['rule','global']);
    expect(fs.existsSync(file)).toBe(false);
  });
  it('写入成功但回应中断也能还原',async()=>{
    const lease=leaseManager(file,async(cmd:string,mode:string)=>{
      const response=await mock(cmd,mode);
      if(mode==='rule')throw Error('response lost');
      return response;
    });
    await expect(lease.acquire('local')).rejects.toThrow();
    expect(await lease.restore()).toBe('restored');
    expect(events).toEqual(['rule','global']);
  });
  it.each([{mode:'direct'},{tun:false},{key:'new'}])('不覆盖用户主动改动 %s',async changes=>{
    const l=leaseManager(file,mock);
    await l.acquire('local');Object.assign(state,changes);
    expect(await l.restore()).toBe('changed');
    expect(events).toEqual(['rule']);
  });
  it('中断遗留记录只在原进程退出后恢复',async()=>{
    await leaseManager(file,mock).acquire('local');
    const stale=JSON.parse(fs.readFileSync(file,'utf8'));
    fs.writeFileSync(file,JSON.stringify({...stale,pid:2147483600}));
    expect(await leaseManager(file,mock).restore(true)).toBe('restored');
    expect(state.mode).toBe('global');
  });
  it('只匹配专用进程、授权平台、正确端口和协议',()=>{
    const f={id:'32f5afec-d102-418f-a198-d60f260a453c',host:'ros-upload.xiaohongshu.com',type:'UDP',port:'1024',target:'443',direct:false,rule:false};
    const rows=[f,...[{type:'TCP'},{host:'x.com'},{host:'otherxiaohongshu.com'},{host:'member.bilibili.com'},
      {host:'xiaohongshu.com.local'},{target:'80'},{port:'3900'},{direct:true},{id:'bad'}].map(x=>({...f,...x}))];
    expect(proxyFlows(rows,new Set(['UDP:1024']),['xhs'])).toEqual([f]);
  });
  it('识别非发布连接，实际上传代理只拦对应平台，出口站代理则停止整组',()=>{
    const f={id:'32f5afec-d102-418f-a198-d60f260a453c',host:'ros-upload.xiaohongshu.com',type:'TCP',port:'3301',target:'443',direct:false,rule:true};
    const proxy=proxyFlows([f,{...f,host:'imapi2.snssdk.com'},{...f,host:'mcs.snssdk.com'}],new Set(['TCP:3301']),defaultVideoChannels);
    expect([...blockedSites(proxy,defaultVideoChannels)]).toEqual(['xhs']);
    expect(()=>blockedSites([{...f,host:'myip.ipip.net'}],defaultVideoChannels)).toThrow();
  });
  it('两个检测站冲突或者缺一时不准直接发布',()=>{
    const yes={ok:true,isChina:true,location:'浙江'},no={ok:true,isChina:false,location:'新加坡'};
    expect(routeVerdict([yes,no],true).status).toBe('other');
    expect(routeVerdict([yes,{...no,ok:false}],true).status).toBe('unknown');
    expect(routeVerdict([yes,yes],true).status).toBe('mainland');
    expect(routeVerdict([yes],false).status).toBe('mainland');
  });
});
describe('可恢复的提交记录',()=>{
  const id='douyin' as const, identity='e'.repeat(64), draft=draftKey({title:'短片',body:'正文'});
  const meta={id,identity,draft,job:'job',bundle:'clip',ai:true};
  const url='https://www.douyin.com/video/0123456789012345678';
  it('小红书拒绝任何自动提交占位，必须由管理页的真实作品链接核验',()=>{
    const input={...meta,id:'xhs' as const};
    expect(()=>reserveReceipt(input)).toThrow(/手动发布/);
    expect(readReceipt('xhs',identity)).toBeUndefined();
    expect(()=>recordManualResult(input,{status:'submitted'})).toThrow();
    expect(()=>recordManualResult(input,{status:'published',url})).toThrow();
    expect(()=>recordManualResult(input,{status:'review'})).toThrow();
    const link='https://www.xiaohongshu.com/explore/012345678901234567891234';
    const row=recordManualResult(input,{status:'published',url:link});
    expect(row.evidence).toBe('manager');
    expect(readReceipt('xhs',identity)?.url).toBe(link);
    expect(()=>reserveReceipt(input)).toThrow(/手动发布/);
  });
  it('先落盘，重复提交互斥，失败与空列表不能冒充发布成功',()=>{
    expect(readReceipt(id,identity)).toBeUndefined();
    reserveReceipt(meta);
    expect(readReceipt(id,identity).status).toBe('reserved');
    expect(()=>reserveReceipt({...meta,job:'later',bundle:'other'})).toThrow();
    expect(recordOutcome(id,identity,draft,{status:'uncertain'}).status).toBe('uncertain');
    expect(recordOutcome(id,identity,draft,{status:'submitted'}).status).toBe('submitted');
    expect(()=>recordOutcome(id,identity,draft,{status:'published'})).toThrow();
    expect(()=>recordOutcome(id,identity,'different',{status:'published',url})).toThrow();
    recordOutcome(id,identity,draft,{status:'review',url});
    expect(recordOutcome(id,identity,draft,{status:'uncertain'}).status).toBe('review');
    expect(()=>recordOutcome(id,identity,draft,{status:'published',url:url.replace('0123','aaaf')})).toThrow();
    expect(recordOutcome(id,identity,draft,{status:'published',url}).url).toBe(url);
    expect(recordOutcome(id,identity,draft,{status:'review',url}).status).toBe('review');
    expect(recordOutcome(id,identity,draft,{status:'published',url}).status).toBe('published');
    const file=path.join(dir,'maitian-releases',id+'-'+identity+'.json');
    expect(fs.statSync(file).mode&0o777).toBe(0o600);
    expect(fs.readFileSync(file,'utf8')).not.toContain('正文');
    fs.writeFileSync(file,'partial');
    expect(()=>readReceipt(id,identity)).toThrow();
    expect(()=>reserveReceipt(meta)).toThrow();
  });
  it('不接受登录地址、重定向、查询参数或其他平台的链接',()=>{
    for(const unsafe of [url+'?token=abc','https://creator.xiaohongshu.com/login',url.replace('.com','.com.evil'),'javascript:alert(1)'])
      expect(validWorkUrl(id,unsafe)).toBe(false);
    expect(validWorkUrl('xhs',url)).toBe(false);
    expect(validWorkUrl('channels','https://weixin.qq.com/sph/Example9')).toBe(true);
  });
});
describe('成片入口和直接发布边界',()=>{
  const ff=(...args:string[])=>execFileSync('ffmpeg',['-v','error','-nostdin','-n',...args]);
  const movie=path.join(dir,'山间小路.mp4');
  it('用流内容识别同一条片，跨路径和容器元数据查重，音轨变化独立处理',()=>{
    ff('-f','lavfi','-i','testsrc2=duration=1:size=192x128:rate=10','-c:v','libx264',movie);
    const other=path.join(dir,'copy.mp4'),audio=path.join(dir,'new.mp4');
    ff('-i',movie,'-c','copy','-metadata','title=other','-movflags','+faststart',other);
    ff('-i',movie,'-f','lavfi','-i','anullsrc=d=1','-c:v','copy','-c:a','aac',audio);
    expect(identifyVideo(movie)).toEqual(identifyVideo(other));
    expect(identifyVideo(movie).identity).not.toBe(identifyVideo(audio).identity);
  });
  it('普通文件名不冒充作品标题，文案遵守各平台限制',()=>{
    expect(()=>clipCopy('final',{},defaultVideoChannels,10)).toThrow();
    const {platforms}=clipCopy('final',{title:'山间小路',body:'路边的树',tags:['雪','树','风','凉','薄雾','春天']},defaultVideoChannels,10);
    expect(platforms.douyin.topics.length).toBe(5);
    expect(platforms.channels.shortTitle.length).toBeGreaterThanOrEqual(6);
    expect(Object.keys(platforms)).toEqual(defaultVideoChannels);
  });
  it('标准包自动抽帧和封面，预览和定时稿不转为直接发布',async()=>{
    const bundleDir=prepareClip(movie,{body:'在山里走一段路'},true);
    const config=path.join(bundleDir,'publish.json');
    const b=JSON.parse(fs.readFileSync(config,'utf8'));
    expect(Object.keys(b.covers).sort()).toEqual(['3x4','4x3']);
    expect(b.aiGenerated).toBe(true);
    expect(prepareClip(movie,{body:'在山里走一段路'},true)).toBe(bundleDir);
    for(const flags of [{force:true},{checkNetwork:false},{platforms:['gzh']},{mergeRetry:true}]) {
      await expect(startMaitianAutoFill({bundleDir,action:'publish',...flags})).rejects.toThrow();
    }
    const changed=structuredClone(b);
    changed.platforms.xhs.body='另一篇手动改过的稿子';
    fs.writeFileSync(config,JSON.stringify(changed));
    expect(()=>prepareClip(movie,{body:'在山里走一段路'},true)).toThrow(/之前的预览已被修改/);
    expect(JSON.parse(fs.readFileSync(config,'utf8')).platforms.xhs.body).toBe('另一篇手动改过的稿子');
    fs.writeFileSync(config,JSON.stringify({...b,schedule:'2030-01-01'}));
    await expect(startMaitianAutoFill({bundleDir,action:'publish'})).rejects.toThrow(/定时/);
  });
});
