import { createDetector, fieldCategory, isAlias, maskedValue, type Match } from './redaction/detect.js';
import { collectRows, applyEntities, type Entities } from './redaction/document.js';
import { PrivacyError, readRules, validateRules, type Category, type LocalRules } from './redaction/rules.js';
import { compactKey, safeInlineTags } from './redaction/view.js';

export type RiskLevel = 'PASS' | 'WARN' | 'BLOCK';
export type Counts = Partial<Record<Category, number>>;
export interface RedactionHit {
  start: number; end: number; line: number; column: number;
  category: Category; rule: string; level: RiskLevel; original: string; replacement: string;
}
export interface RedactionReport {
  level: RiskLevel;
  counts: Counts;
  redactedText: string;
  hits: RedactionHit[];
  diff: { line: number; before: string; after: string }[];
}
export type { Category, LocalRules };
export { readRules, rulesSummary, editRules, PrivacyError } from './redaction/rules.js';

const constant: Partial<Record<Category, string>> = {
  author: 'xiaop', sourceAuthor: '[来源作者已脱敏]', shipment: '[货件号已脱敏]', wage: '[工资已脱敏]', internal: '[内部地址已脱敏]',
  phone: '[手机号已脱敏]', email: '[邮箱已脱敏]', wechat: '[微信号已脱敏]',
  credential: '[凭据已脱敏]', notice: '[内部标记已脱敏]',
};
const groups: Partial<Record<Category, string>> = {
  asin: '自有单品', product: '自有单品', competitor: '竞品', sku: '商品编码',
  store: '店铺', brand: '品牌', client: '客户', supplier: '供应商',
  worker: '员工', factory: '工厂', custom: '敏感词',
};
function suffix(i: number, alphabet: string) {
  let name = '';
  do {
    name = alphabet[i % alphabet.length] + name;
    i = Math.floor(i / alphabet.length) - 1;
  } while (i >= 0);
  return name;
}

function priority(m: Match) {
  if (m.category === 'credential') return 10;
  if (m.category === 'internal') return 9;
  if (m.rule === 'wrapped') return 8;
  if (m.rule === 'dictionary') return 8;
  if (m.rule === 'repeat') return 2;
  if (m.category === 'competitor') return 7;
  if (m.rule === 'asin' || m.rule === 'sku-prefix') return 6;
  if (m.rule === 'field' || m.rule === 'table') return 4;
  return m.category === 'notice' ? 1 : 5;
}

// Overlapping detections cover the union. Dropping the shorter span outright can
// leave the tail of a credential or a compound product name visible.
function resolve(matches: Match[], raw: string) {
  const result: Match[] = [];
  for (const m of matches.sort((a, b) => a.start - b.start || b.end - a.end || priority(b) - priority(a))) {
    const prev = result.at(-1);
    if (!prev || m.start >= prev.end) { result.push({ ...m }); continue; }
    const start = prev.start, end = Math.max(prev.end, m.end);
    const winner = priority(m) > priority(prev) ? m : prev;
    result[result.length - 1] = {
      ...winner, start, end, quote: prev.quote || m.quote,
      key: winner.start === start && winner.end === end ? winner.key : compactKey(raw.slice(start, end)),
    };
  }
  return result;
}

class Aliases {
  used = new Set<string>();
  private byKey = new Map<string, string>();
  private indices = new Map<string, number>();
  reserve(text: string) {
    for (const m of text.matchAll(/\[[^\]\n]{2,24}\]/g)) if (isAlias(m[0])) this.used.add(m[0]);
  }
  get(category: Category, key: string) {
    if (constant[category]) return constant[category]!;
    const label = groups[category]!;
    const identity = (/^b0[a-z0-9]{8}$/i.test(key) ? 'asin' : label) + ':' + key;
    const existing = this.byKey.get(identity);
    if (existing) return existing;
    const alphabet = ['client', 'supplier', 'worker', 'factory'].includes(category)
      ? '甲乙丙丁戊己庚辛壬癸' : 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    let i = this.indices.get(label) || 0;
    let alias: string;
    do { alias = '[' + label + suffix(i++, alphabet) + ']'; } while (this.used.has(alias));
    this.indices.set(label, i);
    this.byKey.set(identity, alias);
    this.used.add(alias);
    return alias;
  }
}

function replacement(m: Match, raw: string, aliases: Aliases) {
  const original = raw.slice(m.start, m.end);
  if (m.continuation) return '';
  let value = aliases.get(m.category, m.key);
  if (/^(?:https?:\/\/|obsidian:\/\/|file:\/\/)/i.test(original)) value = 'https://redacted.invalid/';
  // Keep URL destinations syntactically safe and avoid sending a sensitive link
  // to the original endpoint when the host itself matched a private dictionary.
  else if (/https?:\/\/$/i.test(raw.slice(Math.max(0, m.start - 8), m.start)) && m.category === 'internal') value = 'redacted.invalid';
  else if (m.url) value = encodeURIComponent(value);
  else if (m.quote) value = JSON.stringify(value);
  else if (original.includes('<')) value += safeInlineTags(original);
  for (let depth = m.escapeDepth || 0; depth; depth--) value = JSON.stringify(value).slice(1, -1);
  return value;
}

function levelOf(counts: Counts): RiskLevel {
  return Object.keys(counts).some(k => k !== 'notice') ? 'BLOCK' : counts.notice ? 'WARN' : 'PASS';
}

export function createRedactor(local?: LocalRules) {
  const rules = local ? validateRules(local) : readRules();
  const detect = createDetector(rules);
  const aliases = new Aliases();
  const shared: Entities = new Map();
  function prime(text: string) {
    collectRows(text, text.split(/(\r\n|\r|\n)/), detect, shared);
  }

  function scan(text: string): RedactionReport {
    if (typeof text !== 'string') throw new PrivacyError('需要提供待扫描文本。');
    aliases.reserve(text);
    const parts = text.split(/(\r\n|\r|\n)/);
    const entities = new Map(shared);
    const rows = collectRows(text, parts, detect, entities);
    applyEntities(rows, entities);
    const counts: Counts = {}, hits: RedactionHit[] = [], diff: RedactionReport['diff'] = [];
    for (let i = 0; i < parts.length; i += 2) {
      const { raw, offset, hits: candidates, yaml } = rows[i / 2];
      const line = i / 2 + 1;
      const matches = resolve(candidates, raw);
      if (matches.length) {
        const urls = raw.matchAll(/(?:https?:\/\/|mailto:|www\.)[^\s<>"'\x60|)\]]+/gi);
        let url = urls.next().value;
        let cursor = 0;
        const chunks: string[] = [];
        for (const m of matches) {
          while (url && url.index + url[0].length <= m.start) url = urls.next().value;
          m.url = Boolean(url && url.index < m.start);
          const original = raw.slice(m.start, m.end);
          if (/^\d+$/.test(original) && /[[:,]\s*$/.test(raw.slice(Math.max(0, m.start - 64), m.start)) &&
              /^\s*(?:[,}\]]|$)/.test(raw.slice(m.end, m.end + 64))) m.quote = true;
          if (yaml && !m.url && /^\s*(?:-\s+)?[\w\p{Script=Han} -]+:\s*$/u.test(raw.slice(0, m.start))
            && /^\s*(?:#.*)?$/.test(raw.slice(m.end))) m.quote = true;
          if (yaml && !m.url && /^\s*[\w\p{Script=Han} -]+:\s*\[/u.test(raw) &&
              /[,\[]\s*$/.test(raw.slice(Math.max(0, m.start - 96), m.start)) &&
              /^\s*[,\]]/.test(raw.slice(m.end))) m.quote = true;
          const to = replacement(m, raw, aliases);
          if (to === original) continue;
          chunks.push(raw.slice(cursor, m.start), to);
          cursor = m.end;
          counts[m.category] = (counts[m.category] || 0) + 1;
          hits.push({
            category: m.category, rule: m.rule, level: m.category === 'notice' ? 'WARN' : 'BLOCK',
            start: offset + m.start, end: offset + m.end, line, column: m.start + 1, original, replacement: to,
          });
        }
        if (cursor) {
          chunks.push(raw.slice(cursor));
          parts[i] = chunks.join('');
          diff.push({ line, before: raw, after: parts[i] });
        }
      }
    }
    return { level: levelOf(counts), counts, redactedText: hits.length ? parts.join('') : text, hits, diff };
  }
  return { scan, prime, reserve: (s: string) => aliases.reserve(s) };
}

export function scanRedaction(text: string, rules?: LocalRules): RedactionReport {
  return createRedactor(rules).scan(text);
}

export function anonymizeText(text: string, rules?: LocalRules): string {
  return scanRedaction(text, rules).redactedText;
}

// One alias namespace for titles, source URLs, tags, body, thread posts, and
// arbitrary nested JSON. No serialization of a multi-line body before scanning.
export function redactPayload<T>(input: T, local?: LocalRules): { value: T; level: RiskLevel; counts: Counts } {
  const redactor = createRedactor(local);
  const counts: Counts = {};
  const scan = (s: string) => {
    const report = redactor.scan(s);
    for (const [k, count] of Object.entries(report.counts)) counts[k] = (counts[k] || 0) + count;
    return report.redactedText;
  };
  function walk(value: any, label = '', depth = 0): any {
    if (depth > 80) throw new PrivacyError('待导出数据嵌套过深，已停止输出。', 422);
    if (Array.isArray(value)) return value.map(item => walk(item, label, depth + 1));
    if (value && typeof value === 'object') {
      const entries = Object.entries(value).map(([k, v]) => [scan(k), walk(v, k, depth + 1)]);
      if (new Set(entries.map(pair => pair[0])).size !== entries.length) throw new PrivacyError('脱敏后的字段名冲突，请人工核对。', 422);
      return Object.fromEntries(entries);
    }
    if (typeof value !== 'string' && typeof value !== 'number') return value;
    const field = fieldCategory(label);
    if (field && value !== '' && !maskedValue(String(value), field)) {
      const wrapped = JSON.stringify({ [label]: value });
      try {
        const v = JSON.parse(scan(wrapped))[label];
        if (v === undefined) throw new Error();
        value = v;
      } catch { throw new PrivacyError('结构化字段无法安全转换，请人工核对。', 422); }
    }
    if (typeof value === 'number') {
      const checked = scan(String(value));
      return checked === String(value) ? value : checked;
    }
    return typeof value === 'string' ? scan(value) : value;
  }
  if (input && typeof input === 'object') {
    // Learn explicit declarations before the first title/tag is emitted. Do
    // not keep this document-scoped vocabulary in any persistent dictionary.
    const values: string[] = [];
    const gather = (obj: any, label = '', depth = 0) => {
      if (depth > 80) throw new PrivacyError('待导出数据嵌套过深，已停止输出。', 422);
      if (typeof obj === 'string') {
        redactor.reserve(obj);
        if (fieldCategory(label)) values.push(JSON.stringify({ [label]: obj }));
        else values.push(obj);
      } else if (Array.isArray(obj)) obj.forEach(v => gather(v, label, depth + 1));
      else if (obj && typeof obj === 'object') for (const [k, v] of Object.entries(obj)) gather(v, k, depth + 1);
    };
    gather(input);
    if (values.length > 1) redactor.prime(values.join('\n\n'));
  }
  const value = walk(input);
  return { value, counts, level: levelOf(counts) };
}

// Never release an intermediate result. Rules can interact, e.g. a formatter
// can assemble a new sensitive value. Treat a failed postcondition as a block.
export function safePayload<T>(input: T, rules = readRules()) {
  const result = redactPayload(input, rules);
  if (result.level !== 'PASS' && redactPayload(result.value, rules).level !== 'PASS') {
    throw new PrivacyError('脱敏后复扫仍有风险，已停止输出，请检查原文或词典。', 422, 'REDACTION_RESIDUAL');
  }
  return result;
}
