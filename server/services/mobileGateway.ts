import crypto from 'crypto';
import express, { Express, Request, Response } from 'express';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { getDataDir, getShanghaiDateKey, readJsonFile, writeJsonFile } from '../db.js';
import {
  getDailyHunterState, getIntelSignals, IntelSignal, onIntelChanged, shareOrSearchCustomInterest, updateIntelSignalStatus,
} from './intelEngine.js';
import { recordTriageFeedback } from './evolveEngine.js';
import {
  buildPostMetricDedupeKey,
  getSavedMaitianAnalytics,
  MaitianPostDelta24h,
  MaitianPostMetricEntry,
  probeCdpVersion,
} from './maitianRunner.js';
import {
  getAnalyticsHistory,
  getPlatformSyncState,
  getPostHistory,
  getSyncRuntimeMeta,
  isSyncRunning,
  onAnalyticsChanged,
  PlatformSyncState,
  PostHistoryPoint,
  runFivePlatformAutoSync,
  savePlatformSyncState,
  SYNC_PLATFORM_META,
  SYNC_PLATFORMS,
  SyncPlatformId,
} from './platformSyncEngine.js';

export interface MobileGatewayConfigState {
  accessKey: string;
  port: number;
  createdAt: string;
  rotatedAt?: string;
  cloudUrl?: string;
  pushSecret?: string;
  lastCloudPushAt?: string | null;
  lastCloudPushStatus?: string | null;
}

export interface MobileNetworkEndpoints {
  port: number;
  lanIps: string[];
  tailscaleIps: string[];
  lanUrls: string[];
  tailscaleUrls: string[];
  localUrl: string;
  cloudUrl: string | null;
  cloudQrUrl: string | null;
  primaryUrl: string;
  primaryQrUrl: string;
  tailscaleQrUrl: string | null;
}

export interface MobilePlatformCard {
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

export interface MobilePostCard {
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
  delta24h: MaitianPostDelta24h | null;
  historyCount: number;
}

export type BriefingSourceGroup = 'deepseek' | 'last30days' | 'aihot' | 'community' | 'custom';

export interface MobileBriefingItem {
  id: string;
  title: string;
  summary: string;
  url: string;
  heatLabel: string;
  source: string;
  sourceGroup: BriefingSourceGroup;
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

export interface MobileBriefingSection {
  todayDateKey: string;
  lastSweepAt: string | null;
  scheduledTime: string;
  tracks: string[];
  sourceCounts: Record<BriefingSourceGroup, number>;
  todayCount: number;
  mustHitCount: number;
  acceptedCount: number;
  todayItems: MobileBriefingItem[];
  recentItems: MobileBriefingItem[];
  acceptedItems: MobileBriefingItem[];
}

export interface MobileDashboardSnapshot {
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
    delta24h: {
      views: number;
      likes: number;
      favorites: number;
      newFollowers: number;
    };
  };
  platforms: MobilePlatformCard[];
  posts: MobilePostCard[];
  briefing: MobileBriefingSection;
  sync: {
    isSyncing: boolean;
    startedAt: string | null;
    state: PlatformSyncState;
  };
}

const GATEWAY_STATE_FILE = 'mobile_gateway_state.json';
const EXTRA_PLATFORM_NAMES: Record<string, string> = {
  x: 'X (推特)',
  youtube: 'YouTube',
  xiaohongshu: '小红书',
};

let cachedSnapshot: { dataDir: string; builtAt: number; payload: MobileDashboardSnapshot } | null = null;
let gatewayServer: http.Server | null = null;
let activeGatewayPort = 3002;

export function invalidateMobileSnapshotCache(): void {
  cachedSnapshot = null;
}

  const onStateMutated = () => {
    invalidateMobileSnapshotCache();
    // Auto-push updated snapshot to Cloudflare edge in background whenever analytics or briefing change
    const cfg = getMobileGatewayState();
    if (cfg.cloudUrl && cfg.pushSecret && process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
      pushSnapshotToCloudflare().catch(() => {});
    }
  };
  onAnalyticsChanged(onStateMutated);
  onIntelChanged(onStateMutated);

function generateAccessKey(): string {
  return crypto.randomBytes(18).toString('base64url');
}

export function getMobileGatewayState(): MobileGatewayConfigState {
  const defaultPort = process.env.MOBILE_PORT ? parseInt(process.env.MOBILE_PORT, 10) : 3002;
  const saved = readJsonFile<Partial<MobileGatewayConfigState> | null>(GATEWAY_STATE_FILE, null);
  if (saved && typeof saved.accessKey === 'string' && saved.accessKey.length >= 16) {
    return {
      accessKey: saved.accessKey,
      port: Number.isInteger(saved.port) && saved.port! >= 1024 && saved.port! <= 65535 ? saved.port! : defaultPort,
      createdAt: saved.createdAt || new Date().toISOString(),
      rotatedAt: saved.rotatedAt,
      cloudUrl: typeof saved.cloudUrl === 'string' && saved.cloudUrl.trim() ? saved.cloudUrl.trim().replace(/\/+$/, '') : undefined,
      pushSecret: typeof saved.pushSecret === 'string' && saved.pushSecret.trim() ? saved.pushSecret.trim() : undefined,
      lastCloudPushAt: saved.lastCloudPushAt || null,
      lastCloudPushStatus: saved.lastCloudPushStatus || null,
    };
  }
  const fresh: MobileGatewayConfigState = {
    accessKey: generateAccessKey(),
    port: Number.isInteger(defaultPort) && defaultPort >= 1024 && defaultPort <= 65535 ? defaultPort : 3002,
    createdAt: new Date().toISOString(),
  };
  writeJsonFile(GATEWAY_STATE_FILE, fresh);
  return fresh;
}

export function rotateMobileAccessKey(): MobileGatewayConfigState {
  const cur = getMobileGatewayState();
  const next: MobileGatewayConfigState = {
    ...cur,
    accessKey: generateAccessKey(),
    rotatedAt: new Date().toISOString(),
  };
  writeJsonFile(GATEWAY_STATE_FILE, next);
  return next;
}

/** Strict IP allowlist: ONLY Loopback, RFC1918 LAN, or Tailscale CGNAT (100.64.0.0/10) / ULA (fd7a:115c:a1e0::/48). */
export function isPrivateLanOrTailscaleIp(rawIp?: string | null): boolean {
  if (!rawIp || typeof rawIp !== 'string') return false;
  const ip = rawIp.replace(/^::ffff:/i, '').trim().toLowerCase();
  if (!ip) return false;
  if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') return true;
  if (ip.startsWith('fd7a:115c:a1e0:')) return true; // Tailscale IPv6
  if (ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd')) return true; // Link-local / ULA IPv6

  const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b, c, d] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if ([a, b, c, d].some((n) => n < 0 || n > 255)) return false;

  if (a === 127) return true; // Loopback
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // Tailscale CGNAT 100.64.0.0/10
  return false;
}

export function isTailscaleIpv4(ip: string): boolean {
  const m = ip.match(/^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (!m) return false;
  const second = Number(m[1]);
  return second >= 64 && second <= 127;
}

export function isValidMobileKey(candidate?: string | null): boolean {
  if (!candidate || typeof candidate !== 'string') return false;
  const trimmed = candidate.startsWith('Bearer ') ? candidate.slice(7).trim() : candidate.trim();
  if (!trimmed) return false;
  const expected = getMobileGatewayState().accessKey;
  const a = Buffer.from(trimmed);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function getNetworkEndpoints(portOverride?: number): MobileNetworkEndpoints {
  const cfg = getMobileGatewayState();
  const port = portOverride || activeGatewayPort || cfg.port;
  const lanIps: string[] = [];
  const tailscaleIps: string[] = [];
  const ifaces = os.networkInterfaces();

  for (const entries of Object.values(ifaces)) {
    for (const entry of entries || []) {
      if (entry.internal || entry.family !== 'IPv4') continue;
      if (isTailscaleIpv4(entry.address)) {
        if (!tailscaleIps.includes(entry.address)) tailscaleIps.push(entry.address);
      } else if (isPrivateLanOrTailscaleIp(entry.address)) {
        if (!lanIps.includes(entry.address)) lanIps.push(entry.address);
      }
    }
  }

  const lanUrls = lanIps.map((ip) => `http://${ip}:${port}/m`);
  const tailscaleUrls = tailscaleIps.map((ip) => `http://${ip}:${port}/m`);
  const localUrl = `http://127.0.0.1:${port}/m`;
  const cloudUrl = cfg.cloudUrl ? `${cfg.cloudUrl}/m` : null;
  const cloudQrUrl = cloudUrl ? `${cloudUrl}?key=${encodeURIComponent(cfg.accessKey)}` : null;
  const primaryUrl = cloudUrl || tailscaleUrls[0] || lanUrls[0] || localUrl;
  const primaryQrUrl = `${primaryUrl}?key=${encodeURIComponent(cfg.accessKey)}`;
  const tailscaleQrUrl = tailscaleUrls[0] ? `${tailscaleUrls[0]}?key=${encodeURIComponent(cfg.accessKey)}` : null;

  return { port, lanIps, tailscaleIps, lanUrls, tailscaleUrls, localUrl, cloudUrl, cloudQrUrl, primaryUrl, primaryQrUrl, tailscaleQrUrl };
}

export interface CloudMobileOp {
  id: string;
  type: 'triage' | 'custom_interest';
  signalId?: string;
  decision?: 'accept' | 'reject';
  title?: string;
  input?: string;
  createdAt: string;
}

let cloudOpsSyncRunning = false;

/**
 * Pull phone-side triage/share operations from Cloudflare KV (`mobile:ops:v1`),
 * apply them authoritatively on Mac (single source of truth), acknowledge processed op IDs,
 * and push the refreshed snapshot back to Cloudflare.
 */
export async function syncCloudMobileOps(): Promise<{
  pulled: number;
  applied: number;
  acked: number;
  pushed: boolean;
  error?: string;
}> {
  if (cloudOpsSyncRunning) return { pulled: 0, applied: 0, acked: 0, pushed: false };
  const cfg = getMobileGatewayState();
  if (!cfg.cloudUrl || !cfg.pushSecret) {
    return { pulled: 0, applied: 0, acked: 0, pushed: false };
  }
  cloudOpsSyncRunning = true;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 10000);
    const res = await fetch(`${cfg.cloudUrl}/api/mobile/ops`, {
      method: 'GET',
      headers: { 'x-push-secret': cfg.pushSecret },
      signal: ctrl.signal,
    });
    clearTimeout(t);
    if (!res.ok) return { pulled: 0, applied: 0, acked: 0, pushed: false, error: `HTTP ${res.status}` };
    const data: any = await res.json().catch(() => ({}));
    const ops: CloudMobileOp[] = Array.isArray(data?.ops) ? data.ops : [];
    if (ops.length === 0) return { pulled: 0, applied: 0, acked: 0, pushed: false };

    const processedIds: string[] = [];
    let applied = 0;

    for (const op of ops) {
      if (!op?.id) continue;
      try {
        if (op.type === 'triage' && op.signalId && (op.decision === 'accept' || op.decision === 'reject')) {
          try {
            const r = updateIntelSignalStatus(op.signalId, op.decision);
            recordTriageFeedback({
              title: r.signal.title,
              summary: r.signal.summary,
              source: r.signal.source,
              overseasMomentum: r.signal.overseasMomentum,
              domesticCount: r.signal.domesticSupplyCount,
              matchedThemes: r.signal.score.matchedThemes,
              decision: op.decision,
            });
            applied += 1;
          } catch {
            // Signal may already be synthetic/expired locally — still ack so it doesn't wedge queue forever
          }
          processedIds.push(op.id);
        } else if (op.type === 'custom_interest' && op.input?.trim()) {
          await shareOrSearchCustomInterest(op.input.trim());
          applied += 1;
          processedIds.push(op.id);
        } else {
          // Malformed op — ack to clear queue
          processedIds.push(op.id);
        }
      } catch (err) {
        console.error(`[CloudOps] Failed applying op ${op.id}:`, err);
      }
    }

    if (processedIds.length === 0) {
      return { pulled: ops.length, applied, acked: 0, pushed: false };
    }

    invalidateMobileSnapshotCache();
    // Push authoritative Mac snapshot AND atomically ack processed op IDs on Worker
    const pushRes = await pushSnapshotToCloudflare({ ackOpIds: processedIds });
    if (!pushRes.pushed) {
      // Fallback explicit ack if push failed so already-applied ops aren't duplicated
      await fetch(`${cfg.cloudUrl}/api/mobile/ops/ack`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-push-secret': cfg.pushSecret },
        body: JSON.stringify({ ids: processedIds }),
      }).catch(() => {});
    }
    return { pulled: ops.length, applied, acked: processedIds.length, pushed: pushRes.pushed };
  } catch (err: any) {
    return { pulled: 0, applied: 0, acked: 0, pushed: false, error: err?.message || '拉取云端操作队列失败' };
  } finally {
    cloudOpsSyncRunning = false;
  }
}

export async function checkCloudOpsSyncTick(): Promise<void> {
  if (process.env.NODE_ENV === 'test' || process.env.VITEST) return;
  const cfg = getMobileGatewayState();
  if (!cfg.cloudUrl || !cfg.pushSecret) return;
  const res = await syncCloudMobileOps().catch(() => null);
  if (res && res.pulled > 0) {
    console.log(`[CloudOps] Pulled ${res.pulled} phone ops from Cloudflare (applied=${res.applied}, acked=${res.acked}, pushed=${res.pushed})`);
  }
}

export async function pushSnapshotToCloudflare(options?: { ackOpIds?: string[] }): Promise<{ pushed: boolean; cloudUrl?: string; pushedAt?: string; error?: string }> {
  const cfg = getMobileGatewayState();
  if (!cfg.cloudUrl || !cfg.pushSecret) {
    return { pushed: false, error: '尚未配置 Cloudflare 边缘地址或推送密钥' };
  }
  const snapshot = buildMobileSnapshot(true);
  const history = getAnalyticsHistory().posts;
  const patchPushStatus = (patch: Partial<MobileGatewayConfigState>) => {
    // Re-read latest config right before writing so concurrent key rotation or cloudUrl edits are NEVER overwritten
    const latest = getMobileGatewayState();
    writeJsonFile(GATEWAY_STATE_FILE, { ...latest, ...patch });
  };
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    const payload: Record<string, unknown> = { snapshot, history };
    if (options?.ackOpIds?.length) payload.ackOpIds = options.ackOpIds;
    const res = await fetch(`${cfg.cloudUrl}/api/mobile/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-push-secret': cfg.pushSecret,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    clearTimeout(timer);
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      const errMsg = data?.error || `HTTP ${res.status}`;
      patchPushStatus({ lastCloudPushStatus: `error: ${errMsg}` });
      return { pushed: false, cloudUrl: cfg.cloudUrl, error: errMsg };
    }
    const pushedAt = data?.pushedAt || new Date().toISOString();
    patchPushStatus({ lastCloudPushAt: pushedAt, lastCloudPushStatus: 'ok' });
    return { pushed: true, cloudUrl: cfg.cloudUrl, pushedAt };
  } catch (err: any) {
    const errMsg = err?.message || '网络请求失败';
    patchPushStatus({ lastCloudPushStatus: `error: ${errMsg}` });
    return { pushed: false, cloudUrl: cfg.cloudUrl, error: errMsg };
  }
}

function normalizePlatformKey(raw: string): string {
  const k = (raw || '').trim().toLowerCase();
  if (k === 'xiaohongshu') return 'xhs';
  if (k === 'wechat' || k === 'mp') return 'gzh';
  if (k === 'twitter') return 'x';
  return k;
}

function getPlatformDisplayName(id: string): string {
  if (id in SYNC_PLATFORM_META) return SYNC_PLATFORM_META[id as SyncPlatformId].name;
  return EXTRA_PLATFORM_NAMES[id] || id;
}

function parseSortableTime(raw?: string | null): number {
  if (!raw) return 0;
  const norm = String(raw).trim().replace(/\//g, '-').replace(/\s+/, 'T');
  const d = new Date(norm);
  return Number.isNaN(d.getTime()) ? 0 : d.getTime();
}

function resolveSourceGroup(source: string): BriefingSourceGroup {
  if (source === 'deepseek_search') return 'deepseek';
  if (source === 'last30days') return 'last30days';
  if (source === 'aihot') return 'aihot';
  if (source === 'manual') return 'custom';
  return 'community';
}

function mapSignalToBriefingItem(s: IntelSignal): MobileBriefingItem {
  const capturedAt = s.capturedAt || new Date().toISOString();
  const dateKey = getShanghaiDateKey(new Date(capturedAt));
  const source = s.source || 'aihot';
  return {
    id: s.id,
    title: s.title || '未命名热点',
    summary: (s.summary || '').trim(),
    url: s.url || s.storyUrl || '',
    heatLabel: s.heatLabel || source || '热点',
    source,
    sourceGroup: resolveSourceGroup(source),
    sourceTier: s.score?.sourceTier || 'T2',
    originRegion: s.originRegion === 'domestic' ? 'domestic' : 'overseas',
    alphaScore: typeof s.score?.alphaScore === 'number' ? Math.round(s.score.alphaScore) : 0,
    verdict: s.score?.verdict || 'consider',
    trendBadge: s.trendBadge || 'new',
    uniqueSourceCount: s.uniqueSourceCount || 1,
    matchedThemes: Array.isArray(s.score?.matchedThemes) ? s.score.matchedThemes.slice(0, 4) : [],
    recommendedAngle: (s.recommendedAngle || '').trim(),
    capturedAt,
    dateKey,
    status: s.status || 'pending',
  };
}

const ESOTERIC_FILTER_RE = /后量子密码|密码学弱点|破解主流密码|安全评级|风险评级|未达内部目标|反垄断|监管法案|循环模型/;

function selectBalancedBriefingItems(pool: MobileBriefingItem[], maxTotal: number): MobileBriefingItem[] {
  const clean = pool.filter((s) => s.sourceGroup === 'custom' || (!ESOTERIC_FILTER_RE.test(s.title) && s.alphaScore >= 45));
  const byScore = (a: MobileBriefingItem, b: MobileBriefingItem) =>
    (b.alphaScore - a.alphaScore) || b.capturedAt.localeCompare(a.capturedAt);

  const buckets: Record<BriefingSourceGroup, MobileBriefingItem[]> = {
    custom: clean.filter((s) => s.sourceGroup === 'custom').sort(byScore),
    deepseek: clean.filter((s) => s.sourceGroup === 'deepseek').sort(byScore),
    last30days: clean.filter((s) => s.sourceGroup === 'last30days').sort(byScore),
    aihot: clean.filter((s) => s.sourceGroup === 'aihot').sort(byScore),
    community: clean.filter((s) => s.sourceGroup === 'community').sort(byScore),
  };

  // Enforce multi-source quota so AIHOT never crowds out DeepSeek Search & Last30Days!
  const quotas: Array<[BriefingSourceGroup, number]> = [
    ['custom', 6],
    ['deepseek', 7],
    ['last30days', 7],
    ['aihot', 4],
    ['community', 4],
  ];

  const picked: MobileBriefingItem[] = [];
  const seen = new Set<string>();
  for (const [grp, limit] of quotas) {
    for (const item of buckets[grp].slice(0, limit)) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      picked.push(item);
    }
  }

  // Interleave sources cleanly so user sees rich variety right from card #1 (custom -> deepseek -> last30days -> aihot -> community)
  const ordered: MobileBriefingItem[] = [];
  const byGrp: Record<BriefingSourceGroup, MobileBriefingItem[]> = { custom: [], deepseek: [], last30days: [], aihot: [], community: [] };
  for (const p of picked) byGrp[p.sourceGroup].push(p);
  ordered.push(...byGrp.custom);
  const roundOrder: BriefingSourceGroup[] = ['deepseek', 'last30days', 'aihot', 'community'];
  let added = true;
  while (added && ordered.length < maxTotal) {
    added = false;
    for (const grp of roundOrder) {
      const next = byGrp[grp].shift();
      if (next && ordered.length < maxTotal) {
        ordered.push(next);
        added = true;
      }
    }
  }
  return ordered.slice(0, maxTotal);
}

export function buildDailyBriefingSection(): MobileBriefingSection {
  const hunter = getDailyHunterState();
  const todayDateKey = getShanghaiDateKey();
  const allSignals = getIntelSignals().map(mapSignalToBriefingItem);
  const pending = allSignals.filter((s) => s.status === 'pending');
  const nowMs = Date.now();

  const recent72h = pending.filter((s) => {
    if (s.sourceGroup === 'custom' || s.sourceGroup === 'deepseek' || s.sourceGroup === 'last30days') return true;
    const t = new Date(s.capturedAt).getTime();
    return Number.isFinite(t) && (nowMs - t) <= 72 * 3600 * 1000;
  });

  const todayPool = pending.filter((s) => {
    if (s.sourceGroup === 'custom') return true;
    if (s.dateKey === todayDateKey) return true;
    const t = new Date(s.capturedAt).getTime();
    return Number.isFinite(t) && (nowMs - t) <= 36 * 3600 * 1000;
  });

  const todayItems = selectBalancedBriefingItems(todayPool.length >= 6 ? todayPool : recent72h, 20);
  const recentItems = selectBalancedBriefingItems(recent72h.length > 0 ? recent72h : pending, 28);
  const acceptedItems = allSignals
    .filter((s) => s.status === 'accepted')
    .sort((a, b) => b.capturedAt.localeCompare(a.capturedAt))
    .slice(0, 20);

  const sourceCounts: Record<BriefingSourceGroup, number> = { custom: 0, deepseek: 0, last30days: 0, aihot: 0, community: 0 };
  for (const item of todayItems) sourceCounts[item.sourceGroup] += 1;

  return {
    todayDateKey,
    lastSweepAt: hunter.lastRunAt || null,
    scheduledTime: `${String(hunter.scheduledHour ?? 7).padStart(2, '0')}:${String(hunter.scheduledMinute ?? 30).padStart(2, '0')}`,
    tracks: Array.isArray(hunter.tracks) ? hunter.tracks : [],
    sourceCounts,
    todayCount: todayItems.length,
    mustHitCount: todayItems.filter((s) => s.verdict === 'must_hit' || s.alphaScore >= 75).length,
    acceptedCount: acceptedItems.length,
    todayItems,
    recentItems,
    acceptedItems,
  };
}

export function buildMobileSnapshot(forceRebuild = false): MobileDashboardSnapshot {
  const currentDataDir = getDataDir();
  if (!forceRebuild && cachedSnapshot && cachedSnapshot.dataDir === currentDataDir && Date.now() - cachedSnapshot.builtAt < 30000) {
    return {
      ...cachedSnapshot.payload,
      sync: getSyncRuntimeMeta(),
    };
  }

  const analytics = getSavedMaitianAnalytics();
  const historyStore = getAnalyticsHistory();
  const syncMeta = getSyncRuntimeMeta();

  const posts: MobilePostCard[] = (analytics.postMetrics || []).map((m: MaitianPostMetricEntry) => {
    const plat = normalizePlatformKey(m.platform);
    const key = buildPostMetricDedupeKey(m) || `${plat}:${m.url || m.title}`;
    const hist = historyStore.posts[key] || [];
    return {
      key,
      platform: plat,
      platformName: getPlatformDisplayName(plat),
      title: m.title || `${getPlatformDisplayName(plat)}作品`,
      url: m.url || '',
      coverUrl: m.coverUrl || null,
      accountName: m.accountName || null,
      publishedAt: m.publishedAt || null,
      collectedAt: m.collectedAt,
      views: m.views ?? null,
      likes: m.likes ?? null,
      favorites: m.favorites ?? null,
      comments: m.comments ?? null,
      shares: m.shares ?? null,
      newFollowers: m.newFollowers ?? null,
      impressions: m.impressions ?? null,
      ctr: m.ctr || null,
      completionRate: m.completionRate || null,
      avgReadDuration: m.avgReadDuration || null,
      recommends: m.recommends ?? null,
      autoDiscovered: Boolean(m.autoDiscovered),
      source: m.source || 'creator_backend',
      note: m.note || null,
      delta24h: m.delta24h || null,
      historyCount: hist.length,
    };
  });

  posts.sort((a, b) => {
    const diff = parseSortableTime(b.publishedAt || b.collectedAt) - parseSortableTime(a.publishedAt || a.collectedAt);
    return diff !== 0 ? diff : (b.views || 0) - (a.views || 0);
  });

  const extraIds = [...new Set(posts.map((p) => p.platform))].filter((id) => !SYNC_PLATFORMS.includes(id as SyncPlatformId));
  const platformIds = [...SYNC_PLATFORMS, ...extraIds];

  const platforms: MobilePlatformCard[] = platformIds.map((id) => {
    const isCore = SYNC_PLATFORMS.includes(id as SyncPlatformId);
    const f = analytics.followers?.[id];
    const pState = isCore ? syncMeta.state.platformStates?.[id as SyncPlatformId] : undefined;
    const platPosts = posts.filter((p) => p.platform === id);
    return {
      id,
      name: getPlatformDisplayName(id),
      core: isCore,
      followerTotal: f?.total ?? pState?.followerTotal ?? null,
      todayNet: f?.todayNet ?? pState?.followerTodayNet ?? null,
      status: pState?.status || f?.status || (platPosts.length > 0 ? 'ok' : 'empty'),
      collectedAt: pState?.collectedAt || f?.collectedAt || null,
      postCount: platPosts.length,
      totalViews: platPosts.reduce((s, p) => s + (p.views || 0), 0),
      totalLikes: platPosts.reduce((s, p) => s + (p.likes || 0), 0),
      totalFavorites: platPosts.reduce((s, p) => s + (p.favorites || 0), 0),
      totalComments: platPosts.reduce((s, p) => s + (p.comments || 0), 0),
      totalShares: platPosts.reduce((s, p) => s + (p.shares || 0), 0),
      totalNewFollowers: platPosts.reduce((s, p) => s + (p.newFollowers || 0), 0),
      loginUrl: isCore ? SYNC_PLATFORM_META[id as SyncPlatformId].loginUrl : null,
      history: Array.isArray(f?.history) ? f.history.slice(-30) : [],
    };
  });

  const summary = {
    totalFollowers: platforms.reduce((s, p) => s + (p.followerTotal || 0), 0),
    todayNetFollowers: platforms.reduce((s, p) => s + (p.todayNet || 0), 0),
    totalPosts: posts.length,
    autoDiscoveredCount: posts.filter((p) => p.autoDiscovered).length,
    totalViews: posts.reduce((s, p) => s + (p.views || 0), 0),
    totalLikes: posts.reduce((s, p) => s + (p.likes || 0), 0),
    totalFavorites: posts.reduce((s, p) => s + (p.favorites || 0), 0),
    totalComments: posts.reduce((s, p) => s + (p.comments || 0), 0),
    totalShares: posts.reduce((s, p) => s + (p.shares || 0), 0),
    totalNewFollowersFromPosts: posts.reduce((s, p) => s + (p.newFollowers || 0), 0),
    delta24h: {
      views: posts.reduce((s, p) => s + Math.max(0, p.delta24h?.views || 0), 0),
      likes: posts.reduce((s, p) => s + Math.max(0, p.delta24h?.likes || 0), 0),
      favorites: posts.reduce((s, p) => s + Math.max(0, p.delta24h?.favorites || 0), 0),
      newFollowers: posts.reduce((s, p) => s + Math.max(0, p.delta24h?.newFollowers || 0), 0),
    },
  };

  const payload: MobileDashboardSnapshot = {
    generatedAt: new Date().toISOString(),
    updatedAt: analytics.updatedAt,
    summary,
    platforms,
    posts,
    briefing: buildDailyBriefingSection(),
    sync: syncMeta,
  };
  cachedSnapshot = { dataDir: currentDataDir, builtAt: Date.now(), payload };
  return payload;
}

export function getMobilePostDetail(postKey: string): { post: MobilePostCard; history: PostHistoryPoint[] } | null {
  const snap = buildMobileSnapshot();
  const post = snap.posts.find((p) => p.key === postKey);
  if (!post) return null;
  return { post, history: getPostHistory(postKey) };
}

export function createMobileGatewayApp(): Express {
  const mobileApp = express();
  mobileApp.use(express.json({ limit: '1mb' }));

  // 1. Strict Private LAN / Tailscale / Loopback IP Allowlist
  mobileApp.use((req, res, next) => {
    const ip = req.socket?.remoteAddress || '';
    if (!isPrivateLanOrTailscaleIp(ip)) {
      return res.status(403).json({ error: 'Forbidden: mobile gateway accepts only local LAN or Tailscale connections' });
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  // 2. Public health check & PWA manifest
  mobileApp.get('/api/mobile/ping', (_req, res) => {
    res.json({ ok: true, mode: 'lan_tailscale_mobile_gateway', time: new Date().toISOString(), isSyncing: isSyncRunning() });
  });

  // 3. Key-authenticated Mobile APIs (<2ms RAM cache reads, supports 1-year Cookie OR x-mobile-key OR ?key=)
  const readLocalCookie = (req: Request, name: string): string => {
    const raw = req.headers.cookie || '';
    for (const part of raw.split(';')) {
      const idx = part.indexOf('=');
      if (idx < 0) continue;
      if (part.slice(0, idx).trim() === name) {
        try { return decodeURIComponent(part.slice(idx + 1).trim()); } catch { return part.slice(idx + 1).trim(); }
      }
    }
    return '';
  };

  const setLocalAuthCookie = (res: Response, key: string) => {
    res.setHeader('Set-Cookie', `wb_mobile_key=${encodeURIComponent(key)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000`);
  };

  const requireMobileAuth = (req: Request, res: Response, next: express.NextFunction) => {
    const candidate =
      (req.headers['x-mobile-key'] as string)
      || (req.headers['authorization'] as string)
      || (typeof req.query.key === 'string' ? req.query.key : '')
      || readLocalCookie(req, 'wb_mobile_key');
    if (!isValidMobileKey(candidate)) {
      return res.status(401).json({ error: '需要有效的手机端访问口令，请重新扫描电脑端工作台二维码' });
    }
    if (readLocalCookie(req, 'wb_mobile_key') !== candidate) {
      setLocalAuthCookie(res, candidate.startsWith('Bearer ') ? candidate.slice(7).trim() : candidate.trim());
    }
    next();
  };

  mobileApp.get('/api/mobile/snapshot', requireMobileAuth, (_req, res) => {
    const t0 = performance.now();
    const snapshot = buildMobileSnapshot();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Snapshot-Ms', (performance.now() - t0).toFixed(2));
    res.json(snapshot);
  });

  mobileApp.get('/api/mobile/post', requireMobileAuth, (req, res) => {
    const key = typeof req.query.key_id === 'string' ? req.query.key_id : (typeof req.query.postKey === 'string' ? req.query.postKey : '');
    if (!key) return res.status(400).json({ error: '缺少作品标识 postKey' });
    const detail = getMobilePostDetail(key);
    if (!detail) return res.status(404).json({ error: '未找到该作品记录' });
    res.json(detail);
  });

  mobileApp.get('/api/mobile/sync/status', requireMobileAuth, async (_req, res) => {
    const state = getPlatformSyncState();
    const cdpRunning = Boolean(await probeCdpVersion(state.cdpPort, 800));
    res.json({ ...getSyncRuntimeMeta(), cdpRunning });
  });

  mobileApp.post('/api/mobile/sync', requireMobileAuth, async (req, res) => {
    const platforms = Array.isArray(req.body?.platforms)
      ? req.body.platforms.filter((p: unknown): p is SyncPlatformId => typeof p === 'string' && SYNC_PLATFORMS.includes(p as SyncPlatformId))
      : undefined;
    const forceRefresh = Boolean(req.body?.forceRefresh);
    if (isSyncRunning()) {
      return res.status(202).json({ accepted: true, alreadyRunning: true, message: '后台正在同步中，请稍候片刻', ...getSyncRuntimeMeta() });
    }
    // Kick off async or await if requested
    if (req.body?.wait === false) {
      runFivePlatformAutoSync({ platforms, trigger: 'mobile', forceRefresh }).catch(() => {});
      return res.status(202).json({ accepted: true, started: true, message: '已触发 5 平台并发查新与数据同步', ...getSyncRuntimeMeta() });
    }
    const result = await runFivePlatformAutoSync({ platforms, trigger: 'mobile', forceRefresh });
    res.json({ ...result, snapshot: buildMobileSnapshot(true) });
  });

  mobileApp.post('/api/mobile/intel/custom', requireMobileAuth, async (req, res) => {
    const input = typeof req.body?.input === 'string' ? req.body.input.trim() : '';
    if (!input) return res.status(400).json({ error: '请输入想看的话题或粘贴链接' });
    try {
      const result = await shareOrSearchCustomInterest(input);
      invalidateMobileSnapshotCache();
      pushSnapshotToCloudflare().catch(() => {});
      res.json({ success: true, ...result, snapshot: buildMobileSnapshot(true) });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || '处理自定义话题/链接失败' });
    }
  });

  mobileApp.post('/api/mobile/intel/:id/triage', requireMobileAuth, (req, res) => {
    const decision = req.body?.decision;
    if (decision !== 'accept' && decision !== 'reject') {
      return res.status(400).json({ error: 'decision 必须为 accept 或 reject' });
    }
    try {
      const signalId = String(req.params.id || '');
      const result = updateIntelSignalStatus(signalId, decision);
      recordTriageFeedback({
        title: result.signal.title,
        summary: result.signal.summary,
        source: result.signal.source,
        overseasMomentum: result.signal.overseasMomentum,
        domesticCount: result.signal.domesticSupplyCount,
        matchedThemes: result.signal.score.matchedThemes,
        decision,
      });
      invalidateMobileSnapshotCache();
      pushSnapshotToCloudflare().catch(() => {});
      res.json({ success: true, decision, signalId: req.params.id, snapshot: buildMobileSnapshot(true) });
    } catch (err: any) {
      res.status(404).json({ error: err?.message || '未找到该热点信号' });
    }
  });

  mobileApp.post('/api/mobile/sync/config', requireMobileAuth, (req, res) => {
    const { enabled, intervalMinutes, dailySweepHour, dailySweepMinute, platforms, autoLaunchChrome } = req.body || {};
    const next = savePlatformSyncState({
      ...(enabled !== undefined ? { enabled: Boolean(enabled) } : {}),
      ...(intervalMinutes !== undefined ? { intervalMinutes: Number(intervalMinutes) } : {}),
      ...(dailySweepHour !== undefined ? { dailySweepHour: Number(dailySweepHour) } : {}),
      ...(dailySweepMinute !== undefined ? { dailySweepMinute: Number(dailySweepMinute) } : {}),
      ...(Array.isArray(platforms) ? { platforms } : {}),
      ...(autoLaunchChrome !== undefined ? { autoLaunchChrome: Boolean(autoLaunchChrome) } : {}),
    });
    res.json({ success: true, state: next });
  });

  // 4. Static PWA Serving from built dist/ (super fast, zero Vite overhead on phone)
  const distDir = path.resolve(process.cwd(), 'dist');
  const publicDir = path.resolve(process.cwd(), 'public');
  if (fs.existsSync(publicDir)) {
    mobileApp.use(express.static(publicDir, { maxAge: '1d' }));
  }
  if (fs.existsSync(distDir)) {
    mobileApp.use('/assets', express.static(path.join(distDir, 'assets'), { maxAge: '7d', immutable: true }));
    mobileApp.use(express.static(distDir, { index: false }));
  }

  const sendMobileHtml = (req: Request, res: Response) => {
    const urlKey = typeof req.query.key === 'string' ? req.query.key.trim() : '';
    if (urlKey && isValidMobileKey(urlKey)) {
      setLocalAuthCookie(res, urlKey);
      return res.redirect(302, '/m');
    }
    const indexPath = path.join(distDir, 'index.html');
    if (fs.existsSync(indexPath)) {
      res.setHeader('Cache-Control', 'no-cache');
      return res.sendFile(indexPath);
    }
    res.status(503).send('<h1>手机工作台尚未构建</h1><p>请在电脑端工作台目录运行 <code>npm run build</code> 后刷新。</p>');
  };

  mobileApp.get('/', (_req, res) => res.redirect('/m'));
  mobileApp.get('/m', sendMobileHtml);
  mobileApp.get('/m/*', sendMobileHtml);

  return mobileApp;
}

export function startMobileGatewayServer(): http.Server | null {
  if (gatewayServer) return gatewayServer;
  if (process.env.DISABLE_MOBILE_GATEWAY === 'true') return null;

  const cfg = getMobileGatewayState();
  const mobileApp = createMobileGatewayApp();
  activeGatewayPort = cfg.port;

  const srv = mobileApp.listen(cfg.port, '0.0.0.0', () => {
    const ep = getNetworkEndpoints(cfg.port);
    const urls = [...ep.tailscaleUrls, ...ep.lanUrls];
    console.log(`📱 手机端数据看板网关已启动 (仅局域网/Tailscale): ${urls[0] || ep.localUrl}`);
  });
  srv.on('error', (err: any) => {
    console.warn(`⚠️ 手机端数据看板网关未能绑定端口 ${cfg.port}: ${err?.message || err}`);
  });
  gatewayServer = srv;
  return srv;
}

export function getDesktopMobileGatewayInfo() {
  const cfg = getMobileGatewayState();
  const endpoints = getNetworkEndpoints(cfg.port);
  return {
    running: Boolean(gatewayServer?.listening),
    port: endpoints.port,
    accessKey: cfg.accessKey,
    rotatedAt: cfg.rotatedAt || null,
    cloudConfigured: Boolean(cfg.cloudUrl && cfg.pushSecret),
    cloudUrl: cfg.cloudUrl || null,
    lastCloudPushAt: cfg.lastCloudPushAt || null,
    lastCloudPushStatus: cfg.lastCloudPushStatus || null,
    endpoints,
    sync: getSyncRuntimeMeta(),
  };
}
