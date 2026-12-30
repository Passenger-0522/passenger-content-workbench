import path from 'node:path';
import { execFile, fork } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { getDataDir } from '../db.js';
import { controller, controllerId, leaseManager } from './maitianSplit.mjs';
import { assertMaitianProfile, getMaitianProxyConfig, probeDomesticPair, probeDomesticRoute } from './maitianRunner.js';
import type { AutoFillJobSnapshot } from '../../src/maitian.js';

const command = promisify(execFile);
// Only the creator, upload and probe routes gate submission. These two
// non-publishing Douyin services also connect from the management page.
const auxiliary = new Set(['imapi2.snssdk.com','mcs.snssdk.com']);
const domains = {
  xhs: ['xiaohongshu.com','xhscdn.com','rednote.com'],
  douyin: ['douyin.com','douyinvod.com','douyinpic.com','snssdk.com','bytedance.com','byteimg.com'],
  channels: ['channels.weixin.qq.com','finder.video.qq.com','weixin.qq.com','wxapp.tc.qq.com'],
  bilibili: ['bilibili.com','bilivideo.com','biliapi.net','biliapi.com','hdslb.com'],
  gzh: ['mp.weixin.qq.com','api.weixin.qq.com','mmbiz.qpic.cn'],
};
type Flow = { id: string; host: string; type: string; port: string; target: string; direct: boolean; rule: boolean };
export function proxyFlows(conns: Flow[], ports: Set<string>, ids: string[]) {
  const allowed = ['whois.pconline.com.cn','myip.ipip.net', ...ids.flatMap(id => domains[id] || [])];
  return conns.filter(c => !c.direct && !auxiliary.has(c.host) && c.target === '443' && ports.has(c.type + ':' + c.port) &&
    allowed.some(s => c.host === s || c.host?.endsWith('.' + s)) &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(c.id));
}
export function blockedSites(flows:Flow[], ids:string[]) {
  const result=new Set<string>();
  for (const f of flows) {
    if (['whois.pconline.com.cn','myip.ipip.net'].includes(f.host)) throw Error('检测站仍经过代理');
    for(const id of ids) if ((domains[id] || []).some(s=>f.host===s || f.host.endsWith('.'+s))) result.add(id);
  }
  return result;
}
async function chromePorts(port: number) {
  const pid = await assertMaitianProfile(port);
  const { stdout } = await command('/bin/ps', ['-axo', 'pid=,ppid=,command='], { timeout: 4000, maxBuffer: 8 * 1024 ** 2 });
  const helpers = stdout.split('\n').map(line => line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/))
    .filter(m => m && m[2] === pid && m[3].includes(' --utility-sub-type=network.mojom.NetworkService'));
  if (helpers.length !== 1) throw Error('未能确认麦田专用网络进程');
  const ports = new Set<string>();
  await Promise.all(['TCP','UDP'].map(async proto => {
    const { stdout } = await command('/usr/sbin/lsof', ['-nP','-a','-p',helpers[0][1],'-i' + proto,'-Fn'], { timeout: 4000 })
      .catch(e => { if (e.code === 1 && !e.stderr) return { stdout: '' }; throw e; });
    for (const line of stdout.split('\n')) {
      const p = line.split('->')[0].match(/^n.+:(\d+)$/)?.[1];
      if (p) ports.add(proto + ':' + p);
    }
  }));
  if (!ports.size || await assertMaitianProfile(port) !== pid) throw Error('专用浏览器连接已变化');
  return ports;
}

export async function recoverSplit() {
  if (!controllerId()) return 'unchanged';
  const file = path.join(getDataDir(), 'maitian-route.lock');
  return leaseManager(file).restore(true);
}

function guard(key: string) {
  const child = fork(fileURLToPath(new URL('./maitianSplit.mjs', import.meta.url)), ['--lease'], {
    execArgv: [], cwd: getDataDir(), env: { NODE_ENV: process.env.NODE_ENV },
    stdio: ['ignore','ignore','ignore','ipc'],
  });
  let state = '', open: (v:boolean) => void, close: (v:string) => void;
  const started = new Promise<boolean>(r => open = r);
  const stopped = new Promise<string>(r => close = r);
  const timeout = setTimeout(() => open(false), 18000);
  child.on('message', (m:any) => {
    if (!m?.state) return;
    state = m.state;
    if (state === 'split') { clearTimeout(timeout); open(true); }
  });
  child.once('error', () => open(false));
  child.once('close', () => {
    clearTimeout(timeout);
    open(false);
    close(state === 'restored' || state === 'changed' ? state : 'failed');
  });
  child.send({ op: 'acquire', key }, err => { if (err) open(false); });
  return {
    started,
    async finish() {
      if (child.connected) child.send({ op: 'finish' }, () => {});
      return stopped;
    },
  };
}

export function routeVerdict(probes: {ok:boolean; isChina:boolean; location:string}[], strict: boolean) {
  const valid = probes.filter(x => x.ok);
  const foreign = valid.find(x => !x.isChina);
  const status = foreign ? 'other' : valid.length < (strict ? 2 : 1) ? 'unknown' : 'mainland';
  return { status, region: (foreign || valid[0])?.location?.slice(0, 50), probes: valid.length } as const;
}

// Acquire at most once per batch. No override for an explicitly selected
// system/custom proxy, no Clash changes from a preview or an X-only job.
export class DomesticRoute {
  private blocked = new Set<string>();
  allows(id:string) { return !this.blocked.has(id); }
  private lease?: ReturnType<typeof guard>;
  private key = '';
  private mode = '';
  private checking?: Promise<boolean>;
  private started = false;
  private lastProbe = 0;
  constructor(private job: AutoFillJobSnapshot, private ids: string[], private signal: AbortSignal) {}
  private async flows() {
    const [conns, ports] = await Promise.all([controller('list', null, this.key), chromePorts(this.job.cdpPort)]);
    return proxyFlows(conns as Flow[], ports, this.ids);
  }
  private async inspect() {
    const { job } = this;
    const strict = job.action === 'publish' || job.action === 'verify';
    const probes = strict ? await probeDomesticPair(job.cdpPort) : [await probeDomesticRoute(job.cdpPort)];
    const v = routeVerdict(probes, strict);
    job.network = { ...job.network, ...v };
    this.lastProbe = Date.now();
    return v.status === 'mainland';
  }
  private async start() {
    const { job } = this;
    job.network = { status: 'checking' };
    await assertMaitianProfile(job.cdpPort);
    const policy = getMaitianProxyConfig();
    this.key = policy.mode === 'bypass_domestic' ? controllerId() : '';
    if (this.key) {
      if (await recoverSplit() === 'busy') throw Error('分流被占用');
      const current:any = await controller('read', null, this.key);
      if (!current.tun) this.key = '';
      else this.mode = current.mode;
    }
    if (this.key && this.mode === 'global') {
      // A previous rule-mode probe may still own a direct keep-alive.
      // In global TUN that says nothing about a new video upload.
      await this.inspect();
      this.signal.throwIfAborted();
      // Capture the old identities BEFORE switching. Never terminate a
      // newly established flow, another application's traffic or a rule hit.
      const old = new Set((await this.flows()).filter(c => !c.rule).map(c => c.id));
      this.signal.throwIfAborted();
      this.lease = guard(this.key);
      if (!await this.lease.started) throw Error('分流未就绪');
      this.mode = 'rule';
      job.network = { status:'checking', split: 'active' };
      this.signal.throwIfAborted();
      const stale = (await this.flows()).filter(c => !c.rule && old.has(c.id));
      for (const flow of stale) {
        this.signal.throwIfAborted();
        await controller('renew', flow.id, this.key).catch(() => {});
      }
      job.network.renewed = stale.length;
      await delay(240, undefined, { signal: this.signal });
    }
    if (!await this.inspect()) return false;
    return this.clear();
  }
  private async clear() {
    this.signal.throwIfAborted();
    await assertMaitianProfile(this.job.cdpPort);
    if (!this.key) return true;
    const state:any = await controller('read', null, this.key);
    if (state.mode !== this.mode || !state.tun) throw Error('分流已变化');
    this.blocked=blockedSites(await this.flows(),this.ids);
    return true;
  }
  async forPlatform(id:string, beforeClick=false) {
    return (await this.check(beforeClick)) && this.allows(id);
  }
  check(beforeClick = false): Promise<boolean> {
    if (this.checking) return this.checking;
    const run = async () => {
      if (!this.started) {
        this.started = true;
        if (!await this.start()) return false;
      } else {
        if (beforeClick && Date.now() - this.lastProbe > 12000 && !await this.inspect()) return false;
        if (this.job.network?.status !== 'mainland') return false;
        await this.clear();
      }
      return !this.signal.aborted;
    };
    this.checking = run().catch(() => {
      this.job.network = { ...this.job.network, status:'unknown' };
      return false;
    }).finally(() => { this.checking = undefined; });
    return this.checking;
  }
  async repair(id: string) {
    await this.checking;
    if (this.signal.aborted || !this.ids.includes(id)) return false;
    if (this.key && this.mode === 'rule') {
      const current:any = await controller('read',null,this.key);
      if (current.tun && current.mode === 'rule') {
        const stale = proxyFlows(await controller('list',null,this.key) as Flow[],await chromePorts(this.job.cdpPort),[id]);
        for (const flow of stale.filter(c=>!c.rule)) {
          this.signal.throwIfAborted();
          await controller('renew',flow.id,this.key).catch(()=>{});
        }
      }
    }
    return this.check(true);
  }
  async finish() {
    await this.checking;
    if (!this.lease) return;
    const state = await this.lease.finish();
    this.job.network.split = state as 'changed'|'restored'|'failed';
    if (state === 'failed') this.job.error = '未能确认 Clash 已恢复全局模式，请检查原线路。';
  }
}
