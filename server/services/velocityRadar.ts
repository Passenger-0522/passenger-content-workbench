import { db, BenchmarkWork, readJsonFile, writeJsonFile } from '../db.js';
import { getSavedMaitianAnalytics } from './maitianRunner.js';

export interface WorkMetricSnapshot {
  capturedAt: string;
  likes: number;
  favorites: number;
  comments: number;
  shares: number;
  views: number;
}

export interface SnapshotInputItem {
  accountId: string;
  workId: string;
  likes?: number | null;
  favorites?: number | null;
  comments?: number | null;
  shares?: number | null;
  views?: number | null;
}

export interface RadarWorkEntry {
  key: string;
  origin: 'benchmark' | 'self';
  accountId: string;
  accountName: string;
  platform: string;
  workId: string;
  title: string;
  url?: string;
  publishedAt: string;
  ageHours: number | null;
  likes: number;
  favorites: number;
  comments: number;
  shares: number;
  views: number;
  engagement: number;
  accountMedianLikes: number;
  breakoutMultiplier: number;
  velocityLikesPerHour: number;
  velocityEngagementPerHour: number;
  velocityMode: 'measured' | 'average';
  deltaLikes: number;
  deltaHours: number;
  snapshotCount: number;
  isBreakout: boolean;
  isRising: boolean;
  commerceSignal: boolean;
}

export interface AccountRadarProfile {
  accountId: string;
  accountName: string;
  platform: string;
  worksCount: number;
  medianLikes: number;
  medianEngagement: number;
  breakoutCount: number;
  breakoutRatePct: number;
  avgPublishIntervalHours: number | null;
  goldenSlot: string;
  timeSlots: Array<{ label: string; count: number; sharePct: number }>;
  commerceCount: number;
  commerceRatePct: number;
  topKeywords: Array<{ term: string; count: number }>;
}

export interface VelocityRadarResponse {
  windowHours: number;
  minBreakout: number;
  summary: {
    totalTrackedWorks: number;
    windowWorks: number;
    measuredCount: number;
    breakoutCount: number;
    risingCount: number;
    selfBreakoutCount: number;
  };
  velocityTop: RadarWorkEntry[];
  breakoutTop: RadarWorkEntry[];
  profiles: AccountRadarProfile[];
}

const SNAPSHOTS_FILE = 'work_snapshots.json';
export const SNAPSHOT_MIN_INTERVAL_MS = 30 * 60 * 1000; // 30 minutes when metrics unchanged
const MAX_SNAPSHOTS_PER_WORK = 48;

const TIME_SLOTS: ReadonlyArray<{ label: string; minH: number; maxH: number }> = [
  { label: '00-06 凌晨', minH: 0, maxH: 6 },
  { label: '06-11 早间', minH: 6, maxH: 11 },
  { label: '11-14 午间', minH: 11, maxH: 14 },
  { label: '14-18 下午', minH: 14, maxH: 18 },
  { label: '18-21 晚高峰', minH: 18, maxH: 21 },
  { label: '21-24 夜间', minH: 21, maxH: 24 },
];

const COMMERCE_RE = /带货|好物|同款|链接|橱窗|购物车|下单|优惠|团购|课程|陪跑|咨询|私信|工具包|模板|会员|返佣|变现|商单|开团/;

const toNonNegInt = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
};

export const makeWorkKey = (accountId: string, workId: string): string => `${accountId}::${workId}`;

export function computeEngagement(m: { likes?: number; favorites?: number; comments?: number; shares?: number }): number {
  return toNonNegInt(m.likes) + toNonNegInt(m.favorites) * 2 + toNonNegInt(m.comments) * 3 + toNonNegInt(m.shares) * 4;
}

export function computeMedian(nums: number[]): number {
  const clean = nums.filter(n => Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
  if (!clean.length) return 0;
  const mid = Math.floor(clean.length / 2);
  return clean.length % 2 === 1 ? clean[mid] : (clean[mid - 1] + clean[mid]) / 2;
}

export function normalizePlatformKey(raw?: string): string {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'twitter' || s === 'x') return 'x';
  if (s === 'xhs' || s === 'xiaohongshu') return 'xiaohongshu';
  return s || 'unknown';
}

function parseTimestampMs(raw?: string | null): number | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T12:00:00+08:00` : s.replace(' ', 'T');
  const t = new Date(normalized).getTime();
  return Number.isFinite(t) ? t : null;
}

function getBeijingHour(ms: number): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', hour12: false }).formatToParts(new Date(ms));
  const h = Number(parts.find(p => p.type === 'hour')?.value ?? 0);
  return Number.isFinite(h) ? h % 24 : 0;
}

export function getSnapshotStore(): Record<string, WorkMetricSnapshot[]> {
  return readJsonFile<Record<string, WorkMetricSnapshot[]>>(SNAPSHOTS_FILE, {});
}

/**
 * VideoHot-style throttled snapshot recorder:
 * Writes a new snapshot only if metrics changed OR >= 30 minutes elapsed since the last snapshot.
 */
export function recordWorkSnapshots(items: SnapshotInputItem[], nowMs = Date.now()): { written: number; skipped: number } {
  if (!items.length) return { written: 0, skipped: 0 };
  const store = { ...getSnapshotStore() };
  const nowIso = new Date(nowMs).toISOString();
  let written = 0;
  let skipped = 0;

  for (const it of items) {
    if (!it.accountId || !it.workId) continue;
    const key = makeWorkKey(it.accountId, it.workId);
    const list = [...(store[key] || [])];
    const snap: WorkMetricSnapshot = {
      capturedAt: nowIso,
      likes: toNonNegInt(it.likes),
      favorites: toNonNegInt(it.favorites),
      comments: toNonNegInt(it.comments),
      shares: toNonNegInt(it.shares),
      views: toNonNegInt(it.views),
    };
    const prev = list[list.length - 1];
    if (prev) {
      const prevMs = parseTimestampMs(prev.capturedAt) ?? 0;
      const changed =
        prev.likes !== snap.likes ||
        prev.favorites !== snap.favorites ||
        prev.comments !== snap.comments ||
        prev.shares !== snap.shares ||
        prev.views !== snap.views;
      if (prevMs === nowMs || (!changed && nowMs - prevMs < SNAPSHOT_MIN_INTERVAL_MS)) {
        skipped++;
        continue;
      }
    }
    list.push(snap);
    store[key] = list.slice(-MAX_SNAPSHOTS_PER_WORK);
    written++;
  }

  if (written > 0) writeJsonFile(SNAPSHOTS_FILE, store);
  return { written, skipped };
}

/**
 * VideoHot `sync_policy.py` incremental early-stop helper:
 * Ignores the top 3 pinned slots, then stops once `stopAfter` consecutive known IDs appear.
 */
export function shouldStopIncrementalSync(
  pageIds: string[],
  knownIds: Set<string>,
  state: { count: number; streak: number },
  options?: { mode?: 'incremental' | 'full'; stopAfter?: number }
): { stop: boolean; count: number; streak: number } {
  const mode = options?.mode || 'incremental';
  const stopAfter = Math.max(1, options?.stopAfter ?? 5);
  let { count, streak } = state;
  let reached = false;
  let knownPage = pageIds.length > 0;

  for (const wid of pageIds) {
    if (!knownIds.has(wid)) {
      streak = 0;
      knownPage = false;
    } else if (count >= 3) {
      streak += 1;
    }
    count += 1;
    if (streak >= stopAfter) reached = true;
  }

  const stop = mode === 'incremental' && (reached || (knownPage && count > 3));
  return { stop, count, streak };
}

/**
 * Dual-engine velocity calculation:
 * 1) Measured delta velocity from historical snapshots (>= 3 min apart), preferring earliest snapshot within windowHours.
 * 2) Average-since-publish fallback when only 1 snapshot exists.
 */
export function computeWorkVelocity(
  snapshots: WorkMetricSnapshot[],
  current: { likes: number; favorites: number; comments: number; shares: number; publishedAt?: string | null },
  nowMs = Date.now(),
  windowHours = 168
): {
  velocityLikesPerHour: number;
  velocityEngagementPerHour: number;
  velocityMode: 'measured' | 'average';
  deltaLikes: number;
  deltaHours: number;
  ageHours: number | null;
} {
  const curEng = computeEngagement(current);
  const pubMs = parseTimestampMs(current.publishedAt);
  const ageHours = pubMs != null && nowMs >= pubMs ? +Math.max(0.25, (nowMs - pubMs) / 3600e3).toFixed(2) : null;

  if (snapshots.length >= 2) {
    const sorted = [...snapshots].sort((a, b) => (parseTimestampMs(a.capturedAt) ?? 0) - (parseTimestampMs(b.capturedAt) ?? 0));
    const latest = sorted[sorted.length - 1];
    const latestMs = parseTimestampMs(latest.capturedAt) ?? nowMs;
    const cutoffMs = windowHours > 0 ? latestMs - windowHours * 3600e3 : 0;

    // Pick earliest snapshot inside the window (or fall back to the previous snapshot)
    const ref =
      sorted.slice(0, -1).find(s => (parseTimestampMs(s.capturedAt) ?? 0) >= cutoffMs && latestMs - (parseTimestampMs(s.capturedAt) ?? 0) >= 3 * 60e3) ||
      sorted[sorted.length - 2];
    const refMs = parseTimestampMs(ref.capturedAt) ?? latestMs;
    const deltaHours = (latestMs - refMs) / 3600e3;

    if (deltaHours >= 0.05) {
      const dLikes = Math.max(0, latest.likes - ref.likes);
      const dEng = Math.max(0, computeEngagement(latest) - computeEngagement(ref));
      return {
        velocityLikesPerHour: +(dLikes / deltaHours).toFixed(2),
        velocityEngagementPerHour: +(dEng / deltaHours).toFixed(2),
        velocityMode: 'measured',
        deltaLikes: latest.likes - ref.likes,
        deltaHours: +deltaHours.toFixed(2),
        ageHours,
      };
    }
  }

  const denomHours = Math.max(0.5, ageHours ?? 24);
  return {
    velocityLikesPerHour: +(current.likes / denomHours).toFixed(2),
    velocityEngagementPerHour: +(curEng / denomHours).toFixed(2),
    velocityMode: 'average',
    deltaLikes: 0,
    deltaHours: 0,
    ageHours,
  };
}

/**
 * Add or update a work under a BenchmarkAccount, record a metric snapshot, and recompute true median & multipliers.
 */
export function upsertBenchmarkWork(
  accountId: string,
  input: {
    workId?: string;
    title: string;
    url?: string;
    likes: number;
    favorites?: number;
    comments?: number;
    shares?: number;
    views?: number;
    publishTime?: string;
  },
  nowMs = Date.now()
) {
  const accounts = db.getBenchmarkAccounts();
  const acc = accounts.find(a => a.id === accountId);
  if (!acc) return null;

  const works = [...(acc.works || [])];
  const likes = toNonNegInt(input.likes);
  const favorites = toNonNegInt(input.favorites);
  const comments = toNonNegInt(input.comments);
  const shares = toNonNegInt(input.shares);
  const publishTime = (input.publishTime || new Date(nowMs).toISOString()).trim();

  const existingIdx = works.findIndex(
    w => (input.workId && w.id === input.workId) || (input.url && (w as any).url === input.url) || w.title.trim() === input.title.trim()
  );

  const workId = existingIdx >= 0 ? works[existingIdx].id : input.workId || `wk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const nextWork: BenchmarkWork & { url?: string; views?: number } = {
    id: workId,
    title: input.title.trim(),
    likes,
    favorites,
    comments,
    shares,
    multiplier: 1,
    isViral: false,
    publishTime,
    ...(input.url?.trim() ? { url: input.url.trim() } : existingIdx >= 0 && (works[existingIdx] as any).url ? { url: (works[existingIdx] as any).url } : {}),
    ...(input.views != null ? { views: toNonNegInt(input.views) } : {}),
  };

  if (existingIdx >= 0) works[existingIdx] = nextWork;
  else works.unshift(nextWork);

  // Recompute true median likes across all observed works of this account
  const medianLikes = Math.max(1, Math.round(computeMedian(works.map(w => w.likes)) || acc.medianEngagement || 1));
  for (const w of works) {
    w.multiplier = +(w.likes / medianLikes).toFixed(2);
    w.isViral = w.multiplier >= 2.5;
  }

  const updated = db.saveBenchmarkAccount({
    ...acc,
    works,
    worksCount: works.length,
    medianEngagement: medianLikes,
    viralCount: works.filter(w => w.multiplier >= 2.5).length,
    trendData: works.slice(0, 12).reverse().map(w => w.likes),
    lastSyncedAt: new Date(nowMs).toISOString(),
  });

  const snapRes = recordWorkSnapshots([{ accountId, workId, likes, favorites, comments, shares, views: input.views }], nowMs);
  return { account: updated, work: works.find(w => w.id === workId)!, snapshot: snapRes };
}

function buildAccountProfile(accountId: string, accountName: string, platform: string, entries: RadarWorkEntry[], minBreakout: number): AccountRadarProfile {
  const likesList = entries.map(e => e.likes);
  const engList = entries.map(e => e.engagement);
  const medianLikes = Math.round(computeMedian(likesList));
  const medianEngagement = Math.round(computeMedian(engList));
  const breakoutCount = entries.filter(e => e.breakoutMultiplier >= minBreakout).length;
  const commerceCount = entries.filter(e => e.commerceSignal).length;

  const timestamps = entries.map(e => parseTimestampMs(e.publishedAt)).filter((t): t is number => t != null).sort((a, b) => a - b);
  let avgPublishIntervalHours: number | null = null;
  if (timestamps.length >= 2) {
    let totalGap = 0;
    for (let i = 1; i < timestamps.length; i++) totalGap += timestamps[i] - timestamps[i - 1];
    avgPublishIntervalHours = +(totalGap / (timestamps.length - 1) / 3600e3).toFixed(1);
  }

  const slotCounts = TIME_SLOTS.map(s => ({ label: s.label, count: 0 }));
  for (const ts of timestamps) {
    const h = getBeijingHour(ts);
    const slot = TIME_SLOTS.findIndex(s => h >= s.minH && h < s.maxH);
    if (slot >= 0) slotCounts[slot].count++;
  }
  const totalSlots = Math.max(1, timestamps.length);
  const timeSlots = slotCounts.map(s => ({ label: s.label, count: s.count, sharePct: Math.round((s.count / totalSlots) * 100) }));
  const topSlot = [...timeSlots].sort((a, b) => b.count - a.count)[0];
  const goldenSlot = topSlot && topSlot.count > 0 ? topSlot.label : '样本不足';

  const wordFreq = new Map<string, number>();
  for (const e of entries) {
    const tokens = (e.title || '').match(/[\u4e00-\u9fa5]{2,6}|[A-Za-z][A-Za-z0-9.+-]{2,15}/g) || [];
    for (const tok of new Set(tokens)) {
      if (/^(为什么|如何|怎么|一个|我们|你们|这个|那个|今天|最近|真的|直接)$/.test(tok)) continue;
      wordFreq.set(tok, (wordFreq.get(tok) || 0) + 1);
    }
  }
  const topKeywords = [...wordFreq.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([term, count]) => ({ term, count }));

  return {
    accountId,
    accountName,
    platform,
    worksCount: entries.length,
    medianLikes,
    medianEngagement,
    breakoutCount,
    breakoutRatePct: entries.length ? Math.round((breakoutCount / entries.length) * 100) : 0,
    avgPublishIntervalHours,
    goldenSlot,
    timeSlots,
    commerceCount,
    commerceRatePct: entries.length ? Math.round((commerceCount / entries.length) * 100) : 0,
    topKeywords,
  };
}

/**
 * Unified Dual-Engine Velocity & Breakout Radar across all benchmark accounts AND Maitian self post metrics.
 */
export function getVelocityRadar(options?: {
  windowHours?: number;
  platform?: string;
  origin?: 'all' | 'benchmark' | 'self';
  accountId?: string;
  minLikes?: number;
  minBreakout?: number;
  limit?: number;
  nowMs?: number;
}): VelocityRadarResponse {
  const nowMs = options?.nowMs ?? Date.now();
  const windowHours = options?.windowHours ?? 168;
  const platformFilter = options?.platform && options.platform !== 'all' ? normalizePlatformKey(options.platform) : 'all';
  const originFilter = options?.origin || 'all';
  const minLikes = toNonNegInt(options?.minLikes ?? 0);
  const minBreakout = Number(options?.minBreakout) > 0 ? Number(options?.minBreakout) : 2.5;
  const limit = Math.min(60, Math.max(1, Number(options?.limit) || 25));

  interface RawWork {
    origin: 'benchmark' | 'self';
    accountId: string;
    accountName: string;
    platform: string;
    workId: string;
    title: string;
    url?: string;
    publishedAt: string;
    likes: number;
    favorites: number;
    comments: number;
    shares: number;
    views: number;
    fallbackMedian: number;
  }

  const rawWorks: RawWork[] = [];
  const seedSnaps: SnapshotInputItem[] = [];

  for (const acc of db.getBenchmarkAccounts()) {
    const plat = normalizePlatformKey(acc.platform);
    for (const w of acc.works || []) {
      rawWorks.push({
        origin: 'benchmark',
        accountId: acc.id,
        accountName: acc.name,
        platform: plat,
        workId: w.id,
        title: w.title,
        url: (w as any).url,
        publishedAt: w.publishTime || acc.lastSyncedAt || new Date(nowMs).toISOString(),
        likes: toNonNegInt(w.likes),
        favorites: toNonNegInt(w.favorites),
        comments: toNonNegInt(w.comments),
        shares: toNonNegInt(w.shares),
        views: toNonNegInt((w as any).views),
        fallbackMedian: toNonNegInt(acc.medianEngagement),
      });
      seedSnaps.push({
        accountId: acc.id, workId: w.id,
        likes: w.likes, favorites: w.favorites, comments: w.comments, shares: w.shares, views: (w as any).views,
      });
    }
  }

  const maitian = getSavedMaitianAnalytics();
  for (const pm of maitian.postMetrics || []) {
    const plat = normalizePlatformKey(pm.platform);
    const accId = `self:${plat}`;
    const wid = pm.url || pm.variantId || pm.title;
    if (!wid) continue;
    rawWorks.push({
      origin: 'self',
      accountId: accId,
      accountName: pm.accountName ? `我的账号 · ${pm.accountName}` : `我的 ${plat.toUpperCase()} 账号`,
      platform: plat,
      workId: wid,
      title: pm.title || pm.url,
      url: pm.url,
      publishedAt: pm.publishedAt || pm.collectedAt || new Date(nowMs).toISOString(),
      likes: toNonNegInt(pm.likes),
      favorites: toNonNegInt(pm.favorites),
      comments: toNonNegInt(pm.comments),
      shares: toNonNegInt(pm.shares),
      views: toNonNegInt(pm.views),
      fallbackMedian: 0,
    });
    seedSnaps.push({
      accountId: accId, workId: wid,
      likes: pm.likes, favorites: pm.favorites, comments: pm.comments, shares: pm.shares, views: pm.views,
    });
  }

  // Ensure every tracked work has at least one baseline snapshot (throttled & idempotent!)
  const existingStore = getSnapshotStore();
  const missingSeeds = seedSnaps.filter(s => !existingStore[makeWorkKey(s.accountId, s.workId)]?.length);
  if (missingSeeds.length > 0) recordWorkSnapshots(missingSeeds, nowMs);
  const store = getSnapshotStore();

  // Compute per-account medians first across ALL works of each account
  const worksByAcc = new Map<string, RawWork[]>();
  for (const w of rawWorks) {
    const arr = worksByAcc.get(w.accountId) || [];
    arr.push(w);
    worksByAcc.set(w.accountId, arr);
  }
  const medianByAcc = new Map<string, { likes: number; eng: number }>();
  for (const [accId, list] of worksByAcc.entries()) {
    const medLikes = computeMedian(list.map(x => x.likes)) || list[0]?.fallbackMedian || 1;
    const medEng = computeMedian(list.map(x => computeEngagement(x))) || medLikes || 1;
    medianByAcc.set(accId, { likes: Math.max(1, medLikes), eng: Math.max(1, medEng) });
  }

  // Build full RadarWorkEntry list
  const allEntries: RadarWorkEntry[] = rawWorks.map(w => {
    const key = makeWorkKey(w.accountId, w.workId);
    const snaps = store[key] || [];
    const vel = computeWorkVelocity(snaps, w, nowMs, windowHours);
    const eng = computeEngagement(w);
    const med = medianByAcc.get(w.accountId) || { likes: 1, eng: 1 };
    const ratio = w.likes > 0 ? w.likes / med.likes : eng / med.eng;
    const breakoutMultiplier = +Math.max(0, ratio).toFixed(2);
    const isBreakout = breakoutMultiplier >= minBreakout;
    const isRising = vel.velocityMode === 'measured' ? vel.deltaLikes >= 5 && vel.velocityLikesPerHour >= 2 : vel.velocityLikesPerHour >= 10;

    return {
      key,
      origin: w.origin,
      accountId: w.accountId,
      accountName: w.accountName,
      platform: w.platform,
      workId: w.workId,
      title: w.title,
      url: w.url,
      publishedAt: w.publishedAt,
      ageHours: vel.ageHours,
      likes: w.likes,
      favorites: w.favorites,
      comments: w.comments,
      shares: w.shares,
      views: w.views,
      engagement: eng,
      accountMedianLikes: Math.round(med.likes),
      breakoutMultiplier,
      velocityLikesPerHour: vel.velocityLikesPerHour,
      velocityEngagementPerHour: vel.velocityEngagementPerHour,
      velocityMode: vel.velocityMode,
      deltaLikes: vel.deltaLikes,
      deltaHours: vel.deltaHours,
      snapshotCount: snaps.length,
      isBreakout,
      isRising,
      commerceSignal: COMMERCE_RE.test(w.title || ''),
    };
  });

  // Apply user filters
  const filtered = allEntries.filter(e => {
    if (originFilter !== 'all' && e.origin !== originFilter) return false;
    if (platformFilter !== 'all' && e.platform !== platformFilter) return false;
    if (options?.accountId && e.accountId !== options.accountId) return false;
    if (e.likes < minLikes) return false;
    if (windowHours > 0 && e.ageHours != null && e.ageHours > windowHours) return false;
    return true;
  });

  const velocityTop = [...filtered]
    .sort((a, b) => {
      if (b.velocityLikesPerHour !== a.velocityLikesPerHour) return b.velocityLikesPerHour - a.velocityLikesPerHour;
      if (a.velocityMode !== b.velocityMode) return a.velocityMode === 'measured' ? -1 : 1;
      return b.engagement - a.engagement;
    })
    .slice(0, limit);

  const breakoutTop = [...filtered]
    .sort((a, b) => {
      if (b.breakoutMultiplier !== a.breakoutMultiplier) return b.breakoutMultiplier - a.breakoutMultiplier;
      return b.likes - a.likes;
    })
    .slice(0, limit);

  // Build account schedule & monetization profiles
  const entriesByAcc = new Map<string, RadarWorkEntry[]>();
  for (const e of allEntries) {
    if (originFilter !== 'all' && e.origin !== originFilter) continue;
    if (platformFilter !== 'all' && e.platform !== platformFilter) continue;
    const arr = entriesByAcc.get(e.accountId) || [];
    arr.push(e);
    entriesByAcc.set(e.accountId, arr);
  }
  const profiles = [...entriesByAcc.entries()]
    .map(([accId, list]) => buildAccountProfile(accId, list[0].accountName, list[0].platform, list, minBreakout))
    .sort((a, b) => b.breakoutRatePct - a.breakoutRatePct || b.worksCount - a.worksCount);

  return {
    windowHours,
    minBreakout,
    summary: {
      totalTrackedWorks: allEntries.length,
      windowWorks: filtered.length,
      measuredCount: filtered.filter(e => e.velocityMode === 'measured').length,
      breakoutCount: filtered.filter(e => e.isBreakout).length,
      risingCount: filtered.filter(e => e.isRising).length,
      selfBreakoutCount: filtered.filter(e => e.origin === 'self' && e.isBreakout).length,
    },
    velocityTop,
    breakoutTop,
    profiles,
  };
}
