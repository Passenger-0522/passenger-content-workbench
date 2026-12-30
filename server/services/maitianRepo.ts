// Event-driven only. A slow or offline GitHub must never hold the video queue.
// The client cannot select a path, repo, branch, command or credentials.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { finishPull, safeResult } from '../../scripts/maitian-sync.mjs';

type Report = {operation: string; message?: string; reason?: string};
const execute = promisify(execFile);
let pending: Promise<Report> | undefined;
let last: Report | undefined;
let checked = 0;
const disabled = {operation:'disabled'};
const deferred = {operation:'deferred'};
const offline = {operation:'offline',message:'GitHub 暂时未同步，分发不受影响。下次进入麦田时再试。'};

async function run(cwd: string, busy: ()=>boolean): Promise<Report> {
  try {
    const {PATH,HOME,TMPDIR,USER,LANG}=process.env;
    const {stdout}=await execute(process.execPath,[path.join(cwd,'scripts/maitian-sync.mjs'),'--workbench'],{
      cwd,env:{PATH,HOME,TMPDIR,USER,LANG},timeout:95000,maxBuffer:8192,killSignal:'SIGTERM',
    });
    const s=JSON.parse(stdout);
    if (s.operation==='ready') {
      // This short local section and accepting a new upload share the
      // server's event loop. No worktree mutation during a publish.
      if(busy()) return deferred;
      return {operation:finishPull({cwd,local:s.local,remote:s.remote})};
    }
    if(s.operation==='offline')return offline;
    if(s.operation==='paused') return {operation:'paused',message:s.message,reason:s.reason};
    return {operation:['unchanged','push','disabled'].includes(s.operation)?s.operation:'offline'};
  } catch(e) { return safeResult(e); }
}

export function syncOnUse(busy: ()=>boolean): Promise<Report> {
  const cwd=process.cwd();
  if (process.env.NODE_ENV==='test' || process.env.VITEST || !fs.existsSync(path.join(cwd,'.git','config')))
    return Promise.resolve(disabled);
  if (busy()) return Promise.resolve(deferred);
  if (pending) return pending;
  if (last && Date.now()-checked<30000) return Promise.resolve(last);
  pending=run(cwd,busy).then(result=>{
    if (!['offline','deferred','paused'].includes(result.operation)) {
      last=result; checked=Date.now();
    }
    return result;
  }).finally(()=>{pending=undefined;});
  return pending;
}
