import fs from 'fs';
import path from 'path';

export interface WeightedTerm { term: string; weight: number }
export interface BannedTerm { term: string; penalty: number; reason: string }
export interface EvolutionLogEntry {
  version: number;
  at: string;
  action: string;
  detail: string;
}

export interface TasteFilterRules {
  version: number;
  updatedAt: string;
  minAlphaScore: number;
  mustHitThemes: WeightedTerm[];
  bannedPatterns: BannedTerm[];
  preferredAngles: string[];
  triageStats: { accepted: number; rejected: number; rejectReasons: Record<string, number> };
  evolutionLog: EvolutionLogEntry[];
}

export interface VocabSwap { from: string; to: string; count: number; confidence: number }
export interface GoldenExemplar {
  id: string;
  platform: string;
  hookType: string;
  text: string;
  score: number;
  source: 'seed' | 'edit_diff' | 'viral_telemetry' | 'user_picked' | 'x_long_post';
  sourceUrl?: string;
}

export interface WriteLikeMeRules {
  version: number;
  updatedAt: string;
  identity: string;
  forbiddenPhrases: string[];
  vocabSwaps: VocabSwap[];
  stylePrinciples: string[];
  goldenExemplars: GoldenExemplar[];
  antiPatterns: string[];
  evolutionLog: EvolutionLogEntry[];
}

export interface ViralHook {
  id: string;
  name: string;
  weight: number;
  template: string;
  bestPlatforms: string[];
  wins: number;
  uses: number;
}

export interface ViralPlaybookRules {
  version: number;
  updatedAt: string;
  hooks: ViralHook[];
  spinoutPolicy: { minEngagementMultiplier: number; minAbsoluteViews: number; targetFormats: string[] };
  evolutionLog: EvolutionLogEntry[];
}

export type SourceTier = 'T1' | 'T2' | 'T3';

export interface TasteScoreResult {
  alphaScore: number;
  tasteScore: number;
  arbitrageBonus: number;
  tierBonus: number;
  sourceTier: SourceTier;
  matchedThemes: string[];
  bannedHits: string[];
  verdict: 'must_hit' | 'consider' | 'skip';
}

export interface TasteGoldSample {
  title: string;
  summary?: string;
  source?: string;
  overseasMomentum?: number;
  domesticCount?: number;
  label: 'accept' | 'reject';
  reason?: string;
  at: string;
}

export interface SelectBenchMetrics {
  total: number;
  acceptedCount: number;
  rejectedCount: number;
  accuracy: number;
  recall: number;
  noiseBlockRate: number;
}

const DEFAULT_TASTE: TasteFilterRules = {
  version: 1, updatedAt: new Date(0).toISOString(), minAlphaScore: 55,
  mustHitThemes: [{ term: 'AI Agent', weight: 18 }, { term: '一人公司', weight: 18 }, { term: '出海', weight: 16 }, { term: '自动化', weight: 15 }],
  bannedPatterns: [{ term: '娱乐八卦', penalty: 40, reason: '与赛道无关' }, { term: '暴富神话', penalty: 35, reason: '违背人设' }],
  preferredAngles: ['算账与真实ROI拆解', '跨海信息差', '实操踩坑复盘'],
  triageStats: { accepted: 0, rejected: 0, rejectReasons: {} },
  evolutionLog: [],
};

const DEFAULT_VOICE: WriteLikeMeRules = {
  version: 1, updatedAt: new Date(0).toISOString(),
  identity: '小P出海日记（00后杭州跨境创业者，AI工作流与实操派）',
  forbiddenPhrases: ['说白了', '说穿了', '先说结论', '总而言之', '换句话说', '不得不说', '不可否认', '值得深思'],
  vocabSwaps: [{ from: '底层逻辑', to: '算盘', count: 1, confidence: 0.9 }],
  stylePrinciples: ['绝对零句号零破折号', '严禁不是…而是…', '2~3句连贯段落'],
  goldenExemplars: [],
  antiPatterns: [],
  evolutionLog: [],
};

const DEFAULT_PLAYBOOK: ViralPlaybookRules = {
  version: 1, updatedAt: new Date(0).toISOString(),
  hooks: [
    { id: 'wocao_shock', name: '卧槽体', weight: 40, template: '卧槽！{coreFinding}，{mechanism}', bestPlatforms: ['x', 'douyin'], wins: 0, uses: 0 },
    { id: 'data_contrast', name: '数据算账', weight: 35, template: '刚拿真实数据跑了一遍，{coreFinding}', bestPlatforms: ['x', 'gzh', 'bilibili'], wins: 0, uses: 0 },
    { id: 'pitfall_recap', name: '踩坑复盘', weight: 25, template: '实测踩坑复盘，{coreFinding}', bestPlatforms: ['xiaohongshu', 'channels'], wins: 0, uses: 0 },
  ],
  spinoutPolicy: { minEngagementMultiplier: 2.5, minAbsoluteViews: 1000, targetFormats: ['long_article', 'gzh', 'xiaohongshu', 'video'] },
  evolutionLog: [],
};

const cache = new Map<string, { mtimeMs: number; size: number; value: any }>();

export function getSkillsRootDir(): string {
  return path.resolve(process.env.WORKBENCH_SKILLS_DIR || path.resolve(process.cwd(), '.agents/skills'));
}

function readSkillJson<T>(skillName: string, fallback: T): T {
  const filePath = path.join(getSkillsRootDir(), skillName, 'rules.json');
  try {
    const st = fs.statSync(filePath);
    const hit = cache.get(filePath);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.value as T;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T;
    cache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, value: parsed });
    return parsed;
  } catch (err: any) {
    if (err?.code === 'ENOENT') return structuredClone(fallback);
    throw err;
  }
}

function syncSkillMarkdown(skillName: string, autoBlock: string) {
  const mdPath = path.join(getSkillsRootDir(), skillName, 'SKILL.md');
  if (!fs.existsSync(mdPath)) return;
  try {
    const raw = fs.readFileSync(mdPath, 'utf-8');
    const replacement = `<!-- AUTO_SYNC_START -->\n${autoBlock}\n<!-- AUTO_SYNC_END -->`;
    const next = /<!-- AUTO_SYNC_START -->[\s\S]*?<!-- AUTO_SYNC_END -->/.test(raw)
      ? raw.replace(/<!-- AUTO_SYNC_START -->[\s\S]*?<!-- AUTO_SYNC_END -->/, replacement)
      : `${raw.trimEnd()}\n\n${replacement}\n`;
    const tmp = `${mdPath}.tmp.${Date.now()}`;
    fs.writeFileSync(tmp, next, 'utf-8');
    fs.renameSync(tmp, mdPath);
  } catch {}
}

function writeSkillJson<T>(skillName: string, data: T, autoBlock: string): T {
  const dir = path.join(getSkillsRootDir(), skillName);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, 'rules.json');
  const tmp = `${filePath}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmp, filePath);
  const st = fs.statSync(filePath);
  cache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, value: data });
  syncSkillMarkdown(skillName, autoBlock);
  return data;
}

export const loadTasteRules = () => readSkillJson<TasteFilterRules>('taste-filter', DEFAULT_TASTE);
export const loadVoiceRules = () => readSkillJson<WriteLikeMeRules>('write-like-me', DEFAULT_VOICE);
export const loadPlaybookRules = () => readSkillJson<ViralPlaybookRules>('viral-playbook', DEFAULT_PLAYBOOK);

export function saveTasteRules(rules: TasteFilterRules): TasteFilterRules {
  const block = [
    `- **当前版本**：v${rules.version} (${rules.updatedAt.slice(0, 10)})`,
    `- **必打高权主题**：${rules.mustHitThemes.slice(0, 14).map(t => `${t.term}(+${t.weight})`).join('、')}`,
    `- **永久降权噪声**：${rules.bannedPatterns.slice(0, 10).map(b => `${b.term}(-${b.penalty})`).join('、')}`,
    `- **累计裁决样本**：入选 ${rules.triageStats.accepted} / 毙稿 ${rules.triageStats.rejected}`,
  ].join('\n');
  return writeSkillJson('taste-filter', rules, block);
}

export function saveVoiceRules(rules: WriteLikeMeRules): WriteLikeMeRules {
  const block = [
    `- **当前版本**：v${rules.version} (${rules.updatedAt.slice(0, 10)})`,
    `- **拉黑词数**：${rules.forbiddenPhrases.length} 个`,
    `- **已习得口语替换**：${rules.vocabSwaps.slice(0, 10).map(v => `${v.from} → ${v.to || '(删除)'}`).join('、')}`,
    `- **黄金范例池**：${rules.goldenExemplars.length} 条`,
  ].join('\n');
  return writeSkillJson('write-like-me', rules, block);
}

export function savePlaybookRules(rules: ViralPlaybookRules): ViralPlaybookRules {
  const block = [
    `- **当前版本**：v${rules.version} (${rules.updatedAt.slice(0, 10)})`,
    `- **主力 Hook 权重**：${rules.hooks.map(h => `${h.name} (${h.weight}%)`).join(' · ')}`,
    `- **爆款自动裂变阈值**：互动达到均值 ${rules.spinoutPolicy.minEngagementMultiplier}x 以上自动触发全平台升维任务`,
  ].join('\n');
  return writeSkillJson('viral-playbook', rules, block);
}

export function resolveSourceTier(source?: string): SourceTier {
  const s = (source || '').toLowerCase();
  if (s === 'aihot' || s === 'last30days' || s === 'official') return 'T1';
  if (s === 'hackernews' || s === 'github' || s === 'polymarket' || s === 'deepseek_search') return 'T2';
  return 'T3';
}

const TIER_BONUS: Record<SourceTier, number> = { T1: 12, T2: 5, T3: 0 };

/**
 * Deterministic <1ms Alpha Score combining Taste Fit + Source Tier (T1/T2/T3) + Cross-Border Arbitrage + Cluster Corroboration.
 * Strictly bounded in [0, 100], monotonic w.r.t. mustHitThemes (+) and bannedPatterns (-).
 */
export function scoreSignalWithTaste(input: {
  title: string;
  summary?: string;
  source?: string;
  overseasMomentum?: number; // 0..100
  domesticCount?: number;    // >= 0
  uniqueSourceCount?: number; // >= 1 (AIHOT event clustering corroboration)
  stalePenalty?: number;      // >= 0 (AIHOT old-news decay)
}, customRules?: TasteFilterRules): TasteScoreResult {
  const rules = customRules || loadTasteRules();
  const haystack = `${input.title || ''} ${input.summary || ''}`.toLowerCase();

  let themeBoost = 0;
  const matchedThemes: string[] = [];
  for (const t of rules.mustHitThemes) {
    if (t.term && haystack.includes(t.term.toLowerCase())) {
      themeBoost += Math.max(0, t.weight);
      matchedThemes.push(t.term);
    }
  }

  let banPenalty = 0;
  const bannedHits: string[] = [];
  for (const b of rules.bannedPatterns) {
    if (b.term && haystack.includes(b.term.toLowerCase())) {
      banPenalty += Math.max(0, b.penalty);
      bannedHits.push(b.term);
    }
  }

  const sourceTier = resolveSourceTier(input.source);
  const tierBonus = TIER_BONUS[sourceTier];
  const clusterBoost = Math.min(18, Math.max(0, (Number(input.uniqueSourceCount || 1) - 1) * 6));
  const staleDecay = Math.max(0, Number(input.stalePenalty || 0));

  const tasteScore = Math.max(0, Math.min(100, Math.round(36 + Math.min(48, themeBoost) + tierBonus - banPenalty)));

  const overseas = Math.max(0, Math.min(100, Number(input.overseasMomentum ?? 0) || 0));
  const dom = Math.max(0, Number(input.domesticCount ?? 0) || 0);
  const gapFactor = dom === 0 ? 1 : dom <= 3 ? 0.65 : dom <= 8 ? 0.3 : 0;
  const arbitrageBonus = Math.round((overseas / 100) * 22 * gapFactor);

  const alphaScore = Math.max(
    0,
    Math.min(100, tasteScore + arbitrageBonus + clusterBoost - staleDecay - (bannedHits.length > 0 ? 15 : 0))
  );
  const effectiveBar = Math.max(35, rules.minAlphaScore - (sourceTier === 'T1' ? 8 : 0));
  const verdict: TasteScoreResult['verdict'] =
    bannedHits.length > 0 || alphaScore < effectiveBar
      ? 'skip'
      : alphaScore >= 75
      ? 'must_hit'
      : 'consider';

  return { alphaScore, tasteScore, arbitrageBonus, tierBonus, sourceTier, matchedThemes, bannedHits, verdict };
}

/**
 * SelectBench (inspired by KKKKhazix/AIHOT): Append every human Y/N triage decision into taste-filter/gold.jsonl
 * and evaluate historical precision/recall/noise-block-rate in <2ms.
 */
export function appendTasteGoldSample(sample: Omit<TasteGoldSample, 'at'>): void {
  const dir = path.join(getSkillsRootDir(), 'taste-filter');
  fs.mkdirSync(dir, { recursive: true });
  const goldPath = path.join(dir, 'gold.jsonl');
  const line = JSON.stringify({ ...sample, at: new Date().toISOString() });
  fs.appendFileSync(goldPath, line + '\n', 'utf-8');
}

export function loadTasteGoldSamples(): TasteGoldSample[] {
  const goldPath = path.join(getSkillsRootDir(), 'taste-filter', 'gold.jsonl');
  if (!fs.existsSync(goldPath)) return [];
  const out: TasteGoldSample[] = [];
  for (const line of fs.readFileSync(goldPath, 'utf-8').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try { out.push(JSON.parse(t)); } catch {}
  }
  return out;
}

export function evaluateTasteSelectBench(customRules?: TasteFilterRules): SelectBenchMetrics {
  const samples = loadTasteGoldSamples();
  if (samples.length === 0) {
    return { total: 0, acceptedCount: 0, rejectedCount: 0, accuracy: 0, recall: 0, noiseBlockRate: 0 };
  }
  let tp = 0, fn = 0, tn = 0, fp = 0;
  for (const s of samples) {
    const res = scoreSignalWithTaste(
      { title: s.title, summary: s.summary, source: s.source, overseasMomentum: s.overseasMomentum, domesticCount: s.domesticCount },
      customRules
    );
    const predictedAccept = res.verdict !== 'skip';
    if (s.label === 'accept') {
      if (predictedAccept) tp++; else fn++;
    } else {
      if (!predictedAccept) tn++; else fp++;
    }
  }
  const acceptedCount = tp + fn;
  const rejectedCount = tn + fp;
  return {
    total: samples.length,
    acceptedCount,
    rejectedCount,
    accuracy: Math.round(((tp + tn) / samples.length) * 100),
    recall: acceptedCount > 0 ? Math.round((tp / acceptedCount) * 100) : 100,
    noiseBlockRate: rejectedCount > 0 ? Math.round((tn / rejectedCount) * 100) : 100,
  };
}

/**
 * Deterministic <1ms application of learned vocab swaps & forbidden phrase removal from live write-like-me Skill.
 */
export function applyLearnedVoiceRules(text: string, customRules?: WriteLikeMeRules): { text: string; applied: string[] } {
  if (!text) return { text: '', applied: [] };
  const rules = customRules || loadVoiceRules();
  let cur = text;
  const applied: string[] = [];

  for (const swap of rules.vocabSwaps) {
    if (!swap.from || swap.from === swap.to) continue;
    if (cur.includes(swap.from)) {
      cur = cur.split(swap.from).join(swap.to);
      applied.push(`替换「${swap.from}」→「${swap.to || '删除'}」`);
    }
  }

  for (let pass = 0; pass < 4; pass++) {
    const prev = cur;
    for (const phrase of rules.forbiddenPhrases) {
      if (!phrase) continue;
      if (cur.includes(phrase)) {
        const esc = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        cur = cur.replace(new RegExp(`${esc}[，,：:\\s]*`, 'g'), '');
        if (!applied.includes(`剔除拉黑词「${phrase}」`)) applied.push(`剔除拉黑词「${phrase}」`);
      }
    }
    if (cur === prev) break;
  }

  return { text: cur, applied };
}

export function compileVoiceSystemPrompt(platform: string): string {
  const voice = loadVoiceRules();
  const playbook = loadPlaybookRules();
  const topExemplars = voice.goldenExemplars.filter(e => e.platform === platform).slice(0, 2);
  const topHooks = [...playbook.hooks].sort((a, b) => b.weight - a.weight).slice(0, 2);
  return [
    `【身份底色】${voice.identity}`,
    `【核心铁律】\n${voice.stylePrinciples.map((p, i) => `${i + 1}. ${p}`).join('\n')}`,
    `【永久禁用词】${voice.forbiddenPhrases.join('、')}`,
    `【优先口语替换】${voice.vocabSwaps.slice(0, 8).map(v => `${v.from}=>${v.to || '删'}`).join('；')}`,
    `【首选起手结构】${topHooks.map(h => `${h.name}(${h.weight}%): ${h.template}`).join(' | ')}`,
    topExemplars.length ? `【本人黄金范例】\n${topExemplars.map(e => `- ${e.text}`).join('\n')}` : '',
  ].filter(Boolean).join('\n\n');
}

export function getAllLiveSkillsSummary() {
  const tasteFilter = loadTasteRules();
  return {
    tasteFilter,
    selectBench: evaluateTasteSelectBench(tasteFilter),
    writeLikeMe: loadVoiceRules(),
    viralPlaybook: loadPlaybookRules(),
  };
}
