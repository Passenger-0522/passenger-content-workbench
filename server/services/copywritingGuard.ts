import fs from 'fs';
import path from 'path';
import { xWeight } from './maitianBundle.js';

export interface RuleViolation {
  code:
    | 'contrast_pattern'
    | 'chinese_period'
    | 'em_dash'
    | 'blacklisted_word'
    | 'excessive_exclamation'
    | 'fragmented_lines'
    | 'tweet_over_limit';
  severity: 'critical' | 'warning';
  label: string;
  detail: string;
  matches: string[];
}

export interface HighRiskSentence {
  text: string;
  probability: number;
  issues: string[];
}

export interface CopywritingCheckReport {
  mode: 'online' | 'local_engine';
  passedBlacklist: boolean;
  complianceScore: number;
  aiScore: number;
  riskLevel: 'low' | 'medium' | 'high';
  riskLabel: string;
  charCount: number;
  xCharWeight?: number;
  paragraphCount: number;
  isTwitterLimitOk: boolean;
  violations: RuleViolation[];
  highRiskSentences: HighRiskSentence[];
  suggestions: string[];
}

// Unified single source of truth for contrast patterns (shared by checker & cleaner!)
const CONTRAST_PATTERNS: Array<{ regex: RegExp; label: string }> = [
  { regex: /从来不是[^，,。！!？?\n]{1,60}[，,\s]*而是\s*/g, label: '从来不是…而是…' },
  { regex: /绝非(?:不是)?[^，,。！!？?\n]{1,60}[，,\s]*而是\s*/g, label: '绝非…而是…' },
  { regex: /并非(?:不是)?[^，,。！!？?\n]{1,60}[，,\s]*而是\s*/g, label: '并非…而是…' },
  { regex: /与其说是?[^，,。！!？?\n]{1,60}[，,\s]*不如说是?\s*/g, label: '与其说是…不如说是…' },
  { regex: /不是[^，,。！!？?\n]{1,60}[，,\s]*(?:而是|却是)\s*/g, label: '不是…而是…' },
];

const BLACKLIST_WORDS = [
  '说白了', '说穿了', '先说结论', '总而言之',
  '换句话说', '不得不说', '不可否认', '值得深思',
];

const BLACKLIST_REGEXES = BLACKLIST_WORDS.map(w => ({
  word: w,
  regex: new RegExp(`${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[，,：:\\s]*`, 'g'),
}));

const ZHUQUE_AI_MARKERS: Array<{ pattern: RegExp; weight: number; reason: string }> = [
  { pattern: /(?:从来不是|绝非|并非|不是)[^，,。！!？?\n]{1,60}[，,\s]*(?:而是|却是)/g, weight: 30, reason: '典型说教式对比垫刀（不是…而是…）' },
  { pattern: /与其说是?[^，,。！!？?\n]{1,60}[，,\s]*不如说是?/g, weight: 28, reason: 'AI 经典伪深沉平衡句式（与其说…不如说…）' },
  { pattern: /说白了|说穿了/g, weight: 22, reason: '拉黑套路词（说白了/说穿了）' },
  { pattern: /先说结论/g, weight: 22, reason: '八股开篇套话（先说结论）' },
  { pattern: /总而言之|换句话说|简而言之/g, weight: 20, reason: '机械过渡套话（总而言之/换句话说）' },
  { pattern: /不得不说|不可否认/g, weight: 20, reason: '拉黑无效情绪词（不得不说/不可否认）' },
  { pattern: /值得深思|值得注意的是|值得一提的是/g, weight: 20, reason: '强行假升华提示语（值得深思/值得一提的是）' },
  { pattern: /毋庸置疑|显而易见|毫无疑问/g, weight: 15, reason: '绝对化武断填充词' },
  { pattern: /在这篇文章中|在本文中|接下来我们将/g, weight: 20, reason: 'AI 指南体导语' },
  { pattern: /扮演着重要角色|起到了不可替代的作用/g, weight: 18, reason: '空洞宏大叙事表达' },
  { pattern: /全方位|多维度|深层次/g, weight: 15, reason: '三段式假大空概括' },
  { pattern: /赋能|心智模型|底层抓手/g, weight: 14, reason: '互联网黑话堆砌' },
  { pattern: /首先[，,].*?其次[，,].*?最后[，,]/gs, weight: 25, reason: '高度机械的首先/其次/最后排比' },
];

const LINK_LINE_RE = /^(?:(?:代码|项目|原文|开源|体验|访问|仓库)?(?:地址|链接)[：:\s]*)?(?:https?:\/\/|[a-zA-Z0-9-]+\.[a-zA-Z]{2,}\/)\S+$/i;
const isLinkLine = (line: string) => Boolean(line.trim() && LINK_LINE_RE.test(line.trim()));

export async function checkCopywriting(
  rawText: string,
  options?: { platform?: string; format?: string; checkOnline?: boolean }
): Promise<CopywritingCheckReport> {
  const cleanText = (rawText || '').replace(/^---[\s\S]*?---\s*/, '').trim();
  const platform = options?.platform || 'x';
  const format = options?.format || 'short_post';

  if (!cleanText) {
    return {
      mode: 'local_engine', passedBlacklist: true, complianceScore: 100, aiScore: 0,
      riskLevel: 'low', riskLabel: '待输入文案', charCount: 0, xCharWeight: 0, paragraphCount: 0,
      isTwitterLimitOk: true, violations: [], highRiskSentences: [],
      suggestions: ['输入正文后即可实时扫描铁律合规度与朱雀 AI 概率'],
    };
  }

  const violations: RuleViolation[] = [];

  // 1. Contrast patterns
  const contrastMatches = new Set<string>();
  for (const item of CONTRAST_PATTERNS) {
    const found = cleanText.match(item.regex);
    if (found) found.forEach(s => contrastMatches.add(s.trim()));
  }
  if (contrastMatches.size > 0) {
    violations.push({
      code: 'contrast_pattern', severity: 'critical', label: '命中禁用对比反转句式',
      detail: '严禁使用“不是…而是…”及其变体，请删去前半句垫刀，直接用大白话陈述核心事实',
      matches: Array.from(contrastMatches),
    });
  }

  // 2. Chinese period
  const periodMatches = cleanText.match(/。/g);
  if (periodMatches?.length) {
    violations.push({
      code: 'chinese_period', severity: 'critical', label: `存在中文句号 (${periodMatches.length} 处)`,
      detail: '铁律要求正文绝对零句号，句间用逗号停顿，段尾自然留白不加标点',
      matches: [`共 ${periodMatches.length} 个「。」`],
    });
  }

  // 3. Em-dash
  const dashMatches = cleanText.match(/——|—/g);
  if (dashMatches?.length) {
    violations.push({
      code: 'em_dash', severity: 'critical', label: `存在破折号 (${dashMatches.length} 处)`,
      detail: '铁律要求绝对零破折号（—— / —），请改用逗号或直接连写',
      matches: Array.from(new Set(dashMatches)),
    });
  }

  // 4. Blacklist filler words
  const hitWords = BLACKLIST_WORDS.filter(w => cleanText.includes(w));
  if (hitWords.length > 0) {
    violations.push({
      code: 'blacklisted_word', severity: 'critical', label: `命中拉黑 AI 套话 (${hitWords.length} 个)`,
      detail: '永久拉黑词汇，必须直接删除，直奔主题',
      matches: hitWords,
    });
  }

  // 5. Exclamation overuse
  const exclamations = cleanText.match(/[！!]/g) || [];
  const rawParagraphs = cleanText.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
  const bodyParagraphs = rawParagraphs.filter(p => !isLinkLine(p));
  const exclamEndingCount = bodyParagraphs.filter(p => /[！!]$/.test(p)).length;
  if (exclamations.length > 3 || (bodyParagraphs.length >= 2 && exclamEndingCount === bodyParagraphs.length && exclamations.length >= 3)) {
    violations.push({
      code: 'excessive_exclamation', severity: 'warning', label: `感叹号偏多 (${exclamations.length} 处)`,
      detail: '零句号不等于全篇感叹号，仅在高能起手或强烈警示处保留 1~2 个，其余段尾直接留白不加标点',
      matches: [`全文共 ${exclamations.length} 个感叹号`],
    });
  }

  // 6. Fragmented poetry lines
  const nonEmptyLines = cleanText.split(/\r?\n/).map(l => l.trim()).filter(l => l.length > 0 && !isLinkLine(l) && !l.startsWith('#'));
  const shortSingleLines = nonEmptyLines.filter(l => l.length < 26);
  if (nonEmptyLines.length >= 4 && shortSingleLines.length >= 3 && shortSingleLines.length / nonEmptyLines.length >= 0.6) {
    violations.push({
      code: 'fragmented_lines', severity: 'warning', label: '疑似诗歌式碎行排版',
      detail: '杜绝一句一换行，建议合并为 2~3 个自然连贯饱满段落（每段 50~100 字），段间空一行',
      matches: shortSingleLines.slice(0, 3),
    });
  }

  // 7. Twitter 280 weighted limit (consistent with maitianBundle.xWeight!)
  const isTwitterShort = platform === 'x' && (format === 'short_post' || format === 'quote');
  const xCharWeight = xWeight(cleanText);
  const isTwitterLimitOk = !isTwitterShort || xCharWeight <= 280;
  if (!isTwitterLimitOk) {
    violations.push({
      code: 'tweet_over_limit', severity: 'warning', label: `超出推特 280 权重黄金线 (${xCharWeight}/280)`,
      detail: '短推建议控制在 280 X 权重以内（中文=2、URL=23），超出建议精简或改用 Thread / 长推',
      matches: [`超出 ${xCharWeight - 280} 权重`],
    });
  }

  // 8. Zhuque Perplexity & AI Marker Scoring
  const units = cleanText.split(/[\n\r]+|[。！？!?]+/).map(s => s.trim()).filter(s => s.length >= 4 && !isLinkLine(s));
  const clauses = cleanText.split(/[\n\r，,。！？!?；;]+/).map(s => s.trim()).filter(s => s.length >= 3 && !isLinkLine(s));

  let uniformityPenalty = 0;
  if (clauses.length >= 4) {
    const avg = clauses.reduce((a, c) => a + c.length, 0) / clauses.length;
    const stdDev = Math.sqrt(clauses.reduce((acc, c) => acc + (c.length - avg) ** 2, 0) / clauses.length);
    if (stdDev < 2.8) uniformityPenalty = 14;
    else if (stdDev < 4.2) uniformityPenalty = 7;
  }

  const highRiskSentences: HighRiskSentence[] = [];
  let totalUnitProb = 0;
  for (const unit of units) {
    const issues: string[] = [];
    let score = 0;
    for (const marker of ZHUQUE_AI_MARKERS) {
      marker.pattern.lastIndex = 0;
      if (marker.pattern.test(unit)) {
        issues.push(marker.reason);
        score += marker.weight;
      }
      marker.pattern.lastIndex = 0;
    }
    if (unit.split(/[，,、：:]/).some(sc => sc.trim().length > 48)) {
      score += 10;
      issues.push('单分句超过 48 字缺乏逗号自然停顿');
    }
    const prob = Math.min(98, Math.round(score * 1.4 + (score > 0 ? 15 : 6)));
    totalUnitProb += prob;
    if (prob >= 35 || issues.length > 0) highRiskSentences.push({ text: unit, probability: prob, issues });
  }

  const unitCount = Math.max(1, units.length);
  let aiScore = Math.max(5, Math.min(98, Math.round((totalUnitProb / unitCount) * 0.6 + (highRiskSentences.length / unitCount) * 38 + uniformityPenalty)));
  let mode: 'online' | 'local_engine' = 'local_engine';

  const zhuqueToken = process.env.ZHUQUE_COOKIE || process.env.ZHUQUE_TOKEN || '';
  if (options?.checkOnline && zhuqueToken) {
    try {
      const res = await fetch('https://matrix.tencent.com/user/detect', {
        method: 'POST',
        headers: {
          Cookie: zhuqueToken.replace(/^Cookie:\s*/, ''),
          'Content-Type': 'application/json',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
        },
        body: JSON.stringify({ text: cleanText, type: 'text' }),
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        const data = (await res.json()) as any;
        if (data?.success && typeof data?.data?.aiScore === 'number') {
          aiScore = Math.max(aiScore, Math.min(100, Math.round(data.data.aiScore)));
          mode = 'online';
        }
      }
    } catch {}
  }

  const criticalCount = violations.filter(v => v.severity === 'critical').length;
  const warningCount = violations.filter(v => v.severity === 'warning').length;
  const passedBlacklist = criticalCount === 0;
  const complianceScore = Math.max(0, 100 - criticalCount * 30 - warningCount * 10);

  let riskLevel: 'low' | 'medium' | 'high' = 'low';
  let riskLabel = '低风险（真人网感强，符合发帖铁律）';
  if (!passedBlacklist || aiScore >= 60) {
    riskLevel = 'high';
    riskLabel = !passedBlacklist ? '违规阻断（命中专属文案铁律黑名单，需净化后再发）' : '高风险（AI 模板痕迹明显，易被平台限流降权）';
  } else if (aiScore >= 35 || warningCount > 0) {
    riskLevel = 'medium';
    riskLabel = '中风险（存在少量机器韵律或排版提醒，建议微调）';
  }

  const suggestions = violations.length > 0
    ? violations.map(v => `${v.label}：${v.detail}`)
    : [aiScore < 25 ? '零句号、零破折号、零黑名单套话全部达标，可直接复制发布' : '铁律已达标，可在段中补充 1 个具体数字或实操细节进一步压低 AI 概率'];

  return {
    mode, passedBlacklist, complianceScore, aiScore, riskLevel, riskLabel,
    charCount: cleanText.length, xCharWeight, paragraphCount: rawParagraphs.length,
    isTwitterLimitOk, violations, highRiskSentences, suggestions,
  };
}

/**
 * Fixed-point, idempotent, zero-hallucination cleaner strictly enforcing copywriting-tone-blacklist.md.
 * Guarantees:
 *   1. checkCopywriting(autoCleanCopywriting(x).cleaned).passedBlacklist === true
 *   2. autoCleanCopywriting(autoCleanCopywriting(x).cleaned).cleaned === autoCleanCopywriting(x).cleaned
 */
export function autoCleanCopywriting(
  rawText: string,
  options?: { platform?: string; mergeFragmentedLines?: boolean; wocaoLead?: boolean }
): { cleaned: string; fixedItems: string[] } {
  if (!rawText || !rawText.trim()) return { cleaned: '', fixedItems: [] };

  const fixedSet = new Set<string>();
  let text = rawText.replace(/\r\n/g, '\n').replace(/^---[\s\S]*?---\s*/, '').trim();

  const rawLines = text.split('\n');
  let trailingLink = '';
  while (rawLines.length > 0 && !rawLines[rawLines.length - 1].trim()) rawLines.pop();
  if (rawLines.length > 1 && isLinkLine(rawLines[rawLines.length - 1])) {
    trailingLink = rawLines.pop()!.trim().replace(/[。———]/g, '');
  }
  text = rawLines.join('\n').trim();

  // Fixed-point loop guarantees convergence even on nested/chained patterns ("说白说白了了", "并非X，而是Y", etc.)
  const applyCoreRules = (input: string): string => {
    let cur = input;
    for (let pass = 0; pass < 8; pass++) {
      const prev = cur;
      // 1. Periods & dashes first so contrast clauses can't hide behind them
      if (/——|—|--/.test(cur)) {
        cur = cur.replace(/\s*(?:——+|—+|--+)\s*/g, '，');
        fixedSet.add('清除全部破折号');
      }
      if (/。/.test(cur)) {
        cur = cur.replace(/。+(?=\s*(?:\n|$))/g, '').replace(/。+/g, '，');
        fixedSet.add('清除全部中文句号（段中转逗号、段尾留白）');
      }
      // 2. Contrast patterns (unified with CONTRAST_PATTERNS!)
      for (const cp of CONTRAST_PATTERNS) {
        cp.regex.lastIndex = 0;
        if (cp.regex.test(cur)) {
          cp.regex.lastIndex = 0;
          cur = cur.replace(cp.regex, '');
          fixedSet.add(`去除「${cp.label}」对比垫刀`);
        }
      }
      // 3. Blacklist filler words
      if (/值得深思/.test(cur)) {
        cur = cur.replace(/[，,\s]*(?:这一点|这件事|这套玩法|这个问题)?(?:不得不说|不可否认)?(?:真的|非常|太|极其|实在)?值得深思(?:了)?/g, '');
        fixedSet.add('剔除拉黑词「值得深思」及修饰套话');
      }
      for (const { word, regex } of BLACKLIST_REGEXES) {
        regex.lastIndex = 0;
        if (regex.test(cur)) {
          regex.lastIndex = 0;
          cur = cur.replace(regex, '');
          fixedSet.add(`剔除拉黑词「${word}」`);
        }
      }
      if (cur === prev) break;
    }
    return cur;
  };

  text = applyCoreRules(text);

  // Merge poetry-style fragmented lines (idempotent)
  if (options?.mergeFragmentedLines !== false) {
    const blocks = text.split(/\n\s*\n/).map(b => b.trim()).filter(Boolean);
    if (blocks.length === 1) {
      const lines = blocks[0].split('\n').map(l => l.trim()).filter(Boolean);
      const isStructured = lines.some(l => l.startsWith('#') || l.startsWith('- ') || /^\d+\./.test(l));
      if (!isStructured && lines.length >= 3) {
        const merged: string[] = [];
        let buf = '';
        for (const line of lines) {
          const cleanLine = line.replace(/[，,]+$/, '').trim();
          if (!cleanLine) continue;
          if (!buf) buf = cleanLine;
          else if (buf.length + cleanLine.length <= 95) buf = `${buf}${/[！？!?]$/.test(buf) ? '' : '，'}${cleanLine}`;
          else { merged.push(buf); buf = cleanLine; }
        }
        if (buf) merged.push(buf);
        if (merged.length < lines.length) {
          text = merged.join('\n\n');
          fixedSet.add(`合并碎行为 ${merged.length} 个饱满自然段`);
        }
      }
    } else if (blocks.length >= 4 && options?.platform === 'x') {
      const merged: string[] = [];
      let buf = '';
      for (const blk of blocks) {
        const oneLine = blk.replace(/\n+/g, '，').replace(/，+/g, '，').replace(/[，,]+$/, '').trim();
        if (!oneLine) continue;
        if (!buf) buf = oneLine;
        else if (buf.length + oneLine.length <= 105 && merged.length < 2) buf = `${buf}${/[！？!?]$/.test(buf) ? '' : '，'}${oneLine}`;
        else { merged.push(buf); buf = oneLine; }
      }
      if (buf) merged.push(buf);
      text = merged.join('\n\n');
      fixedSet.add(`整合短碎段落为 ${merged.length} 段连贯排版`);
    } else {
      text = blocks.map(blk => {
        const ls = blk.split('\n').map(l => l.trim()).filter(Boolean);
        if (ls.some(l => l.startsWith('#') || l.startsWith('- ') || l.startsWith('> ') || /^\d+\./.test(l))) return ls.join('\n');
        return ls.reduce((acc, cur, idx) => {
          const piece = idx < ls.length - 1 ? cur.replace(/[，,]+$/, '') : cur;
          if (!acc) return piece;
          return /[！？!?：:]$/.test(acc) ? `${acc}${piece}` : `${acc}，${piece}`;
        }, '');
      }).join('\n\n');
    }
    // Re-run core rules after line merging in case joining two lines formed a blacklist/contrast token
    text = applyCoreRules(text);
  }

  if (options?.wocaoLead && text && !/^(卧槽|我操)/.test(text)) {
    text = `卧槽！${text}`;
    fixedSet.add('注入【卧槽体】高能起手');
  }

  // Tame excessive exclamation marks
  const exclCount = (text.match(/[！!]/g) || []).length;
  if (exclCount > 2) {
    let seen = 0;
    text = text.replace(/[！!]+/g, () => (++seen <= 2 ? '！' : '，'));
    fixedSet.add('克制收敛多余感叹号');
  }

  // Final hygiene + final convergence pass
  text = applyCoreRules(
    text.split(/\n\s*\n/)
      .map(p => p.replace(/[，,]{2,}/g, '，').replace(/^[，,\s]+/, '').replace(/[，,。；;]+$/g, '').trim())
      .filter(Boolean)
      .join('\n\n')
  );

  // Strip any leftover leading/trailing commas created by the final convergence pass
  text = text
    .split(/\n\s*\n/)
    .map(p => p.replace(/[，,]{2,}/g, '，').replace(/^[，,\s]+/, '').replace(/[，,。；;]+$/g, '').trim())
    .filter(Boolean)
    .join('\n\n');

  if (trailingLink) {
    text = text ? `${text}\n\n${trailingLink}` : trailingLink;
  }

  return { cleaned: text, fixedItems: Array.from(fixedSet) };
}

export function getCopywritingRuleSummary() {
  const cwd = process.cwd();
  return {
    hasBlacklistRule: fs.existsSync(path.resolve(cwd, '.agents/rules/copywriting-tone-blacklist.md')),
    hasHumanizerSkill: fs.existsSync(path.resolve(cwd, '.agents/skills/humanizer-zh/SKILL.md')),
    hasZhuqueSkill: fs.existsSync(path.resolve(cwd, '.agents/skills/zhuque-detector/SKILL.md')),
    blacklistWords: BLACKLIST_WORDS,
  };
}
