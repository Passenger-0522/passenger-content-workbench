import fs from 'fs';
import path from 'path';
import { db, getShanghaiDateKey } from '../db.js';

export interface TrendingItem {
  id: string; keyword: string; hotScore: number | string;
  platform: 'douyin' | 'xiaohongshu' | 'weibo' | 'tiktok' | 'x';
  category: string; url?: string; author?: string; contentTime?: string; capturedAt?: string; desc?: string;
}

export interface SearchTrace {
  query?: string; platform: string; requestedAt: string; statusCode: number;
  coverage: string; error?: string; endpoint?: string;
}

export interface SchedulerState {
  enabled: boolean; scheduledHour: number; scheduledMinute: number;
  keywords?: string[]; platforms?: Array<'x' | 'douyin' | 'xiaohongshu'>;
  missedRunPolicy?: 'catch_up' | 'skip'; maxDailyRequests?: number;
  lastRunDate?: string; lastRunAt?: string;
  lastStatus: 'success' | 'partial' | 'error' | 'unconfigured' | 'idle' | 'skipped' | 'exhausted';
  history: Array<{ dateKey: string; executedAt: string; status: string; itemsCount: number; error?: string }>;
}

const DEFAULT_SCHEDULER: SchedulerState = {
  enabled: true, scheduledHour: 9, scheduledMinute: 30,
  keywords: ['AI', '效率工具', '个人IP'], platforms: ['x', 'douyin'],
  missedRunPolicy: 'catch_up', lastStatus: 'idle', history: [],
};

const dataFile = (name: string) => path.join(db.getDataDir(), name);
const readJson = <T>(name: string, fallback: T): T => {
  try { const f = dataFile(name); if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf-8')); } catch {}
  return fallback;
};
const writeJson = (name: string, val: unknown, label: string) => {
  try { fs.writeFileSync(dataFile(name), JSON.stringify(val, null, 2), 'utf-8'); } catch (e) { console.error(`Failed to save ${label}:`, e); }
};

export const getSearchTraces = (): SearchTrace[] => readJson<SearchTrace[]>('search_history.json', []);
export const saveSearchTrace = (trace: SearchTrace): void => writeJson('search_history.json', [trace, ...getSearchTraces()].slice(0, 50), 'search trace');
export const getSchedulerState = (): SchedulerState => readJson<SchedulerState>('scheduler_state.json', { ...DEFAULT_SCHEDULER, history: [] });
export const saveSchedulerState = (state: SchedulerState): void => writeJson('scheduler_state.json', state, 'scheduler state');

function buildTikHubRequest(baseUrl: string, platform: TrendingItem['platform'], term: string) {
  const q = encodeURIComponent(term);
  const getRoutes: Partial<Record<TrendingItem['platform'], string>> = {
    x: `/api/v1/twitter/web/fetch_search_timeline?keyword=${q}`,
    xiaohongshu: `/api/v1/xiaohongshu/app_v2/search_notes?keyword=${q}`,
    tiktok: `/api/v1/tiktok/app/v3/fetch_general_search_result?keyword=${q}`,
  };
  if (getRoutes[platform]) return { endpoint: `${baseUrl}${getRoutes[platform]}`, method: 'GET' };
  return {
    endpoint: `${baseUrl}/api/v1/douyin/search/fetch_general_search_v1`,
    method: 'POST',
    body: JSON.stringify({ keyword: term, cursor: 0, count: 10 }),
  };
}

function parsePlatformItems(platform: TrendingItem['platform'], json: any, now: string): TrendingItem[] {
  if (platform === 'x') {
    const list = json?.data?.timeline || json?.data?.tweets || json?.data?.data || [];
    return Array.isArray(list) ? list.map((tw: any, i: number) => {
      const text = tw.full_text || tw.text || tw.legacy?.full_text || `推文 ${i + 1}`;
      const id = tw.id_str || tw.id;
      return {
        id: `tikhub-x-${i}-${Date.now()}`, keyword: text.slice(0, 30), desc: text, platform: 'x', category: 'X 动态',
        hotScore: tw.favorite_count || tw.legacy?.favorite_count || '精选',
        url: id ? `https://x.com/i/status/${id}` : undefined,
        author: tw.user?.name || tw.legacy?.user?.name || 'X 用户',
        contentTime: tw.created_at || tw.legacy?.created_at || undefined, capturedAt: now,
      };
    }) : [];
  }
  if (platform === 'douyin') {
    const list = json?.data?.aweme_list || json?.data?.data || json?.data?.word_list || [];
    return Array.isArray(list) ? list.map((item: any, i: number) => {
      const aw = item.aweme_info || item;
      const text = aw.desc || aw.word || item.title || `抖音搜索结果 ${i + 1}`;
      return {
        id: `tikhub-dy-${i}-${Date.now()}`, keyword: text.slice(0, 30), desc: text, platform: 'douyin', category: '综合热搜',
        hotScore: aw.statistics?.digg_count || aw.hot_value || '热门',
        url: aw.share_url || (aw.aweme_id ? `https://www.douyin.com/video/${aw.aweme_id}` : undefined),
        author: aw.author?.nickname || aw.author_user_id || '抖音创作者',
        contentTime: aw.create_time ? new Date(aw.create_time * 1000).toISOString() : undefined, capturedAt: now,
      };
    }) : [];
  }
  return [];
}

/** Fetch live trends via verified TikHub routes. Reports `unconfigured` (never fake mock data) when key is absent. */
export async function fetchTikHubTrends(
  platform: TrendingItem['platform'] = 'douyin',
  query?: string
): Promise<{ configured: boolean; status: 'unconfigured' | 'live_tikhub' | 'error'; message?: string; data: TrendingItem[]; trace?: SearchTrace }> {
  const settings = db.getSettings();
  const apiKey = settings.tikhubApiKey;
  const baseUrl = (settings.tikhubBaseUrl || 'https://api.tikhub.io').replace(/\/+$/, '');
  const now = new Date().toISOString();

  const fail = (configured: boolean, status: 'unconfigured' | 'error', message: string, trace: SearchTrace) => {
    saveSearchTrace(trace);
    return { configured, status, message, data: [], trace };
  };

  if (!apiKey?.trim()) {
    return fail(
      false, 'unconfigured',
      'TikHub API Key 待配置。请在系统设置中填入有效凭据，或使用手动链接/文件导入。',
      { query, platform, requestedAt: now, statusCode: 0, coverage: '未配置凭据', error: 'TikHub API Key 待配置' }
    );
  }

  try {
    const searchTerm = query?.trim() || 'AI';
    const req = buildTikHubRequest(baseUrl, platform, searchTerm);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${apiKey}`, Accept: 'application/json',
      ...(req.body ? { 'Content-Type': 'application/json' } : {}),
    };
    const response = await fetch(req.endpoint, { method: req.method, headers, body: req.body, signal: controller.signal });
    clearTimeout(timer);

    const trace: SearchTrace = {
      query: searchTerm, platform, endpoint: req.endpoint, requestedAt: now,
      statusCode: response.status, coverage: response.ok ? '全量返回' : `HTTP ${response.status}`,
    };
    if (!response.ok) {
      trace.error = `TikHub 返回 HTTP ${response.status}: ${response.statusText}`;
      return fail(true, 'error', trace.error, trace);
    }

    const data = parsePlatformItems(platform, await response.json(), now);
    saveSearchTrace(trace);
    return { configured: true, status: 'live_tikhub', data, trace };
  } catch (err: any) {
    return fail(
      true, 'error', `TikHub 搜索失败: ${err.message}`,
      { query, platform, requestedAt: now, statusCode: 500, coverage: '网络连接超时或错误', error: err.message || '网络错误' }
    );
  }
}

function recordSchedulerRun(
  state: SchedulerState, dateKey: string, status: SchedulerState['lastStatus'], itemsCount: number, error?: string, addHistory = true
): void {
  state.lastRunDate = dateKey;
  state.lastRunAt = new Date().toISOString();
  state.lastStatus = status;
  if (addHistory) {
    state.history = [{ dateKey, executedAt: state.lastRunAt, status, itemsCount, error }, ...state.history].slice(0, 30);
  }
  saveSchedulerState(state);
}

/** Daily background search with `maxDailyRequests` enforcement and missed-run catch-up. */
export async function runDailyScheduledSearch(force = false): Promise<{
  executed: boolean; status: string; itemsCount: number; message?: string;
}> {
  const state = getSchedulerState();
  const todayKey = getShanghaiDateKey();
  if (!force && state.lastRunDate === todayKey) {
    return { executed: false, status: 'already_run_today', itemsCount: 0, message: `今日 (${todayKey}) 检索已于 ${state.lastRunAt} 完成，避免重复消耗配额` };
  }
  if (!db.getSettings().tikhubApiKey) {
    recordSchedulerRun(state, todayKey, 'unconfigured', 0, undefined, false);
    return { executed: false, status: 'unconfigured', itemsCount: 0, message: 'TikHub API Key 待配置，跳过调度执行' };
  }

  const maxRequests = state.maxDailyRequests && state.maxDailyRequests > 0 ? state.maxDailyRequests : 10;
  const platforms = state.platforms?.length ? state.platforms : ['x', 'douyin'];
  const keywords = state.keywords?.length ? state.keywords : ['AI'];
  let totalItems = 0, requestsCount = 0, hasError = false, quotaExhausted = false, lastErr = '';

  outer: for (const plat of platforms) {
    for (const kw of keywords) {
      if (requestsCount >= maxRequests) {
        quotaExhausted = true;
        console.warn(`[Scheduler] Daily provider request limit (${maxRequests}) reached. Halting further queries.`);
        break outer;
      }
      requestsCount++;
      try {
        const res = await fetchTikHubTrends(plat as any, kw);
        if (res.status === 'live_tikhub') {
          totalItems += res.data.length;
          for (const item of res.data) {
            if (!item.url) continue;
            db.addSource({
              url: item.url, canonicalId: item.url, title: item.keyword || item.desc,
              author: item.author || '未知作者', publishTime: item.contentTime, rawMarkdown: item.desc || '',
              readabilityStatus: item.desc ? 'partial' : 'link_only',
              bookmarkReason: `TikHub 每日检索自动收录 (${plat} - ${kw})`, isBenchmarkArticle: false,
            });
          }
        } else if (res.status === 'error') {
          hasError = true; lastErr = res.message || '请求失败';
        }
      } catch (e: any) {
        hasError = true; lastErr = e.message;
      }
    }
  }

  const finalStatus = quotaExhausted ? 'partial' : hasError ? (totalItems > 0 ? 'partial' : 'error') : 'success';
  const errNote = quotaExhausted ? `达到每日最大请求限额 (${maxRequests}次)，停止后续请求` : lastErr || undefined;
  recordSchedulerRun(state, todayKey, finalStatus, totalItems, errNote);

  return {
    executed: true, status: finalStatus, itemsCount: totalItems,
    message: quotaExhausted
      ? `每日检索执行完毕 (已达到每日上限 ${maxRequests} 次，收集素材: ${totalItems}条)`
      : `每日检索执行完毕 (状态: ${finalStatus}, 收集素材: ${totalItems}条)`,
  };
}

/** Check Asia/Shanghai clock and trigger scheduled or missed catch-up search. */
export function checkSchedulerTick(): void {
  const state = getSchedulerState();
  if (!state.enabled) return;

  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(now);
  const hour = parseInt(parts.find(p => p.type === 'hour')?.value || '0', 10);
  const minute = parseInt(parts.find(p => p.type === 'minute')?.value || '0', 10);
  const todayKey = getShanghaiDateKey(now);

  const isDueOrPast = hour > state.scheduledHour || (hour === state.scheduledHour && minute >= state.scheduledMinute);
  if (!isDueOrPast || state.lastRunDate === todayKey) return;

  const isExactWindow = hour === state.scheduledHour && Math.abs(minute - state.scheduledMinute) <= 2;
  if (state.missedRunPolicy === 'skip' && !isExactWindow) {
    console.log(`[Scheduler] Missed scheduled window for ${todayKey} and missedRunPolicy='skip'. Skipping.`);
    recordSchedulerRun(state, todayKey, 'skipped', 0, '错峰漏跑策略设置为跳过 (skip)，已放弃补跑');
    return;
  }

  console.log(`[Scheduler] Triggering scheduled / catch-up daily search for ${todayKey}...`);
  runDailyScheduledSearch(false).catch(err => console.error('[Scheduler] Scheduled execution error:', err));
}
