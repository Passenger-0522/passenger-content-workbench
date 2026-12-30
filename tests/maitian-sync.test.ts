import { expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { sync as runSync, binding, guardPush, repository, exclusive, finishPull } from '../scripts/maitian-sync.mjs';
import { checkFile, checkText, verifyRange, SyncRefusal, sources } from '../scripts/maitian-policy.mjs';

const sync=(opts:{cwd:string;checkOnly?:boolean})=>runSync({...opts,requireBinding:false});

it('syncs reviewed code using a local bare remote, preserves edits and rejects changed private files even if deleted later', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maitian-git-'));
  const remote = path.join(tmp, 'remote.git'), a = path.join(tmp, 'a'), b = path.join(tmp, 'b');
  const git = (cwd: string, ...args: string[]) => execFileSync('git',
    ['-c', 'user.name=Test User', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  const save = (root: string, file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  const commit = (root: string, file: string) => {
    git(root, 'add', '--', file); git(root, 'commit', '-m', 'local test');
  };
  const code = 'src/maitian.ts';
  try {
    git(tmp, 'init', '--bare', '--initial-branch=main', remote);
    git(tmp, 'clone', remote, a);
    save(a, code, 'first'); commit(a, code); git(a, 'push', '-u', 'origin', 'main');
    git(tmp, 'clone', remote, b);
    save(a, code, 'second'); commit(a, code);
    save(a, 'data/publish_records.json', 'private fixture');
    expect(sync({ cwd: a, checkOnly: true })).toMatchObject({ ahead: 1, operation: 'push', dirty: true });
    expect(sync({ cwd: a }).operation).toBe('push');
    expect(sync({ cwd: b }).operation).toBe('pull');
    expect(fs.readFileSync(path.join(b, code), 'utf8')).toBe('second');
    expect(fs.existsSync(path.join(b, 'data/publish_records.json'))).toBe(false);
    save(a, code, 'third'); commit(a, code); sync({ cwd: a });
    save(b, code, 'local edit');
    expect(() => sync({ cwd: b })).toThrow('未拉取覆盖');
    expect(fs.readFileSync(path.join(b, code), 'utf8')).toBe('local edit');
    const known = git(tmp, '--git-dir', remote, 'rev-parse', 'main');
    commit(a, 'data/publish_records.json');
    fs.unlinkSync(path.join(a, 'data/publish_records.json')); commit(a, 'data/publish_records.json');
    expect(() => sync({ cwd: a })).toThrow('代码清单');
    expect(git(tmp, '--git-dir', remote, 'rev-parse', 'main')).toBe(known);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

import { pendingSources } from '../scripts/maitian-deliver.mjs';
import { syncOnUse } from '../server/services/maitianRepo';
import { randomUUID } from 'node:crypto';

it('拒绝媒体、账号和资料目录，阻止伪装成代码的文件及提交中的访问凭据',()=>{
  const file='src/maitian.ts';
  const deny=['data/maitian-chrome-profile/Default/Cookies','source/example.mp4','data/maitian-releases/proof.json',
    'exports/封面.jpg','.env.local','backups/settings.json','src/private.ts','src/maitian/Login.ts','server/services/maitianAccount.ts',
    'src/media.ts','posts/demo.md','docs/MAITIAN.md/../runtime','src/maitian.ts\nvideo.mov'];
  for(const f of deny) expect(()=>checkFile(f,'100644',Buffer.from('x'))).toThrow(SyncRefusal);
  const tag=randomUUID().replaceAll('-','');
  const addr=new URL('https://example.invalid/');addr.username='name';addr.password=tag;
  for(const value of [
    Buffer.from([0x80,0xff]),Buffer.from([0,1]),Buffer.alloc(1048577,'x'),
    'Cookie'+': sid='+tag,'Set-Cookie'+': account='+tag,'sessdata=' + tag,'apiKey = "'+tag+'"',
    'Bearer '+tag, 'ghp_'+tag,'github_pat_'+tag,['sessionid',tag].join('='),'sk-'+tag,
    addr.href,'data:image/png;base64,'+tag,
    'https://example.invalid/?'+new URLSearchParams({access_token:tag}),JSON.stringify({cookies:[{name:'demo',value:tag}]}),
    'my-personal-email@'+'local.example.net', 'version https://git-lfs.github.com/spec/v1\n'+tag,
    '/Users/'+'example'+'/secret', 'const raw = "'+tag.repeat(10)+'"',
  ])expect(()=>checkFile(file,'100644',Buffer.from(value))).toThrow(SyncRefusal);
  expect(()=>checkFile(file,'120000',Buffer.from('script'))).toThrow(SyncRefusal);
  expect(()=>checkFile(file,'160000',Buffer.from('script'))).toThrow(SyncRefusal);
  expect(()=>checkText('export const title="麦田"')).not.toThrow();
  expect([...sources].some(file=>/^\.env|^(data|posts|backups|config|kpi|research)\//.test(file))).toBe(false);
});

it('同步在未绑定、测试环境和异地仓库中不连接 GitHub；按远端、分支和整条提交链检查',async()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'maitian-limits-'));
  const url='https://github.com/test-user/synthetic-workbench.git';
  const run=(...args:string[])=>execFileSync('git',['-c','core.hooksPath=/dev/null','-c','commit.gpgsign=false',
    '-c','user.name=Fixture','-c','user.email=Fixture@users.noreply.github.com',...args],{cwd:tmp,encoding:'utf8',stdio:'pipe'}).trim();
  try {
    run('init','--initial-branch=main');
    fs.mkdirSync(path.join(tmp,'src'));
    const write=(name:string,body:string)=>fs.writeFileSync(path.join(tmp,name),body);
    const commit=(name:string,text:string,message='code')=>{
      write(name,text);run('add','--',name);run('commit','-m',message);return run('rev-parse','HEAD');
    };
    const file='src/maitian.ts',base=commit(file,'base');
    run('remote','add','origin',url);
    run('update-ref','refs/remotes/origin/main',base);
    run('branch','--set-upstream-to=origin/main','main');
    const g=repository(tmp);
    expect(await syncOnUse(()=>false)).toMatchObject({operation:'disabled'});
    expect(runSync({cwd:tmp,auto:true})).toMatchObject({operation:'disabled'});
    expect(()=>binding(g)).toThrow(SyncRefusal);
    run('config','--local','maitian.origin',url);
    run('config','--local','maitian.anchor',base);
    expect(binding(g).anchor).toBe(base);
    run('remote','set-url','--push','origin',url.replace('test-user','someone-else'));
    expect(()=>binding(g)).toThrow(SyncRefusal);
    run('config','--unset','remote.origin.pushurl');
    expect(()=>exclusive(g,()=>exclusive(g,()=>false))).toThrow(SyncRefusal);
    expect(fs.existsSync(path.join(tmp,'.git','maitian-sync.lock'))).toBe(false);
    write('notes.txt','not part of this release');
    write(file,'approved');
    expect([...pendingSources(g).keys()]).toEqual([file]);
    expect(()=>pendingSources(g,['server/index.ts'])).toThrow(SyncRefusal);
    run('add','notes.txt');
    expect(()=>pendingSources(g)).toThrow(SyncRefusal);
    run('restore','--staged','--','notes.txt');
    const next=commit(file,'approved');
    const line='refs/heads/main '+next+' refs/heads/main '+base+'\n';
    expect(()=>guardPush(g,'origin',url,line)).not.toThrow();
    expect(()=>guardPush(g,'origin',url,line+line)).toThrow(SyncRefusal);
    expect(()=>guardPush(g,'elsewhere',url,line)).toThrow(SyncRefusal);
    expect(()=>guardPush(g,'origin',url,line.replace('refs/heads/main '+base,'refs/tags/v1 '+base))).toThrow(SyncRefusal);
    expect(()=>finishPull({cwd:tmp,local:base,remote:next})).toThrow(SyncRefusal);
    const mixed=commit('package.json','{}');
    const sharedLine=line.replace(next,mixed);
    expect(()=>guardPush(g,'origin',url,sharedLine)).toThrow('共用文件');
    run('config','--local','maitian.reviewed',base+'..'+mixed);
    expect(()=>guardPush(g,'origin',url,sharedLine)).not.toThrow();
    expect(()=>guardPush(g,'origin',url,sharedLine.replace(base,next))).toThrow('共用文件');
    const another=commit('package.json','{"name":"fixture"}');
    expect(()=>guardPush(g,'origin',url,line.replace(next,another))).toThrow('共用文件');
    const bad=commit(file,'ok','token='+JSON.stringify(randomUUID()));
    expect(()=>verifyRange(g,another,bad,true)).toThrow(SyncRefusal);
    commit(file,'secret'+' = "'+randomUUID()+'"');
    const clean=commit(file,'clean again');
    expect(()=>verifyRange(g,bad,clean,true)).toThrow(SyncRefusal);
    expect(()=>guardPush(g,'origin',url,line.replace(next,clean))).toThrow(SyncRefusal);
  } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
});
