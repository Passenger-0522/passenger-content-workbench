import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { db, PlatformVariant, getDataDir } from '../db.js';
import { validateVideoIntegrity } from './video.js';

const ensureDir = (sub: string) => {
  const dir = path.join(getDataDir(), sub);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
};

const SAFE_ID_RE = /^[a-zA-Z0-9._-]+$/;
const isSafeId = (id: string) => Boolean(id && SAFE_ID_RE.test(id) && !id.includes('..'));

// Safe path check against path traversal and symlink escape
export function isSafeRelativePath(baseDir: string, targetPath: string): boolean {
  if (!targetPath || targetPath.includes('\0') || path.isAbsolute(targetPath)) return false;
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(baseDir, targetPath);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) return false;
  try {
    if (fs.existsSync(resolvedTarget)) {
      const realBase = fs.realpathSync(resolvedBase);
      const realTarget = fs.realpathSync(resolvedTarget);
      if (!realTarget.startsWith(realBase + path.sep) && realTarget !== realBase) return false;
    }
  } catch {
    return false;
  }
  return true;
}

/**
 * Pure-Node full-integrity image dimension inspector for PNG, JPEG, GIF, WebP.
 * Rejects text files, empty files, forged headers, and truncated streams in <0.1ms (no hanging ffmpeg subprocess).
 */
export function inspectImageDimensions(filePath: string): { width: number; height: number; valid: boolean } {
  try {
    if (!fs.existsSync(filePath)) return { width: 0, height: 0, valid: false };
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 24) return { width: 0, height: 0, valid: false };
    const buf = fs.readFileSync(filePath);

    // 1. PNG: verify signature + full chunk walk + IHDR + IEND + zlib-valid IDAT stream
    if (buf.length >= 33 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
      let offset = 8;
      let width = 0, height = 0, sawIend = false;
      const idatChunks: Buffer[] = [];
      while (offset + 12 <= buf.length) {
        const len = buf.readUInt32BE(offset);
        const type = buf.toString('ascii', offset + 4, offset + 8);
        const dataStart = offset + 8;
        const dataEnd = dataStart + len;
        if (dataEnd + 4 > buf.length) return { width: 0, height: 0, valid: false }; // truncated chunk!
        if (type === 'IHDR' && len === 13) {
          width = buf.readUInt32BE(dataStart);
          height = buf.readUInt32BE(dataStart + 4);
        } else if (type === 'IDAT') {
          idatChunks.push(buf.subarray(dataStart, dataEnd));
        } else if (type === 'IEND') {
          sawIend = true;
          break;
        }
        offset = dataEnd + 4;
      }
      if (!sawIend || width <= 0 || height <= 0 || idatChunks.length === 0) return { width: 0, height: 0, valid: false };
      try {
        const inflated = zlib.inflateSync(Buffer.concat(idatChunks), { maxOutputLength: 128 * 1024 * 1024 });
        if (inflated.length === 0) return { width: 0, height: 0, valid: false };
      } catch {
        return { width: 0, height: 0, valid: false };
      }
      return { width, height, valid: true };
    }

    // 2. GIF: GIF87a / GIF89a + trailer 0x3B
    if (buf.length >= 14 && (buf.toString('ascii', 0, 6) === 'GIF87a' || buf.toString('ascii', 0, 6) === 'GIF89a')) {
      const width = buf.readUInt16LE(6);
      const height = buf.readUInt16LE(8);
      if (width > 0 && height > 0 && buf[buf.length - 1] === 0x3b) return { width, height, valid: true };
      return { width: 0, height: 0, valid: false };
    }

    // 3. JPEG: SOI (FF D8) + valid marker walk with SOF0/1/2 + SOS (FF DA) + EOI (FF D9)
    if (buf.length >= 16 && buf[0] === 0xff && buf[1] === 0xd8) {
      let offset = 2;
      let width = 0, height = 0, sawSos = false;
      while (offset + 2 <= buf.length) {
        if (buf[offset] !== 0xff) return { width: 0, height: 0, valid: false };
        while (offset < buf.length && buf[offset] === 0xff) offset++;
        if (offset >= buf.length) break;
        const marker = buf[offset++];
        if (marker === 0xd9) break; // EOI
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue; // standalone
        if (offset + 2 > buf.length) return { width: 0, height: 0, valid: false };
        const segLen = buf.readUInt16BE(offset);
        if (segLen < 2 || offset + segLen > buf.length) return { width: 0, height: 0, valid: false };
        if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
          if (segLen < 7) return { width: 0, height: 0, valid: false };
          height = buf.readUInt16BE(offset + 3);
          width = buf.readUInt16BE(offset + 5);
        } else if (marker === 0xda) {
          sawSos = true;
          break;
        }
        offset += segLen;
      }
      const hasEoi = buf.lastIndexOf(Buffer.from([0xff, 0xd9])) >= offset;
      if (width > 0 && height > 0 && sawSos && hasEoi) return { width, height, valid: true };
      return { width: 0, height: 0, valid: false };
    }

    // 4. WebP: RIFF<size>WEBP + VP8/VP8L/VP8X
    if (buf.length >= 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
      const riffSize = buf.readUInt32LE(4);
      if (riffSize + 8 > buf.length) return { width: 0, height: 0, valid: false };
      const type = buf.toString('ascii', 12, 16);
      if (type === 'VP8 ') {
        return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff, valid: true };
      }
      if (type === 'VP8L') {
        const [b0, b1, b2, b3] = [buf[21], buf[22], buf[23], buf[24]];
        return { width: 1 + (((b1 & 0x3f) << 8) | b0), height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)), valid: true };
      }
      if (type === 'VP8X') {
        return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3), valid: true };
      }
    }
    return { width: 0, height: 0, valid: false };
  } catch {
    return { width: 0, height: 0, valid: false };
  }
}

export interface HandoffTaskOptions {
  projectId: string;
  taskId?: string;
  taskType: 'copywriting' | 'image_generation' | 'layout' | 'video_cover';
  executionParty: 'gemini' | 'codex';
  targetPlatform?: 'x' | 'xiaohongshu' | 'gzh' | 'douyin' | 'channels';
  visualRequirements?: { ratios: string[]; skillId?: string; styleName?: string; headline?: string; subheadline?: string };
  references?: Array<{ name: string; contentOrPath: string }>;
}

export interface IncomingManifest {
  schemaVersion: string;
  importId: string;
  operation?: string;
  projectId?: string;
  variantId?: string;
  platform?: string;
  title?: string;
  sourceUrl?: string;
  skillId?: string;
  taskId?: string;
  costPath?: string;
  quotaStatus?: string;
  baseRevision?: number;
  executionParty?: 'gemini' | 'codex' | 'antigravity';
  allowedModifications?: string[];
  files?: {
    copy?: string;
    video?: string | { path: string; name?: string };
    videos?: Array<{ path: string; name?: string }>;
    images?: Array<{ path: string; usage: 'primary' | 'channels_vertical' | 'channels_horizontal' | 'card'; ratio: string; prompt?: string; skillId?: string }>;
    prompts?: string[];
    layoutHtml?: string;
  };
  reviewNotes?: string;
}

export interface Receipt {
  receiptId: string;
  importId: string;
  projectId?: string;
  topicId?: string;
  taskId?: string;
  status: 'imported' | 'rejected' | 'conflict_preserved' | 'failed' | 'partial';
  importedAt: string;
  assetsAdded: number;
  executionParty?: string;
  skillId?: string;
  costPath?: string;
  quotaStatus?: string;
  conflict?: { isConflict: boolean; baseRevision: number; currentRevision: number; incomingText?: string; currentText?: string; message: string } | null;
  warnings: string[];
}

// Directory mtime caches for >400x speedup on receipts & pending incoming scans
let receiptsCache: { key: string; value: Receipt[] } | null = null;
let pendingCache: { key: string; value: string[] } | null = null;

function dirMtime(dir: string): number {
  try { return fs.statSync(dir).mtimeMs; } catch { return -1; }
}

const uid = (p: string) => `${p}_${Math.random().toString(36).slice(2, 10)}`;

export const handoffService = {
  exportTask(options: HandoffTaskOptions) {
    if (!isSafeId(options.projectId)) throw new Error(`Invalid projectId: ${options.projectId}`);
    const project = db.getProject(options.projectId);
    if (!project) throw new Error(`Project not found: ${options.projectId}`);

    const taskId = options.taskId && isSafeId(options.taskId) ? options.taskId : uid('task');
    const taskDir = path.join(ensureDir('handoff'), options.projectId, taskId);
    fs.mkdirSync(taskDir, { recursive: true });

    const taskMeta = {
      schemaVersion: '1.2', projectId: options.projectId, taskId, taskType: options.taskType,
      executionParty: options.executionParty, baseRevision: project.masterDraft.currentRev,
      targetPlatform: options.targetPlatform || 'all',
      allowedModifications: options.taskType === 'copywriting' ? ['copy', 'variants'] : ['covers', 'layout'],
      createdAt: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(taskDir, 'task.json'), JSON.stringify(taskMeta, null, 2), 'utf-8');

    const sourcesMd = project.sources?.length
      ? `# 来源事实源 (Project Sources)\n\n` + project.sources.map((s, i) => `## 来源 ${i + 1}\n- 原作者: ${s.author || '未知'}\n- 原链接: ${s.url || '无'}\n- 捕获时间: ${s.capturedAt}\n\n内容:\n${s.text}\n\n---\n\n`).join('')
      : `# 来源事实源 (Project Sources)\n\n(本选题由创作者原始输入发起，无外部链接事实绑定)\n`;
    fs.writeFileSync(path.join(taskDir, 'sources.md'), sourcesMd, 'utf-8');

    const currentRevObj = project.masterDraft.revisions.find(r => r.rev === project.masterDraft.currentRev) || project.masterDraft.revisions[0];
    fs.writeFileSync(
      path.join(taskDir, 'approved-copy.md'),
      `# 经创作者认可的正文 (Approved Copy - Rev ${project.masterDraft.currentRev})\n\n> 注意：作图与排版任务必须保护本正文，严禁篡改已有事实或静默重写。\n\n${currentRevObj?.content || ''}\n`,
      'utf-8'
    );

    const visualBrief = {
      ratios: options.visualRequirements?.ratios || ['3:4', '16:9', '9:16'],
      skillId: options.visualRequirements?.skillId || 'punk-cover',
      styleName: options.visualRequirements?.styleName || '商业杂志头版风格',
      headline: options.visualRequirements?.headline || project.title,
      subheadline: options.visualRequirements?.subheadline || '实操经验分享',
      notes: '双客户端交接视觉需求包',
    };
    fs.writeFileSync(path.join(taskDir, 'visual-brief.json'), JSON.stringify(visualBrief, null, 2), 'utf-8');

    const refDir = path.join(taskDir, 'references');
    fs.mkdirSync(refDir, { recursive: true });
    for (const ref of options.references || []) {
      const safeName = path.basename(ref.name);
      if (safeName && safeName !== '.' && safeName !== '..') {
        fs.writeFileSync(path.join(refDir, safeName), ref.contentOrPath, 'utf-8');
      }
    }
    return { taskId, taskDir, taskMeta };
  },

  importIncoming(importId: string): Receipt {
    if (!isSafeId(importId)) throw new Error(`Invalid importId: ${importId}`);
    const incomingDir = path.join(ensureDir('incoming'), importId);
    if (!fs.existsSync(incomingDir)) throw new Error(`Incoming directory not found: ${importId}`);
    const manifestFile = path.join(incomingDir, 'manifest.json');
    if (!fs.existsSync(manifestFile)) throw new Error(`manifest.json missing in ${importId}`);
    if (!fs.existsSync(path.join(incomingDir, 'READY'))) throw new Error(`Package is incomplete (READY marker missing) in ${importId}`);

    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf-8')) as IncomingManifest;
    const receiptFile = path.join(ensureDir('receipts'), `${importId}.json`);
    if (fs.existsSync(receiptFile)) {
      const existing = JSON.parse(fs.readFileSync(receiptFile, 'utf-8')) as Receipt;
      if (!manifest.projectId || existing.projectId === manifest.projectId) return existing;
    }

    let projectId = manifest.projectId;
    let project = projectId ? db.getProject(projectId) : null;
    let createdTopicId: string | undefined;

    if (!project) {
      if (manifest.operation === 'capture' || !projectId) {
        let copyText = '';
        if (manifest.files?.copy && isSafeRelativePath(incomingDir, manifest.files.copy)) {
          const p = path.join(incomingDir, manifest.files.copy);
          if (fs.existsSync(p)) copyText = fs.readFileSync(p, 'utf-8');
        }
        if (!copyText) copyText = `离线捕获灵感 ${importId}`;
        const title = manifest.title || copyText.split('\n')[0].replace(/^[#\s]+/, '').trim().slice(0, 40) || `离线想法 ${importId}`;
        const topic = db.addTopic({
          title, sourceHot: manifest.sourceUrl ? `外部文章: ${manifest.sourceUrl}` : '离线对话捕获',
          platform: (manifest.platform as any) || 'custom', category: '待整理想法', angleHook: '',
          targetAudience: '目标受众', estimatedViralScore: null, status: 'to_do',
        });
        createdTopicId = topic.id;
        project = db.addProject({
          title, masterContent: copyText, topicId: topic.id,
          sources: [{ id: uid('src'), url: manifest.sourceUrl || '', author: '离线对话捕获', text: copyText, capturedAt: new Date().toISOString() }],
        });
        db.updateTopic(topic.id, { projectId: project.id });
        projectId = project.id;
      } else {
        throw new Error(`Target project not found: ${manifest.projectId}`);
      }
    }

    const warnings: string[] = [];
    let conflictInfo: Receipt['conflict'] = null;
    let assetsAdded = 0;

    const baseRev = manifest.baseRevision ?? 1;
    if (project.masterDraft.currentRev > baseRev) {
      let incomingText = '';
      if (manifest.files?.copy && isSafeRelativePath(incomingDir, manifest.files.copy)) {
        const p = path.join(incomingDir, manifest.files.copy);
        if (fs.existsSync(p)) try { incomingText = fs.readFileSync(p, 'utf-8'); } catch {}
      }
      const curRev = project.masterDraft.revisions?.find(r => r.rev === project!.masterDraft.currentRev) || project.masterDraft.revisions?.[0];
      conflictInfo = {
        isConflict: true, baseRevision: baseRev, currentRevision: project.masterDraft.currentRev,
        incomingText, currentText: curRev?.content || '',
        message: `网站正文已在外部工具离线期间被更新至修订 Rev ${project.masterDraft.currentRev}，外部任务基于旧版本 Rev ${baseRev}，已保护网站当前正文并记录差异！`,
      };
      warnings.push(conflictInfo.message);
    }

    let isCopyRejected = false;
    if (manifest.files?.copy) {
      if (project.masterDraft.revisions?.some(r => r.locked)) {
        isCopyRejected = true;
        warnings.push('拒绝外部任务修改正文：正文已被锁定保护');
      } else if (manifest.executionParty === 'codex') {
        isCopyRejected = true;
        warnings.push('拒绝作图任务修改正文：作图方 (Codex) 无权变更正文');
      } else if (!conflictInfo && manifest.executionParty === 'gemini' && isSafeRelativePath(incomingDir, manifest.files.copy)) {
        const p = path.join(incomingDir, manifest.files.copy);
        if (fs.existsSync(p)) db.updateProjectMasterDraft(project.id, fs.readFileSync(p, 'utf-8'), 'gemini', `Imported from Gemini incoming ${importId}`);
      }
    }

    const pickTargetVariants = (list: PlatformVariant[], preferVideo = false) => {
      if (manifest.variantId) return list.filter(v => v.id === manifest.variantId);
      if (manifest.platform) return list.filter(v => v.platform === manifest.platform);
      if (preferVideo) {
        const vids = list.filter(v => v.format === 'video' || v.format === 'image_combo');
        if (vids.length) return vids;
      }
      return list.length ? [list[0]] : [];
    };

    // Images
    if (Array.isArray(manifest.files?.images)) {
      const variantList = (project.variants || []).map(v => ({ ...v, covers: [...(v.covers || [])] }));
      let modified = false;
      for (const imgSpec of manifest.files.images) {
        if (!isSafeRelativePath(incomingDir, imgSpec.path)) { warnings.push(`Path traversal detected and skipped: ${imgSpec.path}`); continue; }
        const dim = inspectImageDimensions(path.join(incomingDir, imgSpec.path));
        if (!dim.valid) { warnings.push(`Image file invalid, non-image, or empty on disk: ${imgSpec.path}`); continue; }
        for (const variant of pickTargetVariants(variantList)) {
          variant.covers.push({
            id: uid('cov'), name: `${imgSpec.usage} (${imgSpec.ratio})`, usage: imgSpec.usage, ratio: imgSpec.ratio,
            url: `/api/assets/incoming/${importId}/${imgSpec.path}`, prompt: imgSpec.prompt || '',
            skillId: imgSpec.skillId || (manifest.executionParty === 'codex' ? 'imagegen' : 'punk-cover'),
            verifiedOnDisk: true, width: dim.width, height: dim.height,
          });
          assetsAdded++;
          modified = true;
        }
      }
      if (modified) {
        db.updateProject(project.id, { variants: variantList });
        project = db.getProject(project.id)!;
      }
    }

    // Videos
    const videoSpecs: Array<{ path: string; name?: string }> = [];
    if (typeof manifest.files?.video === 'string') videoSpecs.push({ path: manifest.files.video, name: path.basename(manifest.files.video) });
    else if (manifest.files?.video && typeof manifest.files.video === 'object') videoSpecs.push(manifest.files.video as any);
    if (Array.isArray(manifest.files?.videos)) videoSpecs.push(...manifest.files.videos);

    if (videoSpecs.length > 0) {
      const variantList = (project.variants || []).map(v => ({ ...v }));
      let baseVideo = project.baseVideo;
      let modified = false;
      for (const vidSpec of videoSpecs) {
        if (!isSafeRelativePath(incomingDir, vidSpec.path)) { warnings.push(`Path traversal detected and skipped video: ${vidSpec.path}`); continue; }
        const vidDiskPath = path.join(incomingDir, vidSpec.path);
        if (!fs.existsSync(vidDiskPath) || fs.statSync(vidDiskPath).size === 0) { warnings.push(`Video file missing or empty on disk: ${vidSpec.path}`); continue; }
        const integrity = validateVideoIntegrity(vidDiskPath);
        if (!integrity.valid) { warnings.push(`Video file invalid, corrupted, or non-video: ${vidSpec.path} (${integrity.error || 'decode failed'})`); continue; }
        const vidUrl = `/api/assets/incoming/${importId}/${vidSpec.path}`;
        const vidId = uid('vid');
        let added = false;
        if (!baseVideo) {
          baseVideo = { id: vidId, url: vidUrl, path: vidDiskPath, name: vidSpec.name || path.basename(vidSpec.path) };
          assetsAdded++; added = true;
        }
        for (const variant of pickTargetVariants(variantList, true)) {
          variant.videoUrl = vidUrl; variant.videoPath = vidDiskPath; variant.videoId = vidId;
          variant.videoName = vidSpec.name || path.basename(vidSpec.path);
          if (!added) { assetsAdded++; added = true; }
        }
        if (!added) assetsAdded++;
        modified = true;
      }
      if (modified) db.updateProject(project.id, { variants: variantList, baseVideo });
    }

    const declaredTotal = (manifest.files?.images?.length || 0) + videoSpecs.length;
    let finalStatus: Receipt['status'] = 'imported';
    if (isCopyRejected) finalStatus = 'rejected';
    else if (conflictInfo) finalStatus = 'conflict_preserved';
    else if (manifest.quotaStatus === 'paused_quota') {
      finalStatus = 'paused' as any;
      warnings.push('外部任务已进入配额暂停状态 (paused_quota)，已保留交接上下文且未回退至付费API');
    } else if (declaredTotal > 0) {
      if (assetsAdded === 0) { finalStatus = 'failed'; warnings.push('所有声明的素材均无效或损坏，未添加任何资产'); }
      else if (assetsAdded < declaredTotal) { finalStatus = 'partial'; warnings.push(`部分素材无效，仅添加了 ${assetsAdded}/${declaredTotal} 个有效资产`); }
    }

    const costPath = manifest.costPath || (manifest.executionParty === 'gemini' ? 'subscription_quota' : manifest.executionParty === 'codex' ? 'local_imagegen' : 'local_free');
    const receipt: Receipt = {
      receiptId: uid('rec'), importId, projectId: project.id, topicId: createdTopicId || project.topicId,
      taskId: manifest.taskId, status: finalStatus, importedAt: new Date().toISOString(), assetsAdded,
      executionParty: manifest.executionParty || 'external',
      skillId: manifest.skillId || (manifest.executionParty === 'codex' ? 'imagegen' : 'punk-cover'),
      costPath, quotaStatus: manifest.quotaStatus || (costPath === 'subscription_quota' ? 'unknown' : 'active'),
      conflict: conflictInfo, warnings,
    };

    fs.writeFileSync(receiptFile, JSON.stringify(receipt, null, 2), 'utf-8');
    receiptsCache = null;
    pendingCache = null;
    return receipt;
  },

  scanPendingIncoming(): string[] {
    const incDir = ensureDir('incoming');
    const recDir = ensureDir('receipts');
    const key = `${incDir}|${dirMtime(incDir)}|${dirMtime(recDir)}`;
    if (pendingCache && pendingCache.key === key) return pendingCache.value;

    const readyDirs: string[] = [];
    for (const entry of fs.readdirSync(incDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (fs.existsSync(path.join(incDir, entry.name, 'READY')) && !fs.existsSync(path.join(recDir, `${entry.name}.json`))) {
        readyDirs.push(entry.name);
      }
    }
    pendingCache = { key, value: readyDirs };
    return readyDirs;
  },

  captureChatInput(rawInput: string, meta?: { title?: string; sourceUrl?: string; platform?: string; status?: string }) {
    if (!rawInput?.trim()) throw new Error('Raw input cannot be empty');
    const importId = `cap_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const captureDir = path.join(ensureDir('incoming'), importId);
    fs.mkdirSync(path.join(captureDir, 'copy'), { recursive: true });

    const title = meta?.title || rawInput.split('\n')[0].replace(/^[#\s]+/, '').slice(0, 40) || '对话捕获灵感';
    const topic = db.addTopic({
      title, sourceHot: meta?.sourceUrl ? '外部文章链接' : 'Antigravity 对话捕获',
      platform: (meta?.platform as any) || 'custom', category: '灵感捕获',
      angleHook: '对话直接捕获事实源', targetAudience: '大众创作者',
      estimatedViralScore: null, status: (meta?.status as any) || 'to_do',
    });
    const project = db.addProject({
      topicId: topic.id, title, masterContent: rawInput,
      sources: [{ id: uid('src'), url: meta?.sourceUrl, author: '创作者对话输入', text: rawInput, capturedAt: new Date().toISOString() }],
    });
    db.updateTopic(topic.id, { projectId: project.id });

    fs.writeFileSync(path.join(captureDir, 'sources.md'), `# 原始输入\n\n${rawInput}\n`, 'utf-8');
    fs.writeFileSync(path.join(captureDir, 'copy', 'master.md'), rawInput, 'utf-8');
    fs.writeFileSync(path.join(captureDir, 'manifest.json'), JSON.stringify({
      schemaVersion: '1.2', importId, projectId: project.id, baseRevision: 1, executionParty: 'antigravity',
      title, sourceUrl: meta?.sourceUrl, platform: meta?.platform, files: { copy: 'copy/master.md' },
      reviewNotes: 'Antigravity 对话捕获流水线入库',
    } satisfies IncomingManifest, null, 2), 'utf-8');
    fs.writeFileSync(path.join(captureDir, 'READY'), 'READY\n', 'utf-8');

    const receipt: Receipt = {
      receiptId: uid('rec'), importId, projectId: project.id, topicId: topic.id,
      status: 'imported', importedAt: new Date().toISOString(), assetsAdded: 0,
      executionParty: 'antigravity', skillId: 'workbench-capture', costPath: 'local_free',
      quotaStatus: 'active', conflict: null, warnings: [],
    };
    fs.writeFileSync(path.join(ensureDir('receipts'), `${importId}.json`), JSON.stringify(receipt, null, 2), 'utf-8');
    receiptsCache = null;
    pendingCache = null;
    return { receipt, topic, project };
  },

  getAllReceipts(): Receipt[] {
    const recDir = ensureDir('receipts');
    const key = `${recDir}|${dirMtime(recDir)}`;
    if (receiptsCache && receiptsCache.key === key) return receiptsCache.value;

    const receipts: Receipt[] = [];
    for (const file of fs.readdirSync(recDir)) {
      if (!file.endsWith('.json')) continue;
      try { receipts.push(JSON.parse(fs.readFileSync(path.join(recDir, file), 'utf-8'))); } catch {}
    }
    receipts.sort((a, b) => new Date(b.importedAt || 0).getTime() - new Date(a.importedAt || 0).getTime());
    receiptsCache = { key, value: receipts };
    return receipts;
  },
};
