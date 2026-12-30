#!/usr/bin/env node
// Both Gemini and the legacy worker command use the original workbench's
// lock, progress ledger, network and redaction checks. No extra service.
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';

const common = ['xhs', 'douyin', 'channels', 'gzh', 'bilibili', 'x'];
const send = event => process.stdout.write(JSON.stringify(event) + '\n');

export async function handoff(args, legacy = false) {
  const port = process.env.PORT || '3001';
  if (!/^\d{2,5}$/.test(port) || Number(port) > 65535) throw new Error('工作台端口无效');
  const home = `http://127.0.0.1:${port}`;
  const statusOnly = args.includes('--status'), detached = args.includes('--start');
  const retry = args.includes('--retry'), preview = args.includes('--preview');
  const publish=args.includes('--publish'), verify=args.includes('--verify');
  const direct=publish||verify, ai=args.includes('--ai'), project=args.includes('--project');
  const option = key=>args.find(x=>x.startsWith('--'+key+'='))?.slice(key.length+3);
  const copy=option('copy'), cover=option('cover');
  const flags = args.filter(arg => arg.startsWith('--'));
  const [source, selection, ...extra] = args.filter(arg => !arg.startsWith('--'));
  const video=/\.(mp4|mov|mkv|webm)$/i.test(source||'');
  if (extra.length || flags.some(f => !['--help','--status','--start','--retry','--preview','--publish','--verify','--project','--ai'].includes(f) && !/^--(copy|cover)=.+/.test(f)) ||
      (legacy && (direct||project||ai||video||copy||cover)) || (publish&&verify) || (direct && (preview||retry||statusOnly)) ||
      (publish&&!source) || (verify&&(project||ai||video)) || (ai&&!publish&&!(video&&preview)) ||
      ((copy||cover)&&!video) || (video&&(project||(!publish&&!preview))) || (project&&(!source||retry||statusOnly)) ||
      (preview && (retry || detached || statusOnly)) || (statusOnly && (retry || detached)) ||
      (selection !== undefined && !selection.trim())) {
    throw new Error('参数无效，未开始上传。使用 --help 查看用法。');
  }
  if (args.includes('--help') || (!source && !statusOnly && !retry && !verify)) {
    console.log('node scripts/maitian.mjs <工程包目录或 ID> [xhs,douyin,channels,gzh,bilibili,x] [--preview | --start]\nnode scripts/maitian.mjs <工程包或视频路径> [bilibili,xhs,douyin,channels] --publish [--ai] [--copy=文案.json] [--cover=主图.jpg]\nnode scripts/maitian.mjs <项目ID> --project --publish\nnode scripts/maitian.mjs [工程包] --verify\nnode scripts/maitian.mjs --status | --retry');
    return;
  }
  let token;
  async function api(route, body) {
    const r = await fetch(home + '/api/' + route, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(route.endsWith('/export')?660000:18000),
      headers: body ? { 'content-type': 'application/json', 'x-workbench-token': token } : {},
      body: body ? JSON.stringify(body) : undefined,
    }).catch(() => { throw new Error('本地工作台未响应，请在原页查看进度，避免重复提交'); });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `本机服务返回 ${r.status}`);
    return data;
  }
  const auth = await api('auth/token');
  if (auth.redactionGateway !== 1 || auth.maitianFlow !== 2 || !auth.token) {
    throw new Error('本机工作台服务与前端版本不一致，请在原项目执行 npm run deploy:local');
  }
  if (direct && auth.maitianRelease!==1) throw Error('本地工作台尚未加载发布与核验功能');
  token = auth.token;
  let bundleDir = source?.includes('/') ? path.resolve(source) : source;
  const ids = selection ? (selection.trim().startsWith('[') ? JSON.parse(selection) : selection.split(',').map(s => s.trim())) : undefined;
  if (ids && (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string'))) throw new Error('请指定有效平台');
  const last = (await api('maitian/publish/job')).job;
  const report = state => ({
    id: state.id, name: state.name, status: state.status, progress: state.progress,
    tabId: state.tabId, stage: state.stage, sent: state.sent, completedCovers: state.completedCovers,
    receipt:state.receipt, lastCheckFailed:state.lastCheckFailed, attention: state.attention, logs: state.logs.slice(-2),
  });
  if (statusOnly) {
    send({ type: 'status', action:last?.action, network:last?.network, running: Boolean(last?.running), jobId: last?.jobId, states: last?.states.map(report) || [] });
    return;
  }
  const defaults=['bilibili','xhs','douyin','channels'];
  let platforms = ids || (direct || video || project ? defaults : legacy ? undefined : common);
  if (direct && (!Array.isArray(platforms) || platforms.some(id=>![...defaults,'x'].includes(id)))) {
    throw Error('指定的平台不支持视频直发，请检查平台名称');
  }
  if (video) {
    const meta=copy ? JSON.parse(fs.readFileSync(copy,'utf8')) : {};
    const local=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
    const actual=path.resolve(source), chosenCover=cover && path.resolve(cover);
    const { tsImport }=await import('tsx/esm/api');
    const {prepareClip}=await tsImport('../server/services/maitianClip.ts',import.meta.url);
    const cwd=process.cwd();
    try {
      process.chdir(local);
      bundleDir=prepareClip(actual,meta,ai,platforms,chosenCover);
    } finally {process.chdir(cwd);}
  }
  if (project) {
    const data=await api('maitian/bundles/export',{projectId:source,platforms});
    bundleDir=data.bundleDir;
  }
  if (verify && !source) {
    if (!last || last.running) throw Error('当前没有可以单独核验的已结束任务');
    bundleDir=last.bundleDir;
    platforms=last.states.filter(s=>s.receipt).map(s=>s.id);
    if (!platforms.length) throw Error('上次任务没有提交记录，未启动投稿');
  }
  if (preview) {
    const data = await api('maitian/bundles/validate', { bundleDir });
    send({ type: 'preview', bundleDir, ...data.validation });
    if (!data.validation?.valid) process.exitCode = 2;
    return;
  }

  if (retry) {
    if (!last || last.running || (bundleDir && bundleDir !== last.bundleDir && bundleDir !== path.basename(last.bundleDir))) {
      throw new Error('没有匹配的已结束任务，请先查看 --status');
    }
    bundleDir = last.bundleDir;
    platforms = last.states.filter(s => (!ids || ids.includes(s.id)) &&
      ['未登录','异常','上传超时','已停止','页面超时','封面待补','连接中断','网络待确认'].includes(s.status) &&
      (!s.sent || s.formDone)).map(s => s.id);
    if (!platforms.length) { send({ type: 'done', message: '没有需要安全重试的平台，已保留原页' }); return; }
  }
  let expectedVersion;
  if (direct) {
    const bundles=await api('maitian/bundles');
    const bundle=bundles.find(b=>b.bundleDir===bundleDir||path.basename(b.bundleDir)===bundleDir);
    if (!bundle?.updatedAt) throw Error('请检查所选工程包和版本');
    bundleDir=bundle.bundleDir;
    expectedVersion=bundle.updatedAt;
    if (verify && source && !ids) {
      // A named bundle can be an X-only or single-platform handoff.
      // Recheck only the sites with past receipts for that bundle.
      const {receipts}=await api('maitian/publish/receipts',{bundleDir});
      const attached=last?.bundleDir===bundleDir ? last.states.filter(s=>s.receipt) : [];
      platforms=[...new Set([...receipts,...attached].map(s=>s.id))].filter(id=>[...defaults,'x'].includes(id));
      if (!platforms.length) throw Error('本工程包暂无提交记录，未打开投稿页');
    }
  }
  const started = direct ? await api('maitian/publish/release',{
    action:verify?'verify':'publish',bundleDir,platforms,expectedVersion,ai,
  }) : await api('maitian/publish/autofill', {
    bundleDir, platforms, mergeRetry: retry, previousJobId: retry ? last.jobId : undefined,
    cdpPort: legacy && process.env.CDP_PORT ? Number(process.env.CDP_PORT) : undefined,
  });
  let job = started.job;
  const jobId = job.jobId;
  send({ type: 'started', jobId, action:job.action, platforms: job.states.map(s => s.id), reused: Boolean(job.reused), url: home + '/#maitian' });
  if (detached) return;
  const seen = new Map();
  while (true) {
    if (!job || job.jobId !== jobId) throw new Error('工作台已切换任务，请在原页面查看结果');
    for (const s of job.states) {
      const view = report(s), key = JSON.stringify(view);
      if (seen.get(s.id) !== key) send({ type: 'state', state: view });
      seen.set(s.id, key);
    }
    if (!job.running) break;
    await wait(800);
    job = (await api('maitian/publish/job')).job;
  }
  const selected = platforms?.map(id => ({ xiaohongshu: 'xhs', twitter: 'x', yt: 'youtube', wechat: 'gzh', mp: 'gzh' }[id] || id));
  const targets=job.states.filter(s=>!selected||selected.includes(s.id));
  const unresolved=targets.filter(s=>direct ? s.lastCheckFailed || !['审核中','已发布'].includes(s.status) : !['待你检查','需补充','审核中','已发布'].includes(s.status)).map(s=>s.id);
  const receipts=targets.filter(s=>s.receipt).map(s=>({id:s.id,...s.receipt}));
  send({ type:'done',jobId,unresolved,network:job.network,receipts,
    published:direct && targets.length>0 && targets.every(s=>s.status==='已发布' && !s.lastCheckFailed),error:job.error });
  if (unresolved.length || job.error) process.exitCode = 2;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  handoff(process.argv.slice(2)).catch(e => { send({ type: 'fatal', error: e.message }); process.exitCode = 1; });
}
