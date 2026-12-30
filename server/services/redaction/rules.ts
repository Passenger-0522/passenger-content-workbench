import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';

export const LABELS = {
  author: '作者姓名', sourceAuthor: '来源作者', asin: '自有 ASIN', competitor: '竞品', sku: 'SKU / 款号',
  shipment: '货件与报关', store: '店铺', brand: '品牌', product: '自有商品',
  factory: '工厂', client: '客户', supplier: '供应商', worker: '员工姓名',
  wage: '工资与工价', internal: '内部地址', phone: '电话', email: '邮箱',
  wechat: '微信号', credential: '访问凭据', custom: '自定义词', notice: '内部标记',
} as const;
export type Category = keyof typeof LABELS;
export const DICTIONARIES = {
  names: 'author', stores: 'store', brands: 'brand', products: 'product', competitors: 'competitor',
  skus: 'sku', factories: 'factory', customers: 'client', suppliers: 'supplier',
  workers: 'worker', domains: 'internal', terms: 'custom',
} as const satisfies Record<string, Category>;
export type Group = keyof typeof DICTIONARIES;
export type LocalRules = Partial<Record<Group, string[]>>;

export class PrivacyError extends Error {
  constructor(message: string, public statusCode = 400, public code = 'REDACTION_ERROR') { super(message); }
}

export const fold = (s: string) => s.normalize('NFKC').replace(/[\p{Cf}\u034f\ufe00-\ufe0f]/gu, '')
  .replace(/[‐‑‒–—―−﹣]/g, '-').toLowerCase();

const rulesPath = () => process.env.WORKBENCH_REDACTION_RULES
  ? path.resolve(process.env.WORKBENCH_REDACTION_RULES)
  : fileURLToPath(new URL('../../../config/redaction-rules.local.json', import.meta.url));
const badConfig = () => new PrivacyError('本地脱敏词典无效或不可读，已暂停输出。请检查规则文件。', 503);
const badWord = () => new PrivacyError('每个词需为 2–96 个字符，不能含换行、占位符或结构分隔符。');
const isGroup = (v: unknown): v is Group => typeof v === 'string' && Object.hasOwn(DICTIONARIES, v);

export function validateRules(input: unknown): LocalRules {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw badConfig();
  const out: LocalRules = {};
  let total = 0;
  for (const [group, list] of Object.entries(input)) {
    if (!isGroup(group) || !Array.isArray(list) || (total += list.length) > 1000) throw badConfig();
    const unique = new Set<string>();
    out[group] = list.map(word => {
      if (typeof word !== 'string' || word.length > 96) throw badWord();
      const key = fold(word).trim().replace(/[ \t_-]+/g, '');
      if (key.length < 2 || !/[\p{L}\p{N}]/u.test(key) || /[\p{Cc}\[\]{}<>"|]/u.test(key) ||
          'xiaop'.includes(key) || 'redacted.invalid'.includes(key) || unique.has(key)) throw badWord();
      unique.add(key);
      return word.trim();
    });
  }
  return out;
}

// Resolve on demand so edits apply immediately. A missing optional file is the only
// reason to fall back to built-ins. A corrupt file must never disable the gate.
export function readRules(file = rulesPath()): LocalRules {
  try {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return {};
    if (!stat.isFile() || stat.size > 512 * 1024) throw badConfig();
    return validateRules(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch { throw badConfig(); }
}

const versionOf = (rules: LocalRules) => createHash('sha256').update(JSON.stringify(rules)).digest('hex');
export function rulesSummary(rules = readRules()) {
  return {
    version: versionOf(rules), labels: LABELS, groups: DICTIONARIES, pseudonym: 'xiaop',
    entries: (Object.keys(rules) as Group[]).flatMap(group => rules[group]!.map((word, index) => ({
      group, index, hint: word.length > 3 ? [...word][0] + '•••' : '••', length: [...word].length,
    }))),
  };
}

export function editRules(change: { action: 'add' | 'remove'; version: string; group: Group; word?: string; index?: number }) {
  if (!isGroup(change?.group)) throw new PrivacyError('无效的脱敏类别');
  const file = rulesPath();
  const dir = path.dirname(file);
  const tmp = file + '.' + randomUUID();
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (fs.lstatSync(dir).isSymbolicLink()) throw badConfig();
    const rules = readRules();
    if (versionOf(rules) !== change.version) throw new PrivacyError('本地词典已更新，请刷新后再操作。', 409);
    const list = rules[change.group] ||= [];
    if (change.action === 'add' && typeof change.word === 'string') {
      if (list.some(item => fold(item) === fold(change.word!.trim()))) throw new PrivacyError('该词已在词典中。', 409);
      list.push(change.word);
    } else if (change.action === 'remove' && Number.isInteger(change.index) && change.index! >= 0 && change.index! < list.length) {
      list.splice(change.index!, 1);
    } else throw new PrivacyError('无效的词典操作');
    const validated = validateRules(rules);
    fs.writeFileSync(tmp, JSON.stringify(validated, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
    return rulesSummary(validated);
  } catch (error) {
    if (error instanceof PrivacyError) throw error;
    throw badConfig();
  } finally {
    try { fs.unlinkSync(tmp); } catch {}
  }
}
