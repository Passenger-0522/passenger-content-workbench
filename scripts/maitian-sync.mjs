#!/usr/bin/env node
// Repo-bound, event-driven Git operations. No scheduler, watcher, credentials,
// stash, force-push or global Git configuration. This file never stages files.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { refuse, SyncRefusal, verifyRange, standalone } from './maitian-policy.mjs';

const main = 'refs/heads/main', tracking = 'refs/remotes/origin/main';
const canonical = /^https:\/\/github\.com\/[a-zA-Z0-9-]+\/[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*\.git$/;
const sha = /^[0-9a-f]{40}$/;
const gitArgs = ['-c','credential.interactive=false','-c','core.quotePath=false','-c','protocol.ext.allow=never',
  '-c','fetch.prune=false','-c','fetch.writeCommitGraph=false','-c','http.followRedirects=false','-c','core.fsmonitor=false'];

export function repository(cwd) {
  const env = { ...process.env };
  // Hooks inherit the caller's alternate index. Never operate on it.
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  Object.assign(env,{GIT_TERMINAL_PROMPT:'0',GIT_OPTIONAL_LOCKS:'0',GIT_NO_REPLACE_OBJECTS:'1',
    GIT_ASKPASS:'/usr/bin/false',GH_PROMPT_DISABLED:'1',LC_ALL:'C'});
  const bytes = (...args) => execFileSync('git',[...gitArgs,...args],{cwd,env,timeout:25000,killSignal:'SIGKILL',
    maxBuffer:12*1024**2,stdio:['ignore','pipe','pipe']});
  const git = (...args) => bytes(...args).toString('utf8');
  git.bytes = bytes;
  git.root = fs.realpathSync(cwd);
  git.dir = path.join(git.root,'.git');
  if (!fs.lstatSync(git.dir,{throwIfNoEntry:false})?.isDirectory() ||
      fs.realpathSync(git('rev-parse','--show-toplevel').trim())!==git.root) refuse('root','请在原工作台的主检出目录使用同步。');
  git.config = key=>{
    try { return git('config','--local','--get-all',key).trim(); }
    catch(e) { if(e.status===1)return ''; throw e; }
  };
  return git;
}

export function binding(git,required=true) {
  const url=git.config('maitian.origin'), anchor=git.config('maitian.anchor');
  if (!url&&!anchor&&!required) return null;
  if (!canonical.test(url)||!sha.test(anchor)) refuse('unbound','仓库未启用麦田同步。');
  if (git('remote','get-url','--all','origin').trim()!==url ||
      git('remote','get-url','--push','--all','origin').trim()!==url ||
      git.config('remote.origin.url')!==url || git.config('remote.origin.pushurl') ||
      git.config('remote.origin.mirror') || git.config('remote.origin.receivepack') ||
      git.config('remote.origin.uploadpack')) refuse('origin','仓库地址或推送目标已变化，未连接远端。');
  if (git('symbolic-ref','HEAD').trim()!==main || git('rev-parse','--symbolic-full-name','@{upstream}').trim()!==tracking)
    refuse('branch','当前分支不匹配原仓库的 main，保留原样。');
  return {url,anchor};
}

export function assertIdle(git) {
  for (const key of ['index.lock','MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-merge','rebase-apply','sequencer','BISECT_START']) {
    if (fs.existsSync(path.join(git.dir,key))) refuse('busy','Git 正在处理另一项操作，未改动工作区。');
  }
}

export function exclusive(git, work) {
  const file=path.join(git.dir,'maitian-sync.lock');
  let fd;
  try {
    fd=fs.openSync(file,'wx',0o600);
  } catch(e) {
    if (e.code!=='EEXIST')throw e;
    const st=fs.lstatSync(file);
    if (st.isFile() && st.size<50 && Date.now()-st.mtimeMs>90000) {
      const pid=Number(fs.readFileSync(file,'utf8'));
      if (Number.isSafeInteger(pid)&&pid>1) {
        try { process.kill(pid,0); }
        catch(err) {
          if (err.code==='ESRCH'&&fs.lstatSync(file).ino===st.ino) {
            fs.unlinkSync(file);
            return exclusive(git,work);
          }
        }
      }
    }
    refuse('busy','已有一次代码同步正在处理。');
  }
  try { fs.writeFileSync(fd,String(process.pid)); return work(); }
  finally {
    const ino=fs.fstatSync(fd).ino;
    fs.closeSync(fd);
    if(fs.lstatSync(file,{throwIfNoEntry:false})?.ino===ino) fs.unlinkSync(file);
  }
}

// A known shared file (for example server/index.ts) may also contain
// unrelated workbench edits. A commit alone cannot authorize those hunks.
// Local review applies to exactly one base..tip range, never to a file glob.
function outboundScope(git,base,tip,paths) {
  if([...paths].every(standalone)) return;
  if(git.config('maitian.reviewed')!==base+'..'+tip)
    refuse('review','本次含工作台共用文件，需先核对麦田改动范围，未自动推送。');
}

function unchangedHead(git,branch,local,remote,upstream,pin) {
  if(pin)binding(git);
  if (git('rev-parse','HEAD').trim()!==local || git('symbolic-ref','--short','HEAD').trim()!==branch ||
      git('rev-parse',upstream).trim()!==remote) refuse('moved','同步期间版本变更，已保留双方修改。');
}

function refuseOverwrite(git,changes) {
  if (git('diff','--cached','--name-only','-z').length ||
    git('status','--porcelain=v1','-z','--untracked-files=all','--ignored=matching','--',...changes).length)
    refuse('conflict','本机有已暂存的修改或同名文件正在编辑，未拉取覆盖。');
  for (const f of changes) {
    const st=fs.lstatSync(path.join(git.root,f),{throwIfNoEntry:false});
    if(st&&(!st.isFile()||st.nlink!==1))refuse('conflict','本机文件不是独立的普通文件，未拉取覆盖。');
  }
}

function applyFastForward(git,s,upstream,pin) {
  const {local,remote,branch,paths}=s;
  assertIdle(git);
  unchangedHead(git,branch,local,remote,upstream,pin);
  refuseOverwrite(git,paths);
  git('merge','--ff-only','--no-edit','--no-autostash','--no-overwrite-ignore',remote);
  if(git('rev-parse','HEAD').trim()!==remote)refuse('verify','拉取后版本核验失败，请保留本地文件。');
  return 'pull';
}


// Only the in-process test API may use a disposable local bare repository.
// All command-line and workbench entry points require the pinned GitHub URL.
export function sync({cwd=process.cwd(),checkOnly=false,auto=false,postCommit=false,
  deferPull=false,requireBinding=true,held=false}={}) {
  const git=repository(cwd);
  const pin=requireBinding ? binding(git,!auto&&!checkOnly) : null;
  if (auto&&!pin&&requireBinding) return {operation:'disabled'};
  if (!requireBinding) {
    const dir=git('remote','get-url','--all','origin').trim();
    if(!path.isAbsolute(dir)||git('remote','get-url','--push','--all','origin').trim()!==dir)
      refuse('origin','测试仅支持本地仓库。');
  }
  const run=()=>{
    const branch=git('symbolic-ref','--short','HEAD').trim();
    const upstream=git('rev-parse','--symbolic-full-name','@{upstream}').trim();
    if (branch!=='main'||upstream!==tracking) refuse('branch','仅支持原仓库的 main 分支。');
    assertIdle(git);
    if(!checkOnly) {
      const old=git('rev-parse',tracking).trim();
      const tmp='refs/maitian/incoming/'+randomUUID();
      let fetched;
      try {
        git('fetch','--no-write-fetch-head','--no-tags','--no-recurse-submodules','--no-prune',
          '--no-auto-maintenance','--refmap=','origin',main+':'+tmp);
        fetched=git('rev-parse',tmp).trim();
        if (old!==fetched) {
          if (git('merge-base',old,fetched).trim()!==old) refuse('history','远程分支发生回退或改写，保留原有版本。');
          git('update-ref','-m','Maitian: fetch main',tracking,fetched,old);
        }
      } finally {
        if(fetched)git('update-ref','-d',tmp,fetched);
      }
    }
    const local=git('rev-parse','HEAD').trim(),remote=git('rev-parse',tracking).trim();
    if(pin && [local,remote].some(id=>git('merge-base',pin.anchor,id).trim()!==pin.anchor))
      refuse('history','历史与绑定版本不一致，未同步。');
    const [ahead,behind]=git('rev-list','--count','--left-right',local+'...'+remote).trim().split(/\s+/).map(Number);
    if(ahead&&behind)refuse('diverged','本地和远端都有不同提交，保留双方版本。');
    const s={checkOnly,branch,ahead,behind,local,remote,operation:'unchanged'};
    if(checkOnly) s.dirty=!!git('status','--porcelain=v1','--untracked-files=normal').length;
    if(!ahead&&!behind) return s;
    const [base,tip]=ahead?[remote,local]:[local,remote];
    const paths=[...verifyRange(git,base,tip,!!pin&&!!ahead)];
    if(ahead&&pin)outboundScope(git,base,tip,paths);
    s.operation=ahead?'push':'pull';
    if(behind)refuseOverwrite(git,paths);
    if(checkOnly)return s;
    if(behind&&(deferPull||postCommit))return {...s,operation:'ready'};
    if(ahead) {
      unchangedHead(git,branch,local,remote,upstream,pin);
      git('push','--no-follow-tags','--no-recurse-submodules','origin',local+':'+main);
      const result=git('ls-remote','--exit-code','--refs','origin',main).split('\t')[0];
      if(result!==local)refuse('verify','GitHub 最新版本需要再核对，未重复推送。');
    } else {
      applyFastForward(git,{...s,paths},upstream,pin);
    }
    return s;
  };
  return (held||checkOnly)?run():exclusive(git,run);
}

// Called by the server only after the network work completes, with no
// publication in progress. Re-validate the exact range before changing files.
export function finishPull({cwd=process.cwd(),local,remote}) {
  const git=repository(cwd),pin=binding(git);
  return exclusive(git,()=>{
    if(![local,remote].every(id=>sha.test(id)))refuse('history','提交无效。');
    const paths=[...verifyRange(git,local,remote)];
    return applyFastForward(git,{branch:'main',local,remote,paths},tracking,pin);
  });
}

// Git supplies the real push URL and both object IDs, including changes
// introduced after a dry-run. No user-controlled source ref is executed.
export function guardPush(git,name,url,stdin) {
  const pin=binding(git);
  if(name!=='origin'||url!==pin.url)refuse('origin','推送目标与本机绑定的原仓库不同。');
  const lines=stdin.trim().split('\n');
  if(!stdin.trim())return;
  const [,from,to,old]=lines[0].trim().split(/\s+/);
  if(lines.length!==1 || to!==main || ![from,old].every(v=>sha.test(v)&&!/^0+$/.test(v)) ||
    git('rev-parse','HEAD').trim()!==from || git('merge-base',pin.anchor,old).trim()!==pin.anchor)
    refuse('branch','只允许同步原仓库 main 的快进代码提交。');
  if(from!==old)outboundScope(git,old,from,verifyRange(git,old,from,true));
}

export function safeResult(error) {
  return error instanceof SyncRefusal ? {operation:'paused',reason:error.code,message:error.message} :
    {operation:'offline',message:'GitHub 暂时未同步，已保留本机文件，下次进入麦田时再试。'};
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  const [cmd,...args]=process.argv.slice(2);
  const quiet=cmd==='--workbench'||cmd==='--after-commit';
  try {
    if(cmd==='--after-commit'&&fs.existsSync(path.join(process.cwd(),'.git','maitian-sync.lock')))process.exit(0);
    if(cmd==='--pre-push'&&args.length===2) guardPush(repository(process.cwd()),...args,fs.readFileSync(0,'utf8'));
    else {
      if(args.length || !['--check','--sync','--workbench','--after-commit'].includes(cmd))
        refuse('usage','使用 --check 只查本地记录，或 --sync 同步已审核的提交。');
      const s=sync({checkOnly:cmd==='--check',auto:quiet,postCommit:cmd==='--after-commit',deferPull:cmd==='--workbench'});
      if(cmd==='--workbench') console.log(JSON.stringify(s));
      else if(cmd!=='--after-commit'||s.operation==='push')
        console.log((s.checkOnly?'本机记录':'GitHub')+' · '+s.branch+' · '+
          ({unchanged:'提交一致',push:(s.checkOnly?'可推送 ':'已推送 ')+s.ahead,pull:(s.checkOnly?'可拉取 ':'已拉取 ')+s.behind})[s.operation]+
          (s.dirty?' · 未提交的编辑仍保留在本机':''));
    }
  } catch(e) {
    const r=safeResult(e);
    if(cmd==='--workbench') console.log(JSON.stringify(r));
    else {console.error(r.message);process.exitCode=1;}
  }
}
