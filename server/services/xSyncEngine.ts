import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { performance } from 'perf_hooks';
import {
  db,
  getShanghaiDateKey,
  PublishRecord,
  readJsonFile,
  VariantFormat,
  writeJsonFile,
} from '../db.js';
import { extractClusterTokens, tokenJaccard } from './intelEngine.js';
import { checkCopywriting } from './copywritingGuard.js';
import { proposeLongFormVoiceExemplar } from './evolveEngine.js';

const execFileAsync = promisify(execFile);

export type XSyncChannel = 'grok_cli' | 'maitian_chrome';

export interface ExternalXTweet {
  id: string;
  url: string;
  created_at: string;
  text: string;
  format?: 'short_post' | 'long_post' | 'quote' | 'repost' | 'thread';
  is_reply?: boolean;
}

export interface XSyncConfigState {
  xHandle: string;
  preferredChannel: XSyncChannel;
  nightlyAutoEnabled: boolean;
  nightlyHour: number;
  nightlyMinute: number;
  feedWriteLikeMe: boolean;
  lastSyncDate?: string;
  lastSyncAt?: string;
  lastChannel?: XSyncChannel;
  lastResultSummary?: string;
  syncedTweetIds: string[];
}

export interface XSyncResult {
  success: boolean;
  channel: XSyncChannel;
  xHandle: string;
  durationMs: number;
  fetchedCount: number;
  newlyRecorded: number;
  matchedExistingDrafts: number;
  skippedDuplicates: number;
  todayCountAfterSync: number;
  exemplarProposalsCreated: number;
  tweets: ExternalXTweet[];
  message: string;
}

const STATE_FILE = 'x_sync_state.json';
const DEFAULT_STATE: XSyncConfigState = {
  xHandle: '',
  preferredChannel: 'grok_cli',
  nightlyAutoEnabled: false,
  nightlyHour: 23,
  nightlyMinute: 0,
  feedWriteLikeMe: true,
  syncedTweetIds: [],
};

export function normalizeXHandle(raw?: string): string {
  return (raw || '').trim().replace(/^@+/, '').replace(/^https?:\/\/(?:x|twitter)\.com\//i, '').split(/[/?#]/)[0].replace(/[^a-zA-Z0-9_]/g, '');
}

export function extractTweetIdFromUrl(url?: string): string | null {
  if (!url) return null;
  const m = String(url).match(/\/status\/(\d{10,25})/);
  return m?.[1] || null;
}

/**
 * Only structured, multi-paragraph long-form original posts (>= 160 non-URL chars, >= 2 paragraphs)
 * should auto-propose into `write-like-me`. Short casual tweets are excluded to prevent voice dilution.
 */
export function isHighValueVoiceExemplar(text: string, format?: string): boolean {
  if (!text || format === 'repost') return false;
  const cleaned = text.replace(/https?:\/\/\S+/g, '').trim();
  if (cleaned.length < 160) return false;
  const paragraphs = cleaned.split(/\n+/).map(p => p.trim()).filter(p => p.length >= 12);
  return paragraphs.length >= 2;
}

export function getXSyncState(): XSyncConfigState {
  return { ...DEFAULT_STATE, ...readJsonFile<Partial<XSyncConfigState>>(STATE_FILE, DEFAULT_STATE) };
}

export function saveXSyncState(updates: Partial<XSyncConfigState>): XSyncConfigState {
  const cur = getXSyncState();
  const next: XSyncConfigState = {
    ...cur,
    ...updates,
    xHandle: updates.xHandle !== undefined ? normalizeXHandle(updates.xHandle) : cur.xHandle,
    nightlyHour: updates.nightlyHour !== undefined ? Math.max(0, Math.min(23, Math.trunc(Number(updates.nightlyHour) || 23))) : cur.nightlyHour,
    nightlyMinute: updates.nightlyMinute !== undefined ? Math.max(0, Math.min(59, Math.trunc(Number(updates.nightlyMinute) || 0))) : cur.nightlyMinute,
    syncedTweetIds: Array.isArray(updates.syncedTweetIds) ? updates.syncedTweetIds.slice(-1000) : cur.syncedTweetIds,
  };
  writeJsonFile(STATE_FILE, next);
  return next;
}

function findGrokBinary(): string | null {
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const candidates = [
    process.env.GROK_BIN,
    path.join(os.homedir(), '.npm-global', 'bin', 'grok'),
    '/usr/local/bin/grok',
    '/opt/homebrew/bin/grok',
    ...pathDirs.map(d => path.join(d, 'grok')),
  ].filter(Boolean) as string[];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

export function getXSyncStatus() {
  const grokCliPath = findGrokBinary();
  return { ...getXSyncState(), grokCliAvailable: Boolean(grokCliPath), grokCliPath };
}

/**
 * Parse a JSON array of ExternalXTweet objects cleanly from Grok CLI output.
 */
export function parseExternalTweetsFromText(rawOutput: string, fallbackHandle: string, options?: { includeReplies?: boolean }): ExternalXTweet[] {
  let payloadText = rawOutput || '';
  try {
    const outer = JSON.parse(rawOutput);
    if (typeof outer?.result === 'string') payloadText = outer.result;
    else if (typeof outer?.text === 'string') payloadText = outer.text;
    else if (Array.isArray(outer)) return normalizeTweetRows(outer, fallbackHandle, options);
  } catch {}

  const arrMatch = payloadText.match(/\[[\s\S]*\]/);
  if (!arrMatch) return [];
  try {
    const parsed = JSON.parse(arrMatch[0]);
    if (Array.isArray(parsed)) return normalizeTweetRows(parsed, fallbackHandle, options);
  } catch {}
  return [];
}

function normalizeTweetRows(rows: any[], fallbackHandle: string, options?: { includeReplies?: boolean }): ExternalXTweet[] {
  const includeReplies = Boolean(options?.includeReplies);
  const seen = new Set<string>();
  const out: ExternalXTweet[] = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const rawUrl = String(r.url || '').trim();
    const id = String(r.id || extractTweetIdFromUrl(rawUrl) || '').replace(/\D/g, '');
    if (!id || id.length < 10 || seen.has(id)) continue;
    const text = String(r.text || '').trim();
    if (!text) continue;
    const isReply = Boolean(r.is_reply) || /^@[a-zA-Z0-9_]+/.test(text);
    if (!includeReplies && isReply) continue;
    seen.add(id);
    const createdAt = r.created_at && !Number.isNaN(new Date(r.created_at).getTime())
      ? new Date(r.created_at).toISOString()
      : new Date().toISOString();
    const url = rawUrl && /\/status\/\d+/.test(rawUrl) ? rawUrl : `https://x.com/${fallbackHandle || 'i'}/status/${id}`;
    const rawFmt = String(r.format || '').toLowerCase();
    const format: ExternalXTweet['format'] =
      rawFmt === 'quote' || rawFmt === 'repost' || rawFmt === 'thread' || rawFmt === 'long_post'
        ? (rawFmt as any)
        : text.startsWith('RT @')
        ? 'repost'
        : text.length > 280
        ? 'long_post'
        : 'short_post';
    out.push({ id, url, created_at: createdAt, text, format, is_reply: isReply });
  }
  return out;
}

/**
 * Channel 1 (Default · Zero Ban Risk · Uses existing Grok Build CLI quota):
 * Runs headless `grok -p` in an isolated temp dir with low reasoning effort to fetch recent posts from @handle.
 */
async function fetchTweetsViaGrokCli(handle: string, days = 2): Promise<ExternalXTweet[]> {
  const grokBin = findGrokBinary();
  if (!grokBin) throw new Error('未检测到本机 grok CLI（Grok Build），请确认已安装并登录');

  const sinceDate = new Date(Date.now() - Math.max(1, days) * 86400e3).toISOString().slice(0, 10);
  const prompt = [
    `Use your built-in X search tool to find ORIGINAL standalone posts and quote tweets authored by @${handle} since ${sinceDate}.`,
    `Use query: from:${handle} -filter:replies -filter:retweets (up to 25 posts, sorted by recency).`,
    `STRICT EXCLUSION: Do NOT include replies/comments to other users, do NOT include @bot command mentions, and do NOT include pure retweets.`,
    `Return ONLY a raw JSON array (no markdown fences, no commentary) where each item has exact keys: id (string), url (string), created_at (ISO-8601 UTC string), text (full post text string), format ("short_post" | "long_post" | "quote"), is_reply (boolean, must be false).`,
    `If no standalone posts were found, return [].`,
  ].join(' ');

  const { stdout } = await execFileAsync(
    grokBin,
    ['-p', prompt, '--output-format', 'json', '--reasoning-effort', 'low', '--no-memory', '--no-plan', '--no-subagents', '--max-turns', '4'],
    { cwd: os.tmpdir(), timeout: 90000, maxBuffer: 4 * 1024 * 1024 }
  );
  return parseExternalTweetsFromText(stdout, handle, { includeReplies: false });
}

/**
 * Channel 2 (Optional Manual Fallback · Uses Maitian Dedicated Chrome on loopback CDP 9333):
 * Single read-only visit to user's own profile page. Never called on a high-frequency timer!
 */
async function fetchTweetsViaMaitianChrome(handleInput?: string, cdpPort = 9333): Promise<{ handle: string; tweets: ExternalXTweet[] }> {
  const { getMaitianRuntimeStatus } = await import('./maitianRunner.js');
  const status = await getMaitianRuntimeStatus(cdpPort);
  if (!status.cdpRunning) {
    throw new Error('麦田专用 Chrome 未启动（请先在麦田页点启动，或改用零封号风险的 Grok Build CLI 通道）');
  }

  // Use loopback CDP /json/list + WebSocket to read visible tweets on user's profile
  const res = await fetch(`http://127.0.0.1:${cdpPort}/json/new?${encodeURIComponent(handleInput ? `https://x.com/${handleInput}` : 'https://x.com/home')}`, { method: 'PUT', signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`CDP 打开标签页失败 (${res.status})`);
  const tab = (await res.json()) as { id: string; webSocketDebuggerUrl?: string };
  if (!tab?.webSocketDebuggerUrl) throw new Error('无法获取 CDP WebSocket 地址');

  const closeTab = () => fetch(`http://127.0.0.1:${cdpPort}/json/close/${tab.id}`, { signal: AbortSignal.timeout(2000) }).catch(() => {});

  const evalInTab = (wsUrl: string, expr: string): Promise<any> =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => { try { ws.close(); } catch {} reject(new Error('CDP evaluate timeout')); }, 10000);
      ws.addEventListener('open', () => {
        ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: true } }));
      });
      ws.addEventListener('message', (ev: any) => {
        try {
          const msg = JSON.parse(String(ev.data));
          if (msg.id === 1) {
            clearTimeout(timer);
            try { ws.close(); } catch {}
            resolve(msg.result?.result?.value);
          }
        } catch {}
      });
      ws.addEventListener('error', (err) => { clearTimeout(timer); reject(err); });
    });

  try {
    await new Promise(r => setTimeout(r, 4000));
    let resolvedHandle = normalizeXHandle(handleInput);
    if (!resolvedHandle) {
      const href = await evalInTab(tab.webSocketDebuggerUrl, `(document.querySelector('a[data-testid="AppTabBar_Profile_Link"]') || {}).href || ''`);
      resolvedHandle = normalizeXHandle(href);
      if (!resolvedHandle) throw new Error('专用 Chrome 中未检测到 X 登录态，请先登录 X');
      await evalInTab(tab.webSocketDebuggerUrl, `location.href = ${JSON.stringify(`https://x.com/${resolvedHandle}`)}; true`);
      await new Promise(r => setTimeout(r, 4000));
    }

    const rawRows = await evalInTab(
      tab.webSocketDebuggerUrl,
      `Array.from(document.querySelectorAll('article[data-testid="tweet"]')).slice(0, 20).map(art => {
        const link = Array.from(art.querySelectorAll('a[href*="/status/"]')).find(a => /\\/status\\/\\d+$/.test(a.getAttribute('href') || ''));
        const timeEl = art.querySelector('time[datetime]');
        const textEl = art.querySelector('[data-testid="tweetText"]');
        const isRepost = /reposted|转帖|转发了/i.test((art.querySelector('[data-testid="socialContext"]')?.textContent || ''));
        return {
          url: link ? ('https://x.com' + link.getAttribute('href')) : '',
          created_at: timeEl ? timeEl.getAttribute('datetime') : '',
          text: textEl ? textEl.innerText.trim() : '',
          format: isRepost ? 'repost' : 'short_post'
        };
      }).filter(x => x.url && x.text)`
    );
    return { handle: resolvedHandle, tweets: normalizeTweetRows(Array.isArray(rawRows) ? rawRows : [], resolvedHandle) };
  } finally {
    await closeTab();
  }
}

/**
 * Pure, idempotent ingestion engine: reconciles fetched external X tweets with existing workbench drafts & PublishRecords.
 * Guarantees:
 *   1. Same tweetId is NEVER double-counted in PublishRecords across repeated syncs.
 *   2. If an unpublished workbench X draft matches by text similarity, flips it to `published` & backfills URL.
 *   3. Otherwise creates an `external_sync` project + PublishRecord with the tweet's REAL `created_at` timestamp.
 */
export async function reconcileExternalXTweets(
  tweets: ExternalXTweet[],
  options: { xHandle: string; channel: XSyncChannel; feedWriteLikeMe?: boolean }
): Promise<Omit<XSyncResult, 'durationMs'>> {
  const existingRecords = [...db.getPublishRecords()];
  const existingTweetIds = new Set<string>();
  const existingUrls = new Set<string>();
  for (const r of existingRecords) {
    if (r.externalUrl) {
      existingUrls.add(r.externalUrl.trim());
      const tid = extractTweetIdFromUrl(r.externalUrl);
      if (tid) existingTweetIds.add(tid);
    }
  }

  const projects = db.getProjects();
  const unpublishedXDrafts: Array<{ projectId: string; variantId: string; content: string; format: VariantFormat; tokens: Set<string> }> = [];
  for (const p of projects) {
    for (const v of p.variants || []) {
      if (v.platform === 'x' && v.status !== 'published' && v.content?.trim()) {
        unpublishedXDrafts.push({
          projectId: p.id, variantId: v.id, content: v.content.trim(), format: v.format,
          tokens: extractClusterTokens(v.content),
        });
      }
    }
  }

  let newlyRecorded = 0;
  let matchedExistingDrafts = 0;
  let skippedDuplicates = 0;
  let exemplarProposalsCreated = 0;
  const newRecords: PublishRecord[] = [];
  const state = getXSyncState();
  const syncedSet = new Set(state.syncedTweetIds || []);

  for (const tw of tweets) {
    if (existingTweetIds.has(tw.id) || existingUrls.has(tw.url) || syncedSet.has(tw.id)) {
      skippedDuplicates++;
      continue;
    }

    // Check if it matches an existing unpublished workbench X draft!
    const twTokens = extractClusterTokens(tw.text);
    const matchIdx = unpublishedXDrafts.findIndex(d => {
      const a = d.content.slice(0, 40).replace(/\s+/g, '');
      const b = tw.text.slice(0, 40).replace(/\s+/g, '');
      return (a.length >= 12 && b.startsWith(a.slice(0, 18))) || tokenJaccard(d.tokens, twTokens) >= 0.55;
    });
    const match = matchIdx >= 0 ? unpublishedXDrafts.splice(matchIdx, 1)[0] : undefined;

    const pubTime = tw.created_at || new Date().toISOString();
    const pubDateKey = getShanghaiDateKey(new Date(pubTime));
    const fmt: VariantFormat = tw.format === 'long_post' || tw.format === 'quote' || tw.format === 'repost' || tw.format === 'thread'
      ? tw.format
      : 'short_post';

    if (match) {
      db.updateVariant(match.projectId, match.variantId, { status: 'published', publishedAt: pubTime, plannedPublishDate: pubDateKey });
      newRecords.push({
        id: `pub_xsync_${tw.id.slice(-8)}`,
        projectId: match.projectId,
        variantId: match.variantId,
        platform: 'x',
        format: match.format,
        title: tw.text.slice(0, 42),
        publishedAt: pubTime,
        confirmedBy: 'user',
        externalUrl: tw.url,
      });
      matchedExistingDrafts++;
    } else {
      const title = `[站外X] ${tw.text.split('\n')[0].slice(0, 36)}`;
      const proj = db.addProject({
        title,
        masterContent: tw.text,
        sources: [{ id: `src_x_${tw.id.slice(-6)}`, url: tw.url, author: `@${options.xHandle}`, text: tw.text, capturedAt: pubTime }],
      });
      const variant = db.addVariant(proj.id, {
        platform: 'x',
        format: fmt,
        title,
        candidateTitles: [title],
        content: tw.text,
        tags: ['站外X自动同步'],
        covers: [],
        plannedPublishDate: pubDateKey,
        status: 'published',
        publishedAt: pubTime,
      });
      newRecords.push({
        id: `pub_xsync_${tw.id.slice(-8)}`,
        projectId: proj.id,
        variantId: variant.id,
        platform: 'x',
        format: fmt,
        title,
        publishedAt: pubTime,
        confirmedBy: 'user',
        externalUrl: tw.url,
      });
      newlyRecorded++;

      // Compounding Bonus: ONLY high-value multi-paragraph long-form originals auto-propose into write-like-me!
      if (options.feedWriteLikeMe && isHighValueVoiceExemplar(tw.text, fmt)) {
        const chk = await checkCopywriting(tw.text, { platform: 'x', format: 'long_post' });
        if (chk.passedBlacklist && chk.aiScore <= 35) {
          const prop = proposeLongFormVoiceExemplar({
            text: tw.text,
            platform: 'x',
            hookType: fmt === 'long_post' ? 'long_form_x' : 'structured_x',
            sourceUrl: tw.url,
            aiScore: chk.aiScore,
          });
          if (prop) exemplarProposalsCreated += 1;
        }
      }
    }

    existingTweetIds.add(tw.id);
    existingUrls.add(tw.url);
    syncedSet.add(tw.id);
  }

  if (newRecords.length > 0) {
    writeJsonFile('publish_records.json', [...newRecords, ...existingRecords]);
  }

  const todayStats = db.getDashboardPublishStats();
  const todayCountAfterSync = todayStats.platformBreakdown.x.published;
  const message = `同步完成（${options.channel === 'grok_cli' ? 'Grok Build 零封号通道' : '麦田 Chrome 只读通道'}）：拉取 ${tweets.length} 条，新补录站外推文 ${newlyRecorded} 条，自动匹配回填草稿 ${matchedExistingDrafts} 条，跳过已同步 ${skippedDuplicates} 条；今日 X KPI 已更新为 ${todayCountAfterSync}/${todayStats.platformBreakdown.x.target}`;

  saveXSyncState({
    xHandle: options.xHandle,
    lastSyncDate: getShanghaiDateKey(),
    lastSyncAt: new Date().toISOString(),
    lastChannel: options.channel,
    lastResultSummary: message,
    syncedTweetIds: Array.from(syncedSet),
  });

  return {
    success: true,
    channel: options.channel,
    xHandle: options.xHandle,
    fetchedCount: tweets.length,
    newlyRecorded,
    matchedExistingDrafts,
    skippedDuplicates,
    todayCountAfterSync,
    exemplarProposalsCreated,
    tweets,
    message,
  };
}

export async function syncExternalXPosts(options?: {
  xHandle?: string;
  channel?: XSyncChannel;
  days?: number;
  feedWriteLikeMe?: boolean;
  cdpPort?: number;
}): Promise<XSyncResult> {
  const t0 = performance.now();
  const state = getXSyncState();
  const channel: XSyncChannel = options?.channel || state.preferredChannel || 'grok_cli';
  let xHandle = normalizeXHandle(options?.xHandle || state.xHandle);
  let tweets: ExternalXTweet[] = [];

  if (channel === 'grok_cli') {
    if (!xHandle) throw new Error('请先填写你的 X 用户名（@handle，例如 yourname），之后会永久记住');
    tweets = await fetchTweetsViaGrokCli(xHandle, options?.days ?? 2);
  } else {
    const chromeRes = await fetchTweetsViaMaitianChrome(xHandle || undefined, options?.cdpPort ?? 9333);
    xHandle = chromeRes.handle;
    tweets = chromeRes.tweets;
  }

  const reconciled = await reconcileExternalXTweets(tweets, {
    xHandle,
    channel,
    feedWriteLikeMe: options?.feedWriteLikeMe ?? state.feedWriteLikeMe,
  });
  return { ...reconciled, durationMs: +(performance.now() - t0).toFixed(1) };
}

let nightlySyncRunning = false;

/**
 * Safe nightly auto-sync (ONLY runs on zero-ban `grok_cli` channel — NEVER runs CDP polling automatically!).
 */
export async function checkNightlyXSyncTick(): Promise<void> {
  if (nightlySyncRunning) return;
  const state = getXSyncState();
  if (!state.nightlyAutoEnabled || !state.xHandle) return;

  const now = new Date();
  const today = getShanghaiDateKey(now);
  if (state.lastSyncDate === today) return;

  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(now);
  const curH = Number(parts.find(p => p.type === 'hour')?.value || 0);
  const curM = Number(parts.find(p => p.type === 'minute')?.value || 0);
  if (curH * 60 + curM < state.nightlyHour * 60 + state.nightlyMinute) return;

  nightlySyncRunning = true;
  try {
    console.log(`[XSync] Running nightly Grok Build CLI sync for @${state.xHandle}...`);
    const res = await syncExternalXPosts({ xHandle: state.xHandle, channel: 'grok_cli', days: 2 });
    console.log(`[XSync] ${res.message}`);
  } catch (err) {
    console.error('[XSync] Nightly sync failed:', err);
  } finally {
    nightlySyncRunning = false;
  }
}
