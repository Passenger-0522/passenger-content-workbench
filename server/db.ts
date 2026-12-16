import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

// ==========================================
// 0. High-Speed Stat-Validated Cache & Atomic IO
// ==========================================
interface FileCacheEntry {
  mtimeMs: number;
  size: number;
  value: any;
}

const fileCache = new Map<string, FileCacheEntry>();
let projectIndexCache: {
  key: string;
  projects: ContentProject[];
  byId: Map<string, ContentProject>;
} | null = null;
let statsCache: { key: string; value: any } | null = null;
let legacySyncedDirs = new Map<string, { postsMtimeMs: number; dataDir: string }>();

export function invalidateDbCache() {
  fileCache.clear();
  projectIndexCache = null;
  statsCache = null;
  legacySyncedDirs.clear();
}

export function getDataDir(): string {
  const dir = path.resolve(process.env.WORKBENCH_DATA_DIR || process.env.DATA_DIR || path.resolve(process.cwd(), 'data'));
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getFilePath(filename: string) {
  return path.join(getDataDir(), filename);
}

function statKey(filePath: string): string {
  try {
    const st = fs.statSync(filePath);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return 'missing';
  }
}

export function readJsonFile<T>(filename: string, defaultValue: T): T {
  const filePath = getFilePath(filename);
  let st: fs.Stats;
  try {
    st = fs.statSync(filePath);
  } catch (err: any) {
    if (err?.code === 'ENOENT') {
      try {
        fs.writeFileSync(filePath, JSON.stringify(defaultValue, null, 2), 'utf-8');
        const newSt = fs.statSync(filePath);
        fileCache.set(filePath, { mtimeMs: newSt.mtimeMs, size: newSt.size, value: defaultValue });
      } catch {}
      return defaultValue;
    }
    throw err;
  }

  const cached = fileCache.get(filePath);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
    return cached.value as T;
  }

  const content = fs.readFileSync(filePath, 'utf-8');
  try {
    const parsed = JSON.parse(content) as T;
    fileCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, value: parsed });
    return parsed;
  } catch (error: any) {
    fileCache.delete(filePath);
    console.error(`Database corruption detected in ${filename}:`, error);
    throw new Error(`Database corruption detected in ${filename}: ${error.message}. Halting to preserve data.`);
  }
}

export function writeJsonFile<T>(filename: string, data: T): void {
  const dir = getDataDir();
  const filePath = path.join(dir, filename);
  const tmpPath = `${filePath}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
    fs.renameSync(tmpPath, filePath);
    const st = fs.statSync(filePath);
    fileCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, value: data });
    if (filename === 'projects.json') projectIndexCache = null;
    statsCache = null;
  } catch (error) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
    console.error(`Error writing ${filename}:`, error);
    throw error;
  }
}

const shanghaiFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' });

export function getShanghaiDateKey(date = new Date()): string {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
  return shanghaiFmt.format(date);
}

const UNIT_MULT: Record<string, number> = {
  '亿': 1e8,
  '万': 1e4,
  w: 1e4,
  W: 1e4,
  '千': 1e3,
  k: 1e3,
  K: 1e3,
};

export function parseFansCount(raw?: string): { count: number | null; precision: 'exact' | 'approximate' | 'unknown' } {
  if (!raw || typeof raw !== 'string') return { count: null, precision: 'unknown' };
  const cleaned = raw.trim().replace(/,/g, '');
  if (!cleaned || cleaned === '未知' || cleaned.startsWith('-')) {
    return { count: null, precision: 'unknown' };
  }
  // Decimal/integer with Chinese or Latin unit suffix (e.g. "3.7万", "1.5k", "约2.3W粉")
  const unitMatch = cleaned.match(/^(?:约\s*)?(\d+(?:\.\d+)?)\s*([亿万wW千kK])(?:\+|\s*粉?)?$/);
  if (unitMatch) {
    const val = Number(unitMatch[1]);
    const mult = UNIT_MULT[unitMatch[2]];
    if (Number.isFinite(val) && mult) {
      return { count: Math.round(val * mult), precision: 'approximate' };
    }
  }
  // Exact or approximate plain integer (e.g. "12450", "约1000", "500+")
  const intMatch = cleaned.match(/^(约\s*)?(\d+)(\+)?(?:\s*粉?)?$/);
  if (intMatch) {
    const val = parseInt(intMatch[2], 10);
    if (Number.isSafeInteger(val) && val >= 0) {
      const approx = Boolean(intMatch[1] || intMatch[3]);
      return { count: val, precision: approx ? 'approximate' : 'exact' };
    }
  }
  return { count: null, precision: 'unknown' };
}

function copyDirRecursive(src: string, dest: string) {
  if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === 'backups') continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirRecursive(srcPath, destPath);
    else if (entry.isFile()) fs.copyFileSync(srcPath, destPath);
  }
}

const uid = (prefix: string) => `${prefix}_${Math.random().toString(36).slice(2, 10)}`;

// ==========================================
// 1. Domain Interfaces
// ==========================================
export interface PlatformTargets { x: number; xiaohongshu: number; gzh: number; douyin: number; channels: number }
export interface Settings {
  geminiApiKey: string;
  geminiBaseUrl: string;
  geminiModel: string;
  tikhubApiKey: string;
  tikhubBaseUrl: string;
  dailyKpiTarget: number;
  niche: string;
  targets: PlatformTargets;
}
export interface PublicSettings {
  geminiConfigured: boolean;
  tikhubConfigured: boolean;
  geminiBaseUrl: string;
  geminiModel: string;
  tikhubBaseUrl: string;
  dailyKpiTarget: number;
  niche: string;
  targets: PlatformTargets;
}
export type TopicStatus = 'pending' | 'to_do' | 'in_progress' | 'done' | 'deferred' | 'abandoned';
export interface Topic {
  id: string;
  title: string;
  sourceHot: string;
  platform: 'douyin' | 'xiaohongshu' | 'weibo' | 'tiktok' | 'custom' | 'x';
  category: string;
  angleHook: string;
  targetAudience: string;
  estimatedViralScore: number | null;
  status: TopicStatus;
  sourceId?: string;
  sourceVersionId?: string;
  projectId?: string;
  deconstructionId?: string;
  outlines?: Array<{ id: string; name: string; hook: string; points: string[]; cta: string }>;
  selectedOutline?: { id: string; name: string; hook: string; points: string[]; cta: string; customNotes?: string };
  createdAt: string;
  updatedAt: string;
}
export interface MasterDraftRevision {
  rev: number;
  content: string;
  createdAt: string;
  locked: boolean;
  author: 'user' | 'gemini' | 'codex' | 'system';
  changeNote?: string;
}
export interface ContentSource { id: string; url?: string; author?: string; text: string; capturedAt: string; canonicalId?: string }
export interface ChannelsCoverProfile {
  name: string;
  usage: 'channels_vertical' | 'channels_horizontal' | string;
  targetRatio: string;
  targetWidth: number;
  targetHeight: number;
  assignedCoverId?: string;
}
export interface VariantCover {
  id: string;
  name: string;
  usage: 'primary' | 'channels_vertical' | 'channels_horizontal' | 'card' | 'poster' | 'body_image';
  ratio: string;
  url: string;
  prompt: string;
  skillId?: string;
  verifiedOnDisk?: boolean;
  width?: number;
  height?: number;
  layoutNotes?: string;
  headline?: string;
  subheadline?: string;
  needsReview?: boolean;
}
export type PlatformType = 'x' | 'xiaohongshu' | 'gzh' | 'douyin' | 'channels';
export type VariantFormat =
  | 'short_post' | 'long_post' | 'quote' | 'repost' | 'thread' | 'long_article'
  | 'image_text' | 'video' | 'article' | 'image_card' | 'image_combo' | 'mini_image';
export interface PlatformVariant {
  id: string;
  projectId: string;
  platform: PlatformType;
  format: VariantFormat;
  title: string;
  candidateTitles: string[];
  content: string;
  cardTexts?: string[];
  tags: string[];
  covers: VariantCover[];
  threadPosts?: string[];
  videoUrl?: string;
  videoPath?: string;
  videoId?: string;
  videoName?: string;
  duration?: number;
  bodyImages?: Array<{ id: string; url: string; name?: string; positionMarker?: string; width?: number; height?: number }>;
  channelsProfiles?: ChannelsCoverProfile[];
  cardPageTexts?: Record<string, string>;
  plannedPublishDate?: string;
  status: 'draft' | 'ready' | 'published';
  createdAt: string;
  updatedAt: string;
  publishedAt?: string;
  notes?: string;
}
export interface ContentProject {
  id: string;
  topicId?: string;
  title: string;
  masterDraft: { currentRev: number; revisions: MasterDraftRevision[] };
  sources: ContentSource[];
  status: 'draft' | 'in_progress' | 'ready' | 'published';
  variants: PlatformVariant[];
  isLegacyDraft?: boolean;
  sourceFile?: string;
  baseVideo?: { id: string; url: string; path: string; name: string };
  createdAt: string;
  updatedAt: string;
}
export interface PublishRecord {
  id: string;
  projectId: string;
  variantId: string;
  platform: PlatformType;
  format: VariantFormat;
  title: string;
  publishedAt: string;
  confirmedBy: 'user';
  externalUrl?: string;
}
export type LeadType = 'commercial_order' | 'consulting' | 'coaching' | 'platform_incentive';
export interface LeadRecord {
  id: string;
  type: LeadType;
  title: string;
  clientOrPlatform: string;
  amount: number | null;
  amountUnknown: boolean;
  status: 'inquiry' | 'negotiating' | 'confirmed' | 'delivered' | 'paid';
  platform?: PlatformType;
  relatedProjectId?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}
export interface FollowerSnapshot {
  id: string;
  fansCountRaw: string;
  fansCount: number | null;
  precision: 'exact' | 'approximate' | 'unknown';
  observedAt: string;
  source: 'manual' | 'tikhub_api' | 'import';
  error?: string;
}
export interface BenchmarkWork {
  id: string;
  title: string;
  publishTime: string;
  likes: number;
  favorites: number;
  shares: number;
  comments: number;
  multiplier: number;
  isViral: boolean;
  platform?: string;
  url?: string;
}
export interface BenchmarkAccount {
  id: string;
  name: string;
  type: 'benchmark' | 'mentor';
  platform: PlatformType | 'all';
  handleOrId?: string;
  profileUrl?: string;
  contentDirection?: string;
  whyBenchmark?: string;
  watchLevel?: 'high' | 'normal' | 'low';
  fansCount?: string;
  snapshots: FollowerSnapshot[];
  latestSnapshot?: FollowerSnapshot;
  earliestSampleTime?: string;
  verifiedAccountCreationDate?: string;
  isLegacyUnverified?: boolean;
  worksCount: number;
  viralCount: number;
  medianEngagement: number;
  lastSyncedAt: string;
  trendData: number[];
  works?: BenchmarkWork[];
}
export interface SourceCaptureVersion {
  versionId: string;
  rawText: string;
  contentHash: string;
  capturedAt: string;
  method: string;
  readabilityStatus: 'full' | 'partial' | 'link_only';
  source?: string;
}
export interface ArticleDeconstruction {
  id: string;
  sourceVersionId?: string;
  sourceContentHash?: string;
  audience: string;
  topicHook: string;
  structure: string;
  evidence: string;
  rhythm: string;
  visuals: string;
  ending: string;
  actionablePoints: string[];
  candidateTopicId?: string;
  createdAt: string;
}
export interface ArticleSource {
  id: string;
  url: string;
  canonicalId: string;
  title?: string;
  author: string;
  publishTime?: string;
  rawMarkdown: string;
  readabilityStatus: 'full' | 'partial' | 'link_only';
  capturedAt: string;
  firstCapturedAt?: string;
  latestCapturedAt?: string;
  currentVersionId?: string;
  currentContentHash?: string;
  versions?: SourceCaptureVersion[];
  bookmarkReason?: string;
  isBenchmarkArticle: boolean;
  deconstructions: ArticleDeconstruction[];
}
export interface RegisteredSkill {
  skillId: string;
  name: string;
  path: string;
  purpose: string;
  executionParty: 'gemini' | 'codex' | 'local_script' | 'hybrid';
  verificationStatus: 'verified' | 'doc_checked' | 'script_ready' | 'unconfigured';
  supportedRatios: string[];
  allowsCopyModification: boolean;
  costPath: 'subscription_quota' | 'local_free' | 'model_api';
  lastVerifiedAt?: string;
}
export interface MatrixPack {
  id: string;
  sourceTitle: string;
  sourceContent: string;
  postId?: string;
  createdAt: string;
  updatedAt: string;
  platforms: { wechatArticle: any; wechatChannels: any; douyin: any; xiaohongshu: any; twitter: any };
}
export interface PersonaProfile {
  name: string;
  bio: string;
  toneStyle: string;
  vocabularyTraits: string[];
  structureHabits: string[];
  punctuationEmojiHabits: string;
  openingStyle: string;
  closingStyle: string;
  systemPromptTemplate: string;
  historicalSamples: Array<{ id: string; title: string; content: string; likesOrStats?: string; date?: string }>;
}
export interface Post {
  id: string;
  topicId?: string;
  title: string;
  candidateTitles: string[];
  content: string;
  tags: string[];
  wordCount: number;
  status: 'draft' | 'completed' | 'published';
  createdAt: string;
  updatedAt: string;
  dateKey: string;
}
export interface KpiDayRecord { dateKey: string; target: number; completedCount: number; postIds: string[] }

// ==========================================
// 2. Project Normalization & Cached Legacy Sync
// ==========================================
const VALID_PLATFORMS = new Set<PlatformType>(['x', 'xiaohongshu', 'gzh', 'douyin', 'channels']);
const DEFAULT_FORMAT_BY_PLATFORM: Record<string, VariantFormat> = {
  x: 'short_post', xiaohongshu: 'image_text', gzh: 'article', douyin: 'video', channels: 'video',
};

function normalizeProjectSchema(raw: any): { project: ContentProject; mutated: boolean } {
  let mutated = false;
  const now = new Date().toISOString();
  const createdAt = raw?.createdAt || now;
  const updatedAt = raw?.updatedAt || createdAt;
  const projId = raw?.id || uid('proj');

  let masterDraft = raw?.masterDraft;
  if (typeof masterDraft === 'string' || !masterDraft || !Array.isArray(masterDraft.revisions)) {
    const contentStr = typeof masterDraft === 'string' ? masterDraft : typeof masterDraft?.content === 'string' ? masterDraft.content : '';
    masterDraft = { currentRev: 1, revisions: [{ rev: 1, content: contentStr, createdAt, locked: false, author: 'user', changeNote: '历史数据结构自动规范化' }] };
    mutated = true;
  }

  let variants: PlatformVariant[] = [];
  if (Array.isArray(raw?.variants)) {
    variants = raw.variants.map((v: any, idx: number) => {
      let plat: PlatformType = v?.platform;
      if (!VALID_PLATFORMS.has(plat)) {
        mutated = true;
        plat = (v?.type === 'tweet' || v?.platform === 'twitter') ? 'x'
          : (v?.platform === 'wechat' || v?.platform === 'custom' || String(v?.content || '').length > 500) ? 'gzh' : 'x';
      }
      const fmt: VariantFormat = v?.format || DEFAULT_FORMAT_BY_PLATFORM[plat] || 'short_post';
      const titleStr: string = v?.title || v?.name || v?.style || raw?.title || `变体 ${idx + 1}`;
      const statusVal = ['draft', 'ready', 'published'].includes(v?.status) ? v.status : 'draft';
      if (!v?.format || !v?.title || !v?.status || !Array.isArray(v?.covers) || !Array.isArray(v?.tags)) mutated = true;
      return {
        ...v,
        id: v?.id || `var_${projId}_${idx}`,
        projectId: v?.projectId || projId,
        platform: plat,
        format: fmt,
        title: titleStr,
        candidateTitles: Array.isArray(v?.candidateTitles) ? v.candidateTitles : [titleStr],
        content: typeof v?.content === 'string' ? v.content : '',
        status: statusVal,
        covers: Array.isArray(v?.covers) ? v.covers : [],
        tags: Array.isArray(v?.tags) ? v.tags : [],
        createdAt: v?.createdAt || createdAt,
        updatedAt: v?.updatedAt || updatedAt,
      };
    });
  } else if (raw?.variants && typeof raw.variants === 'object') {
    for (const [platKey, val] of Object.entries(raw.variants)) {
      if (!val) continue;
      const plat = (VALID_PLATFORMS.has(platKey as PlatformType) ? platKey : 'x') as PlatformType;
      const contentStr = typeof val === 'string' ? val : (val as any)?.content || '';
      const firstHeading = contentStr.split('\n').map((l: string) => l.trim()).find((l: string) => l.length > 0 && !l.startsWith('---'));
      const varTitle = (typeof val === 'object' && (val as any)?.title) || (firstHeading ? firstHeading.replace(/^[#>\s]+/, '').slice(0, 50) : raw?.title) || '未命名变体';
      variants.push({
        id: `var_${projId}_${platKey}`, projectId: projId, platform: plat,
        format: DEFAULT_FORMAT_BY_PLATFORM[plat] || 'short_post', title: varTitle, candidateTitles: [varTitle],
        content: contentStr, tags: [], covers: [], status: 'draft', createdAt, updatedAt,
      });
    }
    mutated = true;
  } else if (raw?.variants !== undefined) {
    mutated = true;
  }

  const sources = Array.isArray(raw?.sources) ? raw.sources : [];
  if (!Array.isArray(raw?.sources)) mutated = true;

  return {
    project: { ...raw, id: projId, title: raw?.title || '未命名项目', masterDraft, variants, sources, status: raw?.status || 'draft', createdAt, updatedAt },
    mutated,
  };
}

function scanMdFiles(dir: string): string[] {
  const out: string[] = [];
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...scanMdFiles(full));
      else if (entry.name.endsWith('.md')) out.push(full);
    }
  } catch {}
  return out;
}

function getIndexedProjects(): { projects: ContentProject[]; byId: Map<string, ContentProject> } {
  const dataDir = getDataDir();
  const projectsPath = path.join(dataDir, 'projects.json');
  const postsDir = path.resolve(process.cwd(), 'posts');
  const pKey = statKey(projectsPath);
  const postsMtime = (() => { try { return fs.statSync(postsDir).mtimeMs; } catch { return -1; } })();
  const cacheKey = `${dataDir}|${pKey}|${postsMtime}`;

  if (projectIndexCache && projectIndexCache.key === cacheKey) {
    return { projects: projectIndexCache.projects, byId: projectIndexCache.byId };
  }

  const rawList = readJsonFile<any[]>('projects.json', []);
  let mutatedAny = false;
  let projects: ContentProject[] = (Array.isArray(rawList) ? rawList : []).map(item => {
    const { project, mutated } = normalizeProjectSchema(item);
    if (mutated) mutatedAny = true;
    return project;
  });

  const syncedInfo = legacySyncedDirs.get(dataDir);
  const needsLegacyScan = postsMtime >= 0 && (!syncedInfo || syncedInfo.postsMtimeMs !== postsMtime);

  if (needsLegacyScan) {
    projects = projects.filter(p => p.id !== 'proj_legacy_706f737473');
    const existingFiles = new Set(projects.map(p => p.sourceFile).filter(Boolean));
    const existingIds = new Set(projects.map(p => p.id));
    let hasNew = false;

    for (const filePath of scanMdFiles(postsDir)) {
      const relPath = path.relative(process.cwd(), filePath);
      if (existingFiles.has(relPath)) continue;
      try {
        const content = fs.readFileSync(filePath, 'utf-8');
        const filename = path.basename(filePath, '.md');
        const firstLine = (content.split('\n').find(l => l.trim().length > 0) || '').replace(/^[#\s]+/, '').trim();
        const dateMatch = relPath.match(/\b(\d{4}-\d{2}-\d{2})\b/);
        const dateStr = dateMatch ? `${dateMatch[1]}T00:00:00.000Z` : new Date(fs.statSync(filePath).mtimeMs).toISOString();
        const projId = 'proj_legacy_' + crypto.createHash('sha256').update(relPath).digest('hex').slice(0, 12);
        if (existingIds.has(projId)) continue;
        projects.push({
          id: projId, title: firstLine || filename,
          masterDraft: { currentRev: 1, revisions: [{ rev: 1, content, createdAt: dateStr, locked: true, author: 'user', changeNote: `历史文稿存档自动索引 (来源: ${relPath})` }] },
          sources: [{ id: uid('src'), url: '', author: '本地历史草稿', text: content.slice(0, 300), capturedAt: dateStr }],
          status: 'draft', isLegacyDraft: true, sourceFile: relPath, variants: [], createdAt: dateStr, updatedAt: dateStr,
        });
        existingFiles.add(relPath);
        existingIds.add(projId);
        hasNew = true;
      } catch {}
    }
    legacySyncedDirs.set(dataDir, { postsMtimeMs: postsMtime, dataDir });
    if (hasNew) mutatedAny = true;
  }

  if (mutatedAny) {
    writeJsonFile('projects.json', projects);
  }

  const byId = new Map<string, ContentProject>();
  for (const p of projects) byId.set(p.id, p);
  projectIndexCache = { key: `${dataDir}|${statKey(projectsPath)}|${postsMtime}`, projects, byId };
  return { projects, byId };
}

function purgePublishRecordsFor(predicate: (r: PublishRecord) => boolean) {
  const records = readJsonFile<PublishRecord[]>('publish_records.json', []);
  const filtered = records.filter(r => !predicate(r));
  if (filtered.length !== records.length) {
    writeJsonFile('publish_records.json', filtered);
  }
}

// ==========================================
// 3. Defaults
// ==========================================
const defaultSettings: Settings = {
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  geminiBaseUrl: process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
  tikhubApiKey: process.env.TIKHUB_API_KEY || '',
  tikhubBaseUrl: process.env.TIKHUB_BASE_URL || 'https://api.tikhub.io',
  dailyKpiTarget: 26,
  niche: 'AI与效率工具 / 个人超级个体 / 跨境出海',
  targets: { x: 18, xiaohongshu: 2, gzh: 2, douyin: 2, channels: 2 },
};

const defaultPersona: PersonaProfile = {
  name: '小P出海日记',
  bio: '00后杭州跨境创业者，真实真诚、实操派、杜绝一切虚假鸡血',
  toneStyle: '自然连贯段落（2~3句一段）、零句号、零破折号、大白话实操、客观清醒',
  vocabularyTraits: ['实操', '闭环', '跑通', '算清成本', '踩坑记录', '放平心态'],
  structureHabits: ['黄金前3秒：用真实场景或具体数据痛点切入', '段落严格控制在2~3句一段，移动端视线极其舒适', '核心干货用序号或动作拆解', '结尾真诚交流，不灌鸡汤'],
  punctuationEmojiHabits: '绝对零句号，绝对零破折号，善用逗号、感叹号、省略号与空行',
  openingStyle: '真实客观事实切入，先亮踩坑经历或数据',
  closingStyle: '真诚留问引发讨论，固定签名小P出海日记',
  systemPromptTemplate: '你是一个具备百万网感的实操创作者。严格遵守以下铁律：\n1. 绝对没有句号（无 。），绝对没有破折号（无 —— / —）；\n2. 段落连贯自然（2~3句一段），不碎成一行一句；\n3. 严禁翻案腔（不是...而是...、看似...实则...），严禁空转冒号，第一人称“我”；\n4. 真实、克制、具体到细节与动作。',
  historicalSamples: [],
};

const defaultSkills: RegisteredSkill[] = [
  { skillId: 'content-publishing-os', name: 'Content Publishing OS', path: '/Users/liangxiaoling/Documents/Playground/.codex/skills/content-publishing-os/SKILL.md', purpose: '来源、母稿、平台版本、发布包与真实发布状态契约', executionParty: 'gemini', verificationStatus: 'verified', supportedRatios: ['1:1', '3:4', '16:9', '2.35:1', '9:16'], allowsCopyModification: true, costPath: 'subscription_quota' },
  { skillId: 'imagegen', name: 'ImageGen (Codex Native)', path: '/Users/liangxiaoling/.codex/skills/.system/imagegen/SKILL.md', purpose: 'Codex 官方原生图片生成与编辑', executionParty: 'codex', verificationStatus: 'verified', supportedRatios: ['1:1', '3:4', '16:9', '9:16', '2.35:1'], allowsCopyModification: false, costPath: 'subscription_quota' },
  { skillId: 'gzh-design', name: 'GZH Design (公众号排版)', path: '/Users/liangxiaoling/.codex/skills/gzh-design/SKILL.md', purpose: '公众号文章正文 HTML 格式化与样式校验', executionParty: 'local_script', verificationStatus: 'verified', supportedRatios: ['2.35:1', '1:1'], allowsCopyModification: false, costPath: 'local_free' },
  { skillId: 'punk-cover', name: 'Punk Cover', path: '/Users/liangxiaoling/Downloads/个人内容工作台/.agents/skills/punk-cover/SKILL.md', purpose: '商业杂志头版大字报、多比例社交媒体封面设计与可复用提示词', executionParty: 'codex', verificationStatus: 'verified', supportedRatios: ['3:4', '16:9', '2.35:1', '1:1', '9:16'], allowsCopyModification: false, costPath: 'subscription_quota' },
  { skillId: 'punk-ip-video-cover', name: 'Punk IP Video Cover', path: '/Users/liangxiaoling/Downloads/个人内容工作台/.agents/skills/punk-ip-video-cover/SKILL.md', purpose: '从照片提取4色配色、真人抠图、视频号横竖双封面、小红书/抖音视频封面', executionParty: 'codex', verificationStatus: 'verified', supportedRatios: ['9:16', '16:9', '3:4', '4:3'], allowsCopyModification: false, costPath: 'subscription_quota' },
  { skillId: 'baoyu-xhs-images', name: 'Baoyu XHS Images', path: '/Users/liangxiaoling/.codex/skills/baoyu-xhs-images/SKILL.md', purpose: '小红书多页图文：分页、构图、视觉风格与真实图片规划', executionParty: 'codex', verificationStatus: 'verified', supportedRatios: ['3:4'], allowsCopyModification: false, costPath: 'subscription_quota' },
  { skillId: 'xhs-note-creator', name: 'XHS Note Creator (Local Template)', path: '/Users/liangxiaoling/.codex/skills/xhs-note-creator/SKILL.md', purpose: '小红书本地模板图文渲染与标题公式', executionParty: 'local_script', verificationStatus: 'verified', supportedRatios: ['3:4'], allowsCopyModification: false, costPath: 'local_free' },
  { skillId: 'lieflat-less-ai-tone', name: 'Lieflat Less AI Tone (去AI味)', path: '/Users/liangxiaoling/.agents/skills/lieflat-less-ai-tone/SKILL.md', purpose: '11 条显式白名单规则识别并改写写作中的 AI 痕迹，保留事实与框架', executionParty: 'gemini', verificationStatus: 'verified', supportedRatios: [], allowsCopyModification: true, costPath: 'subscription_quota' },
];

const clampNonNeg = (v: unknown, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : fallback;
};

// ==========================================
// 4. Database Singleton
// ==========================================
export const db = {
  getDataDir,
  getShanghaiDateKey,

  getSettings(): Settings {
    return readJsonFile<Settings>('settings.json', defaultSettings);
  },
  getPublicSettings(): PublicSettings {
    const s = this.getSettings();
    return {
      geminiConfigured: Boolean(s.geminiApiKey),
      tikhubConfigured: Boolean(s.tikhubApiKey),
      geminiBaseUrl: s.geminiBaseUrl,
      geminiModel: s.geminiModel,
      tikhubBaseUrl: s.tikhubBaseUrl,
      dailyKpiTarget: s.dailyKpiTarget || 20,
      niche: s.niche || 'AI与效率工具 / 个人超级个体',
      targets: s.targets || defaultSettings.targets,
    };
  },
  updateSettings(newSettings: Partial<Settings>): PublicSettings {
    const cur = this.getSettings();
    const rawTargets = { ...(cur.targets || defaultSettings.targets), ...(newSettings.targets || {}) };
    const targets: PlatformTargets = {
      x: clampNonNeg(rawTargets.x, defaultSettings.targets.x),
      xiaohongshu: clampNonNeg(rawTargets.xiaohongshu, defaultSettings.targets.xiaohongshu),
      gzh: clampNonNeg(rawTargets.gzh, defaultSettings.targets.gzh),
      douyin: clampNonNeg(rawTargets.douyin, defaultSettings.targets.douyin),
      channels: clampNonNeg(rawTargets.channels, defaultSettings.targets.channels),
    };
    const updated: Settings = {
      ...cur,
      ...newSettings,
      dailyKpiTarget: clampNonNeg(newSettings.dailyKpiTarget ?? cur.dailyKpiTarget, defaultSettings.dailyKpiTarget),
      geminiApiKey: newSettings.geminiApiKey?.includes('***') ? cur.geminiApiKey : newSettings.geminiApiKey !== undefined ? newSettings.geminiApiKey : cur.geminiApiKey,
      tikhubApiKey: newSettings.tikhubApiKey?.includes('***') ? cur.tikhubApiKey : newSettings.tikhubApiKey !== undefined ? newSettings.tikhubApiKey : cur.tikhubApiKey,
      targets,
    };
    writeJsonFile('settings.json', updated);
    return this.getPublicSettings();
  },

  // Topics
  getTopics(): Topic[] { return readJsonFile<Topic[]>('topics.json', []); },
  saveTopics(topics: Topic[]): void { writeJsonFile('topics.json', topics); },
  addTopic(topic: Omit<Topic, 'id' | 'createdAt' | 'updatedAt'>): Topic {
    const now = new Date().toISOString();
    const item: Topic = { ...topic, id: uid('top'), createdAt: now, updatedAt: now };
    this.saveTopics([item, ...this.getTopics()]);
    return item;
  },
  updateTopic(id: string, updates: Partial<Topic>): Topic | null {
    const list = [...this.getTopics()];
    const i = list.findIndex(t => t.id === id);
    if (i === -1) return null;
    list[i] = { ...list[i], ...updates, updatedAt: new Date().toISOString() };
    this.saveTopics(list);
    return list[i];
  },
  deleteTopic(id: string): boolean {
    const list = this.getTopics();
    const next = list.filter(t => t.id !== id);
    if (next.length === list.length) return false;
    this.saveTopics(next);
    return true;
  },

  // Content Projects (O(1) lookup via indexed cache)
  getProjects(): ContentProject[] { return getIndexedProjects().projects; },
  getProject(id: string): ContentProject | null { return getIndexedProjects().byId.get(id) || null; },
  saveProjects(projects: ContentProject[]): void { writeJsonFile('projects.json', projects); },
  addProject(data: { topicId?: string; title: string; masterContent: string; sources?: ContentSource[] }): ContentProject {
    const now = new Date().toISOString();
    const item: ContentProject = {
      id: uid('proj'),
      topicId: data.topicId,
      title: data.title,
      masterDraft: { currentRev: 1, revisions: [{ rev: 1, content: data.masterContent, createdAt: now, locked: false, author: 'user' }] },
      sources: data.sources || [],
      status: 'in_progress',
      variants: [],
      createdAt: now,
      updatedAt: now,
    };
    this.saveProjects([item, ...this.getProjects()]);
    return item;
  },
  updateProject(id: string, updates: Partial<ContentProject>): ContentProject | null {
    const list = [...this.getProjects()];
    const idx = list.findIndex(p => p.id === id);
    if (idx === -1) return null;
    list[idx] = { ...list[idx], ...updates, updatedAt: new Date().toISOString() };
    this.saveProjects(list);
    return list[idx];
  },
  updateProjectMasterDraft(projectId: string, newContent: string, author: 'user' | 'gemini' | 'codex' | 'system', changeNote?: string): ContentProject | null {
    const proj = this.getProject(projectId);
    if (!proj) return null;
    const nextRev = proj.masterDraft.currentRev + 1;
    const now = new Date().toISOString();
    const newRevision: MasterDraftRevision = { rev: nextRev, content: newContent, createdAt: now, locked: false, author, changeNote };
    const variants = (proj.variants || []).map(v => ({
      ...v,
      covers: (v.covers || []).map(c => ({ ...c, needsReview: author === 'user' ? true : c.needsReview })),
    }));
    return this.updateProject(projectId, {
      masterDraft: { currentRev: nextRev, revisions: [newRevision, ...proj.masterDraft.revisions] },
      variants,
    });
  },
  addVariant(projectId: string, variant: Omit<PlatformVariant, 'id' | 'projectId' | 'createdAt' | 'updatedAt'>): PlatformVariant {
    const proj = this.getProject(projectId);
    if (!proj) throw new Error(`Target project not found: ${projectId}`);
    const now = new Date().toISOString();
    const item: PlatformVariant = { ...variant, id: uid('var'), projectId, createdAt: now, updatedAt: now };
    this.updateProject(projectId, { variants: [...(proj.variants || []), item] });
    return item;
  },
  updateVariant(projectId: string, variantId: string, updates: Partial<PlatformVariant>): PlatformVariant | null {
    const proj = this.getProject(projectId);
    if (!proj) return null;
    const variants = [...(proj.variants || [])];
    const idx = variants.findIndex(v => v.id === variantId);
    if (idx === -1) return null;
    variants[idx] = { ...variants[idx], ...updates, updatedAt: new Date().toISOString() };
    this.updateProject(projectId, { variants });
    return variants[idx];
  },
  deleteProject(id: string): boolean {
    const list = this.getProjects();
    const target = list.find(p => p.id === id);
    if (!target) return false;
    this.saveProjects(list.filter(p => p.id !== id));
    const vIds = new Set((target.variants || []).map(v => v.id));
    purgePublishRecordsFor(r => r.projectId === id || vIds.has(r.variantId));
    return true;
  },
  deleteVariant(projectId: string, variantId: string): boolean {
    const proj = this.getProject(projectId);
    if (!proj) return false;
    this.updateProject(projectId, { variants: (proj.variants || []).filter(v => v.id !== variantId) });
    purgePublishRecordsFor(r => r.variantId === variantId);
    return true;
  },
  deleteTwitterTweet(projectId: string, variantId: string): boolean {
    const proj = this.getProject(projectId);
    if (!proj) return false;
    const remaining = (proj.variants || []).filter(v => v.id !== variantId);
    if (remaining.length === 0 && !proj.isLegacyDraft) {
      this.deleteProject(projectId);
    } else {
      this.updateProject(projectId, { variants: remaining });
      purgePublishRecordsFor(r => r.variantId === variantId);
    }
    return true;
  },

  // Publish Records & Memoized Dashboard Stats
  getPublishRecords(): PublishRecord[] { return readJsonFile<PublishRecord[]>('publish_records.json', []); },
  confirmPublish(projectId: string, variantId: string, externalUrl?: string): { record: PublishRecord; isNew: boolean } | null {
    const proj = this.getProject(projectId);
    if (!proj) return null;
    const variant = proj.variants?.find(v => v.id === variantId);
    if (!variant) return null;

    const records = [...this.getPublishRecords()];
    const existing = records.find(r => r.variantId === variantId);
    if (existing) {
      if (externalUrl && !existing.externalUrl) {
        existing.externalUrl = externalUrl;
        writeJsonFile('publish_records.json', records);
      }
      if (variant.status !== 'published') {
        this.updateVariant(projectId, variantId, { status: 'published', publishedAt: existing.publishedAt });
      }
      return { record: existing, isNew: false };
    }

    const now = new Date().toISOString();
    const newRecord: PublishRecord = {
      id: uid('pub'), projectId, variantId, platform: variant.platform, format: variant.format,
      title: variant.title || proj.title || '未命名内容', publishedAt: now, confirmedBy: 'user', externalUrl,
    };
    writeJsonFile('publish_records.json', [newRecord, ...records]);
    this.updateVariant(projectId, variantId, { status: 'published', publishedAt: now });
    return { record: newRecord, isNew: true };
  },

  getDashboardPublishStats(dateKey?: string) {
    const today = dateKey || getShanghaiDateKey();
    const dataDir = getDataDir();
    const cacheKey = `${dataDir}|${today}|${statKey(path.join(dataDir, 'projects.json'))}|${statKey(path.join(dataDir, 'publish_records.json'))}|${statKey(path.join(dataDir, 'topics.json'))}|${statKey(path.join(dataDir, 'settings.json'))}`;
    if (statsCache && statsCache.key === cacheKey) return statsCache.value;

    const settings = this.getSettings();
    const targets = settings.targets || defaultSettings.targets;
    const records = this.getPublishRecords();
    const { projects, byId } = getIndexedProjects();
    const topics = this.getTopics();

    const todayPublished = records.filter(r => {
      if (!r?.publishedAt) return false;
      return getShanghaiDateKey(new Date(r.publishedAt)) === today;
    });

    const xRecords = todayPublished.filter(r => r.platform === 'x');
    let xPostCount = 0;
    let xThreadPostsCount = 0;
    for (const r of xRecords) {
      const v = byId.get(r.projectId)?.variants?.find(x => x.id === r.variantId);
      if (v?.threadPosts?.length) {
        xPostCount += v.threadPosts.length;
        xThreadPostsCount += v.threadPosts.length;
      } else {
        xPostCount += 1;
      }
    }

    const countPub = (p: PlatformType) => todayPublished.filter(r => r.platform === p).length;
    const platformBreakdown = {
      x: {
        published: xRecords.length, target: targets.x,
        original: xRecords.filter(r => r.format === 'short_post' || r.format === 'long_post' || r.format === 'thread').length,
        quote: xRecords.filter(r => r.format === 'quote').length,
        repost: xRecords.filter(r => r.format === 'repost').length,
        long: xRecords.filter(r => r.format === 'long_article').length,
        postCount: xPostCount, threadPosts: xThreadPostsCount, totalPosts: xPostCount, threadPostCount: xThreadPostsCount,
      },
      xiaohongshu: { published: countPub('xiaohongshu'), target: targets.xiaohongshu },
      gzh: { published: countPub('gzh'), target: targets.gzh },
      douyin: { published: countPub('douyin'), target: targets.douyin },
      channels: { published: countPub('channels'), target: targets.channels },
    };

    const readyByPlat: Record<PlatformType, number> = { x: 0, xiaohongshu: 0, gzh: 0, douyin: 0, channels: 0 };
    let readyCount = 0;
    let inProgressCount = 0;
    for (const p of projects) {
      if (p.status === 'in_progress') inProgressCount++;
      for (const v of p.variants || []) {
        if (v.status === 'ready') {
          readyCount++;
          if (v.platform in readyByPlat) readyByPlat[v.platform]++;
        }
      }
    }

    const topicsBreakdown = { pending: 0, to_do: 0, in_progress: 0, done: 0, deferred: 0, abandoned: 0 };
    for (const t of topics) {
      if (t.status in topicsBreakdown) topicsBreakdown[t.status]++;
    }

    const totalTarget = targets.x + targets.xiaohongshu + targets.gzh + targets.douyin + targets.channels;
    const publishedCount = todayPublished.length;
    const result = {
      dateKey: today,
      target: totalTarget, totalTarget,
      publishedCount, publishedToday: publishedCount, totalPublishedToday: publishedCount,
      remainingToTarget: Math.max(0, totalTarget - publishedCount),
      inProgressCount, readyCount, readyVariantsCount: readyCount,
      byPlatform: {
        x: { target: targets.x, ready: readyByPlat.x, published: platformBreakdown.x.published },
        xiaohongshu: { target: targets.xiaohongshu, ready: readyByPlat.xiaohongshu, published: platformBreakdown.xiaohongshu.published },
        gzh: { target: targets.gzh, ready: readyByPlat.gzh, published: platformBreakdown.gzh.published },
        douyin: { target: targets.douyin, ready: readyByPlat.douyin, published: platformBreakdown.douyin.published },
        channels: { target: targets.channels, ready: readyByPlat.channels, published: platformBreakdown.channels.published },
      },
      platformBreakdown,
      topicsBreakdown,
      pipeline: {
        toDoTopics: topicsBreakdown.to_do + topicsBreakdown.pending,
        inProgressTopics: topicsBreakdown.in_progress,
        doneTopics: topicsBreakdown.done,
        readyToPublish: readyCount,
        published: publishedCount,
      },
      todayPublishedRecords: todayPublished,
    };
    statsCache = { key: cacheKey, value: result };
    return result;
  },

  // Leads
  getLeads(): LeadRecord[] { return readJsonFile<LeadRecord[]>('leads.json', []); },
  addLead(lead: Omit<LeadRecord, 'id' | 'createdAt' | 'updatedAt'>): LeadRecord {
    const now = new Date().toISOString();
    const item: LeadRecord = { ...lead, id: uid('lead'), createdAt: now, updatedAt: now };
    writeJsonFile('leads.json', [item, ...this.getLeads()]);
    return item;
  },
  updateLead(id: string, updates: Partial<LeadRecord>): LeadRecord | null {
    const list = [...this.getLeads()];
    const i = list.findIndex(l => l.id === id);
    if (i === -1) return null;
    list[i] = { ...list[i], ...updates, updatedAt: new Date().toISOString() };
    writeJsonFile('leads.json', list);
    return list[i];
  },

  // Benchmarks & Follower Snapshots
  getBenchmarkAccounts(): BenchmarkAccount[] { return readJsonFile<BenchmarkAccount[]>('benchmarks.json', []); },
  saveBenchmarkAccount(account: BenchmarkAccount): BenchmarkAccount {
    const list = [...this.getBenchmarkAccounts()];
    const idx = list.findIndex(a => a.id === account.id);
    if (idx >= 0) list[idx] = account;
    else list.push(account);
    writeJsonFile('benchmarks.json', list);
    return account;
  },
  addFollowerSnapshot(accountId: string, snapshot: Omit<FollowerSnapshot, 'id' | 'observedAt'>): BenchmarkAccount | null {
    const list = [...this.getBenchmarkAccounts()];
    const idx = list.findIndex(a => a.id === accountId);
    if (idx === -1) return null;
    const now = new Date().toISOString();
    const parsed = parseFansCount(snapshot.fansCountRaw || (snapshot.fansCount != null ? String(snapshot.fansCount) : undefined));
    const finalCount = snapshot.fansCount != null && Number.isFinite(snapshot.fansCount) ? snapshot.fansCount : parsed.count;
    const newSnap: FollowerSnapshot = { ...snapshot, fansCount: finalCount, precision: snapshot.precision || parsed.precision, id: uid('snap'), observedAt: now };
    const snapshots = [newSnap, ...(list[idx].snapshots || [])];
    const latestValid = snapshots.find(s => s.fansCount != null && Number.isFinite(s.fansCount) && !s.error);
    list[idx] = {
      ...list[idx],
      snapshots,
      latestSnapshot: latestValid || newSnap,
      ...(latestValid ? { fansCount: latestValid.fansCountRaw || String(latestValid.fansCount) } : {}),
    };
    writeJsonFile('benchmarks.json', list);
    return list[idx];
  },

  // Sources & Immutable Capture Versions
  getSources(): ArticleSource[] { return readJsonFile<ArticleSource[]>('sources.json', []); },
  addSource(source: Omit<ArticleSource, 'id' | 'capturedAt' | 'deconstructions'>): ArticleSource {
    const list = [...this.getSources()];
    const rawText = source.rawMarkdown || '';
    const readability = rawText.trim() ? (source.readabilityStatus || 'full') : 'link_only';
    const hash = crypto.createHash('sha256').update(rawText).digest('hex').slice(0, 16);
    const now = new Date().toISOString();
    const hasUrl = Boolean(source.url?.trim());
    const hasCanonical = Boolean(source.canonicalId?.trim());

    const existingIdx = (hasUrl || hasCanonical)
      ? list.findIndex(s =>
          (hasUrl && s.url?.trim() === source.url.trim()) ||
          (hasCanonical && s.canonicalId?.trim() === source.canonicalId.trim())
        )
      : -1;

    if (existingIdx >= 0) {
      const existing = { ...list[existingIdx], versions: [...(list[existingIdx].versions || [])] };
      if (existing.versions.length === 0) {
        const origHash = crypto.createHash('sha256').update(existing.rawMarkdown || '').digest('hex').slice(0, 16);
        const origVerId = uid('ver');
        existing.versions = [{
          versionId: origVerId, rawText: existing.rawMarkdown || '', contentHash: origHash,
          capturedAt: existing.capturedAt || now, method: 'manual', readabilityStatus: existing.readabilityStatus || 'full', source: existing.url,
        }];
        existing.currentVersionId = origVerId;
        existing.currentContentHash = origHash;
        existing.firstCapturedAt = existing.capturedAt || now;
      }
      if (rawText.trim() && rawText !== existing.rawMarkdown) {
        const newVerId = uid('ver');
        const newVer: SourceCaptureVersion = {
          versionId: newVerId, rawText, contentHash: hash, capturedAt: now,
          method: source.bookmarkReason?.includes('TikHub') ? 'tikhub' : 'manual',
          readabilityStatus: readability, source: source.url || existing.url,
        };
        existing.versions.unshift(newVer);
        existing.rawMarkdown = rawText;
        existing.currentVersionId = newVerId;
        existing.currentContentHash = hash;
        existing.readabilityStatus = newVer.readabilityStatus;
        existing.latestCapturedAt = now;
        existing.capturedAt = now;
        if (source.author && source.author !== '未知作者') existing.author = source.author;
        if (source.title && !existing.title) existing.title = source.title;
      } else if (!existing.rawMarkdown?.trim()) {
        existing.readabilityStatus = 'link_only';
      }
      list[existingIdx] = existing;
      writeJsonFile('sources.json', list);
      return existing;
    }

    const verId = uid('ver');
    const newSource: ArticleSource = {
      ...source,
      readabilityStatus: readability,
      id: uid('src'),
      capturedAt: now, firstCapturedAt: now, latestCapturedAt: now,
      currentVersionId: verId, currentContentHash: hash,
      versions: [{ versionId: verId, rawText, contentHash: hash, capturedAt: now, method: source.bookmarkReason?.includes('TikHub') ? 'tikhub' : 'manual', readabilityStatus: readability, source: source.url }],
      deconstructions: [],
    };
    writeJsonFile('sources.json', [newSource, ...list]);
    return newSource;
  },
  addDeconstruction(sourceId: string, deconstruction: Omit<ArticleDeconstruction, 'id' | 'createdAt'>): ArticleDeconstruction | null {
    const list = [...this.getSources()];
    const idx = list.findIndex(s => s.id === sourceId);
    if (idx === -1) return null;
    const s = list[idx];
    const newDecon: ArticleDeconstruction = {
      ...deconstruction,
      id: uid('decon'),
      sourceVersionId: s.currentVersionId || s.versions?.[0]?.versionId,
      sourceContentHash: s.currentContentHash || s.versions?.[0]?.contentHash,
      createdAt: new Date().toISOString(),
    };
    list[idx] = { ...s, deconstructions: [newDecon, ...(s.deconstructions || [])] };
    writeJsonFile('sources.json', list);
    return newDecon;
  },

  // Skills, Persona, Legacy Posts, MatrixPacks
  getSkills(): RegisteredSkill[] { return readJsonFile<RegisteredSkill[]>('skills.json', defaultSkills); },
  registerSkill(skill: RegisteredSkill): RegisteredSkill {
    const list = [...this.getSkills()];
    const idx = list.findIndex(s => s.skillId === skill.skillId);
    if (idx >= 0) list[idx] = skill;
    else list.push(skill);
    writeJsonFile('skills.json', list);
    return skill;
  },
  getPersona(): PersonaProfile { return readJsonFile<PersonaProfile>('persona.json', defaultPersona); },
  updatePersona(updates: Partial<PersonaProfile>): PersonaProfile {
    const updated = { ...this.getPersona(), ...updates };
    writeJsonFile('persona.json', updated);
    return updated;
  },
  getPosts(): Post[] { return readJsonFile<Post[]>('posts.json', []); },
  savePosts(posts: Post[]): void { writeJsonFile('posts.json', posts); },
  addPost(post: Omit<Post, 'id' | 'createdAt' | 'updatedAt'>): Post {
    const now = new Date().toISOString();
    const item: Post = { ...post, id: uid('post'), createdAt: now, updatedAt: now };
    this.savePosts([item, ...this.getPosts()]);
    return item;
  },
  updatePost(id: string, updates: Partial<Post>): Post | null {
    const list = [...this.getPosts()];
    const i = list.findIndex(p => p.id === id);
    if (i === -1) return null;
    list[i] = { ...list[i], ...updates, updatedAt: new Date().toISOString() };
    this.savePosts(list);
    return list[i];
  },
  deletePost(id: string): boolean {
    const list = this.getPosts();
    const next = list.filter(p => p.id !== id);
    if (next.length === list.length) return false;
    this.savePosts(next);
    return true;
  },
  getMatrixPacks(): MatrixPack[] { return readJsonFile<MatrixPack[]>('matrix_packs.json', []); },
  getMatrixPack(id: string): MatrixPack | null { return this.getMatrixPacks().find(p => p.id === id) || null; },
  saveMatrixPack(pack: MatrixPack): void {
    const list = [...this.getMatrixPacks()];
    const idx = list.findIndex(p => p.id === pack.id);
    if (idx >= 0) list[idx] = pack;
    else list.unshift(pack);
    writeJsonFile('matrix_packs.json', list);
  },

  // Backup & Safe Restore (Strict Path Traversal Defense)
  createBackup() {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dataDir = getDataDir();
    const backupDir = path.resolve(dataDir, '..', 'backups', `snapshot-${timestamp}`);
    fs.mkdirSync(backupDir, { recursive: true });
    copyDirRecursive(dataDir, backupDir);
    return { success: true, backupPath: backupDir, backupDir, timestamp, files: fs.readdirSync(backupDir) };
  },
  restoreBackup(backupTimestamp: string) {
    if (!backupTimestamp || typeof backupTimestamp !== 'string' || !/^[a-zA-Z0-9._-]+$/.test(backupTimestamp) || backupTimestamp.includes('..')) {
      throw new Error(`Invalid backup snapshot identifier: ${backupTimestamp}`);
    }
    const dataDir = getDataDir();
    const backupsRoot = path.resolve(dataDir, '..', 'backups');
    let backupDir = path.resolve(backupsRoot, `snapshot-${backupTimestamp}`);
    if (!fs.existsSync(backupDir)) backupDir = path.resolve(backupsRoot, backupTimestamp);
    if (!backupDir.startsWith(backupsRoot + path.sep) || !fs.existsSync(backupDir)) {
      throw new Error(`Backup snapshot not found: ${backupTimestamp}`);
    }
    const realRoot = fs.realpathSync(backupsRoot);
    const realTarget = fs.realpathSync(backupDir);
    if (!realTarget.startsWith(realRoot + path.sep)) {
      throw new Error(`Forbidden: backup symlink escape`);
    }
    copyDirRecursive(realTarget, dataDir);
    invalidateDbCache();
    return { success: true, restoredDir: dataDir, files: fs.readdirSync(dataDir) };
  },
};
