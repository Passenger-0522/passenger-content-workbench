import type {
  Settings, PublicSettings, Topic, PersonaProfile, Post, TrendingItem, KpiStats, MatrixPack,
  BenchmarkAccount, ContentProject, PlatformVariant, PublishRecord, DashboardPublishStats,
  LeadRecord, ArticleSource, ArticleDeconstruction, RegisteredSkill, ImportReceipt,
  FollowerSnapshot, TwitterTweetItem, CopywritingCheckReport, BootstrapPayload,
  MaitianRuntimeStatus, MaitianLaunchChromeResult, MaitianLoginStatesResponse,
  MaitianValidationResult, MaitianBundleSummary, MaitianOpenPublishResult,
  MaitianAnalyticsPayload, MaitianCollectAnalyticsResult,
} from './types';
import type { RedactionReport, rulesSummary } from '../server/services/redaction-gateway';
import type { Group } from '../server/services/redaction/rules';
export type RuleSummary = ReturnType<typeof rulesSummary>;

const API_BASE = '/api';
let cachedAuthToken: string | null = null;
let gatewayAvailable = false;
let maitianAvailable = false;
let lastHandshakeAt = 0;
const missingGateway = () => new Error('当前本机服务未加载脱敏网关，已停止输出。请重启工作台服务后重试。');

async function getSessionToken(): Promise<string> {
  if (cachedAuthToken) return cachedAuthToken;
  try {
    const res = await window.fetch(`${API_BASE}/auth/token`, { cache: 'no-store', redirect: 'error' });
    if (res.ok) {
      const data = await res.json();
      if (data.token) {
        lastHandshakeAt = Date.now();
        gatewayAvailable = data.redactionGateway === 1;
        maitianAvailable = data.maitianFlow === 2;
        return (cachedAuthToken = data.token);
      }
    }
  } catch {}
  return '';
}

const outboundPath = /^\/api\/(?:publish\/|handoff\/export|sources\/[^/]+\/handoff|maitian\/(?:bundles\/(?:export|preview-cover|copy|article|write-article)|publish\/(?:open|autofill|release))|factory\/|matrix\/|video\/|twitter\/|copywriting\/|media\/tts|mobile-gateway\/cloud\/push|sync\/five-platforms\/run)/;

export async function request(url: string, init?: RequestInit): Promise<Response> {
  const method = (init?.method || 'GET').toUpperCase();
  const headers = new Headers(init?.headers || {});
  // The local service can keep running across a frontend build. Verify the
  // gateway version before exports and operations that can send content.
  if (!url.startsWith('/api/')) throw new Error('请求地址无效。');
  const guarded = /^\/api\/(?:export|redaction)\//.test(url) || (method !== 'GET' && (
    outboundPath.test(url) || (/^\/api\/(?:projects|posts)(?:\/|$)/.test(url) &&
      /"status"\s*:\s*"(?:ready|published)"/.test(String(init?.body)))
  ));
  if (method === 'GET' && !guarded && !headers.has('x-redaction-confirm')) return window.fetch(url, init);
  // This tab may have outlived a server upgrade. Re-check a cached legacy
  // handshake, while retaining the fail-closed gateway for all outputs.
  const needsMaitian = guarded && url.startsWith('/api/maitian/');
  const checkMaitian = () => {
    if (needsMaitian && !maitianAvailable) throw new Error('麦田分发服务尚未更新，请在原项目执行 npm run deploy:local 后刷新。');
  };
  if (guarded && cachedAuthToken && (!gatewayAvailable || (needsMaitian && !maitianAvailable))
      && Date.now() - lastHandshakeAt >= 2000) cachedAuthToken = null;
  const token = await getSessionToken();
  if (guarded && (!token || !gatewayAvailable)) throw missingGateway();
  checkMaitian();
  if (token) headers.set('x-workbench-token', token);
  const res = await window.fetch(url, { ...init, redirect: 'error', headers });
  if (res.status === 401 && cachedAuthToken) {
    cachedAuthToken = null;
    gatewayAvailable = false;
    const fresh = await getSessionToken();
    if (guarded && (!fresh || !gatewayAvailable)) throw missingGateway();
    checkMaitian();
    if (fresh) {
      headers.set('x-workbench-token', fresh);
      return window.fetch(url, { ...init, redirect: 'error', headers });
    }
  }
  return res;
}

async function call<T>(path: string, opts?: { method?: string; body?: unknown; errMsg?: string; fallback?: T }): Promise<T> {
  const init: RequestInit = opts?.method ? { method: opts.method } : {};
  if (opts?.body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(opts.body);
  }
  const res = await request(`${API_BASE}${path}`, init);
  if (!res.ok) {
    if (opts?.fallback !== undefined) return opts.fallback;
    const err = await res.json().catch(() => ({}));
    throw Object.assign(new Error(err.error || err.message || opts?.errMsg || `请求失败 (${res.status})`), { code: err.code });
  }
  return res.json();
}

export function localJson<T>(url: string, method: 'GET' | 'POST' | 'DELETE' = 'GET', body?: unknown): Promise<T> {
  if (!url.startsWith('/api/')) throw new Error('请求地址无效。');
  return call<T>(url.slice(API_BASE.length), { method, body });
}

const get = <T>(p: string, errMsg?: string) => call<T>(p, { errMsg });
const post = <T>(p: string, body?: unknown, errMsg?: string) => call<T>(p, { method: 'POST', body, errMsg });
const patch = <T>(p: string, body?: unknown, errMsg?: string) => call<T>(p, { method: 'PATCH', body, errMsg });
const put = <T>(p: string, body?: unknown, errMsg?: string) => call<T>(p, { method: 'PUT', body, errMsg });
const del = <T>(p: string, errMsg?: string) => call<T>(p, { method: 'DELETE', errMsg });
const qPort = (p?: number) => (p ? `?cdpPort=${encodeURIComponent(String(p))}` : '');

function saveDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement('a'), { href: url, download: filename }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function checkedTexts(texts: string[], channel: 'clipboard' | 'share' | 'download' = 'clipboard') {
  const result = await post<{ texts: string[] }>('/redaction/release', { texts, channel });
  if (result.texts?.length !== texts.length || result.texts.some(s => typeof s !== 'string')) throw new Error('脱敏复核未完成，已停止输出。');
  return result.texts;
}
export async function copyChecked(text: string) {
  const [safe] = await checkedTexts([text]);
  await navigator.clipboard.writeText(safe);
}
export async function downloadChecked(text: string, name: string) {
  const [safe, filename] = await checkedTexts([text, name], 'download');
  saveDownload(new Blob([safe], { type: 'text/markdown;charset=utf-8' }), filename);
}
export async function downloadExport(url: string, filename: string, confirmed = false) {
  if (!url.startsWith('/api/export/')) throw new Error('导出地址无效');
  const res = await request(url, { headers: confirmed ? { 'x-redaction-confirm': 'anonymize' } : {} });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw Object.assign(new Error(err.error || '导出失败'), { code: err.code });
  }
  if (res.headers.get('x-redaction-checked') !== '1') throw missingGateway();
  saveDownload(await res.blob(), filename);
}

export const api = {
  scanRedaction: (text: string) => post<RedactionReport>('/redaction/scan', { text }),
  anonymize: (text: string) => post<RedactionReport>('/redaction/anonymize', { text }),
  redactionRules: () => get<RuleSummary>('/redaction/rules'),
  editRedactionRules: (change: { action: 'add' | 'remove'; version: string; group: Group; word?: string; index?: number }) =>
    put<RuleSummary>('/redaction/rules', change),
  getSettings: () => get<PublicSettings>('/settings'),
  updateSettings: (s: Partial<Settings>) => post<PublicSettings>('/settings', s),
  getHealth: () => get<{ status: string; version: string; time: string; loopbackOnly: boolean }>('/health'),
  getBootstrap: () => get<BootstrapPayload>('/bootstrap', 'Bootstrap load failed'),

  checkCopywriting: (content: string, options?: { platform?: string; format?: string; checkOnline?: boolean }) =>
    post<{ success: boolean; report: CopywritingCheckReport }>('/copywriting/check', { content, ...options }, '文案检测失败'),
  cleanCopywriting: (content: string, options?: { platform?: string; format?: string; mergeFragmentedLines?: boolean; wocaoLead?: boolean }) =>
    post<{ success: boolean; cleaned: string; fixedItems: string[]; report: CopywritingCheckReport }>('/copywriting/clean', { content, ...options }, '文案净化失败'),

  captureChat: (rawInput: string, options?: { title?: string; sourceUrl?: string; platform?: string }) =>
    post<{ success: boolean; receipt: any; topic: Topic; project: ContentProject }>('/capture', { rawInput, ...options }, '对话捕获失败'),
  exportHandoffTask: (task: { projectId: string; taskType?: string; executionParty?: string; targetPlatform?: string; visualRequirements?: string; references?: string[] }) =>
    post<{ success: boolean; taskId: string; taskDir: string; manifestFile: string }>('/handoff/export', task, '导出任务失败'),
  getPendingHandoff: () => get<{ count: number; pendingImportIds: string[] }>('/handoff/pending'),
  importHandoff: (importId: string) => post<{ success: boolean; receipt: ImportReceipt }>(`/handoff/import/${importId}`, undefined, '导入产物包失败'),
  getReceipt: (importId: string) => get<ImportReceipt>(`/receipts/${importId}`, '获取回执失败'),
  getReceipts: () => call<ImportReceipt[]>('/receipts', { fallback: [] }),

  async uploadVideo(file: File, bundle?: MaitianBundleSummary) {
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    if (!file.size || !/^(mp4|mov|mkv|webm)$/.test(ext)) throw new Error('请选择 MP4、MOV、MKV 或 WebM 文件。');
    const query = new URLSearchParams({ ext });
    if (bundle) {
      query.set('bundle', bundle.bundleDir.split('/').pop()!);
      query.set('version', bundle.updatedAt);
    }
    const response = await request('/api/media/video?' + query.toString(), {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success) throw new Error(result.error || '视频接收失败，请检查本机工作台连接。');
    return result;
  },
  uploadMedia: (filename: string, data: string, type?: 'image' | 'video') => post<any>('/media/upload', { filename, data, type }, '上传素材失败'),
  composeImagesToVideo: (options: { imagePaths: string[]; durationPerImage?: number; musicPath?: string; outputFileName?: string }) =>
    post<any>('/media/image-combo', options),
  generateGeminiTts: (options: { text: string; voice?: string; style?: string; model?: 'gemini-3.8-flash-tts' | 'gemini-3.8-flash-lite-tts' }) =>
    post<{ success: boolean; audioPath?: string; audioUrl?: string; durationSec?: number; voice?: string; modelUsed?: string; authMode?: string; error?: string }>('/media/tts', options),

  getProjects: () => get<ContentProject[]>('/projects'),
  getProject: (id: string) => get<ContentProject>(`/projects/${id}`, '项目不存在'),
  createProject: (data: { title: string; masterContent: string; topicId?: string; sources?: any[] }) => post<ContentProject>('/projects', data, '创建项目失败'),
  updateProject: (id: string, updates: Partial<ContentProject>) => patch<ContentProject>(`/projects/${id}`, updates, '更新项目失败'),
  deleteProject: (id: string) => del<{ success: boolean; message: string }>(`/projects/${id}`, '删除项目失败'),
  addProjectRevision: (id: string, content: string, author: 'user' | 'gemini' | 'codex' | 'system' = 'user', changeNote?: string) =>
    post<ContentProject>(`/projects/${id}/revisions`, { content, author, changeNote }, '新增修订失败'),
  addVariant: (projectId: string, variant: Partial<PlatformVariant>) => post<PlatformVariant>(`/projects/${projectId}/variants`, variant, '添加平台版本失败'),
  updateVariant: (projectId: string, variantId: string, updates: Partial<PlatformVariant>) =>
    patch<PlatformVariant>(`/projects/${projectId}/variants/${variantId}`, updates, '更新平台版本失败'),

  confirmPublish: (projectId: string, variantId: string, externalUrl?: string) =>
    post<{ success: boolean; record: PublishRecord; isNewRecord: boolean }>('/publish/confirm', { projectId, variantId, externalUrl }, '确认发布失败'),
  getPublishDashboard: (dateKey?: string) => get<DashboardPublishStats>(dateKey ? `/publish/dashboard?dateKey=${dateKey}` : '/publish/dashboard'),
  getPublishRecords: () => get<PublishRecord[]>('/publish/records'),

  getLeads: () => get<LeadRecord[]>('/leads'),
  createLead: (lead: Partial<LeadRecord>) => post<LeadRecord>('/leads', lead, '创建线索失败'),
  updateLead: (id: string, updates: Partial<LeadRecord>) => patch<LeadRecord>(`/leads/${id}`, updates, '更新线索失败'),

  getSources: () => get<ArticleSource[]>('/sources'),
  createSource: (source: Partial<ArticleSource>) => post<ArticleSource>('/sources', source, '保存来源文章失败'),
  deconstructSource: (id: string, decon: Partial<ArticleDeconstruction>) => post<ArticleDeconstruction>(`/sources/${id}/deconstruct`, decon, '文章拆解失败'),
  convertSourceToTopic: (id: string, options?: { title?: string; angleHook?: string; deconstructionId?: string }) =>
    post<Topic>(`/sources/${id}/convert-to-topic`, options || {}, '转化选题失败'),
  exportSourceHandoff: (id: string) => post<any>(`/sources/${id}/handoff`, undefined, '导出拆解任务失败'),

  getSkills: () => get<RegisteredSkill[]>('/skills'),
  createBackup: () => post<{ success: boolean; backupDir: string; timestamp: string }>('/backup'),
  restoreBackup: (timestamp: string) => post<{ success: boolean; message: string; restoredDir: string }>('/restore', { timestamp }),

  getTrends: (platform = 'douyin', query?: string) =>
    get<{ source: string; data: TrendingItem[]; configured?: boolean; status?: string; message?: string }>(`/trends?platform=${platform}${query ? `&q=${encodeURIComponent(query)}` : ''}`),
  getTopics: (status?: string) => get<Topic[]>(status ? `/topics?status=${status}` : '/topics'),
  mineTopics: (trends: string[], count = 8) => post<{ success: boolean; topics: Topic[] }>('/topics/mine', { trends, count }, '选题挖掘失败'),
  createTopic: (topicData: Partial<Topic>) => post<Topic>('/topics', topicData),
  updateTopic: (id: string, updates: Partial<Topic>) => patch<Topic>(`/topics/${id}`, updates),
  deleteTopic: (id: string) => del<{ success: boolean }>(`/topics/${id}`),
  generateOutlines: (topicId: string) => post<{ success: boolean; outlines: any[]; topic: Topic }>(`/topics/${topicId}/generate-outlines`, undefined, '思路生成失败'),

  getPersona: () => get<PersonaProfile>('/persona'),
  updatePersona: (updates: Partial<PersonaProfile>) => post<PersonaProfile>('/persona', updates),
  addHistoricalSample: (sample: { title: string; content: string; likesOrStats?: string }) => post<PersonaProfile>('/persona/samples', sample),
  deleteHistoricalSample: (sampleId: string) => del<PersonaProfile>(`/persona/samples/${sampleId}`),
  extractPersona: () => post<{ success: boolean; persona: PersonaProfile }>('/persona/extract', undefined, '提取口吻失败'),

  getPosts: (dateKey?: string) => get<Post[]>(dateKey ? `/posts?dateKey=${dateKey}` : '/posts'),
  generatePost: (topicId: string, outline?: any) => post<{ success: boolean; post: Post }>('/posts/generate', { topicId, outline }, '文案生成失败'),
  batchGeneratePosts: (topicIds: string[], applyLessAiTone = true) =>
    post<{ success: boolean; count: number; posts: Post[]; kpiStats: KpiStats }>('/posts/batch-generate', { topicIds, applyLessAiTone }, '批量生成失败'),
  polishPost: (content: string, instruction: string) => post<{ success: boolean; polished: string }>('/posts/polish', { content, instruction }, '润色失败'),
  cleanWithLessAiTone: (content: string) => post<{ success: boolean; polished: string; report?: any }>('/posts/less-ai-tone', { content }, '去 AI 味净化失败'),
  getSkillInfo: () => get<{ installed: boolean; name: string; displayName: string; corpusSize: string; rulesCount: number; hasDocumentation: boolean }>('/skill/less-ai-tone'),
  updatePost: (id: string, updates: Partial<Post>) => patch<Post>(`/posts/${id}`, updates),
  deletePost: (id: string) => del<{ success: boolean }>(`/posts/${id}`),

  getKpiStats: () => get<{ today: DashboardPublishStats; history: any[] }>('/kpi'),
  getExportUrl: () => `${API_BASE}/export/today`,

  generateMatrixPack: (sourceTitle: string, sourceContent: string, postId?: string) =>
    post<{ success: boolean; pack: MatrixPack }>('/matrix/generate', { sourceTitle, sourceContent, postId }, '生成全矩阵物料失败'),
  getMatrixPacks: () => get<MatrixPack[]>('/matrix'),
  getMatrixPack: (id: string) => get<MatrixPack>(`/matrix/${id}`),
  saveMatrixPack: (id: string, updates: Partial<MatrixPack>) => post<{ success: boolean; pack: MatrixPack }>(`/matrix/${id}`, updates),
  deleteMatrixPack: (id: string) => del<{ success: boolean }>(`/matrix/${id}`),
  getMatrixExportUrl: (id: string) => `${API_BASE}/export/matrix/${id}`,

  getBenchmarks: () => get<BenchmarkAccount[]>('/benchmarks'),
  createBenchmark: (data: Partial<BenchmarkAccount>) => post<{ success: boolean; account: BenchmarkAccount }>('/benchmarks', data, '添加账号失败'),
  addFollowerSnapshot: (accountId: string, snapshot: Partial<FollowerSnapshot>) => post<BenchmarkAccount>(`/benchmarks/${accountId}/snapshot`, snapshot, '添加粉丝快照失败'),
  upsertBenchmarkWork: (accountId: string, work: { workId?: string; title: string; url?: string; likes: number; favorites?: number; comments?: number; shares?: number; views?: number; publishTime?: string }) =>
    post<any>(`/benchmarks/${accountId}/works`, work, '录入/更新对标作品失败'),
  getVelocityRadar: (params?: { windowHours?: number; platform?: string; origin?: 'all' | 'benchmark' | 'self'; accountId?: string; minLikes?: number; minBreakout?: number; limit?: number }) => {
    const q = new URLSearchParams();
    if (params?.windowHours !== undefined) q.set('windowHours', String(params.windowHours));
    if (params?.platform) q.set('platform', params.platform);
    if (params?.origin) q.set('origin', params.origin);
    if (params?.accountId) q.set('accountId', params.accountId);
    if (params?.minLikes !== undefined) q.set('minLikes', String(params.minLikes));
    if (params?.minBreakout !== undefined) q.set('minBreakout', String(params.minBreakout));
    if (params?.limit !== undefined) q.set('limit', String(params.limit));
    const qs = q.toString();
    return get<any>(`/radar/velocity${qs ? `?${qs}` : ''}`, '加载起量增速雷达失败');
  },
  recordRadarSnapshots: (items: Array<{ accountId: string; workId: string; likes?: number; favorites?: number; comments?: number; shares?: number; views?: number }>) =>
    post<{ success: boolean; written: number; skipped: number }>('/radar/snapshots', { items }, '写入指标快照失败'),
  updateBenchmark: (id: string, updates: Partial<BenchmarkAccount>) => put<{ success: boolean; account: BenchmarkAccount }>(`/benchmarks/${id}`, updates),
  deleteBenchmark: (id: string) => del<{ success: boolean }>(`/benchmarks/${id}`),
  syncBenchmarks: () => post<{ success: boolean; accounts: BenchmarkAccount[] }>('/benchmarks/sync'),

  getSchedulerStatus: () => get<any>('/scheduler/status'),
  saveSchedulerConfig: (config: any) => post<any>('/scheduler/config', config),
  runSchedulerNow: (force = true) => post<any>('/scheduler/run-now', { force }),

  getTwitterTweets: () => get<TwitterTweetItem[]>('/twitter/tweets'),
  createTwitterTweet: (data: { content: string; format?: 'short_post' | 'long_post' | 'thread' | 'quote' | 'long_article'; threadPosts?: string[]; tags?: string[]; status?: 'draft' | 'ready' | 'published'; plannedPublishDate?: string; sourceProjectId?: string; quoteUrl?: string }) =>
    post<{ success: boolean; project: ContentProject; variant: PlatformVariant }>('/twitter/tweets', data, '创建推文失败'),
  updateTwitterTweet: (projectId: string, variantId: string, updates: Partial<PlatformVariant>) =>
    patch<PlatformVariant>(`/twitter/tweets/${projectId}/${variantId}`, updates, '更新推文失败'),
  deleteTwitterTweet: (projectId: string, variantId: string) => del<{ success: boolean; message: string }>(`/twitter/tweets/${projectId}/${variantId}`, '删除推文失败'),
  syncProjectToTwitter: (data: { projectId: string; mode: 'raw' | 'thread' | 'gemini_condense'; plannedPublishDate?: string }) =>
    post<{ success: boolean; project: ContentProject; variant: PlatformVariant }>('/twitter/sync', data, '同步推特失败'),
  recordTwitterPublish: (projectId: string, variantId: string) => post<any>('/twitter/publish', { projectId, variantId }, '记录发布失败'),
  getExternalXSyncStatus: () => get<any>('/twitter/sync-external/status', '获取站外 X 同步状态失败'),
  saveExternalXSyncConfig: (config: { xHandle?: string; preferredChannel?: 'grok_cli' | 'maitian_chrome'; nightlyAutoEnabled?: boolean; nightlyHour?: number; nightlyMinute?: number; feedWriteLikeMe?: boolean }) =>
    post<any>('/twitter/sync-external/config', config, '保存站外 X 同步配置失败'),
  runExternalXSync: (options?: { xHandle?: string; channel?: 'grok_cli' | 'maitian_chrome'; days?: number; feedWriteLikeMe?: boolean; cdpPort?: number }) =>
    post<any>('/twitter/sync-external/run', options || {}, '同步站外已发 X 推文失败'),

  getMaitianStatus: (cdpPort?: number) => get<MaitianRuntimeStatus>(`/maitian/status${qPort(cdpPort)}`, '获取麦田运行状态失败'),
  launchMaitianChrome: (options?: { cdpPort?: number; openLoginTabs?: boolean; loginPlatforms?: string[]; urls?: string[] }) =>
    post<MaitianLaunchChromeResult>('/maitian/chrome/launch', options || {}, '启动麦田专用 Chrome 失败'),
  getMaitianChromeLogins: (cdpPort?: number, platforms?: string[]) => {
    const params = new URLSearchParams(qPort(cdpPort));
    if (platforms?.length) params.set('platforms', platforms.join(','));
    return get<MaitianLoginStatesResponse>('/maitian/chrome/logins?' + params, '检测平台登录态失败');
  },
  validateMaitianBundle: (payload: Record<string, any>) => post<MaitianValidationResult>('/maitian/bundles/validate', payload, '麦田合规校验失败'),
  async getMaitianBundles(): Promise<MaitianBundleSummary[]> {
    const data = await call<any>('/maitian/bundles', { errMsg: '读取本机工程包失败。' });
    return Array.isArray(data) ? data : Array.isArray(data?.bundles) ? data.bundles : [];
  },
  exportMaitianBundle: (options: { projectId: string; forArticle?:boolean; expectedUpdatedAt?: string; schedule?: string; episode?: number; requiredTags?: string[]; platforms?: string[]; redactionConfirmed?: boolean }) =>
    post<MaitianBundleSummary>('/maitian/bundles/export', options, '编译麦田发布工程包失败'),
  openMaitianPublishTabs: (options: { bundleDir: string; platforms?: string[]; cdpPort?: number }) =>
    post<MaitianOpenPublishResult>('/maitian/publish/open', options, '拉起平台上传页面失败'),
  getMaitianAnalytics: (cdpPort?: number) => get<MaitianAnalyticsPayload>(`/maitian/analytics${qPort(cdpPort)}`, '获取全平台长势数据失败'),
  collectMaitianAnalytics: (options?: { platforms?: string[]; xHandle?: string; cdpPort?: number }) =>
    post<MaitianCollectAnalyticsResult>('/maitian/collect', options || {}, '采集创作者后台数据失败'),

  // 100x Autonomous Factory & Self-Evolving Skill Engine
  getFactoryOverview: () => get<any>('/factory/overview', '加载自治工厂总览失败'),
  saveFactoryHunterConfig: (config: { enabled?: boolean; scheduledHour?: number; scheduledMinute?: number; tracks?: string[]; includeTikHub?: boolean }) =>
    post<any>('/factory/hunter/config', config, '保存每日自动寻题配置失败'),
  runFactoryIntelSweep: (options?: { query?: string; tracks?: string[]; includeTikHub?: boolean }) => post<any>('/factory/intel/sweep', options || {}, '每日自动寻题扫描失败'),
  researchCustomTopic: (topic: string, options?: { includeTikHub?: boolean }) => post<any>('/factory/research', { topic, ...options }, '全网深搜选题失败'),
  adoptResearchDossier: (payload: { topic: string; userAngle?: string; evidence: any[] }) => post<any>('/factory/research/adopt', payload, '采纳证据包立项失败'),
  ingestFactorySignal: (signal: { title: string; summary?: string; url?: string; originRegion?: 'overseas' | 'domestic' }) =>
    post<any>('/factory/intel/ingest', signal, '录入情报信号失败'),
  previewFactorySource: (payload: { url?: string; storyUrl?: string }) =>
    post<any>('/factory/intel/preview', payload, '拉取原文内容预览失败'),
  triageFactorySignal: (id: string, payload: { decision: 'accept' | 'reject'; userAngle?: string; rejectReason?: string; banKeyword?: string }) =>
    post<any>(`/factory/intel/${id}/triage`, payload, '选题裁决失败'),
  compileFactoryParallel: (payload: { projectId?: string; title?: string; masterContent?: string; userAngle?: string; platforms?: string[]; hookId?: string; useModel?: boolean; model?: string; exportMaitian?: boolean }) =>
    post<any>('/factory/compile', payload, '100x 并发编译失败'),
  generateFactoryCover: (payload: { prompt: string; aspectRatio?: '16:9' | '4:3' | '3:4' | '1:1'; projectId?: string }) =>
    post<any>('/factory/cover/generate', payload, 'Gemini 封面生成失败'),
  recordFactoryEditDiff: (payload: { aiDraft: string; userFinal: string; platform: string; projectId?: string; variantId?: string; hookType?: string; autoApply?: boolean }) =>
    post<any>('/factory/evolve/diff', payload, '改稿 Diff 蒸馏失败'),
  promoteVoiceExemplar: (payload: { text: string; platform?: string; hookType?: string; sourceUrl?: string }) =>
    post<any>('/factory/evolve/exemplar', payload, '收录 write-like-me 范本失败'),
  removeVoiceExemplar: (id: string) =>
    del<any>(`/factory/evolve/exemplar/${id}`, '移除 write-like-me 范本失败'),
  analyzeFactoryTelemetry: () => post<any>('/factory/evolve/analyze', {}, '流量归因分析失败'),
  applyEvolutionProposal: (id: string) => post<any>(`/factory/evolve/proposals/${id}/apply`, {}, '应用 Skill 进化提案失败'),
  dismissEvolutionProposal: (id: string) => post<any>(`/factory/evolve/proposals/${id}/dismiss`, {}, '忽略进化提案失败'),

  // Video URL -> Transcript -> Multi-Platform Rewrite Pipeline
  getVideoTranscripts: () => get<any>('/video/transcripts', '加载视频口播记录失败'),
  extractVideoTranscript: (payload: { input: string; proofread?: boolean; preferSubtitles?: boolean; useBrowserCookies?: boolean; saveToSources?: boolean }) =>
    post<{ success: boolean; record: any }>('/video/transcribe', payload, '提取视频口播失败'),
  compileVideoTranscript: (payload: { transcriptId?: string; title?: string; transcript?: string; url?: string; author?: string; userAngle?: string; platforms?: string[]; useModel?: boolean; model?: string; exportMaitian?: boolean }) =>
    post<any>('/video/transcripts/compile', payload, '口播一键改写多平台失败'),
  deleteVideoTranscript: (id: string) => del<{ success: boolean }>(`/video/transcripts/${id}`, '删除口播记录失败'),
};
