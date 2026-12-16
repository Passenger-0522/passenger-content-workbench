import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { performance } from 'perf_hooks';
import { db, readJsonFile, writeJsonFile } from '../db.js';
import { callGeminiViaCli, findGeminiApiCli } from './gemini.js';
import { isSafePublicHttpUrl } from './intelEngine.js';
import { compileProjectParallel, CompileTargetPlatform } from './compilerEngine.js';

const execFileAsync = promisify(execFile);

export type VideoPlatform = 'youtube' | 'bilibili' | 'douyin' | 'xiaohongshu' | 'x' | 'local' | 'video';

export interface VideoTranscriptRecord {
  id: string;
  url: string;
  platform: VideoPlatform;
  title: string;
  author: string;
  durationSec: number | null;
  method: 'subtitles' | 'gemini_asr';
  modelUsed: string;
  rawTranscript: string;
  transcript: string;
  proofreadApplied: boolean;
  charCount: number;
  elapsedMs: number;
  sourceId?: string;
  projectId?: string;
  createdAt: string;
}

const TRANSCRIPTS_FILE = 'video_transcripts.json';
const MAX_INLINE_BYTES = 13.5 * 1024 * 1024; // stay safely under gemini-api 14 MB inline limit

function findBin(name: string, envOverride?: string): string | null {
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const candidates = [
    envOverride,
    path.join(os.homedir(), 'Documents', 'Playground', 'bin', name),
    path.join(os.homedir(), '.local', 'bin', name),
    path.join(os.homedir(), '.npm-global', 'bin', name),
    `/opt/homebrew/bin/${name}`,
    `/usr/local/bin/${name}`,
    ...pathDirs.map(d => path.join(d, name)),
  ].filter(Boolean) as string[];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

export function getVideoTranscriptRuntimeStatus() {
  const ytDlp = findBin('yt-dlp', process.env.YT_DLP_BIN);
  const ffmpeg = findBin('ffmpeg', process.env.FFMPEG_BIN);
  const geminiApi = findGeminiApiCli();
  return {
    ready: Boolean(ytDlp && ffmpeg && geminiApi),
    ytDlpPath: ytDlp,
    ffmpegPath: ffmpeg,
    geminiApiPath: geminiApi,
    supportedPlatforms: ['YouTube', 'B站 (bilibili / b23.tv)', '抖音 (v.douyin.com)', '小红书', 'X / Twitter'],
  };
}

/**
 * Extracts a clean public video URL from raw mobile share text (e.g. Douyin/Bilibili/XHS copy-paste text).
 */
export function extractVideoUrlFromInput(raw: string): { url: string | null; platform: VideoPlatform } {
  const text = String(raw || '').trim();
  if (!text) return { url: null, platform: 'video' };
  const match = text.match(/https?:\/\/[^\s"'<>\]】）)，,。！？]+/i);
  if (!match) return { url: null, platform: 'video' };
  const url = match[0].replace(/[.,;:!?)\]}'"）】》，。！？]+$/, '');
  if (!isSafePublicHttpUrl(url)) return { url: null, platform: 'video' };
  return { url, platform: detectVideoPlatform(url) };
}

export function detectVideoPlatform(url: string): VideoPlatform {
  const u = (url || '').toLowerCase();
  if (/(?:youtube\.com|youtu\.be)/.test(u)) return 'youtube';
  if (/(?:bilibili\.com|b23\.tv)/.test(u)) return 'bilibili';
  if (/(?:douyin\.com|iesdouyin\.com)/.test(u)) return 'douyin';
  if (/(?:xiaohongshu\.com|xhslink\.com)/.test(u)) return 'xiaohongshu';
  if (/(?:x\.com|twitter\.com|t\.co)/.test(u)) return 'x';
  return 'video';
}

/**
 * Parses VTT or SRT subtitle text into clean, de-duplicated spoken prose.
 */
export function parseSubtitleToPlainText(rawSub: string): string {
  if (!rawSub) return '';
  const lines = rawSub
    .replace(/\r/g, '')
    .replace(/^WEBVTT[^\n]*\n?/i, '')
    .replace(/^Kind:.*$/gim, '')
    .replace(/^Language:.*$/gim, '')
    .replace(/<[^>]+>/g, '')
    .split('\n');

  const out: string[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^\d+$/.test(line)) continue;
    if (/^\d{2}:\d{2}[:.]\d{2}/.test(line) || line.includes('-->')) continue;
    if (/^NOTE\b/i.test(line)) continue;
    if (out.length > 0 && (out[out.length - 1] === line || out[out.length - 1].endsWith(line))) continue;
    out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function getVideoTranscriptHistory(): VideoTranscriptRecord[] {
  return readJsonFile<VideoTranscriptRecord[]>(TRANSCRIPTS_FILE, []);
}

function saveVideoTranscriptRecord(rec: VideoTranscriptRecord): VideoTranscriptRecord {
  const list = getVideoTranscriptHistory().filter(x => x.id !== rec.id);
  writeJsonFile(TRANSCRIPTS_FILE, [rec, ...list].slice(0, 100));
  return rec;
}

export function deleteVideoTranscriptRecord(id: string): boolean {
  const list = getVideoTranscriptHistory();
  const next = list.filter(x => x.id !== id);
  if (next.length === list.length) return false;
  writeJsonFile(TRANSCRIPTS_FILE, next);
  return true;
}

/**
 * VideoHot-style gentle homophone proofreading:
 * Fixes ASR homophone typos & tech proper nouns while strictly preserving the speaker's original voice and phrasing.
 */
export async function proofreadTranscriptGentle(rawText: string): Promise<{ text: string; applied: boolean }> {
  const cleaned = (rawText || '').trim();
  if (!cleaned || !findGeminiApiCli()) return { text: cleaned, applied: false };
  try {
    const sys = [
      '你是严谨的口播逐字稿校对助手。',
      '规则：只修正语音识别产生的同音错别字、中英文科技专有名词拼写（如 Claude、Codex、Gemini、Agent、MCP、GitHub、API、SaaS、Cursor、OpenAI、DeepSeek）和自然断句分段。',
      '严禁总结、严禁删减任何原句、严禁改写说话人原本的口语习惯和语气词。直接输出校对后的完整逐字稿，不要添加任何标题或解释。',
    ].join('\n');
    const out = await callGeminiViaCli(cleaned.slice(0, 12000), sys, 'gemini-3.5-flash-lite', 35000);
    if (out && out.trim().length >= Math.floor(cleaned.length * 0.6)) {
      return { text: out.trim(), applied: true };
    }
  } catch {}
  return { text: cleaned, applied: false };
}

async function runYtDlp(ytDlp: string, args: string[], timeoutMs = 90000): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync(ytDlp, args, {
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, LC_ALL: 'en_US.UTF-8' },
  });
}

async function transcribeAudioWithGeminiCli(audioPath: string, tmpDir: string): Promise<{ text: string; modelUsed: string }> {
  const geminiApi = findGeminiApiCli();
  if (!geminiApi) throw new Error('未检测到 gemini-api CLI（请确认已安装并登录钥匙串）');
  const ffmpeg = findBin('ffmpeg', process.env.FFMPEG_BIN);

  let targetAudio = audioPath;
  if (ffmpeg) {
    const compressed = path.join(tmpDir, 'speech_16k.mp3');
    await execFileAsync(ffmpeg, ['-nostdin', '-y', '-i', audioPath, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '48k', compressed], { timeout: 60000 });
    if (fs.existsSync(compressed) && fs.statSync(compressed).size > 0) {
      targetAudio = compressed;
    }
  }

  let inputRef = targetAudio;
  const size = fs.statSync(targetAudio).size;
  if (size > MAX_INLINE_BYTES) {
    const up = await execFileAsync(geminiApi, ['files', 'upload', targetAudio, '--wait'], { timeout: 120000 });
    const uri = up.stdout.trim().split('\n').pop()?.trim();
    if (!uri || !uri.startsWith('files/')) throw new Error('上传大音频文件到 Gemini Files API 失败');
    inputRef = uri;
  }

  const outFile = path.join(tmpDir, 'transcript.txt');
  await execFileAsync(
    geminiApi,
    ['transcribe', '-i', inputRef, '--format', 'text', '--no-speakers', '--no-timestamps', '--out', outFile],
    { timeout: 120000, maxBuffer: 8 * 1024 * 1024 }
  );
  if (!fs.existsSync(outFile)) throw new Error('Gemini 语音转写未输出逐字稿文件');
  const text = fs.readFileSync(outFile, 'utf-8').trim();
  if (!text) throw new Error('未能从音轨中识别出有效口播内容');
  return { text, modelUsed: 'gemini-3.5-transcribe' };
}

/**
 * End-to-end pipeline: Paste any video share text / URL -> Fast subtitle grab OR Audio + Gemini ASR -> Gentle proofread -> Save as Source!
 */
export async function extractVideoTranscript(options: {
  input: string;
  proofread?: boolean;
  preferSubtitles?: boolean;
  useBrowserCookies?: boolean;
  saveToSources?: boolean;
}): Promise<VideoTranscriptRecord> {
  const t0 = performance.now();
  const { url, platform } = extractVideoUrlFromInput(options.input);
  if (!url) throw new Error('未识别到有效的公开视频链接（支持抖音、B站、YouTube、小红书、X 分享文案或链接）');

  const ytDlp = findBin('yt-dlp', process.env.YT_DLP_BIN);
  if (!ytDlp) throw new Error('未检测到 yt-dlp，请先安装 yt-dlp');
  const ffmpeg = findBin('ffmpeg', process.env.FFMPEG_BIN);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-vtrans-'));
  const baseArgs = ['--no-playlist', '--no-warnings'];
  if (ffmpeg) baseArgs.push('--ffmpeg-location', path.dirname(ffmpeg));
  const cookieArgs = options.useBrowserCookies ? ['--cookies-from-browser', 'chrome'] : [];

  try {
    // 1. Probe metadata (fast, no media download)
    let title = `${platform.toUpperCase()} 视频口播`;
    let author = '未知作者';
    let durationSec: number | null = null;
    let canonicalUrl = url;
    let hasSubtitles = false;

    const tryProbe = async (extra: string[]) => {
      const { stdout } = await runYtDlp(ytDlp, [...baseArgs, ...extra, '--dump-single-json', '--no-download', url], 30000);
      return JSON.parse(stdout || '{}');
    };

    let meta: any = null;
    try {
      meta = await tryProbe(cookieArgs);
    } catch (firstErr: any) {
      if (!options.useBrowserCookies && (platform === 'douyin' || platform === 'bilibili' || platform === 'xiaohongshu')) {
        try {
          meta = await tryProbe(['--cookies-from-browser', 'chrome']);
        } catch {
          throw new Error(`视频解析失败（${platform} 可能需要浏览器登录态或链接已失效）：${String(firstErr?.stderr || firstErr?.message || '').slice(0, 180)}`);
        }
      } else {
        throw new Error(`视频解析失败：${String(firstErr?.stderr || firstErr?.message || '').slice(0, 180)}`);
      }
    }

    if (meta) {
      if (meta.title) title = String(meta.title).trim();
      if (meta.uploader || meta.channel || meta.creator) author = String(meta.uploader || meta.channel || meta.creator).trim();
      if (Number.isFinite(Number(meta.duration))) durationSec = Math.round(Number(meta.duration));
      if (meta.webpage_url && isSafePublicHttpUrl(meta.webpage_url)) canonicalUrl = String(meta.webpage_url);
      const subLangs = [...Object.keys(meta.subtitles || {}), ...Object.keys(meta.automatic_captions || {})];
      hasSubtitles = subLangs.some(l => /^(zh|en|ai-zh)/i.test(l));
    }

    let rawTranscript = '';
    let method: 'subtitles' | 'gemini_asr' = 'gemini_asr';
    let modelUsed = 'gemini-3.5-transcribe';

    // 2. Fast Path A: Grab official/auto subtitles first if available (~1.5s, 0 ASR cost!)
    if (options.preferSubtitles !== false && hasSubtitles) {
      try {
        await runYtDlp(
          ytDlp,
          [
            ...baseArgs,
            ...cookieArgs,
            '--skip-download',
            '--write-sub',
            '--write-auto-sub',
            '--sub-langs',
            'zh-Hans,zh-CN,zh,ai-zh,en',
            '--sub-format',
            'vtt/srt/best',
            '-o',
            path.join(tmpDir, 'sub.%(ext)s'),
            canonicalUrl,
          ],
          30000
        );
        const subFiles = fs.readdirSync(tmpDir).filter(f => /\.(vtt|srt)$/i.test(f));
        // Prefer Chinese subtitles over English
        const picked = subFiles.find(f => /zh/i.test(f)) || subFiles[0];
        if (picked) {
          const parsed = parseSubtitleToPlainText(fs.readFileSync(path.join(tmpDir, picked), 'utf-8'));
          if (parsed.length >= 30) {
            rawTranscript = parsed;
            method = 'subtitles';
            modelUsed = 'platform-subtitles';
          }
        }
      } catch {}
    }

    // 3. Fast Path B: Download audio-only + compress + Gemini 3.5 Transcribe
    if (!rawTranscript) {
      const audioTemplate = path.join(tmpDir, 'audio.%(ext)s');
      try {
        await runYtDlp(
          ytDlp,
          [...baseArgs, ...cookieArgs, '-f', 'bestaudio/best', '-x', '--audio-format', 'mp3', '--audio-quality', '9', '-o', audioTemplate, canonicalUrl],
          120000
        );
      } catch (dlErr: any) {
        if (!options.useBrowserCookies) {
          await runYtDlp(
            ytDlp,
            [...baseArgs, '--cookies-from-browser', 'chrome', '-f', 'bestaudio/best', '-x', '--audio-format', 'mp3', '--audio-quality', '9', '-o', audioTemplate, canonicalUrl],
            120000
          );
        } else {
          throw dlErr;
        }
      }
      const audioFile = fs.readdirSync(tmpDir).find(f => f.startsWith('audio.') && !f.endsWith('.part'));
      if (!audioFile) throw new Error('未能下载视频音轨，请检查链接是否可公开访问');
      const asr = await transcribeAudioWithGeminiCli(path.join(tmpDir, audioFile), tmpDir);
      rawTranscript = asr.text;
      method = 'gemini_asr';
      modelUsed = asr.modelUsed;
    }

    // 4. Optional Gentle Homophone Proofread (VideoHot style: keep voice intact!)
    let finalTranscript = rawTranscript;
    let proofreadApplied = false;
    if (options.proofread !== false) {
      const pr = await proofreadTranscriptGentle(rawTranscript);
      finalTranscript = pr.text;
      proofreadApplied = pr.applied;
    }

    // 5. Persist to ArticleSources so it's permanently archived with versions
    let sourceId: string | undefined;
    if (options.saveToSources !== false) {
      const src = db.addSource({
        url: canonicalUrl,
        canonicalId: canonicalUrl,
        title: `[视频口播] ${title}`,
        author: `${author} (${platform})`,
        rawMarkdown: `# ${title}\n\n- 来源平台：${platform}\n- 作者：${author}\n- 原链接：${canonicalUrl}${durationSec ? `\n- 时长：${durationSec} 秒` : ''}\n\n## 口播逐字稿\n\n${finalTranscript}`,
        readabilityStatus: 'full',
        isBenchmarkArticle: true,
        bookmarkReason: `视频口播秒提（${method === 'subtitles' ? '原生字幕' : modelUsed}）`,
      });
      sourceId = src.id;
    }

    const rec: VideoTranscriptRecord = {
      id: `vtr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      url: canonicalUrl,
      platform,
      title,
      author,
      durationSec,
      method,
      modelUsed,
      rawTranscript,
      transcript: finalTranscript,
      proofreadApplied,
      charCount: finalTranscript.length,
      elapsedMs: Math.round(performance.now() - t0),
      sourceId,
      createdAt: new Date().toISOString(),
    };
    return saveVideoTranscriptRecord(rec);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

/**
 * Turn an extracted video transcript into a ContentProject and immediately fan-out compile across platforms!
 */
export async function compileTranscriptToPlatforms(options: {
  transcriptId?: string;
  title?: string;
  transcript?: string;
  url?: string;
  author?: string;
  userAngle?: string;
  platforms?: CompileTargetPlatform[];
  useModel?: boolean;
  model?: string;
  exportMaitian?: boolean;
}) {
  const existing = options.transcriptId ? getVideoTranscriptHistory().find(t => t.id === options.transcriptId) : undefined;
  const title = (options.title || existing?.title || '视频口播改编').trim();
  const transcriptText = (options.transcript || existing?.transcript || '').trim();
  if (!transcriptText) throw new Error('逐字稿正文不能为空');
  const url = options.url || existing?.url || '';
  const author = options.author || existing?.author || '视频来源';

  const masterContent = [
    options.userAngle?.trim() ? `【我的独家观点】\n${options.userAngle.trim()}` : '',
    `【原视频信息】\n标题：${title}\n作者：${author}${url ? `\n链接：${url}` : ''}`,
    `【口播逐字稿】\n${transcriptText}`,
  ].filter(Boolean).join('\n\n');

  const project = db.addProject({
    title: `[口播改编] ${title.slice(0, 42)}`,
    masterContent,
    sources: [{
      id: `src_vtr_${Date.now().toString(36)}`,
      url: url || undefined,
      author,
      text: transcriptText.slice(0, 2000),
      capturedAt: new Date().toISOString(),
    }],
  });

  const compiled = await compileProjectParallel({
    projectId: project.id,
    title,
    masterContent: transcriptText,
    userAngle: options.userAngle,
    platforms: options.platforms?.length ? options.platforms : ['x', 'xiaohongshu', 'gzh', 'douyin', 'channels'],
    useModel: options.useModel !== false,
    model: options.model || 'gemini-4-hydrogen',
    persistToProject: true,
    exportMaitian: Boolean(options.exportMaitian),
  });

  if (existing) {
    saveVideoTranscriptRecord({ ...existing, projectId: project.id });
  }

  return { project, compiled };
}
