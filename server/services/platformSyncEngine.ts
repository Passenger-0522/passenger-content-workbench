import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  db,
  getDataDir,
  getShanghaiDateKey,
  PlatformType,
  PublishRecord,
  readJsonFile,
  writeJsonFile,
} from '../db.js';
import {
  buildPostMetricDedupeKey,
  CHANNELS_SHADOW_TEXT_EXPR,
  formatShanghaiDateTime,
  getMetricPlatformLoginUrl,
  getSavedMaitianAnalytics,
  launchMaitianChrome,
  LOGIN_URL_RE,
  MaitianAnalyticsPayload,
  MaitianFollowerDayPoint,
  MaitianFollowerEntry,
  MaitianPostDelta24h,
  MaitianPostMetricEntry,
  mergeFollowerHistory,
  normalizeCdpPort,
  parseMetricNumber,
  pollUntil,
  probeCdpVersion,
  resolveWeChatMpToken,
  saveMaitianAnalytics,
  shiftDateKeyDays,
  sleep,
  withLoginGuardedTab,
  withTempCdpTab,
} from './maitianRunner.js';

export type SyncPlatformId = 'douyin' | 'xhs' | 'channels' | 'bilibili' | 'gzh';

export const SYNC_PLATFORMS: SyncPlatformId[] = ['douyin', 'xhs', 'channels', 'bilibili', 'gzh'];

export const SYNC_PLATFORM_META: Record<SyncPlatformId, { id: SyncPlatformId; name: string; shortName: string; loginUrl: string }> = {
  douyin: { id: 'douyin', name: '抖音', shortName: '抖音', loginUrl: 'https://creator.douyin.com/creator-micro/home' },
  xhs: { id: 'xhs', name: '小红书', shortName: '小红书', loginUrl: 'https://creator.xiaohongshu.com/login' },
  channels: { id: 'channels', name: '视频号', shortName: '视频号', loginUrl: 'https://channels.weixin.qq.com/platform' },
  bilibili: { id: 'bilibili', name: 'B站', shortName: 'B站', loginUrl: 'https://member.bilibili.com/platform/home' },
  gzh: { id: 'gzh', name: '公众号', shortName: '公众号', loginUrl: 'https://mp.weixin.qq.com/' },
};

export interface PostHistoryPoint {
  day: string;
  collectedAt: string;
  views: number | null;
  likes: number | null;
  favorites: number | null;
  comments: number | null;
  shares: number | null;
  newFollowers: number | null;
}

export interface AnalyticsHistoryStore {
  updatedAt: string | null;
  posts: Record<string, PostHistoryPoint[]>;
}

export interface PlatformSyncRunStatus {
  platform: SyncPlatformId;
  status: 'ok' | 'login_required' | 'empty' | 'error' | 'skipped';
  discoveredCount: number;
  newCount: number;
  followerTotal: number | null;
  followerTodayNet: number | null;
  collectedAt: string;
  durationMs: number;
  message: string;
  loginUrl?: string;
}

export interface PlatformSyncRunLog {
  runId: string;
  trigger: 'manual' | 'mobile' | 'auto_interval' | 'auto_daily';
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  status: 'ok' | 'partial' | 'cdp_offline' | 'error';
  totalDiscovered: number;
  newlyBookmarked: number;
  platformsOk: number;
  platformsLoginRequired: SyncPlatformId[];
  message: string;
}

export interface PlatformSyncState {
  enabled: boolean;
  intervalMinutes: number;
  dailySweepHour: number;
  dailySweepMinute: number;
  platforms: SyncPlatformId[];
  autoLaunchChrome: boolean;
  cdpPort: number;
  lastRunAt: string | null;
  lastDailyDate: string | null;
  lastStatus: 'idle' | 'running' | 'ok' | 'partial' | 'cdp_offline' | 'error';
  lastDurationMs: number | null;
  lastNewDiscovered: number;
  platformStates: Partial<Record<SyncPlatformId, PlatformSyncRunStatus>>;
  recentRuns: PlatformSyncRunLog[];
}

export interface DiscoveredPostCandidate {
  platform: SyncPlatformId;
  title: string;
  url: string;
  coverUrl?: string | null;
  accountName?: string | null;
  publishedAt?: string | null;
  views?: number | null;
  likes?: number | null;
  comments?: number | null;
  favorites?: number | null;
  shares?: number | null;
  impressions?: number | null;
  ctr?: string | null;
  avgReadDuration?: string | null;
  completionRate?: string | null;
  recommends?: number | null;
  newFollowers?: number | null;
  sentTotal?: number | null;
  source?: string;
  note?: string | null;
  extra?: Record<string, any>;
}

interface BatchPlatformCollectOutcome {
  platform: SyncPlatformId;
  status: 'ok' | 'login_required' | 'empty' | 'error';
  followerTotal: number | null;
  followerTodayNet?: number | null;
  followerHistory?: MaitianFollowerDayPoint[];
  posts: DiscoveredPostCandidate[];
  message: string;
  loginUrl?: string;
}

const SYNC_STATE_FILE = 'platform_sync_state.json';
const HISTORY_FILE = 'analytics_history.json';

const DEFAULT_SYNC_STATE: PlatformSyncState = {
  enabled: true,
  intervalMinutes: 120,
  dailySweepHour: 22,
  dailySweepMinute: 30,
  platforms: [...SYNC_PLATFORMS],
  autoLaunchChrome: false,
  cdpPort: 9333,
  lastRunAt: null,
  lastDailyDate: null,
  lastStatus: 'idle',
  lastDurationMs: null,
  lastNewDiscovered: 0,
  platformStates: {},
  recentRuns: [],
};

const changeListeners = new Set<() => void>();
let activeSyncPromise: Promise<PlatformSyncResult> | null = null;
let lastSyncStartedAt: string | null = null;

export function onAnalyticsChanged(listener: () => void): () => void {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

export function notifyAnalyticsChanged(): void {
  for (const fn of changeListeners) {
    try { fn(); } catch {}
  }
}

export function isSyncRunning(): boolean {
  return Boolean(activeSyncPromise);
}

export function getPlatformSyncState(): PlatformSyncState {
  const saved = readJsonFile<Partial<PlatformSyncState>>(SYNC_STATE_FILE, DEFAULT_SYNC_STATE);
  const validPlatforms = Array.isArray(saved.platforms)
    ? saved.platforms.filter((p): p is SyncPlatformId => SYNC_PLATFORMS.includes(p as SyncPlatformId))
    : [...SYNC_PLATFORMS];
  return {
    ...DEFAULT_SYNC_STATE,
    ...saved,
    platforms: validPlatforms.length > 0 ? validPlatforms : [...SYNC_PLATFORMS],
    platformStates: saved.platformStates && typeof saved.platformStates === 'object' ? saved.platformStates : {},
    recentRuns: Array.isArray(saved.recentRuns) ? saved.recentRuns : [],
  };
}

export function savePlatformSyncState(
  updates: Partial<PlatformSyncState>,
  options: { notify?: boolean } = {}
): PlatformSyncState {
  const cur = getPlatformSyncState();
  const nextPlatforms = Array.isArray(updates.platforms)
    ? updates.platforms.filter((p): p is SyncPlatformId => SYNC_PLATFORMS.includes(p as SyncPlatformId))
    : cur.platforms;
  const next: PlatformSyncState = {
    ...cur,
    ...updates,
    intervalMinutes: updates.intervalMinutes !== undefined
      ? Math.max(15, Math.min(1440, Math.trunc(Number(updates.intervalMinutes) || 120)))
      : cur.intervalMinutes,
    dailySweepHour: updates.dailySweepHour !== undefined
      ? Math.max(0, Math.min(23, Math.trunc(Number(updates.dailySweepHour) || 22)))
      : cur.dailySweepHour,
    dailySweepMinute: updates.dailySweepMinute !== undefined
      ? Math.max(0, Math.min(59, Math.trunc(Number(updates.dailySweepMinute) || 30)))
      : cur.dailySweepMinute,
    cdpPort: updates.cdpPort !== undefined ? normalizeCdpPort(updates.cdpPort) : cur.cdpPort,
    platforms: nextPlatforms.length > 0 ? nextPlatforms : [...SYNC_PLATFORMS],
    recentRuns: Array.isArray(updates.recentRuns) ? updates.recentRuns.slice(0, 20) : cur.recentRuns,
  };
  writeJsonFile(SYNC_STATE_FILE, next);
  if (options.notify !== false) {
    notifyAnalyticsChanged();
  }
  return next;
}

export function getAnalyticsHistory(): AnalyticsHistoryStore {
  const raw = readJsonFile<Partial<AnalyticsHistoryStore>>(HISTORY_FILE, { updatedAt: null, posts: {} });
  return {
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
    posts: raw.posts && typeof raw.posts === 'object' ? raw.posts : {},
  };
}

function saveAnalyticsHistory(store: AnalyticsHistoryStore): void {
  const filePath = path.join(getDataDir(), HISTORY_FILE);
  const tmpPath = `${filePath}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 7)}`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), 'utf-8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
    throw err;
  }
}

export function getPostHistory(postKey: string): PostHistoryPoint[] {
  const store = getAnalyticsHistory();
  return store.posts[postKey] || [];
}

function makeDeterministicHash(input: string): string {
  return crypto.createHash('sha1').update(input).digest('hex').slice(0, 14);
}

function numOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : parseMetricNumber(v);
}

function pickNonNull<T>(incoming: T | null | undefined, existing: T | null | undefined): T | null {
  if (incoming !== undefined && incoming !== null && incoming !== '') return incoming;
  if (existing !== undefined && existing !== null && existing !== '') return existing;
  return null;
}

export function computePostDelta24h(history: PostHistoryPoint[], current: PostHistoryPoint): MaitianPostDelta24h | null {
  if (!history.length) return null;
  const nowMs = new Date(current.collectedAt).getTime();
  // Prefer a baseline snapshot from at least 12h ago (or previous calendar day), otherwise earliest snapshot if different day
  const baseline = [...history]
    .reverse()
    .find((pt) => {
      if (pt.day < current.day) return true;
      const t = new Date(pt.collectedAt).getTime();
      return Number.isFinite(nowMs) && Number.isFinite(t) && (nowMs - t) >= 12 * 3600 * 1000;
    });
  if (!baseline) return null;
  const diff = (cur: number | null, prev: number | null): number | null => (cur != null && prev != null ? cur - prev : null);
  return {
    views: diff(current.views, baseline.views),
    likes: diff(current.likes, baseline.likes),
    favorites: diff(current.favorites, baseline.favorites),
    comments: diff(current.comments, baseline.comments),
    shares: diff(current.shares, baseline.shares),
    newFollowers: diff(current.newFollowers, baseline.newFollowers),
  };
}

export function recordAnalyticsSnapshots(
  postMetrics: MaitianPostMetricEntry[],
  nowIso: string,
  existingHistory?: AnalyticsHistoryStore
): { historyStore: AnalyticsHistoryStore; enrichedPosts: MaitianPostMetricEntry[] } {
  const store: AnalyticsHistoryStore = existingHistory
    ? { updatedAt: nowIso, posts: { ...existingHistory.posts } }
    : { updatedAt: nowIso, posts: { ...getAnalyticsHistory().posts } };
  const todayKey = getShanghaiDateKey(new Date(nowIso));

  const enrichedPosts = postMetrics.map((post) => {
    const key = buildPostMetricDedupeKey(post);
    if (!key) return post;
    const prevList = Array.isArray(store.posts[key]) ? [...store.posts[key]] : [];
    const point: PostHistoryPoint = {
      day: todayKey,
      collectedAt: post.collectedAt || nowIso,
      views: post.views ?? null,
      likes: post.likes ?? null,
      favorites: post.favorites ?? null,
      comments: post.comments ?? null,
      shares: post.shares ?? null,
      newFollowers: post.newFollowers ?? null,
    };

    const delta24h = computePostDelta24h(prevList, point);
    const hasAnyMetric = [point.views, point.likes, point.favorites, point.comments, point.shares, point.newFollowers].some((v) => v != null);
    if (hasAnyMetric) {
      const idx = prevList.findIndex((p) => p.day === todayKey);
      if (idx >= 0) prevList[idx] = point;
      else prevList.push(point);
      prevList.sort((a, b) => a.day.localeCompare(b.day));
      store.posts[key] = prevList.slice(-90);
    }
    return { ...post, delta24h };
  });

  store.updatedAt = nowIso;
  return { historyStore: store, enrichedPosts };
}

const SYNC_TO_PUBLISH_PLATFORM: Partial<Record<SyncPlatformId, PlatformType>> = {
  douyin: 'douyin',
  xhs: 'xiaohongshu',
  channels: 'channels',
  gzh: 'gzh',
};

export function autoBookmarkPublishRecords(
  discovered: DiscoveredPostCandidate[],
  nowIso: string
): { newlyBookmarked: number } {
  const existing = [...db.getPublishRecords()];
  const existingKeys = new Set<string>();
  for (const r of existing) {
    if (r.externalUrl) {
      const k = buildPostMetricDedupeKey({ url: r.externalUrl, platform: r.platform });
      if (k) existingKeys.add(k);
    }
  }

  const additions: PublishRecord[] = [];
  for (const item of discovered) {
    const wbPlat = SYNC_TO_PUBLISH_PLATFORM[item.platform];
    if (!wbPlat || !item.url?.trim()) continue;
    const dedupeKey = buildPostMetricDedupeKey({ url: item.url, platform: item.platform });
    if (!dedupeKey || existingKeys.has(dedupeKey)) continue;
    existingKeys.add(dedupeKey);

    const parsedPub = item.publishedAt ? new Date(item.publishedAt.replace(/\//g, '-')) : null;
    const publishedAt = parsedPub && !Number.isNaN(parsedPub.getTime()) ? parsedPub.toISOString() : nowIso;
    const shortId = makeDeterministicHash(`${item.platform}:${dedupeKey}`);
    const format = item.platform === 'gzh' ? 'long_article' : item.platform === 'xhs' ? 'image_text' : 'video';
    additions.push({
      id: `pub_auto_${item.platform}_${shortId}`,
      projectId: '',
      variantId: '',
      platform: wbPlat,
      format,
      title: item.title || `${SYNC_PLATFORM_META[item.platform].name}作品`,
      publishedAt,
      confirmedBy: 'user',
      externalUrl: item.url,
    });
  }

  if (additions.length > 0) {
    writeJsonFile('publish_records.json', [...additions, ...existing]);
  }
  return { newlyBookmarked: additions.length };
}

export function mergeDiscoveredPosts(
  existingPosts: MaitianPostMetricEntry[],
  discovered: DiscoveredPostCandidate[],
  nowIso: string
): { merged: MaitianPostMetricEntry[]; newCount: number; newKeys: string[] } {
  const byKey = new Map<string, MaitianPostMetricEntry>();
  for (const m of existingPosts) {
    const k = buildPostMetricDedupeKey(m);
    if (k) byKey.set(k, m);
  }

  let newCount = 0;
  const newKeys: string[] = [];

  for (const item of discovered) {
    const key = buildPostMetricDedupeKey({ url: item.url, platform: item.platform });
    if (!key) continue;
    const prev = byKey.get(key);
    const isNew = !prev;
    if (isNew) {
      newCount += 1;
      newKeys.push(key);
    }
    const mergedEntry: MaitianPostMetricEntry = {
      projectId: prev?.projectId || '',
      variantId: prev?.variantId || '',
      platform: item.platform,
      title: item.title?.trim() || prev?.title || `${SYNC_PLATFORM_META[item.platform].name}作品`,
      url: item.url.trim(),
      coverUrl: pickNonNull(item.coverUrl, prev?.coverUrl),
      accountName: pickNonNull(item.accountName, prev?.accountName),
      publishedAt: pickNonNull(item.publishedAt, prev?.publishedAt),
      views: pickNonNull(numOrNull(item.views), prev?.views),
      likes: pickNonNull(numOrNull(item.likes), prev?.likes),
      comments: pickNonNull(numOrNull(item.comments), prev?.comments),
      favorites: pickNonNull(numOrNull(item.favorites), prev?.favorites),
      shares: pickNonNull(numOrNull(item.shares), prev?.shares),
      impressions: pickNonNull(numOrNull(item.impressions), prev?.impressions),
      ctr: pickNonNull(item.ctr, prev?.ctr),
      avgReadDuration: pickNonNull(item.avgReadDuration, prev?.avgReadDuration),
      completionRate: pickNonNull(item.completionRate, prev?.completionRate),
      recommends: pickNonNull(numOrNull(item.recommends), prev?.recommends),
      newFollowers: pickNonNull(numOrNull(item.newFollowers), prev?.newFollowers),
      sentTotal: pickNonNull(numOrNull(item.sentTotal), prev?.sentTotal),
      collectedAt: nowIso,
      autoDiscovered: prev?.autoDiscovered ?? (isNew ? true : false),
      firstDiscoveredAt: prev?.firstDiscoveredAt || (isNew ? nowIso : prev?.collectedAt || nowIso),
      source: item.source || prev?.source || 'creator_backend',
      note: pickNonNull(item.note, prev?.note),
      extra: item.extra ? { ...(prev?.extra || {}), ...item.extra } : prev?.extra,
    };
    byKey.set(key, mergedEntry);
  }

  return { merged: Array.from(byKey.values()), newCount, newKeys };
}

// --- 5-Platform Batch Auto-Discovery Collectors (Creator Backend Official Endpoints) ---

async function discoverBilibili(port: number): Promise<BatchPlatformCollectOutcome> {
  const loginRes: BatchPlatformCollectOutcome = {
    platform: 'bilibili', status: 'login_required', followerTotal: null, posts: [],
    message: 'B站创作中心未登录，请在专用 Chrome 扫码登录', loginUrl: SYNC_PLATFORM_META.bilibili.loginUrl,
  };
  try {
    const res = await withLoginGuardedTab<any>(
      port,
      'https://member.bilibili.com/platform/upload-manager/article',
      { loginRequired: true },
      async (page) => page.evaluate<any>(`Promise.all([
        fetch('/x/web/index/stat', { credentials: 'include' }).then(r => r.json()).catch(() => null),
        fetch('/x/web/data/v2/overview/stat/graph?period=2&s_locale=zh_CN&type=fan', { credentials: 'include' }).then(r => r.json()).catch(() => null),
        fetch('/x/web/archives?status=is_pubing%2Cpubed%2Cnot_pubed&pn=1&ps=50&coop=1', { credentials: 'include' }).then(r => r.json()).catch(() => null),
      ]).then(([stat, graph, arcs]) => ({
        loginRequired: stat?.code === -101 || arcs?.code === -101,
        totalFans: stat?.data?.total_fans ?? null,
        incrFans: stat?.data?.incr_fans ?? null,
        tendency: graph?.data?.tendency || [],
        archives: (arcs?.data?.arc_audits || []).map(item => ({
          bvid: item?.Archive?.bvid || '',
          title: item?.Archive?.title || '',
          cover: item?.Archive?.cover || '',
          ptime: item?.Archive?.ptime || null,
          state: item?.Archive?.state ?? null,
          stat: item?.stat || {},
        })),
      }))`, 15000),
      { settleMs: 1800 }
    );
    if (res?.loginRequired) return loginRes;

    const total = res?.totalFans != null ? Number(res.totalFans) : null;
    const todayNet = res?.incrFans != null ? Number(res.incrFans) : null;
    const todayKey = getShanghaiDateKey();
    let history: MaitianFollowerDayPoint[] = [];
    if (total != null && Array.isArray(res?.tendency)) {
      let running = total - (todayNet || 0);
      history = res.tendency
        .map((i: any) => ({ day: getShanghaiDateKey(new Date(Number(i.date_key) * 1000)), net: Number(i.total_inc || 0) }))
        .filter((h: any) => h.day < todayKey)
        .sort((a: any, b: any) => (a.day < b.day ? 1 : -1))
        .map((i: any) => { const pt = { day: i.day, total: running }; running -= i.net; return pt; });
    }

    const posts: DiscoveredPostCandidate[] = (Array.isArray(res?.archives) ? res.archives : [])
      .filter((a: any) => Boolean(a?.bvid))
      .map((a: any) => ({
        platform: 'bilibili' as const,
        title: String(a.title || a.bvid).trim(),
        url: `https://www.bilibili.com/video/${a.bvid}`,
        coverUrl: typeof a.cover === 'string' && a.cover ? a.cover.replace(/^http:\/\//i, 'https://') : null,
        publishedAt: a.ptime ? formatShanghaiDateTime(Number(a.ptime) * 1000) : null,
        views: numOrNull(a.stat?.view),
        likes: numOrNull(a.stat?.like),
        comments: numOrNull(a.stat?.reply),
        favorites: numOrNull(a.stat?.favorite),
        shares: numOrNull(a.stat?.share),
        source: 'creator_backend',
        note: 'B站创作中心接口直采',
        extra: { coins: numOrNull(a.stat?.coin), danmaku: numOrNull(a.stat?.danmaku) },
      }));

    return {
      platform: 'bilibili',
      status: total != null || posts.length > 0 ? 'ok' : 'empty',
      followerTotal: total,
      followerTodayNet: todayNet,
      followerHistory: history,
      posts,
      message: `B站同步完成：${posts.length} 个视频`,
    };
  } catch (err: any) {
    return { platform: 'bilibili', status: 'error', followerTotal: null, posts: [], message: `B站同步异常：${err?.message || '未知错误'}` };
  }
}

async function discoverDouyin(port: number): Promise<BatchPlatformCollectOutcome> {
  const loginRes: BatchPlatformCollectOutcome = {
    platform: 'douyin', status: 'login_required', followerTotal: null, posts: [],
    message: '抖音创作者中心未登录，请在专用 Chrome 使用抖音 App 扫码登录', loginUrl: SYNC_PLATFORM_META.douyin.loginUrl,
  };
  try {
    const res = await withLoginGuardedTab<any>(
      port,
      'https://creator.douyin.com/creator-micro/content/manage',
      { loginRequired: true },
      async (page) => {
        const wall = await page.evaluate<boolean>(`/扫码登录/.test(document.body?.innerText || '') && /验证码登录|密码登录/.test(document.body?.innerText || '')`, 3000).catch(() => false);
        if (wall) return { loginRequired: true };

        return page.evaluate<any>(`(async () => {
          const txt = document.body?.innerText || '';
          if (/扫码登录/.test(txt) && /验证码登录|密码登录/.test(txt)) return { loginRequired: true };
          const [userInfo, workRes, fallbackRes] = await Promise.all([
            fetch('/web/api/media/user/info/', { credentials: 'include' }).then(r => r.json()).catch(() => null),
            fetch('/janus/douyin/creator/pc/work_list?status=0&count=30&max_cursor=0&scene=star_atlas&device_platform=android&aid=1128', { credentials: 'include' }).then(r => r.json()).catch(() => null),
            fetch('/web/api/media/aweme/post/?count=30&max_cursor=0&status=0', { credentials: 'include' }).then(r => r.json()).catch(() => null),
          ]);
          const followerTotal = userInfo?.user?.follower_count ?? null;
          const accountName = userInfo?.user?.nickname || null;
          const rawList = (Array.isArray(workRes?.aweme_list) && workRes.aweme_list.length ? workRes.aweme_list : null)
            || (Array.isArray(fallbackRes?.aweme_list) ? fallbackRes.aweme_list : []);
          const seen = new Map();
          for (const v of rawList) {
            if (!v?.aweme_id) continue;
            const id = String(v.aweme_id);
            if (seen.has(id)) continue;
            const st = v.statistics || {};
            const cover = v.video?.cover?.url_list?.[0] || v.video?.origin_cover?.url_list?.[0] || v.cover?.url_list?.[0] || null;
            seen.set(id, {
              awemeId: id,
              title: String(v.item_title || v.desc || '').trim(),
              coverUrl: cover,
              createTime: v.create_time || null,
              views: st.play_count ?? null,
              likes: st.digg_count ?? null,
              comments: st.comment_count ?? null,
              favorites: st.collect_count ?? null,
              shares: st.share_count ?? null,
              newFollowers: st.follow_count ?? st.new_fans_count ?? st.fans_increment ?? null,
            });
          }
          return { loginRequired: false, followerTotal, accountName, items: Array.from(seen.values()) };
        })()`, 15000);
      },
      { settleMs: 1800 }
    );
    if (res?.loginRequired) return loginRes;

    const followerTotal = numOrNull(res?.followerTotal);
    const posts: DiscoveredPostCandidate[] = (Array.isArray(res?.items) ? res.items : [])
      .filter((i: any) => Boolean(i?.awemeId))
      .map((i: any) => ({
        platform: 'douyin' as const,
        title: String(i.title || `抖音视频 ${i.awemeId}`).slice(0, 120),
        url: `https://www.douyin.com/video/${i.awemeId}`,
        coverUrl: typeof i.coverUrl === 'string' && i.coverUrl ? i.coverUrl : null,
        accountName: res?.accountName || null,
        publishedAt: i.createTime ? formatShanghaiDateTime(Number(i.createTime) * 1000) : null,
        views: numOrNull(i.views),
        likes: numOrNull(i.likes),
        comments: numOrNull(i.comments),
        favorites: numOrNull(i.favorites),
        shares: numOrNull(i.shares),
        newFollowers: numOrNull(i.newFollowers),
        source: 'creator_backend',
        note: '抖音创作者后台接口直采',
      }));

    return {
      platform: 'douyin',
      status: followerTotal != null || posts.length > 0 ? 'ok' : 'empty',
      followerTotal,
      posts,
      message: `抖音同步完成：${posts.length} 个作品`,
    };
  } catch (err: any) {
    return { platform: 'douyin', status: 'error', followerTotal: null, posts: [], message: `抖音同步异常：${err?.message || '未知错误'}` };
  }
}

async function discoverXhs(port: number): Promise<BatchPlatformCollectOutcome> {
  const loginRes: BatchPlatformCollectOutcome = {
    platform: 'xhs', status: 'login_required', followerTotal: null, posts: [],
    message: '小红书创作者后台未登录，请在专用 Chrome 扫码登录', loginUrl: SYNC_PLATFORM_META.xhs.loginUrl,
  };
  try {
    // Pass 1: note-manager + same-origin fans API (gets real noteIds, URLs, covers, 5-dim stats & total followers)
    const managerRes = await withLoginGuardedTab<any>(
      port,
      'https://creator.xiaohongshu.com/new/note-manager',
      { loginRequired: true },
      async (page) => {
        await pollUntil(6, 1000, () => page.evaluate<boolean>(`document.querySelectorAll('.note-card').length > 0 || (/短信登录|扫码登录/.test(document.body?.innerText || '') && !document.querySelector('.note-card'))`, 3000).catch(() => false));
        for (let i = 0; i < 2; i++) {
          await page.evaluate(`window.scrollTo(0, document.body.scrollHeight); const sc = document.querySelector('.note-list, [class*="scroll"], main'); if (sc) sc.scrollTop = sc.scrollHeight;`, 2500).catch(() => {});
          await sleep(900);
        }
        return page.evaluate<any>(`(async () => {
          const txt = document.body?.innerText || '';
          if (/短信登录|发送验证码|扫码登录/.test(txt) && !document.querySelector('.note-card')) return { loginRequired: true };
          const accountName = (document.querySelector('.account-name, .user-name, [class*="account"] [class*="name"]')?.innerText || '').trim() || null;
          const fansJson = await fetch('/api/galaxy/creator/data/fans/overall_new', { credentials: 'include' }).then(r => r.json()).catch(() => null);
          const thirty = fansJson?.data?.thirty || null;
          const rise = thirty?.rise_fans_list || [], leave = thirty?.leave_fans_list || [];
          const lr = rise.length ? rise[rise.length - 1].count : null, ll = leave.length ? leave[leave.length - 1].count : null;
          const fans = thirty ? {
            total: thirty.fans_count ?? null,
            todayNet: lr != null && ll != null ? lr - ll : null,
            list: (thirty.fans_list || []).map(i => ({ date: i.date, total: i.count })),
          } : null;

          const notes = [];
          const seen = new Set();
          for (const c of document.querySelectorAll('.note-card')) {
            let id = '';
            try { id = JSON.parse(c.getAttribute('data-impression')).noteTarget.value.noteId; } catch {}
            const title = (c.querySelector('.note-card__title')?.innerText || '').trim();
            if (!id && !title) continue;
            const key = id || title;
            if (seen.has(key)) continue;
            seen.add(key);
            const cover = c.querySelector('img')?.src || null;
            const publishedAt = (c.innerText || '').match(/\\d{4}-\\d{2}-\\d{2}\\s+\\d{2}:\\d{2}/)?.[0] || null;
            const stats = [...c.querySelectorAll('.note-card__stat')].map(e => e.innerText.trim());
            notes.push({ id, title, cover, publishedAt, stats });
          }
        return { loginRequired: false, accountName, fans, notes };
        })()`, 15000);
      },
      { settleMs: 3200, foreground: true }
    );
    if (managerRes?.loginRequired) return loginRes;

    // Pass 2: data-analysis table for exact impressions, CTR, newFollowers (涨粉), avgReadDuration
    const analysisRows = await withLoginGuardedTab<Array<Record<string, string>>>(
      port,
      'https://creator.xiaohongshu.com/statistics/data-analysis',
      [],
      async (page) => {
        await pollUntil(6, 1000, () => page.evaluate<boolean>(`document.querySelectorAll('tbody tr').length > 0`, 2500).catch(() => false));
        const allRows: Array<Record<string, string>> = [];
        const seenFirst = new Set<string>();
        for (let p = 0; p < 3; p++) {
          const rows = await page.evaluate<Array<Record<string, string>>>(`(() => {
            const headers = [...document.querySelectorAll('th')].map(h => h.innerText.trim());
            const out = [];
            for (const tr of document.querySelectorAll('tbody tr')) {
              const cells = [...tr.querySelectorAll('td')].map(td => td.innerText.replace(/\\s+/g, ' ').trim());
              if (!cells.length) continue;
              const obj = { __first: cells[0] || '' };
              headers.forEach((h, i) => { obj[h || ('col' + i)] = cells[i] || ''; });
              out.push(obj);
            }
            return out;
          })()`, 5000).catch(() => []);
          for (const row of rows) {
            const sig = row.__first || '';
            if (sig && !seenFirst.has(sig)) { seenFirst.add(sig); allRows.push(row); }
          }
          const moved = await page.evaluate<boolean>(`(() => { const b = [...document.querySelectorAll('button, li, div')].find(el => /next/i.test(String(el.className || '')) && !/disabled/i.test(String(el.className || ''))); if (b) { b.click(); return true; } return false; })()`, 2500).catch(() => false);
          if (!moved) break;
          await sleep(1400);
        }
        return allRows;
      },
      { settleMs: 3400, foreground: true }
    ).catch(() => []);

    const matchAnalysis = (title: string): Record<string, string> | undefined => {
      if (!title) return undefined;
      const t = title.trim();
      const short = t.slice(0, Math.min(14, t.length));
      return analysisRows.find((r) => {
        const first = r.__first || '';
        return first.includes(t) || (short.length >= 6 && first.includes(short));
      });
    };

    const posts: DiscoveredPostCandidate[] = [];
    for (const n of Array.isArray(managerRes?.notes) ? managerRes.notes : []) {
      const deep = matchAnalysis(n.title);
      const stats = Array.isArray(n.stats) ? n.stats : [];
      const url = n.id
        ? `https://www.xiaohongshu.com/explore/${n.id}`
        : `https://creator.xiaohongshu.com/new/note-manager#note-${makeDeterministicHash(n.title + (n.publishedAt || ''))}`;
      posts.push({
        platform: 'xhs',
        title: n.title || '小红书笔记',
        url,
        coverUrl: n.cover || null,
        accountName: managerRes?.accountName || null,
        publishedAt: n.publishedAt || null,
        impressions: deep ? numOrNull(deep['曝光']) : null,
        views: (deep ? numOrNull(deep['观看']) : null) ?? numOrNull(stats[0]),
        ctr: deep?.['封面点击率'] || null,
        comments: (deep ? numOrNull(deep['评论']) : null) ?? numOrNull(stats[1]),
        likes: (deep ? numOrNull(deep['点赞']) : null) ?? numOrNull(stats[2]),
        favorites: (deep ? numOrNull(deep['收藏']) : null) ?? numOrNull(stats[3]),
        shares: (deep ? numOrNull(deep['分享']) : null) ?? numOrNull(stats[4]),
        newFollowers: deep ? numOrNull(deep['涨粉']) : null,
        avgReadDuration: deep?.['人均观看时长'] || null,
        source: 'creator_backend',
        note: deep ? '小红书创作平台 · 笔记管理 + 深度数据看板' : '小红书创作平台 · 笔记管理直采',
      });
    }

    const followerTotal = numOrNull(managerRes?.fans?.total);
    const followerTodayNet = numOrNull(managerRes?.fans?.todayNet);
    const followerHistory: MaitianFollowerDayPoint[] = (Array.isArray(managerRes?.fans?.list) ? managerRes.fans.list : [])
      .map((i: any) => ({ day: getShanghaiDateKey(new Date(i.date)), total: Number(i.total) }))
      .filter((pt: MaitianFollowerDayPoint) => Number.isFinite(pt.total));

    return {
      platform: 'xhs',
      status: followerTotal != null || posts.length > 0 ? 'ok' : 'empty',
      followerTotal,
      followerTodayNet,
      followerHistory,
      posts,
      message: `小红书同步完成：${posts.length} 篇笔记（深度匹配 ${analysisRows.length} 条）`,
    };
  } catch (err: any) {
    return { platform: 'xhs', status: 'error', followerTotal: null, posts: [], message: `小红书同步异常：${err?.message || '未知错误'}` };
  }
}

async function discoverChannels(port: number): Promise<BatchPlatformCollectOutcome> {
  const loginRes: BatchPlatformCollectOutcome = {
    platform: 'channels', status: 'login_required', followerTotal: null, posts: [],
    message: '微信视频号助手未登录，请在专用 Chrome 使用微信扫码登录', loginUrl: SYNC_PLATFORM_META.channels.loginUrl,
  };
  try {
    // Run post list & follower stats in parallel
    const [listRes, followerRes] = await Promise.all([
      withLoginGuardedTab<any>(
        port,
        'https://channels.weixin.qq.com/platform/post/list',
        { loginRequired: true },
        async (page) => {
          await pollUntil(6, 1300, () => page.evaluate<boolean>(`(() => {
            const R = document.querySelector('wujie-app')?.shadowRoot;
            if (!R) return false;
            return /微信扫码登录|扫描二维码/.test(R.textContent || '') || R.querySelectorAll('.post-feed-item').length > 0;
          })()`, 3000).catch(() => false), true);
          return page.evaluate<any>(`(() => {
            const R = document.querySelector('wujie-app')?.shadowRoot;
            if (!R) return { loginRequired: false, items: [] };
            if (/微信扫码登录|扫描二维码/.test(R.textContent || '')) return { loginRequired: true, items: [] };
            const accountName = (R.querySelector('.finder-nickname, [class*=nickname]')?.textContent || '').trim() || null;
            const items = [];
            for (const c of R.querySelectorAll('.post-feed-item')) {
              const rawText = (c.innerText || '').trim();
              const lines = rawText.split('\\n').map(l => l.trim()).filter(Boolean);
              const title = (lines[0] || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
              const dateMatch = rawText.match(/\\d{4}[-/年]\\d{1,2}[-/月]\\d{1,2}(?:日)?(?:\\s+\\d{1,2}:\\d{2})?/);
              const cover = c.querySelector('img')?.src || null;
              const dataEls = [...c.querySelectorAll('.data-item')];
              const o = {};
              const positional = [];
              for (const d of dataEls) {
                const h = d.innerHTML;
                const val = d.innerText.trim();
                positional.push(val);
                const k = /eyes|view|play/.test(h) ? 'views' : /like|thumb/.test(h) ? 'likes' : /comment/.test(h) ? 'comments' : /share|forward/.test(h) ? 'shares' : /star|fav|collect|heart/.test(h) ? 'favorites' : '';
                if (k) o[k] = val;
              }
              if (o.views == null && positional[0] != null) o.views = positional[0];
              if (o.likes == null && positional[1] != null) o.likes = positional[1];
              if (o.comments == null && positional[2] != null) o.comments = positional[2];
              if (o.favorites == null && positional[3] != null) o.favorites = positional[3];
              if (o.shares == null && positional[4] != null) o.shares = positional[4];
              if (title || Object.keys(o).length > 0) {
                items.push({ title, publishedAt: dateMatch ? dateMatch[0] : null, coverUrl: cover, stat: o });
              }
            }
            return { loginRequired: false, accountName, items };
          })()`, 8000);
        },
        { settleMs: 3800 }
      ),
      withLoginGuardedTab<any>(
        port,
        'https://channels.weixin.qq.com/platform/statistic/follower',
        { loginRequired: true },
        async (page) => {
          let text = '';
          const st = await pollUntil<'wall' | 'ready'>(6, 1400, async () => {
            text = (await page.evaluate<string>(CHANNELS_SHADOW_TEXT_EXPR).catch(() => '')) || '';
            return /微信扫码登录|扫描二维码/.test(text) ? 'wall' : /关注者总数 \| \d/.test(text) ? 'ready' : null;
          }, true);
          if (st === 'wall') return { loginRequired: true };
          const total = parseMetricNumber(text.match(/关注者总数 \| ([\d,.万]+)/)?.[1]);
          const rows = [...text.matchAll(/(\d{4})\/(\d{1,2})\/(\d{1,2}) \| (-?[\d,]+) \| ([\d,]+) \| ([\d,]+) \| ([\d,]+)/g)];
          const history: MaitianFollowerDayPoint[] = [];
          let todayNet: number | null = null;
          for (const [idx, m] of rows.entries()) {
            const rowTotal = parseMetricNumber(m[7]);
            if (idx === 0) todayNet = parseMetricNumber(m[4]);
            if (rowTotal != null) history.push({ day: `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`, total: rowTotal });
          }
          return { loginRequired: false, total, todayNet, history };
        },
        { settleMs: 3800 }
      ),
    ]);

    if (listRes?.loginRequired && followerRes?.loginRequired) return loginRes;

    const posts: DiscoveredPostCandidate[] = (Array.isArray(listRes?.items) ? listRes.items : []).map((it: any) => {
      const title = String(it.title || '视频号动态').trim();
      const pub = it.publishedAt ? String(it.publishedAt).replace(/[年月]/g, '-').replace(/日/g, '').trim() : null;
      const hash = makeDeterministicHash(`${title.slice(0, 48)}|${pub || ''}`);
      const url = `channels://post/${hash}`;
      return {
        platform: 'channels' as const,
        title,
        url,
        coverUrl: it.coverUrl || null,
        accountName: listRes?.accountName || null,
        publishedAt: pub,
        views: numOrNull(it.stat?.views),
        likes: numOrNull(it.stat?.likes),
        comments: numOrNull(it.stat?.comments),
        favorites: numOrNull(it.stat?.favorites),
        shares: numOrNull(it.stat?.shares),
        source: 'creator_backend',
        note: '微信视频号助手动态列表直采',
      };
    });

    const followerTotal = numOrNull(followerRes?.total);
    return {
      platform: 'channels',
      status: followerTotal != null || posts.length > 0 ? 'ok' : (listRes?.loginRequired ? 'login_required' : 'empty'),
      followerTotal,
      followerTodayNet: numOrNull(followerRes?.todayNet),
      followerHistory: Array.isArray(followerRes?.history) ? followerRes.history : [],
      posts,
      message: `视频号同步完成：${posts.length} 条动态`,
      ...(listRes?.loginRequired ? { loginUrl: SYNC_PLATFORM_META.channels.loginUrl } : {}),
    };
  } catch (err: any) {
    return { platform: 'channels', status: 'error', followerTotal: null, posts: [], message: `视频号同步异常：${err?.message || '未知错误'}` };
  }
}

async function discoverGzh(
  port: number,
  existingByKey: Map<string, MaitianPostMetricEntry>,
  forceRefresh: boolean
): Promise<BatchPlatformCollectOutcome> {
  const loginRes: BatchPlatformCollectOutcome = {
    platform: 'gzh', status: 'login_required', followerTotal: null, posts: [],
    message: '微信公众平台未登录，请在专用 Chrome 扫码登录 mp.weixin.qq.com', loginUrl: SYNC_PLATFORM_META.gzh.loginUrl,
  };
  try {
    const token = await resolveWeChatMpToken(port);
    if (!token) return loginRes;

    const listRes = await withTempCdpTab<any>(
      port,
      `https://mp.weixin.qq.com/cgi-bin/home?t=home/index&lang=zh_CN&token=${encodeURIComponent(token)}`,
      async (page) => {
        if (!/[?&]token=\d+/.test(await page.getCurrentUrl())) return { sessionExpired: true };
        return page.evaluate<any>(`(async () => {
          const token = ${JSON.stringify(token)};
          const text = document.body?.innerText || '';
          const accountName = (document.querySelector('.weui-desktop-account__nickname, .account_name')?.innerText || '').trim() || null;
          const totalMatch = text.match(/总用户数\\s*\\n?\\s*([\\d,]+)/);
          const netMatch = text.match(/新关注人数\\s*\\n?\\s*(-?[\\d,]+)/);
          const articles = [];
          for (let begin = 0; begin < 30; begin += 10) {
            const r = await fetch('/cgi-bin/appmsgpublish?sub=list&begin=' + begin + '&count=10&type=101_1&free_publish_type=1&sub_action=list_ex&token=' + token + '&lang=zh_CN&f=json&ajax=1', { credentials: 'include' }).then(x => x.json()).catch(() => null);
            if (r?.base_resp && (r.base_resp.ret === 200003 || /invalid session/i.test(String(r.base_resp.err_msg || '')))) return { sessionExpired: true };
            if (!r?.publish_page) break;
            let rows = [];
            try { rows = JSON.parse(r.publish_page).publish_list || []; } catch { break; }
            for (const row of rows) {
              let pi; try { pi = JSON.parse(row.publish_info); } catch { continue; }
              for (const ex of (pi.appmsgex || [])) {
                if (!ex?.link) continue;
                articles.push({
                  aid: String(ex.aid || (ex.appmsgid ? ex.appmsgid + '_' + (ex.itemidx || 1) : '')),
                  title: String(ex.title || '').trim(),
                  link: String(ex.link || '').trim(),
                  cover: String(ex.cover || '').trim() || null,
                  sentTime: pi.sent_info?.time ? Number(pi.sent_info.time) : null,
                  sentTotal: pi.sent_status?.total != null ? Number(pi.sent_status.total) : null,
                });
              }
            }
            if (rows.length < 10) break;
          }
          return {
            sessionExpired: false,
            accountName,
            followerTotal: totalMatch ? totalMatch[1] : null,
            followerTodayNet: netMatch ? netMatch[1] : null,
            articles,
          };
        })()`, 15000);
      },
      { settleMs: 2400 }
    );

    if (listRes?.sessionExpired) return loginRes;

    const articles: any[] = Array.isArray(listRes?.articles) ? listRes.articles : [];
    const nowMs = Date.now();
    const posts: DiscoveredPostCandidate[] = [];
    let detailFetched = 0;

    for (const art of articles) {
      const url = String(art.link || '').trim();
      const key = buildPostMetricDedupeKey({ url, platform: 'gzh' });
      const prev = existingByKey.get(key);
      const publishedAt = art.sentTime ? formatShanghaiDateTime(art.sentTime * 1000) : null;
      const ageDays = art.sentTime ? (nowMs - art.sentTime * 1000) / (24 * 3600 * 1000) : 999;
      const lastUpdatedMs = prev?.collectedAt ? new Date(prev.collectedAt).getTime() : 0;
      const needsDetail = Boolean(
        art.aid && detailFetched < 8 && (
          !prev || prev.views == null || (ageDays <= 14 && (forceRefresh || nowMs - lastUpdatedMs > 60 * 60 * 1000))
        )
      );

      let detail: any = null;
      if (needsDetail) {
        detailFetched += 1;
        const primaryDate = art.sentTime ? getShanghaiDateKey(new Date(art.sentTime * 1000)) : getShanghaiDateKey();
        for (const publishDate of [primaryDate, shiftDateKeyDays(primaryDate, -1)]) {
          const detailUrl = `https://mp.weixin.qq.com/misc/appmsganalysis?action=detailpage&msgid=${encodeURIComponent(art.aid)}&publish_date=${encodeURIComponent(publishDate)}&type=int&pageVersion=1&token=${encodeURIComponent(token)}&lang=zh_CN`;
          const res = await withTempCdpTab<any>(port, detailUrl, async (page) => {
            await pollUntil(5, 900, () => page.evaluate<boolean>(`Boolean(document.body && /阅读\\s*\\n\\s*\\d+|平均阅读时长|完读率/.test(document.body.innerText || ''))`, 2500).catch(() => false));
            return page.evaluate<any>(`(() => {
              const text = document.body?.innerText || '', pick = (l) => (text.match(new RegExp(l + '\\\\s*\\\\n\\\\s*([^\\\\n]+)')) || [])[1]?.trim() || null;
              const svgNums = [...document.querySelectorAll('.data_list')].map(r => r.querySelector('.list_left svg') ? (r.querySelector('.data_num')?.innerText || '').trim() : null).filter(Boolean);
              const viewsRaw = pick('阅读'), avgDuration = pick('平均阅读时长'), completionRate = pick('完读率');
              return { hasMetrics: Boolean(viewsRaw || avgDuration || completionRate), viewsRaw, avgDuration, completionRate, newFollowersRaw: pick('新增关注'), shareRaw: pick('分享'), commentRaw: pick('留言'), favoriteRaw: pick('收藏'), recommendsRaw: svgNums.length >= 2 ? svgNums[0] : null, likesRaw: svgNums.length >= 2 ? svgNums[1] : (svgNums[0] || null), deliveryReadRate: (text.match(/订阅漏斗分析\\s*\\n\\s*([\\d.]+%)/) || [])[1] || null };
            })()`, 6000);
          }, { settleMs: 2600 }).catch(() => null);
          if (res?.hasMetrics) { detail = res; break; }
        }
      }

      posts.push({
        platform: 'gzh',
        title: art.title || prev?.title || '微信公众号文章',
        url,
        coverUrl: art.cover || prev?.coverUrl || null,
        accountName: listRes?.accountName || prev?.accountName || null,
        publishedAt,
        sentTotal: art.sentTotal ?? prev?.sentTotal ?? null,
        views: detail ? numOrNull(detail.viewsRaw) : prev?.views ?? null,
        likes: detail ? numOrNull(detail.likesRaw) : prev?.likes ?? null,
        recommends: detail ? numOrNull(detail.recommendsRaw) : prev?.recommends ?? null,
        comments: detail ? numOrNull(detail.commentRaw) : prev?.comments ?? null,
        favorites: detail ? numOrNull(detail.favoriteRaw) : prev?.favorites ?? null,
        shares: detail ? numOrNull(detail.shareRaw) : prev?.shares ?? null,
        newFollowers: detail ? numOrNull(detail.newFollowersRaw) : prev?.newFollowers ?? null,
        avgReadDuration: detail?.avgDuration || prev?.avgReadDuration || null,
        completionRate: detail?.completionRate || prev?.completionRate || null,
        ctr: detail?.deliveryReadRate || prev?.ctr || null,
        source: 'creator_backend',
        note: detail ? '微信公众平台后台直采' : (prev?.note || '已自动收录发表记录'),
      });
    }

    const followerTotal = numOrNull(listRes?.followerTotal);
    return {
      platform: 'gzh',
      status: followerTotal != null || posts.length > 0 ? 'ok' : 'empty',
      followerTotal,
      followerTodayNet: numOrNull(listRes?.followerTodayNet),
      posts,
      message: `公众号同步完成：${posts.length} 篇文章（刷新详情 ${detailFetched} 篇）`,
    };
  } catch (err: any) {
    return { platform: 'gzh', status: 'error', followerTotal: null, posts: [], message: `公众号同步异常：${err?.message || '未知错误'}` };
  }
}

export interface PlatformSyncOptions {
  platforms?: SyncPlatformId[];
  cdpPort?: number;
  trigger?: 'manual' | 'mobile' | 'auto_interval' | 'auto_daily';
  forceRefresh?: boolean;
  autoLaunchChrome?: boolean;
}

export interface PlatformSyncResult {
  success: boolean;
  cdpRunning: boolean;
  status: 'ok' | 'partial' | 'cdp_offline' | 'error';
  durationMs: number;
  totalDiscovered: number;
  newPostsCount: number;
  newlyBookmarked: number;
  platformResults: PlatformSyncRunStatus[];
  analytics: MaitianAnalyticsPayload;
  syncState: PlatformSyncState;
  message: string;
}

export async function runFivePlatformAutoSync(options: PlatformSyncOptions = {}): Promise<PlatformSyncResult> {
  if (activeSyncPromise) return activeSyncPromise;

  const task = (async (): Promise<PlatformSyncResult> => {
    const startedMs = Date.now();
    const startedAt = new Date(startedMs).toISOString();
    lastSyncStartedAt = startedAt;
    const state = getPlatformSyncState();
    const port = normalizeCdpPort(options.cdpPort ?? state.cdpPort);
    const trigger = options.trigger || 'manual';
    const targetPlatforms: SyncPlatformId[] = Array.isArray(options.platforms) && options.platforms.length > 0
      ? [...new Set(options.platforms.filter((p): p is SyncPlatformId => SYNC_PLATFORMS.includes(p)))]
      : state.platforms;

    const saved = getSavedMaitianAnalytics();
    let cdpReady = Boolean(await probeCdpVersion(port, 1200));
    if (!cdpReady && (options.autoLaunchChrome ?? state.autoLaunchChrome)) {
      try {
        const launchRes = await launchMaitianChrome({ cdpPort: port, openLoginTabs: false });
        cdpReady = launchRes.cdpRunning;
      } catch {}
    }

    if (!cdpReady) {
      const finishedAt = new Date().toISOString();
      const durationMs = Date.now() - startedMs;
      const runLog: PlatformSyncRunLog = {
        runId: `sync_${Date.now()}`,
        trigger,
        startedAt,
        finishedAt,
        durationMs,
        status: 'cdp_offline',
        totalDiscovered: 0,
        newlyBookmarked: 0,
        platformsOk: 0,
        platformsLoginRequired: [],
        message: '麦田专用 Chrome 未运行（CDP 端口 9333 未就绪），已保留历史缓存数据',
      };
      // Collapse consecutive same-day cdp_offline logs so real sync history is never flushed out
      const prevTop = state.recentRuns[0];
      const sameDayOffline = prevTop?.status === 'cdp_offline'
        && getShanghaiDateKey(new Date(prevTop.finishedAt)) === getShanghaiDateKey(new Date(finishedAt));
      const nextRecentRuns = sameDayOffline
        ? [runLog, ...state.recentRuns.slice(1)]
        : [runLog, ...state.recentRuns];
      // Do NOT trigger Cloudflare push when Chrome is offline (zero analytics changes)
      const nextState = savePlatformSyncState({
        lastRunAt: finishedAt,
        lastStatus: 'cdp_offline',
        lastDurationMs: durationMs,
        recentRuns: nextRecentRuns.slice(0, 20),
      }, { notify: false });
      return {
        success: false,
        cdpRunning: false,
        status: 'cdp_offline',
        durationMs,
        totalDiscovered: 0,
        newPostsCount: 0,
        newlyBookmarked: 0,
        platformResults: [],
        analytics: saved,
        syncState: nextState,
        message: runLog.message,
      };
    }

    const existingByKey = new Map<string, MaitianPostMetricEntry>();
    for (const m of saved.postMetrics) {
      const k = buildPostMetricDedupeKey(m);
      if (k) existingByKey.set(k, m);
    }

    const collectors: Record<SyncPlatformId, () => Promise<BatchPlatformCollectOutcome>> = {
      bilibili: () => discoverBilibili(port),
      douyin: () => discoverDouyin(port),
      xhs: () => discoverXhs(port),
      channels: () => discoverChannels(port),
      gzh: () => discoverGzh(port, existingByKey, Boolean(options.forceRefresh)),
    };

    // Execute all requested platforms in parallel for maximum speed
    const settled = await Promise.all(
      targetPlatforms.map(async (plat) => {
        const pStart = Date.now();
        try {
          const outcome = await collectors[plat]();
          return { outcome, durationMs: Date.now() - pStart };
        } catch (err: any) {
          return {
            outcome: {
              platform: plat,
              status: 'error' as const,
              followerTotal: null,
              posts: [],
              message: `${SYNC_PLATFORM_META[plat].name}同步异常：${err?.message || '未知错误'}`,
            },
            durationMs: Date.now() - pStart,
          };
        }
      })
    );

    const nowIso = new Date().toISOString();
    const todayKey = getShanghaiDateKey(new Date(nowIso));
    const nextFollowers: Record<string, MaitianFollowerEntry> = { ...saved.followers };
    const allDiscovered: DiscoveredPostCandidate[] = [];
    const platformResults: PlatformSyncRunStatus[] = [];
    const nextPlatformStates: Partial<Record<SyncPlatformId, PlatformSyncRunStatus>> = { ...state.platformStates };
    const loginRequiredList: SyncPlatformId[] = [];
    let okCount = 0;

    for (const { outcome, durationMs } of settled) {
      const plat = outcome.platform;
      const prevF = saved.followers[plat];
      if (outcome.status === 'ok') okCount += 1;
      if (outcome.status === 'login_required') loginRequiredList.push(plat);

      if (outcome.status === 'ok' && outcome.followerTotal != null) {
        const history = mergeFollowerHistory(prevF?.history || [], outcome.followerHistory || [], todayKey, outcome.followerTotal);
        let todayNet = outcome.followerTodayNet ?? null;
        if (todayNet == null && history.length >= 2) {
          const prevDay = [...history].reverse().find((h) => h.day < todayKey);
          if (prevDay) todayNet = outcome.followerTotal - prevDay.total;
        }
        nextFollowers[plat] = { total: outcome.followerTotal, todayNet, history, collectedAt: nowIso, status: 'ok' };
      } else if (outcome.status === 'login_required' || outcome.status === 'error') {
        nextFollowers[plat] = {
          total: prevF?.total ?? null,
          todayNet: prevF?.todayNet ?? null,
          history: prevF?.history || [],
          collectedAt: nowIso,
          status: outcome.status === 'login_required' ? 'login_required' : `error: ${outcome.message.slice(0, 80)}`,
        };
      }

      let platNewCount = 0;
      for (const p of outcome.posts) {
        allDiscovered.push(p);
        const k = buildPostMetricDedupeKey({ url: p.url, platform: p.platform });
        if (k && !existingByKey.has(k)) platNewCount += 1;
      }

      const stEntry: PlatformSyncRunStatus = {
        platform: plat,
        status: outcome.status,
        discoveredCount: outcome.posts.length,
        newCount: platNewCount,
        followerTotal: nextFollowers[plat]?.total ?? null,
        followerTodayNet: nextFollowers[plat]?.todayNet ?? null,
        collectedAt: nowIso,
        durationMs,
        message: outcome.message,
        ...(outcome.loginUrl ? { loginUrl: outcome.loginUrl } : {}),
      };
      platformResults.push(stEntry);
      nextPlatformStates[plat] = stEntry;
    }

    const { merged, newCount } = mergeDiscoveredPosts(saved.postMetrics, allDiscovered, nowIso);
    const { historyStore, enrichedPosts } = recordAnalyticsSnapshots(merged, nowIso);
    const { newlyBookmarked } = autoBookmarkPublishRecords(allDiscovered, nowIso);

    const updatedAnalytics: MaitianAnalyticsPayload = {
      updatedAt: nowIso,
      followers: nextFollowers,
      postMetrics: enrichedPosts,
    };
    saveMaitianAnalytics(updatedAnalytics);
    saveAnalyticsHistory(historyStore);

    const durationMs = Date.now() - startedMs;
    const overallStatus: 'ok' | 'partial' | 'error' =
      okCount === targetPlatforms.length ? 'ok' : okCount > 0 ? 'partial' : 'error';
    const loginHint = loginRequiredList.length > 0
      ? `；需电脑端扫码登录：${loginRequiredList.map((p) => SYNC_PLATFORM_META[p].name).join('、')}`
      : '';
    const message = `5平台并行同步完成（${(durationMs / 1000).toFixed(1)}s）：扫描 ${allDiscovered.length} 条作品，新发现 ${newCount} 条，自动收藏入库 ${newlyBookmarked} 条${loginHint}`;

    const runLog: PlatformSyncRunLog = {
      runId: `sync_${Date.now()}`,
      trigger,
      startedAt,
      finishedAt: nowIso,
      durationMs,
      status: overallStatus,
      totalDiscovered: allDiscovered.length,
      newlyBookmarked,
      platformsOk: okCount,
      platformsLoginRequired: loginRequiredList,
      message,
    };

    const nextState = savePlatformSyncState({
      lastRunAt: nowIso,
      ...(trigger === 'auto_daily' ? { lastDailyDate: todayKey } : {}),
      lastStatus: overallStatus,
      lastDurationMs: durationMs,
      lastNewDiscovered: newCount,
      platformStates: nextPlatformStates,
      recentRuns: [runLog, ...state.recentRuns].slice(0, 20),
    }, { notify: false });

    // Notify listeners (cache invalidation + Cloudflare push) exactly once per completed sync
    notifyAnalyticsChanged();

    return {
      success: okCount > 0,
      cdpRunning: true,
      status: overallStatus,
      durationMs,
      totalDiscovered: allDiscovered.length,
      newPostsCount: newCount,
      newlyBookmarked,
      platformResults,
      analytics: updatedAnalytics,
      syncState: nextState,
      message,
    };
  })();

  activeSyncPromise = task;
  try {
    return await task;
  } finally {
    if (activeSyncPromise === task) {
      activeSyncPromise = null;
      lastSyncStartedAt = null;
    }
  }
}

export function getSyncRuntimeMeta() {
  return {
    isSyncing: isSyncRunning(),
    startedAt: lastSyncStartedAt,
    state: getPlatformSyncState(),
  };
}

/** Background periodic + guaranteed daily sweep tick (called every 60s from server/index.ts). */
export async function checkPlatformSyncTick(): Promise<void> {
  if (isSyncRunning()) return;
  const state = getPlatformSyncState();
  if (!state.enabled) return;

  const now = new Date();
  const shanghaiParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const hour = Number(shanghaiParts.find((p) => p.type === 'hour')?.value || 0);
  const minute = Number(shanghaiParts.find((p) => p.type === 'minute')?.value || 0);
  const todayKey = getShanghaiDateKey(now);

  // 1. Daily guaranteed sweep check (with 60-min backoff when Chrome is offline to prevent per-minute retry storm)
  const lastMs = state.lastRunAt ? new Date(state.lastRunAt).getTime() : 0;
  const elapsedMin = lastMs ? (Date.now() - lastMs) / 60000 : Infinity;
  const pastDailyTime = hour > state.dailySweepHour || (hour === state.dailySweepHour && minute >= state.dailySweepMinute);
  if (pastDailyTime && state.lastDailyDate !== todayKey) {
    if (state.lastStatus === 'cdp_offline' && elapsedMin < 60) {
      return;
    }
    await runFivePlatformAutoSync({ trigger: 'auto_daily' }).catch(() => {});
    return;
  }

  // 2. Periodic interval sweep check
  if (elapsedMin >= state.intervalMinutes) {
    // Only auto-run interval sweep silently when CDP Chrome is already running (unless autoLaunchChrome is explicitly true)
    const cdpUp = state.autoLaunchChrome || Boolean(await probeCdpVersion(state.cdpPort, 800));
    if (cdpUp) {
      await runFivePlatformAutoSync({ trigger: 'auto_interval' }).catch(() => {});
    }
  }
}
