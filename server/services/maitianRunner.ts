import fs from 'fs';
import { bundleConfig, bundleDirectory } from './redaction/bundle.js';
import { prepareOpen } from './maitianPrepare.js';
import { wechatState } from '../../extensions/maitian-publisher/lib/platforms/wechat-state.js';
import { acceptsPage } from './maitianOrigins.mjs';
import { requestedPlatforms } from './maitianPlan.js';
import { promisify } from 'node:util';
import path from 'path';
import http from 'http';
import { spawn, execFile } from 'child_process';
import { db, getDataDir, getShanghaiDateKey, PlatformType } from '../db.js';

export type CreatorPlatformId = 'bilibili' | 'xhs' | 'douyin' | 'channels' | 'youtube' | 'x';
export type MaitianMetricPlatformId = CreatorPlatformId | 'gzh';
export interface CreatorPlatformMeta { id: CreatorPlatformId; name: string; homeUrl: string; uploadUrl: string; }

export const CREATOR_PLATFORMS: Record<CreatorPlatformId, CreatorPlatformMeta> = {
  bilibili: { id: 'bilibili', name: 'B站', homeUrl: 'https://member.bilibili.com/platform/home', uploadUrl: 'https://member.bilibili.com/platform/upload/video/frame' },
  xhs: { id: 'xhs', name: '小红书', homeUrl: 'https://creator.xiaohongshu.com/new/home', uploadUrl: 'https://creator.xiaohongshu.com/publish/publish?source=official&target=video' },
  douyin: { id: 'douyin', name: '抖音', homeUrl: 'https://creator.douyin.com/creator-micro/home', uploadUrl: 'https://creator.douyin.com/creator-micro/content/upload' },
  channels: { id: 'channels', name: '视频号', homeUrl: 'https://channels.weixin.qq.com/platform', uploadUrl: 'https://channels.weixin.qq.com/platform/post/create' },
  youtube: { id: 'youtube', name: 'YouTube', homeUrl: 'https://studio.youtube.com/', uploadUrl: 'https://www.youtube.com/upload' },
  x: { id: 'x', name: 'X', homeUrl: 'https://x.com/home', uploadUrl: 'https://x.com/compose/post' },
};
export const CREATOR_PLATFORM_ORDER: CreatorPlatformId[] = ['bilibili', 'xhs', 'douyin', 'channels', 'youtube', 'x'];

export type MaitianProxyMode = 'bypass_domestic' | 'custom_domestic_proxy' | 'system_default';
export interface MaitianProxyConfig {
  mode: MaitianProxyMode;
  domesticProxy: string; // e.g. "192.168.1.88:8888" or "socks5://1.2.3.4:1080"
  updatedAt?: string;
}
export interface MaitianExitIpProbe {
  ok: boolean;
  ip: string;
  location: string;
  isChina: boolean;
  source?: string;
  error?: string;
}
export interface MaitianExitIpCheckResult {
  cdpRunning: boolean;
  checkedAt?: string;
  proxyConfig: MaitianProxyConfig;
  domestic: MaitianExitIpProbe | null;
  global: MaitianExitIpProbe | null;
  verdict: 'ok_split' | 'tun_captured' | 'global_blocked' | 'not_running' | 'unknown';
  summary: string;
}

export interface MaitianRuntimeStatus {
  chromeInstalled: boolean; chromeBinaryPath: string; cdpRunning: boolean; cdpPort: number;
  browserVersion?: string; profileDir: string; openTabsCount: number;
  extensionInstalledInWorkspace: boolean; extensionPath: string;
  obsidianVaultDetected: boolean; obsidianVaultPath: string;
  proxyConfig?: MaitianProxyConfig;
}
export interface LaunchMaitianChromeOptions { cdpPort?: number; openLoginTabs?: boolean; loginPlatforms?: string[]; urls?: string[]; }
export interface LaunchMaitianChromeResult extends MaitianRuntimeStatus { launched: boolean; openedUrls: string[]; }
export interface CreatorLoginStateEntry { loggedIn: boolean; url: string; note: string; }
export interface CreatorLoginStatesResult { cdpRunning: boolean; checkedAt?: string; states: Record<string, CreatorLoginStateEntry>; }
export interface OpenedPublishPlatformItem { platform: string; name: string; uploadUrl: string; tabId?: string; }
export interface OpenPublishTabsResult { success: boolean; bundleDir: string; openedPlatforms: OpenedPublishPlatformItem[]; message: string; }
export interface MaitianFollowerDayPoint { day: string; total: number; }
export interface MaitianFollowerEntry { total: number | null; todayNet?: number | null; history: MaitianFollowerDayPoint[]; collectedAt: string; status: string; }
export interface MaitianPostDelta24h {
  views: number | null;
  likes: number | null;
  favorites: number | null;
  comments: number | null;
  shares: number | null;
  newFollowers: number | null;
}
export interface MaitianPostMetricEntry {
  projectId: string; variantId: string; platform: string; title: string; url: string;
  views: number | null; likes: number | null; comments: number | null; favorites: number | null; shares: number | null;
  collectedAt: string; publishedAt?: string | null; accountName?: string | null; impressions?: number | null;
  ctr?: string | null; avgReadDuration?: string | null; completionRate?: string | null; recommends?: number | null;
  newFollowers?: number | null; sentTotal?: number | null;
  coverUrl?: string | null; autoDiscovered?: boolean; firstDiscoveredAt?: string | null;
  delta24h?: MaitianPostDelta24h | null;
  source?: 'creator_backend' | 'public_page' | 'public_fallback' | string; note?: string | null; extra?: Record<string, any>;
}
export interface MaitianAnalyticsPayload { updatedAt: string | null; followers: Record<string, MaitianFollowerEntry>; postMetrics: MaitianPostMetricEntry[]; }
export interface CollectMaitianAnalyticsOptions { platforms?: string[]; xHandle?: string; cdpPort?: number; }
export interface CollectMaitianAnalyticsResult extends MaitianAnalyticsPayload { success: boolean; cdpRunning: boolean; error?: string; }
export interface CollectSinglePostOptions { url: string; title?: string; platform?: string; projectId?: string; variantId?: string; save?: boolean; cdpPort?: number; }
export interface CollectSinglePostResult {
  success: boolean; cdpRunning: boolean; platform: MaitianMetricPlatformId | null;
  loginRequired?: boolean; loginUrl?: string; metric: MaitianPostMetricEntry | null;
  postMetrics?: MaitianPostMetricEntry[]; updatedAt?: string | null; error?: string;
}

const DEFAULT_CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OBSIDIAN_VAULT_PATH = '/Applications/个人数据库';
const ANALYTICS_FILENAME = 'maitian_analytics.json';
const PROXY_CONFIG_FILENAME = 'maitian_proxy_config.json';

// 国内平台（B站/小红书/抖音/视频号/公众号）及相关静态/鉴权/IP自检域名
const DOMESTIC_PLATFORM_SUFFIXES = [
  'bilibili.com', 'bilivideo.com', 'hdslb.com', 'biliapi.net', 'biliapi.com',
  'xiaohongshu.com', 'xhscdn.com', 'rednote.com',
  'douyin.com', 'douyinpic.com', 'douyinvod.com', 'bytedance.com', 'byteimg.com', 'snssdk.com', 'toutiao.com', 'zjcdn.com',
  'weixin.qq.com', 'qq.com', 'wechat.com', 'qpic.cn', 'qlogo.cn', 'wx.qq.com',
  'pconline.com.cn', 'ipip.net', 'cip.cc', 'ip.cn',
];

function getProxyConfigFilePath() {
  return path.join(getDataDir(), PROXY_CONFIG_FILENAME);
}

export function getMaitianProxyConfig(): MaitianProxyConfig {
  const def: MaitianProxyConfig = { mode: 'bypass_domestic', domesticProxy: '' };
  const fp = getProxyConfigFilePath();
  if (!fs.existsSync(fp)) return def;
  try {
    const raw = JSON.parse(fs.readFileSync(fp, 'utf-8'));
    const mode: MaitianProxyMode = raw?.mode === 'custom_domestic_proxy' || raw?.mode === 'system_default' ? raw.mode : 'bypass_domestic';
    return {
      mode,
      domesticProxy: typeof raw?.domesticProxy === 'string' ? raw.domesticProxy.trim() : '',
      updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : undefined,
    };
  } catch {
    return def;
  }
}

export function saveMaitianProxyConfig(input: Partial<MaitianProxyConfig>): MaitianProxyConfig {
  const cur = getMaitianProxyConfig();
  const mode: MaitianProxyMode = input.mode === 'bypass_domestic' || input.mode === 'custom_domestic_proxy' || input.mode === 'system_default'
    ? input.mode : cur.mode;
  const domesticProxy = input.domesticProxy !== undefined ? String(input.domesticProxy || '').trim() : cur.domesticProxy;
  const next: MaitianProxyConfig = { mode, domesticProxy, updatedAt: new Date().toISOString() };
  fs.writeFileSync(getProxyConfigFilePath(), JSON.stringify(next, null, 2) + '\n', 'utf-8');
  return next;
}

function formatPacProxyDirective(raw: string): string {
  const s = (raw || '').trim();
  if (!s) return 'DIRECT';
  if (/^(PROXY|SOCKS5?|HTTPS)\s+/i.test(s)) return s;
  const m = s.match(/^(socks5h?|socks|https?):\/\/(.+)$/i);
  if (m) {
    const proto = m[1].toLowerCase();
    const hostPort = m[2].replace(/\/.*$/, '');
    if (proto.startsWith('socks')) return `SOCKS5 ${hostPort}; SOCKS ${hostPort}`;
    if (proto === 'https') return `HTTPS ${hostPort}`;
    return `PROXY ${hostPort}`;
  }
  return `PROXY ${s.replace(/\/.*$/, '')}`;
}

export function buildMaitianPacScript(cfg = getMaitianProxyConfig()): string {
  const proxyLine = cfg.mode === 'custom_domestic_proxy' && cfg.domesticProxy
    ? formatPacProxyDirective(cfg.domesticProxy)
    : 'DIRECT';
  const suffixesJson = JSON.stringify(DOMESTIC_PLATFORM_SUFFIXES);
  return `function FindProxyForURL(url, host) {
  if (isPlainHostName(host) || host === '127.0.0.1' || host === 'localhost' || shExpMatch(host, '192.168.*') || shExpMatch(host, '10.*')) {
    return 'DIRECT';
  }
  var list = ${suffixesJson};
  var h = String(host || '').toLowerCase();
  for (var i = 0; i < list.length; i++) {
    var d = list[i];
    if (h === d || (h.length > d.length && h.slice(-(d.length + 1)) === '.' + d)) {
      return ${JSON.stringify(proxyLine)};
    }
  }
  return 'DIRECT';
}
`;
}

function buildChromeProxyArgs(cfg: MaitianProxyConfig): string[] {
  if (cfg.mode === 'bypass_domestic') {
    const rules = ['127.0.0.1', 'localhost', ...DOMESTIC_PLATFORM_SUFFIXES.flatMap((d) => [d, `*.${d}`])];
    return [`--proxy-bypass-list=${rules.join(';')}`];
  }
  if (cfg.mode === 'custom_domestic_proxy' && cfg.domesticProxy) {
    const serverPort = process.env.PORT ? parseInt(process.env.PORT, 10) : 3001;
    return [`--proxy-pac-url=http://127.0.0.1:${serverPort}/api/maitian/pac?t=${Date.now()}`];
  }
  return [];
}
export const LOGIN_URL_RE = /login|passport|signin|accounts\.google\.com|ServiceLogin|\/i\/flow\/login|sso\.douyin\.com/i;
const CREATOR_ALIASES: Record<string, CreatorPlatformId> = {
  xiaohongshu: 'xhs', xhs: 'xhs', twitter: 'x', x: 'x', bilibili: 'bilibili', bili: 'bilibili',
  douyin: 'douyin', channels: 'channels', wechat_channels: 'channels', youtube: 'youtube', yt: 'youtube',
};
const GZH_ALIASES = new Set(['gzh', 'wechat', 'mp', 'weixin', '公众号']);
const URL_PLATFORM_RULES: Array<[RegExp, MaitianMetricPlatformId]> = [
  [/mp\.weixin\.qq\.com/i, 'gzh'], [/bilibili\.com\/video\/BV\w+|b23\.tv/i, 'bilibili'],
  [/youtu\.be\/[\w-]+|youtube\.com\/(?:watch\?v=|shorts\/)[\w-]+/i, 'youtube'],
  [/(?:x|twitter)\.com\/[^/]+\/status\/\d+/i, 'x'], [/xiaohongshu\.com|rednote\.com|xhslink\.com/i, 'xhs'],
  [/douyin\.com|iesdouyin\.com/i, 'douyin'], [/channels\.weixin\.qq\.com|^channels:\/\//i, 'channels'],
];
const DEDUPE_ID_RULES: Array<[string, RegExp]> = [
  ['xhs', /(?:xiaohongshu|rednote)\.com\/(?:explore|discovery\/item|item)\/(\w+)/i],
  ['gzh', /mp\.weixin\.qq\.com\/s\/([A-Za-z0-9_-]+)/i], ['x', /(?:x|twitter)\.com\/[^/]+\/status\/(\d+)/i],
  ['bilibili', /bilibili\.com\/video\/(BV\w+)/i], ['youtube', /(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|shorts\/))([\w-]+)/i],
  ['douyin', /douyin\.com\/video\/(\d+)/i], ['channels', /^channels:\/\/post\/([A-Za-z0-9_-]+)/i],
];

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const getIsolatedProfileDir = () => path.join(getDataDir(), 'maitian-chrome-profile');
const getWorkspaceExtensionPath = () => path.resolve(process.cwd(), 'extensions/maitian-publisher');
const getAnalyticsFilePath = () => path.join(getDataDir(), ANALYTICS_FILENAME);

export function normalizeCdpPort(cdpPort?: number): number {
  const n = typeof cdpPort === 'number' ? Math.trunc(cdpPort) : Number(cdpPort);
  return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : 9333;
}
export function normalizeCreatorPlatformId(raw?: string | null): CreatorPlatformId | null {
  return typeof raw === 'string' ? CREATOR_ALIASES[raw.trim().toLowerCase()] || null : null;
}
export function normalizeMetricPlatformId(raw?: string | null): MaitianMetricPlatformId | null {
  if (!raw || typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase();
  return GZH_ALIASES.has(key) ? 'gzh' : normalizeCreatorPlatformId(key);
}
export function detectMetricPlatformByUrl(rawUrl: string, fallbackPlatform?: string | null): MaitianMetricPlatformId | null {
  const url = (rawUrl || '').trim();
  return URL_PLATFORM_RULES.find(([re]) => re.test(url))?.[1] ?? normalizeMetricPlatformId(fallbackPlatform);
}
export function getMetricPlatformLoginUrl(platform: MaitianMetricPlatformId): string {
  return platform === 'gzh' ? 'https://mp.weixin.qq.com/'
    : platform === 'xhs' ? 'https://creator.xiaohongshu.com/login' : CREATOR_PLATFORMS[platform].homeUrl;
}
function isAllowedHttpUrl(rawUrl: string): boolean {
  try { const p = new URL(rawUrl); return p.protocol === 'https:' || p.protocol === 'http:'; } catch { return false; }
}
function sanitizeLoopbackWsUrl(rawWsUrl: string, expectedPort: number): string {
  const parsed = new URL(rawWsUrl);
  if (parsed.protocol !== 'ws:') throw new Error(`Invalid CDP WebSocket protocol: ${parsed.protocol}`);
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
    throw new Error(`Refusing non-loopback CDP WebSocket host: ${parsed.hostname}`);
  }
  parsed.hostname = '127.0.0.1';
  parsed.port = String(expectedPort);
  return parsed.toString();
}
export async function pollUntil<T>(attempts: number, delayMs: number, fn: (attempt: number) => Promise<T | null | false | undefined>, delayFirst = false): Promise<T | null> {
  for (let i = 0; i < attempts; i++) {
    if (delayFirst) await sleep(delayMs);
    const val = await fn(i);
    if (val) return val;
    if (!delayFirst && i < attempts - 1) await sleep(delayMs);
  }
  return null;
}

// --- Loopback-Only CDP HTTP & WebSocket Client ---
interface CdpVersionInfo { Browser?: string; webSocketDebuggerUrl?: string; [key: string]: unknown; }
interface CdpTargetInfo { id: string; type?: string; title?: string; url?: string; webSocketDebuggerUrl?: string; }

function cdpHttpRequest(port: number, requestPath: string, method: 'GET' | 'PUT' = 'GET', timeoutMs = 1200): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: requestPath, method, headers: { Host: `127.0.0.1:${port}` } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ statusCode: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf-8') }));
      }
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`CDP request timed out after ${timeoutMs}ms (${method} ${requestPath})`)));
    req.on('error', reject);
    req.end();
  });
}

async function cdpJsonRequest<T>(port: number, reqPath: string, method: 'GET' | 'PUT' = 'GET', timeoutMs = 1200): Promise<T | null> {
  try {
    const res = await cdpHttpRequest(port, reqPath, method, timeoutMs);
    return res.statusCode >= 200 && res.statusCode < 300 && res.body ? (JSON.parse(res.body) as T) : null;
  } catch { return null; }
}

export const probeCdpVersion = (port: number, timeoutMs = 1200) => cdpJsonRequest<CdpVersionInfo>(port, '/json/version', 'GET', timeoutMs);
export const listCdpTargets = async (port: number, timeoutMs = 1200): Promise<CdpTargetInfo[]> => {
  const res = await cdpJsonRequest<unknown>(port, '/json/list', 'GET', timeoutMs);
  return Array.isArray(res) ? (res as CdpTargetInfo[]) : [];
};
export const openCdpNewTab = async (port: number, targetUrl: string, timeoutMs = 4000): Promise<CdpTargetInfo | null> => {
  const p = `/json/new?${encodeURI(targetUrl)}`;
  return cdpJsonRequest<CdpTargetInfo>(port, p, 'PUT', timeoutMs);
};
export async function activateCdpTab(port: number, targetId: string, timeoutMs = 2000): Promise<boolean> {
  if (!targetId) return false;
  try {
    const res = await cdpHttpRequest(port, `/json/activate/${encodeURIComponent(targetId)}`, 'GET', timeoutMs);
    return res.statusCode >= 200 && res.statusCode < 300;
  } catch { return false; }
}
export async function closeCdpTab(port: number, targetId: string, timeoutMs = 2000): Promise<void> {
  if (!targetId) return;
  const p = `/json/close/${encodeURIComponent(targetId)}`;
  try {
    const res = await cdpHttpRequest(port, p, 'GET', timeoutMs);
    if (res.statusCode === 405) await cdpHttpRequest(port, p, 'PUT', timeoutMs).catch(() => {});
  } catch {}
}

export class CdpSocketClient {
  private ws: WebSocket;
  private seq = 0;
  private pending = new Map<number, { resolve: (val: any) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }>();

  private constructor(ws: WebSocket, allowDialogs=true) {
    this.ws = ws;
    this.ws.addEventListener('message', (ev: MessageEvent) => {
      try {
        const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
        const waiter = typeof msg.id === 'number' ? this.pending.get(msg.id) : undefined;
        if (waiter) {
          clearTimeout(waiter.timer);
          this.pending.delete(msg.id);
          msg.error ? waiter.reject(new Error(msg.error.message || 'CDP error')) : waiter.resolve(msg.result);
        } else if (allowDialogs && msg.method === 'Page.javascriptDialogOpening') {
          this.send('Page.handleJavaScriptDialog', { accept: true }, 2000, msg.sessionId).catch(() => {});
        }
      } catch {}
    });
    this.ws.addEventListener('close', () => this.rejectAll('CDP WebSocket closed'));
  }

  private rejectAll(reason: string) {
    for (const [, w] of this.pending) { clearTimeout(w.timer); w.reject(new Error(reason)); }
    this.pending.clear();
  }

  static connect(wsUrl: string, port: number, connectTimeoutMs = 3000, allowDialogs=true): Promise<CdpSocketClient> {
    const safeWsUrl = sanitizeLoopbackWsUrl(wsUrl, port);
    return new Promise((resolve, reject) => {
      const sock = new WebSocket(safeWsUrl);
      let settled = false;
      const done = (fn: () => void) => { if (!settled) { settled = true; clearTimeout(timer); fn(); } };
      const timer = setTimeout(() => done(() => { try { sock.close(); } catch {} reject(new Error(`CDP WebSocket connect timeout (${connectTimeoutMs}ms)`)); }), connectTimeoutMs);
      sock.addEventListener('open', () => done(() => resolve(new CdpSocketClient(sock,allowDialogs))));
      sock.addEventListener('error', () => done(() => reject(new Error('Failed to connect to CDP WebSocket'))));
    });
  }

  send<T = any>(method: string, params: Record<string, any> = {}, timeoutMs = 10000, sessionId?: string): Promise<T> {
    if (this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error(`CDP WebSocket not open for ${method}`));
    return new Promise<T>((resolve, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => { if (this.pending.delete(id)) reject(new Error(`CDP command timed out (${method})`)); }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  async evaluate<T = any>(expression: string, timeoutMs = 10000, sessionId?: string, userGesture = false): Promise<T> {
    const res = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture }, timeoutMs, sessionId);
    if (res?.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Runtime.evaluate exception');
    return res?.result?.value as T;
  }

  close(): void { this.rejectAll('CDP client closed'); try { this.ws.close(); } catch {} }
}

export interface TempPageHandle {
  evaluate: <T = any>(expression: string, timeoutMs?: number) => Promise<T>;
  send: <T = any>(method: string, params?: Record<string, any>, timeoutMs?: number) => Promise<T>;
  navigate: (url: string, settleMs?: number) => Promise<void>;
  getCurrentUrl: () => Promise<string>;
}

export async function withTempCdpTab<T>(port: number, initialUrl: string, fn: (page: TempPageHandle) => Promise<T>, options: { settleMs?: number; foreground?: boolean } = {}): Promise<T> {
  const settleMs = options.settleMs ?? 2500;
  const foreground = Boolean(options.foreground);
  let targetId = '', pageWsUrl = '';
  let browserClient: CdpSocketClient | null = null;
  let pageClient: CdpSocketClient | null = null;

  try {
    if (!foreground) {
      const ver = await probeCdpVersion(port, 1500);
      if (ver?.webSocketDebuggerUrl) {
        try {
          browserClient = await CdpSocketClient.connect(ver.webSocketDebuggerUrl, port, 2500);
          const created = await browserClient.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank', background: true }, 4000);
          if (created?.targetId) { targetId = created.targetId; pageWsUrl = `ws://127.0.0.1:${port}/devtools/page/${targetId}`; }
        } catch {} finally { browserClient?.close(); browserClient = null; }
      }
    }
    if (!targetId) {
      const target = await openCdpNewTab(port, 'about:blank', 4000);
      if (!target?.id) throw new Error('无法在麦田专用 Chrome 中创建临时检测标签页');
      targetId = target.id;
      pageWsUrl = target.webSocketDebuggerUrl || `ws://127.0.0.1:${port}/devtools/page/${targetId}`;
    }

    const connectPageClient = async () => {
      pageClient?.close(); pageClient = null;
      const fresh = (await listCdpTargets(port, 1500).catch(() => [])).find((t) => t.id === targetId);
      const client = await CdpSocketClient.connect(fresh?.webSocketDebuggerUrl || pageWsUrl, port, 3000);
      await Promise.all([
        client.send('Page.enable', {}, 4000).catch(() => {}),
        client.send('Runtime.enable', {}, 4000).catch(() => {}),
        client.send('Emulation.setFocusEmulationEnabled', { enabled: true }, 2000).catch(() => {}),
      ]);
      return (pageClient = client);
    };

    const run = async <R>(op: (client: CdpSocketClient) => Promise<R>): Promise<R> => {
      try {
        return await op(pageClient || (await connectPageClient()));
      } catch (err: any) {
        if (/WebSocket not open|WebSocket closed|client closed/i.test(String(err?.message || ''))) {
          await sleep(500);
          return await op(await connectPageClient());
        }
        throw err;
      }
    };

    await connectPageClient();
    const navigate = async (url: string, waitAfterMs = settleMs) => {
      await run((c) => c.send('Page.navigate', { url }, 20000));
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        await sleep(450);
        const info = await run((c) => c.evaluate<{ href: string; state: string }>('({ href: location.href, state: document.readyState })', 2500))
          .catch(() => ({ href: 'about:blank', state: 'loading' }));
        if (info.href !== 'about:blank' && (info.state === 'complete' || info.state === 'interactive')) break;
      }
      if (waitAfterMs > 0) await sleep(waitAfterMs);
    };
    const getCurrentUrl = async () => (await run((c) => c.evaluate<string>('location.href', 3000)).catch(() => '')) || '';

    if (initialUrl && initialUrl !== 'about:blank') await navigate(initialUrl, settleMs);
    return await fn({
      evaluate: <R = any>(expr: string, timeoutMs = 10000) => run((c) => c.evaluate<R>(expr, timeoutMs, undefined, foreground)),
      send: <R = any>(method: string, params: Record<string, any> = {}, timeoutMs = 10000) => run((c) => c.send<R>(method, params, timeoutMs)),
      navigate, getCurrentUrl,
    });
  } finally {
    pageClient?.close();
    browserClient?.close();
    if (targetId) await closeCdpTab(port, targetId, 2000);
  }
}

export function withLoginGuardedTab<T>(port: number, url: string, onLoginRedirect: T, fn: (page: TempPageHandle) => Promise<T>, options: { settleMs?: number; foreground?: boolean } = {}): Promise<T> {
  return withTempCdpTab(port, url, async (page) => (LOGIN_URL_RE.test(await page.getCurrentUrl()) ? onLoginRedirect : fn(page)), options);
}

// --- 1 & 2. Runtime Status & Chrome Launcher ---
export async function getMaitianRuntimeStatus(cdpPort = 9333): Promise<MaitianRuntimeStatus> {
  const port = normalizeCdpPort(cdpPort);
  const extensionPath = getWorkspaceExtensionPath();
  const proxyConfig = getMaitianProxyConfig();
  const base: MaitianRuntimeStatus = {
    chromeInstalled: fs.existsSync(DEFAULT_CHROME_BIN), chromeBinaryPath: DEFAULT_CHROME_BIN,
    cdpRunning: false, cdpPort: port, profileDir: getIsolatedProfileDir(), openTabsCount: 0,
    extensionInstalledInWorkspace: fs.existsSync(path.join(extensionPath, 'manifest.json')), extensionPath,
    obsidianVaultDetected: fs.existsSync(OBSIDIAN_VAULT_PATH), obsidianVaultPath: OBSIDIAN_VAULT_PATH,
    proxyConfig,
  };
  const versionInfo = await probeCdpVersion(port, 1200);
  if (!versionInfo) return base;
  const pageTargets = (await listCdpTargets(port, 1200)).filter((t) => !t.type || t.type === 'page');
  return { ...base, cdpRunning: true, browserVersion: typeof versionInfo.Browser === 'string' ? versionInfo.Browser : undefined, openTabsCount: pageTargets.length };
}

// A listening port alone does not establish that it belongs to the isolated
// workbench profile. Do not send browser actions to a different Chrome.
export async function assertMaitianProfile(port: number) {
  if (process.platform !== 'darwin') throw new Error('此工作台需要本机的麦田专用 Chrome。');
  const run = promisify(execFile);
  try {
    const { stdout } = await run('/usr/sbin/lsof', ['-nP', '-t', `-iTCP:${port}`, '-sTCP:LISTEN'], { timeout: 4000 });
    const pid = stdout.trim();
    if (!/^\d+$/.test(pid)) throw new Error();
    // launchd may provide no locale. macOS ps then escapes the Chinese
    // profile path as M-... bytes, even for the correct Chrome process.
    // Ask only ps for UTF-8, keeping all binary/port/profile checks intact.
    const result = await run('/bin/ps', ['-ww', '-p', pid, '-o', 'command='], {
      timeout: 3000, env: { LC_ALL: 'en_US.UTF-8' },
    });
    const command = result.stdout.trim() + ' ';
    if (!command.startsWith(DEFAULT_CHROME_BIN + ' ') ||
        !command.includes(` --user-data-dir=${getIsolatedProfileDir()} `) ||
        !command.includes(` --remote-debugging-port=${port} `)) throw new Error();
    return pid;
  } catch { throw new Error('无法确认端口归属麦田专用 Chrome，已保留其他浏览器窗口。请检查专用浏览器。'); }
}

export async function closeMaitianChrome(cdpPort = 9333): Promise<boolean> {
  const port = normalizeCdpPort(cdpPort);
  const ver = await probeCdpVersion(port, 1200);
  if (!ver?.webSocketDebuggerUrl) return true;
  await assertMaitianProfile(port);
  let client: CdpSocketClient | null = null;
  try {
    client = await CdpSocketClient.connect(ver.webSocketDebuggerUrl, port, 2000);
    await client.send('Browser.close', {}, 3000).catch(() => {});
  } catch {} finally {
    client?.close();
  }
  for (let i = 0; i < 16; i++) {
    await sleep(250);
    if (!(await probeCdpVersion(port, 600))) return true;
  }
  return !(await probeCdpVersion(port, 600));
}

export async function launchMaitianChrome(options?: LaunchMaitianChromeOptions): Promise<LaunchMaitianChromeResult> {
  const port = normalizeCdpPort(options?.cdpPort);
  const profileDir = getIsolatedProfileDir();
  fs.mkdirSync(profileDir, { recursive: true });
  if (!fs.existsSync(DEFAULT_CHROME_BIN)) throw new Error(`未检测到 Google Chrome（预期路径：${DEFAULT_CHROME_BIN}）`);

  const extensionPath = getWorkspaceExtensionPath();
  const proxyConfig = getMaitianProxyConfig();
  let launched = false;
  let versionInfo = await probeCdpVersion(port, 1200);
  if (!versionInfo) {
    const args = [
      `--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1', `--user-data-dir=${profileDir}`,
      '--no-first-run', '--no-default-browser-check', '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--window-size=1480,960',
      ...buildChromeProxyArgs(proxyConfig),
      ...(fs.existsSync(path.join(extensionPath, 'manifest.json')) ? [`--load-extension=${extensionPath}`] : []),
    ];
    spawn(DEFAULT_CHROME_BIN, args, { detached: true, stdio: 'ignore' }).unref();
    launched = true;
    versionInfo = await pollUntil(20, 250, () => probeCdpVersion(port, 800), true);
  }

  if (versionInfo) await assertMaitianProfile(port);
  const urlsToOpen: string[] = options?.openLoginTabs ? (options.loginPlatforms
    ? requestedPlatforms({}, options.loginPlatforms) : CREATOR_PLATFORM_ORDER).map(id => loginMeta(id).homeUrl) : [];
  for (const rawUrl of Array.isArray(options?.urls) ? options.urls : []) {
    if (typeof rawUrl === 'string' && isAllowedHttpUrl(rawUrl) && !urlsToOpen.includes(rawUrl)) {
      const u = new URL(rawUrl);
      if (u.protocol !== 'https:' || !['mp.weixin.qq.com', ...CREATOR_PLATFORM_ORDER.map(id => new URL(CREATOR_PLATFORMS[id].homeUrl).hostname),
        'www.youtube.com', 'www.xiaohongshu.com'].includes(u.hostname)) throw new Error('只允许打开创作者后台。');
      urlsToOpen.push(rawUrl);
    }
  }
  const openedUrls: string[] = [];
  if (versionInfo) {
    const pages = urlsToOpen.length ? await listCdpTargets(port) : [];
    for (const url of urlsToOpen) {
      const open = pages.find(p => p.type === 'page' && (p.url === url || (options?.openLoginTabs && p.url?.startsWith(new URL(url).origin + '/'))));
      if (!open && await openCdpNewTab(port, url, 4000)) openedUrls.push(url);
    }
  }
  return { ...(await getMaitianRuntimeStatus(port)), launched, openedUrls };
}

export async function restartMaitianChrome(cdpPort = 9333): Promise<LaunchMaitianChromeResult> {
  const port = normalizeCdpPort(cdpPort);
  await closeMaitianChrome(port);
  await sleep(400);
  return launchMaitianChrome({ cdpPort: port, openLoginTabs: false });
}

export function isChinaLocationText(loc: string): boolean {
  if (/澳门|香港|台湾|澳門|臺灣|台灣|Macau|Macao|Hong Kong|Taiwan|美国|日本|新加坡|韩国|德国|英国|法国|加拿大|澳大利亚|United States/i.test(loc)) return false;
  return /中国|北京|上海|天津|重庆|浙江|江苏|广东|福建|山东|河南|河北|湖北|湖南|四川|陕西|安徽|辽宁|吉林|黑龙江|山西|江西|云南|贵州|广西|海南|甘肃|青海|宁夏|新疆|西藏|内蒙古|杭州|深圳|广州|成都|南京|苏州|武汉|西安|\bCN\b|\bChina\b/i.test(loc || '');
}

async function probeOneExitIp(port: number, kind: 'domestic' | 'global', fallback = false): Promise<MaitianExitIpProbe> {
  const url = fallback ? 'https://myip.ipip.net/' : kind === 'domestic'
    ? 'https://whois.pconline.com.cn/ipJson.jsp?json=true'
    : 'https://ipwho.is/';
  try {
    return await withTempCdpTab(port, url, async (page) => {
      if (new URL(await page.getCurrentUrl()).origin !== new URL(url).origin) throw new Error('出口检测站重定向');
      const raw = await page.evaluate<string>('document.body?.innerText || ""', 6000).catch(() => '');
      const trimmed = (raw || '').trim();
      if (!trimmed) return { ok: false, ip: '', location: '', isChina: false, source: url, error: '未获取到返回内容' };
      try {
        const j = JSON.parse(trimmed);
        if (kind === 'domestic') {
          const ip = String(j.ip || '').trim();
          const loc = [j.pro, j.city, j.addr].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
          const isChina = isChinaLocationText(loc);
          return { ok: Boolean(ip && loc && !loc.includes('�')), ip, location: loc || '未知地区', isChina, source: 'pconline' };
        }
        const ip = String(j.ip || '').trim();
        const loc = [j.country, j.region, j.city].filter(Boolean).join(' · ').trim();
        const isChina = j.country_code === 'CN' || isChinaLocationText(loc);
        return { ok: Boolean(ip), ip, location: loc || '未知地区', isChina, source: 'ipwho.is' };
      } catch {
        const ipMatch = trimmed.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/);
        const ip = ipMatch ? ipMatch[0] : '';
        const location = fallback ? trimmed.split('来自于').at(1)?.trim().slice(0, 64) || '' : '';
        return { ok: Boolean(ip && location), ip, location, isChina: isChinaLocationText(location), source: url };
      }
    }, { settleMs: 150 });
  } catch (err: any) {
    return { ok: false, ip: '', location: '', isChina: false, source: url, error: err?.message || '检测失败' };
  }
}

export async function probeDomesticPair(port: number) {
  return Promise.all([probeOneExitIp(port, 'domestic'), probeOneExitIp(port, 'domestic', true)]);
}

export async function probeDomesticRoute(port: number) {
  const result = await probeOneExitIp(port, 'domestic');
  return result.ok ? result : probeOneExitIp(port, 'domestic', true);
}

export async function probeMaitianChromeExitIps(cdpPort = 9333): Promise<MaitianExitIpCheckResult> {
  const port = normalizeCdpPort(cdpPort);
  const proxyConfig = getMaitianProxyConfig();
  if (!(await probeCdpVersion(port, 1200))) {
    return {
      cdpRunning: false, proxyConfig, domestic: null, global: null,
      verdict: 'not_running', summary: '麦田专用 Chrome 尚未启动，请先点击「应用并重启专用 Chrome」',
    };
  }
  await assertMaitianProfile(port);
  const [domestic, global] = await Promise.all([
    probeDomesticRoute(port),
    probeOneExitIp(port, 'global'),
  ]);
  let verdict: MaitianExitIpCheckResult['verdict'] = 'unknown';
  let summary = '';
  if (domestic.ok && domestic.isChina) {
    verdict = 'ok_split';
    summary = '国内检测站返回中国大陆出口。各平台可能采用不同线路和属地判断，检测结果仅供参考。';
  } else if (domestic.ok && !domestic.isChina) {
    verdict = 'tun_captured';
    summary = '国内检测站没有返回中国大陆出口。请检查 VPN 的规则分流及国内域名直连设置，再测一次。';
  } else {
    verdict = 'unknown';
    summary = `国内出口 IP 探测失败：${domestic.error || '请检查网络连通性'}`;
  }
  return { cdpRunning: true, checkedAt: new Date().toISOString(), proxyConfig, domestic, global, verdict, summary };
}

// --- 3. Read-Only Creator Login State Check (SSO-Safe + Fast Existing-Tab Reuse) ---
interface LoginProbeSpec { expr: string; timeoutMs?: number; readyNote: string; wallNote: string; hostRe: RegExp; }

const loginMeta = (id: MaitianMetricPlatformId) => id === 'gzh'
  ? { name: '公众号', homeUrl: 'https://mp.weixin.qq.com/' } : CREATOR_PLATFORMS[id];
const LOGIN_PROBES: Record<MaitianMetricPlatformId, LoginProbeSpec> = {
  gzh: {
    readyNote: '公众号后台已登录', wallNote: '公众号页面显示扫码登录，请在麦田专用浏览器验证', hostRe: /^https:\/\/mp\.weixin\.qq\.com\//i,
    expr: wechatState,
  },
  bilibili: {
    timeoutMs: 5000, readyNote: 'B站创作中心已登录', wallNote: '未登录 B站创作中心，请在专用 Chrome 中扫码登录',
    hostRe: /member\.bilibili\.com/i,
    expr: `(() => {
      if (location.hostname !== 'member.bilibili.com') return { ready: false };
      if (document.querySelector('.bcc-upload-wrapper, .nav-upload-btn, .header-avatar, input[placeholder*="稿件标题"], input[type=file][accept*="mp4" i]')) return { ready: true, note: 'B站创作中心已登录' };
      return fetch('/x/web/index/stat', { credentials: 'include' }).then(r => r.json()).then(d => ({ ready: !!(d && d.code === 0), loginWall: !!(d && (d.code === -101 || d.code === -111)), note: d && d.code === 0 ? 'B站创作中心已登录' : '' })).catch(() => ({ ready: false }));
    })()`,
  },
  xhs: {
    readyNote: '小红书创作者中心已登录', wallNote: '页面显示登录框，请在专用 Chrome 扫码登录小红书创作者中心',
    hostRe: /creator\.xiaohongshu\.com/i,
    expr: `(() => {
      const t = document.body?.innerText || '';
      const hasWork = /发布笔记|发布视频|内容管理|笔记管理|数据看板|创作服务|创作者服务/.test(t) || !!document.querySelector('input[type=file], .publish-video, [class*=avatar], .creator-header, .side-bar');
      const loginWall = !hasWork && /短信登录|扫码登录|手机号登录|登录小红书/.test(t);
      return { loginWall, ready: !loginWall && hasWork };
    })()`,
  },
  douyin: {
    readyNote: '抖音创作者中心已登录', wallNote: '页面显示扫码登录框，请在专用 Chrome 使用抖音 App 扫码登录',
    hostRe: /creator\.douyin\.com/i,
    expr: `(() => {
      const t = document.body?.innerText || '';
      const hasWork = /发布作品|高清发布|作品管理|内容管理|粉丝总数|创作中心|上传视频/.test(t) || !!document.querySelector('input[type=file], [class*=semi-navigation], [class*=avatar]');
      const loginWall = !hasWork && /扫码登录/.test(t) && /验证码登录|密码登录|抖音APP|我是创作者/.test(t);
      return { loginWall, ready: !loginWall && hasWork };
    })()`,
  },
  channels: {
    readyNote: '视频号助手已登录', wallNote: '未登录视频号助手，请在专用 Chrome 使用微信扫码登录',
    hostRe: /channels\.weixin\.qq\.com/i,
    expr: `(() => {
      const sr = document.querySelector('wujie-app')?.shadowRoot;
      const c = (document.body?.innerText || '') + ' ' + (sr?.textContent || '');
      const hasWork = /发表视频|发表动态|内容管理|关注者|数据中心|首页/.test(c) || !!((sr || document).querySelector('input[type=file], .finder-nickname, .post-create'));
      const loginWall = !hasWork && /微信扫码登录|扫描二维码|请使用微信扫码/.test(c);
      return { loginWall, ready: !loginWall && hasWork };
    })()`,
  },
  youtube: {
    readyNote: 'YouTube Studio 已登录', wallNote: '未登录 YouTube Studio',
    hostRe: /(?:studio|www)\.youtube\.com/i,
    expr: `(() => {
      const ready = (location.hostname === 'studio.youtube.com' && (/\\/channel\\//.test(location.href) || !!document.querySelector('ytcp-header, #create-icon, ytcp-navigation-drawer, input[type=file][name=Filedata]')))
        || !!document.querySelector('input[type=file][name=Filedata]');
      return { ready };
    })()`,
  },
  x: {
    readyNote: 'X 账号已登录', wallNote: '未登录 X，请在专用 Chrome 中登录账号',
    hostRe: /(?:^|\.)(?:x|twitter)\.com/i,
    expr: `(() => {
      const ready = !!document.querySelector('a[data-testid="AppTabBar_Profile_Link"], [data-testid="SideNav_AccountSwitcher_Button"], [data-testid="SideNav_NewTweet_Button"], [data-testid="tweetTextarea_0"]');
      const loginWall = !ready && /Sign in to X|登录 X|Log in|Create account|注册/i.test(document.body?.innerText || '');
      return { loginWall, ready };
    })()`,
  },
};

async function probeExistingOpenTab(port: number, target: CdpTargetInfo, probe: LoginProbeSpec): Promise<CreatorLoginStateEntry | null> {
  if (!target.webSocketDebuggerUrl || LOGIN_URL_RE.test(target.url || '')) return null;
  let client: CdpSocketClient | null = null;
  try {
    client = await CdpSocketClient.connect(target.webSocketDebuggerUrl, port, 1500);
    const res = await client.evaluate<{ loginWall?: boolean; ready?: boolean; note?: string }>(probe.expr, 2500).catch(() => null);
    if (res?.ready) return { loggedIn: true, url: target.url || '', note: res.note || probe.readyNote };
    return null;
  } catch {
    return null;
  } finally {
    client?.close();
  }
}

async function checkSinglePlatformLogin(port: number, platformId: MaitianMetricPlatformId, existingTargets: CdpTargetInfo[]): Promise<CreatorLoginStateEntry> {
  const meta = loginMeta(platformId);
  const probe = LOGIN_PROBES[platformId];

  // Fast path: reuse already-open logged-in tab (<300ms, zero flicker)
  const existing = existingTargets.find((t) => (!t.type || t.type === 'page') && acceptsPage(platformId, t.url));
  if (existing) {
    const fast = await probeExistingOpenTab(port, existing, probe);
    if (fast) return fast;
  }

  try {
    return await withTempCdpTab(port, meta.homeUrl, async (page) => {
      let loginRedirectHits = 0;
      let loginWallHits = 0;
      const matched = await pollUntil<CreatorLoginStateEntry>(12, 850, async () => {
        const info = await page.evaluate<{ href: string; readyState: string }>('({ href: location.href, readyState: document.readyState })', 2500).catch(() => null);
        const currentUrl = info?.href || '';
        const isSettled = info?.readyState === 'complete';
        if (!currentUrl || currentUrl === 'about:blank') return null;

        // SSO-safe: require 3 consecutive settled hits on LOGIN_URL before failing (prevents false fail on passive Google/Bilibili/Douyin OAuth bounce)
        if (LOGIN_URL_RE.test(currentUrl)) {
          if (isSettled) loginRedirectHits += 1;
          if (loginRedirectHits >= 3) {
            return { loggedIn: false, url: currentUrl, note: `未登录（已停留在登录页，请在专用 Chrome 扫码或登录 ${meta.name}）` };
          }
          return null;
        }
        loginRedirectHits = 0;

        const res = await page.evaluate<{ loginWall?: boolean; ready?: boolean; note?: string }>(probe.expr, probe.timeoutMs ?? 3500).catch(() => null);
        if (res?.ready) return { loggedIn: true, url: currentUrl, note: res.note || probe.readyNote };
        if (res?.loginWall) {
          loginWallHits += 1;
          if (loginWallHits >= 3) return { loggedIn: false, url: currentUrl, note: probe.wallNote };
          return null;
        }
        loginWallHits = 0;
        return null;
      });
      if (matched) return matched;
      const finalUrl = (await page.getCurrentUrl()) || meta.homeUrl;
      return {
        loggedIn: false, url: finalUrl,
        note: LOGIN_URL_RE.test(finalUrl)
          ? `未登录（停留在登录页，请在专用 Chrome 扫码登录 ${meta.name}）`
          : `未检测到 ${meta.name} 已登录工作台标识（可能需要扫码登录或网络加载较慢）`,
      };
    }, { settleMs: 1000 });
  } catch (err: any) {
    return { loggedIn: false, url: meta.homeUrl, note: `检测异常：${err?.message || '连接超时'}` };
  }
}

export async function checkCreatorLoginStates(cdpPort = 9333, platforms?: string[]): Promise<CreatorLoginStatesResult> {
  const port = normalizeCdpPort(cdpPort);
  if (!(await probeCdpVersion(port, 1200))) return { cdpRunning: false, states: {} };
  await assertMaitianProfile(port);
  const existingTargets = await listCdpTargets(port, 1500).catch(() => []);
  const states: Record<string, CreatorLoginStateEntry> = {};
  const ids: MaitianMetricPlatformId[] = platforms ? requestedPlatforms({}, platforms) : CREATOR_PLATFORM_ORDER;
  const entries = await Promise.all(ids.map(async id => [id, await checkSinglePlatformLogin(port, id, existingTargets)] as const));
  for (const [id, entry] of entries) states[id] = { ...entry, url: loginMeta(id).homeUrl };
  return { cdpRunning: true, checkedAt: new Date().toISOString(), states };
}

// --- 4. Open Upload Tabs for Maitian Bundle (Never Auto-Submits!) ---
export async function openPublishTabsForBundle(bundleDir: string, platforms?: string[], cdpPort = 9333): Promise<OpenPublishTabsResult> {
  const port = normalizeCdpPort(cdpPort);
  if (!bundleDir || typeof bundleDir !== 'string') throw new Error('缺少发布工程目录路径 (bundleDir)');
  const resolvedDir = bundleDirectory(bundleDir);
  const requestedIds = requestedPlatforms(bundleConfig(resolvedDir), platforms);
  const publishJson = await prepareOpen(resolvedDir, requestedIds);
  await launchMaitianChrome({ cdpPort: port, openLoginTabs: false });
  const openedPlatforms: OpenedPublishPlatformItem[] = [];
  for (const id of requestedIds) {
    const meta = id === 'gzh' ? { name: '公众号', uploadUrl: 'https://mp.weixin.qq.com/' } : CREATOR_PLATFORMS[id];
    const platCfg = publishJson.platforms[id] || {};
    let uploadUrl = meta.uploadUrl;
    if (id === 'x') {
      const videoRel = platCfg.video || publishJson.video;
      const hasVideo = Boolean(typeof videoRel === 'string' && fs.existsSync(path.join(resolvedDir, videoRel)));
      const isLongArticle = platCfg.mode === 'article' || platCfg.mode === 'article+quote'
        || platCfg.format === 'long_article' || (!hasVideo && typeof platCfg.text === 'string' && platCfg.text.length > 500);
      uploadUrl = isLongArticle ? 'https://x.com/compose/articles' : 'https://x.com/compose/post';
    }
    const target = await openCdpNewTab(port, uploadUrl, 4000);
    if (target?.id) openedPlatforms.push({ platform: id, name: meta.name, uploadUrl, tabId: target.id });
  }
  const namesText = openedPlatforms.map((p) => p.name).join('、') || '无匹配平台';
  const message = openedPlatforms.length > 0
    ? `已在麦田专用 Chrome 打开 ${openedPlatforms.length} 个上传页（${namesText}）。请在浏览器右侧「麦田发布助手」侧边栏选择工程目录「${resolvedDir}」自动填表，人工核对原创声明与定时设置后手动点击最终发布（系统绝不自动点发布）。`
    : 'publish.json 中没有可打开的目标平台（可能均已标记 skip 或未勾选对应平台）。';
  return { success: true, bundleDir: resolvedDir, openedPlatforms, message };
}

// --- 5. Analytics Persistence & Parsing Helpers ---
export function getSavedMaitianAnalytics(): MaitianAnalyticsPayload {
  const empty: MaitianAnalyticsPayload = { updatedAt: null, followers: {}, postMetrics: [] };
  const filePath = getAnalyticsFilePath();
  if (!fs.existsSync(filePath)) return empty;
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    return {
      updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : null,
      followers: raw?.followers && typeof raw.followers === 'object' ? raw.followers : {},
      postMetrics: Array.isArray(raw?.postMetrics) ? raw.postMetrics : [],
    };
  } catch { return empty; }
}

export function saveMaitianAnalytics(payload: MaitianAnalyticsPayload): void {
  const filePath = getAnalyticsFilePath();
  const tmpPath = `${filePath}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 7)}`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf-8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
    throw err;
  }
}

export function parseMetricNumber(raw: unknown): number | null {
  if (raw == null) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? Math.round(raw) : null;
  const match = String(raw).replace(/,/g, '').trim().match(/^(-?[\d.]+)\s*(万|亿|K|M|w)?/i);
  if (!match) return null;
  const mult: Record<string, number> = { 万: 1e4, w: 1e4, 亿: 1e8, k: 1e3, m: 1e6 };
  const val = parseFloat(match[1]) * (mult[(match[2] || '').toLowerCase()] || 1);
  return Number.isFinite(val) ? Math.round(val) : null;
}

const toDateKey = (input: number | string) => {
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.trim())) return input.trim();
  const d = new Date(input);
  return Number.isNaN(d.getTime()) ? getShanghaiDateKey() : getShanghaiDateKey(d);
};

export function shiftDateKeyDays(dateKey: string, deltaDays: number): string {
  const m = dateKey.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return dateKey;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export function formatShanghaiDateTime(raw: string | number): string {
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? String(raw) : d.toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

export function mergeFollowerHistory(existing: MaitianFollowerDayPoint[], incoming: MaitianFollowerDayPoint[], todayKey: string, todayTotal: number): MaitianFollowerDayPoint[] {
  const byDay = new Map<string, number>();
  for (const pt of existing || []) if (pt?.day && Number.isFinite(pt.total)) byDay.set(pt.day, pt.total);
  for (const pt of incoming || []) if (pt?.day && Number.isFinite(pt.total) && !byDay.has(pt.day)) byDay.set(pt.day, pt.total);
  byDay.set(todayKey, todayTotal);
  return Array.from(byDay.entries()).map(([day, total]) => ({ day, total })).sort((a, b) => a.day.localeCompare(b.day)).slice(-90);
}

export function buildPostMetricDedupeKey(entry: { variantId?: string; url?: string; platform?: string }): string {
  if (entry.variantId) return entry.variantId;
  const rawUrl = (entry.url || '').trim();
  if (!rawUrl) return '';
  for (const [prefix, re] of DEDUPE_ID_RULES) {
    const id = (rawUrl.match(re) || [])[1];
    if (id) return `${prefix}:${id}`;
  }
  return rawUrl.replace(/\/+$/, '');
}

// --- 6. Follower Collectors ---
interface RawFollowerCollectOutcome { status: 'ok' | 'login_required' | 'empty' | string; total: number | null; todayNet?: number | null; history: MaitianFollowerDayPoint[]; detectedHandle?: string; }
const FOLLOWER_LOGIN_REQUIRED: RawFollowerCollectOutcome = { status: 'login_required', total: null, history: [] };
const FOLLOWER_EMPTY: RawFollowerCollectOutcome = { status: 'empty', total: null, history: [] };

export const CHANNELS_SHADOW_TEXT_EXPR = `(() => {
  const R = document.querySelector('wujie-app')?.shadowRoot; if (!R) return '';
  const w = document.createTreeWalker(R, NodeFilter.SHOW_TEXT), out = [];
  for (let n; (n = w.nextNode()); ) { const p = n.parentElement; if (p && /STYLE|SCRIPT/.test(p.tagName)) continue; const v = (n.textContent || '').trim().replace(/\\s+/g, ' '); if (v) out.push(v); }
  return out.join(' | ');
})()`;

const FOLLOWER_COLLECTORS: Record<CreatorPlatformId, (port: number, xHandle?: string) => Promise<RawFollowerCollectOutcome>> = {
  bilibili: (port) => withLoginGuardedTab(port, 'https://member.bilibili.com/platform/home', FOLLOWER_LOGIN_REQUIRED, async (page) => {
    const r = await page.evaluate<any>(`Promise.all([
      fetch('/x/web/index/stat', { credentials: 'include' }).then(r => r.json()).catch(() => null),
      fetch('/x/web/data/v2/overview/stat/graph?period=2&s_locale=zh_CN&type=fan', { credentials: 'include' }).then(r => r.json()).catch(() => null)
    ]).then(([a, b]) => ({ code: a?.code, total: a?.data?.total_fans ?? null, inc: a?.data?.incr_fans ?? null, tend: b?.data?.tendency || [] }))`);
    if (r?.code === -101) return FOLLOWER_LOGIN_REQUIRED;
    if (r?.total == null) return FOLLOWER_EMPTY;
    const total = Number(r.total), todayNet = r.inc != null ? Number(r.inc) : 0, todayKey = getShanghaiDateKey();
    let running = total - todayNet;
    const history = (Array.isArray(r.tend) ? r.tend : [])
      .map((i: any) => ({ day: toDateKey(Number(i.date_key) * 1000), net: Number(i.total_inc || 0) }))
      .filter((h: any) => h.day < todayKey).sort((a: any, b: any) => (a.day < b.day ? 1 : -1))
      .map((i: any) => { const pt = { day: i.day, total: running }; running -= i.net; return pt; });
    return { status: 'ok', total, todayNet, history };
  }),

  douyin: (port) => withLoginGuardedTab(port, 'https://creator.douyin.com/creator-micro/home', FOLLOWER_LOGIN_REQUIRED, async (page) => {
    if (await page.evaluate<boolean>(`/扫码登录/.test(document.body.innerText) && /验证码登录|密码登录/.test(document.body.innerText)`).catch(() => false)) return FOLLOWER_LOGIN_REQUIRED;
    await sleep(1200);
    const total = parseMetricNumber(await page.evaluate<any>(`fetch('/web/api/media/user/info/', { credentials: 'include' }).then(r => r.json()).then(x => x?.user?.follower_count ?? null).catch(() => null)`));
    return total == null ? FOLLOWER_EMPTY : { status: 'ok', total, history: [] };
  }),

  xhs: (port) => withLoginGuardedTab(port, 'https://creator.xiaohongshu.com/statistics/fans-data', FOLLOWER_LOGIN_REQUIRED, async (page) => {
    await sleep(1500);
    const r = await page.evaluate<any>(`fetch('/api/galaxy/creator/data/fans/overall_new', { credentials: 'include' }).then(r => r.json()).then(x => {
      const d = x?.data?.thirty; if (!d) return null;
      const rise = d.rise_fans_list || [], leave = d.leave_fans_list || [];
      const lr = rise.length ? rise[rise.length - 1].count : null, ll = leave.length ? leave[leave.length - 1].count : null;
      return { total: d.fans_count, todayNet: lr != null && ll != null ? lr - ll : null, list: (d.fans_list || []).map(i => ({ date: i.date, total: i.count })) };
    }).catch(() => null)`);
    if (!r || r.total == null) return FOLLOWER_EMPTY;
    const history = (Array.isArray(r.list) ? r.list : [])
      .map((i: any) => ({ day: toDateKey(i.date), total: Number(i.total) }))
      .filter((pt: MaitianFollowerDayPoint) => Number.isFinite(pt.total));
    return { status: 'ok', total: Number(r.total), todayNet: r.todayNet != null ? Number(r.todayNet) : null, history };
  }),

  channels: (port) => withLoginGuardedTab(port, 'https://channels.weixin.qq.com/platform/statistic/follower', FOLLOWER_LOGIN_REQUIRED, async (page) => {
    let text = '';
    const state = await pollUntil<'wall' | 'ready'>(7, 1600, async () => {
      text = (await page.evaluate<string>(CHANNELS_SHADOW_TEXT_EXPR).catch(() => '')) || '';
      return /微信扫码登录|扫描二维码/.test(text) ? 'wall' : /关注者总数 \| \d/.test(text) ? 'ready' : null;
    }, true);
    if (state === 'wall') return FOLLOWER_LOGIN_REQUIRED;
    const total = parseMetricNumber(text.match(/关注者总数 \| ([\d,.万]+)/)?.[1]);
    if (total == null) return FOLLOWER_EMPTY;
    const rows = [...text.matchAll(/(\d{4})\/(\d{1,2})\/(\d{1,2}) \| (-?[\d,]+) \| ([\d,]+) \| ([\d,]+) \| ([\d,]+)/g)];
    const history: MaitianFollowerDayPoint[] = [];
    let latestNet: number | null = null;
    for (const [idx, m] of rows.entries()) {
      const rowTotal = parseMetricNumber(m[7]);
      if (idx === 0) latestNet = parseMetricNumber(m[4]);
      if (rowTotal != null) history.push({ day: `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`, total: rowTotal });
    }
    return { status: 'ok', total, todayNet: latestNet, history };
  }, { settleMs: 4000 }),

  youtube: (port) => withLoginGuardedTab(port, 'https://studio.youtube.com/', FOLLOWER_LOGIN_REQUIRED, async (page) => {
    let text = '';
    const state = await pollUntil<'wall' | 'ready'>(6, 1800, async () => {
      if (LOGIN_URL_RE.test(await page.getCurrentUrl())) return 'wall';
      text = (await page.evaluate<string>('document.body.innerText').catch(() => '')) || '';
      return /当前订阅人数|Current subscribers/.test(text) ? 'ready' : null;
    }, true);
    if (state === 'wall') return FOLLOWER_LOGIN_REQUIRED;
    const total = parseMetricNumber(text.match(/(?:当前订阅人数|Current subscribers)\s*\n?\s*([\d,.]+\s*[万KM]?)/)?.[1]);
    return total == null ? FOLLOWER_EMPTY : { status: 'ok', total, history: [] };
  }, { settleMs: 4000 }),

  x: (port, xHandle) => {
    const cleanHandle = (xHandle || '').replace(/^@/, '').replace(/[^a-zA-Z0-9_]/g, '');
    return withLoginGuardedTab(port, cleanHandle ? `https://x.com/${cleanHandle}` : 'https://x.com/home', FOLLOWER_LOGIN_REQUIRED, async (page) => {
      let resolvedHandle = cleanHandle;
      if (!resolvedHandle) {
        const href = await page.evaluate<string>(`(document.querySelector('a[data-testid="AppTabBar_Profile_Link"]') || {}).href || ''`).catch(() => '');
        if (!href) return FOLLOWER_LOGIN_REQUIRED;
        resolvedHandle = (href.split('/').filter(Boolean).pop() || '').replace(/[^a-zA-Z0-9_]/g, '');
        if (!resolvedHandle) return FOLLOWER_EMPTY;
        await page.navigate(`https://x.com/${resolvedHandle}`, 3500);
      }
      const raw = await pollUntil<string>(6, 1500, () => page.evaluate<string>(`(document.querySelector('a[href$="/verified_followers"], a[href$="/followers"]') || {}).innerText || ''`).catch(() => ''), true);
      const total = parseMetricNumber((raw || '').replace(/\n/g, ' '));
      return total == null ? { ...FOLLOWER_EMPTY, detectedHandle: resolvedHandle } : { status: 'ok', total, history: [], detectedHandle: resolvedHandle };
    }, { settleMs: 3500 });
  },
};

// --- 7. Single Post Metric Collectors (7 Platforms) ---
type PostMetricBase = { projectId: string; variantId: string; platform: string; title: string; url: string };
type PostMetricBody = Omit<MaitianPostMetricEntry, 'collectedAt'>;
interface InternalSingleCollectOutcome { metric: PostMetricBody | null; loginRequired?: boolean; loginUrl?: string; error?: string; }

const NULL_STATS = { views: null, likes: null, comments: null, favorites: null, shares: null } as const;
const makeMetric = (base: PostMetricBase, overrides: Partial<PostMetricBody>): PostMetricBody => ({ ...base, ...NULL_STATS, ...overrides });
const loginOutcome = (platform: MaitianMetricPlatformId, error: string, metric: PostMetricBody | null = null): InternalSingleCollectOutcome =>
  ({ metric, loginRequired: true, loginUrl: getMetricPlatformLoginUrl(platform), error });

export async function resolveWeChatMpToken(port: number): Promise<string | null> {
  for (const t of await listCdpTargets(port, 1500)) {
    const m = /mp\.weixin\.qq\.com/i.test(t.url || '') ? (t.url || '').match(/[?&]token=(\d+)/) : null;
    if (m?.[1]) return m[1];
  }
  return withTempCdpTab<string | null>(port, 'https://mp.weixin.qq.com/', (page) =>
    pollUntil<string>(4, 900, async () => ((await page.getCurrentUrl()).match(/[?&]token=(\d+)/) || [])[1] || null), { settleMs: 2500 }
  ).catch(() => null);
}

async function gzhPublicFallbackOutcome(port: number, url: string, base: PostMetricBase, note: string, error: string, loginRequired = false): Promise<InternalSingleCollectOutcome> {
  const pubMeta = isAllowedHttpUrl(url) ? await withTempCdpTab(port, url, (page) => page.evaluate<any>(
    `({ title: (document.querySelector('#activity-name')?.innerText || document.title || '').replace(/\\s+/g, ' ').trim(), accountName: (document.querySelector('#js_name')?.innerText || '').trim(), publishedAt: (document.querySelector('#publish_time')?.innerText || '').trim() })`, 6000
  ), { settleMs: 3500 }).catch(() => null) : null;
  const metric = pubMeta && (!loginRequired || pubMeta.title || pubMeta.accountName) ? makeMetric(base, {
    title: pubMeta.title || base.title || '微信公众号文章', accountName: pubMeta.accountName || null,
    publishedAt: pubMeta.publishedAt || null, source: 'public_page', note,
  }) : null;
  return loginRequired ? loginOutcome('gzh', error, metric) : { metric, error };
}

async function collectGzhSinglePostMetrics(port: number, url: string, base: PostMetricBase): Promise<InternalSingleCollectOutcome> {
  const shortCode = (url.match(/mp\.weixin\.qq\.com\/s\/([A-Za-z0-9_-]+)/i) || [])[1] || '';
  const token = await resolveWeChatMpToken(port);
  if (!token) {
    return gzhPublicFallbackOutcome(port, url, base, '微信公众平台未登录：桌面端公开页不返回阅读互动数，请在专用 Chrome 扫码登录 mp.weixin.qq.com 后重查', '微信公众平台未登录，请在专用 Chrome 扫码登录 mp.weixin.qq.com 后重查', true);
  }

  const lookup = await withTempCdpTab<{ sessionExpired?: boolean; matched: any }>(
    port, `https://mp.weixin.qq.com/cgi-bin/home?t=home/index&lang=zh_CN&token=${encodeURIComponent(token)}`,
    async (page) => {
      if (!/[?&]token=\d+/.test(await page.getCurrentUrl())) return { sessionExpired: true, matched: null };
      return page.evaluate(`(async () => {
        const token = ${JSON.stringify(token)}, shortCode = ${JSON.stringify(shortCode)}, targetUrl = ${JSON.stringify(url)}, titleHint = ${JSON.stringify(base.title || '')}.trim();
        const accountName = (document.querySelector('.weui-desktop-account__nickname, .account_name')?.innerText || '').trim() || null;
        for (let begin = 0; begin < 100; begin += 10) {
          const r = await fetch('/cgi-bin/appmsgpublish?sub=list&begin=' + begin + '&count=10&type=101_1&free_publish_type=1&sub_action=list_ex&token=' + token + '&lang=zh_CN&f=json&ajax=1', { credentials: 'include' }).then(x => x.json()).catch(() => null);
          if (r?.base_resp && (r.base_resp.ret === 200003 || /invalid session/i.test(String(r.base_resp.err_msg || '')))) return { sessionExpired: true, matched: null };
          if (!r?.publish_page) break;
          let rows = []; try { rows = JSON.parse(r.publish_page).publish_list || []; } catch { break; }
          for (const row of rows) {
            let pi; try { pi = JSON.parse(row.publish_info); } catch { continue; }
            for (const ex of (pi.appmsgex || [])) {
              const link = String(ex.link || ''), title = String(ex.title || '').trim();
              if ((shortCode && link.includes(shortCode)) || (targetUrl && link === targetUrl) || (titleHint && title && (title === titleHint || title.includes(titleHint) || titleHint.includes(title)))) {
                return { sessionExpired: false, matched: { aid: String(ex.aid || (ex.appmsgid ? ex.appmsgid + '_' + (ex.itemidx || 1) : '')), appmsgid: String(ex.appmsgid || ''), title, link, accountName, sentTime: pi.sent_info?.time ? Number(pi.sent_info.time) : null, sentTotal: pi.sent_status?.total != null ? Number(pi.sent_status.total) : null } };
              }
            }
          }
          if (rows.length < 10) break;
        }
        return { sessionExpired: false, matched: null };
      })()`, 15000);
    }, { settleMs: 2500 }
  );

  if (lookup?.sessionExpired) {
    return gzhPublicFallbackOutcome(port, url, base, '微信公众平台登录会话已过期：请在专用 Chrome 重新扫码登录 mp.weixin.qq.com 后重查', '微信公众平台登录会话已过期，请在专用 Chrome 重新扫码登录 mp.weixin.qq.com 后重查', true);
  }
  if (!lookup?.matched?.aid) {
    return gzhPublicFallbackOutcome(port, url, base, '未在当前登录公众号的最近 100 篇发表记录中找到此文章（可能属于其他公众号或发布时间较早）', '未在当前登录公众号的发表记录中找到该文章', false);
  }

  const m = lookup.matched;
  const primaryDate = m.sentTime ? getShanghaiDateKey(new Date(m.sentTime * 1000)) : getShanghaiDateKey();
  const publishedAt = m.sentTime ? formatShanghaiDateTime(m.sentTime * 1000) : null;
  let d: any = null;
  for (const publishDate of [primaryDate, shiftDateKeyDays(primaryDate, -1)]) {
    const detailUrl = `https://mp.weixin.qq.com/misc/appmsganalysis?action=detailpage&msgid=${encodeURIComponent(m.aid)}&publish_date=${encodeURIComponent(publishDate)}&type=int&pageVersion=1&token=${encodeURIComponent(token)}&lang=zh_CN`;
    const res = await withTempCdpTab<any>(port, detailUrl, async (page) => {
      await pollUntil(6, 1000, () => page.evaluate<boolean>(`Boolean(document.body && /阅读\\s*\\n\\s*\\d+|平均阅读时长|完读率/.test(document.body.innerText || ''))`, 3000).catch(() => false));
      return page.evaluate<any>(`(() => {
        const text = document.body?.innerText || '', pick = (l) => (text.match(new RegExp(l + '\\\\s*\\\\n\\\\s*([^\\\\n]+)')) || [])[1]?.trim() || null;
        const svgNums = [...document.querySelectorAll('.data_list')].map(r => r.querySelector('.list_left svg') ? (r.querySelector('.data_num')?.innerText || '').trim() : null).filter(Boolean);
        const channels = {}, sec = text.split('阅读渠道构成')[1]?.split('转化分析')[0] || '', percents = sec.match(/\\d+(?:\\.\\d+)?%/g) || [];
        const names = ['公众号主页', '搜一搜', '公众号消息', '其它', '推荐', '聊天会话', '朋友圈'].filter(n => sec.includes(n)).sort((a, b) => sec.indexOf(a) - sec.indexOf(b));
        if (names.length && percents.length >= names.length) names.forEach((n, i) => { channels[n] = percents[percents.length - names.length + i]; });
        const viewsRaw = pick('阅读'), avgDuration = pick('平均阅读时长'), completionRate = pick('完读率');
        return { hasMetrics: Boolean(viewsRaw || avgDuration || completionRate), viewsRaw, avgDuration, completionRate, newFollowersRaw: pick('新增关注'), listenRaw: pick('听全文'), shareRaw: pick('分享'), rewardRaw: pick('赞赏'), commentRaw: pick('留言'), favoriteRaw: pick('收藏'), recommendsRaw: svgNums.length >= 2 ? svgNums[0] : null, likesRaw: svgNums.length >= 2 ? svgNums[1] : (svgNums[0] || null), deliveryReadRate: (text.match(/订阅漏斗分析\\s*\\n\\s*([\\d.]+%)/) || [])[1] || null, statNotice: (text.match(/本页面仅统计[^\\n]+/) || [''])[0].trim() || null, channels };
      })()`, 8000);
    }, { settleMs: 3500 });
    if (res?.hasMetrics) { d = res; break; }
  }

  const common = { title: m.title || base.title, url: m.link || url, accountName: m.accountName, publishedAt, sentTotal: m.sentTotal, source: 'creator_backend' as const };
  if (!d) return { metric: makeMetric(base, { ...common, note: '已定位到公众号发表记录，但单篇内容分析详情页暂无 30 天内统计数据' }) };
  return {
    metric: makeMetric(base, {
      ...common, views: parseMetricNumber(d.viewsRaw), likes: parseMetricNumber(d.likesRaw), comments: parseMetricNumber(d.commentRaw),
      favorites: parseMetricNumber(d.favoriteRaw), shares: parseMetricNumber(d.shareRaw), recommends: parseMetricNumber(d.recommendsRaw),
      newFollowers: parseMetricNumber(d.newFollowersRaw), avgReadDuration: d.avgDuration || null, completionRate: d.completionRate || null,
      ctr: d.deliveryReadRate || null, note: d.statNotice || null,
      extra: { reward: d.rewardRaw || null, listenFull: parseMetricNumber(d.listenRaw), channels: d.channels && Object.keys(d.channels).length > 0 ? d.channels : undefined },
    }),
  };
}

async function xhsPublicFallbackOutcome(port: number, url: string, noteId: string, base: PostMetricBase, note: string, error?: string, loginRequired = false): Promise<InternalSingleCollectOutcome> {
  const pub = isAllowedHttpUrl(url) ? await withTempCdpTab(port, url, (page) => page.evaluate<any>(`(() => {
    const noteId = ${JSON.stringify(noteId)}; let n = null;
    try { const map = window.__INITIAL_STATE__?.note?.noteDetailMap; if (map) n = ((noteId && map[noteId]) || Object.values(map)[0])?.note || null; } catch {}
    if (n) { const i = n.interactInfo || {}; return { title: String(n.title || '').trim(), accountName: n.user?.nickname || null, publishedAt: n.time ? new Date(Number(n.time)).toISOString() : null, likes: i.likedCount ?? null, favorites: i.collectedCount ?? null, comments: i.commentCount ?? null, shares: i.shareCount ?? null }; }
    const g = (s) => (document.querySelector(s)?.innerText || '').trim() || null, title = g('#detail-title, .title') || '', author = g('.author-wrapper .username, .username');
    return !title && !author ? null : { title, accountName: author, publishedAt: g('.bottom-container .date, .date'), likes: g('.like-wrapper .count'), favorites: g('.collect-wrapper .count'), comments: g('.chat-wrapper .count'), shares: null };
  })()`, 6000), { settleMs: 4500 }).catch(() => null) : null;

  const metric = pub ? makeMetric(base, {
    title: pub.title || base.title || '小红书笔记', accountName: pub.accountName,
    publishedAt: pub.publishedAt ? formatShanghaiDateTime(pub.publishedAt) : null,
    likes: parseMetricNumber(pub.likes), comments: parseMetricNumber(pub.comments),
    favorites: parseMetricNumber(pub.favorites), shares: parseMetricNumber(pub.shares),
    source: 'public_fallback', note,
  }) : null;
  if (loginRequired) return loginOutcome('xhs', error || '小红书创作者后台登录已过期，请在专用 Chrome 登录后重查', metric);
  return metric ? { metric } : { metric: null, error: error || '未能在小红书创作者后台或公开页匹配到该笔记数据' };
}

async function dispatchCdpKey(page: TempPageHandle, key: string, keyCode: number, withChar = false) {
  const base = { key, code: key, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode };
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base, ...(withChar ? { text: '\r' } : {}) });
  if (withChar) await page.send('Input.dispatchKeyEvent', { type: 'char', ...base, text: '\r' });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}

async function collectXhsSinglePostMetrics(port: number, url: string, base: PostMetricBase): Promise<InternalSingleCollectOutcome> {
  const noteId = (url.match(/(?:explore|discovery\/item|item)\/(\w+)/i) || [])[1] || '';
  const expiredNote = '小红书创作者后台登录已过期：当前展示公开页互动数据，登录 creator.xiaohongshu.com 后可查曝光、观看与点击率';
  const expiredErr = '小红书创作者后台登录已过期，请在专用 Chrome 登录后重查';

  if (noteId) {
    const directRes = await withTempCdpTab<any>(port, `https://creator.xiaohongshu.com/statistics/note-detail?noteId=${encodeURIComponent(noteId)}`, async (page) => {
      const hitLogin = await pollUntil<'login' | 'ready'>(8, 1000, async () => {
        if (LOGIN_URL_RE.test(await page.getCurrentUrl())) return 'login';
        return (await page.evaluate<boolean>(`(() => { const t = document.body?.innerText || ''; return (/短信登录|发送验证码|扫码登录/.test(t) && !/核心数据|曝光数/.test(t)) || /(?:曝光数|观看数)\\s*\\n\\s*[\\d.,万-]+/.test(t); })()`, 3000).catch(() => false)) ? 'ready' : null;
      });
      if (hitLogin === 'login') return { loginRequired: true, found: false };
      return page.evaluate<any>(`(() => {
        const text = document.body?.innerText || '';
        if (/短信登录|发送验证码|扫码登录/.test(text) && !/核心数据|曝光数/.test(text)) return { loginRequired: true, found: false };
        const pick = (l) => (text.match(new RegExp(l + '\\\\s*\\\\n\\\\s*([^\\\\n]+)')) || [])[1]?.trim() || null;
        const lines = text.split('\\n').map(l => l.trim()).filter(Boolean), dtIdx = lines.findIndex(l => /^\\d{4}-\\d{2}-\\d{2}\\s+\\d{2}:\\d{2}$/.test(l)), prev = dtIdx > 0 ? lines[dtIdx - 1] : '', cIdx = lines.indexOf('创作服务平台');
        const impressions = pick('曝光数'), views = pick('观看数'), likes = pick('点赞数');
        return { loginRequired: false, found: Boolean(impressions != null || views != null || likes != null), title: prev && !/观众画像|观看来源|核心数据|笔记诊断/.test(prev) ? prev : '', publishedAt: dtIdx > 0 ? lines[dtIdx] : null, accountName: cIdx >= 0 && lines[cIdx + 1] && lines[cIdx + 1] !== '发布笔记' ? lines[cIdx + 1] : null, impressions, views, ctr: pick('封面点击率'), avgWatch: pick('平均观看时长'), newFollowers: pick('涨粉数'), likes, comments: pick('评论数'), favorites: pick('收藏数'), shares: pick('分享数'), updateNote: (text.match(/数据更新至[^\\n]+/) || [''])[0].trim() || null };
      })()`, 6000);
    }, { settleMs: 3500, foreground: true });

    if (directRes?.loginRequired) return xhsPublicFallbackOutcome(port, url, noteId, base, expiredNote, expiredErr, true);
    if (directRes?.found) {
      return {
        metric: makeMetric(base, {
          title: directRes.title || base.title || '小红书笔记', accountName: directRes.accountName, publishedAt: directRes.publishedAt,
          impressions: parseMetricNumber(directRes.impressions), views: parseMetricNumber(directRes.views), ctr: directRes.ctr,
          avgReadDuration: directRes.avgWatch, newFollowers: parseMetricNumber(directRes.newFollowers),
          likes: parseMetricNumber(directRes.likes), comments: parseMetricNumber(directRes.comments),
          favorites: parseMetricNumber(directRes.favorites), shares: parseMetricNumber(directRes.shares), source: 'creator_backend',
          note: directRes.updateNote ? `数据来自小红书创作服务平台 · 单篇笔记详情（${directRes.updateNote}）` : '数据来自小红书创作服务平台 · 单篇笔记详情',
        }),
      };
    }
  }

  const managerResult = await withLoginGuardedTab<{ loginRequired: boolean; accountName: string | null; hit: any }>(
    port, 'https://creator.xiaohongshu.com/new/note-manager', { loginRequired: true, accountName: null, hit: null },
    async (page) => {
      for (let round = 0; round < 10; round++) {
        const snap = await page.evaluate<any>(`(() => {
          const txt = document.body?.innerText || '';
          if (/短信登录|发送验证码|扫码登录/.test(txt) && !document.querySelector('.note-card')) return { loginRequired: true, count: 0 };
          const accountName = (document.querySelector('.account-name, .user-name, [class*="account"] [class*="name"]')?.innerText || '').trim() || null;
          const cards = [...document.querySelectorAll('.note-card')], noteId = ${JSON.stringify(noteId)}, titleHint = ${JSON.stringify(base.title || '')}.trim();
          for (const c of cards) {
            let id = ''; try { id = JSON.parse(c.getAttribute('data-impression')).noteTarget.value.noteId; } catch {}
            const title = (c.querySelector('.note-card__title')?.innerText || '').trim();
            if ((noteId && id === noteId) || (titleHint && title && (title === titleHint || title.includes(titleHint) || titleHint.includes(title)))) {
              return { loginRequired: false, accountName, count: cards.length, hit: { id, title, publishedAt: (c.innerText || '').match(/\\d{4}-\\d{2}-\\d{2}\\s+\\d{2}:\\d{2}/)?.[0] || null, stats: [...c.querySelectorAll('.note-card__stat')].map(e => e.innerText.trim()) } };
            }
          }
          return { loginRequired: false, accountName, hit: null, count: cards.length };
        })()`, 6000);
        if (snap.loginRequired) return { loginRequired: true, accountName: null, hit: null };
        if (snap.hit) return { loginRequired: false, accountName: snap.accountName, hit: snap.hit };
        if (snap.count === 0) { await sleep(1500); continue; }
        if (round < 9) {
          await page.evaluate(`window.scrollTo(0, document.body.scrollHeight); const sc = document.querySelector('.note-list, [class*="scroll"], main'); if (sc) sc.scrollTop = sc.scrollHeight;`, 3000).catch(() => {});
          await sleep(1200);
        }
      }
      return { loginRequired: false, accountName: null, hit: null };
    }, { settleMs: 4000, foreground: true }
  );
  if (managerResult.loginRequired) return xhsPublicFallbackOutcome(port, url, noteId, base, expiredNote, expiredErr, true);

  const targetTitle = managerResult.hit?.title || base.title || '';
  const publishedDateKey = managerResult.hit?.publishedAt?.slice(0, 10) || '';
  const deepRow = targetTitle ? await withTempCdpTab<Record<string, string> | null>(port, 'https://creator.xiaohongshu.com/statistics/data-analysis', async (page) => {
    const findRow = () => page.evaluate<Record<string, string> | null>(`(() => {
      const target = ${JSON.stringify(targetTitle)}, headers = [...document.querySelectorAll('th')].map(h => h.innerText.trim());
      for (const tr of document.querySelectorAll('tbody tr')) {
        const cells = [...tr.querySelectorAll('td')].map(td => td.innerText.replace(/\\s+/g, ' ').trim()), first = cells[0] || '';
        if (first.includes(target) || (target.length > 6 && first.includes(target.slice(0, Math.min(14, target.length))))) {
          const obj = {}; headers.forEach((h, i) => { obj[h || ('col' + i)] = cells[i] || ''; }); return obj;
        }
      }
      return null;
    })()`, 5000);
    await pollUntil(6, 1000, () => page.evaluate<boolean>(`document.querySelectorAll('tbody tr').length > 0 && document.querySelectorAll('input').length >= 2`, 2500).catch(() => false));
    let hit = await findRow();
    if (hit) return hit;

    const widenedStart = publishedDateKey ? shiftDateKeyDays(publishedDateKey, -7) : shiftDateKeyDays(getShanghaiDateKey(), -175);
    const rect = await page.evaluate<{ x: number; y: number } | null>(`(() => { const i = document.querySelectorAll('input')[0]; if (!i) return null; const r = i.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`, 3000).catch(() => null);
    if (rect) {
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
      await sleep(400);
      await page.evaluate(`(() => { const i = document.querySelectorAll('input')[0]; if (i) { i.focus(); i.select(); } })()`, 2500);
      await dispatchCdpKey(page, 'Backspace', 8);
      await page.send('Input.insertText', { text: widenedStart });
      await dispatchCdpKey(page, 'Enter', 13, true);
      await sleep(3000);
    }
    for (let p = 0; p < 5; p++) {
      if ((hit = await findRow())) return hit;
      const moved = await page.evaluate<boolean>(`(() => { const b = [...document.querySelectorAll('button, li, div')].find(el => /next/i.test(String(el.className || '')) && !/disabled/i.test(String(el.className || ''))); if (b) { b.click(); return true; } return false; })()`, 3000).catch(() => false);
      if (!moved) break;
      await sleep(2000);
    }
    return null;
  }, { settleMs: 4500, foreground: true }).catch(() => null) : null;

  const stats = managerResult.hit?.stats || [];
  if (deepRow) {
    return {
      metric: makeMetric(base, {
        title: targetTitle || base.title || '小红书笔记', accountName: managerResult.accountName, publishedAt: managerResult.hit?.publishedAt || null,
        impressions: parseMetricNumber(deepRow['曝光']), views: parseMetricNumber(deepRow['观看']) ?? parseMetricNumber(stats[0]),
        ctr: deepRow['封面点击率'] || null, likes: parseMetricNumber(deepRow['点赞']) ?? parseMetricNumber(stats[2]),
        comments: parseMetricNumber(deepRow['评论']) ?? parseMetricNumber(stats[1]), favorites: parseMetricNumber(deepRow['收藏']) ?? parseMetricNumber(stats[3]),
        shares: parseMetricNumber(deepRow['分享']) ?? parseMetricNumber(stats[4]), newFollowers: parseMetricNumber(deepRow['涨粉']),
        avgReadDuration: deepRow['人均观看时长'] || null, source: 'creator_backend', note: '数据来自小红书创作服务平台 · 笔记数据看板',
        extra: { danmaku: parseMetricNumber(deepRow['弹幕']) },
      }),
    };
  }
  if (managerResult.hit && stats.length >= 5) {
    return {
      metric: makeMetric(base, {
        title: managerResult.hit.title || base.title || '小红书笔记', accountName: managerResult.accountName, publishedAt: managerResult.hit.publishedAt || null,
        views: parseMetricNumber(stats[0]), comments: parseMetricNumber(stats[1]), likes: parseMetricNumber(stats[2]),
        favorites: parseMetricNumber(stats[3]), shares: parseMetricNumber(stats[4]), source: 'creator_backend',
        note: '数据来自小红书创作服务平台 · 笔记管理（超过近半年时仅提供基础五维互动数据）',
      }),
    };
  }
  return xhsPublicFallbackOutcome(port, url, noteId, base, '未在当前登录创作者后台列表中匹配到该笔记，已降级读取公开页互动数据（不含曝光/观看）', '未能在小红书创作者后台或公开页匹配到该笔记数据');
}

const POST_COLLECTORS: Record<MaitianMetricPlatformId, (port: number, url: string, base: PostMetricBase, bodyText: string) => Promise<InternalSingleCollectOutcome>> = {
  gzh: (port, url, base) => collectGzhSinglePostMetrics(port, url, base),
  xhs: (port, url, base) => collectXhsSinglePostMetrics(port, url, base),

  bilibili: async (port, url, base) => {
    const bvid = (url.match(/video\/(BV\w+)/i) || [])[1] || '';
    const res = await withLoginGuardedTab<any>(port, 'https://member.bilibili.com/platform/upload-manager/article', { loginRequired: true }, (page) =>
      page.evaluate<any>(`fetch('/x/web/archives?status=is_pubing%2Cpubed%2Cnot_pubed&pn=1&ps=50&coop=1', { credentials: 'include' }).then(r => r.json()).then(x => {
        if (x?.code === -101) return { loginRequired: true };
        const a = (x?.data?.arc_audits || []).find(i => (${JSON.stringify(bvid)} && i.Archive?.bvid === ${JSON.stringify(bvid)}) || (${JSON.stringify(base.title)} && i.Archive?.title === ${JSON.stringify(base.title)}));
        return a ? { stat: a.stat, title: a.Archive?.title || '' } : {};
      }).catch(() => ({}))`)
    );
    if (res?.loginRequired) return loginOutcome('bilibili', 'B站创作者后台未登录，请在专用 Chrome 登录后重查');
    if (!res?.stat) return { metric: null, error: '未在 B站 稿件列表中找到该视频' };
    return { metric: makeMetric(base, { title: res.title || base.title || bvid || 'B站视频', source: 'creator_backend', views: parseMetricNumber(res.stat.view), likes: parseMetricNumber(res.stat.like), comments: parseMetricNumber(res.stat.reply), favorites: parseMetricNumber(res.stat.favorite), shares: parseMetricNumber(res.stat.share) }) };
  },

  douyin: async (port, url, base) => {
    const awemeId = (url.match(/video\/(\d+)/i) || [])[1] || '';
    const res = await withLoginGuardedTab<any>(port, 'https://creator.douyin.com/creator-micro/content/manage', { loginRequired: true }, async (page) => {
      await pollUntil(6, 1500, () => page.evaluate<number>(`document.querySelectorAll('[class*=video-card-info]').length`).catch(() => 0));
      return page.evaluate<any>(`(() => {
        const txt = document.body?.innerText || '';
        if (/扫码登录/.test(txt) && /验证码登录|密码登录/.test(txt)) return { loginRequired: true };
        for (const c of document.querySelectorAll('[class*=video-card-info]')) {
          const k = Object.keys(c).find(key => key.startsWith('__reactFiber'));
          for (let f = k ? c[k] : null, i = 0; i < 25 && f; i++, f = f.return) {
            const v = f.memoizedProps && Object.values(f.memoizedProps).find(val => val && typeof val === 'object' && val.aweme_id && val.desc !== undefined);
            if (v) {
              if ((${JSON.stringify(awemeId)} && v.aweme_id === ${JSON.stringify(awemeId)}) || (${JSON.stringify(base.title)} && (v.item_title === ${JSON.stringify(base.title)} || String(v.desc || '').includes(${JSON.stringify(base.title)})))) return { stat: v.statistics || null, title: v.item_title || v.desc || '' };
              break;
            }
          }
        }
        return {};
      })()`);
    }, { settleMs: 3000 });
    if (res?.loginRequired) return loginOutcome('douyin', '抖音创作者后台未登录，请在专用 Chrome 登录后重查');
    if (!res?.stat) return { metric: null, error: '未在抖音作品列表中匹配到该视频' };
    return { metric: makeMetric(base, { title: res.title || base.title || awemeId || '抖音视频', source: 'creator_backend', views: parseMetricNumber(res.stat.play_count), likes: parseMetricNumber(res.stat.digg_count), comments: parseMetricNumber(res.stat.comment_count), favorites: parseMetricNumber(res.stat.collect_count), shares: parseMetricNumber(res.stat.share_count) }) };
  },

  channels: async (port, _url, base, bodyText) => {
    const firstLine = (bodyText.split('\n')[0] || base.title).trim().slice(0, 30);
    if (!firstLine) return { metric: null, error: '视频号查单篇需要提供标题或首行文案关键词用于匹配' };
    const res = await withLoginGuardedTab<any>(port, 'https://channels.weixin.qq.com/platform/post/list', { loginRequired: true }, (page) =>
      page.evaluate<any>(`(() => {
        const R = document.querySelector('wujie-app')?.shadowRoot; if (!R) return {};
        if (/微信扫码登录|扫描二维码/.test(R.textContent || '')) return { loginRequired: true };
        const c = [...R.querySelectorAll('.post-feed-item')].find(el => el.innerText.trim().includes(${JSON.stringify(firstLine)})); if (!c) return {};
        const o = {};
        for (const d of c.querySelectorAll('.data-item')) { const h = d.innerHTML, k = /eyes/.test(h) ? 'views' : /outlined-like/.test(h) ? 'likes' : /comment/.test(h) ? 'comments' : /icon-share/.test(h) ? 'shares' : ''; if (k) o[k] = d.innerText.trim(); }
        return { stat: o };
      })()`), { settleMs: 5000 }
    );
    if (res?.loginRequired) return loginOutcome('channels', '微信视频号助手未登录，请在专用 Chrome 扫码登录后重查');
    if (!res?.stat) return { metric: null, error: '未在视频号动态列表中匹配到该作品' };
    return { metric: makeMetric(base, { title: base.title || firstLine, source: 'creator_backend', views: parseMetricNumber(res.stat.views), likes: parseMetricNumber(res.stat.likes), comments: parseMetricNumber(res.stat.comments), shares: parseMetricNumber(res.stat.shares) }) };
  },

  youtube: async (port, url, base) => {
    const ytId = (url.match(/youtu\.be\/([\w-]+)/i) || url.match(/[?&]v=([\w-]+)/i) || url.match(/shorts\/([\w-]+)/i) || [])[1] || '';
    const res = await withLoginGuardedTab<any>(port, 'https://studio.youtube.com/', { loginRequired: true }, async (page) => {
      await page.evaluate(`(location.href = location.href.replace(/(\\/channel\\/[^/]+).*/, '$1/videos/upload'), 1)`).catch(() => {});
      await sleep(4500);
      return page.evaluate<any>(`(() => {
        const r = [...document.querySelectorAll('ytcp-video-row')].find(row => {
          const a = row.querySelector('a[href*="/video/"]'), t = (row.querySelector('#video-title')?.innerText || '').trim();
          return (${JSON.stringify(ytId)} && a?.href.includes(${JSON.stringify(ytId)})) || (${JSON.stringify(base.title)} && t === ${JSON.stringify(base.title)});
        });
        if (!r) return {};
        const g = (k) => (r.querySelector('.tablecell-' + k)?.innerText || '').trim();
        return { stat: { views: g('views'), comments: g('comments'), likes: g('likes') }, title: (r.querySelector('#video-title')?.innerText || '').trim() };
      })()`);
    }, { settleMs: 4000 });
    if (res?.loginRequired) return loginOutcome('youtube', 'YouTube Studio 未登录，请在专用 Chrome 登录后重查');
    if (!res?.stat) return { metric: null, error: '未在 YouTube Studio 列表中找到该视频' };
    return { metric: makeMetric(base, { title: res.title || base.title || ytId || 'YouTube 视频', source: 'creator_backend', views: parseMetricNumber(res.stat.views), likes: parseMetricNumber(res.stat.likes), comments: parseMetricNumber(res.stat.comments) }) };
  },

  x: async (port, url, base) => {
    if (!/status\/\d+/i.test(url) || !isAllowedHttpUrl(url)) return { metric: null, error: '请提供包含 status/数字 的有效 X 推文链接' };
    const xRes = await withTempCdpTab<any>(port, url, (page) =>
      pollUntil<any>(5, 1500, async () => {
        const snap = await page.evaluate<any>(`(() => { const a = document.querySelector('article'); return { label: a?.querySelector('[role=group][aria-label]')?.getAttribute('aria-label') || null, tweetText: (a?.querySelector('[data-testid="tweetText"]')?.innerText || '').replace(/\\s+/g, ' ').trim(), author: (a?.querySelector('[data-testid="User-Name"]')?.innerText || '').split('\\n')[0] || null }; })()`).catch(() => null);
        return snap?.label ? snap : null;
      }), { settleMs: 3500 }
    );
    if (!xRes?.label) return loginOutcome('x', '未能读取该推文互动栏（可能需要先在专用 Chrome 登录 X）');
    const pick = (en: string, zh: string) => {
      const m = xRes.label.match(new RegExp(`([\\d,.]+\\s*[KM万]?)\\s+${en}`, 'i')) || xRes.label.match(new RegExp(`([\\d,.]+\\s*[KM万]?)\\s*${zh}`, 'i'));
      return m?.[1] ? (parseMetricNumber(m[1]) ?? 0) : 0;
    };
    return {
      metric: makeMetric(base, {
        title: base.title || (xRes.tweetText ? xRes.tweetText.slice(0, 60) : 'X 推文'), accountName: xRes.author, source: 'public_page',
        views: pick('views?', '(?:次观看|观看)'), likes: pick('likes?', '(?:喜欢|次喜欢)'), comments: pick('repl(?:y|ies)', '(?:回复|条回复)'),
        favorites: pick('bookmarks?', '(?:书签|次收藏)'), shares: pick('reposts?', '(?:次转帖|转帖|转发)'),
      }),
    };
  },
};

async function collectSinglePostInternal(port: number, params: { url: string; platform: MaitianMetricPlatformId; title?: string; bodyText?: string; projectId?: string; variantId?: string }): Promise<InternalSingleCollectOutcome> {
  const url = params.url.trim();
  const base: PostMetricBase = { projectId: params.projectId || '', variantId: params.variantId || '', platform: params.platform, title: (params.title || '').trim(), url };
  const collector = POST_COLLECTORS[params.platform];
  if (!collector) return { metric: null, error: '暂不支持该链接平台' };
  try { return await collector(port, url, base, params.bodyText || ''); }
  catch (err: any) { return { metric: null, error: err?.message || '采集该链接时发生异常' }; }
}

// --- 8. Public Analytics Collection & Management APIs ---
export async function collectSinglePostByUrl(options: CollectSinglePostOptions): Promise<CollectSinglePostResult> {
  const rawUrl = (options?.url || '').trim();
  if (!rawUrl || !isAllowedHttpUrl(rawUrl)) return { success: false, cdpRunning: false, platform: null, metric: null, error: '请粘贴有效的 http/https 帖子链接' };
  const platform = detectMetricPlatformByUrl(rawUrl, options.platform);
  if (!platform) return { success: false, cdpRunning: false, platform: null, metric: null, error: '未能识别该链接所属平台（目前支持：公众号 / 小红书 / B站 / 抖音 / 视频号 / YouTube / X）' };
  const port = normalizeCdpPort(options.cdpPort);
  if (!(await probeCdpVersion(port, 1200))) {
    return { success: false, cdpRunning: false, platform, loginUrl: getMetricPlatformLoginUrl(platform), metric: null, error: '麦田专用 Chrome (CDP 9333) 未运行，请先点击顶部「启动专用 Chrome」' };
  }

  const now = new Date().toISOString();
  const outcome = await collectSinglePostInternal(port, { url: rawUrl, platform, title: options.title, projectId: options.projectId, variantId: options.variantId });
  const metric: MaitianPostMetricEntry | null = outcome.metric ? { ...outcome.metric, collectedAt: now } : null;
  let postMetrics: MaitianPostMetricEntry[] | undefined;
  let updatedAt: string | null | undefined;
  if (metric && options.save !== false) {
    const saved = getSavedMaitianAnalytics();
    const targetKey = buildPostMetricDedupeKey(metric);
    postMetrics = [metric, ...saved.postMetrics.filter((item) => buildPostMetricDedupeKey(item) !== targetKey)];
    updatedAt = now;
    saveMaitianAnalytics({ updatedAt: now, followers: saved.followers, postMetrics });
  }
  return {
    success: Boolean(metric && !outcome.loginRequired), cdpRunning: true, platform,
    loginRequired: outcome.loginRequired, loginUrl: outcome.loginUrl || (outcome.loginRequired ? getMetricPlatformLoginUrl(platform) : undefined),
    metric, postMetrics, updatedAt, error: outcome.error,
  };
}

export function deleteSavedPostMetric(targetUrl: string): MaitianAnalyticsPayload {
  const saved = getSavedMaitianAnalytics();
  const targetKey = buildPostMetricDedupeKey({ url: targetUrl });
  const nextPayload: MaitianAnalyticsPayload = {
    updatedAt: saved.updatedAt, followers: saved.followers,
    postMetrics: saved.postMetrics.filter((item) => item.url !== targetUrl && (!targetKey || buildPostMetricDedupeKey(item) !== targetKey)),
  };
  saveMaitianAnalytics(nextPayload);
  return nextPayload;
}

function syncCollectedFollowersToBenchmarks(followers: Record<string, MaitianFollowerEntry>, selfXHandle?: string): void {
  try {
    const accounts = db.getBenchmarkAccounts();
    if (!Array.isArray(accounts) || accounts.length === 0) return;
    const personaName = (db.getPersona()?.name || '').trim();
    const normalizedX = (selfXHandle || '').replace(/^@/, '').trim().toLowerCase();
    const platMap: Partial<Record<PlatformType | 'all', CreatorPlatformId>> = { xiaohongshu: 'xhs', douyin: 'douyin', channels: 'channels', x: 'x' };
    for (const acc of accounts) {
      const mPlat = platMap[acc.platform];
      const collected = mPlat ? followers[mPlat] : undefined;
      if (!mPlat || !collected || collected.total == null || collected.status !== 'ok') continue;
      const accHandle = (acc.handleOrId || '').replace(/^@/, '').trim().toLowerCase();
      const matches = Boolean(
        (normalizedX && mPlat === 'x' && (accHandle === normalizedX || (acc.profileUrl || '').toLowerCase().includes(`/${normalizedX}`)))
        || (personaName && acc.name === personaName)
        || (acc.type === 'mentor' && (!normalizedX || mPlat !== 'x' || !accHandle || accHandle === normalizedX))
      );
      if (matches) db.addFollowerSnapshot(acc.id, { fansCountRaw: String(collected.total), fansCount: collected.total, precision: 'exact', source: 'import' });
    }
  } catch {}
}

export async function collectMaitianAnalytics(options?: CollectMaitianAnalyticsOptions): Promise<CollectMaitianAnalyticsResult> {
  const port = normalizeCdpPort(options?.cdpPort);
  const saved = getSavedMaitianAnalytics();
  if (!(await probeCdpVersion(port, 1200))) {
    return { success: false, cdpRunning: false, error: '请先启动麦田专用 Chrome 并登录创作者后台', ...saved };
  }
  const targetPlatforms = Array.isArray(options?.platforms) && options.platforms.length > 0
    ? [...new Set(options.platforms.map(normalizeCreatorPlatformId).filter((id): id is CreatorPlatformId => Boolean(id)))]
    : [...CREATOR_PLATFORM_ORDER];

  const now = new Date().toISOString();
  const todayKey = getShanghaiDateKey();
  const nextFollowers: Record<string, MaitianFollowerEntry> = { ...saved.followers };
  let detectedSelfXHandle = (options?.xHandle || '').replace(/^@/, '').trim();

  for (const platId of targetPlatforms) {
    const prev = saved.followers[platId];
    const fallback = (status: string): MaitianFollowerEntry => ({ total: prev?.total ?? null, todayNet: prev?.todayNet ?? null, history: prev?.history || [], collectedAt: now, status });
    try {
      const outcome = await FOLLOWER_COLLECTORS[platId](port, options?.xHandle);
      if (outcome.detectedHandle && !detectedSelfXHandle) detectedSelfXHandle = outcome.detectedHandle;
      if (outcome.status === 'ok' && outcome.total != null) {
        const history = mergeFollowerHistory(prev?.history || [], outcome.history, todayKey, outcome.total);
        let todayNet = outcome.todayNet ?? null;
        if (todayNet == null && history.length >= 2) {
          const prevDay = [...history].reverse().find((h) => h.day < todayKey);
          if (prevDay) todayNet = outcome.total - prevDay.total;
        }
        nextFollowers[platId] = { total: outcome.total, todayNet, history, collectedAt: now, status: 'ok' };
      } else {
        nextFollowers[platId] = fallback(outcome.status || 'empty');
      }
    } catch (err: any) {
      nextFollowers[platId] = fallback(`error: ${(err?.message || '采集失败').slice(0, 80)}`);
    }
  }

  const allowedMetricPlatforms = new Set<string>(
    options?.platforms?.length
      ? options.platforms.map(normalizeMetricPlatformId).filter((p): p is MaitianMetricPlatformId => Boolean(p))
      : [...CREATOR_PLATFORM_ORDER, 'gzh']
  );
  const recordsWithUrl = db.getPublishRecords().filter((r) => {
    if (!r.externalUrl?.trim()) return false;
    if (!options?.platforms?.length) return true;
    const p = detectMetricPlatformByUrl(r.externalUrl, r.platform);
    return Boolean(p && allowedMetricPlatforms.has(p));
  });

  const metricsByKey = new Map<string, MaitianPostMetricEntry>();
  for (const m of saved.postMetrics) { const k = buildPostMetricDedupeKey(m); if (k) metricsByKey.set(k, m); }

  for (const rec of recordsWithUrl) {
    const url = (rec.externalUrl || '').trim();
    const collectorId = detectMetricPlatformByUrl(url, rec.platform);
    const key = buildPostMetricDedupeKey({ variantId: rec.variantId, url });
    let collected: PostMetricBody | null = null;
    if (collectorId) {
      const proj = db.getProject(rec.projectId);
      const variant = proj?.variants?.find((v) => v.id === rec.variantId);
      collected = (await collectSinglePostInternal(port, {
        url, platform: collectorId, title: rec.title || variant?.title || proj?.title || '',
        bodyText: variant?.content || '', projectId: rec.projectId, variantId: rec.variantId,
      })).metric;
    }
    if (collected) metricsByKey.set(key, { ...collected, collectedAt: now });
    else if (!metricsByKey.has(key)) {
      metricsByKey.set(key, { projectId: rec.projectId, variantId: rec.variantId, platform: collectorId || rec.platform, title: rec.title, url, ...NULL_STATS, collectedAt: now });
    }
  }

  syncCollectedFollowersToBenchmarks(nextFollowers, detectedSelfXHandle);
  const updatedPayload: MaitianAnalyticsPayload = { updatedAt: now, followers: nextFollowers, postMetrics: Array.from(metricsByKey.values()) };
  saveMaitianAnalytics(updatedPayload);
  return { success: true, cdpRunning: true, ...updatedPayload };
}
