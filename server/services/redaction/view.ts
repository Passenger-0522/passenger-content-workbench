import { fold } from './rules.js';

// Match a folded view while offsets always refer to the original UTF-16 string.
// In particular, never normalize the entire output or an unrelated Markdown line.
export interface View {
  text: string;
  start: (offset: number) => number;
  end: (offset: number) => number;
}

const entities: Record<string, string> = {
  amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', colon: ':', commat: '@', period: '.',
  nbsp: ' ', hyphen: '-', zerowidthspace: '', zwnj: '', zwj: '', tab: ' ',
};
const encodings = /\\u(?:\{[0-9a-f]{1,6}\}|[0-9a-f]{4})|\\x[0-9a-f]{2}|%[ef][0-9a-f](?:%[89ab][0-9a-f]){2,3}|%[cd][0-9a-f]%[89ab][0-9a-f]|%[0-9a-f]{2}|&(?:#(?:x[0-9a-f]{1,6}|\d{1,7})|[a-z]{2,16});/gi;
function decode(raw: string): string {
  const v = raw.toLowerCase();
  if (v[0] === '%') {
    try { return decodeURIComponent(v); } catch { return raw; }
  }
  if (v[0] === '&' && v[1] !== '#') return entities[v.slice(1, -1)] ?? raw;
  const cp = v.startsWith('&#') && v[2] !== 'x'
    ? Number(v.slice(2, -1))
    : parseInt(v.replace(/^(?:\\[ux]\{?|&#x)/, ''), 16);
  return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : raw;
}

const identity = (index: number) => index;
function transform(base: View, re: RegExp, replace: (s: string) => string): View {
  const src = base.text;
  const starts: number[] = [], ends: number[] = [], parts: string[] = [];
  let last = 0;
  for (const m of src.matchAll(re)) {
    const value = replace(m[0]);
    if (value === m[0]) continue;
    const end = m.index + m[0].length;
    parts.push(src.slice(last, m.index), value);
    for (let i = last; i < m.index; i++) { starts.push(i); ends.push(i + 1); }
    for (let i = 0; i < value.length; i++) { starts.push(m.index); ends.push(end); }
    last = end;
  }
  if (!last) return base;
  parts.push(src.slice(last));
  return {
    text: parts.join(''),
    start: i => base.start(i < starts.length ? starts[i] : last + i - starts.length),
    end: i => base.end(i > ends.length ? last + i - ends.length : (ends[i - 1] ?? 0)),
  };
}
export function jsonStringView(raw: string): View {
  // The lexer only calls this after JSON.parse has accepted the string.
  return transform({ text: raw, start: identity, end: identity }, /\\(?:u[0-9a-f]{4}|["\\/bfnrt])/gi,
    escape => JSON.parse('"' + escape + '"'));
}

export function normalizedView(raw: string): View {
  let view: View = { text: raw, start: identity, end: identity };
  for (let i = 0; i < 2 && /[%&\\]/.test(view.text); i++) {
    const decoded = transform(view, encodings, decode);
    if (decoded === view) break;
    view = decoded;
  }
  // Skip the common Han range. It is stable under compatibility normalization.
  return transform(view, /[^\x00-\x7f\u4e00-\u9fff]/gu, s =>
    s.normalize('NFKC').replace(/[\p{Cf}\u034f\ufe00-\ufe0f]/gu, '').replace(/[‐‑‒–—―−﹣]/g, '-'));
}
export function compactView(view: View): View {
  return transform(view, /[ \t_-]+/g, () => '');
}
export const compactKey = (s: string) => fold(s).replace(/[ \t_-]+/g, '');
// Attribute bytes still get checked on the source view. Never put the attributes
// back inside an anonymized span: they may themselves contain a key or an ID.
export const INLINE_TAG = /<\/?(?:b|i|em|strong|span|mark|wbr|small|u|code|sub|sup)(?=[\s/>])[^<>]{0,1024}>|<!--[^<>]{0,512}-->/gi;
export function safeInlineTags(raw: string) {
  return (raw.match(INLINE_TAG) || []).map(tag => {
    if (tag.startsWith('<!--')) return '';
    const name = tag.match(/^<\/?[a-z]+/i)?.[0];
    return name ? name + (tag.endsWith('/>') ? '/>' : '>') : '';
  }).join('');
}
export function visibleView(view: View): View {
  return transform(view, INLINE_TAG, () => '');
}
