import { fieldCategory, isAlias, maskedValue, type Match, type TableState } from './detect.js';
import { type Category, fold, PrivacyError } from './rules.js';
import { compactKey, normalizedView, visibleView, INLINE_TAG, jsonStringView } from './view.js';

type Detector = (line: string, table: TableState) => Match[];
type Row = { raw: string; offset: number; hits: Match[]; yaml: boolean };
const roles = /^(?:user|system|assistant|codex|gemini|ai|unknown|未知|未知作者|匿名|无|离线对话捕获|创作者对话输入)$/i;
const scalars = /"(?:[^"\\]|\\.)*"|[{}\[\],:]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/g;
const labelFor = (name: string) => fieldCategory(fold(name).trim());
function addScalar(row: Row, start: number, raw: string, category: Category, value: string, quote = false) {
  if (!raw || !value.trim() || maskedValue(value.trim(), category) || ((category === 'author' || category === 'sourceAuthor') && roles.test(value))) return;
  if (category === 'wage' && !/\d/.test(fold(value))) return;
  row.hits.push({ start, end: start + raw.length, category, rule: 'structured', key: compactKey(value), quote });
}

// A small position-preserving lexer supplements the line rules. It follows only
// JSON keys, containers and scalar boundaries, never executes code, and leaves
// punctuation, whitespace and non-sensitive escapes byte-for-byte intact.
function structuredFields(rows: Row[], detect: Detector, depth: number) {
  type Scope = { kind: string; inherited?: Category; field?: Category };
  const stack: Scope[] = [];
  const hasJson = rows.some(row => /"\s*:/.test(row.raw));
  let block: { indent: number; category: Category; scalar: boolean } | undefined;
  let inYaml = false;
  for (const row of rows) {
    const line = row.raw;
    const trimmed = line.trim();
    if (/^```/.test(trimmed) || trimmed === '---') {
      inYaml = trimmed === '---' ? !inYaml : /^```ya?ml/i.test(trimmed);
      stack.length = 0;
      block = undefined;
      continue;
    }
    row.yaml = inYaml || /^\s+[\w\p{Script=Han} -]+:\s+/u.test(line);
    if (trimmed && block) {
      const indent = line.length - line.trimStart().length;
      if (indent <= block.indent) block = undefined;
      else if (block.scalar || /^-\s+/.test(trimmed) || !/:\s/.test(trimmed)) {
        const raw = (block.scalar ? trimmed : trimmed.replace(/^-\s+/, '')).replace(/^(['"])(.*)\1$/, '$2');
        const quoted = raw !== trimmed.replace(/^-\s+/, '');
        addScalar(row, line.indexOf(raw, indent), raw, block.category, raw, !quoted && !block.scalar);
      }
    }
    const keyLine = line.match(/^(\s*)["']?([^:="'{}[\]\r\n]{1,48})["']?\s*[:=]\s*([|>][-+]?)?\s*$/);
    const category = keyLine && labelFor(keyLine[2]);
    if (category && !stack.length) block = { indent: keyLine[1].length, category, scalar: !!keyLine[3] };
    if (!hasJson || (!stack.length && !/[{\[]/.test(line))) continue;
    const embedded: { start: number; end: number; matches: Match[] }[] = [];
    const tokens = line.matchAll(scalars);
    let next = tokens.next();
    while (!next.done) {
      const item = next.value, raw = item[0], start = item.index;
      next = tokens.next();
      const scope = stack.at(-1);
      if (raw === '{' || raw === '[') {
        if (stack.length > 128) throw new PrivacyError('待复核数据嵌套过深。', 422);
        stack.push({ kind: raw, inherited: scope?.field || scope?.inherited });
        continue;
      }
      if (!scope) continue;
      if (raw === '}' || raw === ']') { stack.pop(); continue; }
      if (raw === ',') { scope.field = undefined; continue; }
      if (raw === ':' || /^(?:true|false|null)$/.test(raw)) continue;
      const quoted = raw.startsWith('"');
      let value: string;
      try { value = quoted ? JSON.parse(raw) : raw; } catch { continue; }
      if (quoted && scope.kind === '{' && next.value?.[0] === ':') {
        scope.field = labelFor(value);
        continue;
      }
      const field = scope.field || scope.inherited;
      if (!field && quoted && raw.includes('\\') && /["\r\n]/.test(value)) {
        if (depth >= 6) throw new PrivacyError('嵌套的 JSON 字符串过深，请拆分复核。', 422);
        const view = jsonStringView(raw.slice(1, -1));
        const terms: Entities = new Map();
        const inner = collectRows(view.text, view.text.split(/(\r\n|\r|\n)/), detect, terms, depth + 1);
        applyEntities(inner, terms);
        const mapped = inner.flatMap(r => r.hits.map(hit => ({
          ...hit,
          start: start + 1 + view.start(r.offset + hit.start),
          end: start + 1 + view.end(r.offset + hit.end),
          escapeDepth: (hit.escapeDepth || 0) + 1,
        })));
        embedded.push({ start: start + 1, end: start + raw.length - 1, matches: mapped });
      }
      if (!field) continue;
      addScalar(row, start + Number(quoted), quoted ? raw.slice(1, -1) : raw, field, value, !quoted);
    }
    if (embedded.length) {
      let i = 0;
      row.hits = row.hits.sort((a, b) => a.start - b.start).filter(hit => {
        while (i < embedded.length && embedded[i].end <= hit.start) i++;
        return i >= embedded.length || hit.start < embedded[i].start || hit.end > embedded[i].end;
      }).concat(embedded.flatMap(e => e.matches));
    }
    if (stack.length && !/^[\[{",\d\-}\]]/.test(trimmed) && !/[:,\[{]$/.test(trimmed)) stack.length = 0;
  }
}

// A wrapped identifier is one identity. Only its first span emits the alias.
// Continuations remain separate hits so every line and offset is reviewable.
function wrappedIdentifiers(text: string, rows: Row[]) {
  if (rows.length < 2 || !/[bBｂＢ%&\\]/.test(text)) return;
  const v = visibleView(normalizedView(text));
  let index = 0;
  const pattern = /(?<![a-z0-9])b[\s_-]*0(?:[\s_-]*[a-z0-9]){8}(?![a-z0-9])|(?<![a-z0-9])(?:Bearer|Basic)[ \t]*[\r\n]+[ \t]*([a-z0-9._~+/%=-]{1,}|\p{Script=Han}{2,32})/giu;
  for (const m of v.text.matchAll(pattern)) {
    if (!/[\n\r]/.test(m[0]) || /(?:\r\n|\r(?!\n)|\n)[ \t]*(?:\r\n|[\r\n])/.test(m[0])) continue;
    if (m[1] && (maskedValue(m[1], 'credential') || (m[1] === 'https' && v.text.startsWith('://redacted.invalid/', m.index + m[0].length)))) continue;
    const start = v.start(m.index + (m[1] ? m[0].lastIndexOf(m[1]) : 0));
    const end = v.end(m.index + m[0].length);
    const category = m[1] ? 'credential' : /竞品[\s:：]*$/.test(text.slice(Math.max(0, start - 12), start)) ? 'competitor' : 'asin';
    const key = compactKey(m[0].replace(/\s/g, ''));
    while (index + 1 < rows.length && rows[index + 1].offset <= start) index++;
    for (let k = index; k < rows.length && rows[k].offset < end; k++) {
      const row = rows[k];
      const a = Math.max(start - row.offset, 0), b = Math.min(end - row.offset, row.raw.length);
      if (b > a) row.hits.push({ start: a, end: b, key, category, rule: 'wrapped', continuation: k > index });
    }
  }
}

// Key blocks are not ordinary prose. Cover every occupied line, including
// the boundaries, without removing surrounding Markdown fences or line breaks.
function privateKeys(rows: Row[]) {
  let active = false;
  for (const row of rows) {
    const line = row.raw;
    if (active && /^\s*(?:\x60{3}|~{3})/.test(line)) { active = false; continue; }
    let start = active ? 0 : -1;
    const add = (end: number) => {
      if (end > start) row.hits.push({ start, end, category: 'credential', rule: 'private-key', key: 'private', continuation: active });
    };
    for (const m of line.matchAll(/-----(BEGIN|END) (?:[A-Z0-9]+ )*PRIVATE KEY-----/gi)) {
      if (m[1].toUpperCase() === 'BEGIN') {
        if (start < 0) start = m.index;
      } else if (start >= 0) {
        add(m.index + m[0].length);
        active = false;
        start = -1;
      }
    }
    if (start >= 0) add(line.length);
    active = start >= 0;
  }
}

const learnable = new Set<Category>(['author', 'sourceAuthor', 'credential', 'wechat', 'shipment', 'sku', 'store', 'brand', 'worker', 'supplier', 'client', 'factory', 'product', 'competitor']);
const declared = new Set(['table', 'field', 'structured', 'payee', 'company', 'owned-product', 'bearer', 'query-value']);
export type Entities = Map<string, Category>;
function learn(rows: Row[], entities: Entities) {
  for (const row of rows) {
    for (const hit of row.hits) {
      if (!learnable.has(hit.category) || !declared.has(hit.rule) || hit.end - hit.start > 128) continue;
      const key = fold(row.raw.slice(hit.start, hit.end).replace(INLINE_TAG, '')).trim();
      const identifier = hit.category === 'credential' || hit.category === 'wechat' || hit.category === 'shipment';
      if (identifier && (key.length < 6 || /^[\d .,+-]{1,7}$/.test(key))) continue;
      if (key.length < 2 || key.length > 96 || isAlias(key) || roles.test(key) ||
          /[\[\]{}"<>\r\n|:]/.test(key) || (!identifier && !/[\p{L}]/u.test(key)) || fieldCategory(key) ||
          /^[a-z]{1,3}$/i.test(key) || /^b[ _-]*0(?:[ _-]*[a-z0-9]){8}$/i.test(key) || 'xiaop'.includes(key)) continue;
      if (!entities.has(key) || hit.category === 'author') entities.set(key, hit.category);
      if (entities.size > 2048) throw new PrivacyError('单次复核实体过多，请分段处理。', 413);
    }
  }
}

export function collectRows(text: string, parts: string[], detect: Detector, entities: Entities, depth = 0): Row[] {
  const rows: Row[] = [];
  let offset = 0;
  const table: TableState = {};
  for (let i = 0; i < parts.length; i += 2) {
    const raw = parts[i];
    rows.push({ raw, offset, hits: detect(raw, table), yaml: false });
    offset += raw.length + (parts[i + 1]?.length || 0);
  }
  structuredFields(rows, detect, depth);
  if (/-----BEGIN /i.test(text)) privateKeys(rows);
  wrappedIdentifiers(text, rows);
  learn(rows, entities);
  return rows;
}

export function applyEntities(rows: Row[], entities: Entities) {
  if (!entities.size) return;
  const pattern = new RegExp([...entities.keys()].sort((a, b) => b.length - a.length)
    .map(s => s.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&')).join('|'), 'giu');
  for (const row of rows) {
    const v = visibleView(normalizedView(row.raw));
    for (const m of v.text.matchAll(pattern)) {
      const category = entities.get(fold(m[0]));
      if (!category) continue;
      const a = m.index, b = a + m[0].length;
      if ((/[a-z0-9]/i.test(m[0][0]) && /[a-z0-9]/i.test(v.text[a - 1] || '')) ||
          (/[a-z0-9]/i.test(m[0].at(-1)!) && /[a-z0-9]/i.test(v.text[b] || ''))) continue;
      const prefix = v.text.slice(Math.max(0, a - 40), a);
      const left = prefix.lastIndexOf('[');
      if (left > prefix.lastIndexOf(']')) {
        const end = v.text.slice(b, b + 40).indexOf(']');
        if (end !== -1 && isAlias(prefix.slice(left) + v.text.slice(a, b + end + 1))) continue;
      }
      if (/^"\s*:/.test(v.text.slice(b, b + 10)) && v.text[a - 1] === '"') continue;
      row.hits.push({ start: v.start(a), end: v.end(b), category, rule: 'repeat', key: compactKey(m[0]) });
    }
  }
}
