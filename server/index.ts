import express, { Request, Response, RequestHandler } from 'express';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { db, parseFansCount, getDataDir } from './db.js';
import { PrivacyError } from './services/redaction-gateway.js';
import { auditConfirmed, redactionRouter } from './services/redaction/router.js';
import { checkVariant, privacyFailure, release } from './services/redaction/policy.js';
import { syncOnUse } from './services/maitianRepo.js';
import { bundleReceipts } from './services/maitianReceipts.js';
import { recoverSplit } from './services/maitianNetwork.js';
import { saveMaitianCopy } from './services/maitianCopy.js';
import { receiveVideo } from './services/maitianUpload.js';
import { writeArticle } from './services/maitianArticleWriter.js';
import { prepareArticle, prepareExport, previewCover } from './services/maitianPrepare.js';
import { bundleDirectory, bundleConfig } from './services/redaction/bundle.js';
import {
  fetchTikHubTrends, getSchedulerState, saveSchedulerState,
  runDailyScheduledSearch, checkSchedulerTick, getSearchTraces,
} from './services/tikhub.js';
import { checkFfmpegAvailability, composeImagesToVideo, validateVideoIntegrity } from './services/video.js';
import { synthesizeGeminiSpeech } from './services/geminiTts.js';
import { generateCoverWithGeminiCli, generateOutlinesForTopic, getGeminiCliStatus, polishPostContent } from './services/gemini.js';
import { cleanWithLessAiTone, getSkillDocument } from './services/lessAiTone.js';
import { checkCopywriting, autoCleanCopywriting, getCopywritingRuleSummary } from './services/copywritingGuard.js';
import { generateMatrixPack } from './services/matrix.js';
import { handoffService, inspectImageDimensions } from './services/handoff.js';
import {
  validateMaitianPlatformCopy, validateMaitianBundleObject,
  exportProjectToMaitianBundle, listMaitianBundles,
} from './services/maitianBundle.js';
import {
  CREATOR_PLATFORMS, getMaitianRuntimeStatus, launchMaitianChrome, restartMaitianChrome,
  checkCreatorLoginStates, openPublishTabsForBundle, getSavedMaitianAnalytics,
  collectMaitianAnalytics, collectSinglePostByUrl, deleteSavedPostMetric,
  getMaitianProxyConfig, saveMaitianProxyConfig, buildMaitianPacScript, probeMaitianChromeExitIps,
} from './services/maitianRunner.js';
import {
  stopForShutdown, startMaitianAutoFill, getMaitianAutoFillJob, stopMaitianAutoFill, focusMaitianAutoFillTab,
} from './services/maitianAutoFill.js';
import { getAllLiveSkillsSummary } from './services/skillRuntime.js';
import {
  adoptResearchDossier, checkDailyHunterTick, getDailyHunterState, getIntelSignals,
  ingestIntelSignal, previewIntelSource, researchCustomTopic, runDualCoreIntelSweep, saveDailyHunterState,
  shareOrSearchCustomInterest, updateIntelSignalStatus,
} from './services/intelEngine.js';
import { compileProjectParallel } from './services/compilerEngine.js';
import {
  analyzeTelemetryAndProposeSpinouts, applyEvolutionProposal, dismissEvolutionProposal,
  getEvolutionEvents, getEvolutionProposals, promoteExemplarDirect, recordEditDiff,
  recordTriageFeedback, removeGoldenExemplar,
} from './services/evolveEngine.js';
import {
  checkNightlyXSyncTick, getXSyncStatus, saveXSyncState, syncExternalXPosts,
} from './services/xSyncEngine.js';
import {
  getVelocityRadar, normalizePlatformKey, recordWorkSnapshots, upsertBenchmarkWork,
} from './services/velocityRadar.js';
import {
  compileTranscriptToPlatforms, deleteVideoTranscriptRecord, extractVideoTranscript,
  getVideoTranscriptHistory, getVideoTranscriptRuntimeStatus,
} from './services/videoTranscriptEngine.js';
import {
  checkPlatformSyncTick, getPlatformSyncState, getSyncRuntimeMeta,
  runFivePlatformAutoSync, savePlatformSyncState, SYNC_PLATFORMS, SyncPlatformId,
} from './services/platformSyncEngine.js';
import {
  buildMobileSnapshot, checkCloudOpsSyncTick, getDesktopMobileGatewayInfo, getMobilePostDetail,
  invalidateMobileSnapshotCache, pushSnapshotToCloudflare, rotateMobileAccessKey, startMobileGatewayServer,
} from './services/mobileGateway.js';

const isolatedTest = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
if (!isolatedTest) dotenv.config();

const app = express();
const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3001;
const LOCAL_SESSION_TOKEN = process.env.WORKBENCH_SESSION_TOKEN || crypto.randomBytes(32).toString('hex');
const ALLOWED_VARIANT_PLATFORMS = new Set(['x', 'xiaohongshu', 'gzh', 'douyin', 'channels']);
const MUTATING_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

const isLoopbackHostHeader = (host?: string) => Boolean(host && /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host));
const isLoopbackAddress = (ip?: string) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
const isLoopbackOrigin = (origin: string) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin);
const cleanStr = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const optNum = (v: unknown) => (v !== undefined && v !== null && v !== '' ? Number(v) : undefined);

function isAuthorizedToken(headerValue?: string): boolean {
  if (!headerValue || typeof headerValue !== 'string') return false;
  const token = headerValue.startsWith('Bearer ') ? headerValue.slice(7).trim() : headerValue.trim();
  if (!token) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(LOCAL_SESSION_TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const route = (
  fallbackError: string,
  fn: (req: Request<Record<string, string>>, res: Response) => unknown,
  errExtra?: Record<string, unknown>
): RequestHandler => async (req, res) => {
  try {
    await fn(req as Request<Record<string, string>>, res);
  } catch (err: any) {
    if (err instanceof PrivacyError) return void res.status(err.statusCode).json(privacyFailure(err));
    const status = typeof err?.statusCode === 'number' ? err.statusCode : 500;
    const distribution = /^\/api\/(?:redaction|export|maitian\/bundles|capture|handoff|factory\/compile|media\/tts)(?:\/|$)/i.test(req.path);
    res.status(status).json({ ...errExtra, error: distribution ? fallbackError : err?.message || fallbackError });
  }
};

const sendOr404 = (res: Response, value: unknown, notFoundMsg: string) =>
  value ? res.json(value) : res.status(404).json({ error: notFoundMsg });

const sendMarkdown = (res: Response, filename: string, lines: string[]) => {
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(lines.join('\n'));
};

interface ContainedCheck {
  realTarget?: string;
  status?: number;
  reason?: 'traversal' | 'not_found' | 'symlink' | 'error';
}

function resolveContainedFile(rootDir: string, targetPath: string, allowEqual = false): ContainedCheck {
  const within = (base: string, p: string) => p.startsWith(base + path.sep) || (allowEqual && p === base);
  if (!within(rootDir, targetPath)) return { status: 403, reason: 'traversal' };
  if (!fs.existsSync(targetPath)) return { status: 404, reason: 'not_found' };
  try {
    const realRoot = fs.realpathSync(rootDir);
    const realTarget = fs.realpathSync(targetPath);
    if (!within(realRoot, realTarget)) return { status: 403, reason: 'symlink' };
    return { realTarget };
  } catch {
    return { status: 403, reason: 'error' };
  }
}

const ASSET_ERR = { traversal: 'Forbidden: path traversal', not_found: 'Asset not found', symlink: 'Forbidden: symlink escape', error: 'Forbidden' } as const;
const RECEIPT_ERR = { traversal: '禁止路径穿越访问', not_found: '回执不存在', symlink: '禁止符号链接越权访问', error: '回执文件读取失败' } as const;

function serveSafeAsset(...subDirs: string[]): RequestHandler {
  return (req, res) => {
    const baseDir = path.resolve(db.getDataDir ? db.getDataDir() : path.resolve(process.cwd(), 'data'), ...subDirs);
    // Media previews must never double as a raw download route for incoming
    // master copies, manifests, HTML, or credentials under the same directory.
    let relative: string;
    try { relative = decodeURIComponent(req.path).replace(/^\/+/, ''); }
    catch { return res.status(400).send('Invalid asset path'); }
    if (!/\.(?:png|jpe?g|gif|webp|avif|bmp|mp4|mov|mkv|webm|mp3|m4a|aac|wav|ogg)$/i.test(relative)
        || relative.includes('\\') || relative.includes('\0') || relative.split('/').some(p => p.startsWith('.'))) {
      return res.status(403).send(ASSET_ERR.traversal);
    }
    const safePath = path.resolve(baseDir, relative);
    const check = resolveContainedFile(baseDir, safePath);
    if (!check.realTarget) return res.status(check.status || 403).send(ASSET_ERR[check.reason || 'error']);
    const stat = fs.lstatSync(safePath, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.nlink !== 1 || fs.realpathSync(baseDir) !== path.resolve(fs.realpathSync(getDataDir()), ...subDirs) ||
        check.realTarget !== path.join(fs.realpathSync(baseDir), relative)) return res.status(403).send(ASSET_ERR.symlink);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(check.realTarget);
  };
}

function rejectIfVariantIncomplete(res: Response, format: string, covers: any[], hasVideo: boolean, currentStatus?: string): boolean {
  const missing: string[] = [];
  const validCovers = (covers || []).filter((c: any) => c?.verifiedOnDisk || c?.url);
  if ((format === 'image_text' || format === 'video') && validCovers.length === 0) missing.push('covers');
  if (format === 'video' && !hasVideo) missing.push('video');
  if (missing.length === 0) return false;
  res.status(400).json({
    error: `变体尚未齐套，无法标记为已就绪 (ready)：缺少必要素材 [${missing.join(', ')}]`,
    missing, missingAssets: missing,
    ...(currentStatus !== undefined ? { status: currentStatus } : {}),
  });
  return true;
}

function getCurrentRevision(proj: any) {
  const curRevNum = proj.masterDraft?.currentRev || 1;
  const revisions = proj.masterDraft?.revisions || [];
  const curRev = revisions.find((r: any) => r.rev === curRevNum) || revisions[0];
  return {
    curRevNum, curRev, currentBody: curRev?.content || '',
    sourceUrls: proj.sources?.map((s: any) => s.url).filter(Boolean) || [],
    sourceIds: proj.sources?.map((s: any) => s.id).filter(Boolean) || [],
  };
}

function collectRelativeBundleFiles(rootDir: string): Set<string> {
  const files = new Set<string>();
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(fullPath);
      else if (entry.isFile()) files.add(path.relative(rootDir, fullPath).split(path.sep).join('/'));
    }
  };
  walk(rootDir);
  return files;
}

// --- Security Middleware: Loopback, CORS & Local Token Auth ---
app.use((req, res, next) => {
  if (/^\/api\//i.test(req.path)) res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  if (!isLoopbackHostHeader(req.headers.host) || !isLoopbackAddress(req.socket?.remoteAddress)) {
    return res.status(403).json({ error: 'Forbidden: loopback connection and valid loopback host required' });
  }
  const origin = req.headers.origin;
  if (origin) {
    if (!isLoopbackOrigin(origin)) return res.status(403).json({ error: 'CORS forbidden: untrusted web origin cannot access API' });
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-workbench-token, x-redaction-confirm');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: '15mb' }));

app.get('/api/auth/token', (req, res) => {
  if (!isLoopbackHostHeader(req.headers.host) || !isLoopbackAddress(req.socket?.remoteAddress)) {
    return res.status(403).json({ error: 'Forbidden: token handshake is loopback-only' });
  }
  res.json({ token: LOCAL_SESSION_TOKEN, loopbackOnly: true, redactionGateway: 1, maitianFlow: 2, maitianRelease: 1, maitianArticle: 1 });
});

app.use((req, res, next) => {
  if (MUTATING_METHODS.has(req.method) || req.get('x-redaction-confirm') || /^\/api\/redaction\/rules\/?$/i.test(req.path)) {
    const authHeader = (req.headers['x-workbench-token'] as string) || (req.headers['authorization'] as string);
    if (!isAuthorizedToken(authHeader)) {
      return res.status(401).json({ error: 'Unauthorized: local write API requires valid authentication token' });
    }
  }
  next();
});
app.use('/api/redaction', redactionRouter());

// --- Safe Asset Serving & Media Upload ---
app.use('/api/assets/incoming', serveSafeAsset('incoming'));
app.use('/api/assets/synthesized', serveSafeAsset('media', 'synthesized'));
app.use('/api/assets/uploads', serveSafeAsset('media', 'uploads'));

app.post('/api/media/video', route('接收视频失败', async (req, res) => {
  res.json(await receiveVideo(req));
}));

app.post('/api/media/upload', route('上传处理失败', (req, res) => {
  const { filename, type } = req.body;
  const data = req.body.data || req.body.base64Data;
  if (!filename || !data) return res.status(400).json({ error: 'filename 和 data (Base64) 不能为空' });

  const uploadsDir = path.resolve(db.getDataDir(), 'media', 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  const safeBaseName = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_');
  const assetId = `asset_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
  const targetFileName = `${assetId}_${safeBaseName}`;
  const targetFilePath = path.join(uploadsDir, targetFileName);
  const buf = Buffer.from(data.includes(',') ? data.split(',')[1] : data, 'base64');
  fs.writeFileSync(targetFilePath, buf);

  const base = { success: true, assetId, filename: targetFileName, url: `/api/assets/uploads/${targetFileName}`, path: targetFilePath, size: buf.length };
  const isVid = type === 'video' || ['.mp4', '.mov', '.webm', '.mkv'].includes(path.extname(safeBaseName).toLowerCase());
  if (isVid) {
    const integrity = validateVideoIntegrity(targetFilePath);
    if (!integrity.valid) {
      try { fs.unlinkSync(targetFilePath); } catch {}
      return res.status(400).json({ error: integrity.error || '视频文件损坏或格式无效' });
    }
    return res.json({ ...base, type: 'video' });
  }
  const dim = inspectImageDimensions(targetFilePath);
  if (!dim.valid) {
    try { fs.unlinkSync(targetFilePath); } catch {}
    return res.status(400).json({ error: '图片文件损坏或不是有效图片格式' });
  }
  res.json({ ...base, type: 'image', width: dim.width, height: dim.height, ratio: `${dim.width}:${dim.height}` });
}));

// --- Health, Bootstrap & Settings ---
const DIST_DIR = path.resolve(process.cwd(), 'dist');
app.get('/api/health', (_req, res) =>
  res.json({
    status: 'ok',
    version: '1.2.0',
    time: new Date().toISOString(),
    loopbackOnly: true,
    pid: process.pid,
    uptimeSec: Math.round(process.uptime()),
    maitianFlow: 2, maitianRelease: 1, maitianArticle: 1,
    singleProcessUi: fs.existsSync(path.join(DIST_DIR, 'index.html')),
  })
);
app.get('/api/bootstrap', route('工作台初始化聚合数据加载失败', (_req, res) => {
  const receipts = handoffService.getAllReceipts();
  const pendingHandoff = handoffService.scanPendingIncoming();
  res.json({
    settings: db.getPublicSettings(), kpi: db.getDashboardPublishStats(), publishRecords: db.getPublishRecords(),
    projects: db.getProjects(), topics: db.getTopics(), benchmarks: db.getBenchmarkAccounts(),
    sources: db.getSources(), leads: db.getLeads(), persona: db.getPersona(), posts: db.getPosts(),
    receiptsCount: Array.isArray(receipts) ? receipts.length : 0,
    pendingHandoffCount: pendingHandoff.length, copywritingRules: getCopywritingRuleSummary(),
  });
}));
app.get('/api/settings', (_req, res) => res.json(db.getPublicSettings()));
app.post('/api/settings', (req, res) => res.json(db.updateSettings(req.body)));

// --- Chat Capture, Handoff & Receipts ---
app.post('/api/capture', route('对话捕获入库失败', (req, res) => {
  const { rawInput, title, sourceUrl, platform } = req.body;
  if (!rawInput?.trim()) return res.status(400).json({ error: '原始输入内容不能为空' });
  const { receipt, topic, project } = handoffService.captureChatInput(rawInput, { title, sourceUrl, platform });
  res.json({ success: true, receipt, topic, project });
}));
app.post('/api/handoff/export', route('导出交接任务失败', (req, res) => {
  const { projectId, taskType = 'image_generation', executionParty = 'codex', targetPlatform, visualRequirements, references } = req.body;
  if (!projectId) return res.status(400).json({ error: 'projectId 不能为空' });
  res.json({ success: true, ...handoffService.exportTask({ projectId, taskType, executionParty, targetPlatform, visualRequirements, references }) });
}));
app.get('/api/handoff/pending', (_req, res) => {
  const pending = handoffService.scanPendingIncoming();
  res.json({ count: pending.length, pendingImportIds: pending });
});
app.post('/api/handoff/import/:importId', route('导入外部产物包失败', (req, res) => {
  res.json({ success: true, receipt: handoffService.importIncoming(req.params.importId) });
}));
app.get('/api/receipts', (_req, res) => res.json(handoffService.getAllReceipts()));
app.get('/api/receipts/:importId', (req, res) => {
  const importId = req.params.importId;
  if (!importId || !/^[a-zA-Z0-9._-]+$/.test(importId) || importId.includes('..')) return res.status(400).json({ error: '非法的回执 ID' });
  const receiptsRoot = path.resolve(getDataDir(), 'receipts');
  const check = resolveContainedFile(receiptsRoot, path.resolve(receiptsRoot, `${importId}.json`), false);
  if (!check.realTarget) {
    return res.status(check.reason === 'error' ? 500 : check.status || 403).json({ error: RECEIPT_ERR[check.reason || 'error'] });
  }
  try {
    res.json(JSON.parse(fs.readFileSync(check.realTarget, 'utf-8')));
  } catch {
    res.status(500).json({ error: '回执文件读取失败' });
  }
});

// --- Content Projects & Platform Variants ---
app.get('/api/projects', (_req, res) => res.json(db.getProjects()));
app.get('/api/projects/:id', (req, res) => sendOr404(res, db.getProject(req.params.id), '项目不存在'));
app.post('/api/projects', (req, res) => {
  const { title, masterContent, topicId, sources } = req.body;
  if (!title || !masterContent) return res.status(400).json({ error: '标题与母稿正文不能为空' });
  res.json(db.addProject({ title, masterContent, topicId, sources }));
});
app.patch('/api/projects/:id', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) return res.status(404).json({ error: '项目不存在' });
  if (req.body.id !== undefined && req.body.id !== project.id) return res.status(400).json({ error: '项目编号不可修改' });
  const next = { ...project, ...req.body };
  if (!Array.isArray(next.variants)) return res.status(400).json({ error: '变体必须为列表' });
  if (req.body.variants || req.body.title || req.body.status) {
    for (const variant of next.variants) checkVariant(variant, next.title);
  }
  if (['ready', 'published'].includes(next.status)) {
    release('ready', { title: next.title, content: getCurrentRevision(next).currentBody });
  }
  sendOr404(res, db.updateProject(req.params.id, req.body), '项目不存在');
});
app.delete('/api/projects/:id', (req, res) =>
  db.deleteProject(req.params.id) ? res.json({ success: true, message: '项目已删除' }) : res.status(404).json({ error: '项目不存在' })
);
app.post('/api/projects/:id/revisions', (req, res) => {
  const { content, author = 'user', changeNote } = req.body;
  if (!content) return res.status(400).json({ error: '正文内容不能为空' });
  const project = db.getProject(req.params.id);
  if (project && (project.status === 'ready' || project.status === 'published')) {
    release(project.status === 'published' ? 'publish' : 'ready', { title: project.title, content });
  }
  sendOr404(res, db.updateProjectMasterDraft(req.params.id, content, author, changeNote), '项目不存在');
});
app.post('/api/projects/:id/lock', (req, res) => {
  const proj = db.getProject(req.params.id);
  if (!proj) return res.status(404).json({ error: '项目不存在' });
  const locked = req.body.locked !== false;
  const revisions = proj.masterDraft.revisions.map((r, idx) => (idx === 0 ? { ...r, locked } : r));
  res.json({ success: true, locked, project: db.updateProject(req.params.id, { masterDraft: { ...proj.masterDraft, revisions } }) });
});
app.post('/api/projects/:id/variants', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) return res.status(404).json({ error: '目标项目不存在' });
  const { platform, format = 'image_text', covers = [], status = 'draft' } = req.body;
  if (!platform || !ALLOWED_VARIANT_PLATFORMS.has(platform)) {
    return res.status(400).json({ error: `不支持的平台枚举：${platform}（仅支持 x / xiaohongshu / gzh / douyin / channels）` });
  }
  if (status === 'ready' && rejectIfVariantIncomplete(res, format, covers, Boolean(req.body.videoUrl || req.body.videoPath))) return;
  checkVariant(req.body, project.title);
  try {
    res.json(db.addVariant(req.params.id, { ...req.body, status }));
  } catch (err: any) {
    res.status(404).json({ error: err.message || '目标项目不存在' });
  }
});
app.get('/api/projects/:id/variants/:variantId', (req, res) => {
  const proj = db.getProject(req.params.id);
  if (!proj) return res.status(404).json({ error: '项目不存在' });
  sendOr404(res, proj.variants?.find((v) => v.id === req.params.variantId), '版本不存在');
});
app.patch('/api/projects/:id/variants/:variantId', (req, res) => {
  const proj = db.getProject(req.params.id);
  if (!proj) return res.status(404).json({ error: '项目不存在' });
  const variant = proj.variants?.find((v) => v.id === req.params.variantId);
  if (!variant) return res.status(404).json({ error: '版本不存在' });
  if (req.body.platform !== undefined && !ALLOWED_VARIANT_PLATFORMS.has(req.body.platform)) {
    return res.status(400).json({ error: `不支持的平台枚举：${req.body.platform}` });
  }
  if (req.body.status === 'ready') {
    const format = req.body.format || variant.format;
    const covers = req.body.covers !== undefined ? req.body.covers : variant.covers || [];
    const hasVideo = Boolean(req.body.videoUrl || req.body.videoPath || variant.videoUrl || variant.videoPath);
    if (rejectIfVariantIncomplete(res, format, covers, hasVideo, variant.status)) return;
  }
  checkVariant({ ...variant, ...req.body }, proj.title);
  sendOr404(res, db.updateVariant(req.params.id, req.params.variantId, req.body), '版本不存在');
});

// --- Publishing Confirmation & Twitter (X) Studio ---
function confirmSafePublish(projectId: string, variantId: string, externalUrl?: string) {
  const project = db.getProject(projectId);
  const variant = project?.variants.find(v => v.id === variantId);
  if (!project || !variant) return null;
  checkVariant({ ...variant, status: 'published' }, project.title, externalUrl);
  return db.confirmPublish(projectId, variantId, externalUrl);
}
app.post('/api/publish/confirm', (req, res) => {
  const { projectId, variantId, externalUrl } = req.body;
  if (!projectId || !variantId) return res.status(400).json({ error: 'projectId 和 variantId 不能为空' });
  const result = confirmSafePublish(projectId, variantId, externalUrl);
  return result ? res.json({ success: true, ...result }) : res.status(404).json({ error: '项目或版本不存在，无法确认发布' });
});
app.get('/api/publish/dashboard', (req, res) => res.json(db.getDashboardPublishStats(req.query.dateKey as string)));
app.get('/api/publish/records', (_req, res) => res.json(db.getPublishRecords()));

app.get('/api/twitter/tweets', (_req, res) => {
  const tweets = db.getProjects().flatMap((p) =>
    (p.variants || []).filter((v) => v.platform === 'x').map((v) => ({
      id: v.id, projectId: p.id, projectTitle: p.title, variantId: v.id,
      format: v.format || 'short_post', title: v.title || p.title, content: v.content || '',
      threadPosts: v.threadPosts || [], tags: v.tags || [], covers: v.covers || [],
      status: v.status || 'draft', plannedPublishDate: v.plannedPublishDate || '',
      publishedAt: v.publishedAt || '', createdAt: v.createdAt || p.createdAt,
      updatedAt: v.updatedAt || p.updatedAt, notes: v.notes || '',
      isSyncedFromProject: Boolean(p.isLegacyDraft || (p.variants && p.variants.length > 1)),
      masterDraftSnippet: p.masterDraft?.revisions?.[0]?.content?.slice(0, 200) || '',
    }))
  );
  tweets.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  res.json(tweets);
});
app.post('/api/twitter/tweets', route('创建推文失败', (req, res) => {
  const { content, format = 'short_post', threadPosts, tags = ['思考'], status = 'draft', plannedPublishDate, quoteUrl } = req.body;
  if (!content?.trim()) return res.status(400).json({ error: '推文内容不能为空' });
  const cleanContent = content.trim();
  const cleanTitle = cleanContent.split('\n')[0].replace(/^[#\s]+/, '').slice(0, 30) || '推特内容';
  const project = db.addProject({ title: `[X] ${cleanTitle}`, masterContent: cleanContent });
  const variant = db.addVariant(project.id, {
    platform: 'x', format, title: cleanTitle, candidateTitles: [cleanTitle], content: cleanContent,
    threadPosts: threadPosts || (format === 'thread' ? cleanContent.split('\n\n').filter(Boolean) : undefined),
    tags, covers: [], status: status === 'ready' || status === 'published' ? status : 'draft',
    plannedPublishDate: plannedPublishDate || db.getShanghaiDateKey(),
    notes: quoteUrl ? `引用链接: ${quoteUrl}` : '推特工作台原生独立创作',
  });
  if (status === 'published') db.confirmPublish(project.id, variant.id);
  res.json({ success: true, project, variant });
}));
app.patch('/api/twitter/tweets/:projectId/:variantId', (req, res) => {
  const { projectId, variantId } = req.params;
  const updated = db.updateVariant(projectId, variantId, req.body);
  if (!updated) return res.status(404).json({ error: '推文版本不存在' });
  if (req.body.content) db.updateProjectMasterDraft(projectId, req.body.content, 'user', '推特工作台编辑');
  res.json(updated);
});
app.delete('/api/twitter/tweets/:projectId/:variantId', route('删除推文失败', (req, res) =>
  db.deleteTwitterTweet(req.params.projectId, req.params.variantId)
    ? res.json({ success: true, message: '推文已成功删除' })
    : res.status(404).json({ error: '推文或项目不存在' })
));
app.post('/api/twitter/sync', route('同步失败', (req, res) => {
  const { projectId, mode = 'raw', plannedPublishDate } = req.body;
  if (!projectId) return res.status(400).json({ error: '缺少目标项目 ID' });
  const project = db.getProject(projectId);
  if (!project) return res.status(404).json({ error: '目标项目不存在' });
  const rawMaster = project.masterDraft?.revisions?.[0]?.content || '';
  if (!rawMaster.trim()) return res.status(400).json({ error: '目标项目母稿内容为空' });

  let tweetContent = rawMaster;
  let format: any = 'short_post';
  let threadPosts: string[] | undefined;
  if (mode === 'thread') {
    format = 'thread';
    const paragraphs = rawMaster.split('\n\n').map((p) => p.trim()).filter((p) => p && !p.startsWith('# '));
    threadPosts = paragraphs.length >= 2
      ? paragraphs.slice(0, 7).map((p, idx, arr) => `${idx + 1}/${arr.length} ${autoCleanCopywriting(p, { platform: 'x', mergeFragmentedLines: false }).cleaned.slice(0, 240)}`)
      : [`1/3 ${project.title}，核心思考与关键逻辑复盘`, `2/3 ${autoCleanCopywriting(rawMaster, { platform: 'x', mergeFragmentedLines: true }).cleaned.slice(0, 240)}`, '3/3 大道至简，多做低成本创造，抓住AI时代红利'];
    tweetContent = threadPosts[0];
  } else if (mode === 'gemini_condense') {
    const cleaned = autoCleanCopywriting(rawMaster.replace(/^#+\s+.*/gm, '').replace(/^[>*-]\s+/gm, ''), { platform: 'x', mergeFragmentedLines: true }).cleaned;
    tweetContent = cleaned.length > 240 ? cleaned.slice(0, 236).replace(/[，,、\s]+$/, '') : cleaned;
  } else {
    tweetContent = autoCleanCopywriting(rawMaster, { platform: 'x', mergeFragmentedLines: false }).cleaned;
    format = tweetContent.length > 280 ? 'long_article' : 'short_post';
  }
  const title = `[同步] ${project.title.slice(0, 25)}`;
  const modeLabel = mode === 'thread' ? 'Thread串拆解' : mode === 'gemini_condense' ? 'Gemini网感提炼' : '原文同步';
  const variant = db.addVariant(projectId, {
    platform: 'x', format, title, candidateTitles: [title], content: tweetContent, threadPosts,
    tags: ['思考', '母稿同步'], covers: [], status: 'draft',
    plannedPublishDate: plannedPublishDate || db.getShanghaiDateKey(),
    notes: `从项目「${project.title}」通过「${modeLabel}」一键生成`,
  });
  res.json({ success: true, project, variant });
}));
app.post('/api/twitter/publish', (req, res) => {
  const { projectId, variantId, externalUrl } = req.body;
  if (!projectId || !variantId) return res.status(400).json({ error: '缺少 projectId 或 variantId' });
  const result = db.confirmPublish(projectId, variantId, externalUrl);
  return result ? res.json({ success: true, record: result.record }) : res.status(404).json({ error: '项目或变体不存在' });
});
app.get('/api/twitter/sync-external/status', route('获取站外 X 同步状态失败', (_req, res) => {
  res.json(getXSyncStatus());
}));
app.post('/api/twitter/sync-external/config', route('保存站外 X 同步配置失败', (req, res) => {
  const { xHandle, preferredChannel, nightlyAutoEnabled, nightlyHour, nightlyMinute, feedWriteLikeMe } = req.body || {};
  const channel = preferredChannel === 'maitian_chrome' ? 'maitian_chrome' : preferredChannel === 'grok_cli' ? 'grok_cli' : undefined;
  const saved = saveXSyncState({
    ...(xHandle !== undefined ? { xHandle: String(xHandle) } : {}),
    ...(channel ? { preferredChannel: channel } : {}),
    ...(nightlyAutoEnabled !== undefined ? { nightlyAutoEnabled: Boolean(nightlyAutoEnabled) } : {}),
    ...(nightlyHour !== undefined ? { nightlyHour: Number(nightlyHour) } : {}),
    ...(nightlyMinute !== undefined ? { nightlyMinute: Number(nightlyMinute) } : {}),
    ...(feedWriteLikeMe !== undefined ? { feedWriteLikeMe: Boolean(feedWriteLikeMe) } : {}),
  });
  res.json({ success: true, ...getXSyncStatus(), ...saved });
}));
app.post('/api/twitter/sync-external/run', route('同步站外已发 X 推文失败', async (req, res) => {
  const { xHandle, channel, days, feedWriteLikeMe, cdpPort } = req.body || {};
  const resolvedChannel = channel === 'maitian_chrome' ? 'maitian_chrome' : channel === 'grok_cli' ? 'grok_cli' : undefined;
  const result = await syncExternalXPosts({
    xHandle: cleanStr(xHandle),
    channel: resolvedChannel,
    days: optNum(days),
    feedWriteLikeMe: feedWriteLikeMe !== undefined ? Boolean(feedWriteLikeMe) : undefined,
    cdpPort: optNum(cdpPort),
  });
  res.json(result);
}));

// --- Leads, Benchmarks & Article Sources ---
app.get('/api/leads', (_req, res) => res.json(db.getLeads()));
app.post('/api/leads', (req, res) => {
  const { type = 'commercial_order', title, amount, amountUnknown, status = 'inquiry', platform, relatedProjectId, notes } = req.body;
  const clientOrPlatform = req.body.clientOrPlatform || req.body.clientName || '';
  if (!title || !clientOrPlatform) return res.status(400).json({ error: '标的名称与客户/平台不能为空' });
  res.json(db.addLead({ type, title, clientOrPlatform, amount: amount !== undefined ? amount : null, amountUnknown: Boolean(amountUnknown), status, platform, relatedProjectId, notes }));
});
app.patch('/api/leads/:id', (req, res) => sendOr404(res, db.updateLead(req.params.id, req.body), '线索不存在'));

app.get('/api/benchmarks', (_req, res) => res.json(db.getBenchmarkAccounts()));
app.post('/api/benchmarks', (req, res) => {
  const { name, type = 'benchmark', platform = 'douyin', fansCount, medianEngagement, profileUrl, contentDirection, whyBenchmark } = req.body;
  if (!name?.trim()) return res.status(400).json({ error: '账号名称不能为空' });
  const rawFans = fansCount !== undefined && fansCount !== null ? String(fansCount).trim() : '未知';
  const parsedFans = parseFansCount(rawFans);
  const snapshot: any = {
    id: `snap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    fansCountRaw: rawFans, fansCount: parsedFans.count, precision: parsedFans.precision,
    observedAt: new Date().toISOString(), source: 'manual',
  };
  const saved = db.saveBenchmarkAccount({
    id: `bm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: name.trim(), type, platform, fansCount: rawFans,
    medianEngagement: medianEngagement !== undefined ? Number(medianEngagement) : 0,
    worksCount: 0, viralCount: 0, lastSyncedAt: '刚刚添加', profileUrl, contentDirection, whyBenchmark,
    earliestSampleDate: req.body.earliestSampleDate || req.body.earliestSampleTime,
    sampleRange: req.body.sampleRange, snapshots: [snapshot], latestSnapshot: snapshot, trendData: [], works: [],
  } as any);
  res.json({ success: true, account: saved });
});
app.post('/api/benchmarks/:id/snapshot', (req, res) => {
  const { fansCountRaw, fansCount, precision = 'approximate', source = 'manual', error } = req.body;
  if (!fansCountRaw && fansCount === undefined) return res.status(400).json({ error: '快照数据不能为空' });
  sendOr404(res, db.addFollowerSnapshot(req.params.id, {
    fansCountRaw: fansCountRaw || `${fansCount}`, fansCount: fansCount !== undefined ? fansCount : null, precision, source, error,
  }), '账号不存在');
});
app.post('/api/benchmarks/:id/works', route('录入/更新对标作品失败', (req, res) => {
  const { workId, title, url, likes, favorites, comments, shares, views, publishTime } = req.body || {};
  if (!cleanStr(title)) return res.status(400).json({ error: '作品标题不能为空' });
  const result = upsertBenchmarkWork(req.params.id, {
    workId: cleanStr(workId),
    title: cleanStr(title)!,
    url: cleanStr(url),
    likes: Number(likes) || 0,
    favorites: optNum(favorites),
    comments: optNum(comments),
    shares: optNum(shares),
    views: optNum(views),
    publishTime: cleanStr(publishTime),
  });
  return result ? res.json({ success: true, ...result }) : res.status(404).json({ error: '对标账号不存在' });
}));
app.get('/api/radar/velocity', route('获取起量增速与爆发黑马雷达失败', (req, res) => {
  const origin = req.query.origin === 'benchmark' || req.query.origin === 'self' ? req.query.origin : 'all';
  res.json(getVelocityRadar({
    windowHours: optNum(req.query.windowHours) ?? 168,
    platform: cleanStr(req.query.platform) || 'all',
    origin,
    accountId: cleanStr(req.query.accountId),
    minLikes: optNum(req.query.minLikes) ?? 0,
    minBreakout: optNum(req.query.minBreakout) ?? 2.5,
    limit: optNum(req.query.limit) ?? 30,
  }));
}));
app.post('/api/radar/snapshots', route('写入作品指标快照失败', (req, res) => {
  const items = Array.isArray(req.body?.items) ? req.body.items : [];
  if (!items.length) return res.status(400).json({ error: 'items 快照数组不能为空' });
  res.json({ success: true, ...recordWorkSnapshots(items) });
}));

const findSource = (id: string) => db.getSources().find((s) => s.id === id);
app.get('/api/sources', (_req, res) => res.json(db.getSources()));
app.post('/api/sources', (req, res) => {
  const { url, canonicalId, author = '未知作者', publishTime, rawMarkdown = '', readabilityStatus, bookmarkReason, isBenchmarkArticle } = req.body;
  if (!url && !canonicalId) return res.status(400).json({ error: 'url 或 canonicalId 不能为空' });
  const status = !rawMarkdown?.trim() ? 'link_only' : readabilityStatus || 'full';
  res.json(db.addSource({ url: url || '', canonicalId: canonicalId || url, author, publishTime, rawMarkdown, readabilityStatus: status, bookmarkReason, isBenchmarkArticle: Boolean(isBenchmarkArticle) }));
});
app.post('/api/sources/:id/deconstruct', (req, res) => {
  const source = findSource(req.params.id);
  if (!source) return res.status(404).json({ error: '文章来源不存在' });
  if (!source.rawMarkdown?.trim() || source.readabilityStatus === 'link_only') {
    return res.status(400).json({ error: '来源文章尚未抓取全文（当前仅为链接），无法生成拆解报告，请先录入全文内容' });
  }
  const { audience = '', topicHook = '', structure = '', evidence = '', rhythm = '', visuals = '', ending = '', actionablePoints = [], candidateTopicId } = req.body;
  if (!audience && !topicHook && !structure && !evidence && actionablePoints.length === 0) return res.status(400).json({ error: '拆解报告内容不能为空' });
  sendOr404(res, db.addDeconstruction(req.params.id, { audience, topicHook, structure, evidence, rhythm, visuals, ending, actionablePoints, candidateTopicId }), '文章来源不存在');
});
app.post('/api/sources/:id/convert-to-topic', (req, res) => {
  const source = findSource(req.params.id);
  if (!source) return res.status(404).json({ error: '文章来源不存在' });
  const { title, angleHook, deconstructionId } = req.body;
  const decon = deconstructionId ? source.deconstructions.find((d) => d.id === deconstructionId) : source.deconstructions[0];
  res.json(db.addTopic({
    title: title || `对标拆解转化：${source.canonicalId || source.url}`, sourceHot: `文章对标来源: ${source.author}`,
    platform: 'custom', category: '对标拆解转化', angleHook: angleHook || decon?.topicHook || '',
    targetAudience: decon?.audience || '', estimatedViralScore: null, status: 'to_do',
    sourceId: source.id, sourceVersionId: source.currentVersionId, deconstructionId: decon?.id || deconstructionId,
  }));
});
app.post('/api/sources/:id/handoff', (req, res) => {
  const source = findSource(req.params.id);
  if (!source) return res.status(404).json({ error: '文章来源不存在' });
  const taskId = `task_decon_${Math.random().toString(36).substring(2, 10)}`;
  const handoffDir = path.resolve(db.getDataDir(), 'handoff', 'sources', source.id, taskId);
  fs.mkdirSync(handoffDir, { recursive: true });
  const taskMeta = { schemaVersion: '1.2', sourceId: source.id, taskId, taskType: 'source_deconstruction', executionParty: 'gemini', sourceUrl: source.url, canonicalId: source.canonicalId, createdAt: new Date().toISOString() };
  fs.writeFileSync(path.join(handoffDir, 'task.json'), JSON.stringify(taskMeta, null, 2), 'utf-8');
  fs.writeFileSync(path.join(handoffDir, 'source.md'), `# ${source.canonicalId || source.url}\n\n作者: ${source.author}\n链接: ${source.url}\n\n${source.rawMarkdown}\n`, 'utf-8');
  fs.writeFileSync(path.join(handoffDir, 'instructions.md'), '# 拆解指令\n\n请针对本文提取结构化拆解：\n1. 目标受众\n2. 开头钩子\n3. 结构拆解\n4. 论据证据 (必须引用原文句子)\n5. 行文节奏\n6. 视觉建议\n7. 结尾留钩子\n8. 实操要点 (列表)\n', 'utf-8');
  res.json({ success: true, taskId, taskDir: handoffDir, taskMeta });
});

// --- Skills, Backup/Restore, Trends, Topics & Persona ---
app.get('/api/skills', (_req, res) => res.json(db.getSkills()));
app.post('/api/backup', route('备份失败', (_req, res) => res.json({ success: true, ...db.createBackup() })));
app.post('/api/restore', route('恢复失败', (req, res) => {
  const timestamp = req.body.timestamp || req.body.backupTimestamp;
  if (!timestamp) return res.status(400).json({ error: 'timestamp 不能为空' });
  res.json(db.restoreBackup(timestamp));
}));
app.get('/api/trends', route('获取热搜失败', async (req, res) => res.json(await fetchTikHubTrends((req.query.platform as any) || 'douyin', req.query.q as string))));
app.get('/api/topics', (req, res) => {
  const status = req.query.status as string;
  const list = db.getTopics();
  res.json(status && status !== 'all' ? list.filter((t) => t.status === status) : list);
});
app.post('/api/topics', (req, res) => {
  const { title, sourceHot = '原创灵感', platform = 'custom', category = '自定义', angleHook = '', targetAudience = '' } = req.body;
  if (!title) return res.status(400).json({ error: '标题不能为空' });
  res.json(db.addTopic({ title, sourceHot, platform, category, angleHook, targetAudience, estimatedViralScore: 90, status: 'to_do' }));
});
app.patch('/api/topics/:id', (req, res) => sendOr404(res, db.updateTopic(req.params.id, req.body), '选题不存在'));
app.delete('/api/topics/:id', (req, res) => res.json({ success: db.deleteTopic(req.params.id) }));
app.post('/api/topics/:id/generate-outlines', route('生成思路大纲失败', async (req, res) => {
  const topic = db.getTopics().find((t) => t.id === req.params.id);
  if (!topic) return res.status(404).json({ error: '选题不存在' });
  const outlines = await generateOutlinesForTopic(topic.title, topic.angleHook, db.getSettings().niche, db.getPersona());
  res.json({ success: true, outlines, topic: db.updateTopic(topic.id, { outlines, status: topic.status === 'pending' ? 'to_do' : topic.status }) });
}));
app.get('/api/persona', (_req, res) => res.json(db.getPersona()));
app.post('/api/persona', (req, res) => res.json(db.updatePersona(req.body)));

// --- Posts, Copywriting Guard, Matrix & KPI ---
app.get('/api/posts', (req, res) => {
  const dateKey = req.query.dateKey as string;
  const posts = db.getPosts();
  res.json(dateKey ? posts.filter((p) => p.dateKey === dateKey) : posts);
});
app.post('/api/posts/less-ai-tone', route('去 AI 味改写失败', async (req, res) => {
  const { content } = req.body;
  if (!content?.trim()) return res.status(400).json({ error: '文案内容不能为空' });
  const { polished, report } = await cleanWithLessAiTone(content, db.getPersona());
  res.json({ success: true, polished, report });
}));
app.get('/api/skill/less-ai-tone', (_req, res) => res.json({
  installed: true, name: 'humanizer-zh + zhuque-detector', displayName: '专属铁律·去AI味与朱雀防降权',
  corpusSize: '283万字 + 朱雀特征库', rulesCount: 14, hasDocumentation: Boolean(getSkillDocument()),
  ...getCopywritingRuleSummary(),
}));
app.post('/api/copywriting/check', route('文案合规与朱雀检测失败', async (req, res) => {
  const { content = '', platform = 'x', format = 'short_post', checkOnline = false } = req.body || {};
  res.json({ success: true, report: await checkCopywriting(content, { platform, format, checkOnline }) });
}));
app.post('/api/copywriting/clean', route('文案铁律净化失败', async (req, res) => {
  const { content, platform = 'x', format = 'short_post', mergeFragmentedLines = true, wocaoLead = false } = req.body || {};
  if (!content || !String(content).trim()) return res.status(400).json({ error: '待净化文案不能为空' });
  const { cleaned, fixedItems } = autoCleanCopywriting(String(content), { platform, mergeFragmentedLines, wocaoLead });
  res.json({ success: true, cleaned, fixedItems, report: await checkCopywriting(cleaned, { platform, format }) });
}));
app.post('/api/posts/polish', route('润色失败', async (req, res) => {
  const { content, instruction } = req.body;
  if (!content || !instruction) return res.status(400).json({ error: '文案与指令不能为空' });
  res.json({ success: true, polished: await polishPostContent(content, instruction, db.getPersona()) });
}));
app.patch('/api/posts/:id', (req, res) => sendOr404(res, db.updatePost(req.params.id, req.body), '帖子不存在'));
app.delete('/api/posts/:id', (req, res) => res.json({ success: db.deletePost(req.params.id) }));
app.post('/api/matrix/generate', route('矩阵物料生成失败', async (req, res) => {
  const { sourceTitle, sourceContent, postId } = req.body;
  if (!sourceContent?.trim()) return res.status(400).json({ error: '母本文案内容不能为空' });
  const pack = await generateMatrixPack(sourceTitle || '未命名选题', sourceContent, db.getPersona());
  if (postId) { pack.postId = postId; db.saveMatrixPack(pack); }
  res.json({ success: true, pack });
}));
app.get('/api/matrix', (_req, res) => res.json(db.getMatrixPacks()));
app.get('/api/matrix/:id', (req, res) => sendOr404(res, db.getMatrixPack(req.params.id), '物料包不存在'));
app.get('/api/kpi', (_req, res) => res.json({ today: db.getDashboardPublishStats() }));

// --- Exports, Media Synthesis & Scheduler ---
app.get('/api/export/markdown', (req, res) => {
  const { projectId, variantId } = req.query;
  if (!projectId || typeof projectId !== 'string') return res.status(400).json({ error: 'projectId 不能为空' });
  const proj = db.getProject(projectId);
  if (!proj) return res.status(404).json({ error: '项目不存在' });
  const { curRevNum, currentBody, sourceUrls, sourceIds } = getCurrentRevision(proj);
  const v = typeof variantId === 'string' ? proj.variants?.find((item) => item.id === variantId) : undefined;
  sendMarkdown(res, `project-${proj.id}.md`, [
    '---', `projectId: "${proj.id}"`, `title: "${proj.title.replace(/"/g, '\\"')}"`, `rev: ${curRevNum}`,
    `publicationState: "${proj.status}"`, `sourceIds: ${JSON.stringify(sourceIds)}`, `sourceUrls: ${JSON.stringify(sourceUrls)}`,
    ...(v ? [`variantId: "${v.id}"`, `platform: "${v.platform}"`, `format: "${v.format}"`, `variantStatus: "${v.status}"`] : []),
    `createdAt: "${proj.createdAt}"`, `updatedAt: "${proj.updatedAt}"`, '---', '', `# ${proj.title}`, '', currentBody,
  ]);
});
app.get('/api/export/today', route('今日导出生成失败', (req, res) => {
  const todayStr = (req.query.date as string) || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const projects = db.getProjects().filter((p) => p.createdAt?.startsWith(todayStr) || p.updatedAt?.startsWith(todayStr));
  const publishRecords = db.getPublishRecords().filter((r) => r.publishedAt?.startsWith(todayStr));
  const kpi = db.getDashboardPublishStats(todayStr);
  if (req.query.format === 'json' || req.headers.accept?.includes('application/json')) {
    return res.json({ date: todayStr, kpi, projectsCount: projects.length, projects, publishRecords });
  }
  const mdLines: string[] = [
    '---', `exportDate: "${todayStr}"`, `projectsCount: ${projects.length}`, `publishedToday: ${kpi.publishedToday}`, '---', '',
    `# 今日发布与内容物料导出 (${todayStr})`, '', '## 1. 统计概览',
    `- 今日真实发布数: ${kpi.publishedToday}`, `- 待发变体数: ${kpi.pipeline?.readyToPublish || 0}`,
    `- 待做选题数: ${kpi.pipeline?.toDoTopics || 0}`, '', '## 2. 项目与变体清单', '',
  ];
  if (projects.length === 0) {
    mdLines.push('*今日暂无新建或更新的项目*');
  } else {
    projects.forEach((proj, idx) => {
      const { curRevNum, curRev, currentBody, sourceUrls, sourceIds } = getCurrentRevision(proj);
      mdLines.push(
        `### ${idx + 1}. [${proj.id}] ${proj.title}`, `- 项目ID: \`${proj.id}\``,
        `- 当前审批修订: Rev ${curRevNum} (作者: ${curRev?.author || 'user'})`,
        `- 事实源URLs: ${sourceUrls.length > 0 ? sourceUrls.join(', ') : '本地原创录入'}`,
        `- 事实源IDs: ${sourceIds.length > 0 ? sourceIds.join(', ') : '无'}`,
        `- 项目发布状态: \`${proj.status}\` (单向导出，保持未发布状态不变)`
      );
      if (currentBody) mdLines.push(`\n**当前审批正文 (Rev ${curRevNum}):**\n\n${currentBody}\n`);
      if (proj.variants?.length) {
        mdLines.push(`**平台变体 (${proj.variants.length}个):**\n`);
        for (const v of proj.variants) {
          mdLines.push(`#### [${v.platform.toUpperCase()} - ${v.format}] ${v.title}`, `- 变体ID: \`${v.id}\` | 所属项目ID: \`${proj.id}\` | 状态: \`${v.status}\``);
          if (v.content) mdLines.push(`\n${v.content}\n`);
        }
      }
      mdLines.push('---');
    });
  }
  sendMarkdown(res, `today-export-${todayStr}.md`, mdLines);
}));

app.get('/api/media/ffmpeg-status', (_req, res) => res.json(checkFfmpegAvailability()));
app.post('/api/media/image-combo', route('图片组合合成异常', async (req, res) => {
  const result = await composeImagesToVideo(req.body);
  res.status(result.success ? 200 : result.missingDependency ? 503 : 400).json(result);
}, { success: false }));
app.post('/api/media/tts', route('Gemini 语音合成异常', async (req, res) => {
  const { text, voice = 'Puck', style, model } = req.body || {};
  const result = await synthesizeGeminiSpeech({ text, voice, style, model });
  res.status(result.success ? 200 : 400).json(result);
}, { success: false }));

app.get('/api/scheduler/status', (_req, res) => res.json({ ...getSchedulerState(), traces: getSearchTraces() }));
app.post('/api/scheduler/run-now', route('调度任务手动触发失败', async (req, res) => res.json(await runDailyScheduledSearch(Boolean(req.body?.force)))));
app.post('/api/scheduler/config', (req, res) => {
  const cur = getSchedulerState();
  const rawMax = req.body.maxDailyRequests ?? req.body.maxRequests;
  const updated = {
    ...cur,
    enabled: req.body.enabled !== undefined ? Boolean(req.body.enabled) : cur.enabled,
    scheduledHour: req.body.scheduledHour !== undefined ? Number(req.body.scheduledHour) : cur.scheduledHour,
    scheduledMinute: req.body.scheduledMinute !== undefined ? Number(req.body.scheduledMinute) : cur.scheduledMinute,
    keywords: req.body.keywords !== undefined ? (Array.isArray(req.body.keywords) ? req.body.keywords : [String(req.body.keywords)]) : cur.keywords,
    platforms: req.body.platforms !== undefined ? req.body.platforms : cur.platforms,
    missedRunPolicy: req.body.missedRunPolicy !== undefined ? req.body.missedRunPolicy : cur.missedRunPolicy,
    maxDailyRequests: rawMax !== undefined ? Math.max(1, Math.min(200, Number(rawMax) || 20)) : cur.maxDailyRequests,
  };
  saveSchedulerState(updated);
  res.json(updated);
});

// --- Maitian Multi-Platform Publisher & Analytics ---
app.post('/api/maitian/repository/sync', route('麦田代码同步未完成', async (req,res)=>{
  if (Object.keys(req.body || {}).length || Object.keys(req.query).length)
    return res.status(400).json({error:'代码同步不接受路径、仓库或其他选项。'});
  res.json(await syncOnUse(()=>Boolean(getMaitianAutoFillJob()?.running)));
}));
app.get('/api/maitian/status', route('获取麦田运行状态失败', async (req, res) => {
  res.json({ ...(await getMaitianRuntimeStatus(optNum(req.query.cdpPort))), platforms: CREATOR_PLATFORMS });
}));
app.post('/api/maitian/chrome/launch', route('启动麦田专用 Chrome 失败', async (req, res) => {
  const { cdpPort, openLoginTabs = false, urls } = req.body || {};
  res.json(await launchMaitianChrome({ cdpPort: optNum(cdpPort), openLoginTabs: Boolean(openLoginTabs),
    loginPlatforms: Array.isArray(req.body?.loginPlatforms) ? req.body.loginPlatforms : undefined, urls: Array.isArray(urls) ? urls : undefined }));
}));
app.get('/api/maitian/chrome/logins', route('检测创作者平台登录态失败', async (req, res) => {
  res.json(await checkCreatorLoginStates(optNum(req.query.cdpPort), cleanStr(req.query.platforms)?.split(',')));
}));
app.get('/api/maitian/pac', (_req, res) => {
  res.setHeader('Content-Type', 'application/x-ns-proxy-autoconfig; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.send(buildMaitianPacScript());
});
app.get('/api/maitian/proxy-config', route('读取麦田代理分流配置失败', (_req, res) => {
  res.json({ config: getMaitianProxyConfig() });
}));
app.post('/api/maitian/proxy-config', route('保存麦田代理分流配置失败', async (req, res) => {
  const { mode, domesticProxy, restart = false, cdpPort } = req.body || {};
  if (getMaitianAutoFillJob()?.running) return res.status(409).json({ error: '分发进行中，已保留当前浏览器和线路。' });
  const config = saveMaitianProxyConfig({ mode, domesticProxy });
  let runtime = null;
  if (restart) {
    runtime = await restartMaitianChrome(optNum(cdpPort));
  }
  res.json({ success: true, config, ...(runtime ? { runtime } : {}) });
}));
app.get('/api/maitian/chrome/ip-check', route('探测专用 Chrome 出口 IP 失败', async (req, res) => {
  res.json(await probeMaitianChromeExitIps(optNum(req.query.cdpPort)));
}));
app.post('/api/maitian/bundles/validate', route('麦田文案与工程包校验失败', (req, res) => {
  const body = req.body || {};
  const respond = (result: any) => res.json({ success: true, ...result, validation: result });
  if (body.publishJson && typeof body.publishJson === 'object') return respond(validateMaitianBundleObject(body.publishJson));
  if (body.version !== undefined && body.platforms && typeof body.platforms === 'object') return respond(validateMaitianBundleObject(body));
  if (body.bundleDir && !body.platform) {
    const bundlesRoot = path.resolve(getDataDir(), 'maitian-bundles');
    const rawTarget = String(body.bundleDir);
    const safeDir = !rawTarget.includes(path.sep) && !rawTarget.includes('..')
      ? path.resolve(bundlesRoot, path.basename(rawTarget)) : path.resolve(rawTarget);
    if (!safeDir.startsWith(bundlesRoot + path.sep) && safeDir !== bundlesRoot) {
      return res.status(403).json({ error: 'Forbidden: bundleDir must reside under maitian-bundles' });
    }
    return respond(validateMaitianBundleObject(bundleConfig(bundleDirectory(safeDir)), collectRelativeBundleFiles(safeDir)));
  }
  if (body.platform && typeof body.platform === 'string') {
    const nested = (body.input && typeof body.input === 'object' ? body.input : null) || (body.copy && typeof body.copy === 'object' ? body.copy : null) || {};
    return respond(validateMaitianPlatformCopy(body.platform, { ...nested, ...body }));
  }
  res.status(400).json({ error: '请提供 platform（单平台文案防限流校验）或 publishJson / bundleDir（工程包校验）' });
}));
app.post('/api/maitian/bundles/copy', route('保存平台文案失败', (req, res) => {
  res.json(saveMaitianCopy(req.body));
}));
app.post('/api/maitian/bundles/write-article',route('Gemini 写稿失败',async(req,res)=>{
  const {bundleDir,expectedVersion,ai,writer,intent}=req.body||{};
  if(!cleanStr(bundleDir)||!cleanStr(expectedVersion)||writer!=='agent-cast:antigravity'||intent!=='compose-only'||
     typeof ai!=='boolean'||Object.keys(req.body).some(k=>!['bundleDir','expectedVersion','writer','intent','ai'].includes(k)))
    return res.status(400).json({error:'需要明确选择 Gemini 仅写图文，不会上传或发表。'});
  const target=await writeArticle(bundleDir,expectedVersion,ai);
  res.json({success:true,bundleDir:target});
}));
app.post('/api/maitian/bundles/article',route('公众号排版失败',async(req,res)=>{
  const {bundleDir,expectedVersion,article,ai}=req.body||{};
  if (!cleanStr(bundleDir)||!cleanStr(expectedVersion)||(article!==undefined&&(!article||typeof article!=='object'||Array.isArray(article)))||
      (ai!==undefined&&typeof ai!=='boolean')||Object.keys(req.body).some(k=>!['bundleDir','expectedVersion','article','ai'].includes(k)))
    return res.status(400).json({error:'请核对图文来源、文稿和工程包版本。'});
  const target=bundleDirectory(bundleDir);
  const built=await prepareArticle(target,expectedVersion,article,ai===true);
  res.json({success:true,bundleDir:built});
}));
app.post('/api/maitian/bundles/preview-cover', route('封面预览失败', async (req, res) => {
  const { bundleDir, key } = req.body || {};
  if (typeof bundleDir !== 'string' || !bundleDir || typeof key !== 'string') return res.status(400).json({ error: '请指定工程包和封面。' });
  res.json(await previewCover(bundleDir, key, cleanStr(req.body.ratio)));
}));
app.get('/api/maitian/bundles', route('读取麦田工程包列表失败', (_req, res) => res.json(listMaitianBundles())));
app.post('/api/maitian/bundles/export', route('编译生成麦田发布工程包失败', async (req, res) => {
  const { projectId, schedule, episode, requiredTags, platforms } = req.body || {};
  if (!projectId || typeof projectId !== 'string') return res.status(400).json({ error: 'projectId 不能为空' });
  const running = getMaitianAutoFillJob();
  if (running?.running && path.basename(running.bundleDir) === projectId) return res.status(409).json({ error: '本项目正在填表，已保留这一版素材。' });
  const exported = await prepareExport(projectId, {
    forArticle: req.body?.forArticle===true,
    expectedUpdatedAt: cleanStr(req.body?.expectedUpdatedAt),
    schedule: schedule || undefined, episode: optNum(episode), requiredTags, platforms: Array.isArray(platforms) ? platforms : undefined,
    redactionConfirmed: auditConfirmed(req),
  });
  res.json({ success: true, ...exported, bundle: exported });
}));
app.post('/api/maitian/publish/open', async (req, res) => {
  try {
    const { bundleDir, projectId, platforms, cdpPort } = req.body || {};
    const target = bundleDir || projectId;
    if (!target || typeof target !== 'string') return res.status(400).json({ error: 'bundleDir 或 projectId 不能为空' });
    res.json(await openPublishTabsForBundle(target, Array.isArray(platforms) ? platforms : undefined, optNum(cdpPort)));
  } catch (err: any) {
    if (err instanceof PrivacyError) return res.status(err.statusCode).json(privacyFailure(err));
    res.status(/未找到发布工程配置/.test(err?.message || '') ? 404 : 500).json({ error: err.message || '拉起平台上传页失败' });
  }
});
app.post('/api/maitian/publish/autofill', async (req, res) => {
  try {
    const { bundleDir, projectId, platforms, cdpPort, mergeRetry } = req.body || {};
    const target = bundleDir || projectId;
    if (!target || typeof target !== 'string') return res.status(400).json({ error: 'bundleDir 或 projectId 不能为空' });
    if (platforms !== undefined && !Array.isArray(platforms)) return res.status(400).json({ error: '平台选项无效。' });
    const job = await startMaitianAutoFill({
      bundleDir: target,
      platforms: Array.isArray(platforms) ? platforms : undefined,
      cdpPort: optNum(cdpPort),
      mergeRetry: mergeRetry === true, force: req.body?.force === true, previousJobId: cleanStr(req.body?.previousJobId),
      expectedVersion: cleanStr(req.body?.expectedVersion), checkNetwork: req.body?.checkNetwork !== false,
    });
    res.json({ success: true, job });
  } catch (err: any) {
    if (err instanceof PrivacyError) return res.status(err.statusCode).json(privacyFailure(err));
    res.status(/未找到发布工程配置/.test(err?.message || '') ? 404 : 400).json({ error: err.message || '启动自动上传填表失败' });
  }
});
// The old autofill endpoint can never opt in by passing a flag.
app.post('/api/maitian/publish/release', route('直接发布或核验失败', async (req,res)=>{
  const { action, bundleDir, platforms, expectedVersion, ai, articleMode } = req.body || {};
  if (!['publish','verify'].includes(action) || !cleanStr(bundleDir) || !cleanStr(expectedVersion) ||
      !Array.isArray(platforms) || !platforms.length || platforms.some(p=>!cleanStr(p)) ||
      Object.keys(req.body).some(k=>!['action','bundleDir','platforms','expectedVersion','ai','articleMode'].includes(k)) ||
      (ai != null && typeof ai !== 'boolean')) return res.status(400).json({error:'请明确指定视频、平台、版本和发布或核验操作。'});
  const job = await startMaitianAutoFill({action,bundleDir,platforms,expectedVersion,ai,articleMode});
  res.json({success:true,job});
}));
app.post('/api/maitian/publish/receipts',route('读取本地回执失败',(req,res)=>{
  const dir=bundleDirectory(cleanStr(req.body?.bundleDir)||'');
  res.json({receipts:bundleReceipts(path.basename(dir))});
}));
app.get('/api/maitian/publish/job', route('读取自动填表进度失败', (_req, res) => {
  res.json({ job: getMaitianAutoFillJob() });
}));
app.post('/api/maitian/publish/stop', route('停止自动填表失败', (_req, res) => {
  res.json({ success: true, ...stopMaitianAutoFill(cleanStr(_req.body?.jobId)) });
}));
app.post('/api/maitian/publish/focus', route('切换浏览器标签页失败', async (req, res) => {
  const { tabId, cdpPort } = req.body || {};
  if (!tabId || typeof tabId !== 'string') return res.status(400).json({ error: '缺少 tabId' });
  const ok = await focusMaitianAutoFillTab(tabId, optNum(cdpPort));
  if (!ok) return res.status(409).json({ error: '原页面已关闭或已离开创作者后台。' });
  res.json({ success: true });
}));
app.get('/api/maitian/analytics', route('读取全平台长势数据失败', async (req, res) => {
  const [runtime, analytics] = await Promise.all([getMaitianRuntimeStatus(optNum(req.query.cdpPort)), Promise.resolve(getSavedMaitianAnalytics())]);
  res.json({ cdpRunning: runtime.cdpRunning, ...analytics });
}));
app.post('/api/maitian/collect', route('创作者后台数据采集异常', async (req, res) => {
  const { platforms, xHandle, cdpPort } = req.body || {};
  const result = await collectMaitianAnalytics({ platforms: Array.isArray(platforms) ? platforms : undefined, xHandle: cleanStr(xHandle), cdpPort: optNum(cdpPort) });
  if (Array.isArray(result.postMetrics) && result.postMetrics.length) {
    recordWorkSnapshots(
      result.postMetrics
        .filter((pm: any) => pm?.url || pm?.variantId || pm?.title)
        .map((pm: any) => ({
          accountId: `self:${normalizePlatformKey(pm.platform)}`,
          workId: pm.url || pm.variantId || pm.title,
          likes: pm.likes, favorites: pm.favorites, comments: pm.comments, shares: pm.shares, views: pm.views,
        }))
    );
  }
  invalidateMobileSnapshotCache();
  res.json(result);
}, { success: false, cdpRunning: false }));
app.post('/api/maitian/post-metrics/query', route('单篇帖子数据查询异常', async (req, res) => {
  const { url, title, platform, projectId, variantId, save = true, cdpPort } = req.body || {};
  const cleanUrl = cleanStr(url);
  if (!cleanUrl) return res.status(400).json({ success: false, cdpRunning: false, platform: null, metric: null, error: '请提供要查询的帖子公开链接 (url)' });
  const result = await collectSinglePostByUrl({
    url: cleanUrl, title: cleanStr(title), platform: cleanStr(platform), projectId: cleanStr(projectId),
    variantId: cleanStr(variantId), save: save !== false, cdpPort: optNum(cdpPort),
  });
  if (result?.metric) {
    const pm: any = result.metric;
    recordWorkSnapshots([{
      accountId: `self:${normalizePlatformKey(pm.platform || platform)}`,
      workId: pm.url || cleanUrl,
      likes: pm.likes, favorites: pm.favorites, comments: pm.comments, shares: pm.shares, views: pm.views,
    }]);
  }
  invalidateMobileSnapshotCache();
  res.json(result);
}, { success: false, cdpRunning: false, platform: null, metric: null }));
app.delete('/api/maitian/post-metrics', route('删除单篇数据记录失败', (req, res) => {
  const url = cleanStr(req.body?.url) || cleanStr(req.query?.url);
  if (!url) return res.status(400).json({ error: '缺少要删除的帖子链接 (url)' });
  const result = deleteSavedPostMetric(url);
  invalidateMobileSnapshotCache();
  res.json({ success: true, ...result });
}));

// --- 17b. 5-Platform Auto-Discovery Sync & LAN/Tailscale Mobile Gateway ---
app.get('/api/mobile-gateway/info', route('读取手机端网关信息失败', async (_req, res) => {
  const info = getDesktopMobileGatewayInfo();
  const runtime = await getMaitianRuntimeStatus(info.sync.state.cdpPort);
  res.json({ ...info, cdpRunning: runtime.cdpRunning });
}));
app.post('/api/mobile-gateway/rotate-key', route('重置手机端访问口令失败', (_req, res) => {
  rotateMobileAccessKey();
  res.json({ success: true, ...getDesktopMobileGatewayInfo() });
}));
app.post('/api/mobile-gateway/cloud/push', route('推送最新快照到 Cloudflare 失败', async (_req, res) => {
  const result = await pushSnapshotToCloudflare();
  res.json({ ...result, info: getDesktopMobileGatewayInfo() });
}));
app.get('/api/mobile-gateway/snapshot', route('读取手机数据快照失败', (_req, res) => {
  res.json(buildMobileSnapshot());
}));
app.get('/api/mobile-gateway/post', route('读取单条作品历史失败', (req, res) => {
  const key = cleanStr(req.query?.postKey);
  if (!key) return res.status(400).json({ error: '缺少 postKey' });
  return sendOr404(res, getMobilePostDetail(key), '未找到该作品记录');
}));
app.get('/api/sync/five-platforms/status', route('读取 5 平台自动同步状态失败', async (_req, res) => {
  const meta = getSyncRuntimeMeta();
  const runtime = await getMaitianRuntimeStatus(meta.state.cdpPort);
  res.json({ ...meta, cdpRunning: runtime.cdpRunning });
}));
app.post('/api/sync/five-platforms/run', route('5 平台自动查新与采数失败', async (req, res) => {
  const platforms = Array.isArray(req.body?.platforms)
    ? req.body.platforms.filter((p: unknown): p is SyncPlatformId => typeof p === 'string' && SYNC_PLATFORMS.includes(p as SyncPlatformId))
    : undefined;
  const result = await runFivePlatformAutoSync({
    platforms,
    cdpPort: optNum(req.body?.cdpPort),
    trigger: 'manual',
    forceRefresh: Boolean(req.body?.forceRefresh),
    autoLaunchChrome: req.body?.autoLaunchChrome !== undefined ? Boolean(req.body.autoLaunchChrome) : undefined,
  });
  res.json({ ...result, cloudPush: await pushSnapshotToCloudflare().catch(() => ({ pushed: false })), snapshot: buildMobileSnapshot(true) });
}));
app.post('/api/sync/five-platforms/config', route('保存 5 平台自动同步配置失败', (req, res) => {
  const { enabled, intervalMinutes, dailySweepHour, dailySweepMinute, platforms, autoLaunchChrome, cdpPort } = req.body || {};
  const state = savePlatformSyncState({
    ...(enabled !== undefined ? { enabled: Boolean(enabled) } : {}),
    ...(intervalMinutes !== undefined ? { intervalMinutes: Number(intervalMinutes) } : {}),
    ...(dailySweepHour !== undefined ? { dailySweepHour: Number(dailySweepHour) } : {}),
    ...(dailySweepMinute !== undefined ? { dailySweepMinute: Number(dailySweepMinute) } : {}),
    ...(Array.isArray(platforms) ? { platforms } : {}),
    ...(autoLaunchChrome !== undefined ? { autoLaunchChrome: Boolean(autoLaunchChrome) } : {}),
    ...(cdpPort !== undefined ? { cdpPort: Number(cdpPort) } : {}),
  });
  res.json({ success: true, state });
}));

// --- 18. 100x Autonomous Factory & Self-Evolving Skill Compounding Engine ---
app.get('/api/factory/overview', route('读取自治工厂总览失败', async (_req, res) => {
  res.json({
    skills: getAllLiveSkillsSummary(),
    hunter: getDailyHunterState(),
    signals: getIntelSignals('pending'),
    proposals: getEvolutionProposals(),
    events: getEvolutionEvents().slice(0, 30),
    geminiCli: await getGeminiCliStatus(),
  });
}));

app.post('/api/factory/hunter/config', route('保存每日自动寻题配置失败', (req, res) => {
  const { enabled, scheduledHour, scheduledMinute, tracks, includeTikHub } = req.body || {};
  const hunter = saveDailyHunterState({
    ...(enabled !== undefined ? { enabled: Boolean(enabled) } : {}),
    ...(scheduledHour !== undefined ? { scheduledHour: Number(scheduledHour) } : {}),
    ...(scheduledMinute !== undefined ? { scheduledMinute: Number(scheduledMinute) } : {}),
    ...(Array.isArray(tracks) ? { tracks } : {}),
    ...(includeTikHub !== undefined ? { includeTikHub: Boolean(includeTikHub) } : {}),
  });
  res.json({ success: true, hunter });
}));

app.post('/api/factory/intel/sweep', route('双核情报扫描失败', async (req, res) => {
  const { query, tracks, includeTikHub } = req.body || {};
  const sweep = await runDualCoreIntelSweep({
    query: cleanStr(query),
    tracks: Array.isArray(tracks) ? tracks : undefined,
    includeTikHub: includeTikHub !== undefined ? Boolean(includeTikHub) : undefined,
  });
  invalidateMobileSnapshotCache();
  pushSnapshotToCloudflare().catch(() => {});
  res.json({
    success: true,
    ...sweep,
    hunter: getDailyHunterState(),
  });
}));

app.post('/api/factory/research', route('自定选题全网深搜失败', async (req, res) => {
  const { topic, includeTikHub } = req.body || {};
  if (!cleanStr(topic)) return res.status(400).json({ error: '请输入你想深搜的选题或想法' });
  const dossier = await researchCustomTopic(cleanStr(topic)!, { includeTikHub: Boolean(includeTikHub) });
  res.json({ success: true, dossier });
}));

app.post('/api/factory/research/adopt', route('采纳深搜证据包立项失败', (req, res) => {
  const { topic, userAngle, evidence } = req.body || {};
  if (!cleanStr(topic)) return res.status(400).json({ error: '选题标题不能为空' });
  const result = adoptResearchDossier({
    topic: cleanStr(topic)!,
    userAngle: cleanStr(userAngle),
    evidence: Array.isArray(evidence) ? evidence : [],
  });
  res.json({ success: true, ...result });
}));

app.post('/api/factory/intel/custom', route('收藏或搜寻自定义兴趣失败', async (req, res) => {
  const input = cleanStr(req.body?.input);
  if (!input) return res.status(400).json({ error: '请输入想看的话题或粘贴链接' });
  const result = await shareOrSearchCustomInterest(input);
  invalidateMobileSnapshotCache();
  pushSnapshotToCloudflare().catch(() => {});
  res.json({ success: true, ...result, snapshot: buildMobileSnapshot(true) });
}));

app.post('/api/factory/intel/ingest', route('录入情报信号失败', (req, res) => {
  const { title, summary, url, source, originRegion, overseasMomentum, domesticSupplyCount, quotes } = req.body || {};
  if (!cleanStr(title)) return res.status(400).json({ error: '信号标题不能为空' });
  const signal = ingestIntelSignal({
    title: cleanStr(title)!, summary: cleanStr(summary), url: cleanStr(url), source, originRegion,
    overseasMomentum: optNum(overseasMomentum), domesticSupplyCount: optNum(domesticSupplyCount),
    quotes: Array.isArray(quotes) ? quotes : undefined,
  });
  res.json({ success: true, signal });
}));

app.post('/api/factory/intel/:id/triage', route('选题裁决失败', (req, res) => {
  const { decision, userAngle, rejectReason, banKeyword } = req.body || {};
  if (decision !== 'accept' && decision !== 'reject') {
    return res.status(400).json({ error: 'decision 必须为 accept 或 reject' });
  }
  const result = updateIntelSignalStatus(req.params.id, decision, { userAngle: cleanStr(userAngle), rejectReason: cleanStr(rejectReason) });
  const feedback = recordTriageFeedback({
    title: result.signal.title,
    summary: result.signal.summary,
    source: result.signal.source,
    overseasMomentum: result.signal.overseasMomentum,
    domesticCount: result.signal.domesticSupplyCount,
    matchedThemes: result.signal.score.matchedThemes,
    decision,
    rejectReason: cleanStr(rejectReason),
    banKeyword: cleanStr(banKeyword),
  });
  invalidateMobileSnapshotCache();
  pushSnapshotToCloudflare().catch(() => {});
  res.json({ success: true, ...result, proposals: feedback.proposals });
}));

app.post('/api/factory/compile', route('100x 并发编译失败', async (req, res) => {
  const { projectId, title, masterContent, userAngle, platforms, hookId, useModel, model, persistToProject, exportMaitian } = req.body || {};
  if (!cleanStr(projectId) && !cleanStr(title)) return res.status(400).json({ error: 'projectId 或 title 不能为空' });
  const result = await compileProjectParallel({
    projectId: cleanStr(projectId), title: cleanStr(title), masterContent: typeof masterContent === 'string' ? masterContent : undefined,
    userAngle: cleanStr(userAngle), platforms: Array.isArray(platforms) ? platforms : undefined,
    hookId: cleanStr(hookId), useModel: Boolean(useModel), model: cleanStr(model), persistToProject: persistToProject !== false, exportMaitian: Boolean(exportMaitian),
  });
  res.json({ success: true, ...result });
}));

app.post('/api/factory/cover/generate', route('Gemini 生成封面失败', async (req, res) => {
  const { prompt, aspectRatio = '3:4', projectId } = req.body || {};
  if (!cleanStr(prompt)) return res.status(400).json({ error: '生图提示词 prompt 不能为空' });
  const ratio = (['16:9', '4:3', '3:4', '1:1'] as const).includes(aspectRatio) ? aspectRatio : '3:4';
  const uploadsDir = path.resolve(db.getDataDir(), 'media', 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  const fileName = `gemini_cover_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.png`;
  const outPath = path.join(uploadsDir, fileName);
  const gen = await generateCoverWithGeminiCli({ prompt: cleanStr(prompt)!, aspectRatio: ratio, outPath });
  const savedFile = path.basename(gen.savedPath);
  const dim = inspectImageDimensions(gen.savedPath);
  res.json({
    success: true,
    model: gen.model,
    aspectRatio: ratio,
    projectId: cleanStr(projectId),
    url: `/api/assets/uploads/${savedFile}`,
    path: gen.savedPath,
    width: dim.valid ? dim.width : undefined,
    height: dim.valid ? dim.height : undefined,
  });
}));

app.post('/api/factory/evolve/diff', route('改稿 Diff 蒸馏失败', async (req, res) => {
  const { aiDraft, userFinal, platform, projectId, variantId, hookType, autoApply } = req.body || {};
  if (typeof aiDraft !== 'string' || typeof userFinal !== 'string') {
    return res.status(400).json({ error: 'aiDraft 与 userFinal 必须为字符串' });
  }
  if (cleanStr(projectId) && cleanStr(variantId)) {
    db.updateVariant(cleanStr(projectId)!, cleanStr(variantId)!, { content: userFinal });
  }
  const result = await recordEditDiff({
    aiDraft, userFinal, platform: cleanStr(platform) || 'x',
    projectId: cleanStr(projectId), variantId: cleanStr(variantId), hookType: cleanStr(hookType), autoApply: Boolean(autoApply),
  });
  res.json({ success: true, ...result });
}));

app.post('/api/factory/evolve/analyze', route('复利归因分析失败', (_req, res) => {
  res.json({ success: true, ...analyzeTelemetryAndProposeSpinouts() });
}));

app.post('/api/factory/evolve/proposals/:id/apply', route('应用 Skill 进化提案失败', (req, res) => {
  res.json({ success: true, ...applyEvolutionProposal(req.params.id), skills: getAllLiveSkillsSummary() });
}));

app.post('/api/factory/intel/preview', route('拉取原文预览失败', async (req, res) => {
  const { url, storyUrl } = req.body || {};
  if (!cleanStr(url) && !cleanStr(storyUrl)) return res.status(400).json({ error: '缺少原文链接 url 或 storyUrl' });
  const preview = await previewIntelSource({ url: cleanStr(url), storyUrl: cleanStr(storyUrl) });
  res.json({ success: true, preview });
}));

app.post('/api/factory/evolve/exemplar', route('收录声线范本失败', (req, res) => {
  const { text, platform, hookType, sourceUrl } = req.body || {};
  if (!cleanStr(text)) return res.status(400).json({ error: '范本内容不能为空' });
  const result = promoteExemplarDirect({
    text: cleanStr(text)!, platform: cleanStr(platform), hookType: cleanStr(hookType), sourceUrl: cleanStr(sourceUrl),
  });
  res.json({ success: true, ...result, skills: getAllLiveSkillsSummary() });
}));

app.delete('/api/factory/evolve/exemplar/:id', route('移除声线范本失败', (req, res) => {
  const result = removeGoldenExemplar(req.params.id);
  res.json({ success: true, ...result, skills: getAllLiveSkillsSummary() });
}));

app.post('/api/factory/evolve/proposals/:id/dismiss', route('忽略进化提案失败', (req, res) => {
  res.json({ success: true, proposal: dismissEvolutionProposal(req.params.id) });
}));

// --- 19. Video URL -> Transcript -> 100x Multi-Platform Rewrite Pipeline ---
app.get('/api/video/transcripts', route('获取视频口播历史失败', (_req, res) => {
  res.json({
    runtime: getVideoTranscriptRuntimeStatus(),
    items: getVideoTranscriptHistory(),
  });
}));
app.post('/api/video/transcribe', route('提取视频口播逐字稿失败', async (req, res) => {
  const { input, url, proofread = true, preferSubtitles = true, useBrowserCookies = false, saveToSources = true } = req.body || {};
  const rawInput = cleanStr(input) || cleanStr(url);
  if (!rawInput) return res.status(400).json({ error: '请粘贴视频链接或分享文案' });
  const record = await extractVideoTranscript({
    input: rawInput,
    proofread: proofread !== false,
    preferSubtitles: preferSubtitles !== false,
    useBrowserCookies: Boolean(useBrowserCookies),
    saveToSources: saveToSources !== false,
  });
  res.json({ success: true, record });
}));
app.post('/api/video/transcripts/compile', route('口播逐字稿一键改写多平台失败', async (req, res) => {
  const { transcriptId, title, transcript, url, author, userAngle, platforms, useModel = true, model, exportMaitian = false } = req.body || {};
  if (!cleanStr(transcriptId) && !cleanStr(transcript)) {
    return res.status(400).json({ error: '请提供 transcriptId 或逐字稿正文' });
  }
  const result = await compileTranscriptToPlatforms({
    transcriptId: cleanStr(transcriptId),
    title: cleanStr(title),
    transcript: typeof transcript === 'string' ? transcript : undefined,
    url: cleanStr(url),
    author: cleanStr(author),
    userAngle: cleanStr(userAngle),
    platforms: Array.isArray(platforms) ? platforms : undefined,
    useModel: useModel !== false,
    model: cleanStr(model),
    exportMaitian: Boolean(exportMaitian),
  });
  res.json({ success: true, ...result });
}));
app.delete('/api/video/transcripts/:id', route('删除视频口播记录失败', (req, res) => {
  return deleteVideoTranscriptRecord(req.params.id)
    ? res.json({ success: true })
    : res.status(404).json({ error: '口播记录不存在' });
}));

// Never reflect a malformed request body, JSON parser preview, or stack trace.
app.use(((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof PrivacyError) return res.status(err.statusCode).json(privacyFailure(err));
  if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large') {
    return res.status(err.status || 400).json({ error: '请求体格式或长度不符合要求。' });
  }
  if (req.path.startsWith('/api/')) return res.status(500).json(privacyFailure(err));
  next(err);
}) as express.ErrorRequestHandler);

// --- Single-Process Production Frontend Hosting (dist/) ---
if (fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
  app.use(
    express.static(DIST_DIR, {
      index: 'index.html',
      maxAge: '1h',
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
      },
    })
  );
  app.get(/^\/(?!api(?:\/|$)).*/, (_req, res) => {
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

// --- Background Timers & Loopback-Only Listener ---
function autoImportPendingIncoming() {
  try {
    for (const importId of handoffService.scanPendingIncoming()) {
      try { handoffService.importIncoming(importId); } catch {}
    }
  } catch {}
}
if (!isolatedTest) {
  setInterval(autoImportPendingIncoming, 3000);
  setInterval(checkSchedulerTick, 30000);
  setInterval(checkDailyHunterTick, 60000);
  setInterval(checkNightlyXSyncTick, 60000);
  setInterval(checkPlatformSyncTick, 60000);
  setInterval(checkCloudOpsSyncTick, 60000);
  setTimeout(autoImportPendingIncoming, 1000);
  setTimeout(checkSchedulerTick, 2000);
  setTimeout(checkDailyHunterTick, 3500);
  setTimeout(checkNightlyXSyncTick, 4500);
  setTimeout(checkCloudOpsSyncTick, 5500);
  setTimeout(checkPlatformSyncTick, 6500);
}

const server = app.listen(PORT, '127.0.0.1', () => {
  const address = server.address();
  const boundPort = address && typeof address === 'object' ? address.port : PORT;
  if (!isolatedTest) void recoverSplit().catch(()=>console.warn('请检查上次中断的麦田分流状态。'));
  console.log(`🚀 内容工作台服务已启动 (Loopback Only): http://127.0.0.1:${boundPort}${fs.existsSync(path.join(DIST_DIR, 'index.html')) ? ' [单进程前端托管已启用]' : ''}`);
  if (!isolatedTest && (PORT === 3001 || process.env.MOBILE_PORT) && process.env.DISABLE_MOBILE_GATEWAY !== 'true') {
    startMobileGatewayServer();
  }
});

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    const stopped = stopForShutdown();
    server.close(() => void stopped.finally(()=>process.exit(0)));
    setTimeout(() => process.exit(0), 16000).unref();
  });
}
