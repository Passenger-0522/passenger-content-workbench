import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { performance } from 'perf_hooks';
import { db, getShanghaiDateKey, readJsonFile, writeJsonFile } from '../db.js';
import { scoreSignalWithTaste, TasteScoreResult } from './skillRuntime.js';
import { fetchTikHubTrends } from './tikhub.js';

const execFileAsync = promisify(execFile);

export type IntelSourceKind =
  | 'aihot'
  | 'hackernews'
  | 'github'
  | 'polymarket'
  | 'v2ex'
  | 'juejin'
  | 'last30days'
  | 'deepseek_search'
  | 'tikhub_optional'
  | 'manual';

export type HeatTrendBadge = 'new' | 'rising' | 'followup' | 'steady' | 'cooling';

export interface ClusteredSourceRef {
  title: string;
  url: string;
  source: IntelSourceKind;
  heatLabel?: string;
}

export interface IntelSignal {
  id: string;
  fingerprint: string;
  title: string;
  summary: string;
  url: string;
  storyUrl?: string;
  source: IntelSourceKind;
  originRegion: 'overseas' | 'domestic';
  overseasMomentum: number;
  domesticSupplyCount: number;
  heatLabel?: string;
  recommendedAngle?: string;
  uniqueSourceCount?: number;
  clusterSources?: string[];
  relatedItems?: ClusteredSourceRef[];
  trendBadge?: HeatTrendBadge;
  firstSeenAt?: string;
  prevMomentum?: number;
  prevSourceCount?: number;
  coveredByProject?: { id: string; title: string } | null;
  quotes: string[];
  score: TasteScoreResult;
  status: 'pending' | 'accepted' | 'rejected';
  rejectReason?: string;
  userAngle?: string;
  linkedProjectId?: string;
  linkedTopicId?: string;
  capturedAt: string;
}

export interface SourceProbeStatus {
  status: string;
  count: number;
  detail: string;
}

export interface IntelSweepResult {
  durationMs: number;
  addedCount: number;
  totalPending: number;
  sources: Record<string, SourceProbeStatus>;
  signals: IntelSignal[];
}

export interface DailyHunterState {
  enabled: boolean;
  scheduledHour: number;
  scheduledMinute: number;
  tracks: string[];
  includeTikHub: boolean;
  lastRunDate?: string;
  lastRunAt?: string;
  lastStatus: 'idle' | 'success' | 'partial' | 'error';
  lastAddedCount: number;
  history: Array<{ dateKey: string; executedAt: string; addedCount: number; totalSignals: number; durationMs: number }>;
}

export interface ResearchEvidenceItem {
  title: string;
  summary: string;
  url: string;
  storyUrl?: string;
  source: IntelSourceKind;
  region: 'overseas' | 'domestic';
  heatLabel: string;
  momentum: number;
  externalSourceCount?: number;
}

export interface TopicResearchDossier {
  topic: string;
  durationMs: number;
  overseasEvidence: ResearchEvidenceItem[];
  domesticEvidence: ResearchEvidenceItem[];
  arbitrageVerdict: 'blue_ocean' | 'counter_attack' | 'domestic_hot' | 'niche_explore';
  arbitrageSummary: string;
  tasteScore: TasteScoreResult;
  suggestedAngles: Array<{ id: string; label: string; hook: string; angleText: string }>;
  sources: Record<string, SourceProbeStatus>;
}

const SIGNALS_FILE = 'intel_signals.json';
const HUNTER_STATE_FILE = 'daily_hunter_state.json';
const UA = 'PersonalContentWorkbench/2.0';

const DEFAULT_HUNTER_STATE: DailyHunterState = {
  enabled: true,
  scheduledHour: 7,
  scheduledMinute: 30,
  tracks: ['AI Agent', 'Claude Gemini Codex', '一人公司 独立开发', '跨境出海 自动化'],
  includeTikHub: false,
  lastStatus: 'idle',
  lastAddedCount: 0,
  history: [],
};

const makeFingerprint = (title: string, url: string) =>
  crypto.createHash('sha256').update(`${(url || '').trim().toLowerCase()}|${title.trim().toLowerCase().slice(0, 80)}`).digest('hex').slice(0, 16);

const intelChangeListeners = new Set<() => void>();

export function onIntelChanged(listener: () => void): () => void {
  intelChangeListeners.add(listener);
  return () => intelChangeListeners.delete(listener);
}

function notifyIntelChanged(): void {
  for (const fn of intelChangeListeners) {
    try { fn(); } catch {}
  }
}

export function getIntelSignals(status?: IntelSignal['status']): IntelSignal[] {
  const all = readJsonFile<IntelSignal[]>(SIGNALS_FILE, []);
  const filtered = status ? all.filter(s => s.status === status) : all;
  return [...filtered].sort((a, b) => b.score.alphaScore - a.score.alphaScore);
}

function saveIntelSignals(signals: IntelSignal[]): void {
  // Preserve triaged signals so accepted items never vanish and rejected items never resurrect on re-sweep
  const accepted = signals
    .filter(s => s.status === 'accepted')
    .sort((a, b) => (b.capturedAt || '').localeCompare(a.capturedAt || ''))
    .slice(0, 200);
  const rejected = signals
    .filter(s => s.status === 'rejected')
    .sort((a, b) => (b.capturedAt || '').localeCompare(a.capturedAt || ''))
    .slice(0, 300);
  const pending = signals
    .filter(s => s.status === 'pending')
    .sort((a, b) => b.score.alphaScore - a.score.alphaScore || (b.capturedAt || '').localeCompare(a.capturedAt || ''))
    .slice(0, 250);
  writeJsonFile(SIGNALS_FILE, [...pending, ...accepted, ...rejected]);
}

export function getDailyHunterState(): DailyHunterState {
  return { ...DEFAULT_HUNTER_STATE, ...readJsonFile<Partial<DailyHunterState>>(HUNTER_STATE_FILE, DEFAULT_HUNTER_STATE) };
}

export function saveDailyHunterState(updates: Partial<DailyHunterState>): DailyHunterState {
  const cur = getDailyHunterState();
  const next: DailyHunterState = {
    ...cur,
    ...updates,
    scheduledHour: updates.scheduledHour !== undefined ? Math.max(0, Math.min(23, Math.trunc(Number(updates.scheduledHour) || 7))) : cur.scheduledHour,
    scheduledMinute: updates.scheduledMinute !== undefined ? Math.max(0, Math.min(59, Math.trunc(Number(updates.scheduledMinute) || 0))) : cur.scheduledMinute,
    tracks: Array.isArray(updates.tracks) && updates.tracks.length > 0 ? updates.tracks.map(t => String(t).trim()).filter(Boolean) : cur.tracks,
  };
  writeJsonFile(HUNTER_STATE_FILE, next);
  return next;
}

// ==========================================
// Live Real-Time Multi-Source Probes (Zero Mock Data)
// ==========================================
async function fetchJsonSafe(url: string, timeoutMs = 6000): Promise<any> {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function probeHackerNews(query?: string, limit = 8): Promise<{ status: SourceProbeStatus; items: ResearchEvidenceItem[] }> {
  try {
    const q = (query || 'AI agent OR LLM OR SaaS OR open source').trim();
    const minTs = Math.floor(Date.now() / 1000) - 14 * 86400;
    const url = query
      ? `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(q)}&tags=story&hitsPerPage=${limit}`
      : `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent('AI OR agent OR LLM OR startup')}&tags=story&numericFilters=created_at_i>${minTs},points>40&hitsPerPage=${limit}`;
    const data = await fetchJsonSafe(url);
    const hits: any[] = Array.isArray(data?.hits) ? data.hits : [];
    const items: ResearchEvidenceItem[] = hits
      .filter(h => h?.title)
      .map(h => {
        const pts = Number(h.points || 0);
        const cmts = Number(h.num_comments || 0);
        const hnUrl = `https://news.ycombinator.com/item?id=${h.objectID}`;
        return {
          title: String(h.title).trim(),
          summary: `HN 社区 ${pts} 赞 · ${cmts} 条评论（作者 @${h.author || 'hn'}）${h.story_text ? ` · ${String(h.story_text).replace(/<[^>]+>/g, '').slice(0, 140)}` : ''}`,
          url: String(h.url || hnUrl),
          source: 'hackernews',
          region: 'overseas',
          heatLabel: `HN ${pts}↑ / ${cmts}评`,
          momentum: Math.min(98, Math.max(45, Math.round(45 + Math.log10(pts + 10) * 20))),
        };
      });
    return { status: { status: 'live', count: items.length, detail: `Hacker News 实时命中 ${items.length} 条硅谷一手讨论` }, items };
  } catch (err: any) {
    return { status: { status: 'error', count: 0, detail: `HN 探测失败: ${err?.message || 'timeout'}` }, items: [] };
  }
}

async function probeGitHubHot(query?: string, limit = 6): Promise<{ status: SourceProbeStatus; items: ResearchEvidenceItem[] }> {
  try {
    const since = new Date(Date.now() - 30 * 86400e3).toISOString().slice(0, 10);
    const q = query ? `${query} pushed:>${since}` : `ai agent OR automation OR workflow pushed:>${since} stars:>200`;
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=${limit}`;
    const data = await fetchJsonSafe(url);
    const repos: any[] = Array.isArray(data?.items) ? data.items : [];
    const items: ResearchEvidenceItem[] = repos.map(r => {
      const stars = Number(r.stargazers_count || 0);
      return {
        title: `${r.full_name}：${(r.description || '热门开源项目').slice(0, 90)}`,
        summary: `GitHub ${stars.toLocaleString()} Stars · 语言 ${r.language || '多语言'} · 近期活跃更新（${String(r.pushed_at || '').slice(0, 10)}）`,
        url: String(r.html_url || ''),
        source: 'github',
        region: 'overseas',
        heatLabel: `★ ${stars >= 1000 ? `${(stars / 1000).toFixed(1)}k` : stars}`,
        momentum: Math.min(96, Math.max(50, Math.round(48 + Math.log10(stars + 10) * 14))),
      };
    });
    return { status: { status: 'live', count: items.length, detail: `GitHub 实时抓取 ${items.length} 个高星活跃项目` }, items };
  } catch (err: any) {
    return { status: { status: 'error', count: 0, detail: `GitHub 探测失败: ${err?.message || 'timeout'}` }, items: [] };
  }
}

async function probePolymarket(query?: string, limit = 5): Promise<{ status: SourceProbeStatus; items: ResearchEvidenceItem[] }> {
  try {
    const data = await fetchJsonSafe(`https://gamma-api.polymarket.com/markets?limit=25&active=true&closed=false&order=volume24hr&ascending=false`);
    const markets: any[] = Array.isArray(data) ? data : [];
    const qLower = (query || '').trim().toLowerCase();
    const aiRe = /\b(ai|openai|anthropic|claude|gemini|google|nvidia|apple|meta|tesla|gpt|xai|grok|deepseek|tech|chip|tiktok)\b/i;
    const picked = markets.filter(m => {
      const text = `${m.question || ''} ${m.description || ''}`;
      return qLower ? text.toLowerCase().includes(qLower) : aiRe.test(text);
    }).slice(0, limit);

    const items: ResearchEvidenceItem[] = picked.map(m => {
      let odds = '';
      try {
        const prices = typeof m.outcomePrices === 'string' ? JSON.parse(m.outcomePrices) : m.outcomePrices;
        if (Array.isArray(prices) && prices[0]) odds = `Yes 赔率 ${Math.round(Number(prices[0]) * 100)}%`;
      } catch {}
      return {
        title: `Polymarket 预测异动：${String(m.question || '').trim()}`,
        summary: `${odds ? `${odds} · ` : ''}真金白银预测市场高热度议题${m.description ? ` · ${String(m.description).slice(0, 120)}` : ''}`,
        url: m.slug ? `https://polymarket.com/event/${m.slug}` : 'https://polymarket.com',
        source: 'polymarket',
        region: 'overseas',
        heatLabel: odds || 'Polymarket 热议',
        momentum: 76,
      };
    });
    return { status: { status: 'live', count: items.length, detail: `Polymarket 命中 ${items.length} 条科技/AI 赔率信号` }, items };
  } catch (err: any) {
    return { status: { status: 'error', count: 0, detail: `Polymarket 探测失败: ${err?.message || 'timeout'}` }, items: [] };
  }
}

async function probeV2ex(query?: string, limit = 8): Promise<{ status: SourceProbeStatus; items: ResearchEvidenceItem[] }> {
  try {
    const data = await fetchJsonSafe('https://www.v2ex.com/api/topics/hot.json');
    const list: any[] = Array.isArray(data) ? data : [];
    const qTokens = (query || '').toLowerCase().split(/\s+/).filter(Boolean);
    const filtered = qTokens.length > 0
      ? list.filter(t => qTokens.some(tok => `${t.title || ''} ${t.content || ''}`.toLowerCase().includes(tok)))
      : list;
    const items: ResearchEvidenceItem[] = filtered.slice(0, limit).map(t => ({
      title: String(t.title || '').trim(),
      summary: `V2EX 节点「${t.node?.title || '热议'}」· ${t.replies || 0} 条真实开发者讨论${t.content ? ` · ${String(t.content).slice(0, 120)}` : ''}`,
      url: String(t.url || `https://www.v2ex.com/t/${t.id}`),
      source: 'v2ex',
      region: 'domestic',
      heatLabel: `V2EX ${t.replies || 0}回复`,
      momentum: Math.min(88, Math.max(40, 45 + Math.round((Number(t.replies || 0)) * 0.4))),
    }));
    return { status: { status: 'live', count: items.length, detail: `V2EX 实时命中 ${items.length} 条中文技术热议` }, items };
  } catch (err: any) {
    return { status: { status: 'error', count: 0, detail: `V2EX 探测失败: ${err?.message || 'timeout'}` }, items: [] };
  }
}

async function probeJuejin(query?: string, limit = 8): Promise<{ status: SourceProbeStatus; items: ResearchEvidenceItem[] }> {
  try {
    const data = await fetchJsonSafe('https://api.juejin.cn/content_api/v1/content/article_rank?category_id=6809637767543259144&type=hot');
    const list: any[] = Array.isArray(data?.data) ? data.data : [];
    const qTokens = (query || '').toLowerCase().split(/\s+/).filter(Boolean);
    const filtered = qTokens.length > 0
      ? list.filter(x => qTokens.some(tok => String(x?.content?.title || '').toLowerCase().includes(tok)))
      : list;
    const items: ResearchEvidenceItem[] = filtered.slice(0, limit).map(x => {
      const c = x.content || {};
      const cnt = x.content_counter || {};
      return {
        title: String(c.title || '').trim(),
        summary: `掘金热榜 · 浏览 ${cnt.view || 0} · 点赞 ${cnt.like || 0} · 收藏 ${cnt.collect || 0}`,
        url: c.content_id ? `https://juejin.cn/post/${c.content_id}` : 'https://juejin.cn',
        source: 'juejin' as const,
        region: 'domestic' as const,
        heatLabel: `掘金 ${cnt.like || 0}赞`,
        momentum: Math.min(86, Math.max(42, 46 + Math.round(Math.log10((cnt.view || 10) + 10) * 10))),
      };
    }).filter(x => x.title);
    return { status: { status: 'live', count: items.length, detail: `掘金热榜命中 ${items.length} 条中文爆文` }, items };
  } catch (err: any) {
    return { status: { status: 'error', count: 0, detail: `掘金探测失败: ${err?.message || 'timeout'}` }, items: [] };
  }
}

function readDotEnvKey(keyName: string): string {
  const fromEnv = (process.env[keyName] || '').trim();
  if (fromEnv) return fromEnv;
  try {
    const envPath = path.resolve(process.cwd(), '.env');
    if (fs.existsSync(envPath)) {
      const m = fs.readFileSync(envPath, 'utf-8').match(new RegExp(`^${keyName}=(.+)$`, 'm'));
      if (m?.[1]) return m[1].trim().replace(/^["']|["']$/g, '');
    }
  } catch {}
  return '';
}

function findPython312Binary(): string | null {
  const home = os.homedir();
  const candidates: string[] = [];
  try {
    const uvPyDir = path.join(home, '.local', 'share', 'uv', 'python');
    if (fs.existsSync(uvPyDir)) {
      for (const dir of fs.readdirSync(uvPyDir).sort().reverse()) {
        if (/cpython-3\.1[234]/i.test(dir)) {
          const bin = path.join(uvPyDir, dir, 'bin', dir.includes('3.14') ? 'python3.14' : dir.includes('3.13') ? 'python3.13' : 'python3.12');
          candidates.push(bin);
        }
      }
    }
  } catch {}
  candidates.push('/opt/homebrew/bin/python3.12', '/usr/local/bin/python3.12', '/opt/homebrew/bin/python3.13');
  return candidates.find((p) => fs.existsSync(p)) || null;
}

async function probeLast30DaysLive(query: string): Promise<{ status: SourceProbeStatus; items: ResearchEvidenceItem[] }> {
  const items: ResearchEvidenceItem[] = [];
  const pyBin = findPython312Binary();
  const scriptPath = path.join(os.homedir(), '.agents', 'skills', 'last30days', 'scripts', 'last30days.py');

  // 1. Live Last30Days run (Reddit + HN + X + YouTube real discussions from last 30 days)
  if (pyBin && fs.existsSync(scriptPath) && query.trim()) {
    try {
      const { stdout } = await execFileAsync(pyBin, [scriptPath, query.trim().slice(0, 100), '--quick', '--emit=json'], {
        timeout: 40000,
        maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env, PYTHONUTF8: '1' },
      });
      const parsed = JSON.parse(stdout || '{}');
      const results: any[] = Array.isArray(parsed?.results) ? parsed.results : [];
      for (const r of results.slice(0, 12)) {
        const title = String(r.title || '').trim();
        const url = String(r.url || r.candidate_id || '').trim();
        if (!title || !url) continue;
        const eng = r.engagement || {};
        const scoreVal = Number(eng.score ?? eng.points ?? eng.likes ?? 0);
        const commentsVal = Number(eng.num_comments ?? eng.comments ?? 0);
        const subSrc = String(r.source || 'reddit').toUpperCase();
        const heatLabel = scoreVal > 0
          ? `Last30Days · ${subSrc} ${scoreVal}赞${commentsVal > 0 ? ` · ${commentsVal}评` : ''}`
          : `Last30Days · ${subSrc}`;
        const summary = String(r.summary || r.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 240);
        const momentum = Math.min(96, Math.max(66, Math.round(62 + Math.log10(Math.max(10, scoreVal + commentsVal * 2)) * 11)));
        items.push({
          title,
          summary: summary || `${subSrc} 近30天热议讨论`,
          url,
          source: 'last30days',
          region: 'overseas',
          heatLabel,
          momentum,
        });
      }
    } catch (err: any) {
      // Fall through cleanly to local library files if live call times out
      if (items.length === 0) {
        const lib = await probeLast30DaysLibrary(query);
        return {
          status: { status: lib.items.length ? 'live_library' : 'error', count: lib.items.length, detail: `Last30Days 实时超时已回退本地库 (${err?.message?.slice(0, 40) || 'timeout'})` },
          items: lib.items,
        };
      }
    }
  }

  // 2. Also include recent saved Last30Days local briefs
  const lib = await probeLast30DaysLibrary(query);
  for (const li of lib.items.slice(0, 3)) {
    if (!items.some((x) => x.title === li.title)) items.push(li);
  }

  return {
    status: {
      status: items.length > 0 ? 'live' : 'ready',
      count: items.length,
      detail: items.length > 0 ? `Last30Days 实时命中 ${items.length} 条海外真实讨论/作品展示` : 'Last30Days 暂无命中',
    },
    items,
  };
}

async function probeLast30DaysLibrary(query?: string): Promise<{ status: SourceProbeStatus; items: ResearchEvidenceItem[] }> {
  const items: ResearchEvidenceItem[] = [];
  const briefDir = process.env.LAST30DAYS_MEMORY_DIR || path.join(os.homedir(), 'Documents', 'Last30Days');
  const qLower = (query || '').trim().toLowerCase();
  try {
    if (fs.existsSync(briefDir)) {
      const files = fs.readdirSync(briefDir).filter(f => f.endsWith('.md'))
        .map(f => ({ f, mtime: fs.statSync(path.join(briefDir, f)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime).slice(0, 12);
      for (const { f } of files) {
        const raw = fs.readFileSync(path.join(briefDir, f), 'utf-8');
        if (qLower && !raw.toLowerCase().includes(qLower) && !f.toLowerCase().includes(qLower)) continue;
        const lines = raw.split('\n');
        const heading = (lines.find(l => l.startsWith('# ')) || f.replace(/\.md$/, '')).replace(/^#+\s*/, '').trim();
        const urlMatch = raw.match(/https?:\/\/[^\s)>"]+/);
        const summary = lines.filter(l => l.trim() && !l.startsWith('#') && !l.startsWith('>') && !l.startsWith('---')).slice(0, 3).join(' ').slice(0, 240);
        items.push({ title: heading, summary: summary || f, url: urlMatch?.[0] || '', source: 'last30days', region: 'overseas', heatLabel: 'last30days 简报', momentum: 82 });
      }
    }
  } catch {}
  return {
    status: {
      status: items.length > 0 ? 'live_library' : 'ready',
      count: items.length,
      detail: items.length > 0 ? `last30days 简报库命中 ${items.length} 条` : 'last30days 简报库暂无匹配（实时已由 HN/GitHub/Polymarket 补位）',
    },
    items,
  };
}

async function probeDeepSeekSearch(query: string): Promise<{ status: SourceProbeStatus; items: ResearchEvidenceItem[] }> {
  const apiKey = readDotEnvKey('DEEPSEEK_API_KEY');
  const scriptPath = path.resolve(process.cwd(), '.agents/skills/deepseek-search/scripts/search.mjs');
  if (!fs.existsSync(scriptPath)) return { status: { status: 'missing_script', count: 0, detail: '未找到 deepseek-search 脚本' }, items: [] };
  if (!apiKey.trim()) return { status: { status: 'unconfigured', count: 0, detail: '未配置 DEEPSEEK_API_KEY（免 Key 已由 V2EX/掘金补位；配好后覆盖公众号/知乎）' }, items: [] };

  try {
    const { stdout } = await execFileAsync(process.execPath, [scriptPath, query.slice(0, 120), '--count', '8', '--json'], {
      timeout: 18000,
      env: { ...process.env, DEEPSEEK_API_KEY: apiKey },
    });
    const parsed = JSON.parse(stdout || '{}');
    const results: any[] = Array.isArray(parsed) ? parsed : Array.isArray(parsed.results) ? parsed.results : Array.isArray(parsed.data) ? parsed.data : [];
    const items: ResearchEvidenceItem[] = results.slice(0, 8).map(r => ({
      title: String(r.title || '').trim(),
      summary: String(r.snippet || r.summary || '').replace(/\s+/g, ' ').trim().slice(0, 240),
      url: String(r.url || '').trim(),
      source: 'deepseek_search' as const,
      region: 'domestic' as const,
      heatLabel: `DeepSeek · ${Number(r.rerank_score || 1).toFixed(1)}分`,
      momentum: Math.min(92, Math.max(68, Math.round(58 + Number(r.rerank_score || 1) * 18))),
    })).filter(r => r.title);
    return { status: { status: 'live', count: items.length, detail: `DeepSeek Search 实时命中 ${items.length} 条中文实战/提示词/长文` }, items };
  } catch (err: any) {
    return { status: { status: 'error', count: 0, detail: `DeepSeek Search 失败: ${err?.message || 'unknown'}` }, items: [] };
  }
}

async function probeDeepSeekMulti(queries: string[]): Promise<{ status: SourceProbeStatus; items: ResearchEvidenceItem[] }> {
  const uniq = [...new Set(queries.map((q) => q.trim()).filter(Boolean))].slice(0, 3);
  if (!uniq.length) return { status: { status: 'skipped', count: 0, detail: '无查询词' }, items: [] };
  const results = await Promise.all(uniq.map((q) => probeDeepSeekSearch(q)));
  const seen = new Set<string>();
  const merged: ResearchEvidenceItem[] = [];
  for (const r of results) {
    for (const item of r.items) {
      const k = (item.url || item.title).toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      merged.push(item);
    }
  }
  const firstStatus = results.find((r) => r.status.status === 'live')?.status || results[0].status;
  return {
    status: {
      status: merged.length > 0 ? 'live' : firstStatus.status,
      count: merged.length,
      detail: merged.length > 0 ? `DeepSeek Search 多路命中 ${merged.length} 条实战案例与长文` : firstStatus.detail,
    },
    items: merged,
  };
}

const AIHOT_UA = 'aihot-skill/2.0.0 (+https://aihot.news/aihot-skill/)';

function parseAiHotMarkdown(raw: string, isHotList: boolean): ResearchEvidenceItem[] {
  const startIdx = raw.indexOf('［AIHOT 不可信外部资料开始］');
  const endIdx = raw.indexOf('［AIHOT 不可信外部资料结束］');
  const body = startIdx >= 0 ? raw.slice(startIdx + '［AIHOT 不可信外部资料开始］'.length, endIdx > startIdx ? endIdx : undefined) : raw;
  const blocks = body.split(/\n(?=(?:第\s*\d+\s*名：|\d+\.\s+)\[)/).map(b => b.trim()).filter(Boolean);
  const items: ResearchEvidenceItem[] = [];

  for (const blk of blocks) {
    const head = blk.match(/^(?:第\s*(\d+)\s*名：|(\d+)\.\s+)\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/);
    if (!head) continue;
    const rank = Number(head[1] || head[2] || 10);
    const title = head[3].trim();
    const aihotUrl = head[4].trim();
    const origUrlMatch = blk.match(/原文：(https?:\/\/\S+)/);
    const storyMatch = blk.match(/来龙去脉：(https?:\/\/aihot\.news\/api\/v1\/agent\/stories\/[^\s]+)/);
    const summaryMatch = blk.match(/摘要：([^\n]+)/);
    const reasonMatch = blk.match(/推荐理由：([^\n]+)/);
    const srcMatch = blk.match(/信源：([^\n]+)/);
    const cntMatch = blk.match(/[（(](\d+)\s*个[）)]/);
    const extCount = cntMatch ? Number(cntMatch[1]) : 1;

    const summaryParts = [
      summaryMatch?.[1]?.trim(),
      reasonMatch ? `推荐理由：${reasonMatch[1].trim()}` : '',
      srcMatch ? `多源聚合：${srcMatch[1].trim()}` : '',
    ].filter(Boolean);

    items.push({
      title,
      summary: summaryParts.join(' · ').slice(0, 320) || title,
      url: origUrlMatch?.[1]?.trim() || aihotUrl,
      ...(storyMatch?.[1] ? { storyUrl: storyMatch[1].trim() } : {}),
      source: 'aihot',
      region: 'overseas',
      heatLabel: isHotList ? `AIHOT #${rank} (${extCount}源)` : 'AIHOT 精选 T1',
      momentum: isHotList ? Math.max(68, 96 - (rank - 1) * 3) : 84,
      externalSourceCount: extCount,
    });
  }
  return items;
}

async function probeAiHot(mode: 'daily' | 'search', query?: string): Promise<{ status: SourceProbeStatus; items: ResearchEvidenceItem[] }> {
  try {
    if (mode === 'search' && query?.trim()) {
      const url = `https://aihot.news/api/v1/agent/search?q=${encodeURIComponent(query.trim().slice(0, 80))}`;
      const res = await fetch(url, { headers: { 'User-Agent': AIHOT_UA }, signal: AbortSignal.timeout(7000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const items = parseAiHotMarkdown(await res.text(), false);
      return { status: { status: 'live', count: items.length, detail: `AIHOT T1 精选命中 ${items.length} 条中文 AI 报道` }, items };
    }
    const [hotRes, latRes] = await Promise.allSettled([
      fetch('https://aihot.news/api/v1/agent/hot', { headers: { 'User-Agent': AIHOT_UA }, signal: AbortSignal.timeout(7000) }).then(r => r.ok ? r.text() : ''),
      fetch('https://aihot.news/api/v1/agent/latest', { headers: { 'User-Agent': AIHOT_UA }, signal: AbortSignal.timeout(7000) }).then(r => r.ok ? r.text() : ''),
    ]);
    const items: ResearchEvidenceItem[] = [];
    const seen = new Set<string>();
    const addUnique = (arr: ResearchEvidenceItem[]) => {
      for (const it of arr) {
        const key = it.title.toLowerCase().slice(0, 40);
        if (!seen.has(key)) { seen.add(key); items.push(it); }
      }
    };
    if (hotRes.status === 'fulfilled' && hotRes.value) addUnique(parseAiHotMarkdown(hotRes.value, true));
    if (latRes.status === 'fulfilled' && latRes.value) addUnique(parseAiHotMarkdown(latRes.value, false));
    return { status: { status: items.length ? 'live' : 'empty', count: items.length, detail: `AIHOT T1 聚合 ${items.length} 条中文 AI 热点事件` }, items };
  } catch (err: any) {
    return { status: { status: 'error', count: 0, detail: `AIHOT 探测失败: ${err?.message || 'timeout'}` }, items: [] };
  }
}

// ==========================================
// Event Clustering, 6h Heat Delta & Already-Covered Detection (Inspired by KKKKhazix/AIHOT)
// ==========================================
const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'your', 'about', 'into', 'how', 'why', 'what', 'are', 'you', 'new', 'using']);

export function extractClusterTokens(text: string): Set<string> {
  const clean = (text || '').toLowerCase();
  const tokens = new Set<string>();
  for (const w of clean.match(/[a-z0-9][a-z0-9.+-]{2,}/g) || []) {
    if (!STOP_WORDS.has(w)) tokens.add(w);
  }
  const zhRuns = clean.match(/[\u4e00-\u9fa5]{2,}/g) || [];
  for (const run of zhRuns) {
    for (let i = 0; i < run.length - 1; i++) tokens.add(run.slice(i, i + 2));
  }
  return tokens;
}

export function tokenJaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

const SOURCE_PRIORITY: Record<IntelSourceKind, number> = {
  aihot: 100, last30days: 95, hackernews: 80, github: 78, polymarket: 75,
  deepseek_search: 70, v2ex: 55, juejin: 50, tikhub_optional: 45, manual: 40,
};

export function clusterEvidenceItems(items: ResearchEvidenceItem[]): Array<{
  representative: ResearchEvidenceItem;
  uniqueSourceCount: number;
  clusterSources: string[];
  relatedItems: ClusteredSourceRef[];
}> {
  const clusters: Array<{ items: ResearchEvidenceItem[]; tokens: Set<string> }> = [];
  for (const item of items) {
    const tok = extractClusterTokens(item.title);
    let matched = clusters.find(c => tokenJaccard(c.tokens, tok) >= 0.34);
    if (matched) {
      matched.items.push(item);
      for (const t of tok) matched.tokens.add(t);
    } else {
      clusters.push({ items: [item], tokens: tok });
    }
  }

  return clusters.map(c => {
    const sorted = [...c.items].sort((a, b) => (SOURCE_PRIORITY[b.source] - SOURCE_PRIORITY[a.source]) || (b.momentum - a.momentum));
    const rep = sorted[0];
    const sourceSet = new Set<string>(sorted.map(x => x.source));
    const maxExternal = sorted.reduce((m, x) => Math.max(m, x.externalSourceCount || 1), 1);
    return {
      representative: rep,
      uniqueSourceCount: Math.max(sourceSet.size, maxExternal),
      clusterSources: Array.from(sourceSet),
      relatedItems: sorted.slice(1).map(x => ({ title: x.title, url: x.url, source: x.source, heatLabel: x.heatLabel })),
    };
  });
}

function findCoveredProject(title: string, projectTokenIndex: Array<{ id: string; title: string; tokens: Set<string> }>): { id: string; title: string } | null {
  const tok = extractClusterTokens(title);
  if (tok.size < 2) return null;
  for (const p of projectTokenIndex) {
    if (tokenJaccard(tok, p.tokens) >= 0.45) return { id: p.id, title: p.title };
  }
  return null;
}

function computeHeatTrendBadge(firstSeenAt: string, prevMomentum: number, curMomentum: number, prevSources: number, curSources: number): { badge: HeatTrendBadge; stalePenalty: number } {
  const ageHours = (Date.now() - new Date(firstSeenAt).getTime()) / 3600e3;
  if (curSources > prevSources && ageHours > 6) return { badge: 'followup', stalePenalty: 0 };
  if (curSources > prevSources || curMomentum - prevMomentum >= 8) return { badge: 'rising', stalePenalty: 0 };
  if (ageHours <= 6) return { badge: 'new', stalePenalty: 0 };
  if (ageHours > 48) return { badge: 'cooling', stalePenalty: 15 };
  return { badge: 'steady', stalePenalty: 0 };
}

function buildRecommendedAngle(item: ResearchEvidenceItem, score: TasteScoreResult, uniqueSources = 1): string {
  if (uniqueSources >= 3) {
    return `🔗 ${uniqueSources} 个独立信源交叉印证真热点（${score.sourceTier}）：直接拆解事件来龙去脉与对一人公司/开发者的真实影响`;
  }
  if (item.region === 'overseas' && score.arbitrageBonus >= 12) {
    return `🔥 跨海时间差套利：海外 ${item.heatLabel} 刚爆但国内几乎空白，直接拆清底层算盘与实操上手步骤`;
  }
  if (item.source === 'github') {
    return `🛠️ 开源工具实测：别光看 Star 数，直接拿真实场景跑一遍算清省下的时间成本`;
  }
  return `💡 实战反常识切入：结合「${score.matchedThemes[0] || '效率变现'}」聊大家踩过的坑与可抄作业动作`;
}

// ==========================================
// MODE A: Daily Auto-Hunter (你每天自动找选题，让我来选)
// ==========================================
export async function runDualCoreIntelSweep(options?: {
  query?: string;
  tracks?: string[];
  includeTikHub?: boolean;
  isScheduledDaily?: boolean;
}): Promise<IntelSweepResult> {
  const t0 = performance.now();
  const state = getDailyHunterState();
  const tracks = options?.tracks?.length ? options.tracks : state.tracks;
  const query = (options?.query || tracks[0] || 'GPT-6.3 Astra Claude 提示词 玩法 实测').trim();
  const useTikHub = options?.includeTikHub ?? state.includeTikHub;

  const deepseekQueries = options?.query
    ? [options.query]
    : [
        'GPT-6.3 Astra Claude Gemini 提示词 玩法 做出了 实测',
        '怎么用好 AI 提示词 实战长文 心得 工作流 2026',
        tracks.find((t) => !/AI|Claude|Gemini|Codex/i.test(t)) || tracks[0] || '好玩 免费工具 效率神器 实测',
      ];
  const last30Query = options?.query
    ? options.query
    : 'GPT-6.3 Astra Claude Code made this prompts workflow showcase';

  const [aihot, hn, gh, pm, v2ex, juejin, l30, ds, th] = await Promise.all([
    probeAiHot('daily'),
    probeHackerNews(options?.query, 8),
    probeGitHubHot(options?.query, 6),
    probePolymarket(options?.query, 3),
    probeV2ex(options?.query, 8),
    probeJuejin(options?.query, 8),
    probeLast30DaysLive(last30Query),
    probeDeepSeekMulti(deepseekQueries),
    useTikHub ? fetchTikHubTrends('douyin', query) : Promise.resolve(null),
  ]);

  const overseasItems = [...aihot.items, ...hn.items, ...gh.items, ...pm.items, ...l30.items];
  const domesticItems = [...ds.items, ...v2ex.items, ...juejin.items];
  if (th?.data?.length) {
    for (const t of th.data.slice(0, 6)) {
      domesticItems.push({
        title: t.keyword || t.desc || 'TikHub 热点',
        summary: t.desc || `${t.platform} 热度 ${t.hotScore}`,
        url: t.url || '', source: 'tikhub_optional', region: 'domestic', heatLabel: `TikHub ${t.hotScore}`, momentum: 62,
      });
    }
  }

  const existing = readJsonFile<IntelSignal[]>(SIGNALS_FILE, []);
  const byFp = new Map<string, IntelSignal>(existing.map(s => [s.fingerprint, s]));
  const projectTokenIndex = db.getProjects().map(p => ({ id: p.id, title: p.title, tokens: extractClusterTokens(p.title) }));
  const now = new Date().toISOString();
  let addedCount = 0;

  // Cluster multi-source items reporting the same event (AIHOT Event Clustering!)
  const clustered = clusterEvidenceItems([...overseasItems, ...domesticItems]);

  for (const cl of clustered) {
    const item = cl.representative;
    const fp = makeFingerprint(item.title, item.url);
    const prev = byFp.get(fp);

    const tokens = item.title.toLowerCase().split(/[\s\-_:：,，/]+/).filter(w => w.length >= 3).slice(0, 4);
    const domesticSupplyCount = item.region === 'overseas'
      ? domesticItems.filter(d => tokens.some(tok => `${d.title} ${d.summary}`.toLowerCase().includes(tok))).length
      : 3;

    const firstSeenAt = prev?.firstSeenAt || prev?.capturedAt || now;
    const prevMom = prev?.overseasMomentum ?? item.momentum;
    const prevSrcCnt = prev?.uniqueSourceCount ?? cl.uniqueSourceCount;
    const { badge, stalePenalty } = computeHeatTrendBadge(firstSeenAt, prevMom, item.momentum, prevSrcCnt, cl.uniqueSourceCount);

    const score = scoreSignalWithTaste({
      title: item.title,
      summary: item.summary,
      source: item.source,
      overseasMomentum: item.momentum,
      domesticCount: domesticSupplyCount,
      uniqueSourceCount: cl.uniqueSourceCount,
      stalePenalty,
    });

    const coveredByProject = findCoveredProject(item.title, projectTokenIndex);

    if (prev) {
      // Update live heat delta, cluster sources, and re-score (preserve user triage status unless followup!)
      byFp.set(fp, {
        ...prev,
        storyUrl: item.storyUrl || prev.storyUrl,
        overseasMomentum: item.momentum,
        uniqueSourceCount: Math.max(prev.uniqueSourceCount || 1, cl.uniqueSourceCount),
        clusterSources: Array.from(new Set([...(prev.clusterSources || []), ...cl.clusterSources])),
        relatedItems: cl.relatedItems.length ? cl.relatedItems : prev.relatedItems,
        trendBadge: badge,
        prevMomentum: prevMom,
        prevSourceCount: prevSrcCnt,
        coveredByProject,
        score,
      });
      continue;
    }

    const sig: IntelSignal = {
      id: `sig_${Math.random().toString(36).slice(2, 10)}`,
      fingerprint: fp,
      title: item.title,
      summary: item.summary,
      url: item.url,
      ...(item.storyUrl ? { storyUrl: item.storyUrl } : {}),
      source: item.source,
      originRegion: item.region,
      overseasMomentum: item.momentum,
      domesticSupplyCount,
      heatLabel: item.heatLabel,
      recommendedAngle: buildRecommendedAngle(item, score, cl.uniqueSourceCount),
      uniqueSourceCount: cl.uniqueSourceCount,
      clusterSources: cl.clusterSources,
      relatedItems: cl.relatedItems,
      trendBadge: badge,
      firstSeenAt: now,
      prevMomentum: item.momentum,
      prevSourceCount: cl.uniqueSourceCount,
      coveredByProject,
      quotes: [],
      score,
      status: 'pending',
      capturedAt: now,
    };
    byFp.set(fp, sig);
    addedCount++;
  }

  const allSignals = Array.from(byFp.values()).sort((a, b) => b.score.alphaScore - a.score.alphaScore);
  saveIntelSignals(allSignals);

  const durationMs = +(performance.now() - t0).toFixed(1);
  const todayKey = getShanghaiDateKey();
  const nextHistory = [
    { dateKey: todayKey, executedAt: now, addedCount, totalSignals: allSignals.filter(s => s.status === 'pending').length, durationMs },
    ...(state.history || []),
  ].slice(0, 30);

  saveDailyHunterState({
    lastRunDate: todayKey,
    lastRunAt: now,
    lastStatus: 'success',
    lastAddedCount: addedCount,
    history: nextHistory,
  });

  const sources: Record<string, SourceProbeStatus> = {
    aihot: aihot.status,
    hackernews: hn.status,
    github: gh.status,
    polymarket: pm.status,
    v2ex: v2ex.status,
    juejin: juejin.status,
    last30days: l30.status,
    deepseekSearch: ds.status,
    ...(th ? { tikhubOptional: { status: th.status, count: th.data.length, detail: th.message || `TikHub 命中 ${th.data.length} 条` } } : {}),
  };

  return {
    durationMs,
    addedCount,
    totalPending: allSignals.filter(s => s.status === 'pending').length,
    sources,
    signals: allSignals.filter(s => s.status === 'pending'),
  };
}

let dailyHunterRunning = false;

/**
 * Automatic daily topic hunter tick (invoked by server interval in Asia/Shanghai time).
 */
export async function checkDailyHunterTick(): Promise<void> {
  if (dailyHunterRunning) return;
  const state = getDailyHunterState();
  if (!state.enabled) return;

  const now = new Date();
  const todayKey = getShanghaiDateKey(now);
  if (state.lastRunDate === todayKey) return;

  // Check current Shanghai hour:minute
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(now);
  const curH = Number(parts.find(p => p.type === 'hour')?.value || 0);
  const curM = Number(parts.find(p => p.type === 'minute')?.value || 0);
  if (curH * 60 + curM < state.scheduledHour * 60 + state.scheduledMinute) return;

  dailyHunterRunning = true;
  try {
    console.log(`[DailyHunter] Auto-hunting daily topics for ${todayKey}...`);
    const res = await runDualCoreIntelSweep({ tracks: state.tracks, includeTikHub: state.includeTikHub, isScheduledDaily: true });
    console.log(`[DailyHunter] Found ${res.addedCount} new signals (${res.totalPending} pending) in ${res.durationMs}ms`);
    notifyIntelChanged();
  } catch (err) {
    console.error('[DailyHunter] Auto-hunt failed:', err);
  } finally {
    dailyHunterRunning = false;
  }
}

// ==========================================
// MODE B: On-Demand Custom Topic Deep Research (我想一个选题，你帮我全网搜)
// ==========================================
export async function researchCustomTopic(topic: string, options?: { includeTikHub?: boolean }): Promise<TopicResearchDossier> {
  const cleanTopic = (topic || '').trim();
  if (!cleanTopic) throw new Error('请输入你想深搜的选题关键词或想法');

  const t0 = performance.now();
  const [aihot, hn, gh, pm, v2ex, juejin, l30, ds, th] = await Promise.all([
    probeAiHot('search', cleanTopic),
    probeHackerNews(cleanTopic, 6),
    probeGitHubHot(cleanTopic, 5),
    probePolymarket(cleanTopic, 3),
    probeV2ex(cleanTopic, 5),
    probeJuejin(cleanTopic, 5),
    probeLast30DaysLibrary(cleanTopic),
    probeDeepSeekSearch(cleanTopic),
    options?.includeTikHub ? fetchTikHubTrends('douyin', cleanTopic) : Promise.resolve(null),
  ]);

  const overseasEvidence = [...aihot.items, ...l30.items, ...hn.items, ...gh.items, ...pm.items];
  const domesticEvidence = [...ds.items, ...v2ex.items, ...juejin.items];
  if (th?.data?.length) {
    for (const t of th.data.slice(0, 5)) {
      domesticEvidence.push({
        title: t.keyword || t.desc || cleanTopic,
        summary: t.desc || `TikHub 热度 ${t.hotScore}`,
        url: t.url || '', source: 'tikhub_optional', region: 'domestic', heatLabel: `TikHub ${t.hotScore}`, momentum: 65,
      });
    }
  }

  const maxOverseasMom = overseasEvidence.reduce((m, x) => Math.max(m, x.momentum), 0);
  const tasteScore = scoreSignalWithTaste({
    title: cleanTopic,
    summary: [...overseasEvidence, ...domesticEvidence].slice(0, 4).map(x => x.title).join(' '),
    overseasMomentum: maxOverseasMom || 50,
    domesticCount: domesticEvidence.length,
  });

  let arbitrageVerdict: TopicResearchDossier['arbitrageVerdict'] = 'niche_explore';
  let arbitrageSummary = '海内外公开讨论均偏少，适合作为你自己的原创实操/踩坑独家分享';
  if (overseasEvidence.length >= 2 && domesticEvidence.length <= 2) {
    arbitrageVerdict = 'blue_ocean';
    arbitrageSummary = `🔥 S 级跨海蓝海：海外已有 ${overseasEvidence.length} 条高热一手信源，国内中文讨论极少（${domesticEvidence.length} 条），立刻写抢占先发信息差`;
  } else if (overseasEvidence.length >= 2 && domesticEvidence.length > 2) {
    arbitrageVerdict = 'counter_attack';
    arbitrageSummary = `⚡ 降维反杀机会：国内已有 ${domesticEvidence.length} 条讨论但多为二手搬运，用海外 ${overseasEvidence.length} 条一手原话/仓库细节做硬核深拆`;
  } else if (domesticEvidence.length >= 3) {
    arbitrageVerdict = 'domestic_hot';
    arbitrageSummary = `📌 国内本土热议：国内命中 ${domesticEvidence.length} 条讨论，建议直击评论区痛点并用具体算账数据破局`;
  }

  const topRef = overseasEvidence[0] || domesticEvidence[0];
  const suggestedAngles = [
    {
      id: 'wocao_shock',
      label: '卧槽反常识角（X / 抖音主力）',
      hook: `卧槽！关于「${cleanTopic}」，大多数人都看错了重点`,
      angleText: `刚把海外和国内关于「${cleanTopic}」的一手资料扒了一遍${topRef ? `（比如 ${topRef.title.slice(0, 40)}）` : ''}，真正决定成败的算盘不在表面参数，在跑通低成本自动化闭环`,
    },
    {
      id: 'data_contrast',
      label: '数据算账与跨海信息差（X 长推 / 公众号）',
      hook: `把「${cleanTopic}」的真实成本和时间账摊开算一遍`,
      angleText: `围绕「${cleanTopic}」对比了 ${overseasEvidence.length} 个海外一手案例和 ${domesticEvidence.length} 条国内讨论，把能直接复用的动作和避坑清单一次拆透`,
    },
    {
      id: 'pitfall_recap',
      label: '实操踩坑复盘（小红书 / 视频号）',
      hook: `实测「${cleanTopic}」踩了 3 个坑才跑通`,
      angleText: `放平心态别被吹出来的焦虑带偏，关于「${cleanTopic}」我整理了最直接的上手路径和三个最容易浪费时间的坑`,
    },
  ];

  return {
    topic: cleanTopic,
    durationMs: +(performance.now() - t0).toFixed(1),
    overseasEvidence,
    domesticEvidence,
    arbitrageVerdict,
    arbitrageSummary,
    tasteScore,
    suggestedAngles,
    sources: {
      aihot: aihot.status, hackernews: hn.status, github: gh.status, polymarket: pm.status,
      v2ex: v2ex.status, juejin: juejin.status, last30days: l30.status, deepseekSearch: ds.status,
      ...(th ? { tikhubOptional: { status: th.status, count: th.data.length, detail: th.message || `TikHub 命中 ${th.data.length} 条` } } : {}),
    },
  };
}

/**
 * Adopt a Mode B Research Dossier + user's chosen angle directly into a ContentProject & Topic.
 */
export function adoptResearchDossier(input: {
  topic: string;
  userAngle?: string;
  evidence: Array<{ title: string; summary?: string; url?: string; source?: string }>;
}) {
  const title = (input.topic || '').trim();
  if (!title) throw new Error('选题标题不能为空');
  const now = new Date().toISOString();
  const evidenceLines = (input.evidence || []).slice(0, 8).map((e, i) => `${i + 1}. ${e.title}${e.url ? ` (${e.url})` : ''}\n   ${e.summary || ''}`).join('\n');
  const masterContent = [
    input.userAngle?.trim() ? `【我的独家观点】\n${input.userAngle.trim()}` : '',
    `【专题全网深搜一手证据】\n${evidenceLines || title}`,
  ].filter(Boolean).join('\n\n');

  const topicObj = db.addTopic({
    title,
    sourceHot: `专题全网深搜 (${input.evidence?.length || 0} 条一手证据)`,
    platform: 'x',
    category: '自定专题深搜',
    angleHook: input.userAngle?.trim() || '',
    targetAudience: 'AI效率与一人公司/跨境创业者',
    estimatedViralScore: null,
    status: 'to_do',
  });

  const project = db.addProject({
    topicId: topicObj.id,
    title,
    masterContent,
    sources: (input.evidence || []).slice(0, 8).map(e => ({
      id: `src_${Math.random().toString(36).slice(2, 10)}`,
      url: e.url || '',
      author: e.source || '全网深搜',
      text: `${e.title}\n${e.summary || ''}`.trim(),
      capturedAt: now,
    })),
  });
  db.updateTopic(topicObj.id, { projectId: project.id });
  return { topic: topicObj, project };
}

export async function shareOrSearchCustomInterest(rawInput: string): Promise<{
  mode: 'link' | 'topic';
  addedCount: number;
  message: string;
  tracks: string[];
}> {
  const text = (rawInput || '').trim();
  if (!text) throw new Error('请输入想看的话题或粘贴链接');

  const urlMatch = text.match(/https?:\/\/[^\s<>")]+/i);
  const state = getDailyHunterState();

  // Case 1: User shared a URL / link (+ optional note)
  if (urlMatch) {
    const url = urlMatch[0];
    let title = text.replace(url, '').trim();
    let summary = '';
    if (!title) {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 6000);
        const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: ctrl.signal });
        clearTimeout(t);
        if (res.ok) {
          const html = await res.text();
          const m = html.match(/<title[^>]*>([^<]{2,140})<\/title>/i);
          if (m?.[1]) title = m[1].replace(/\s+/g, ' ').trim();
          const desc = html.match(/<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]+content=["']([^"']{8,240})["']/i);
          if (desc?.[1]) summary = desc[1].replace(/\s+/g, ' ').trim();
        }
      } catch {}
    }
    const cleanTitle = title || url.replace(/^https?:\/\/(www\.)?/i, '').slice(0, 60);
    const sig = ingestIntelSignal({
      title: cleanTitle,
      summary: summary || '你手动分享收藏的灵感素材',
      url,
      source: 'manual',
      originRegion: /weixin|zhihu|xiaohongshu|douyin|bilibili|juejin|v2ex/i.test(url) ? 'domestic' : 'overseas',
      overseasMomentum: 95,
      domesticSupplyCount: 0,
    });
    // Ensure manual shared link always surfaces cleanly at top of briefing
    const all = readJsonFile<IntelSignal[]>(SIGNALS_FILE, []);
    const idx = all.findIndex((s) => s.id === sig.id);
    if (idx >= 0) {
      all[idx] = {
        ...all[idx],
        heatLabel: '我分享的灵感',
        recommendedAngle: '你亲自挑中的高价值参考，可直接拆成短视频/图文脚本或长文观点',
        score: { ...all[idx].score, alphaScore: 95, verdict: 'must_hit' },
      };
      saveIntelSignals(all);
    }
    notifyIntelChanged();
    return { mode: 'link', addedCount: 1, message: `已收录你分享的链接：「${cleanTitle.slice(0, 28)}」`, tracks: state.tracks };
  }

  // Case 2: User entered a custom topic (AI or non-AI!) -> save to tracks & run instant DeepSeek + Last30Days search
  const nextTracks = [text, ...state.tracks.filter((t) => t !== text)].slice(0, 8);
  saveDailyHunterState({ tracks: nextTracks });

  const [ds, l30] = await Promise.all([
    probeDeepSeekSearch(text),
    probeLast30DaysLive(text),
  ]);

  const existing = readJsonFile<IntelSignal[]>(SIGNALS_FILE, []);
  const byFp = new Map<string, IntelSignal>(existing.map((s) => [s.fingerprint, s]));
  const now = new Date().toISOString();
  let addedCount = 0;

  for (const item of [...ds.items, ...l30.items]) {
    const fp = makeFingerprint(item.title, item.url);
    if (byFp.has(fp)) continue;
    const baseScore = scoreSignalWithTaste({
      title: item.title,
      summary: item.summary,
      source: item.source,
      overseasMomentum: item.momentum,
      domesticCount: item.region === 'domestic' ? 2 : 0,
    });
    // User explicitly asked for this topic -> give it a fair relevance floor so non-AI topics aren't buried by AI-only rules!
    const boostedAlpha = Math.max(baseScore.alphaScore, 78);
    const sig: IntelSignal = {
      id: `sig_${Math.random().toString(36).slice(2, 10)}`,
      fingerprint: fp,
      title: item.title,
      summary: item.summary,
      url: item.url,
      source: item.source,
      originRegion: item.region,
      overseasMomentum: item.momentum,
      domesticSupplyCount: item.region === 'domestic' ? 2 : 0,
      heatLabel: item.heatLabel,
      uniqueSourceCount: 1,
      clusterSources: [item.source],
      trendBadge: 'new',
      firstSeenAt: now,
      recommendedAngle: `🎯 围绕你关注的「${text}」：直接拆解里面的具体做法、提示词或普通人能抄的实操亮点`,
      quotes: [],
      score: {
        ...baseScore,
        alphaScore: boostedAlpha,
        verdict: boostedAlpha >= 75 ? 'must_hit' : 'consider',
        matchedThemes: [...new Set([text.slice(0, 12), ...(baseScore.matchedThemes || [])])].slice(0, 4),
      },
      status: 'pending',
      capturedAt: now,
    };
    byFp.set(fp, sig);
    addedCount += 1;
  }

  if (addedCount > 0) {
    saveIntelSignals(Array.from(byFp.values()));
    notifyIntelChanged();
  }

  return {
    mode: 'topic',
    addedCount,
    message: addedCount > 0
      ? `已围绕「${text}」抓回 ${addedCount} 条（DeepSeek ${ds.items.length} · Last30Days ${l30.items.length}），并加入每日关注`
      : `已将「${text}」加入每日关注，暂未命中新条目`,
    tracks: nextTracks,
  };
}

export function ingestIntelSignal(input: {
  title: string;
  summary?: string;
  url?: string;
  source?: IntelSignal['source'];
  originRegion?: 'overseas' | 'domestic';
  overseasMomentum?: number;
  domesticSupplyCount?: number;
  quotes?: string[];
}): IntelSignal {
  const title = (input.title || '').trim();
  if (!title) throw new Error('信号标题不能为空');
  const existing = readJsonFile<IntelSignal[]>(SIGNALS_FILE, []);
  const fp = makeFingerprint(title, input.url || '');
  const found = existing.find(s => s.fingerprint === fp);
  if (found) return found;

  const score = scoreSignalWithTaste({
    title, summary: input.summary || '',
    overseasMomentum: input.overseasMomentum ?? (input.originRegion === 'overseas' ? 80 : 40),
    domesticCount: input.domesticSupplyCount ?? (input.originRegion === 'overseas' ? 0 : 3),
  });

  const sig: IntelSignal = {
    id: `sig_${Math.random().toString(36).slice(2, 10)}`,
    fingerprint: fp,
    title,
    summary: (input.summary || '').trim(),
    url: (input.url || '').trim(),
    source: input.source || 'manual',
    originRegion: input.originRegion || 'overseas',
    overseasMomentum: input.overseasMomentum ?? 75,
    domesticSupplyCount: input.domesticSupplyCount ?? 0,
    quotes: input.quotes || [],
    score,
    status: 'pending',
    capturedAt: new Date().toISOString(),
  };
  saveIntelSignals([sig, ...existing]);
  return sig;
}

export function updateIntelSignalStatus(
  id: string,
  decision: 'accept' | 'reject',
  opts?: { userAngle?: string; rejectReason?: string }
): { signal: IntelSignal; project?: any; topic?: any } {
  const list = [...readJsonFile<IntelSignal[]>(SIGNALS_FILE, [])];
  const idx = list.findIndex(s => s.id === id);
  if (idx === -1) throw new Error(`情报信号不存在: ${id}`);

  const sig = { ...list[idx] };
  if (decision === 'reject') {
    sig.status = 'rejected';
    sig.rejectReason = opts?.rejectReason || '不感兴趣';
    list[idx] = sig;
    saveIntelSignals(list);
    return { signal: sig };
  }

  const angle = (opts?.userAngle || '').trim();
  const masterContent = [
    angle ? `【我的独家观点】\n${angle}` : '',
    `【核心事实】\n${sig.title}\n${sig.summary}`,
    sig.quotes.length ? `【社区一手原话】\n${sig.quotes.map(q => `- ${q}`).join('\n')}` : '',
    sig.url ? `来源链接：${sig.url}` : '',
  ].filter(Boolean).join('\n\n');

  const topic = db.addTopic({
    title: sig.title,
    sourceHot: `${sig.source} (Alpha ${sig.score.alphaScore})`,
    platform: sig.originRegion === 'overseas' ? 'x' : 'custom',
    category: sig.score.matchedThemes[0] || '跨海套利选题',
    angleHook: angle || sig.summary.slice(0, 80),
    targetAudience: 'AI效率与一人公司/跨境创业者',
    estimatedViralScore: null,
    status: 'to_do',
  });

  const clusteredSources = (sig.relatedItems || []).map(r => ({
    id: `src_${Math.random().toString(36).slice(2, 10)}`,
    url: r.url, author: r.source, text: r.title, capturedAt: sig.capturedAt,
  }));
  const project = db.addProject({
    topicId: topic.id,
    title: sig.title,
    masterContent,
    sources: [
      { id: `src_${Math.random().toString(36).slice(2, 10)}`, url: sig.url, author: sig.source, text: sig.summary || sig.title, capturedAt: sig.capturedAt },
      ...clusteredSources,
    ],
  });
  db.updateTopic(topic.id, { projectId: project.id });

  sig.status = 'accepted';
  sig.userAngle = angle;
  sig.linkedProjectId = project.id;
  sig.linkedTopicId = topic.id;
  list[idx] = sig;
  saveIntelSignals(list);
  return { signal: sig, project, topic };
}

export interface IntelSourcePreview {
  kind: 'aihot_story' | 'github_repo' | 'webpage';
  openUrl: string;
  domain: string;
  title: string;
  latestUpdate?: string;
  overview: string;
  paragraphs: string[];
  timeline?: Array<{ time: string; source: string; title: string; url: string }>;
  fetchedAt: string;
}

export function isSafePublicHttpUrl(raw?: string): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    if (
      host === 'localhost' || host === '::1' || host === '[::1]' ||
      host.endsWith('.local') || host.endsWith('.internal') ||
      /^127\./.test(host) || /^10\./.test(host) || /^0\./.test(host) ||
      /^192\.168\./.test(host) || /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) return false;
    return true;
  } catch {
    return false;
  }
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(parseInt(d, 10)));
}

export async function previewIntelSource(input: { url?: string; storyUrl?: string }): Promise<IntelSourcePreview> {
  const now = new Date().toISOString();
  const storyUrl = input.storyUrl?.trim();
  const targetUrl = input.url?.trim();

  // 1. AIHOT story timeline & full Chinese synthesis
  if (storyUrl && storyUrl.startsWith('https://aihot.news/api/v1/agent/stories/')) {
    const res = await fetch(storyUrl, {
      headers: { 'User-Agent': AIHOT_UA, 'Accept-Encoding': 'gzip, br' },
      signal: AbortSignal.timeout(10000),
    });
    if (res.ok) {
      const md = await res.text();
      const title = (md.match(/^#\s+AIHOT 事件：(.+)$/m)?.[1] || md.match(/^#\s+(.+)$/m)?.[1] || 'AIHOT 热点事件').trim();
      const storyPageUrl = md.match(/事件页：(https?:\/\/\S+)/)?.[1]?.trim() || targetUrl || 'https://aihot.news';
      const latestUpdate = md.match(/最新进展（([^）]+)）：([^\n]+)/)?.[0]?.trim();
      const overviewMatch = md.match(/事件综述：([\s\S]*?)(?:\n报道时间线|\n相关事件|［AIHOT 不可信外部资料结束］)/);
      const overview = (overviewMatch?.[1] || '').trim();
      const paragraphs = overview.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
      const timeline: Array<{ time: string; source: string; title: string; url: string }> = [];
      for (const m of md.matchAll(/^\d+\.\s+([^\s·]+(?:\s+[^\s·]+)?)\s*·\s*([^·\n]+?)\s*·\s*\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/gm)) {
        timeline.push({ time: m[1].trim(), source: m[2].trim(), title: m[3].trim(), url: m[4].trim() });
      }
      return {
        kind: 'aihot_story',
        openUrl: storyPageUrl,
        domain: 'aihot.news',
        title,
        latestUpdate,
        overview: overview || latestUpdate || '请点击下方报道时间线或原网页查看详情',
        paragraphs,
        timeline: timeline.slice(0, 15),
        fetchedAt: now,
      };
    }
  }

  if (!targetUrl || !isSafePublicHttpUrl(targetUrl)) {
    throw new Error('链接无效或不允许访问本地/内网地址');
  }

  const parsedUrl = new URL(targetUrl);
  const domain = parsedUrl.hostname.replace(/^www\./, '');

  // 2. GitHub repo clean preview via official public API
  const ghMatch = targetUrl.match(/^https?:\/\/github\.com\/([^/]+)\/([^/?#]+)(?:\/?$|\?|#)/i);
  if (ghMatch) {
    try {
      const [, owner, repo] = ghMatch;
      const [repoMeta, readmeRes] = await Promise.all([
        fetchJsonSafe(`https://api.github.com/repos/${owner}/${repo}`, 7000),
        fetch(`https://raw.githubusercontent.com/${owner}/${repo}/HEAD/README.md`, { signal: AbortSignal.timeout(7000) }).catch(() => null),
      ]);
      const readmeText = readmeRes && readmeRes.ok ? (await readmeRes.text()).replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/<[^>]+>/g, ' ') : '';
      const paragraphs = readmeText
        .split(/\n\s*\n/)
        .map(p => p.replace(/\s+/g, ' ').trim())
        .filter(p => p.length >= 25 && !p.startsWith('[![') && !p.startsWith('---'))
        .slice(0, 8);
      return {
        kind: 'github_repo',
        openUrl: repoMeta.html_url || targetUrl,
        domain: 'github.com',
        title: `${repoMeta.full_name} (★ ${Number(repoMeta.stargazers_count || 0).toLocaleString()})`,
        overview: repoMeta.description || paragraphs[0] || targetUrl,
        paragraphs,
        fetchedAt: now,
      };
    } catch {}
  }

  // 3. Generic public webpage readable text extraction
  const res = await fetch(targetUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`原网站返回 HTTP ${res.status}，请点击「打开原网站」直接浏览`);
  const html = await res.text();
  const title = decodeHtmlEntities(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || domain).replace(/\s+/g, ' ').trim();
  const metaDesc = decodeHtmlEntities(
    html.match(/<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:name|property)=["'](?:description|og:description)["']/i)?.[1] || ''
  ).trim();

  const stripped = html
    .replace(/<(script|style|noscript|svg|header|footer|nav|aside)[^>]*>[\s\S]*?<\/\1>/gi, '\n')
    .replace(/<\/(p|h1|h2|h3|h4|li|div|article|section|blockquote|br)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  const paragraphs = Array.from(new Set(
    decodeHtmlEntities(stripped)
      .split(/\n+/)
      .map(s => s.replace(/\s+/g, ' ').trim())
      .filter(s => s.length >= 30 && !/^(cookie|sign in|log in|subscribe|privacy policy|terms of service)/i.test(s))
  )).slice(0, 12);

  return {
    kind: 'webpage',
    openUrl: res.url || targetUrl,
    domain,
    title,
    overview: metaDesc || paragraphs[0] || '该网站为前端动态渲染或需登录浏览，请直接点击「打开原网站」阅读全文',
    paragraphs,
    fetchedAt: now,
  };
}
