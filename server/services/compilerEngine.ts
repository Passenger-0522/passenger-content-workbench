import { performance } from 'perf_hooks';
import { db, PlatformType, PlatformVariant, VariantFormat } from '../db.js';
import { autoCleanCopywriting, checkCopywriting, CopywritingCheckReport } from './copywritingGuard.js';
import { validateMaitianPlatformCopy, xWeight, codePointLen, exportProjectToMaitianBundle } from './maitianBundle.js';
import { applyLearnedVoiceRules, compileVoiceSystemPrompt, loadPlaybookRules, loadVoiceRules } from './skillRuntime.js';
import { callGemini, callGeminiViaCli, findGeminiApiCli } from './gemini.js';

export type CompileTargetPlatform = PlatformType;

export interface CompiledVariantResult {
  platform: CompileTargetPlatform;
  format: VariantFormat;
  variantId?: string;
  title: string;
  content: string;
  aiDraftSnapshot: string;
  tags: string[];
  hookUsed: string;
  factAnchors: string[];
  appliedSkillFixes: string[];
  guardReport: CopywritingCheckReport;
  maitianValidation: { valid: boolean; errors: string[]; warnings: string[]; xCharWeight?: number };
  modelUsed?: string;
  compileMs: number;
}

export interface BatchCompileResult {
  projectId: string;
  totalDurationMs: number;
  variantCount: number;
  allGatesGreen: boolean;
  variants: CompiledVariantResult[];
  maitianBundle?: any;
}

const DEFAULT_FORMAT: Record<CompileTargetPlatform, VariantFormat> = {
  x: 'short_post',
  xiaohongshu: 'image_text',
  gzh: 'article',
  douyin: 'video',
  channels: 'video',
};

const DOMESTIC_SENSITIVE_MAP: Array<[RegExp, string]> = [
  [/\bClaude\b/gi, 'AI助手'],
  [/\bCodex\b/gi, '编程Agent'],
  [/\bChatGPT\b/gi, '大模型'],
  [/\bGPT-?\d[\w.-]*/gi, '大模型'],
  [/\bGemini\b/gi, 'AI模型'],
  [/\bAnthropic\b/gi, '头部AI团队'],
  [/\bOpenAI\b/gi, '海外AI实验室'],
  [/\bDeepSeek\b/gi, '国产大模型'],
  [/\bGrok\b/gi, 'AI助手'],
];

const DOMESTIC_LEAD_STRIP_RE = /知识站|课程站|文档库|飞书|主页.{0,8}(?:搜|看|找)|评论区.{0,8}(?:链接|领|拿)|点链接|戳链接/g;
const DOMESTIC_URL_STRIP_RE = /https?:\/\/\S+|www\.\S+|\b[a-zA-Z0-9-]+\.(?:com|cn|club|net|org|io|ai|me|cc|top|xyz)(?:\/\S*)?/gi;
const DOMESTIC_WX_STRIP_RE = /(?:微信|vx|v信|wx)\s*[:：号]?\s*[A-Za-z][-_A-Za-z0-9]{4,}|(?:微信号|vx号|wx号)\s*[:：]?\s*[-_A-Za-z0-9]{5,}|加微/gi;

/**
 * Deterministic domestic anti-shadowban sanitizer for XHS / Douyin / WeChat Channels.
 * Guarantees zero URLs, zero WeChat IDs, zero hard lead words, and zero overseas model names.
 */
export function sanitizeForDomesticPlatform(text: string): { sanitized: string; fixes: string[] } {
  let out = text || '';
  const fixes: string[] = [];

  if (DOMESTIC_URL_STRIP_RE.test(out)) {
    DOMESTIC_URL_STRIP_RE.lastIndex = 0;
    out = out.replace(DOMESTIC_URL_STRIP_RE, '');
    fixes.push('国内防限流：已自动剥离外链/域名');
  }
  if (DOMESTIC_WX_STRIP_RE.test(out)) {
    DOMESTIC_WX_STRIP_RE.lastIndex = 0;
    out = out.replace(DOMESTIC_WX_STRIP_RE, '私信我');
    fixes.push('国内防限流：已自动脱敏微信号');
  }
  if (DOMESTIC_LEAD_STRIP_RE.test(out)) {
    DOMESTIC_LEAD_STRIP_RE.lastIndex = 0;
    out = out.replace(DOMESTIC_LEAD_STRIP_RE, '整理成文档了，私信我');
    fixes.push('国内防限流：已替换硬引流词');
  }
  for (const [re, rep] of DOMESTIC_SENSITIVE_MAP) {
    re.lastIndex = 0;
    if (re.test(out)) {
      re.lastIndex = 0;
      out = out.replace(re, rep);
      fixes.push(`国内防限流：已替换海外模型词为「${rep}」`);
    }
  }
  out = out.replace(/微信/g, '私信').replace(/[，,]{2,}/g, '，').replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  return { sanitized: out, fixes };
}

function fitTitleForPlatform(rawTitle: string, platform: CompileTargetPlatform): string {
  const clean = (rawTitle || '实操复盘记录').replace(/[。——\r\n<>]/g, '').trim() || '实操复盘记录';
  const limit = platform === 'xiaohongshu' ? 20 : platform === 'douyin' ? 30 : platform === 'channels' ? 16 : 60;
  const chars = [...clean];
  let out = chars.slice(0, limit).join('').trim();
  if (platform === 'channels' && codePointLen(out) < 6) {
    out = `${out}实操复盘分享`.slice(0, 16);
  }
  return out || '实操复盘分享';
}

function fitXShortWeight(text: string, maxWeight = 278): string {
  if (xWeight(text) <= maxWeight) return text;
  const chars = [...text];
  let out = '';
  for (const ch of chars) {
    const next = out + ch;
    if (xWeight(next) > maxWeight - 2) break;
    out = next;
  }
  return out.replace(/[，,\s]+$/, '').trim();
}

function buildNativeDraft(params: {
  title: string;
  coreText: string;
  userAngle?: string;
  platform: CompileTargetPlatform;
  format: VariantFormat;
  hookId: string;
}): string {
  const { title, coreText, userAngle, platform, format, hookId } = params;
  const bodySnippet = coreText.replace(/^#+\s*/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  const angleLine = userAngle?.trim() ? `${userAngle.trim()}` : '';

  if (platform === 'x') {
    const lead = hookId === 'wocao_shock' ? `卧槽！${title}` : title;
    const base = [lead, angleLine, bodySnippet.slice(0, format === 'short_post' ? 120 : 650)].filter(Boolean).join('\n\n');
    return format === 'short_post' ? fitXShortWeight(base) : base;
  }
  if (platform === 'xiaohongshu') {
    return [
      `前两天实测了一遍${title}，先把真实踩坑和省下来的时间算笔账`,
      angleLine || bodySnippet.slice(0, 260),
      '这套流程跑通之后每天能省下大把重复搬运的时间，大家平时怎么做自动化欢迎评论区交流',
    ].filter(Boolean).join('\n\n');
  }
  if (platform === 'douyin' || platform === 'channels') {
    return [
      `先直接看结果，${title}`,
      angleLine || bodySnippet.slice(0, 240),
      '完整动作拆解都放这条里了，觉得有用可以先收藏慢慢对照实操',
    ].filter(Boolean).join('\n\n');
  }
  // gzh long article
  return [
    `${title}`,
    angleLine ? `${angleLine}` : '',
    bodySnippet || `围绕 ${title} 做一套完整的实操复盘与算账拆解`,
    '我是小P出海日记，欢迎在评论区聊聊你实操里卡住的地方',
  ].filter(Boolean).join('\n\n');
}

/**
 * Fact Anchor Extraction (inspired by AIHOT rules-anti-hallucination):
 * Pulls verifiable numeric metrics, currencies, percentages, and key proper nouns before fan-out
 * so hard numbers stay grounded across all compiled platform variants.
 */
export function extractFactAnchors(text: string): string[] {
  if (!text) return [];
  const anchors = new Set<string>();
  const numMatches = text.match(/(?:\$|￥|¥)\s*\d+(?:\.\d+)?[kKmMwW万亿]?|\d+(?:\.\d+)?\s*(?:%|倍|万|亿|ms|秒|小时|天|篇|元|美元|k|K|M|x)/g) || [];
  for (const m of numMatches) anchors.add(m.trim());
  const entityMatches = text.match(/\b(?:OpenRouter|OpenAI|Anthropic|Google|DeepSeek|MiniMax|GitHub|Polymarket|V2EX|TikHub|Claude|Gemini|Codex)\b/g) || [];
  for (const e of entityMatches) anchors.add(e);
  return Array.from(anchors).slice(0, 10);
}

async function compileSinglePlatform(params: {
  title: string;
  coreText: string;
  userAngle?: string;
  platform: CompileTargetPlatform;
  format?: VariantFormat;
  hookId: string;
  useModel?: boolean;
  model?: string;
}): Promise<CompiledVariantResult> {
  const t0 = performance.now();
  const format = params.format || DEFAULT_FORMAT[params.platform];
  const isDomestic = params.platform === 'xiaohongshu' || params.platform === 'douyin' || params.platform === 'channels';
  const appliedSkillFixes: string[] = [];
  const rawAnchors = extractFactAnchors(`${params.title} ${params.userAngle || ''} ${params.coreText}`);
  const factAnchors = isDomestic
    ? rawAnchors.filter(a => !/^(?:Claude|Codex|ChatGPT|Gemini|Anthropic|OpenAI|DeepSeek)$/i.test(a))
    : rawAnchors;

  let draft = buildNativeDraft({ ...params, format });
  let modelUsed: string | undefined;

  // Explicit user-enabled Gemini rewrite pass (prefers Keychain `gemini-api` CLI, zero plaintext secrets)
  if (params.useModel) {
    const chosenModel = params.model || 'gemini-4-hydrogen';
    const sys = compileVoiceSystemPrompt(params.platform);
    const platformGuide =
      params.platform === 'x'
        ? '写成 2~3 个自然连贯饱满段落的高网感推特短推（严格控制在 240 权重字符以内），绝对零句号、零破折号、禁“不是…而是…”，像真人同行聊天'
        : params.platform === 'xiaohongshu'
        ? '写成 3~4 段干货小红书图文正文（220~420字），口语真诚、带实操算账感，严禁出现任何网址域名、海外模型英文原名或引流词，零句号零破折号'
        : params.platform === 'gzh'
        ? '写成 500~900 字公众号深度短文，有真实判断、具体事实数字和实操落地步骤，不写空泛鸡汤，零破折号、禁“不是…而是…”'
        : '写成 180~300 字短视频口播稿，3 秒开场抛结果/反常识，短句好念，严禁网址与海外模型英文名，零句号零破折号';
    const prompt = [
      `请把以下一手素材重写为【${params.platform} / ${format}】原生爆款正文。`,
      `平台写法要求：${platformGuide}`,
      factAnchors.length ? `必须尽量保留这些可验证硬事实锚点（严禁瞎编数字）：${factAnchors.join('、')}` : '',
      `标题：${params.title}`,
      params.userAngle ? `作者独家观点（核心主轴）：${params.userAngle}` : '',
      `一手素材：\n${params.coreText.slice(0, 2000)}`,
      `直接输出最终可用正文，不要标题前缀、不要 Markdown 代码块、不要任何解释。`,
    ].filter(Boolean).join('\n\n');

    try {
      let llmOut = '';
      if (findGeminiApiCli()) {
        llmOut = await callGeminiViaCli(prompt, sys, chosenModel);
        modelUsed = chosenModel;
      } else if (process.env.ENABLE_MODEL_API === 'true') {
        llmOut = await callGemini(prompt, sys, 0.55);
        modelUsed = 'gemini-http';
      }
      if (llmOut?.trim()) {
        draft = llmOut.trim();
        appliedSkillFixes.push(`🤖 Gemini (${modelUsed}) 按 write-like-me 深度重写`);
      }
    } catch (err: any) {
      appliedSkillFixes.push(`⚠️ Gemini 降级本地编译: ${String(err?.message || '').slice(0, 60)}`);
    }
  }

  // Stage 1: Apply live learned rules from .agents/skills/write-like-me/rules.json
  const voiceRes = applyLearnedVoiceRules(draft);
  draft = voiceRes.text;
  appliedSkillFixes.push(...voiceRes.applied);

  // Stage 2: Domestic anti-shadowban sanitizer (before title truncation so overseas model names are replaced cleanly)
  let title = fitTitleForPlatform(
    isDomestic ? sanitizeForDomesticPlatform(params.title).sanitized : params.title,
    params.platform
  );
  if (isDomestic) {
    const sanBody = sanitizeForDomesticPlatform(draft);
    draft = sanBody.sanitized;
    appliedSkillFixes.push(...sanBody.fixes);
  }

  // Stage 3: Deterministic iron-rule convergence cleaner (zero period, zero dash, zero 不是…而是…)
  const cleaned = autoCleanCopywriting(draft, {
    platform: params.platform,
    mergeFragmentedLines: true,
    wocaoLead: params.platform === 'x' && params.hookId === 'wocao_shock',
  });
  let finalBody = cleaned.cleaned;
  appliedSkillFixes.push(...cleaned.fixedItems);

  if (params.platform === 'x' && format === 'short_post') {
    finalBody = fitXShortWeight(finalBody);
  }
  // Final safety pass in case truncation created trailing punctuation
  finalBody = autoCleanCopywriting(finalBody, { platform: params.platform, mergeFragmentedLines: false }).cleaned;

  const tags = isDomestic ? ['效率工具', '一人公司', '实操复盘'] : ['AI', 'Workflow', 'SoloFounder'];
  const guardReport = await checkCopywriting(finalBody, { platform: params.platform, format });
  const maitianValidation = params.platform === 'gzh'
    ? { valid: finalBody.trim().length > 0, errors: finalBody.trim() ? [] : ['公众号正文为空'], warnings: [] }
    : validateMaitianPlatformCopy(params.platform, {
        title,
        shortTitle: title,
        body: finalBody,
        text: finalBody,
        topics: tags,
        tags,
      });

  return {
    platform: params.platform,
    format,
    title,
    content: finalBody,
    aiDraftSnapshot: finalBody,
    tags,
    hookUsed: params.hookId,
    factAnchors,
    appliedSkillFixes: Array.from(new Set(appliedSkillFixes)),
    guardReport,
    maitianValidation,
    ...(modelUsed ? { modelUsed } : {}),
    compileMs: +(performance.now() - t0).toFixed(3),
  };
}

/**
 * 100x Parallel Multi-Platform Fan-Out Compiler.
 * Compiles all requested platforms concurrently, enforces all 3 gates, persists variants, and optionally exports Maitian bundle.
 */
export async function compileProjectParallel(options: {
  projectId?: string;
  title?: string;
  masterContent?: string;
  userAngle?: string;
  platforms?: CompileTargetPlatform[];
  hookId?: string;
  useModel?: boolean;
  model?: string;
  persistToProject?: boolean;
  exportMaitian?: boolean;
}): Promise<BatchCompileResult> {
  const t0 = performance.now();
  const platforms: CompileTargetPlatform[] = options.platforms?.length
    ? options.platforms
    : ['x', 'xiaohongshu', 'gzh', 'douyin', 'channels'];

  let project = options.projectId ? db.getProject(options.projectId) : null;
  if (!project && options.title) {
    project = db.addProject({
      title: options.title,
      masterContent: options.masterContent || options.userAngle || options.title,
    });
  }
  if (!project) throw new Error('必须提供有效的 projectId 或 title');

  const curRev = project.masterDraft.revisions.find(r => r.rev === project!.masterDraft.currentRev) || project.masterDraft.revisions[0];
  const coreText = options.masterContent || curRev?.content || project.title;
  const playbook = loadPlaybookRules();
  const topHook = [...playbook.hooks].sort((a, b) => b.weight - a.weight)[0]?.id || 'wocao_shock';
  const hookId = options.hookId || topHook;

  // True parallel fan-out across all platforms!
  const compiled = await Promise.all(
    platforms.map(platform =>
      compileSinglePlatform({
        title: options.title || project!.title,
        coreText,
        userAngle: options.userAngle,
        platform,
        hookId,
        useModel: options.useModel,
        model: options.model,
      })
    )
  );

  // Persist into project atomically (single write!)
  if (options.persistToProject !== false) {
    const existingVariants = [...(project.variants || [])];
    const now = new Date().toISOString();
    for (const c of compiled) {
      const idx = existingVariants.findIndex(v => v.platform === c.platform && v.format === c.format);
      const metaNote = JSON.stringify({ aiDraftSnapshot: c.aiDraftSnapshot, hookUsed: c.hookUsed, voiceVersion: loadVoiceRules().version });
      if (idx >= 0) {
        existingVariants[idx] = {
          ...existingVariants[idx],
          title: c.title,
          content: c.content,
          tags: c.tags,
          notes: metaNote,
          updatedAt: now,
        };
        c.variantId = existingVariants[idx].id;
      } else {
        const newId = `var_${Math.random().toString(36).slice(2, 10)}`;
        const v: PlatformVariant = {
          id: newId,
          projectId: project.id,
          platform: c.platform,
          format: c.format,
          title: c.title,
          candidateTitles: [c.title],
          content: c.content,
          tags: c.tags,
          covers: [],
          status: c.platform === 'x' || c.platform === 'gzh' ? 'ready' : 'draft',
          notes: metaNote,
          createdAt: now,
          updatedAt: now,
        };
        existingVariants.push(v);
        c.variantId = newId;
      }
    }
    db.updateProject(project.id, { variants: existingVariants, status: 'in_progress' });
  }

  let maitianBundle: any;
  if (options.exportMaitian) {
    try {
      maitianBundle = exportProjectToMaitianBundle(project.id);
    } catch {}
  }

  const allGatesGreen = compiled.every(c => c.guardReport.passedBlacklist && c.maitianValidation.valid);

  return {
    projectId: project.id,
    totalDurationMs: +(performance.now() - t0).toFixed(3),
    variantCount: compiled.length,
    allGatesGreen,
    variants: compiled,
    ...(maitianBundle ? { maitianBundle } : {}),
  };
}
