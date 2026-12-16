import React, { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, BarChart3, Bookmark, Check, Copy, ExternalLink, Eye, Feather, Flame, Heart,
  KeyRound, List, MessageCircle, Moon, RefreshCw, Search, Share2, Sparkles, Star, Sun,
  TrendingUp, UserPlus, X,
} from 'lucide-react';

interface PostDelta24h {
  views: number | null;
  likes: number | null;
  favorites: number | null;
  comments: number | null;
  shares: number | null;
  newFollowers: number | null;
}

interface MobilePlatformCard {
  id: string;
  name: string;
  core: boolean;
  followerTotal: number | null;
  todayNet: number | null;
  status: string;
  collectedAt: string | null;
  postCount: number;
  totalViews: number;
  totalLikes: number;
  totalFavorites: number;
  totalComments: number;
  totalShares: number;
  totalNewFollowers: number;
  loginUrl: string | null;
  history: Array<{ day: string; total: number }>;
}

interface MobilePostCard {
  key: string;
  platform: string;
  platformName: string;
  title: string;
  url: string;
  coverUrl: string | null;
  accountName: string | null;
  publishedAt: string | null;
  collectedAt: string;
  views: number | null;
  likes: number | null;
  favorites: number | null;
  comments: number | null;
  shares: number | null;
  newFollowers: number | null;
  impressions: number | null;
  ctr: string | null;
  completionRate: string | null;
  avgReadDuration: string | null;
  recommends: number | null;
  autoDiscovered: boolean;
  source: string;
  note: string | null;
  delta24h: PostDelta24h | null;
  historyCount: number;
}

interface PostHistoryPoint {
  day: string;
  collectedAt: string;
  views: number | null;
  likes: number | null;
  favorites: number | null;
  comments: number | null;
  shares: number | null;
  newFollowers: number | null;
}

type BriefingSourceGroup = 'deepseek' | 'last30days' | 'aihot' | 'community' | 'custom';

interface MobileBriefingItem {
  id: string;
  title: string;
  summary: string;
  url: string;
  heatLabel: string;
  source: string;
  sourceGroup?: BriefingSourceGroup;
  sourceTier: string;
  originRegion: 'overseas' | 'domestic';
  alphaScore: number;
  verdict: string;
  trendBadge: string;
  uniqueSourceCount: number;
  matchedThemes: string[];
  recommendedAngle: string;
  capturedAt: string;
  dateKey: string;
  status: 'pending' | 'accepted' | 'rejected';
}

interface MobileBriefingSection {
  todayDateKey: string;
  lastSweepAt: string | null;
  scheduledTime: string;
  tracks?: string[];
  sourceCounts?: Record<BriefingSourceGroup, number>;
  todayCount: number;
  mustHitCount: number;
  acceptedCount: number;
  todayItems: MobileBriefingItem[];
  recentItems: MobileBriefingItem[];
  acceptedItems: MobileBriefingItem[];
}

interface MobileSnapshot {
  generatedAt: string;
  updatedAt: string | null;
  summary: {
    totalFollowers: number;
    todayNetFollowers: number;
    totalPosts: number;
    autoDiscoveredCount: number;
    totalViews: number;
    totalLikes: number;
    totalFavorites: number;
    totalComments: number;
    totalShares: number;
    totalNewFollowersFromPosts: number;
    delta24h: { views: number; likes: number; favorites: number; newFollowers: number };
  };
  platforms: MobilePlatformCard[];
  posts: MobilePostCard[];
  briefing?: MobileBriefingSection;
  sync: {
    isSyncing: boolean;
    startedAt: string | null;
    state: {
      enabled: boolean;
      intervalMinutes: number;
      dailySweepHour: number;
      dailySweepMinute: number;
      lastRunAt: string | null;
      lastStatus: string;
      lastDurationMs: number | null;
      lastNewDiscovered: number;
    };
  };
}

type SortKey = 'newest' | 'followers' | 'views' | 'likes' | 'favorites';

const MOBILE_KEY_STORAGE = 'workbench_mobile_key';
const SNAPSHOT_CACHE_STORAGE = 'workbench_mobile_snapshot_v1';

const fmtNum = (v: number | null | undefined): string => {
  if (v == null || Number.isNaN(v)) return '--';
  if (Math.abs(v) >= 100000000) return `${(v / 100000000).toFixed(1)}亿`;
  if (Math.abs(v) >= 10000) return `${(v / 10000).toFixed(1)}w`;
  return v.toLocaleString('zh-CN');
};

const fmtDelta = (v: number | null | undefined): string | null => {
  if (v == null || v === 0) return null;
  return v > 0 ? `+${fmtNum(v)}` : fmtNum(v);
};

const fmtAgo = (iso?: string | null): string => {
  if (!iso) return '尚未同步';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - t) / 1000));
  if (diffSec < 60) return '刚刚同步';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return `${Math.floor(diffSec / 86400)} 天前`;
};

function normalizeEnteredKey(raw: string): string {
  const s = (raw || '').trim();
  if (!s) return '';
  const m = s.match(/[?&]key=([^&#\s]+)/i);
  if (m?.[1]) {
    try { return decodeURIComponent(m[1]).trim(); } catch { return m[1].trim(); }
  }
  return s.replace(/^["'`\s]+|["'`\s]+$/g, '');
}

const isPrivateOrLocalHost = (host: string): boolean => {
  const h = (host || '').toLowerCase();
  return (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '::1' ||
    h === '[::1]' ||
    h.endsWith('.local') ||
    /^192\.168\.\d+\.\d+$/.test(h) ||
    /^10\.\d+\.\d+\.\d+$/.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(h) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(h)
  );
};

const isCloudEdgeMode = (): boolean => {
  const host = window.location.hostname;
  return Boolean(host) && !isPrivateOrLocalHost(host);
};

const isDesktopPreviewMode = (): boolean => {
  const host = window.location.hostname;
  const port = window.location.port;
  return (host === 'localhost' || host === '127.0.0.1') && (port === '5173' || port === '5174' || port === '3001');
};

function readInitialKey(): string {
  const params = new URLSearchParams(window.location.search);
  const urlKey = params.get('key')?.trim();
  if (urlKey) {
    try { window.localStorage.setItem(MOBILE_KEY_STORAGE, urlKey); } catch {}
    params.delete('key');
    const clean = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}${window.location.hash}`;
    window.history.replaceState({}, '', clean);
    return urlKey;
  }
  try { return window.localStorage.getItem(MOBILE_KEY_STORAGE) || ''; } catch { return ''; }
}

const TrendChart: React.FC<{ points: PostHistoryPoint[]; field: 'views' | 'newFollowers' | 'likes' }> = ({ points, field }) => {
  const valid = points.filter((p) => p[field] != null);
  if (valid.length < 2) {
    return (
      <div className="rounded-xl border border-dashed border-subtle p-4 text-center text-xs text-muted">
        已记录 {points.length} 次快照，持续同步 2 天后将自动绘制增长折线
      </div>
    );
  }
  const w = 320, h = 92, padX = 12, padY = 12;
  const vals = valid.map((p) => Number(p[field] || 0));
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const range = max - min || 1;
  const coords = valid.map((p, idx) => ({
    x: padX + (idx / (valid.length - 1)) * (w - padX * 2),
    y: h - padY - ((Number(p[field] || 0) - min) / range) * (h - padY * 2),
    day: p.day.slice(5),
    val: Number(p[field] || 0),
  }));
  const d = coords.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`).join(' ');
  const area = `${d} L ${coords[coords.length - 1].x.toFixed(1)} ${h} L ${coords[0].x.toFixed(1)} ${h} Z`;
  return (
    <div className="rounded-xl border border-subtle bg-surface-subtle p-3">
      <svg viewBox={`0 0 ${w} ${h}`} className="h-24 w-full overflow-visible">
        <defs>
          <linearGradient id="mTrendFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="rgb(var(--accent))" stopOpacity="0.28" />
            <stop offset="100%" stopColor="rgb(var(--accent))" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={area} fill="url(#mTrendFill)" />
        <path d={d} fill="none" stroke="rgb(var(--accent))" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        {coords.map((pt, i) => (
          <circle key={i} cx={pt.x} cy={pt.y} r="3" fill="rgb(var(--accent))" />
        ))}
      </svg>
      <div className="mt-1 flex items-center justify-between text-[11px] text-muted tabular-nums">
        <span>{coords[0].day} · {fmtNum(coords[0].val)}</span>
        <span>{coords[coords.length - 1].day} · {fmtNum(coords[coords.length - 1].val)}</span>
      </div>
    </div>
  );
};

type ChartMetric = 'views' | 'followers' | 'likes' | 'favorites' | 'newFollowers';

const PLATFORM_BAR_COLORS: Record<string, string> = {
  douyin: '#e98c68',
  xhs: '#e06c75',
  channels: '#61afef',
  bilibili: '#56b6c2',
  gzh: '#98c379',
};

const OverviewChartsPanel: React.FC<{
  platforms: MobilePlatformCard[];
  posts: MobilePostCard[];
  selectedPlatform: string;
  onSelectPlatform: (id: string) => void;
  onSelectPost: (post: MobilePostCard) => void;
}> = ({ platforms, posts, selectedPlatform, onSelectPlatform, onSelectPost }) => {
  const [metric, setMetric] = useState<ChartMetric>('views');

  const corePlatforms = useMemo(() => platforms.filter((p) => p.core), [platforms]);

  const platBars = useMemo(() => {
    const getVal = (p: MobilePlatformCard) => {
      if (metric === 'followers') return p.followerTotal || 0;
      if (metric === 'likes') return p.totalLikes || 0;
      if (metric === 'favorites') return p.totalFavorites || 0;
      if (metric === 'newFollowers') return p.totalNewFollowers || 0;
      return p.totalViews || 0;
    };
    const rows = corePlatforms.map((p) => ({
      id: p.id,
      name: p.name,
      value: getVal(p),
      postCount: p.postCount,
      color: PLATFORM_BAR_COLORS[p.id] || 'rgb(var(--accent))',
    }));
    const total = rows.reduce((s, r) => s + r.value, 0);
    const max = Math.max(1, ...rows.map((r) => r.value));
    return { rows: rows.sort((a, b) => b.value - a.value), total, max };
  }, [corePlatforms, metric]);

  // Aggregate daily follower trend across platforms (carry-forward latest known per platform per day)
  const followerTrend = useMemo(() => {
    const allDays = new Set<string>();
    for (const p of corePlatforms) {
      for (const h of p.history || []) if (h?.day) allDays.add(h.day);
    }
    const sortedDays = [...allDays].sort();
    if (sortedDays.length < 2) return [];
    const lastSeen: Record<string, number> = {};
    return sortedDays.slice(-30).map((day) => {
      let total = 0;
      for (const p of corePlatforms) {
        const hit = (p.history || []).find((h) => h.day === day);
        if (hit && Number.isFinite(hit.total)) lastSeen[p.id] = hit.total;
        if (lastSeen[p.id] != null) total += lastSeen[p.id];
      }
      return { day, total };
    });
  }, [corePlatforms]);

  // Top 6 posts horizontal bar chart
  const topPosts = useMemo(() => {
    const scoped = selectedPlatform === 'all' ? posts : posts.filter((p) => p.platform === selectedPlatform);
    const valOf = (p: MobilePostCard) => {
      if (metric === 'likes') return p.likes || 0;
      if (metric === 'favorites') return p.favorites || 0;
      if (metric === 'newFollowers' || metric === 'followers') return p.newFollowers || 0;
      return p.views || 0;
    };
    const sorted = [...scoped].sort((a, b) => valOf(b) - valOf(a)).slice(0, 6);
    const max = Math.max(1, ...sorted.map(valOf));
    return { items: sorted.map((p) => ({ post: p, val: valOf(p) })), max };
  }, [posts, selectedPlatform, metric]);

  // Donut / segmented distribution proportions
  const donutSegments = useMemo(() => {
    if (platBars.total <= 0) return [];
    let acc = 0;
    return platBars.rows
      .filter((r) => r.value > 0)
      .map((r) => {
        const pct = (r.value / platBars.total) * 100;
        const seg = { ...r, pct, offset: acc };
        acc += pct;
        return seg;
      });
  }, [platBars]);

  const metricLabel: Record<ChartMetric, string> = {
    views: '浏览 / 播放',
    followers: '账号粉丝',
    likes: '点赞',
    favorites: '收藏',
    newFollowers: '单条涨粉',
  };

  return (
    <section className="space-y-3">
      {/* Metric Switcher */}
      <div className="segments w-full justify-between">
        {([
          ['views', '浏览'],
          ['followers', '粉丝'],
          ['likes', '点赞'],
          ['favorites', '收藏'],
          ['newFollowers', '涨粉'],
        ] as Array<[ChartMetric, string]>).map(([k, lbl]) => (
          <button
            key={k}
            type="button"
            aria-pressed={metric === k}
            onClick={() => setMetric(k)}
            className={`segment flex-1 justify-center px-2 py-1 text-xs ${metric === k ? 'segment-active' : ''}`}
          >
            {lbl}
          </button>
        ))}
      </div>

      {/* Chart 1: 5-Platform Breakdown Bar Chart + Stacked Share Bar */}
      <div className="panel p-4 space-y-3.5">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-xs font-bold text-primary">5 平台{metricLabel[metric]}对比</h2>
            <p className="text-[11px] text-muted mt-0.5 tabular-nums">合计 {fmtNum(platBars.total)} · 点击平台条筛选作品</p>
          </div>
          <BarChart3 className="h-4 w-4 text-accent" />
        </div>

        {/* Stacked Distribution Ribbon */}
        {donutSegments.length > 0 && (
          <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-surface-subtle">
            {donutSegments.map((seg) => (
              <div
                key={seg.id}
                style={{ width: `${Math.max(2, seg.pct)}%`, backgroundColor: seg.color }}
                title={`${seg.name}: ${fmtNum(seg.value)} (${seg.pct.toFixed(1)}%)`}
              />
            ))}
          </div>
        )}

        {/* Horizontal Bars */}
        <div className="space-y-2.5">
          {platBars.rows.map((row) => {
            const pct = platBars.total > 0 ? Math.round((row.value / platBars.total) * 100) : 0;
            const widthPct = row.value > 0 ? Math.max(4, Math.round((row.value / platBars.max) * 100)) : 0;
            const isSelected = selectedPlatform === row.id;
            return (
              <button
                key={row.id}
                type="button"
                onClick={() => onSelectPlatform(isSelected ? 'all' : row.id)}
                className={`block w-full rounded-xl p-1.5 -mx-1.5 text-left transition-colors ${isSelected ? 'bg-accent-soft/60' : 'hover:bg-surface-subtle'}`}
              >
                <div className="flex items-center justify-between text-xs tabular-nums">
                  <span className="flex items-center gap-2 font-medium text-primary">
                    <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ backgroundColor: row.color }} />
                    <span>{row.name}</span>
                    <span className="text-[10px] text-muted">{row.postCount} 条</span>
                  </span>
                  <span className="font-semibold text-primary">
                    {fmtNum(row.value)}
                    <span className="ml-1.5 text-[10px] font-normal text-muted">{pct}%</span>
                  </span>
                </div>
                <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-surface-subtle">
                  <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{ width: `${widthPct}%`, backgroundColor: row.color }}
                  />
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Chart 2: Follower Growth Trend Line (30-day SVG Area Chart) */}
      {followerTrend.length >= 2 && (
        <div className="panel p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-xs font-bold text-primary">粉丝增长走势（近 {followerTrend.length} 天）</h2>
              <p className="text-[11px] text-muted mt-0.5 tabular-nums">
                {followerTrend[0].day.slice(5)} → {followerTrend[followerTrend.length - 1].day.slice(5)} · 区间净变{' '}
                <span className="font-semibold text-success">
                  {followerTrend[followerTrend.length - 1].total - followerTrend[0].total >= 0 ? '+' : ''}
                  {fmtNum(followerTrend[followerTrend.length - 1].total - followerTrend[0].total)}
                </span>
              </p>
            </div>
            <TrendingUp className="h-4 w-4 text-success" />
          </div>
          {(() => {
            const w = 340, h = 104, padX = 10, padY = 12;
            const vals = followerTrend.map((p) => p.total);
            const min = Math.min(...vals);
            const max = Math.max(...vals);
            const range = max - min || 1;
            const pts = followerTrend.map((p, i) => ({
              x: padX + (i / (followerTrend.length - 1)) * (w - padX * 2),
              y: h - padY - ((p.total - min) / range) * (h - padY * 2),
              ...p,
            }));
            const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
            const fill = `${line} L ${pts[pts.length - 1].x.toFixed(1)} ${h} L ${pts[0].x.toFixed(1)} ${h} Z`;
            return (
              <div className="rounded-xl bg-surface-subtle p-2.5">
                <svg viewBox={`0 0 ${w} ${h}`} className="h-28 w-full overflow-visible">
                  <defs>
                    <linearGradient id="fansAreaGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="rgb(var(--accent))" stopOpacity="0.32" />
                      <stop offset="100%" stopColor="rgb(var(--accent))" stopOpacity="0.02" />
                    </linearGradient>
                  </defs>
                  <line x1={padX} y1={padY} x2={w - padX} y2={padY} stroke="rgb(var(--border-subtle))" strokeDasharray="3 3" />
                  <line x1={padX} y1={h - padY} x2={w - padX} y2={h - padY} stroke="rgb(var(--border-subtle))" strokeDasharray="3 3" />
                  <path d={fill} fill="url(#fansAreaGrad)" />
                  <path d={line} fill="none" stroke="rgb(var(--accent))" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                  <circle cx={pts[pts.length - 1].x} cy={pts[pts.length - 1].y} r="3.5" fill="rgb(var(--accent))" />
                </svg>
                <div className="mt-1 flex items-center justify-between text-[10px] text-muted tabular-nums">
                  <span>{pts[0].day.slice(5)} · {fmtNum(pts[0].total)} 粉</span>
                  <span>峰值 {fmtNum(max)} 粉</span>
                  <span>{pts[pts.length - 1].day.slice(5)} · {fmtNum(pts[pts.length - 1].total)} 粉</span>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* Chart 3: Top 6 Posts Horizontal Bar Chart */}
      {topPosts.items.length > 0 && (
        <div className="panel p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-xs font-bold text-primary">
                作品排行 Top {topPosts.items.length}（按{metric === 'followers' ? '单条涨粉' : metricLabel[metric]}）
              </h2>
              <p className="text-[11px] text-muted mt-0.5">点击任意柱条直接查看该视频完整详情</p>
            </div>
          </div>
          <div className="space-y-2.5">
            {topPosts.items.map(({ post, val }, idx) => {
              const barPct = val > 0 ? Math.max(4, Math.round((val / topPosts.max) * 100)) : 0;
              const color = PLATFORM_BAR_COLORS[post.platform] || 'rgb(var(--accent))';
              return (
                <button
                  key={post.key}
                  type="button"
                  onClick={() => onSelectPost(post)}
                  className="block w-full rounded-xl p-1.5 -mx-1.5 text-left transition-colors hover:bg-surface-subtle"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="w-4 text-[11px] font-bold text-muted tabular-nums shrink-0">{idx + 1}</span>
                      <span className="rounded px-1.5 py-0.5 text-[10px] font-medium bg-surface-subtle text-secondary border border-subtle shrink-0">
                        {post.platformName}
                      </span>
                      <span className="truncate font-medium text-primary">{post.title}</span>
                    </div>
                    <span className="font-bold tabular-nums text-primary shrink-0">{fmtNum(val)}</span>
                  </div>
                  <div className="mt-1.5 ml-5 h-1.5 overflow-hidden rounded-full bg-surface-subtle">
                    <div className="h-full rounded-full transition-all duration-300" style={{ width: `${barPct}%`, backgroundColor: color }} />
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
};

export const MobileDashboard: React.FC = () => {
  const desktopPreview = useMemo(() => isDesktopPreviewMode(), []);
  const cloudEdge = useMemo(() => isCloudEdgeMode(), []);
  const [accessKey, setAccessKey] = useState<string>(() => readInitialKey());
  const [needsAuth, setNeedsAuth] = useState<boolean>(false);
  const [keyInput, setKeyInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<MobileSnapshot | null>(() => {
    try {
      const raw = window.localStorage.getItem(SNAPSHOT_CACHE_STORAGE);
      return raw ? (JSON.parse(raw) as MobileSnapshot) : null;
    } catch { return null; }
  });
  const [loading, setLoading] = useState(!snapshot);
  const [syncing, setSyncing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);

  const [mainTab, setMainTab] = useState<'briefing' | 'data'>(() => {
    const p = new URLSearchParams(window.location.search).get('tab');
    return p === 'briefing' ? 'briefing' : 'data';
  });
  const [briefingBucket, setBriefingBucket] = useState<'today' | 'recent' | 'accepted'>('today');
  const [briefingSource, setBriefingSource] = useState<'all' | BriefingSourceGroup>('all');
  const [customInput, setCustomInput] = useState('');
  const [submittingCustom, setSubmittingCustom] = useState(false);
  const [triagingId, setTriagingId] = useState<string | null>(null);
  const [selectedPlatform, setSelectedPlatform] = useState<string>('all');
  const [viewMode, setViewMode] = useState<'charts' | 'feed'>('charts');
  const [sortBy, setSortBy] = useState<SortKey>('newest');
  const [query, setQuery] = useState('');

  const [activePost, setActivePost] = useState<MobilePostCard | null>(null);
  const [activeHistory, setActiveHistory] = useState<PostHistoryPoint[]>([]);
  const [chartField, setChartField] = useState<'views' | 'newFollowers' | 'likes'>('views');
  const [copiedUrl, setCopiedUrl] = useState(false);

  const [isDarkMode, setIsDarkMode] = useState(() => {
    try { const s = window.localStorage.getItem('workbench_dark_mode'); return s !== null ? s === 'true' : true; } catch { return true; }
  });

  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', isDarkMode);
    document.documentElement.style.colorScheme = isDarkMode ? 'dark' : 'light';
  }, [isDarkMode]);

  const toggleTheme = () => setIsDarkMode((prev) => {
    const next = !prev;
    try { window.localStorage.setItem('workbench_dark_mode', String(next)); } catch {}
    return next;
  });

  const fetchSnapshot = useCallback(async (keyOverride?: string) => {
    const k = normalizeEnteredKey(keyOverride ?? accessKey);
    const t0 = performance.now();
    try {
      const url = desktopPreview ? '/api/mobile-gateway/snapshot' : '/api/mobile/snapshot';
      const headers: Record<string, string> = (!desktopPreview && k) ? { 'x-mobile-key': k } : {};
      const res = await fetch(url, { headers, credentials: 'same-origin' });
      if (res.status === 401) {
        setNeedsAuth(true);
        setAuthError(k ? '访问口令无效或已重置，请核对后重新输入（或直接扫描电脑端二维码）' : null);
        setLoading(false);
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as MobileSnapshot;
      setSnapshot(data);
      setNeedsAuth(false);
      setAuthError(null);
      setLatencyMs(Math.max(1, Math.round(performance.now() - t0)));
      try { window.localStorage.setItem(SNAPSHOT_CACHE_STORAGE, JSON.stringify(data)); } catch {}
    } catch (err: any) {
      if (!snapshot) setAuthError(`连接数据台失败：${err?.message || '请稍后重试'}`);
    } finally {
      setLoading(false);
    }
  }, [accessKey, desktopPreview, snapshot]);

  useEffect(() => {
    fetchSnapshot();
  }, [accessKey, desktopPreview]);

  const handleOpenPost = async (post: MobilePostCard) => {
    setActivePost(post);
    setActiveHistory([]);
    setChartField('views');
    try {
      const endpoint = desktopPreview
        ? `/api/mobile-gateway/post?postKey=${encodeURIComponent(post.key)}`
        : `/api/mobile/post?postKey=${encodeURIComponent(post.key)}`;
      const res = await fetch(endpoint, { headers: (!desktopPreview && accessKey) ? { 'x-mobile-key': accessKey } : {}, credentials: 'same-origin' });
      if (res.ok) {
        const detail = await res.json();
        if (Array.isArray(detail?.history)) setActiveHistory(detail.history);
      }
    } catch {}
  };

  const handleTriggerSync = async () => {
    if (syncing) return;
    setSyncing(true);
    setSyncNotice('正在并发查新 5 平台创作者后台...');
    try {
      let res: Response;
      if (desktopPreview) {
        const tokRes = await fetch('/api/auth/token').catch(() => null);
        const tok = tokRes?.ok ? (await tokRes.json()).token : '';
        res = await fetch('/api/sync/five-platforms/run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(tok ? { 'x-workbench-token': tok } : {}) },
          body: JSON.stringify({ forceRefresh: false }),
        });
      } else {
        res = await fetch('/api/mobile/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(accessKey ? { 'x-mobile-key': accessKey } : {}) },
          credentials: 'same-origin',
          body: JSON.stringify({ forceRefresh: false }),
        });
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || `同步失败 (HTTP ${res.status})`);
      if (data?.snapshot) {
        setSnapshot(data.snapshot);
        try { window.localStorage.setItem(SNAPSHOT_CACHE_STORAGE, JSON.stringify(data.snapshot)); } catch {}
      } else {
        await fetchSnapshot();
      }
      setSyncNotice(data?.message || '5 平台同步完成');
      setTimeout(() => setSyncNotice(null), 5000);
    } catch (err: any) {
      setSyncNotice(err?.message || '同步失败，请确认家里电脑专用 Chrome 已开启');
    } finally {
      setSyncing(false);
    }
  };

  const handleCopyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1800);
    } catch {}
  };

  const handleSubmitCustomInterest = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = customInput.trim();
    if (!val || submittingCustom) return;
    setSubmittingCustom(true);
    setSyncNotice(
      cloudEdge
        ? '正在写入云端同步队列...'
        : /https?:\/\//i.test(val)
          ? '正在收藏你分享的链接...'
          : `正在用 DeepSeek + Last30Days 搜「${val.slice(0, 18)}」...`
    );
    try {
      let res: Response;
      if (desktopPreview) {
        const tokRes = await fetch('/api/auth/token').catch(() => null);
        const tok = tokRes?.ok ? (await tokRes.json()).token : '';
        res = await fetch('/api/factory/intel/custom', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(tok ? { 'x-workbench-token': tok } : {}) },
          body: JSON.stringify({ input: val }),
        });
      } else {
        res = await fetch('/api/mobile/intel/custom', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(accessKey ? { 'x-mobile-key': accessKey } : {}) },
          credentials: 'same-origin',
          body: JSON.stringify({ input: val }),
        });
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      setCustomInput('');
      if (data?.snapshot) {
        setSnapshot(data.snapshot);
        try { window.localStorage.setItem(SNAPSHOT_CACHE_STORAGE, JSON.stringify(data.snapshot)); } catch {}
      } else {
        await fetchSnapshot();
      }
      setSyncNotice(data?.message || '已收录并更新早报');
      setTimeout(() => setSyncNotice(null), 4000);
    } catch (err: any) {
      setSyncNotice(err?.message || '提交失败');
    } finally {
      setSubmittingCustom(false);
    }
  };

  const handleBriefingTriage = async (item: MobileBriefingItem, decision: 'accept' | 'reject') => {
    if (triagingId) return;
    setTriagingId(item.id);
    try {
      let res: Response;
      if (desktopPreview) {
        const tokRes = await fetch('/api/auth/token').catch(() => null);
        const tok = tokRes?.ok ? (await tokRes.json()).token : '';
        res = await fetch(`/api/factory/intel/${encodeURIComponent(item.id)}/triage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(tok ? { 'x-workbench-token': tok } : {}) },
          body: JSON.stringify({ decision }),
        });
      } else {
        res = await fetch(`/api/mobile/intel/${encodeURIComponent(item.id)}/triage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(accessKey ? { 'x-mobile-key': accessKey } : {}) },
          credentials: 'same-origin',
          body: JSON.stringify({ decision }),
        });
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      if (data?.snapshot) {
        setSnapshot(data.snapshot);
        try { window.localStorage.setItem(SNAPSHOT_CACHE_STORAGE, JSON.stringify(data.snapshot)); } catch {}
      } else {
        await fetchSnapshot();
      }
      setSyncNotice(
        data?.message || (decision === 'accept' ? `已立项收藏：「${item.title.slice(0, 20)}」` : '已跳过该条热点')
      );
      setTimeout(() => setSyncNotice(null), 3000);
    } catch (err: any) {
      setSyncNotice(err?.message || '操作失败');
    } finally {
      setTriagingId(null);
    }
  };

  const filteredPosts = useMemo(() => {
    const list = snapshot?.posts || [];
    const q = query.trim().toLowerCase();
    const out = list.filter((p) => {
      if (selectedPlatform !== 'all' && p.platform !== selectedPlatform) return false;
      if (q && !p.title.toLowerCase().includes(q) && !p.platformName.toLowerCase().includes(q)) return false;
      return true;
    });
    return [...out].sort((a, b) => {
      if (sortBy === 'followers') return (b.newFollowers ?? -1) - (a.newFollowers ?? -1);
      if (sortBy === 'views') return (b.views ?? -1) - (a.views ?? -1);
      if (sortBy === 'likes') return (b.likes ?? -1) - (a.likes ?? -1);
      if (sortBy === 'favorites') return (b.favorites ?? -1) - (a.favorites ?? -1);
      return 0; // default already sorted newest-first by server
    });
  }, [snapshot, selectedPlatform, sortBy, query]);

  const loginExpiredPlatforms = useMemo(
    () => (snapshot?.platforms || []).filter((p) => p.core && p.status === 'login_required'),
    [snapshot]
  );

  // Access key gate only when server actually returns 401 (supports 1-year HttpOnly cookie seamlessly)
  if (!desktopPreview && needsAuth) {
    return (
      <div className="min-h-dvh bg-canvas text-primary flex items-center justify-center p-5">
        <div className="w-full max-w-sm panel p-6 space-y-4">
          <div className="flex items-center gap-2.5">
            <Feather className="h-6 w-6 text-accent" />
            <div>
              <h1 className="text-base font-bold">passenger 创作数据台</h1>
              <p className="text-xs text-muted">{cloudEdge ? 'Cloudflare 全球边缘 · 私有访问' : '局域网 / Tailscale 私有访问'}</p>
            </div>
          </div>
          <p className="text-xs leading-relaxed text-secondary">
            输入一次访问口令（或直接粘贴整条带 key 的直连链接），浏览器会自动保存 1 年免再输入。
          </p>
          {authError && (
            <div className="rounded-xl border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
              {authError}
            </div>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const k = normalizeEnteredKey(keyInput);
              if (!k) return;
              try { window.localStorage.setItem(MOBILE_KEY_STORAGE, k); } catch {}
              setAccessKey(k);
              fetchSnapshot(k);
            }}
            className="space-y-3"
          >
            <div className="relative">
              <KeyRound className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted" />
              <input
                type="text"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                data-1p-ignore="true"
                data-lpignore="true"
                value={keyInput}
                onChange={(e) => setKeyInput(e.target.value)}
                placeholder="粘贴口令或整条直连链接"
                className="field pl-9 font-mono"
              />
            </div>
            <button type="submit" className="btn-primary w-full py-2.5">进入数据台</button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-dvh bg-canvas text-primary pb-24" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
      {/* Sticky Top Header */}
      <header className="sticky top-0 z-30 border-b border-subtle bg-sidebar/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-2xl items-center justify-between gap-2 px-4 py-3">
          <div className="flex items-center gap-2 min-w-0">
            <Feather className="h-5 w-5 shrink-0 text-accent" />
            <div className="min-w-0">
              <div className="truncate text-sm font-bold leading-tight">
                {mainTab === 'briefing' ? '今日热点早报' : '创作数据台'}
              </div>
              <div className="flex items-center gap-1.5 text-[11px] text-muted tabular-nums">
                <span>{mainTab === 'briefing' ? `每日 ${snapshot?.briefing?.scheduledTime || '07:30'} 自动抓新` : fmtAgo(snapshot?.updatedAt)}</span>
                {latencyMs != null && <span>· {latencyMs}ms</span>}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleTriggerSync}
              disabled={syncing}
              className="btn-primary px-3 py-1.5 text-xs"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
              <span>{syncing ? '同步中' : '同步'}</span>
            </button>
            <button type="button" onClick={toggleTheme} aria-label="切换明暗主题" className="nav-tool">
              {isDarkMode ? <Sun size={16} /> : <Moon size={16} />}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-2xl space-y-4 px-4 pt-4">
        {authError && (
          <div className="panel border-danger/40 p-4 space-y-2 text-xs">
            <div className="flex items-center gap-2 font-semibold text-danger">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{authError}</span>
            </div>
            {!desktopPreview && (
              <button
                type="button"
                onClick={() => {
                  try { window.localStorage.removeItem(MOBILE_KEY_STORAGE); } catch {}
                  setAccessKey('');
                  setAuthError(null);
                }}
                className="btn-secondary px-3 py-1.5"
              >
                重新输入口令
              </button>
            )}
          </div>
        )}

        {syncNotice && (
          <div className="rounded-xl border border-accent/30 bg-accent-soft px-3.5 py-2.5 text-xs text-accent font-medium">
            {syncNotice}
          </div>
        )}

        {loading && !snapshot ? (
          <div className="flex h-64 flex-col items-center justify-center gap-3 text-xs text-muted">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-accent border-t-transparent" />
            <span>正在加载全平台数据快照...</span>
          </div>
        ) : snapshot && mainTab === 'briefing' ? (
          <>
            {/* Daily Briefing Summary + Custom Share/Search Bar */}
            <section className="panel p-4 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-[11px] font-semibold text-accent">
                    今日实战早报 · {snapshot.briefing?.todayDateKey || '今天'}
                  </div>
                  <div className="mt-0.5 text-base font-bold text-primary">
                    新模型作品 · 提示词 · 实用长文
                  </div>
                  <div className="mt-0.5 text-[11px] text-muted">
                    已过滤深奥学术新闻，融合 DeepSeek 中文 + Last30Days 海外讨论
                  </div>
                </div>
                <Flame className="h-6 w-6 shrink-0 text-accent" />
              </div>

              <form onSubmit={handleSubmitCustomInterest} className="flex items-center gap-2">
                <input
                  type="text"
                  value={customInput}
                  onChange={(e) => setCustomInput(e.target.value)}
                  placeholder="输想看的话题(不限AI) 或 贴好玩的链接..."
                  className="field flex-1"
                />
                <button type="submit" disabled={submittingCustom || !customInput.trim()} className="btn-primary shrink-0 px-3 py-2 text-xs">
                  {submittingCustom ? '处理中' : '搜 / 存'}
                </button>
              </form>
            </section>

            {/* Source Filter Chips (DeepSeek / Last30Days / AIHOT / Custom) */}
            <section className="flex gap-1.5 overflow-x-auto pb-0.5">
              {([
                ['all', '精选混排', snapshot.briefing?.todayCount ?? 0],
                ['deepseek', 'DeepSeek 中文', snapshot.briefing?.sourceCounts?.deepseek ?? 0],
                ['last30days', 'Last30Days 海外', snapshot.briefing?.sourceCounts?.last30days ?? 0],
                ['aihot', 'AIHOT', snapshot.briefing?.sourceCounts?.aihot ?? 0],
                ['custom', '我分享的', snapshot.briefing?.sourceCounts?.custom ?? 0],
              ] as Array<['all' | BriefingSourceGroup, string, number]>).map(([srcKey, label, cnt]) => {
                const active = briefingSource === srcKey;
                return (
                  <button
                    key={srcKey}
                    type="button"
                    onClick={() => setBriefingSource(srcKey)}
                    className={`shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition-colors tabular-nums ${
                      active ? 'border-accent bg-accent-soft text-accent font-semibold' : 'border-subtle bg-surface text-secondary'
                    }`}
                  >
                    {label} {cnt > 0 ? `(${cnt})` : ''}
                  </button>
                );
              })}
            </section>

            {/* Bucket Switcher */}
            <section className="segments w-full">
              {([
                ['today', `今日必看 (${snapshot.briefing?.todayItems.length ?? 0})`],
                ['recent', `近3天精选 (${snapshot.briefing?.recentItems.length ?? 0})`],
                ['accepted', `已立项 (${snapshot.briefing?.acceptedItems.length ?? 0})`],
              ] as const).map(([b, lbl]) => (
                <button
                  key={b}
                  type="button"
                  aria-pressed={briefingBucket === b}
                  onClick={() => setBriefingBucket(b)}
                  className={`segment flex-1 justify-center py-1.5 text-xs ${briefingBucket === b ? 'segment-active' : ''}`}
                >
                  {lbl}
                </button>
              ))}
            </section>

            {/* Briefing Cards */}
            <section className="space-y-3">
              {(() => {
                const rawList = briefingBucket === 'today'
                  ? (snapshot.briefing?.todayItems || [])
                  : briefingBucket === 'recent'
                    ? (snapshot.briefing?.recentItems || [])
                    : (snapshot.briefing?.acceptedItems || []);
                const list = briefingSource === 'all'
                  ? rawList
                  : rawList.filter((it) => (it.sourceGroup || (it.source === 'deepseek_search' ? 'deepseek' : it.source === 'last30days' ? 'last30days' : it.source === 'aihot' ? 'aihot' : it.source === 'manual' ? 'custom' : 'community')) === briefingSource);
                if (!list.length) {
                  return (
                    <div className="empty-state">
                      {briefingBucket === 'accepted'
                        ? '还没有收藏立项的热点，切回「今日必看」点一下「拍这个」就会出现在这里。'
                        : '当前来源下暂无新条目，可在顶部输入任意话题立刻搜，或切回「精选混排」。'}
                    </div>
                  );
                }
                const srcTagName = (it: MobileBriefingItem) => {
                  const g = it.sourceGroup || (it.source === 'deepseek_search' ? 'deepseek' : it.source === 'last30days' ? 'last30days' : it.source === 'aihot' ? 'aihot' : it.source === 'manual' ? 'custom' : 'community');
                  return g === 'deepseek' ? 'DeepSeek 中文' : g === 'last30days' ? 'Last30Days 海外' : g === 'custom' ? '我分享的' : g === 'aihot' ? 'AIHOT' : '社区';
                };
                return list.map((item, idx) => (
                  <article key={item.id} className="panel p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`rounded-md px-1.5 py-0.5 font-bold tabular-nums ${item.alphaScore >= 75 || item.verdict === 'must_hit' ? 'bg-accent-soft text-accent' : 'bg-surface-subtle text-secondary border border-subtle'}`}>
                          #{idx + 1} · {item.alphaScore}分
                        </span>
                        <span className="rounded-md border border-strong bg-surface-subtle px-1.5 py-0.5 font-medium text-primary">
                          {srcTagName(item)}
                        </span>
                        <span className="rounded-md border border-subtle bg-surface-subtle px-1.5 py-0.5 text-secondary">
                          {item.heatLabel}
                        </span>
                        {item.matchedThemes.map((t) => (
                          <span key={t} className="rounded-md bg-surface-subtle px-1.5 py-0.5 text-muted">
                            {t}
                          </span>
                        ))}
                      </div>
                      <span className="text-muted tabular-nums">{item.dateKey.slice(5)}</span>
                    </div>

                    <h3 className="text-[15px] font-bold leading-snug text-primary">{item.title}</h3>
                    {item.summary && (
                      <p className="line-clamp-2 text-xs leading-relaxed text-secondary">{item.summary}</p>
                    )}

                    {item.recommendedAngle && (
                      <div className="rounded-xl border border-subtle bg-surface-subtle px-3 py-2 text-xs leading-relaxed text-primary">
                        <span className="font-semibold text-accent">切入建议：</span>
                        <span>{item.recommendedAngle}</span>
                      </div>
                    )}

                    <div className="flex items-center gap-2 pt-1">
                      {briefingBucket !== 'accepted' && (
                        <button
                          type="button"
                          disabled={triagingId === item.id}
                          onClick={() => handleBriefingTriage(item, 'accept')}
                          className="btn-primary flex-1 py-2 text-xs"
                        >
                          <Star className="h-3.5 w-3.5" />
                          <span>{triagingId === item.id ? '处理中...' : '拍这个（立项）'}</span>
                        </button>
                      )}
                      {/^https?:\/\//i.test(item.url) && (
                        <a href={item.url} target="_blank" rel="noreferrer" className="btn-secondary px-3 py-2 text-xs">
                          <ExternalLink className="h-3.5 w-3.5" />
                          <span>原文</span>
                        </a>
                      )}
                      {briefingBucket !== 'accepted' && (
                        <button
                          type="button"
                          disabled={triagingId === item.id}
                          onClick={() => handleBriefingTriage(item, 'reject')}
                          className="btn-secondary px-3 py-2 text-xs text-muted"
                        >
                          跳过
                        </button>
                      )}
                    </div>
                  </article>
                ));
              })()}
            </section>
          </>
        ) : snapshot && (
          <>
            {/* Hero 4-Card Summary */}
            <section className="grid grid-cols-2 gap-2.5">
              <div className="panel p-3.5">
                <div className="flex items-center justify-between text-[11px] text-muted">
                  <span>全平台总粉丝</span>
                  <UserPlus className="h-3.5 w-3.5 text-accent" />
                </div>
                <div className="mt-1.5 text-2xl font-bold tracking-tight tabular-nums">
                  {fmtNum(snapshot.summary.totalFollowers)}
                </div>
                <div className="mt-1 text-[11px] text-muted tabular-nums">
                  今日净增{' '}
                  <span className={snapshot.summary.todayNetFollowers > 0 ? 'font-semibold text-success' : 'text-secondary'}>
                    {snapshot.summary.todayNetFollowers >= 0 ? `+${fmtNum(snapshot.summary.todayNetFollowers)}` : fmtNum(snapshot.summary.todayNetFollowers)}
                  </span>
                </div>
              </div>

              <div className="panel p-3.5">
                <div className="flex items-center justify-between text-[11px] text-muted">
                  <span>累计浏览 / 播放</span>
                  <Eye className="h-3.5 w-3.5 text-info" />
                </div>
                <div className="mt-1.5 text-2xl font-bold tracking-tight tabular-nums">
                  {fmtNum(snapshot.summary.totalViews)}
                </div>
                <div className="mt-1 text-[11px] text-muted tabular-nums">
                  {snapshot.summary.delta24h.views > 0
                    ? <span className="font-semibold text-success">近24h +{fmtNum(snapshot.summary.delta24h.views)}</span>
                    : <span>共 {snapshot.summary.totalPosts} 条已收录</span>}
                </div>
              </div>

              <div className="panel p-3.5">
                <div className="flex items-center justify-between text-[11px] text-muted">
                  <span>累计点赞 · 收藏</span>
                  <Heart className="h-3.5 w-3.5 text-danger" />
                </div>
                <div className="mt-1.5 flex items-baseline gap-2 tabular-nums">
                  <span className="text-xl font-bold">{fmtNum(snapshot.summary.totalLikes)}</span>
                  <span className="text-xs text-muted">/ {fmtNum(snapshot.summary.totalFavorites)} 藏</span>
                </div>
                <div className="mt-1 text-[11px] text-muted tabular-nums">
                  评论 {fmtNum(snapshot.summary.totalComments)} · 转发 {fmtNum(snapshot.summary.totalShares)}
                </div>
              </div>

              <div className="panel p-3.5">
                <div className="flex items-center justify-between text-[11px] text-muted">
                  <span>作品归因涨粉</span>
                  <TrendingUp className="h-3.5 w-3.5 text-success" />
                </div>
                <div className="mt-1.5 text-2xl font-bold tracking-tight text-accent tabular-nums">
                  +{fmtNum(snapshot.summary.totalNewFollowersFromPosts)}
                </div>
                <div className="mt-1 text-[11px] text-muted tabular-nums">
                  自动发现收录 {snapshot.summary.autoDiscoveredCount} 条
                </div>
              </div>
            </section>

            {/* Login Health Notice if any core platform expired */}
            {loginExpiredPlatforms.length > 0 && (
              <div className="flex items-start gap-2.5 rounded-xl border border-warning/30 bg-warning/10 px-3.5 py-2.5 text-xs text-warning">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="leading-relaxed">
                  <strong>{loginExpiredPlatforms.map((p) => p.name).join('、')}</strong> 登录态已过期，当前展示上次真实缓存。回电脑在专用 Chrome 扫一下码即可恢复自动采数。
                </div>
              </div>
            )}

            {/* 5-Platform Quick Filter & Status Pills */}
            <section className="flex gap-2 overflow-x-auto pb-1">
              <button
                type="button"
                onClick={() => setSelectedPlatform('all')}
                className={`shrink-0 rounded-xl border px-3 py-2 text-left transition-colors ${
                  selectedPlatform === 'all'
                    ? 'border-accent bg-accent-soft text-accent'
                    : 'border-subtle bg-surface text-secondary'
                }`}
              >
                <div className="text-xs font-semibold">全部平台</div>
                <div className="mt-0.5 text-[11px] opacity-80 tabular-nums">{snapshot.summary.totalPosts} 条</div>
              </button>
              {snapshot.platforms.map((plat) => {
                const active = selectedPlatform === plat.id;
                const dotCls = plat.status === 'ok' ? 'bg-success' : plat.status === 'login_required' ? 'bg-warning' : 'bg-muted/50';
                return (
                  <button
                    key={plat.id}
                    type="button"
                    onClick={() => setSelectedPlatform(plat.id)}
                    className={`shrink-0 rounded-xl border px-3 py-2 text-left transition-colors ${
                      active
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-subtle bg-surface text-secondary'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-semibold">
                      <span className={`h-1.5 w-1.5 rounded-full ${dotCls}`} />
                      <span>{plat.name}</span>
                    </div>
                    <div className="mt-0.5 text-[11px] opacity-80 tabular-nums">
                      {plat.followerTotal != null ? `${fmtNum(plat.followerTotal)} 粉 · ` : ''}{plat.postCount} 条
                    </div>
                  </button>
                );
              })}
            </section>

            {/* View Switcher: Visual Charts vs Detailed Feed */}
            <section className="segments w-full">
              <button
                type="button"
                aria-pressed={viewMode === 'charts'}
                onClick={() => setViewMode('charts')}
                className={`segment flex-1 justify-center py-1.5 text-xs ${viewMode === 'charts' ? 'segment-active' : ''}`}
              >
                <BarChart3 className="h-3.5 w-3.5" />
                <span>图表分析</span>
              </button>
              <button
                type="button"
                aria-pressed={viewMode === 'feed'}
                onClick={() => setViewMode('feed')}
                className={`segment flex-1 justify-center py-1.5 text-xs ${viewMode === 'feed' ? 'segment-active' : ''}`}
              >
                <List className="h-3.5 w-3.5" />
                <span>作品明细 ({filteredPosts.length})</span>
              </button>
            </section>

            {/* Visual Charts View */}
            {viewMode === 'charts' && (
              <OverviewChartsPanel
                platforms={snapshot.platforms}
                posts={snapshot.posts}
                selectedPlatform={selectedPlatform}
                onSelectPlatform={(id) => setSelectedPlatform(id)}
                onSelectPost={handleOpenPost}
              />
            )}

            {/* Search + Sort Bar */}
            {viewMode === 'feed' && (
            <section className="space-y-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-muted" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索视频或帖子标题..."
                  className="field pl-8"
                />
              </div>
              <div className="segments w-full justify-between">
                {([
                  ['newest', '最新'],
                  ['followers', '涨粉'],
                  ['views', '浏览'],
                  ['likes', '点赞'],
                  ['favorites', '收藏'],
                ] as Array<[SortKey, string]>).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={sortBy === k}
                    onClick={() => setSortBy(k)}
                    className={`segment flex-1 justify-center px-2 py-1 text-xs ${sortBy === k ? 'segment-active' : ''}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </section>
            )}

            {/* Content Feed Cards */}
            {viewMode === 'feed' && (
            <section className="space-y-2.5">
              {filteredPosts.length === 0 ? (
                <div className="empty-state">
                  当前筛选下暂无作品数据。请确保电脑端专用 Chrome 已登录对应平台后点击右上角「同步」。
                </div>
              ) : (
                filteredPosts.map((post) => {
                  const viewDelta = fmtDelta(post.delta24h?.views);
                  const fanDelta = fmtDelta(post.delta24h?.newFollowers);
                  return (
                    <button
                      key={post.key}
                      type="button"
                      onClick={() => handleOpenPost(post)}
                      className="panel block w-full p-3.5 text-left transition-colors hover:border-strong active:scale-[0.995]"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                            <span className="rounded-md border border-subtle bg-surface-subtle px-1.5 py-0.5 font-medium text-secondary">
                              {post.platformName}
                            </span>
                            {post.autoDiscovered && (
                              <span className="inline-flex items-center gap-0.5 rounded-md bg-accent-soft px-1.5 py-0.5 font-medium text-accent">
                                <Sparkles className="h-2.5 w-2.5" />自动收录
                              </span>
                            )}
                            {post.publishedAt && <span className="text-muted tabular-nums">{post.publishedAt.slice(0, 16)}</span>}
                          </div>
                          <div className="line-clamp-2 text-[14px] font-semibold leading-snug text-primary">
                            {post.title}
                          </div>
                        </div>
                        {post.coverUrl && (
                          <img
                            src={post.coverUrl}
                            alt=""
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            className="h-14 w-14 shrink-0 rounded-lg border border-subtle object-cover bg-surface-subtle"
                          />
                        )}
                      </div>

                      {/* 4 Core Metrics Strip */}
                      <div className="mt-3 grid grid-cols-4 gap-1.5 rounded-xl bg-surface-subtle px-2.5 py-2 tabular-nums">
                        <div>
                          <div className="text-[10px] text-muted">浏览</div>
                          <div className="mt-0.5 text-xs font-semibold text-primary">
                            {fmtNum(post.views)}
                            {viewDelta && <span className="ml-1 text-[10px] font-medium text-success">{viewDelta}</span>}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] text-muted">点赞</div>
                          <div className="mt-0.5 text-xs font-semibold text-primary">{fmtNum(post.likes)}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-muted">收藏</div>
                          <div className="mt-0.5 text-xs font-semibold text-primary">{fmtNum(post.favorites)}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-muted">涨粉</div>
                          <div className={`mt-0.5 text-xs font-semibold ${(post.newFollowers || 0) > 0 ? 'text-accent' : 'text-primary'}`}>
                            {post.newFollowers != null ? `+${fmtNum(post.newFollowers)}` : '--'}
                            {fanDelta && <span className="ml-1 text-[10px] font-medium text-success">{fanDelta}</span>}
                          </div>
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </section>
            )}
          </>
        )}
      </main>

      {/* Post Detail Slide-Up Sheet */}
      {activePost && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-scrim/60 sm:items-center sm:p-4" onClick={() => setActivePost(null)}>
          <div
            className="modal-panel max-h-[88dvh] max-w-lg rounded-b-none rounded-t-2xl sm:rounded-2xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2 text-xs text-muted">
                  <span className="rounded-md border border-subtle bg-surface-subtle px-2 py-0.5 font-semibold text-primary">
                    {activePost.platformName}
                  </span>
                  {activePost.accountName && <span>{activePost.accountName}</span>}
                  {activePost.publishedAt && <span className="tabular-nums">{activePost.publishedAt}</span>}
                </div>
                <h2 className="text-base font-bold leading-snug text-primary">{activePost.title}</h2>
              </div>
              <button type="button" onClick={() => setActivePost(null)} className="nav-tool shrink-0" aria-label="关闭详情">
                <X size={18} />
              </button>
            </div>

            {/* Primary 6-Metric Grid */}
            <div className="grid grid-cols-3 gap-2 tabular-nums">
              {[
                { label: '浏览 / 播放', val: fmtNum(activePost.views), delta: fmtDelta(activePost.delta24h?.views), icon: Eye },
                { label: '单条涨粉', val: activePost.newFollowers != null ? `+${fmtNum(activePost.newFollowers)}` : '--', delta: fmtDelta(activePost.delta24h?.newFollowers), icon: UserPlus, accent: true },
                { label: '点赞', val: fmtNum(activePost.likes), delta: fmtDelta(activePost.delta24h?.likes), icon: Heart },
                { label: '收藏', val: fmtNum(activePost.favorites), delta: fmtDelta(activePost.delta24h?.favorites), icon: Bookmark },
                { label: '评论', val: fmtNum(activePost.comments), delta: fmtDelta(activePost.delta24h?.comments), icon: MessageCircle },
                { label: '转发 / 分享', val: fmtNum(activePost.shares), delta: fmtDelta(activePost.delta24h?.shares), icon: Share2 },
              ].map((m) => (
                <div key={m.label} className="rounded-xl border border-subtle bg-surface-subtle p-2.5">
                  <div className="flex items-center gap-1 text-[11px] text-muted">
                    <m.icon className="h-3 w-3" />
                    <span>{m.label}</span>
                  </div>
                  <div className={`mt-1 text-base font-bold ${m.accent ? 'text-accent' : 'text-primary'}`}>{m.val}</div>
                  {m.delta && <div className="text-[10px] font-medium text-success">24h {m.delta}</div>}
                </div>
              ))}
            </div>

            {/* Deep Creator Backend Stats (if available) */}
            {(activePost.impressions != null || activePost.ctr || activePost.completionRate || activePost.avgReadDuration || activePost.recommends != null) && (
              <div className="grid grid-cols-2 gap-2 rounded-xl border border-subtle bg-surface p-3 text-xs tabular-nums">
                {activePost.impressions != null && <div><span className="text-muted">曝光量：</span><strong>{fmtNum(activePost.impressions)}</strong></div>}
                {activePost.ctr && <div><span className="text-muted">点击率：</span><strong>{activePost.ctr}</strong></div>}
                {activePost.completionRate && <div><span className="text-muted">完读/完播：</span><strong>{activePost.completionRate}</strong></div>}
                {activePost.avgReadDuration && <div><span className="text-muted">平均时长：</span><strong>{activePost.avgReadDuration}</strong></div>}
                {activePost.recommends != null && <div><span className="text-muted">在看/推荐：</span><strong>{fmtNum(activePost.recommends)}</strong></div>}
              </div>
            )}

            {/* Historical Growth Trend */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-secondary">历史增长趋势</span>
                <div className="segments">
                  {([['views', '浏览'], ['newFollowers', '涨粉'], ['likes', '点赞']] as const).map(([f, lbl]) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setChartField(f)}
                      className={`segment px-2 py-0.5 text-[11px] ${chartField === f ? 'segment-active' : ''}`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
              <TrendChart points={activeHistory} field={chartField} />
            </div>

            <div className="text-[11px] text-muted leading-relaxed">
              数据来源：{activePost.source === 'creator_backend' ? '创作者后台官方数据' : '公开页回退'} · 更新于 {fmtAgo(activePost.collectedAt)}
              {activePost.note ? ` · ${activePost.note}` : ''}
            </div>

            {/* Action Buttons */}
            <div className="flex items-center gap-2 pt-1">
              {/^https?:\/\//i.test(activePost.url) && (
                <a
                  href={activePost.url}
                  target="_blank"
                  rel="noreferrer"
                  className="btn-primary flex-1 py-2.5"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>打开原视频 / 原帖</span>
                </a>
              )}
              {activePost.url && (
                <button type="button" onClick={() => handleCopyUrl(activePost.url)} className="btn-secondary px-3.5 py-2.5">
                  {copiedUrl ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>{copiedUrl ? '已复制' : '复制链接'}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Fixed Bottom 2-Tab Thumb Bar */}
      <nav
        aria-label="主导航"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-subtle bg-sidebar/95 backdrop-blur-md"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <div className="mx-auto grid max-w-2xl grid-cols-2 px-4 py-1.5 gap-2">
          <button
            type="button"
            onClick={() => setMainTab('briefing')}
            aria-current={mainTab === 'briefing' ? 'page' : undefined}
            className={`flex items-center justify-center gap-2 rounded-xl py-2.5 text-xs font-semibold transition-colors ${
              mainTab === 'briefing' ? 'bg-accent-soft text-accent' : 'text-muted hover:text-primary'
            }`}
          >
            <Flame className="h-4 w-4" />
            <span>今日早报</span>
            {(snapshot?.briefing?.todayCount ?? 0) > 0 && (
              <span className="rounded-full bg-accent-solid px-1.5 py-0.5 text-[10px] font-bold text-on-accent tabular-nums">
                {snapshot?.briefing?.todayCount}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setMainTab('data')}
            aria-current={mainTab === 'data' ? 'page' : undefined}
            className={`flex items-center justify-center gap-2 rounded-xl py-2.5 text-xs font-semibold transition-colors ${
              mainTab === 'data' ? 'bg-accent-soft text-accent' : 'text-muted hover:text-primary'
            }`}
          >
            <BarChart3 className="h-4 w-4" />
            <span>数据台</span>
            {(snapshot?.summary.totalPosts ?? 0) > 0 && (
              <span className="text-[11px] opacity-80 tabular-nums">{snapshot?.summary.totalPosts}</span>
            )}
          </button>
        </div>
      </nav>
    </div>
  );
};

export default MobileDashboard;
