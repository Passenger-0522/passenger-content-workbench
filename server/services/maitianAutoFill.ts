import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { fork, type ChildProcess } from 'node:child_process';
import { getDataDir } from '../db.js';
import { bundleConfig, bundleDirectory, bundleVersion } from './redaction/bundle.js';
import { PrivacyError } from './redaction-gateway.js';
import { activateCdpTab, assertMaitianProfile, launchMaitianChrome, listCdpTargets, normalizeCdpPort } from './maitianRunner.js';
import { groupTargets, planTarget, requestedPlatforms, type Target } from './maitianPlan.js';
import { articleAssets } from './maitianArticle.js';
import { runArticle } from './maitianWeChat.js';
import { officialAccount,prepareWechatAuthorization,WechatPause,pause } from './maitianWeChatApi.js';
import { wechatPortal } from './maitianWeChatPortal.js';
import { isIllustrated } from '../../src/maitianArticle.js';
import { syncOnUse } from './maitianRepo.js';
import { DomesticRoute } from './maitianNetwork.js';
import { draftKey, preferredOwner, hasReleaseHistory, publicReceipt, readReceipt, recordOutcome, recordManualResult, reserveReceipt } from './maitianReceipts.js';
import { prepareIdentity, prepareSnapshot, removeSnapshot } from './maitianPrepare.js';
import { defaultVideoChannels, directChannels, hasReceipt, receiptLabels, type MaitianAction, type ArticleMode, channels, domestic, finished, names, retryable, type AutoFillJobSnapshot, type AutoFillPlatformState, type Channel } from '../../src/maitian.js';
import { acceptsPage } from './maitianOrigins.mjs';

export type { AutoFillJobSnapshot, AutoFillPlatformState, AutoFillLogEntry } from '../../src/maitian.js';

type Job = AutoFillJobSnapshot;
type State = AutoFillPlatformState;
type Run = {
  job: Job; signal: AbortController; targets: Target[]; snapshots: string[]; child?: ChildProcess; route?:DomesticRoute; closing?:Promise<void>;
  manualCheck?:boolean;
  drafts: Map<Channel,string>; authorized: Set<Channel>; ready:Map<Channel,number>;
};
let active: Run | undefined;
let history: Job[] = [];
let ledger = '';
const isCurrent = (run: Run) => active === run && !run.signal.signal.aborted;
const terminal = (s: State) => finished(s.status) || retryable(s.status) || s.status === '素材待补';
function note(s: State, status: string, msg: string, kind: 'info' | 'err' = 'err') {
  s.status = status;
  s.logs = [...s.logs.slice(-11), { kind, msg, ts: Date.now() }];
  delete s.progress;
}

// Local, private progress ledger. No cookies, article bodies, URLs, account
// identifiers, proxy settings or free-form platform logs are persisted.
function loadHistory() {
  const file = path.join(getDataDir(), 'maitian-progress.json');
  if (ledger === file) return;
  ledger = file;
  history = [];
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024) return;
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const row of saved.slice(0, 24)) {
      const bundleDir = bundleDirectory(row.bundle);
      if (!fs.existsSync(bundleDir) || !Array.isArray(row.states)) continue;
      let name=path.basename(bundleDir);
      try {name=String(bundleConfig(bundleDir)?.name||name).slice(0,180);} catch {}
      const states: State[] = row.states.filter((s: State) => channels.includes(s.id)).map((s: State) => {
        const restored = { ...s, logs: [], name: names[s.id] };
        if (s.identity && directChannels.includes(s.id) && row.articleMode!=='draft') {
          const r = readReceipt(s.id,s.identity);
          if (r && (s.id!=='gzh'||r.bundle===row.bundle)) {
            restored.receipt = publicReceipt(r);
            if (row.action==='verify' && (!r.checkedAt || Date.parse(r.checkedAt)<Date.parse(row.startedAt))) restored.lastCheckFailed=true;
            restored.status = receiptLabels[r.status];
            restored.stage = 'verify';
          }
        }
        if (!terminal(restored)) note(restored, s.sent ? '需核对' : '已停止', '服务曾重启，请先检查原页面。');
        return restored;
      });
      history.push({ action:row.action || 'fill', articleMode:row.articleMode, ai:row.ai, network:row.network, jobId: row.jobId, startedAt: row.startedAt, finishedAt: row.finishedAt,
        bundleDir, cdpPort: normalizeCdpPort(row.cdpPort), name, states, running:false });
    }
  } catch { /* First run or an incomplete local history. */ }
}

function persist() {
  if (!ledger) return;
  const data = history.slice(0, 24).map(job => ({
    action:job.action, articleMode:job.articleMode, ai:job.ai, network:job.network && {status:job.network.status, split:job.network.split, probes:job.network.probes, renewed:job.network.renewed},
    jobId: job.jobId, startedAt: job.startedAt, finishedAt: job.finishedAt, cdpPort: job.cdpPort,
    bundle: path.basename(job.bundleDir),
    states: job.states.map(({ id, identity, ai, lastCheckFailed, status, tabId, stage, sent, uploaded, formDone, completedCovers, fingerprint, videoStamp }) =>
      ({ id, identity, ai, lastCheckFailed, status, tabId, stage, sent, uploaded, formDone, completedCovers, fingerprint, videoStamp })),
  }));
  const tmp = ledger + '.' + randomUUID();
  try {
    fs.writeFileSync(tmp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, ledger);
  } catch {
    try { fs.unlinkSync(tmp); } catch {}
    if (active) active.job.error = '进度暂时无法写入磁盘，请保留当前窗口。';
  }
}

export function getMaitianAutoFillJob(): Job | null {
  loadHistory();
  return active?.job || history[0] || null;
}

function finalize(run:Run,msg?:string) {
  if (!run.closing) run.closing = (async()=>{
    try { await run.route?.finish(); }
    catch { run.job.error = '未能确认分流恢复，请检查 Clash 模式。'; }
    const manual=run.job.states.find(s=>s.id==='xhs'&&s.status==='待你发布'&&s.tabId);
    if (manual && run.job.action==='publish' && isCurrent(run)) {
      // Leave the original editor in view. Never create or navigate a tab here.
      await focusMaitianAutoFillTab(manual.tabId,run.job.cdpPort).catch(()=>false);
    }
    finishJob(run,msg);
  })();
  return run.closing;
}

export async function stopForShutdown() {
  const run = active;
  if (!run) return;
  stopMaitianAutoFill();
  if (run.child && !run.closing) await new Promise<void>(done => {
    const timer=setTimeout(done,2000);
    run.child.once('close',()=>{clearTimeout(timer);done();});
  });
  await finalize(run);
}

function finishJob(run: Run, msg?: string) {
  for (const dir of run.snapshots.splice(0)) {
    try { removeSnapshot(dir); } catch { /* Don't let a cleanup failure strand the job. */ }
  }
  if (active !== run) return;
  const job = run.job;
  if (msg && !run.signal.signal.aborted) job.error = msg;
  job.running = false;
  job.finishedAt = new Date().toISOString();
  // Absence of an explicit terminal result is never evidence of success.
  for (const state of job.states) {
    // A killed worker may not have received the acknowledgement. The disk
    // reservation always wins over a visual state or a retry request.
    if (state.identity && directChannels.includes(state.id) && job.articleMode!=='draft') {
      try {
        const r = readReceipt(state.id,state.identity);
        if (r && (state.id!=='gzh'||r.draft===run.drafts.get('gzh'))) {
          state.receipt = publicReceipt(r);
          if (job.action==='verify' && (!r.checkedAt || Date.parse(r.checkedAt)<Date.parse(job.startedAt))) state.lastCheckFailed=true;
          if (!hasReceipt(state.status) && !['网络待确认','需要本人确认','未登录','需核对','连接中断'].includes(state.status) && !r.url)
            note(state,receiptLabels[r.status],'仅可核验已有提交，请勿重新上传。','info');
          else if (!terminal(state)) state.status = receiptLabels[r.status];
          if (hasReceipt(state.status)) state.stage = 'verify';
        }
      } catch { note(state,'需核对','无法读取本机回执，禁止自动重发。'); }
    }
    if (terminal(state)) continue;
    if (run.signal.signal.aborted) note(state, '已停止', '已停止后续操作，平台页面保留。', 'info');
    else note(state, state.sent ? '需核对' : '异常', msg || '没有收到填表完成回执，请检查这个页面。');
  }
  active = undefined;
  persist();
  if (job.action==='publish' || job.action==='fill') void syncOnUse(()=>Boolean(active));
}

export function stopMaitianAutoFill(jobId?: string): { stopped: boolean; job: Job | null } {
  if (!active || (jobId && jobId !== active.job.jobId)) return { stopped: false, job: getMaitianAutoFillJob() };
  const run = active;
  run.signal.abort();
  if (run.child) {
    const child = run.child;
    child.kill('SIGTERM');
    setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 1500).unref();
  } else finalize(run);
  return { stopped: true, job: run.job };
}

export async function focusMaitianAutoFillTab(tabId: string, cdpPort?: number): Promise<boolean> {
  const job = getMaitianAutoFillJob();
  const st = job?.states.find(s => s.tabId === tabId);
  if (!st || (cdpPort && cdpPort !== job.cdpPort)) return false;
  await assertMaitianProfile(job.cdpPort);
  const tab = (await listCdpTargets(job.cdpPort)).find(p => p.type === 'page' && p.id === tabId);
  if (!tab || !acceptsPage(st.id, tab.url, true)) return false;
  return activateCdpTab(job.cdpPort, tabId);
}

// The browser can't manufacture a posting ticket. A job must be explicitly
// authorized, current, on the original media, and have a durable reservation.
async function releaseMessage(run: Run, child: ChildProcess, msg: any) {
  const reply = (fields:any) => {
    if (child.connected) child.send({type:'releaseReply', requestId:msg.requestId,...fields},()=>{});
  };
  const {job}=run;
  const target=run.targets.find(t=>t.id===msg.id);
  const s=job.states.find(s=>s.id===msg.id);
  const draft=run.drafts.get(msg.id);
  if (msg.id==='gzh' || !target?.direct || !s?.identity || !draft || !isCurrent(run) || child !== run.child) return reply({ok:false});
  const id=s.id, identity=s.identity;
  // Old clients can request a four-site publish. Only an explicit,
  // read-only follow-up can report a new manual XHS result.
  if (id==='xhs' && (msg.op!=='record' || !target.reconcile)) return reply({ok:false});
  try {
    if (msg.op==='record') {
      if (!run.authorized.has(id) && !target.reconcile) return reply({ok:false});
      const row = id==='xhs' && run.manualCheck && job.action==='verify'
        ? recordManualResult({identity,draft,job:job.jobId,bundle:path.basename(job.bundleDir),ai:s.ai},msg.outcome)
        : recordOutcome(id,identity,draft,msg.outcome);
      s.receipt=publicReceipt(row);
      s.lastCheckFailed=msg.outcome.status==='uncertain';
      persist();
      return reply({ok:true, receipt:s.receipt, label:receiptLabels[row.status]});
    }
    if (job.action!=='publish' || target.reconcile || run.authorized.has(id) || !s.uploaded || !s.formDone ||
        !s.sent || !s.tabId || !['route','reserve'].includes(msg.op)) return reply({ok:false});
    const now=Date.now();
    if (msg.op==='reserve' && now-(run.ready.get(id)||0)>45000) return reply({ok:false,reason:'发布检查已过期，请在原页复核'});
    if (domestic(id) && !(await run.route?.forPlatform(id,msg.op==='route'))) {
      return reply({ok:false,status:'网络待确认',reason:'提交前未能再次核实国内分流，已保留原稿'});
    }
    await assertMaitianProfile(job.cdpPort);
    if (!isCurrent(run) || run.authorized.has(id) || run.closing) return reply({ok:false});
    if (msg.op==='route') { run.ready.set(id,Date.now()); return reply({ok:true}); }
    const latest=bundleConfig(job.bundleDir);
    if (latest.schedule || planTarget(job.bundleDir,latest,id,true).fingerprint !== s.fingerprint ||
        draftKey(latest.platforms[id]) !== draft || readReceipt(id,identity)) {
      return reply({ok:false,reason:'原稿或回执已变更，已阻止重复提交'});
    }
    const row=reserveReceipt({id,identity,draft,job:job.jobId,bundle:path.basename(job.bundleDir),ai:s.ai});
    run.authorized.add(id);
    s.receipt=publicReceipt(row);
    persist();
    reply({ok:true,receipt:s.receipt});
  } catch {
    reply({ok:false,reason:'未能安全保存或核实回执，已阻止再次提交'});
  }
}

async function reconcileTargets(run:Run, group:Target[]) {
  const {job}=run;
  if(group.length===1 && group[0].id==='gzh' && group[0].direct){
    const t=group[0],s=job.states.find(v=>v.id==='gzh');
    const row=readReceipt('gzh',s.identity);
    if(row){
      if(job.articleMode==='draft'&&row.status==='published'&&row.draft!==run.drafts.get('gzh'))return group;
      if(row.draft!==run.drafts.get('gzh')||job.articleMode==='draft'){
        s.lastCheckFailed=true;
        note(s,'需核对','同一成片已有图文发表记录，未另存或提交。');
        return [];
      }
      s.receipt=publicReceipt(row);s.stage='verify';
      if(job.action!=='verify'&&['published','rejected'].includes(row.status)){
        note(s,receiptLabels[row.status],'复用同一成片的图文回执，未重复发表。','info');
        return [];
      }
      t.reconcile=true;
    }else if(job.action==='verify'){
      note(s,'需核对','尚无公众号提交记录，未上传或发表。');
      return [];
    }
    return group;
  }
  if (!group[0].video || (!group.some(t=>t.direct) && !hasReleaseHistory())) return group;
  const matches = group.filter(t=>directChannels.includes(t.id));
  if (!matches.length) return group;
  const info = await prepareIdentity(job.bundleDir,matches,run.signal.signal);
  const remaining:Target[] = [];
  for (const t of group) {
    if (!matches.includes(t)) {remaining.push(t);continue;}
    const s=job.states.find(s=>s.id===t.id);
    Object.assign(t,info);
    s.identity=info.identity;
    try {
      const row=readReceipt(t.id,s.identity);
      if (row) {
        s.receipt=publicReceipt(row);
        s.stage='verify';
        if (job.action==='verify' && row.draft!==run.drafts.get(t.id)) s.lastCheckFailed=true;
        if (!t.direct || row.draft!==run.drafts.get(t.id) || (job.action!=='verify' && ['published','rejected'].includes(row.status))) {
          note(s,receiptLabels[row.status],row.draft===run.drafts.get(t.id)?
            '找到相同成片的发布回执，未重复上传。':'同一成片已有其他文案的发布记录，已保留原作品。','info');
          continue;
        }
        t.reconcile=true;
        s.tabId=null;
        note(s,'准备核验','只核对作品管理页，不上传或提交。','info');
      } else {
        const handoff=t.id==='xhs' && history.find(j=>j!==job && j.cdpPort===job.cdpPort &&
          j.states.some(v=>v.id==='xhs' && v.identity===s.identity && v.status==='待你发布' && !v.receipt));
        if (handoff) {
          const ready=handoff.states.find(v=>v.id==='xhs')!;
          if (ready.fingerprint!==t.fingerprint || handoff.bundleDir!==job.bundleDir) {
            note(s,'需核对','同一成片已留在小红书编辑页，版本有变化，未重复上传。');
            continue;
          }
          Object.assign(s,{tabId:ready.tabId,ai:ready.ai,formDone:true,sent:true,uploaded:true,completedCovers:ready.completedCovers,stage:'review'});
          if(job.action!=='verify'){
            note(s,'待你发布','已保留小红书原页。请本人手动发布，发过后只核验。','info');
            continue;
          }
          run.manualCheck=true;
          t.reconcile=true;
          s.stage='verify';
          note(s,'准备核验','只核对小红书笔记管理页，不操作编辑器。','info');
        } else if (job.action==='verify') {
          note(s,'需核对','没有这条成片的提交记录，未打开投稿页。');
          continue;
        }
      }
      remaining.push(t);
    } catch { note(s,'需核对','本地回执异常，已阻止重复提交。'); }
  }
  persist();
  return remaining;
}

function startWorker(run: Run) {
  const loader = pathToFileURL(path.resolve('extensions/maitian-publisher/tools/adapter-loader.mjs')).href;
  const child = fork(path.resolve('server/services/maitianAutoFillWorker.mjs'), [], {
    execArgv: ['--import', loader],
    env: { CDP_PORT: String(run.job.cdpPort), PATH: process.env.PATH, LANG: process.env.LANG },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  run.child = child;
  const confirmed = new Set<string>();
  let failure = '';
  child.on('message', (msg: any) => {
    if (!isCurrent(run)) return;
    if (msg?.type === 'release') {
      void releaseMessage(run,child,msg);
      return;
    }
    if (msg?.type === 'stalled' && run.route && run.targets.some(t => t.id === msg.id && domestic(t.id))) {
      void run.route.repair(msg.id).catch(()=>false);
      return;
    }
    if (msg?.type === 'fatal') { failure = '浏览器连接中断，请核对原页面。'; return; }
    const next: State & {owner?:string} = msg?.state;
    if (msg?.type !== 'state' || !next || (next.id==='gzh' && run.job.action!=='fill') || !run.targets.some(t => t.id === next.id) || confirmed.has(next.id)) return;
    const target = run.job.states.find(s => s.id === next.id);
    if (!target || !Array.isArray(next.logs) || !next.status) return;
    const key = (s: State) => JSON.stringify([s.status, s.stage, s.sent, s.uploaded, s.formDone, s.completedCovers, s.tabId]);
    const old = key(target);
    const {owner:ignored, receipt:ignoredReceipt, ...rest} = next;
    Object.assign(target, rest, { name: names[target.id], fingerprint: target.fingerprint, identity:target.identity, ai:target.ai });
    if (hasReceipt(next.status)) {
      if (!target.receipt || receiptLabels[target.receipt.status] !== next.status) note(target,'需核对','平台状态与本地回执不一致。');
    }
    if (terminal(target)) confirmed.add(next.id);
    if (key(target) !== old) persist();
  });
  child.on('error', () => { failure = '无法连接麦田填表进程。'; });
  child.once('close', code => finalize(run, failure || (code !== 0 ? '麦田填表进程中断，请核对原页面。' : undefined)));
  return child;
}

async function handleArticle(run:Run,dir:string,s:State){
  const {job,signal:{signal}}=run;
  const guard=async(final=false)=>{
    signal.throwIfAborted();
    if(!isCurrent(run)||run.closing)pause('任务已经结束。');
    if(!run.route||!await run.route.forPlatform('gzh',final))pause('无法确认公众号线路，保留已有微信草稿。','网络待确认');
    if(!isCurrent(run)||run.closing)pause('任务已经结束。');
    const current=bundleConfig(job.bundleDir);
    if(planTarget(job.bundleDir,current,'gzh',true).fingerprint!==s.fingerprint||
        (job.action==='publish' && current.schedule))pause('文章、配图或发布设置已变化，已停止。');
  };
  const progress=(status:string,msg:string,tab?:string)=>{
    if(!isCurrent(run)||run.closing)return;
    if(tab)s.tabId=tab;
    if(status==='图文已核对'){
      s.uploaded=true;s.formDone=true;s.completedCovers=['235x100','1x1'];
    }
    if(status==='提交中')s.sent=true;
    s.stage=status==='等你验证'?'login':status==='核验中'?'verify':status==='提交中'?'submit':s.formDone?'review':'upload';
    note(s,status,msg,'info');persist();
  };
  try{
    const edition=articleAssets(dir,bundleConfig(dir),true);
    if(edition.digest!==run.drafts.get('gzh')||edition.article.sourceKey!==s.identity)pause('原微信图文已变化，未继续。');
    const account=officialAccount(signal,()=>guard(false));
    const portal=wechatPortal(job.cdpPort,signal,progress,guard);
    const result=await runArticle({edition,account,portal,guard,signal,progress,
      mode:job.action==='verify'?'verify':job.articleMode,job:job.jobId,bundle:path.basename(job.bundleDir)});
    if(!isCurrent(run)||run.closing)return;
    if(result.draft){
      progress('草稿已核对','微信草稿箱已回读，未发表，不群发。');
    }else if(result.row){
      s.receipt=publicReceipt(result.row);s.stage='verify';s.lastCheckFailed=!!result.failedCheck;
      const status=result.row.status;
      note(s,receiptLabels[status],result.failedCheck?'未核实公开文章，只能查询原提交。':
        status==='published'?'已核对公开链接、文章标题、完整正文和配图顺序。':
        status==='rejected'?'微信未通过或已撤下文章，请核对发表记录。':'微信仍在处理，暂未确认公开。',result.failedCheck||status==='rejected'?'err':'info');
    }
  }catch(e){
    if(!isCurrent(run)||run.closing)return;
    s.lastCheckFailed=true;
    note(s,e instanceof WechatPause?e.status:'需核对',e instanceof WechatPause?e.message:'无法安全核对公众号原稿或发表记录，已停止。');
  }
  persist();
}

async function execute(run: Run, checkNetwork: boolean) {
  const { job } = run;
  const state = (target: Target) => job.states.find(s => s.id === target.id)!;
  const sendBatch = (dir: string, targets: Target[]) => {
    if (!targets.length || !isCurrent(run)) return;
    const worker = run.child || startWorker(run);
    worker.send({ type: 'batch', dir, states: targets.map(target => ({
      id: target.id, direct: !!target.direct, reconcile: !!target.reconcile,
      manualCheck: target.id==='xhs' && run.manualCheck===true,
      receipt: state(target).receipt, duration:target.duration, owner: target.direct && !target.reconcile ? preferredOwner(target.id) : undefined, ai:state(target).ai,
      tabId: state(target).tabId, sent: state(target).sent,
      uploaded: state(target).uploaded, formDone: state(target).formDone,
      completedCovers: state(target).completedCovers, coverOnly: !!target.coverOnly, inspectOnly: !!target.inspectOnly,
    })) });
  };
  let launched = false;
  let check: Promise<boolean> | undefined;
  const waiting: Promise<void>[] = [];
  async function checkRoute() {
    if (!checkNetwork) return true;
    if(run.targets.some(t=>t.id==='gzh'&&t.direct)){
      // Before any platform changes the shared route, authorize this job
      // without sending article data. No account information enters the job.
      await prepareWechatAuthorization(run.signal.signal);
      if(!isCurrent(run))return false;
    }
    run.route = new DomesticRoute(job,run.targets.filter(t=>domestic(t.id)).map(t=>t.id),run.signal.signal);
    return run.route.check();
  }
  // Process the short cut first. While the next cut is being verified, the
  // first can already be uploading. A QR prompt is local to its own tab.
  const queue = groupTargets(run.targets);
  while (queue.length) {
    let group = queue.shift()!;
    if (!isCurrent(run)) return;
    if (group.every(t => domestic(t.id)) && ['other', 'unknown'].includes(job.network?.status)) {
      for (const target of group) note(state(target), '网络待确认', '未确认大陆出口，已暂停该平台的素材处理。');
      continue;
    }
    for (const target of group) note(state(target), '检查素材', target.inspectOnly ? '只回读原页面，不重新填表或上传。' : target.coverOnly ? '只复核封面，保留已传视频。' : '检查文案、封面和本次需要的成片。', 'info');
    let dir: string;
    try {
      group = await reconcileTargets(run,group);
      if (!group.length) continue;
      if (!isCurrent(run)) return;
      dir = await prepareSnapshot(job.bundleDir, group, run.signal.signal);
    } catch (error) {
      if (!isCurrent(run)) return;
      const failed = group.filter(t => (error as any)?.blockedCovers?.includes(t.id));
      if (failed.length && failed.length < group.length) {
        // Strictly smaller set. Check the complete source text again and
        // build a fresh private snapshot containing no rejected images.
        queue.unshift(group.filter(t => !failed.includes(t)));
      }
      const detail = error instanceof PrivacyError ? error.message : '素材准备失败，请检查原文件。';
      for (const target of failed.length ? failed : group) note(state(target), '素材待补', failed.length ? '请核对封面。' + detail : detail);
      persist();
      continue;
    }
    if (!isCurrent(run)) { removeSnapshot(dir); return; }
    run.snapshots.push(dir);
    if (!launched) {
      const runtime = await launchMaitianChrome({ cdpPort: job.cdpPort, openLoginTabs: false });
      if (!isCurrent(run)) return;
      if (!runtime.cdpRunning) throw new Error('麦田专用 Chrome 未就绪，请检查浏览器。');
      launched = true;
      if (run.targets.some(t => domestic(t.id))) check = checkRoute();
    }
    sendBatch(dir, group.filter(t => !domestic(t.id)));
    const local = group.filter(t => domestic(t.id));
    if (local.length) {
      for (const target of local) note(state(target), '检查线路', '检查专用 Chrome 的国内出口。', 'info');
      waiting.push(check.then(async ok => {
        if (!isCurrent(run)) return;
        if (ok) {
          const allowed=local.filter(t=>!run.route || run.route.allows(t.id));
          for(const t of local) if (!allowed.includes(t)) note(state(t),'网络待确认','当前平台的创作或上传线路仍在走代理，其他平台继续。');
          sendBatch(dir,allowed.filter(t=>!t.direct||t.id!=='gzh'));
          const article=allowed.find(t=>t.id==='gzh'&&t.direct);
          if(article)await handleArticle(run,dir,state(article));
        }
        else for (const target of local) note(state(target), '网络待确认', job.network?.status === 'other'
          ? '检测站返回非大陆出口。请检查 VPN 分流后重试。' : '未能确认国内出口，请检查线路后重试。');
      }));
    }
  }
  await Promise.all(waiting);
  if (!isCurrent(run)) return;
  if (run.child) run.child.send({ type: 'finish' });
  else finalize(run);
}

export async function startMaitianAutoFill(options: {
  bundleDir: string; platforms?: string[]; cdpPort?: number; mergeRetry?: boolean;
  action?:MaitianAction; articleMode?:ArticleMode; ai?:boolean; force?: boolean; previousJobId?: string; checkNetwork?: boolean; expectedVersion?: string;
}): Promise<Job> {
  loadHistory();
  const dir = bundleDirectory(options.bundleDir);
  const config = bundleConfig(dir);
  const action=options.action || 'fill';
  const direct=action==='publish' || action==='verify';
  const ids = requestedPlatforms(config, options.platforms || (direct ? defaultVideoChannels : undefined));
  const articleMode=options.articleMode;
  const wantsArticle=ids.includes('gzh') && action==='publish';
  if((wantsArticle && (!['draft','publish'].includes(articleMode)||!isIllustrated(config.articleDraft)||!options.expectedVersion))||
     (!wantsArticle&&articleMode!==undefined)||(articleMode==='draft'&&ids.length!==1))
    throw new PrivacyError('请明确指定公众号单篇发表或仅存草稿，并提供已排版图文版本。',400);
  if (direct && (options.force || options.checkNetwork === false || options.mergeRetry ||
        ids.some(id=>!directChannels.includes(id)))) throw new PrivacyError('直接发布只接受指定的分发平台，不能跳过线路检查或强制重传。',400);
  if (action==='publish' && config.schedule) throw new PrivacyError('这份工程包设置了定时，请先核对发布时间，未将定时稿改成立即发布。',409);
  const ai=direct && (options.ai === true || config.aiGenerated === true);
  const port = normalizeCdpPort(options.cdpPort);
  if (options.expectedVersion && options.expectedVersion !== bundleVersion(dir)) {
    throw new PrivacyError('素材已更新，请刷新预览后再开始。', 409);
  }
  if (active) {
    if (!active.signal.signal.aborted && action===active.job.action && articleMode===active.job.articleMode && ai===active.job.ai && active.job.bundleDir === dir && active.job.cdpPort === port &&
        ids.length === active.job.states.length && ids.every(id => active.job.states.some(t => t.id === id))) {
      return { ...active.job, reused: true };
    }
    throw new PrivacyError('麦田正在处理另一项任务，请先查看进度。', 409);
  }
  const prior = history.find(j => j.bundleDir === dir && j.cdpPort === port);
  if ((options.mergeRetry || options.force) && (!prior || (options.previousJobId && options.previousJobId !== prior.jobId))) {
    throw new PrivacyError('上一次分发记录已变化，请刷新进度。', 409);
  }
  if (options.force && ids.length !== 1) throw new PrivacyError('请一次只重新上传一个平台。', 400);
  const states = new Map<Channel, State>();
  if (options.mergeRetry && prior) {
    for (const st of prior.states) states.set(st.id, { ...st });
  }
  const targets: Target[] = [];
  const previousJobs = history.filter(j => j.bundleDir === dir && j.cdpPort === port);
  for (const id of ids) {
    const plan = planTarget(dir, config, id, direct);
    const candidates = previousJobs.flatMap(j => j.states).filter(s => s.id === id);
    const previous = candidates[0];
    const same = candidates.find(s => s.fingerprint && s.fingerprint === plan.fingerprint);
    if (options.mergeRetry && !options.force && previous?.fingerprint && previous.fingerprint !== plan.fingerprint) {
      throw new PrivacyError(`${names[id]}的素材已经更新，请按新稿开始，避免混用上次的回执。`, 409);
    }
    const state: State = { id, ai:ai || (direct && config.platforms[id]?.aiGenerated===true), name: names[id], status: '准备中', logs: [], tabId: null, fingerprint: plan.fingerprint, videoStamp: plan.videoStamp };
    states.set(id, state);
    if (plan.problem) { note(state, '素材待补', plan.problem); continue; }
    if(id==='gzh'&&direct){
      const a=config.articleDraft;
      if(!isIllustrated(a)||action==='publish'&&ai&&!a.aiGenerated){
        note(state,'素材待补','请重新生成带有正确 AI 说明的公众号文章。');continue;
      }
      state.ai=a.aiGenerated;state.identity=plan.identity=a.sourceKey;plan.duration=a.duration;
      targets.push(plan);continue;
    }
    if (id==='gzh'&&isIllustrated(config.articleDraft)){
      note(state,'需补充','图文包请使用「存公众号草稿」保留排版，未填写旧版纯文字表单。','info');continue;
    }
    if (direct && !plan.video) {note(state,'素材待补','直接发布需要视频成片。');continue;}
    if (direct && (action === 'verify' || same?.receipt)) {targets.push(plan);continue;}
    const sentBefore = plan.videoStamp && candidates.find(s => s.sent && s.videoStamp === plan.videoStamp);
    if (!options.force && !same && sentBefore) {
      Object.assign(state, { tabId: sentBefore.tabId, sent: true, uploaded: sentBefore.uploaded });
      note(state, '需核对', '这个视频已选过，文案或封面刚有变化。请在原页调整，未重复上传。', 'info');
      continue;
    }
    if (same && !options.force) {
      if (direct && same.sent && same.tabId && same.formDone) {
        Object.assign(state,{tabId:same.tabId,sent:true,uploaded:same.uploaded,formDone:true,completedCovers:same.completedCovers});
        plan.coverOnly=true;
        targets.push(plan);
        continue;
      }
      if (finished(same.status) && !direct) {
        states.set(id, { ...same, logs: [...same.logs.slice(-10), { msg: '保留已填好的页面，没有重传。', kind: 'info', ts: Date.now() }] });
        continue;
      }
      // Only an explicit retry of the same job may re-check a manually
      // corrected editor. No second video, text entry or cover replacement.
      if (options.mergeRetry && options.previousJobId === prior?.jobId && same === previous &&
          same.sent && same.tabId && same.status === '需核对' && same.videoStamp &&
          ['xhs', 'douyin', 'channels'].includes(id)) {
        Object.assign(state, { tabId: same.tabId, sent: true, formDone: same.formDone, completedCovers: same.completedCovers });
        plan.coverOnly = true;
        plan.inspectOnly = true;
        targets.push(plan);
        continue;
      }
      if (same.sent && (!same.tabId || !same.formDone || same.status === '上传失败' || same.status === '需核对')) {
        states.set(id, { ...same, status: '需核对', logs: [...same.logs.slice(-10), {
          kind: 'info', msg: '已经选择过视频，请查看原页面。确认需要时可单独重新上传。', ts: Date.now(),
        }] });
        continue;
      }
      if (same.tabId && (same.sent || same.stage === 'login')) {
        Object.assign(state, { tabId: same.tabId, sent: same.sent, uploaded: same.uploaded, formDone: same.formDone, completedCovers: same.completedCovers });
        plan.coverOnly = Boolean(same.sent && same.formDone && same.uploaded);
      }
    }
    targets.push(plan);
  }
  // Reopening an already-complete subset (e.g. Gemini's old four-site
  // command) must not replace the full progress panel or evict its receipts.
  if (!direct && !targets.length && prior && prior === history[0] && !options.force &&
      ids.every(id => finished(states.get(id)!.status) &&
        prior.states.some(st => st.id === id && st.fingerprint === states.get(id)!.fingerprint && finished(st.status)))) {
    return { ...prior, reused: true };
  }
  const job: Job = {
    action, articleMode, ai, jobId: randomUUID(), bundleDir: dir, cdpPort: port, name: String(config.name || path.basename(dir)).slice(0, 180),
    startedAt: new Date().toISOString(), running: true, states: Array.from(states.values()),
    reused: !targets.length && Array.from(states.values()).some(s => finished(s.status)),
  };
  // Reserve before *any* await. Duplicate requests see this same job even
  // while the first request is doing OCR, launching Chrome or checking IP.
  const run: Run = { job, targets, drafts:new Map(targets.filter(t=>directChannels.includes(t.id) && (t.id!=='gzh'||t.direct))
    .map(t=>[t.id,t.id==='gzh'?config.articleDraft.assetDigest:draftKey(config.platforms[t.id])])), authorized:new Set(), ready:new Map(), signal: new AbortController(), snapshots: [] };
  active = run;
  history = [job, ...history].slice(0, 24);
  persist();
  if (!targets.length) finalize(run);
  else void execute(run, options.checkNetwork !== false).catch(error => {
    if (!isCurrent(run)) return;
    const msg = /麦田专用|专用浏览器|未检测到 Google Chrome/.test(error?.message) ? error.message : '准备分发时发生异常，请核对平台页面。';
    if (run.child) { job.error = msg; run.child.kill('SIGTERM'); }
    else finalize(run, msg);
  });
  return job;
}
