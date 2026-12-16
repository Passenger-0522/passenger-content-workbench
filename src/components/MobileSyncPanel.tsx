import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, Check, CheckCircle2, Clock, Copy, ExternalLink, Eye, Heart,
  Bookmark, KeyRound, RefreshCw, ShieldCheck, Smartphone, Sparkles, TrendingUp,
  UserPlus, Wifi, Globe,
} from 'lucide-react';
import { PageHeader } from './ui/PageHeader';
import { QrCodeSvg } from './ui/QrCodeSvg';
import { useToast } from './ToastProvider';

type SyncPlatformId = 'douyin' | 'xhs' | 'channels' | 'bilibili' | 'gzh';

interface GatewayInfo {
  running: boolean;
  port: number;
  accessKey: string;
  rotatedAt: string | null;
  cloudConfigured?: boolean;
  cloudUrl?: string | null;
  lastCloudPushAt?: string | null;
  lastCloudPushStatus?: string | null;
  cdpRunning: boolean;
  endpoints: {
    port: number;
    lanIps: string[];
    tailscaleIps: string[];
    lanUrls: string[];
    tailscaleUrls: string[];
    localUrl: string;
    cloudUrl?: string | null;
    cloudQrUrl?: string | null;
    primaryUrl: string;
    primaryQrUrl: string;
    tailscaleQrUrl: string | null;
  };
  sync: {
    isSyncing: boolean;
    startedAt: string | null;
    state: {
      enabled: boolean;
      intervalMinutes: number;
      dailySweepHour: number;
      dailySweepMinute: number;
      platforms: SyncPlatformId[];
      autoLaunchChrome: boolean;
      cdpPort: number;
      lastRunAt: string | null;
      lastStatus: string;
      lastDurationMs: number | null;
      lastNewDiscovered: number;
      platformStates: Partial<Record<SyncPlatformId, {
        platform: SyncPlatformId;
        status: string;
        discoveredCount: number;
        newCount: number;
        followerTotal: number | null;
        followerTodayNet: number | null;
        collectedAt: string;
        durationMs: number;
        message: string;
        loginUrl?: string;
      }>>;
      recentRuns: Array<{
        runId: string;
        trigger: string;
        startedAt: string;
        finishedAt: string;
        durationMs: number;
        status: string;
        totalDiscovered: number;
        newlyBookmarked: number;
        platformsOk: number;
        platformsLoginRequired: string[];
        message: string;
      }>;
    };
  };
}

interface SnapshotSummary {
  updatedAt: string | null;
  summary: {
    totalFollowers: number;
    todayNetFollowers: number;
    totalPosts: number;
    autoDiscoveredCount: number;
    totalViews: number;
    totalLikes: number;
    totalFavorites: number;
    totalNewFollowersFromPosts: number;
  };
  platforms: Array<{
    id: string;
    name: string;
    core: boolean;
    followerTotal: number | null;
    todayNet: number | null;
    status: string;
    postCount: number;
    totalViews: number;
    totalLikes: number;
    totalFavorites: number;
    totalNewFollowers: number;
    loginUrl: string | null;
  }>;
  posts: Array<{
    key: string;
    platform: string;
    platformName: string;
    title: string;
    url: string;
    publishedAt: string | null;
    views: number | null;
    likes: number | null;
    favorites: number | null;
    newFollowers: number | null;
    autoDiscovered: boolean;
  }>;
}

const CORE_PLATFORMS: Array<{ id: SyncPlatformId; name: string }> = [
  { id: 'douyin', name: '抖音' },
  { id: 'xhs', name: '小红书' },
  { id: 'channels', name: '视频号' },
  { id: 'bilibili', name: 'B站' },
  { id: 'gzh', name: '公众号' },
];

let cachedTok = '';
async function authedJson<T>(url: string, method: 'GET' | 'POST' = 'GET', body?: unknown): Promise<T> {
  if (method === 'GET') {
    const r = await fetch(url);
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d?.error || `HTTP ${r.status}`);
    return d as T;
  }
  const getTok = async () => {
    if (cachedTok) return cachedTok;
    const r = await fetch('/api/auth/token').catch(() => null);
    return (cachedTok = (r?.ok ? (await r.json().catch(() => ({}))).token : '') || '');
  };
  const send = (tok: string) =>
    fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', ...(tok ? { 'x-workbench-token': tok } : {}) },
      body: JSON.stringify(body ?? {}),
    });
  let res = await send(await getTok());
  if (res.status === 401 && cachedTok) {
    cachedTok = '';
    res = await send(await getTok());
  }
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d?.error || `HTTP ${res.status}`);
  return d as T;
}

const fmtNum = (v: number | null | undefined) => (v == null || Number.isNaN(v) ? '--' : v >= 10000 ? `${(v / 10000).toFixed(1)}w` : v.toLocaleString('zh-CN'));
const fmtTime = (iso?: string | null) => {
  if (!iso) return '尚未同步';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
};

export const MobileSyncPanel: React.FC = () => {
  const { showToast } = useToast();
  const [info, setInfo] = useState<GatewayInfo | null>(null);
  const [snapshot, setSnapshot] = useState<SnapshotSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [savingCfg, setSavingCfg] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [qrMode, setQrMode] = useState<'cloud' | 'lan' | 'tailscale'>('cloud');
  const [pushingCloud, setPushingCloud] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [launchingChrome, setLaunchingChrome] = useState(false);
  const [filterPlat, setFilterPlat] = useState<string>('all');

  const loadAll = useCallback(async () => {
    try {
      const [gw, snap] = await Promise.all([
        authedJson<GatewayInfo>('/api/mobile-gateway/info'),
        authedJson<SnapshotSummary>('/api/mobile-gateway/snapshot'),
      ]);
      setInfo(gw);
      setSnapshot(snap);
      if (gw.endpoints.cloudQrUrl) setQrMode('cloud');
      else if (gw.endpoints.tailscaleQrUrl && !gw.endpoints.lanUrls.length) setQrMode('tailscale');
      else setQrMode('lan');
    } catch (err: any) {
      showToast(err?.message || '读取手机端看板状态失败', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => { loadAll(); }, [loadAll]);

  const activeQrUrl = useMemo(() => {
    if (!info) return '';
    if (qrMode === 'cloud' && info.endpoints.cloudQrUrl) return info.endpoints.cloudQrUrl;
    if (qrMode === 'tailscale' && info.endpoints.tailscaleQrUrl) return info.endpoints.tailscaleQrUrl;
    if (info.endpoints.lanUrls[0]) return `${info.endpoints.lanUrls[0]}?key=${encodeURIComponent(info.accessKey)}`;
    return info.endpoints.primaryQrUrl;
  }, [info, qrMode]);

  const activePlainUrl = useMemo(() => {
    if (!info) return '';
    if (qrMode === 'cloud' && info.endpoints.cloudUrl) return info.endpoints.cloudUrl;
    if (qrMode === 'tailscale' && info.endpoints.tailscaleUrls[0]) return info.endpoints.tailscaleUrls[0];
    return info.endpoints.lanUrls[0] || info.endpoints.localUrl;
  }, [info, qrMode]);

  const handlePushCloud = async () => {
    if (pushingCloud) return;
    setPushingCloud(true);
    try {
      const res = await authedJson<any>('/api/mobile-gateway/cloud/push', 'POST', {});
      showToast(res?.pushed ? '已秒推最新 5 平台快照到 Cloudflare 全球边缘' : (res?.error || '推送失败'), res?.pushed ? 'success' : 'error');
      await loadAll();
    } catch (err: any) {
      showToast(err?.message || '推送 Cloudflare 失败', 'error');
    } finally {
      setPushingCloud(false);
    }
  };

  const handleCopy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      showToast(`已复制 ${label}`, 'success');
      setTimeout(() => setCopied(null), 1800);
    } catch {}
  };

  const handleRunSync = async (forceRefresh = false) => {
    if (syncing) return;
    setSyncing(true);
    try {
      const res = await authedJson<any>('/api/sync/five-platforms/run', 'POST', { forceRefresh });
      showToast(res?.message || '5 平台并发查新完成', res?.success ? 'success' : 'error');
      await loadAll();
    } catch (err: any) {
      showToast(err?.message || '5 平台同步失败', 'error');
    } finally {
      setSyncing(false);
    }
  };

  const handleUpdateSyncConfig = async (patch: Record<string, unknown>) => {
    setSavingCfg(true);
    try {
      await authedJson('/api/sync/five-platforms/config', 'POST', patch);
      showToast('自动查新计划已保存', 'success');
      await loadAll();
    } catch (err: any) {
      showToast(err?.message || '保存配置失败', 'error');
    } finally {
      setSavingCfg(false);
    }
  };

  const handleRotateKey = async () => {
    if (!window.confirm('重置访问口令后，已配对的手机需要重新扫码一次。确定重置？')) return;
    setRotating(true);
    try {
      await authedJson('/api/mobile-gateway/rotate-key', 'POST', {});
      showToast('手机端访问口令已重置，二维码已更新', 'success');
      await loadAll();
    } catch (err: any) {
      showToast(err?.message || '重置口令失败', 'error');
    } finally {
      setRotating(false);
    }
  };

  const handleLaunchChrome = async () => {
    setLaunchingChrome(true);
    try {
      await authedJson('/api/maitian/chrome/launch', 'POST', { openLoginTabs: true });
      showToast('已启动麦田专用 Chrome 并打开创作者登录页', 'success');
      await loadAll();
    } catch (err: any) {
      showToast(err?.message || '启动专用 Chrome 失败', 'error');
    } finally {
      setLaunchingChrome(false);
    }
  };

  const visiblePosts = useMemo(() => {
    const list = snapshot?.posts || [];
    return filterPlat === 'all' ? list : list.filter((p) => p.platform === filterPlat);
  }, [snapshot, filterPlat]);

  if (loading && !info) {
    return (
      <div className="flex h-64 items-center justify-center">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-accent border-t-transparent" />
      </div>
    );
  }

  const syncState = info?.sync.state;

  return (
    <div className="studio-page">
      <PageHeader
        eyebrow="手机端极速看板 · 5 平台全自动查新"
        title="手机数据台 & 自动收录中心"
        description="手机通过局域网或 Tailscale 秒开查看抖音、小红书、视频号、B站、公众号全部作品的涨粉、浏览、点赞与收藏；即使不走麦田分发，后台也会按时自动查新并收藏入库。"
      >
        <a href="/m" target="_blank" rel="noreferrer" className="btn-secondary">
          <Smartphone className="h-3.5 w-3.5" />
          <span>电脑预览手机版</span>
        </a>
        <button type="button" onClick={() => handleRunSync(false)} disabled={syncing} className="btn-primary">
          <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
          <span>{syncing ? '5 平台并发查新中...' : '立即查新并同步 5 平台'}</span>
        </button>
      </PageHeader>

      {/* Top Grid: QR Pairing + Auto-Sync Scheduler */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left: Phone QR Pairing Card */}
        <section className="panel p-5 lg:col-span-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-primary flex items-center gap-2">
                <Smartphone className="h-4 w-4 text-accent" />
                <span>手机扫码直连</span>
              </h2>
              <p className="mt-0.5 text-xs text-muted">手机相机扫码直接免密登入，支持添加到主屏幕</p>
            </div>
            <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${info?.running ? 'bg-success/15 text-success' : 'bg-warning/15 text-warning'}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${info?.running ? 'bg-success' : 'bg-warning'}`} />
              {info?.running ? `端口 ${info.port} 在线` : '网关待启动'}
            </span>
          </div>

          <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start">
            <div className="shrink-0 rounded-2xl border border-subtle bg-white p-2.5 shadow-panel">
              {activeQrUrl ? <QrCodeSvg value={activeQrUrl} size={156} /> : <div className="h-[156px] w-[156px]" />}
            </div>

            <div className="min-w-0 flex-1 space-y-3 w-full">
              <div className="segments w-full">
                {info?.endpoints.cloudQrUrl && (
                  <button
                    type="button"
                    aria-pressed={qrMode === 'cloud'}
                    onClick={() => setQrMode('cloud')}
                    className={`segment flex-1 justify-center text-xs ${qrMode === 'cloud' ? 'segment-active' : ''}`}
                  >
                    <Globe className="h-3.5 w-3.5" />
                    <span>CF 公网</span>
                  </button>
                )}
                <button
                  type="button"
                  aria-pressed={qrMode === 'lan'}
                  onClick={() => setQrMode('lan')}
                  className={`segment flex-1 justify-center text-xs ${qrMode === 'lan' ? 'segment-active' : ''}`}
                >
                  <Wifi className="h-3.5 w-3.5" />
                  <span>局域网</span>
                </button>
                {info?.endpoints.tailscaleQrUrl && (
                  <button
                    type="button"
                    aria-pressed={qrMode === 'tailscale'}
                    onClick={() => setQrMode('tailscale')}
                    className={`segment flex-1 justify-center text-xs ${qrMode === 'tailscale' ? 'segment-active' : ''}`}
                  >
                    <Globe className="h-3.5 w-3.5" />
                    <span>Tailscale</span>
                  </button>
                )}
              </div>

              <div className="rounded-xl border border-subtle bg-surface-subtle p-2.5 space-y-1">
                <div className="flex items-center justify-between text-[11px] text-muted">
                  <span>{qrMode === 'cloud' ? 'Cloudflare 全球 HTTPS 地址' : '当前访问地址'}</span>
                  {info?.lastCloudPushAt && qrMode === 'cloud' && <span className="tabular-nums">云端同步：{fmtTime(info.lastCloudPushAt)}</span>}
                </div>
                <div className="break-all font-mono text-xs text-primary">{activePlainUrl}</div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleCopy(activeQrUrl, '免密直连链接')}
                  className="btn-secondary px-3 py-1.5"
                >
                  {copied === '免密直连链接' ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>复制直连链接</span>
                </button>
                {info?.cloudConfigured && (
                  <button
                    type="button"
                    onClick={handlePushCloud}
                    disabled={pushingCloud}
                    className="btn-secondary px-3 py-1.5"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${pushingCloud ? 'animate-spin' : ''}`} />
                    <span>{pushingCloud ? '推送中...' : '推到 CF'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleRotateKey}
                  disabled={rotating}
                  className="btn-secondary px-3 py-1.5"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>重置口令</span>
                </button>
              </div>

              <div className="flex items-start gap-2 rounded-xl border border-subtle bg-surface-subtle/60 p-2.5 text-[11px] leading-relaxed text-muted">
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" />
                <span>
                  {info?.cloudConfigured
                    ? 'Cloudflare Workers + KV 边缘模式已就绪：手机出门用 5G、电脑盖上休眠也能秒开看最新同步的数据；每次同步完成自动秒推云端。'
                    : '仅允许本机局域网与 Tailscale 私有 IP 访问。'}
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Right: 5-Platform Auto-Discovery Scheduler */}
        <section className="panel p-5 lg:col-span-7 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-primary flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-accent" />
                <span>5 平台全自动查新与定时巡检</span>
              </h2>
              <p className="mt-0.5 text-xs text-muted">
                直接并发读取创作者后台作品列表：不走麦田手动发的内容也会自动收藏网址与指标
              </p>
            </div>
            <div className="flex items-center gap-2">
              {!info?.cdpRunning && (
                <button type="button" onClick={handleLaunchChrome} disabled={launchingChrome} className="btn-secondary px-3 py-1.5">
                  {launchingChrome ? '启动中...' : '启动专用 Chrome'}
                </button>
              )}
              <button
                type="button"
                disabled={savingCfg}
                onClick={() => handleUpdateSyncConfig({ enabled: !syncState?.enabled })}
                className={`rounded-full px-3 py-1 text-xs font-semibold border transition-colors ${
                  syncState?.enabled
                    ? 'border-success/40 bg-success/15 text-success'
                    : 'border-subtle bg-surface-subtle text-muted'
                }`}
              >
                {syncState?.enabled ? '自动巡检已开启' : '自动巡检已暂停'}
              </button>
            </div>
          </div>

          {/* Schedule Controls */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="space-y-1 text-xs">
              <span className="text-muted">增量巡检频率</span>
              <select
                value={syncState?.intervalMinutes ?? 120}
                disabled={savingCfg}
                onChange={(e) => handleUpdateSyncConfig({ intervalMinutes: Number(e.target.value) })}
                className="field"
              >
                <option value={30}>每 30 分钟</option>
                <option value={60}>每 1 小时</option>
                <option value={120}>每 2 小时（推荐）</option>
                <option value={240}>每 4 小时</option>
                <option value={360}>每 6 小时</option>
                <option value={1440}>仅每日定时</option>
              </select>
            </label>

            <label className="space-y-1 text-xs">
              <span className="text-muted">每日保底全量查新时间</span>
              <input
                type="time"
                value={`${String(syncState?.dailySweepHour ?? 22).padStart(2, '0')}:${String(syncState?.dailySweepMinute ?? 30).padStart(2, '0')}`}
                disabled={savingCfg}
                onChange={(e) => {
                  const [hh, mm] = e.target.value.split(':').map(Number);
                  if (Number.isFinite(hh) && Number.isFinite(mm)) {
                    handleUpdateSyncConfig({ dailySweepHour: hh, dailySweepMinute: mm });
                  }
                }}
                className="field tabular-nums"
              />
            </label>

            <div className="rounded-xl border border-subtle bg-surface-subtle p-2.5 text-xs space-y-1">
              <div className="flex items-center justify-between text-muted">
                <span>专用 Chrome 状态</span>
                <Clock className="h-3.5 w-3.5" />
              </div>
              <div className="flex items-center gap-1.5 font-semibold">
                <span className={`h-2 w-2 rounded-full ${info?.cdpRunning ? 'bg-success' : 'bg-warning'}`} />
                <span>{info?.cdpRunning ? 'CDP 9333 就绪' : '未启动（请点右上角启动）'}</span>
              </div>
              <div className="text-[11px] text-muted tabular-nums">上次同步：{fmtTime(syncState?.lastRunAt)}</div>
            </div>
          </div>

          {/* 5 Core Platforms Health Grid */}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
            {CORE_PLATFORMS.map(({ id, name }) => {
              const pCard = snapshot?.platforms.find((p) => p.id === id);
              const pRun = syncState?.platformStates?.[id];
              const st = pRun?.status || pCard?.status || 'empty';
              const isOk = st === 'ok';
              const isLogin = st === 'login_required';
              return (
                <div key={id} className="rounded-xl border border-subtle bg-surface-subtle p-3 space-y-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-xs font-bold text-primary">{name}</span>
                    {isOk ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-success shrink-0" />
                    ) : isLogin ? (
                      <AlertTriangle className="h-3.5 w-3.5 text-warning shrink-0" />
                    ) : (
                      <span className="h-2 w-2 rounded-full bg-muted/40 shrink-0" />
                    )}
                  </div>
                  <div className="text-base font-bold tabular-nums text-primary">
                    {pCard?.followerTotal != null ? fmtNum(pCard.followerTotal) : '--'}
                    <span className="ml-1 text-[10px] font-normal text-muted">粉</span>
                  </div>
                  <div className="text-[11px] text-muted tabular-nums">
                    {pCard?.postCount ?? 0} 条 · 涨粉 +{fmtNum(pCard?.totalNewFollowers ?? 0)}
                  </div>
                  {isLogin && (
                    <div className="text-[10px] font-medium text-warning">需在专用 Chrome 扫码</div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Latest Sync Log */}
          {syncState?.recentRuns?.[0] && (
            <div className="rounded-xl border border-subtle bg-surface-subtle px-3.5 py-2.5 text-xs text-secondary flex flex-wrap items-center justify-between gap-2">
              <span className="truncate">{syncState.recentRuns[0].message}</span>
              <span className="text-[11px] text-muted tabular-nums shrink-0">
                {fmtTime(syncState.recentRuns[0].finishedAt)} · {(syncState.recentRuns[0].durationMs / 1000).toFixed(1)}s
              </span>
            </div>
          )}
        </section>
      </div>

      {/* Unified Works Table Preview */}
      <section className="panel p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-primary">已自动收录的全部视频与帖子</h2>
            <p className="text-xs text-muted mt-0.5 tabular-nums">
              共 {snapshot?.summary.totalPosts ?? 0} 条 · 累计浏览 {fmtNum(snapshot?.summary.totalViews)} · 累计点赞 {fmtNum(snapshot?.summary.totalLikes)} · 累计收藏 {fmtNum(snapshot?.summary.totalFavorites)} · 归因涨粉 +{fmtNum(snapshot?.summary.totalNewFollowersFromPosts)}
            </p>
          </div>
          <div className="segments">
            <button type="button" aria-pressed={filterPlat === 'all'} onClick={() => setFilterPlat('all')} className={`segment ${filterPlat === 'all' ? 'segment-active' : ''}`}>全部</button>
            {CORE_PLATFORMS.map((p) => (
              <button key={p.id} type="button" aria-pressed={filterPlat === p.id} onClick={() => setFilterPlat(p.id)} className={`segment ${filterPlat === p.id ? 'segment-active' : ''}`}>
                {p.name}
              </button>
            ))}
          </div>
        </div>

        {visiblePosts.length === 0 ? (
          <div className="empty-state">
            暂无已收录的作品数据。确保专用 Chrome 已登录上述 5 个平台的创作者后台后，点击右上角「立即查新并同步 5 平台」即可自动抓回全部视频与帖子。
          </div>
        ) : (
          <div className="divide-y divide-subtle">
            {visiblePosts.slice(0, 30).map((post) => (
              <div key={post.key} className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="rounded-md border border-subtle bg-surface-subtle px-1.5 py-0.5 text-[11px] font-medium text-secondary">
                      {post.platformName}
                    </span>
                    {post.autoDiscovered && (
                      <span className="rounded-md bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium text-accent">自动收录</span>
                    )}
                    {post.publishedAt && <span className="text-[11px] text-muted tabular-nums">{post.publishedAt}</span>}
                  </div>
                  <div className="truncate text-sm font-medium text-primary">{post.title}</div>
                </div>
                <div className="flex items-center gap-4 tabular-nums text-secondary">
                  <span className="inline-flex items-center gap-1" title="浏览/播放"><Eye className="h-3.5 w-3.5 text-muted" />{fmtNum(post.views)}</span>
                  <span className="inline-flex items-center gap-1" title="点赞"><Heart className="h-3.5 w-3.5 text-muted" />{fmtNum(post.likes)}</span>
                  <span className="inline-flex items-center gap-1" title="收藏"><Bookmark className="h-3.5 w-3.5 text-muted" />{fmtNum(post.favorites)}</span>
                  <span className="inline-flex items-center gap-1 font-semibold text-accent" title="单条涨粉">
                    <UserPlus className="h-3.5 w-3.5" />{post.newFollowers != null ? `+${fmtNum(post.newFollowers)}` : '--'}
                  </span>
                  {/^https?:\/\//i.test(post.url) && (
                    <a href={post.url} target="_blank" rel="noreferrer" className="nav-tool" title="打开原链接">
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};

export default MobileSyncPanel;
