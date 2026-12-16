import { db, readJsonFile, writeJsonFile } from '../db.js';
import { checkCopywriting } from './copywritingGuard.js';
import { getSavedMaitianAnalytics } from './maitianRunner.js';
import {
  appendTasteGoldSample,
  loadPlaybookRules,
  loadTasteRules,
  loadVoiceRules,
  savePlaybookRules,
  saveTasteRules,
  saveVoiceRules,
} from './skillRuntime.js';

export type ProposalTargetSkill = 'taste-filter' | 'write-like-me' | 'viral-playbook';
export type ProposalAction =
  | 'add_forbidden_phrase'
  | 'add_vocab_swap'
  | 'promote_golden_exemplar'
  | 'add_taste_ban'
  | 'boost_taste_theme'
  | 'boost_hook_weight'
  | 'spinout_winner';

export interface EvolutionProposal {
  id: string;
  skill: ProposalTargetSkill;
  action: ProposalAction;
  title: string;
  rationale: string;
  payload: Record<string, any>;
  status: 'pending' | 'applied' | 'dismissed';
  createdAt: string;
  resolvedAt?: string;
}

export interface EditDiffEvent {
  id: string;
  at: string;
  platform: string;
  projectId?: string;
  variantId?: string;
  deletedPhrases: string[];
  vocabSwaps: Array<{ from: string; to: string }>;
  compressionRatio: number;
  proposalsCreated: number;
}

const PROPOSALS_FILE = 'evolution_proposals.json';
const EVENTS_FILE = 'evolution_events.json';
const uid = (p: string) => `${p}_${Math.random().toString(36).slice(2, 10)}`;

const CANDIDATE_AI_PHRASES = [
  '底层逻辑', '赋能', '抓手', '心智模型', '降维打击', '长期主义', '本质上',
  '总而言之', '换句话说', '说白了', '说穿了', '先说结论', '不得不说', '不可否认',
  '值得深思', '值得注意的是', '值得一提的是', '显而易见', '毫无疑问', '毋庸置疑',
  '全方位', '多维度', '深层次', '这标志着', '扮演着重要角色', '生态闭环', '核心竞争力',
];

export function getEvolutionProposals(status?: EvolutionProposal['status']): EvolutionProposal[] {
  const list = readJsonFile<EvolutionProposal[]>(PROPOSALS_FILE, []);
  return status ? list.filter(p => p.status === status) : list;
}

export function getEvolutionEvents(): EditDiffEvent[] {
  return readJsonFile<EditDiffEvent[]>(EVENTS_FILE, []);
}

function addProposalIfUnique(input: Omit<EvolutionProposal, 'id' | 'status' | 'createdAt'>): EvolutionProposal | null {
  const list = [...readJsonFile<EvolutionProposal[]>(PROPOSALS_FILE, [])];
  const sig = JSON.stringify({ s: input.skill, a: input.action, p: input.payload });
  if (list.some(p => p.status === 'pending' && JSON.stringify({ s: p.skill, a: p.action, p: p.payload }) === sig)) {
    return null;
  }
  const prop: EvolutionProposal = {
    ...input,
    id: uid('evo'),
    status: 'pending',
    createdAt: new Date().toISOString(),
  };
  writeJsonFile(PROPOSALS_FILE, [prop, ...list].slice(0, 200));
  return prop;
}

/**
 * Deterministic clause/phrase-level diff extractor between AI draft and user's final edited text.
 * Detects deleted AI clichés AND 1-to-1 vocabulary swaps without requiring an external LLM call.
 */
export function computeStructuredEditDiff(aiDraft: string, userFinal: string): {
  deletedPhrases: string[];
  vocabSwaps: Array<{ from: string; to: string }>;
  compressionRatio: number;
} {
  const a = (aiDraft || '').trim();
  const b = (userFinal || '').trim();
  if (!a || !b || a === b) {
    return { deletedPhrases: [], vocabSwaps: [], compressionRatio: 1 };
  }

  const deletedPhrases: string[] = [];
  const vocabSwaps: Array<{ from: string; to: string }> = [];

  // 1. Align clauses split by punctuation/newlines to detect in-place phrase swaps
  const splitClauses = (s: string) => s.split(/[\n，,。！？!?；;]+/).map(x => x.trim()).filter(Boolean);
  const aClauses = splitClauses(a);
  const bClauses = splitClauses(b);
  const swapSet = new Set<string>();

  const maxAligned = Math.min(aClauses.length, bClauses.length);
  for (let i = 0; i < maxAligned; i++) {
    const ca = aClauses[i];
    const cb = bClauses[i];
    if (ca === cb) continue;

    // Common prefix + common suffix isolates the exact replaced span!
    let pre = 0;
    while (pre < ca.length && pre < cb.length && ca[pre] === cb[pre]) pre++;
    let suf = 0;
    while (suf < ca.length - pre && suf < cb.length - pre && ca[ca.length - 1 - suf] === cb[cb.length - 1 - suf]) suf++;

    const fromSpan = ca.slice(pre, ca.length - suf).trim();
    const toSpan = cb.slice(pre, cb.length - suf).trim();

    if (fromSpan.length >= 2 && fromSpan.length <= 12 && toSpan.length >= 1 && toSpan.length <= 12 && pre + suf >= 2) {
      const key = `${fromSpan}=>${toSpan}`;
      if (!swapSet.has(key)) {
        swapSet.add(key);
        vocabSwaps.push({ from: fromSpan, to: toSpan });
      }
    } else if (fromSpan.length >= 2 && fromSpan.length <= 10 && toSpan.length === 0 && pre + suf >= 2) {
      if (!deletedPhrases.includes(fromSpan)) deletedPhrases.push(fromSpan);
    }
  }

  // 2. Also detect any known AI cliché deleted anywhere from draft -> final
  for (const phrase of CANDIDATE_AI_PHRASES) {
    if (a.includes(phrase) && !b.includes(phrase) && !deletedPhrases.includes(phrase) && !vocabSwaps.some(s => s.from === phrase)) {
      deletedPhrases.push(phrase);
    }
  }

  return {
    deletedPhrases,
    vocabSwaps,
    compressionRatio: +(b.length / Math.max(1, a.length)).toFixed(2),
  };
}

/**
 * Record user's manual edit of an AI draft, extract style rules, and emit reviewable Skill proposals.
 */
export async function recordEditDiff(input: {
  aiDraft: string;
  userFinal: string;
  platform: string;
  projectId?: string;
  variantId?: string;
  hookType?: string;
  autoApply?: boolean;
}): Promise<{ event: EditDiffEvent; proposals: EvolutionProposal[] }> {
  const diff = computeStructuredEditDiff(input.aiDraft, input.userFinal);
  const voice = loadVoiceRules();
  const created: EvolutionProposal[] = [];

  for (const swap of diff.vocabSwaps) {
    if (!voice.vocabSwaps.some(v => v.from === swap.from && v.to === swap.to)) {
      const p = addProposalIfUnique({
        skill: 'write-like-me',
        action: 'add_vocab_swap',
        title: `口语替换进化：「${swap.from}」→「${swap.to}」`,
        rationale: `你在改稿时主动把「${swap.from}」改成了更地道的「${swap.to}」，写入 write-like-me 后未来所有编译会自动应用`,
        payload: { from: swap.from, to: swap.to },
      });
      if (p) created.push(p);
    }
  }

  for (const phrase of diff.deletedPhrases) {
    if (!voice.forbiddenPhrases.includes(phrase)) {
      const p = addProposalIfUnique({
        skill: 'write-like-me',
        action: 'add_forbidden_phrase',
        title: `新增禁用套话：「${phrase}」`,
        rationale: `你在定稿中删掉了 AI 残留词「${phrase}」，建议加入永久拉黑词表`,
        payload: { phrase },
      });
      if (p) created.push(p);
    }
  }

  // Promote high-quality hand-edited final into goldenExemplars if it passes all iron rules
  const trimmedFinal = (input.userFinal || '').trim();
  if (trimmedFinal.length >= 35 && trimmedFinal !== (input.aiDraft || '').trim()) {
    const check = await checkCopywriting(trimmedFinal, { platform: input.platform, format: 'long_post' });
    if (check.passedBlacklist && check.aiScore <= 35 && !voice.goldenExemplars.some(e => e.text === trimmedFinal)) {
      const p = addProposalIfUnique({
        skill: 'write-like-me',
        action: 'promote_golden_exemplar',
        title: `沉淀真人定稿为「${input.platform}」黄金范例`,
        rationale: `人工定稿通过全部铁律（朱雀 AI 风险 ${check.aiScore}%），收入 Few-Shot 黄金样本库`,
        payload: { platform: input.platform, hookType: input.hookType || 'manual_refined', text: trimmedFinal.slice(0, 400), score: 100 - check.aiScore, source: 'edit_diff' },
      });
      if (p) created.push(p);
    }
  }

  if (input.autoApply) {
    for (const p of created) applyEvolutionProposal(p.id);
  }

  const event: EditDiffEvent = {
    id: uid('diff'),
    at: new Date().toISOString(),
    platform: input.platform,
    projectId: input.projectId,
    variantId: input.variantId,
    deletedPhrases: diff.deletedPhrases,
    vocabSwaps: diff.vocabSwaps,
    compressionRatio: diff.compressionRatio,
    proposalsCreated: created.length,
  };
  const events = readJsonFile<EditDiffEvent[]>(EVENTS_FILE, []);
  writeJsonFile(EVENTS_FILE, [event, ...events].slice(0, 200));

  return { event, proposals: created };
}

/**
 * Record topic Accept/Reject triage decision into taste-filter Skill stats & emit learning proposals.
 */
export function recordTriageFeedback(input: {
  title: string;
  summary?: string;
  source?: string;
  overseasMomentum?: number;
  domesticCount?: number;
  matchedThemes: string[];
  decision: 'accept' | 'reject';
  rejectReason?: string;
  banKeyword?: string;
}): { proposals: EvolutionProposal[] } {
  const taste = loadTasteRules();
  const proposals: EvolutionProposal[] = [];

  appendTasteGoldSample({
    title: input.title,
    summary: input.summary,
    source: input.source,
    overseasMomentum: input.overseasMomentum,
    domesticCount: input.domesticCount,
    label: input.decision,
    reason: input.rejectReason,
  });

  if (input.decision === 'accept') {
    taste.triageStats.accepted += 1;
    const primary = input.matchedThemes[0];
    if (primary) {
      const p = addProposalIfUnique({
        skill: 'taste-filter',
        action: 'boost_taste_theme',
        title: `加权你持续选中的主题：「${primary}」`,
        rationale: `你在选题裁决中选中了「${input.title.slice(0, 24)}」，提高「${primary}」权重可让未来好题更靠前`,
        payload: { term: primary, delta: 3 },
      });
      if (p) proposals.push(p);
    }
  } else {
    taste.triageStats.rejected += 1;
    const reason = input.rejectReason || '不感兴趣';
    taste.triageStats.rejectReasons[reason] = (taste.triageStats.rejectReasons[reason] || 0) + 1;
    const kw = (input.banKeyword || '').trim();
    if (kw && !taste.bannedPatterns.some(b => b.term.toLowerCase() === kw.toLowerCase())) {
      const p = addProposalIfUnique({
        skill: 'taste-filter',
        action: 'add_taste_ban',
        title: `新增选题过滤噪声词：「${kw}」`,
        rationale: `因「${reason}」毙掉该热点，加入降权规则后未来自动折叠`,
        payload: { term: kw, penalty: 30, reason },
      });
      if (p) proposals.push(p);
    }
  }

  taste.updatedAt = new Date().toISOString();
  saveTasteRules(taste);
  return { proposals };
}

/**
 * Analyze Maitian real post telemetry to detect viral winners (>2.5x median) and propose Auto-Spinout + Exemplar promotion.
 */
export function analyzeTelemetryAndProposeSpinouts(): {
  evaluatedPosts: number;
  medianEngagement: number;
  proposals: EvolutionProposal[];
} {
  const analytics = getSavedMaitianAnalytics();
  const posts = analytics.postMetrics || [];
  const playbook = loadPlaybookRules();
  const created: EvolutionProposal[] = [];

  const engagements = posts
    .map(p => (p.likes || 0) + (p.comments || 0) * 3 + (p.favorites || 0) * 2 + (p.shares || 0) * 4)
    .filter(n => n > 0)
    .sort((a, b) => a - b);

  const median = engagements.length > 0 ? engagements[Math.floor(engagements.length / 2)] : 0;
  const mult = playbook.spinoutPolicy.minEngagementMultiplier || 2.5;

  for (const post of posts) {
    const eng = (post.likes || 0) + (post.comments || 0) * 3 + (post.favorites || 0) * 2 + (post.shares || 0) * 4;
    const views = post.views || 0;
    const isWinner = (median > 0 && eng >= median * mult) || views >= (playbook.spinoutPolicy.minAbsoluteViews || 1000);
    if (!isWinner) continue;

    const ratio = median > 0 ? +(eng / median).toFixed(1) : 3.0;
    const p = addProposalIfUnique({
      skill: 'viral-playbook',
      action: 'spinout_winner',
      title: `爆款自动裂变：把「${(post.title || post.url).slice(0, 22)}」升维到全平台`,
      rationale: `该条在 ${post.platform} 互动达均值 ${ratio}x（播放 ${views} / 互动分 ${eng}），建议一键裂变为 X 长文 + 公众号 + 小红书 + 短视频`,
      payload: {
        sourcePlatform: post.platform,
        url: post.url,
        title: post.title || '爆款升维选题',
        views,
        engagement: eng,
        multiplier: ratio,
        targetFormats: playbook.spinoutPolicy.targetFormats,
      },
    });
    if (p) created.push(p);
  }

  return { evaluatedPosts: posts.length, medianEngagement: median, proposals: created };
}

/**
 * Commit an approved EvolutionProposal directly into .agents/skills/<skill>/rules.json + SKILL.md!
 */
export function applyEvolutionProposal(proposalId: string): { proposal: EvolutionProposal; newVersion: number; spinoutProject?: any } {
  const list = [...readJsonFile<EvolutionProposal[]>(PROPOSALS_FILE, [])];
  const idx = list.findIndex(p => p.id === proposalId);
  if (idx === -1) throw new Error(`进化提案不存在: ${proposalId}`);
  const prop = { ...list[idx] };
  if (prop.status === 'applied') return { proposal: prop, newVersion: 0 };

  const now = new Date().toISOString();
  let newVersion = 1;
  let spinoutProject: any;

  if (prop.skill === 'write-like-me') {
    const rules = loadVoiceRules();
    if (prop.action === 'add_forbidden_phrase' && prop.payload.phrase) {
      if (!rules.forbiddenPhrases.includes(prop.payload.phrase)) rules.forbiddenPhrases.push(prop.payload.phrase);
    } else if (prop.action === 'add_vocab_swap' && prop.payload.from) {
      const existing = rules.vocabSwaps.find(v => v.from === prop.payload.from);
      if (existing) { existing.to = prop.payload.to ?? ''; existing.count += 1; }
      else rules.vocabSwaps.unshift({ from: prop.payload.from, to: prop.payload.to ?? '', count: 1, confidence: 0.9 });
    } else if (prop.action === 'promote_golden_exemplar' && prop.payload.text) {
      if (!rules.goldenExemplars.some(e => e.text === prop.payload.text)) {
        rules.goldenExemplars.unshift({
          id: uid('ex'), platform: prop.payload.platform || 'x', hookType: prop.payload.hookType || 'manual_refined',
          text: prop.payload.text, score: Number(prop.payload.score || 95), source: prop.payload.source || 'edit_diff',
        });
        rules.goldenExemplars = rules.goldenExemplars.slice(0, 30);
      }
    }
    rules.version += 1;
    rules.updatedAt = now;
    rules.evolutionLog.unshift({ version: rules.version, at: now, action: prop.action, detail: prop.title });
    rules.evolutionLog = rules.evolutionLog.slice(0, 50);
    saveVoiceRules(rules);
    newVersion = rules.version;
  } else if (prop.skill === 'taste-filter') {
    const rules = loadTasteRules();
    if (prop.action === 'add_taste_ban' && prop.payload.term) {
      if (!rules.bannedPatterns.some(b => b.term.toLowerCase() === String(prop.payload.term).toLowerCase())) {
        rules.bannedPatterns.push({ term: prop.payload.term, penalty: Number(prop.payload.penalty || 30), reason: prop.payload.reason || '用户屏蔽' });
      }
    } else if (prop.action === 'boost_taste_theme' && prop.payload.term) {
      const found = rules.mustHitThemes.find(t => t.term.toLowerCase() === String(prop.payload.term).toLowerCase());
      if (found) found.weight = Math.min(35, found.weight + Number(prop.payload.delta || 3));
      else rules.mustHitThemes.push({ term: prop.payload.term, weight: 15 });
    }
    rules.version += 1;
    rules.updatedAt = now;
    rules.evolutionLog.unshift({ version: rules.version, at: now, action: prop.action, detail: prop.title });
    rules.evolutionLog = rules.evolutionLog.slice(0, 50);
    saveTasteRules(rules);
    newVersion = rules.version;
  } else if (prop.skill === 'viral-playbook') {
    const rules = loadPlaybookRules();
    if (prop.action === 'spinout_winner') {
      spinoutProject = db.addProject({
        title: `【爆款升维】${prop.payload.title || '爆款拆解'}`,
        masterContent: `原爆款平台：${prop.payload.sourcePlatform}\n原链接：${prop.payload.url || ''}\n实测表现：互动倍率 ${prop.payload.multiplier}x（播放 ${prop.payload.views}）\n\n请基于此已验证爆款角度，升维扩写为 X 长文、公众号深稿、小红书图文与短视频口播`,
      });
    } else if (prop.action === 'boost_hook_weight' && prop.payload.hookId) {
      const h = rules.hooks.find(x => x.id === prop.payload.hookId);
      if (h) { h.weight = Math.min(70, h.weight + Number(prop.payload.delta || 5)); h.wins += 1; }
    }
    rules.version += 1;
    rules.updatedAt = now;
    rules.evolutionLog.unshift({ version: rules.version, at: now, action: prop.action, detail: prop.title });
    rules.evolutionLog = rules.evolutionLog.slice(0, 50);
    savePlaybookRules(rules);
    newVersion = rules.version;
  }

  prop.status = 'applied';
  prop.resolvedAt = now;
  list[idx] = prop;
  writeJsonFile(PROPOSALS_FILE, list);
  return { proposal: prop, newVersion, ...(spinoutProject ? { spinoutProject } : {}) };
}

export function dismissEvolutionProposal(proposalId: string): EvolutionProposal {
  const list = [...readJsonFile<EvolutionProposal[]>(PROPOSALS_FILE, [])];
  const idx = list.findIndex(p => p.id === proposalId);
  if (idx === -1) throw new Error(`进化提案不存在: ${proposalId}`);
  list[idx] = { ...list[idx], status: 'dismissed', resolvedAt: new Date().toISOString() };
  writeJsonFile(PROPOSALS_FILE, list);
  return list[idx];
}

export function proposeLongFormVoiceExemplar(input: {
  text: string;
  platform?: string;
  hookType?: string;
  sourceUrl?: string;
  aiScore?: number;
}): EvolutionProposal | null {
  const trimmed = (input.text || '').trim();
  if (!trimmed) return null;
  const voice = loadVoiceRules();
  if (voice.goldenExemplars.some(e => e.text === trimmed || e.text.slice(0, 120) === trimmed.slice(0, 120))) return null;
  const firstLine = trimmed.split('\n').map(s => s.trim()).find(Boolean) || trimmed;
  const charCount = trimmed.replace(/https?:\/\/\S+/g, '').trim().length;
  return addProposalIfUnique({
    skill: 'write-like-me',
    action: 'promote_golden_exemplar',
    title: `精选长推范本（${charCount}字）：${firstLine.slice(0, 28)}`,
    rationale: `多段原创长推（${charCount}字，朱雀 AI 风险 ${input.aiScore ?? 5}%），最能代表你的结构节奏与真实人声`,
    payload: {
      platform: input.platform || 'x',
      hookType: input.hookType || 'long_form_x',
      text: trimmed.slice(0, 1200),
      charCount,
      sourceUrl: input.sourceUrl || '',
      score: 100 - (input.aiScore ?? 5),
      source: 'x_long_post',
    },
  });
}

export function promoteExemplarDirect(input: {
  text: string;
  platform?: string;
  hookType?: string;
  sourceUrl?: string;
}): { added: boolean; newVersion: number; totalExemplars: number } {
  const trimmed = (input.text || '').trim();
  if (trimmed.length < 20) throw new Error('范本内容过短（至少 20 字）');
  const rules = loadVoiceRules();
  const duplicate = rules.goldenExemplars.some(e => e.text === trimmed || e.text.slice(0, 120) === trimmed.slice(0, 120));
  if (duplicate) {
    return { added: false, newVersion: rules.version, totalExemplars: rules.goldenExemplars.length };
  }
  const now = new Date().toISOString();
  const firstLine = trimmed.split('\n').map(s => s.trim()).find(Boolean) || trimmed;
  rules.goldenExemplars.unshift({
    id: uid('ex'),
    platform: input.platform || 'x',
    hookType: input.hookType || 'user_picked',
    text: trimmed.slice(0, 1200),
    score: 98,
    source: 'user_picked',
    ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
  });
  rules.goldenExemplars = rules.goldenExemplars.slice(0, 30);
  rules.version += 1;
  rules.updatedAt = now;
  rules.evolutionLog.unshift({ version: rules.version, at: now, action: 'promote_golden_exemplar', detail: `手动精选范本：${firstLine.slice(0, 28)}` });
  rules.evolutionLog = rules.evolutionLog.slice(0, 50);
  saveVoiceRules(rules);
  return { added: true, newVersion: rules.version, totalExemplars: rules.goldenExemplars.length };
}

export function removeGoldenExemplar(id: string): { removed: boolean; newVersion: number; totalExemplars: number } {
  const rules = loadVoiceRules();
  const before = rules.goldenExemplars.length;
  rules.goldenExemplars = rules.goldenExemplars.filter(e => e.id !== id);
  if (rules.goldenExemplars.length === before) {
    return { removed: false, newVersion: rules.version, totalExemplars: before };
  }
  const now = new Date().toISOString();
  rules.version += 1;
  rules.updatedAt = now;
  rules.evolutionLog.unshift({ version: rules.version, at: now, action: 'remove_golden_exemplar', detail: `移除范本 ${id}` });
  rules.evolutionLog = rules.evolutionLog.slice(0, 50);
  saveVoiceRules(rules);
  return { removed: true, newVersion: rules.version, totalExemplars: rules.goldenExemplars.length };
}
