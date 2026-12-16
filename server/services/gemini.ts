import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import { db, PersonaProfile, Topic } from '../db.js';

const execFileAsync = promisify(execFile);

const MODEL_API_DISABLED_MSG =
  '模型 API 默认已禁用（遵循官方客户端订阅与双客户端交接路线，防止产生额外 API 账单。如需启用，请配置 ENABLE_MODEL_API=true）。';

export function findGeminiApiCli(): string | null {
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const candidates = [
    process.env.GEMINI_API_CLI_BIN,
    path.join(os.homedir(), '.local', 'bin', 'gemini-api'),
    '/opt/homebrew/bin/gemini-api',
    '/usr/local/bin/gemini-api',
    ...pathDirs.map(d => path.join(d, 'gemini-api')),
  ].filter(Boolean) as string[];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

export interface GeminiCliStatus {
  available: boolean;
  cliPath: string | null;
  authSource: string;
  maskedKey: string;
  defaultModel: string;
  models: string[];
}

let cachedCliStatus: { at: number; val: GeminiCliStatus } | null = null;

export async function getGeminiCliStatus(forceRefresh = false): Promise<GeminiCliStatus> {
  if (!forceRefresh && cachedCliStatus && Date.now() - cachedCliStatus.at < 60_000) {
    return cachedCliStatus.val;
  }
  const cliPath = findGeminiApiCli();
  const base: GeminiCliStatus = {
    available: false,
    cliPath,
    authSource: 'unset',
    maskedKey: '',
    defaultModel: 'gemini-4-hydrogen',
    models: ['gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'gemini-4-neon'],
  };
  if (!cliPath) {
    cachedCliStatus = { at: Date.now(), val: base };
    return base;
  }
  try {
    const { stdout } = await execFileAsync(cliPath, ['whoami', '-o', 'json'], { timeout: 5000 });
    const parsed = JSON.parse(stdout || '{}');
    const apiKeyInfo = parsed?.credentials?.['api-key'];
    const tokenInfo = parsed?.credentials?.['access-token'];
    const hasKey = Boolean(apiKeyInfo?.source && apiKeyInfo.source !== 'unset');
    const hasToken = Boolean(tokenInfo?.source && tokenInfo.source !== 'unset');
    const val: GeminiCliStatus = {
      ...base,
      available: hasKey || hasToken,
      authSource: hasKey ? String(apiKeyInfo.source) : hasToken ? String(tokenInfo.source) : 'unset',
      maskedKey: hasKey ? String(apiKeyInfo.value || '') : '',
    };
    cachedCliStatus = { at: Date.now(), val };
    return val;
  } catch {
    cachedCliStatus = { at: Date.now(), val: base };
    return base;
  }
}

/**
 * Invokes Google Gemini API safely via the official `gemini-api` CLI (credentials stay in OS Keychain, zero plaintext key on disk).
 */
export async function callGeminiViaCli(
  prompt: string,
  systemInstruction?: string,
  model = 'gemini-4-hydrogen',
  timeoutMs = 45000
): Promise<string> {
  const cliPath = findGeminiApiCli();
  if (!cliPath) throw new Error('未检测到 gemini-api CLI');
  const safeModel = /^[a-zA-Z0-9._-]+$/.test(model) ? model : 'gemini-4-hydrogen';
  const args = [
    'generate',
    '--stdin',
    '-m',
    safeModel,
    '--stream=false',
    '--jq',
    '[.steps[]? | select(.type=="model_output") | .content[]? | select(.type=="text") | .text] | join("")',
  ];
  if (systemInstruction?.trim()) {
    args.push('--system', systemInstruction.trim());
  }

  return new Promise<string>((resolve, reject) => {
    const child = spawn(cliPath, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      reject(new Error(`Gemini CLI 调用超时 (${timeoutMs}ms)`));
    }, timeoutMs);

    child.stdout.on('data', (chunk) => { stdout += String(chunk); });
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && stdout.trim()) return resolve(stdout.trim());
      reject(new Error((stderr || stdout || `gemini-api exit ${code}`).trim().slice(0, 300)));
    });
    child.stdin.write(prompt);
    child.stdin.end();
  });
}

/**
 * Generates a cover image directly via `gemini-api image` (gemini-nano-banana-2.1) into the workbench uploads directory.
 */
export async function generateCoverWithGeminiCli(options: {
  prompt: string;
  aspectRatio?: '16:9' | '4:3' | '3:4' | '1:1';
  outPath: string;
}): Promise<{ savedPath: string; model: string }> {
  const cliPath = findGeminiApiCli();
  if (!cliPath) throw new Error('未检测到 gemini-api CLI');
  const ratio = options.aspectRatio || '3:4';
  const model = 'gemini-nano-banana-2.1';
  fs.mkdirSync(path.dirname(options.outPath), { recursive: true });
  const { stdout } = await execFileAsync(
    cliPath,
    ['image', options.prompt, '-m', model, '--aspect-ratio', ratio, '--out', options.outPath],
    { timeout: 90000 }
  );
  const printed = stdout.trim().split('\n').pop()?.trim() || options.outPath;
  const savedPath = fs.existsSync(printed) ? printed : options.outPath;
  if (!fs.existsSync(savedPath)) throw new Error('Gemini 生图未生成有效文件');
  return { savedPath, model };
}

async function postJson(url: string, headers: Record<string, string>, body: unknown, errLabel: string): Promise<any> {
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${errLabel} (${res.status}): ${await res.text()}`);
  return res.json();
}

export async function callGemini(prompt: string, systemInstruction?: string, temperature = 0.7): Promise<string> {
  // SEC-08 hard gate: model API calls are explicitly disabled by default
  if (process.env.ENABLE_MODEL_API !== 'true') throw new Error(MODEL_API_DISABLED_MSG);

  const settings = db.getSettings();
  const apiKey = settings.geminiApiKey || process.env.GEMINI_API_KEY;
  const baseUrl = (settings.geminiBaseUrl || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
  const model = settings.geminiModel || 'gemini-2.5-flash';
  if (!apiKey) throw new Error('未配置 Gemini API Key。请在右上角设置中填写您的 Google Gemini API Key。');

  if (baseUrl.includes('/v1') || baseUrl.includes('openai')) {
    const messages = [...(systemInstruction ? [{ role: 'system', content: systemInstruction }] : []), { role: 'user', content: prompt }];
    const data = await postJson(
      `${baseUrl}/chat/completions`,
      { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      { model, messages, temperature },
      'OpenAI 兼容网关请求失败'
    );
    return data?.choices?.[0]?.message?.content || '';
  }

  const data = await postJson(
    `${baseUrl}/v1beta/models/${model}:generateContent?key=${apiKey}`,
    { 'Content-Type': 'application/json' },
    {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { temperature, maxOutputTokens: 4096 },
      ...(systemInstruction ? { systemInstruction: { parts: [{ text: systemInstruction }] } } : {}),
    },
    'Gemini API 请求失败'
  );
  if (!data?.candidates?.length) throw new Error('Gemini 未返回任何生成内容');
  const parts = data.candidates[0]?.content?.parts;
  if (parts?.length) return parts.map((p: any) => p.text).join('');
  throw new Error('Gemini 返回格式异常');
}

function extractJson<T>(rawText: string, fallback: T): T {
  try {
    const clean = rawText.trim().replace(/^```[a-z]*\s*\n?/i, '').replace(/\n?```$/i, '').trim();
    return JSON.parse(clean) as T;
  } catch (e) {
    console.error('Failed to parse JSON from LLM:', e, 'Raw content:', rawText);
    return fallback;
  }
}

export async function generateTopicsFromTrends(
  rawTrends: string[], niche: string, count = 8
): Promise<Array<Omit<Topic, 'id' | 'createdAt' | 'updatedAt'>>> {
  const sys = '你是社交媒体爆款策划操盘手，将实时热点转化为高CTR自媒体选题。仅输出合法 JSON 数组。';
  const prompt = `【赛道】：${niche}\n【热点】：\n${rawTrends.map((t, i) => `${i + 1}. ${t}`).join('\n')}\n生成 ${count} 个适合 500-1500 字图文/口播的爆款选题 JSON 数组，字段：title, sourceHot, platform("douyin"|"xiaohongshu"|"weibo"), category, angleHook, targetAudience, estimatedViralScore(85-99), status("pending")。`;

  try {
    const parsed = extractJson<any[]>(await callGemini(prompt, sys, 0.7), []);
    if (Array.isArray(parsed) && parsed.length) {
      return parsed.map(item => ({
        title: item.title || '爆款选题', sourceHot: item.sourceHot || '综合热点',
        platform: item.platform || 'douyin', category: item.category || '自媒体',
        angleHook: item.angleHook || '核心切入点', targetAudience: item.targetAudience || '大众读者',
        estimatedViralScore: item.estimatedViralScore || 90, status: 'pending',
      }));
    }
  } catch (err) {
    console.error('Error generating topics from Gemini:', err);
  }

  return rawTrends.slice(0, count).map((t, idx) => ({
    title: `【深拆】关于“${t}”，90%的人都看错的核心本质`, sourceHot: t,
    platform: (idx % 2 === 0 ? 'douyin' : 'xiaohongshu') as any, category: '认知升级',
    angleHook: '戳破表象看底层逻辑，少走三年弯路', targetAudience: '追求高效成长与商业变现的自媒体人',
    estimatedViralScore: 90 + (idx % 8), status: 'pending',
  }));
}

function buildFallbackOutlines(topicTitle: string) {
  const clean = topicTitle.replace(/^[【[].*?[\]】]/, '');
  return [
    {
      id: 'angle-1', name: '颠覆认知流 (戳破幻觉)',
      hook: `说句大实话：如果你还在以为“${clean}”只是普通小事，你正在交巨额隐形成本。`,
      points: ['痛点直击：为什么90%的人在这件事上全在盲目跟风？', '本质还原：底层运作逻辑其实只有两个关键点', '降维打法：高手从来不用笨办法，而是建立自动化闭环'],
      cta: '别把热闹当风口，想看我们团队内部SOP的，评论区扣【干货】。',
    },
    {
      id: 'angle-2', name: '保姆级实操流 (抄作业清单)',
      hook: '建议先收藏！今天不讲虚的，花3分钟手把手教你一套直接能跑通的极简方案。',
      points: ['第一步：砍掉80%无意义动作，只保留核心触点', '第二步：用现成工具搭建自动化生产流水线', '第三步：设定严格的日常交付指标（如日更20篇）并做复盘'],
      cta: '按照这个清单去跑一周，如果没效果你回来找我。',
    },
    {
      id: 'angle-3', name: '扎心故事流 (底层复盘)',
      hook: '上个月和一个年入百万的朋友深聊了3个小时，他的一句话彻底点醒了我。',
      points: ['前车之鉴：当初我也走过同样的弯路，浪费了整整半年时间', '转折时刻：从低效内耗到拿到正向反馈的关键破局点', '思维升级：真正拉开人与人差距的，永远是敢于交付的胆量'],
      cta: '种一棵树最好的时间是十年前，其次是现在。你今天迈出第一步了吗？',
    },
  ];
}

export async function generateOutlinesForTopic(
  topicTitle: string, angleHook: string, niche: string, persona: PersonaProfile
): Promise<Array<{ id: string; name: string; hook: string; points: string[]; cta: string }>> {
  if (process.env.ENABLE_MODEL_API !== 'true') return buildFallbackOutlines(topicTitle);

  const sys = '你是千万级自媒体文案主编，输出 3 个不同维度的破题大纲。严格输出合法 JSON 数组。';
  const prompt = `【选题】：${topicTitle}\n【切入点】：${angleHook}\n【定位】：${niche}\n【风格】：${persona.toneStyle}\n输出 3 个思路大纲（颠覆认知流/保姆级实操流/扎心故事流），JSON 数组每项含：id, name, hook, points(string[]), cta。`;

  try {
    const parsed = extractJson<any[]>(await callGemini(prompt, sys, 0.7), []);
    if (Array.isArray(parsed) && parsed.length) {
      return parsed.map((item, idx) => ({
        id: item.id || `angle-${idx + 1}`, name: item.name || `角度 ${idx + 1}`,
        hook: item.hook || '黄金开头钩子', points: Array.isArray(item.points) ? item.points : ['要点一', '要点二', '要点三'],
        cta: item.cta || '结尾互动引导',
      }));
    }
  } catch (e) {
    console.error('Failed to generate outlines via Gemini:', e);
  }
  return buildFallbackOutlines(topicTitle);
}

export async function extractPersonaFromSamples(
  samples: Array<{ title: string; content: string }>
): Promise<Partial<PersonaProfile>> {
  if (!samples.length) throw new Error('请至少提供一篇历史原创样本用于口吻提取');
  const texts = samples.map((s, i) => `=== 样本 ${i + 1}: 《${s.title}》 ===\n${s.content}`).join('\n\n');
  const sys = '你是语言学家与声音克隆专家，通过语料解构提取创作者行文口吻画像。严格输出合法 JSON 对象。';
  const prompt = `分析以下样本：\n${texts}\n输出 JSON，含：toneStyle, vocabularyTraits(string[]), structureHabits(string[]), punctuationEmojiHabits, openingStyle, closingStyle, systemPromptTemplate。`;
  return extractJson<Partial<PersonaProfile>>(await callGemini(prompt, sys, 0.5), {});
}

export async function generatePostWithPersona(
  topic: Topic,
  outline: { hook: string; points: string[]; cta: string; customNotes?: string },
  persona: PersonaProfile
): Promise<{ candidateTitles: string[]; content: string; tags: string[]; wordCount: number }> {
  const fewShot = persona.historicalSamples.slice(0, 3).map((s, i) => `【范例 ${i + 1}】${s.title}\n${s.content}`).join('\n---\n');
  const sys = `你就是创作者本人（基调：${persona.toneStyle}；词汇：${persona.vocabularyTraits.join('、')}；结构：${persona.structureHabits.join('；')}；标点：${persona.punctuationEmojiHabits}；开头：${persona.openingStyle}；结尾：${persona.closingStyle}）。
禁令：严禁“不是…而是…”翻案腔、顿号连串、句式克隆、揭晓式破折号“——”、提示语冒号、拟人化职业喻体、“说白了/先说结论/总而言之”与翻译腔；短句分段、像同行对谈。\n范文：\n${fewShot}`;
  const prompt = `【选题】：${topic.title}（${topic.category}）\n【Hook】：${outline.hook}\n【要点】：\n${outline.points.map((p, i) => `${i + 1}. ${p}`).join('\n')}\n【CTA】：${outline.cta}${outline.customNotes ? `\n【补充】：${outline.customNotes}` : ''}\n严格输出 JSON：{"candidateTitles":["标题1","标题2","标题3"],"content":"完整正文","tags":["标签1","标签2","标签3","标签4"]}`;

  try {
    const parsed = extractJson<any>(await callGemini(prompt, sys, 0.7), null);
    if (parsed?.content) {
      const content = parsed.content.trim();
      return {
        candidateTitles: Array.isArray(parsed.candidateTitles) ? parsed.candidateTitles : [topic.title],
        content, tags: Array.isArray(parsed.tags) ? parsed.tags : ['干货分享', '认知跃迁', '超级个体'], wordCount: content.length,
      };
    }
  } catch (err) {
    console.error('Failed to generate post via Gemini:', err);
  }

  const fallback = `${outline.hook}\n\n很多人问我：为什么别人做能成，你做就不行？\n其实说句扎心的大实话，根本不是能力问题，而是认知差。\n\n${outline.points
    .map((p, i) => `第${i + 1}点，${p}。\n别把简单问题复杂化。真正拿到结果的人，往往都是抓住这个关键点死磕到底。`).join('\n\n')}\n\n${outline.customNotes ? `另外补充一个核心心得：${outline.customNotes}\n\n` : ''}${outline.cta}`;

  return {
    candidateTitles: [topic.title, `为什么聪明人都在做“${topic.title}”？`, `深度拆解：${topic.title}`],
    content: fallback, tags: ['个人成长', '认知升级', '自媒体运营', '高频产出'], wordCount: fallback.length,
  };
}

export async function polishPostContent(currentContent: string, instruction: string, persona: PersonaProfile): Promise<string> {
  const sys = `你是文案精修大师，保持作者口吻（${persona.toneStyle}）与标点习惯（${persona.punctuationEmojiHabits}），去AI味，直接输出可用全文。`;
  return (await callGemini(`【当前文案】：\n${currentContent}\n\n【修改要求】：\n${instruction}\n\n直接输出精修后的正文，不要额外解释。`, sys, 0.6)).trim();
}
