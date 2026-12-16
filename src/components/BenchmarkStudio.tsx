import { PageHeader } from './ui/PageHeader';
import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { BenchmarkAccount, BenchmarkWork } from '../types';
import { api } from '../api';
import { RefreshCw, Plus, ExternalLink, X, Search, Sparkles, Flame, TrendingUp, Clock, BarChart3 } from 'lucide-react';

interface BenchmarkStudioProps {
  accounts: BenchmarkAccount[];
  onRefreshAccounts: () => void;
  onNavigateTab: (tab: string) => void;
  onOpenDeconstructModal?: (title: string) => void;
}

const EMPTY_ADD = { name: '', type: 'benchmark' as 'benchmark' | 'mentor', platform: 'douyin', profileUrl: '', direction: '', fans: '', median: '' };
const EMPTY_WORK = { title: '', url: '', likes: '', favorites: '', comments: '', shares: '', publishTime: '' };
const FIELD_CLS = 'field';

const Modal: React.FC<{ title: string; sub?: string; wide?: boolean; onClose: () => void; children: React.ReactNode }> = ({
  title, sub, wide, onClose, children,
}) => (
  <div className="modal-backdrop">
    <div role="dialog" aria-modal="true" className={`modal-panel ${wide ? 'max-w-xl' : 'max-w-md'} p-5 space-y-3.5`}>
      <div className="flex items-center justify-between pb-2 border-b border-subtle">
        <div>
          <h3 className="text-sm font-bold text-primary">{title}</h3>
          {sub && <span className="text-[11px] text-muted tabular-nums">{sub}</span>}
        </div>
        <button aria-label="关闭" onClick={onClose} className="text-muted hover:text-secondary"><X className="w-4 h-4" /></button>
      </div>
      {children}
    </div>
  </div>
);

const Sparkline: React.FC<{ data: number[]; median: number }> = ({ data, median }) => {
  const gradientId = React.useId();
  if (!data?.length) return null;
  const w = 240, h = 65, pad = 6;
  const min = Math.min(...data) * 0.8;
  const max = Math.max(...data, median * 1.5) * 1.15;
  const rng = max - min || 1;
  const pts = data.map((val, i) => ({
    x: pad + (data.length > 1 ? i / (data.length - 1) : 0.5) * (w - pad * 2),
    y: h - pad - ((val - min) / rng) * (h - pad * 2), val,
  }));
  const d = pts.reduce((acc, p, i) => {
    if (i === 0) return `M ${p.x} ${p.y}`;
    const cx = (pts[i - 1].x + p.x) / 2;
    return `${acc} C ${cx} ${pts[i - 1].y}, ${cx} ${p.y}, ${p.x} ${p.y}`;
  }, '');
  const medY = h - pad - ((median - min) / rng) * (h - pad * 2);
  return (
    <svg role="img" aria-label="互动趋势与中位线" className="w-full h-16 overflow-visible" viewBox={`0 0 ${w} ${h}`}>
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="rgb(var(--accent))" stopOpacity="0.28" />
          <stop offset="100%" stopColor="rgb(var(--accent))" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${d} L ${pts[pts.length - 1].x} ${h} L ${pts[0].x} ${h} Z`} fill={`url(#${gradientId})`} />
      <line x1={pad} y1={medY} x2={w - pad} y2={medY} stroke="rgb(var(--text-muted))" strokeWidth="1" strokeDasharray="2,3" strokeOpacity="0.6" />
      <path d={d} fill="none" stroke="rgb(var(--text-secondary))" strokeWidth="1.2" strokeLinecap="round" />
      {pts.filter(p => p.val >= median * 1.4).map((p, i) => <circle key={i} cx={p.x} cy={p.y} r="2.8" fill="rgb(var(--accent))" stroke="rgb(var(--surface))" strokeWidth="1.2" />)}
    </svg>
  );
};

function snapshotDiff(snaps?: BenchmarkAccount['snapshots']) {
  if (!snaps || snaps.length < 2) return null;
  const [latest, prev] = [...snaps].sort((a, b) => (b.observedAt || '').localeCompare(a.observedAt || ''));
  if (latest.fansCount != null && prev.fansCount != null) {
    const d = latest.fansCount - prev.fansCount;
    return d === 0 ? '0 (无变动)' : `${d > 0 ? '+' : ''}${d.toLocaleString()} (有界变动)`;
  }
  return '非数值快照对比';
}

export const BenchmarkStudio: React.FC<BenchmarkStudioProps> = ({
  accounts, onRefreshAccounts, onNavigateTab, onOpenDeconstructModal,
}) => {
  const [viewMode, setViewMode] = useState<'radar' | 'accounts'>('radar');
  const [threshold, setThreshold] = useState(2.5);
  const [dateRange, setDateRange] = useState<'week' | 'month' | 'all'>('week');
  const [workFilter, setWorkFilter] = useState<'viral' | 'all'>('viral');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<'multiplier' | 'likes' | 'time'>('multiplier');
  const [syncing, setSyncing] = useState(false);

  // Velocity & Breakout Radar state
  const [radarWindow, setRadarWindow] = useState<number>(168);
  const [radarOrigin, setRadarOrigin] = useState<'all' | 'benchmark' | 'self'>('all');
  const [radarPlatform, setRadarPlatform] = useState<string>('all');
  const [radarData, setRadarData] = useState<any>(null);
  const [radarLoading, setRadarLoading] = useState(false);

  const [addOpen, setAddOpen] = useState(false);
  const [addForm, setAddForm] = useState(EMPTY_ADD);
  const [workAcc, setWorkAcc] = useState<BenchmarkAccount | null>(null);
  const [workForm, setWorkForm] = useState(EMPTY_WORK);
  const [savingWork, setSavingWork] = useState(false);
  const [snapAcc, setSnapAcc] = useState<BenchmarkAccount | null>(null);
  const [snap, setSnap] = useState({ raw: '', precision: 'approximate' as 'exact' | 'approximate' | 'unknown' | 'error', source: 'manual' as 'manual' | 'tikhub', error: '' });
  const [savingSnap, setSavingSnap] = useState(false);
  const [reportAcc, setReportAcc] = useState<BenchmarkAccount | null>(null);
  const [reportInput, setReportInput] = useState('');

  const loadRadar = useCallback(async () => {
    setRadarLoading(true);
    try {
      const res = await api.getVelocityRadar({
        windowHours: radarWindow,
        origin: radarOrigin,
        platform: radarPlatform,
        minBreakout: threshold,
        limit: 25,
      });
      setRadarData(res);
    } catch (err) {
      console.error('Failed to load velocity radar:', err);
    } finally {
      setRadarLoading(false);
    }
  }, [radarWindow, radarOrigin, radarPlatform, threshold]);

  useEffect(() => { loadRadar(); }, [loadRadar, accounts.length]);

  const handleToggleType = async (acc: BenchmarkAccount, e: React.MouseEvent) => {
    e.stopPropagation();
    try { await api.updateBenchmark(acc.id, { type: acc.type === 'benchmark' ? 'mentor' : 'benchmark' }); onRefreshAccounts(); }
    catch (err) { console.error(err); }
  };

  const handleDelete = async (id: string, name: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!window.confirm(`确定要移除账号「${name}」吗？`)) return;
    try { await api.deleteBenchmark(id); onRefreshAccounts(); } catch (err) { console.error(err); }
  };

  const handleSync = async () => {
    setSyncing(true);
    try { await api.syncBenchmarks(); onRefreshAccounts(); await loadRadar(); } catch (err) { console.error(err); }
    finally { setSyncing(false); }
  };

  const handleSaveWork = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!workAcc || !workForm.title.trim()) return;
    setSavingWork(true);
    try {
      await api.upsertBenchmarkWork(workAcc.id, {
        title: workForm.title.trim(),
        url: workForm.url.trim() || undefined,
        likes: parseInt(workForm.likes, 10) || 0,
        favorites: workForm.favorites ? parseInt(workForm.favorites, 10) || 0 : 0,
        comments: workForm.comments ? parseInt(workForm.comments, 10) || 0 : 0,
        shares: workForm.shares ? parseInt(workForm.shares, 10) || 0 : 0,
        publishTime: workForm.publishTime.trim() || undefined,
      });
      setWorkAcc(null);
      setWorkForm(EMPTY_WORK);
      onRefreshAccounts();
      await loadRadar();
    } catch (err: any) {
      alert('录入对标作品失败: ' + err.message);
    } finally {
      setSavingWork(false);
    }
  };

  // BM-01: Never inject fake default fan/median values when user leaves blank
  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addForm.name.trim()) return;
    try {
      await api.createBenchmark({
        name: addForm.name.trim(), type: addForm.type, platform: addForm.platform as any,
        profileUrl: addForm.profileUrl.trim() || undefined,
        contentDirection: addForm.direction.trim() || undefined,
        fansCount: addForm.fans.trim() ? addForm.fans.trim() : '未知',
        medianEngagement: addForm.median.trim() ? parseInt(addForm.median, 10) || 0 : 0,
      });
      setAddOpen(false);
      setAddForm(EMPTY_ADD);
      onRefreshAccounts();
    } catch (err) { console.error(err); }
  };

  const handleSaveSnap = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!snapAcc) return;
    setSavingSnap(true);
    try {
      await api.addFollowerSnapshot(snapAcc.id, {
        fansCountRaw: snap.raw.trim() || '未知', precision: snap.precision, source: snap.source,
        error: snap.precision === 'error' ? snap.error.trim() || '采集失败' : undefined,
      });
      setSnapAcc(null);
      onRefreshAccounts();
    } catch (err: any) { alert('保存粉丝快照失败: ' + err.message); }
    finally { setSavingSnap(false); }
  };

  const filteredAccounts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? accounts.filter(a => a.name.toLowerCase().includes(q) || a.works?.some(w => w.title.toLowerCase().includes(q))) : accounts;
  }, [accounts, search]);

  const sampleWorks = useMemo(() => {
    const nowMs = Date.now();
    const cutoffMs = dateRange === 'week' ? nowMs - 7 * 86400e3 : dateRange === 'month' ? nowMs - 30 * 86400e3 : 0;
    const list: Array<BenchmarkWork & { accountName: string }> = [];
    for (const acc of accounts) {
      for (const w of acc.works || []) {
        const pubMs = new Date((w.publishTime || '').replace(' ', 'T')).getTime();
        if (cutoffMs > 0 && Number.isFinite(pubMs) && pubMs < cutoffMs) continue;
        if (workFilter === 'viral' && w.multiplier < threshold) continue;
        list.push({ ...w, accountName: acc.name });
      }
    }
    return list.sort((a, b) => sortBy === 'multiplier' ? b.multiplier - a.multiplier : sortBy === 'likes' ? b.likes - a.likes : b.publishTime.localeCompare(a.publishTime));
  }, [accounts, dateRange, workFilter, threshold, sortBy]);

  const olderCount = Math.max(0, accounts.reduce((s, a) => s + (a.works?.length || 0), 0) - sampleWorks.length);
  const latestSync = useMemo(() => {
    const ts = accounts.flatMap(a => [a.latestSnapshot?.observedAt || '', a.lastSyncedAt || '']).sort().pop();
    return ts ? new Date(ts).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '未记录';
  }, [accounts]);

  return (
    <div className="studio-page">
      <PageHeader eyebrow="选题研究 · 账号观察" title="老师和对标"
        description="从老师学理念，从对标账号看做法。点击卡片切换身份，选中作品后可手动拆解。">
        <div className="flex flex-col items-start gap-1.5 md:items-end">
          <button onClick={handleSync} disabled={syncing} className="btn-primary">
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />{syncing ? '正在检查...' : '同步老师和对标'}
          </button>
          <span className="text-[11px] text-muted">最近采样：{latestSync} · 仅采集公开最新页</span>
        </div>
      </PageHeader>

      <div className="flex flex-wrap items-center justify-between gap-3 text-xs font-medium">
        <div className="flex flex-wrap items-center gap-5">
          <button onClick={() => onNavigateTab('radar')} className="pb-2 text-muted hover:text-primary">进来的</button>
          <button onClick={() => setViewMode('radar')} className={`pb-2 flex items-center gap-1.5 ${viewMode === 'radar' ? 'text-accent border-b-2 border-accent font-semibold' : 'text-muted hover:text-primary'}`}>
            <Flame className="w-3.5 h-3.5" />起量增速 & 黑马雷达
            {radarData?.summary?.breakoutCount > 0 && (
              <span className="text-[10px] px-1.5 py-0.2 bg-accent-soft text-accent rounded-full tabular-nums">{radarData.summary.breakoutCount}</span>
            )}
          </button>
          <button onClick={() => setViewMode('accounts')} className={`pb-2 ${viewMode === 'accounts' ? 'text-accent border-b-2 border-accent font-semibold' : 'text-muted hover:text-primary'}`}>
            老师和对标 ({accounts.length})
          </button>
          <button onClick={() => onNavigateTab('ideas')} className="pb-2 text-muted hover:text-primary flex items-center gap-1">
            拆解报告
          </button>
        </div>
        <button onClick={() => setAddOpen(true)} className="px-2.5 py-1 rounded-lg bg-surface-subtle hover:bg-surface-hover border border-subtle text-secondary flex items-center gap-1">
          <Plus className="w-3.5 h-3.5" />加对标账号
        </button>
      </div>

      {viewMode === 'radar' ? (
        <div className="space-y-4">
          {/* Radar Summary KPIs */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {[
              { label: '已追踪作品', value: radarData?.summary?.totalTrackedWorks ?? 0, sub: `当前窗口 ${radarData?.summary?.windowWorks ?? 0} 条`, cls: 'text-primary' },
              { label: '实测增速作品', value: radarData?.summary?.measuredCount ?? 0, sub: '≥2次快照真实赞/小时', cls: 'text-success' },
              { label: `破圈黑马 (≥${threshold}×)`, value: radarData?.summary?.breakoutCount ?? 0, sub: '相对账号中位点赞倍数', cls: 'text-accent' },
              { label: '我的待裂变黑马', value: radarData?.summary?.selfBreakoutCount ?? 0, sub: '来自麦田回采数据', cls: 'text-warning' },
            ].map(card => (
              <div key={card.label} className="panel p-3.5 space-y-0.5">
                <div className="text-[11px] text-muted">{card.label}</div>
                <div className={`text-xl font-bold tabular-nums ${card.cls}`}>{card.value}</div>
                <div className="text-[10px] text-muted">{card.sub}</div>
              </div>
            ))}
          </div>

          {/* Radar Filter Strip */}
          <div className="panel p-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="segments">
                {([[24, '24h'], [72, '72h'], [168, '7天'], [720, '30天'], [0, '全部']] as const).map(([h, l]) => (
                  <button key={h} onClick={() => setRadarWindow(h)} className={`px-2.5 py-1 rounded-md font-medium ${radarWindow === h ? 'segment-active' : 'hover:text-primary'}`}>{l}</button>
                ))}
              </div>
              <div className="segments">
                {([['all', '全部来源'], ['benchmark', '对标账号'], ['self', '我的作品']] as const).map(([k, l]) => (
                  <button key={k} onClick={() => setRadarOrigin(k)} className={`px-2.5 py-1 rounded-md font-medium ${radarOrigin === k ? 'segment-active' : 'hover:text-primary'}`}>{l}</button>
                ))}
              </div>
              <select value={radarPlatform} onChange={e => setRadarPlatform(e.target.value)} className="px-2.5 py-1 bg-surface-subtle border border-strong rounded-lg text-xs text-primary">
                <option value="all">全平台</option>
                <option value="x">X / 推特</option>
                <option value="xiaohongshu">小红书</option>
                <option value="douyin">抖音</option>
                <option value="channels">视频号</option>
                <option value="bilibili">B站</option>
              </select>
              <div className="flex items-center gap-1.5 pl-1">
                <span className="text-muted">黑马门槛</span>
                <input type="range" min={1.5} max={8} step={0.5} value={threshold} onChange={e => setThreshold(Number(e.target.value))} className="w-20 h-1.5 bg-surface-subtle rounded-lg cursor-pointer accent-accent" />
                <span className="text-secondary font-bold tabular-nums w-8">{threshold.toFixed(1)}×</span>
              </div>
            </div>
            <button onClick={loadRadar} disabled={radarLoading} className="px-2.5 py-1 rounded-lg bg-surface-subtle hover:bg-surface-hover text-secondary flex items-center gap-1 border border-subtle">
              <RefreshCw className={`w-3 h-3 ${radarLoading ? 'animate-spin' : ''}`} />刷新雷达
            </button>
          </div>

          {/* Dual Leaderboards: Velocity Rising vs Breakout Dark-Horses */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {/* Left: Rising Velocity */}
            <div className="panel overflow-hidden">
              <div className="px-4 py-3 border-b border-subtle flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-bold text-primary">
                  <TrendingUp className="w-4 h-4 text-success" />
                  <span>正在起量榜（赞 / 小时增速）</span>
                </div>
                <span className="text-[11px] text-muted">优先实测快照差 · 兜底发布均速</span>
              </div>
              {!(radarData?.velocityTop?.length) ? (
                <div className="p-8 text-center text-xs text-muted space-y-2">
                  <div>当前时间窗口暂无作品数据</div>
                  <div className="text-[11px]">在「老师和对标」录入对标作品，或在「麦田发车台」回采帖子数据后将自动追踪起量斜率</div>
                </div>
              ) : (
                <div className="divide-y divide-subtle max-h-[420px] overflow-y-auto">
                  {radarData.velocityTop.map((w: any, idx: number) => (
                    <div key={w.key} className="p-3 hover:bg-surface-hover flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[10px] font-mono text-muted w-4">#{idx + 1}</span>
                          <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold tabular-nums ${w.velocityMode === 'measured' ? 'bg-success/15 text-success' : 'bg-surface-subtle text-secondary'}`}>
                            {w.velocityLikesPerHour} 赞/时 · {w.velocityMode === 'measured' ? `实测 +${w.deltaLikes}/${w.deltaHours}h` : '发布均速'}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-surface-subtle text-muted text-[10px] font-mono uppercase">{w.platform}</span>
                          {w.origin === 'self' && <span className="px-1.5 py-0.5 rounded bg-warning/15 text-warning text-[10px] font-semibold">我的</span>}
                        </div>
                        <div className="text-xs font-semibold text-primary line-clamp-2">
                          {w.url ? <a href={w.url} target="_blank" rel="noopener noreferrer" className="hover:text-accent hover:underline">{w.title}</a> : w.title}
                        </div>
                        <div className="text-[11px] text-muted flex flex-wrap gap-3 tabular-nums">
                          <span>{w.accountName}</span>
                          <span>赞 {w.likes.toLocaleString()}</span>
                          <span>藏 {w.favorites.toLocaleString()}</span>
                          <span>转 {w.shares.toLocaleString()}</span>
                          <span>快照 {w.snapshotCount}次</span>
                        </div>
                      </div>
                      <button onClick={() => (onOpenDeconstructModal ? onOpenDeconstructModal(w.title) : onNavigateTab('ideas'))} className="px-2.5 py-1 btn-primary rounded-md text-[11px] shrink-0">拆解</button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Right: Breakout Dark-Horses */}
            <div className="panel overflow-hidden">
              <div className="px-4 py-3 border-b border-subtle flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-bold text-primary">
                  <Flame className="w-4 h-4 text-accent" />
                  <span>爆发黑马榜（相对账号中位倍数）</span>
                </div>
                <span className="text-[11px] text-muted">小号出爆款一眼揪出</span>
              </div>
              {!(radarData?.breakoutTop?.length) ? (
                <div className="p-8 text-center text-xs text-muted">当前时间窗口暂无爆发样本</div>
              ) : (
                <div className="divide-y divide-subtle max-h-[420px] overflow-y-auto">
                  {radarData.breakoutTop.map((w: any, idx: number) => (
                    <div key={w.key} className="p-3 hover:bg-surface-hover flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[10px] font-mono text-muted w-4">#{idx + 1}</span>
                          <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold tabular-nums ${w.isBreakout ? 'bg-accent-soft text-accent' : 'bg-surface-subtle text-secondary'}`}>
                            {w.breakoutMultiplier.toFixed(1)}× {w.isBreakout ? '黑马' : '常态'}
                          </span>
                          <span className="text-[10px] text-muted tabular-nums">({w.likes.toLocaleString()} vs 中位 {w.accountMedianLikes.toLocaleString()})</span>
                          {w.commerceSignal && <span className="px-1.5 py-0.5 rounded bg-warning/15 text-warning text-[10px] font-semibold">商业/带货信号</span>}
                        </div>
                        <div className="text-xs font-semibold text-primary line-clamp-2">
                          {w.url ? <a href={w.url} target="_blank" rel="noopener noreferrer" className="hover:text-accent hover:underline">{w.title}</a> : w.title}
                        </div>
                        <div className="text-[11px] text-muted flex flex-wrap gap-3 tabular-nums">
                          <span>{w.accountName}</span>
                          <span>增速 {w.velocityLikesPerHour} 赞/时</span>
                          <span>{w.publishedAt?.slice(0, 16).replace('T', ' ')}</span>
                        </div>
                      </div>
                      <button onClick={() => (onOpenDeconstructModal ? onOpenDeconstructModal(w.title) : onNavigateTab('ideas'))} className="px-2.5 py-1 btn-primary rounded-md text-[11px] shrink-0">拆解</button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Account Schedule & Monetization Profiles */}
          {radarData?.profiles?.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-bold text-primary">
                <BarChart3 className="w-4 h-4 text-info" />
                <span>账号排期节奏与变现画像（{radarData.profiles.length} 个活跃账号）</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                {radarData.profiles.map((p: any) => (
                  <div key={p.accountId} className="panel p-3.5 space-y-2.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-primary truncate">{p.accountName}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-subtle text-muted font-mono uppercase">{p.platform}</span>
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-[11px] tabular-nums bg-surface-subtle p-2 rounded-lg">
                      <div><div className="text-muted text-[10px]">中位点赞</div><div className="font-bold text-primary">{p.medianLikes.toLocaleString()}</div></div>
                      <div><div className="text-muted text-[10px]">黑马率</div><div className="font-bold text-accent">{p.breakoutRatePct}% ({p.breakoutCount}/{p.worksCount})</div></div>
                      <div><div className="text-muted text-[10px]">商业信号率</div><div className="font-bold text-warning">{p.commerceRatePct}%</div></div>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-muted">
                      <span className="flex items-center gap-1"><Clock className="w-3 h-3" />黄金时段：<strong className="text-secondary">{p.goldenSlot}</strong></span>
                      <span>发文间隔：<strong className="text-secondary tabular-nums">{p.avgPublishIntervalHours != null ? `${p.avgPublishIntervalHours}h` : '样本不足'}</strong></span>
                    </div>
                    {p.topKeywords?.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {p.topKeywords.map((kw: any) => (
                          <span key={kw.term} className="text-[10px] px-1.5 py-0.5 rounded bg-surface-subtle border border-subtle text-secondary">
                            {kw.term} ({kw.count})
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <>

      <div className="panel p-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 pl-1">
            <span className="text-muted font-medium">爆款门槛</span>
            <input type="range" min={2} max={10} step={1} value={threshold} onChange={e => setThreshold(Number(e.target.value))} className="w-24 h-1.5 bg-surface-subtle rounded-lg cursor-pointer accent-accent" />
            <span className="text-secondary font-bold tabular-nums w-9 whitespace-nowrap">{threshold.toFixed(1)}×</span>
          </div>
          <div className="segments">
            {([['week', '这一周'], ['month', '30天'], ['all', '全部']] as const).map(([k, l]) => (
              <button key={k} onClick={() => setDateRange(k)} className={`px-2.5 py-1 rounded-md font-medium ${dateRange === k ? 'segment-active' : 'hover:text-primary'}`}>{l}</button>
            ))}
          </div>
          <div className="segments">
            {([['viral', '爆款'], ['all', '全部作品']] as const).map(([k, l]) => (
              <button key={k} onClick={() => setWorkFilter(k)} className={`px-2.5 py-1 rounded-md font-medium ${workFilter === k ? 'segment-active' : 'hover:text-primary'}`}>{l}</button>
            ))}
          </div>
          <div className="relative">
            <input placeholder="搜标题" value={search} onChange={e => setSearch(e.target.value)} className="pl-7 pr-3 py-1 bg-surface-subtle border border-strong rounded-lg text-xs text-primary w-36" />
            <Search className="w-3.5 h-3.5 text-muted absolute left-2 top-1.5 pointer-events-none" />
          </div>
        </div>
        <div className="flex items-center gap-1 ml-auto">
          {([['multiplier', '按倍数'], ['likes', '按点赞'], ['time', '按时间']] as const).map(([k, l]) => (
            <button key={k} onClick={() => setSortBy(k)} className={`px-2.5 py-1 rounded-md font-medium ${sortBy === k ? 'bg-surface-subtle text-primary font-semibold' : 'text-muted hover:text-primary'}`}>{l}</button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-4">
        {filteredAccounts.map(acc => {
          const diff = snapshotDiff(acc.snapshots);
          return (
            <div key={acc.id} className="panel hover:border-strong transition-colors p-3.5 flex flex-col justify-between group">
              <div className="flex items-center justify-between gap-1.5 mb-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <button onClick={e => handleToggleType(acc, e)} className={`px-1.5 py-0.5 rounded text-[11px] font-medium shrink-0 border ${acc.type === 'mentor' ? 'bg-accent-soft text-accent border-subtle' : 'bg-surface-subtle text-muted border-subtle'}`}>
                    {acc.type === 'mentor' ? '老师' : '对标'}
                  </button>
                  <span className="text-xs font-semibold text-primary truncate" title={acc.name}>{acc.name}</span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <span className="text-[11px] text-muted tabular-nums">{acc.fansCount}</span>
                  <button aria-label={`删除 ${acc.name}`} onClick={e => handleDelete(acc.id, acc.name, e)} className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-muted hover:text-danger p-0.5"><X className="w-3 h-3" /></button>
                </div>
              </div>
              <div className="my-1"><Sparkline data={acc.trendData} median={acc.medianEngagement} /></div>
              <div className="flex justify-between text-[11px] text-muted py-1.5 border-t border-subtle tabular-nums">
                <span><span className="text-muted font-sans mr-0.5">中位</span><strong className="text-secondary">{acc.medianEngagement.toLocaleString()}</strong></span>
                <span><span className="text-muted font-sans mr-0.5">作品</span><strong className="text-secondary">{acc.worksCount}</strong></span>
                <span><span className="text-accent font-sans mr-0.5">爆款</span><strong className="text-accent">{acc.viralCount}</strong></span>
              </div>
              {diff && <div className="text-[11px] tabular-nums py-1 border-t border-subtle flex justify-between"><span className="text-muted">快照对比:</span><span className="text-secondary font-semibold">{diff}</span></div>}
              <div className="flex items-center justify-between text-[11px] text-muted pt-1.5 border-t border-subtle">
                {acc.isLegacyUnverified ? <span className="px-1.5 py-0.5 rounded bg-warning/10 text-warning tabular-nums text-[11px] border border-subtle">未验证历史</span> : <span>{acc.lastSyncedAt || '刚刚记录'}</span>}
                <div className="flex items-center gap-1.5">
                  <button onClick={() => { setWorkAcc(acc); setWorkForm(EMPTY_WORK); }} className="px-1.5 py-0.5 rounded bg-accent-soft hover:bg-surface-hover text-accent font-medium">+作品</button>
                  <button onClick={() => { setSnapAcc(acc); setSnap({ raw: acc.latestSnapshot?.fansCountRaw || acc.fansCount || '', precision: acc.latestSnapshot?.precision || 'approximate', source: 'manual', error: '' }); }} className="px-1.5 py-0.5 rounded bg-surface-subtle hover:bg-surface-hover text-accent font-medium">快照</button>
                  <button onClick={() => { setReportAcc(acc); setReportInput(acc.geminiReportNotes || ''); }} className="px-1.5 py-0.5 rounded bg-surface-subtle hover:bg-surface-hover text-secondary font-medium">报告</button>
                  <a href={acc.profileUrl || '#'} target="_blank" rel="noreferrer" className="hover:text-secondary flex items-center gap-0.5">主页<ExternalLink className="w-2.5 h-2.5" /></a>
                </div>
              </div>
            </div>
          );
        })}
        <div onClick={() => setAddOpen(true)} className="border-2 border-dashed border-subtle hover:border-strong rounded-lg bg-surface-subtle hover:bg-surface-hover flex flex-col items-center justify-center p-6 cursor-pointer text-muted hover:text-secondary min-h-[170px]">
          <div className="w-7 h-7 rounded-full bg-surface shadow-panel flex items-center justify-center mb-2 text-muted"><Plus className="w-4 h-4" /></div>
          <span className="text-xs font-semibold text-secondary mb-0.5">加一个老师或对标</span>
          <span className="text-[11px] text-muted">抖音，小红书，X，视频号</span>
        </div>
      </div>

      <div className="space-y-3 pt-1">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-semibold text-primary">爆款样本 {sampleWorks.length} 条{olderCount > 0 ? ` · 更早的 ${olderCount} 条在「全部」里` : ''}</span>
          <div className="text-[11px] text-muted flex items-center gap-3">
            <span>互动结构：</span>
            <span className="flex items-center gap-1"><span className="w-2 h-2 bg-success rounded-sm" />收藏</span>
            <span className="flex items-center gap-1"><span className="w-2 h-2 bg-info rounded-sm" />转发</span>
            <span className="flex items-center gap-1"><span className="w-2 h-2 bg-warning rounded-sm" />评论</span>
          </div>
        </div>

        {!sampleWorks.length ? (
          <div className="panel p-10 text-center space-y-1.5">
            <div className="text-xs font-medium text-secondary">当前时间范围暂无新爆款</div>
            <button onClick={() => setDateRange('all')} className="text-xs text-accent hover:underline font-medium">查看全部历史爆款样本 →</button>
          </div>
        ) : (
          <div className="panel divide-y divide-subtle overflow-hidden">
            {sampleWorks.map(w => (
              <div key={w.id} className="p-3.5 hover:bg-surface-hover flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-0.5 min-w-0 flex-[1_1_16rem]">
                  <div className="flex items-center gap-2">
                    <span className="px-1.5 py-0.5 bg-surface-subtle text-accent rounded text-[11px] font-bold tabular-nums">{w.multiplier.toFixed(1)}× 爆款</span>
                    <span className="text-xs font-semibold text-primary truncate">{w.title}</span>
                  </div>
                  <div className="text-[11px] text-muted flex gap-4"><span>来源：{w.accountName}</span><span>{w.publishTime}</span></div>
                </div>
                <div className="flex items-center gap-5 text-xs shrink-0 tabular-nums">
                  <div className="text-right"><div className="font-semibold text-primary">{w.likes.toLocaleString()}</div><div className="text-[11px] font-sans text-muted">点赞</div></div>
                  <div className="text-right"><div className="font-semibold text-success">{w.favorites.toLocaleString()}</div><div className="text-[11px] font-sans text-muted">收藏</div></div>
                  <div className="text-right"><div className="font-semibold text-info">{w.shares.toLocaleString()}</div><div className="text-[11px] font-sans text-muted">转发</div></div>
                  <button onClick={() => (onOpenDeconstructModal ? onOpenDeconstructModal(w.title) : onNavigateTab('ideas'))} className="px-3 py-1 btn-primary rounded-md font-sans font-medium">拆解</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
        </>
      )}

      {workAcc && (
        <Modal title={`录入 / 刷新作品指标 · ${workAcc.name}`} sub="同名或同链接更新会自动追加时间快照，计算真实赞/小时增速" onClose={() => setWorkAcc(null)}>
          <form onSubmit={handleSaveWork} className="space-y-3 text-xs">
            <input required placeholder="作品标题 *" value={workForm.title} onChange={e => setWorkForm({ ...workForm, title: e.target.value })} className={FIELD_CLS} />
            <input placeholder="作品链接 (可选，同链接再次录入自动算实测增速)" value={workForm.url} onChange={e => setWorkForm({ ...workForm, url: e.target.value })} className={FIELD_CLS} />
            <div className="grid grid-cols-2 gap-2.5">
              <input required type="number" min={0} placeholder="点赞数 *" value={workForm.likes} onChange={e => setWorkForm({ ...workForm, likes: e.target.value })} className={FIELD_CLS} />
              <input type="number" min={0} placeholder="收藏数" value={workForm.favorites} onChange={e => setWorkForm({ ...workForm, favorites: e.target.value })} className={FIELD_CLS} />
              <input type="number" min={0} placeholder="评论数" value={workForm.comments} onChange={e => setWorkForm({ ...workForm, comments: e.target.value })} className={FIELD_CLS} />
              <input type="number" min={0} placeholder="转发数" value={workForm.shares} onChange={e => setWorkForm({ ...workForm, shares: e.target.value })} className={FIELD_CLS} />
            </div>
            <input placeholder="发布时间 (可选，如 2026-12-16 18:30，留空为当前)" value={workForm.publishTime} onChange={e => setWorkForm({ ...workForm, publishTime: e.target.value })} className={FIELD_CLS} />
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setWorkAcc(null)} className="px-3 py-1.5 bg-surface-subtle text-secondary rounded-lg font-medium">取消</button>
              <button type="submit" disabled={savingWork} className="px-4 py-1.5 btn-primary font-medium">{savingWork ? '保存中...' : '保存并写入快照'}</button>
            </div>
          </form>
        </Modal>
      )}

      {addOpen && (
        <Modal title="加一个老师或对标账号" onClose={() => setAddOpen(false)}>
          <form onSubmit={handleAdd} className="space-y-3 text-xs">
            <input required placeholder="账号名称 *" value={addForm.name} onChange={e => setAddForm({ ...addForm, name: e.target.value })} className={FIELD_CLS} />
            <input placeholder="主页链接 / @handle (可选)" value={addForm.profileUrl} onChange={e => setAddForm({ ...addForm, profileUrl: e.target.value })} className={`${FIELD_CLS} tabular-nums`} />
            <div className="grid grid-cols-2 gap-2.5">
              <select value={addForm.type} onChange={e => setAddForm({ ...addForm, type: e.target.value as any })} className={FIELD_CLS}>
                <option value="benchmark">对标（看复制）</option><option value="mentor">老师（学理念）</option>
              </select>
              <select value={addForm.platform} onChange={e => setAddForm({ ...addForm, platform: e.target.value })} className={FIELD_CLS}>
                <option value="douyin">抖音</option><option value="xiaohongshu">小红书</option><option value="channels">视频号</option><option value="twitter">推特 / X</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <input placeholder="粉丝体量（留空记为未知）" value={addForm.fans} onChange={e => setAddForm({ ...addForm, fans: e.target.value })} className={FIELD_CLS} />
              <input type="number" placeholder="中位互动数（留空记为 0）" value={addForm.median} onChange={e => setAddForm({ ...addForm, median: e.target.value })} className={FIELD_CLS} />
            </div>
            <input placeholder="内容垂直方向 (可选)" value={addForm.direction} onChange={e => setAddForm({ ...addForm, direction: e.target.value })} className={FIELD_CLS} />
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setAddOpen(false)} className="px-3 py-1.5 bg-surface-subtle text-secondary rounded-lg font-medium">取消</button>
              <button type="submit" className="px-4 py-1.5 btn-primary font-medium">确认添加</button>
            </div>
          </form>
        </Modal>
      )}

      {snapAcc && (
        <Modal title={`粉丝快照采集 · ${snapAcc.name}`} onClose={() => setSnapAcc(null)}>
          <p className="text-xs text-muted">两期快照展示有界变动；采集失败时保留上一有效值，绝不伪造趋势。</p>
          <form onSubmit={handleSaveSnap} className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2.5">
              <select value={snap.source} onChange={e => setSnap({ ...snap, source: e.target.value as any })} className={FIELD_CLS}>
                <option value="manual">手动录入</option><option value="tikhub">TikHub 采集</option>
              </select>
              <select value={snap.precision} onChange={e => setSnap({ ...snap, precision: e.target.value as any })} className={FIELD_CLS}>
                <option value="approximate">约数 (如 50万)</option><option value="exact">精确</option>
                <option value="unknown">未知</option><option value="error">采集失败 (保留前值)</option>
              </select>
            </div>
            {snap.precision !== 'error'
              ? <input required placeholder="粉丝数文本（如 52.3万、12000）" value={snap.raw} onChange={e => setSnap({ ...snap, raw: e.target.value })} className={FIELD_CLS} />
              : <input required placeholder="采集失败原因" value={snap.error} onChange={e => setSnap({ ...snap, error: e.target.value })} className="w-full px-3 py-2 border border-strong rounded-lg text-danger bg-danger/10" />}
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setSnapAcc(null)} className="px-3 py-1.5 bg-surface-subtle text-secondary rounded-lg font-medium">取消</button>
              <button type="submit" disabled={savingSnap} className="px-4 py-1.5 btn-primary font-medium">{savingSnap ? '保存中...' : '录入快照'}</button>
            </div>
          </form>
        </Modal>
      )}

      {reportAcc && (
        <Modal wide title={`账号样本分析报告 · ${reportAcc.name}`} sub={`平台: ${reportAcc.platform} | 粉丝体量: ${reportAcc.fansCount}`} onClose={() => setReportAcc(null)}>
          <div className="p-3 bg-surface-subtle border border-subtle rounded-xl space-y-1 text-xs">
            <div className="flex justify-between"><span className="text-muted">已观测作品数:</span><strong className="tabular-nums text-primary">{reportAcc.works?.length || reportAcc.worksCount || 0} 篇</strong></div>
            <div className="flex justify-between"><span className="text-muted">最早观测样本:</span><span className="font-mono text-secondary">{reportAcc.earliestSampleDate || reportAcc.earliestSampleTime || '暂无采样'} (非注册时间)</span></div>
            <div className="flex justify-between"><span className="text-muted">最近观测时间:</span><span className="tabular-nums text-secondary">{reportAcc.lastSyncedAt || '暂无'}</span></div>
          </div>
          <div className="p-3 bg-surface-subtle border border-subtle rounded-xl space-y-2 text-xs">
            <span className="font-bold text-accent flex items-center gap-1"><Sparkles className="w-3.5 h-3.5 text-accent" />Gemini 订阅深度拆解报告 / 观察笔记</span>
            <textarea rows={4} value={reportInput} onChange={e => setReportInput(e.target.value)} placeholder="[事实陈述]：...\n[策略推论]：..." className="w-full p-2 bg-surface-subtle border border-strong rounded-lg text-xs text-primary resize-none" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setReportAcc(null)} className="px-3 py-1 bg-surface-subtle text-secondary rounded-lg font-medium">关闭</button>
              <button
                type="button"
                onClick={async () => {
                  if (!reportInput.trim()) return;
                  try { await api.updateBenchmark(reportAcc.id, { ...reportAcc, geminiReportNotes: reportInput.trim() }); onRefreshAccounts(); alert('✅ 已保存至账号档案'); }
                  catch (e: any) { alert('保存失败: ' + e.message); }
                }}
                className="px-3 py-1 btn-primary font-medium"
              >保存拆解报告</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};
