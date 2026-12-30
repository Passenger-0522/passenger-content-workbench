#!/usr/bin/env node
// End a code-editing task with a tested publication. A video or page visit
// never calls this command. Existing non-distribution edits stay local.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkFile, standalone, refuse, verifyRange } from './maitian-policy.mjs';
import { repository, binding, assertIdle, exclusive, sync, safeResult } from './maitian-sync.mjs';

const blocked = ()=>refuse('edited','源码或暂存区已经变化，未自动提交。');
export function pendingSources(git,selected=[]) {
  assertIdle(git);
  if (git('diff','--name-only','--cached','-z').length) blocked();
  if (selected.some(f=>!standalone(f)))refuse('path','只接收麦田专属模块，共用文件需单独审阅。');
  const files=git('diff','--no-renames','--name-only','-z','HEAD','--').split('\0')
    .filter(f=>standalone(f)&&(!selected.length||selected.includes(f)));
  const seen=new Map();
  for(const name of files) {
    const f=path.join(git.root,name);
    const st=fs.lstatSync(f,{throwIfNoEntry:false});
    if(!st?.isFile()||st.nlink!==1||st.size>1048576||fs.realpathSync(f)!==f) blocked();
    const mode=git('ls-tree','HEAD','--',name).split(' ')[0];
    if(mode!==((st.mode&0o111)?'100755':'100644'))blocked();
    const body=fs.readFileSync(f);
    checkFile(name,mode,body);
    seen.set(name,body);
  }
  return seen;
}

// Use tracked source from the actual candidate rather than the entire
// working directory. Do not copy data, local dictionaries, profiles or .env.
export function testCandidate(git,files) {
  const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'maitian-code-test-'));
  try {
    // Existing rules used by the factory, transcript and X regression suites.
    // Read only the six tracked fixtures from the candidate index.
    const fixtures=['write-like-me','taste-filter','viral-playbook'].flatMap(skill=>
      ['rules.json','SKILL.md'].map(name=>'.agents/skills/'+skill+'/'+name));
    const dirs=[...fixtures,'src','server','scripts','extensions/maitian-publisher','tests','public','cf-mobile-dashboard/src',
      'package.json','index.html','tsconfig.json','postcss.config.js','tailwind.config.js','vite.config.ts','vitest.config.ts'];
    const paths=git('ls-files','--stage','-z','--',...dirs).split('\0').filter(Boolean).map(entry=>{
      const [mode,file]=entry.split('\t');
      if(!/^100(?:644|755) /.test(mode))blocked();
      return file;
    }).filter(f=>fixtures.includes(f)||/\.(?:js|mjs|ts|tsx|css|html|svg|m|webmanifest)$/.test(f) ||
      ['package.json','tsconfig.json','extensions/maitian-publisher/manifest.json'].includes(f));
    git('checkout-index','--prefix='+scratch+path.sep,'--',...paths);
    for (const [name,body] of files) {
      const f=path.join(scratch,name);
      fs.mkdirSync(path.dirname(f),{recursive:true});
      fs.writeFileSync(f,body);
    }
    fs.symlinkSync(path.join(git.root,'node_modules'),path.join(scratch,'node_modules'),'dir');
    const {PATH,HOME,TMPDIR,USER,LANG}=process.env;
    const env={PATH,HOME,TMPDIR,USER,LANG,DISABLE_MOBILE_GATEWAY:'true',ENABLE_MODEL_API:'false',npm_config_offline:'true'};
    for (const args of [['run','build'],['test'],['run','maitian:test']]) {
      execFileSync('npm',args,{cwd:scratch,env:{...env,...(args.includes('build')?{}:{NODE_ENV:'test'})},
        timeout:900000,stdio:'inherit'});
    }
    for(const [name,body] of files)if (!body.equals(fs.readFileSync(path.join(scratch,name))))blocked();
  } finally {
    fs.rmSync(scratch,{recursive:true,force:true});
  }
}

export function deliver(cwd,selected=[]) {
  const git=repository(cwd);
  binding(git);
  const start=sync({cwd});
  const head=git('rev-parse','HEAD').trim();
  const changes=pendingSources(git,selected);
  if(!changes.size)return start;
  testCandidate(git,changes);
  return exclusive(git,()=>{
    binding(git);
    const now=pendingSources(git,selected);
    if(git('rev-parse','HEAD').trim()!==head||changes.size!==now.size||
        [...changes].some(([file,b])=>!b.equals(now.get(file)))) blocked();
    const email=git('config','--get','user.email').trim();
    if(!/^[\w.+-]+@(?:users\.)?noreply\.github\.com$/i.test(email))
      refuse('identity','请先设置不公开个人地址的 Git 提交邮箱。');
    // Explicit pathspecs only. The local post-commit handler sees our
    // existing lock, so this command remains the sole pusher.
    git('commit','--only','-m','Update tested Maitian distribution modules','--',...changes.keys());
    const tip=git('rev-parse','HEAD').trim();
    const published=verifyRange(git,head,tip,true);
    if(published.size!==changes.size||[...changes].some(([file,b])=>
        !published.has(file)||!b.equals(git.bytes('show',tip+':'+file))))blocked();
    return sync({cwd,held:true});
  });
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  try {
    const files=process.argv.slice(2);
    if(files.length===1&&files[0]==='--test-only') {
      const git=repository(process.cwd());
      testCandidate(git,pendingSources(git));
      console.log('隔离版本通过检查，没有创建提交。');
    } else {
      const r=deliver(process.cwd(),files);
      console.log(r.operation==='push'?'麦田代码已推送并回读。':'麦田已检查，没有待交付的专属代码。');
    }
  } catch(e) {
    console.error(e?.status?'交付检查未通过，未继续推送。':safeResult(e).message);
    process.exitCode=1;
  }
}
