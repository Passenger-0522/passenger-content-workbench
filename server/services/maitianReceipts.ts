import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { getDataDir } from '../db.js';
import { PrivacyError } from './redaction-gateway.js';
import { directChannels, receiptLabels, type Channel, type PublicationReceipt } from '../../src/maitian.js';

export type ReleaseRow = PublicationReceipt & {
  id: Channel; identity: string; draft: string; job: string; bundle: string;
};
const urls = {
  bilibili: /^https:\/\/www\.bilibili\.com\/video\/BV[a-zA-Z0-9]{10}\/?$/,
  xhs: /^https:\/\/www\.xiaohongshu\.com\/explore\/[a-f0-9]{24}$/,
  douyin: /^https:\/\/www\.douyin\.com\/video\/[0-9]{15,25}$/,
  channels: /^https:\/\/weixin\.qq\.com\/sph\/[a-zA-Z0-9_-]{4,100}$/,
  x: /^https:\/\/x\.com\/[a-zA-Z0-9_]{1,15}\/status\/\d{10,25}$/,
};
// Store only an article permalink. Drop audience tracking, never retain
// a temporary editor, ticket, preview or authenticated management URL.
export function publicWechatLink(value:unknown) {
  if(typeof value!=='string'||value.length>3000||!/^(?:http|https):\/\/mp\.weixin\.qq\.com\/s(?:\?|\/)/.test(value))return;
  try {
    const u=new URL(value.replace(/&amp;/g,'&'));
    if (u.hostname!=='mp.weixin.qq.com'||u.port||u.username||u.password||/[\\\s]/.test(value)||
        Array.from(u.searchParams.keys()).some(k=>/^(?:tempkey|preview|ticket|pass_ticket|token|authkey|access_token|key|uin|appmsgid)$/i.test(k)))return;
    const base='https://mp.weixin.qq.com';
    if(/^\/s\/[A-Za-z0-9_-]{10,96}$/.test(u.pathname))return base+u.pathname;
    if(u.pathname!=='/s')return;
    const query=new URLSearchParams();
    for(const [key,valid]of Object.entries({__biz:/^[\w-]{6,120}={0,2}$/,mid:/^[0-9]{1,24}$/,idx:/^[1-9][0-9]?$/,sn:/^[0-9a-fA-F]{16,64}$/})){
      const vals=u.searchParams.getAll(key);
      if(vals.length!==1||!valid.test(vals[0]))return;
      query.append(key,vals[0]);
    }
    return base+'/s?'+query.toString();
  }catch{return;}
}
export const validWorkUrl = (id: string, url: unknown) =>
  typeof url === 'string' && (id==='gzh'?publicWechatLink(url)===url:Boolean(urls[id]?.test(url)));
function invalid(): never {
  throw new PrivacyError('发布回执不完整或写入失败，已阻止再次提交。', 409);
}
const hex = (v: string) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const root = () => path.join(getDataDir(), 'maitian-releases');
export function hasReleaseHistory() { return fs.existsSync(root()); }
function filename(id: Channel, key: string) {
  if (!directChannels.includes(id) || !hex(key)) invalid();
  const dir = root();
  fs.mkdirSync(dir, { recursive:true, mode:0o700 });
  if (!fs.lstatSync(dir).isDirectory()) invalid();
  return path.join(dir, id + '-' + key + '.json');
}
export function draftKey(p: any) {
  return createHash('sha256').update(JSON.stringify([p.title || p.shortTitle, p.body ?? p.desc ?? p.text, p.tags || p.topics || []])).digest('hex');
}
function checked(row: ReleaseRow, id: Channel, key: string) {
  if (!row || row.id !== id || row.identity !== key || !hex(row.draft) || !Object.hasOwn(receiptLabels,row.status) ||
    !Number.isFinite(Date.parse(row.at)) || (row.checkedAt && !Number.isFinite(Date.parse(row.checkedAt))) ||
    !row.job || typeof row.job !== 'string' || !row.bundle || path.basename(row.bundle) !== row.bundle ||
    (row.url != null && !validWorkUrl(id,row.url)) || (row.status === 'published' && !row.url && id !== 'channels')) invalid();
  return row;
}
export function readReceipt(id: Channel, key: string): ReleaseRow | undefined {
  const file = filename(id, key);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096) invalid();
  try { return checked(JSON.parse(fs.readFileSync(file,'utf8')), id, key); }
  catch { invalid(); }
}
export function publicReceipt(row: ReleaseRow): PublicationReceipt {
  const { status, at, checkedAt, url, ai, evidence } = row;
  return { status, at, checkedAt, url, ai, evidence };
}

// Only one caller may reserve a given cut on a given platform. A crash
// after creating the reservation (even before the click) means verify-only.
function save(row: ReleaseRow, fresh: boolean) {
  const file = filename(row.id,row.identity);
  checked(row,row.id,row.identity);
  const dest = fresh ? file : file + '.' + randomUUID();
  try {
    const fd = fs.openSync(dest,'wx',0o600);
    try { fs.writeFileSync(fd,JSON.stringify(row)); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    if (!fresh) fs.renameSync(dest,file);
    const dir = fs.openSync(root(),'r');
    try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
    return row;
  } catch { invalid(); }
}
export function reserveReceipt(meta: Pick<ReleaseRow,'id'|'identity'|'draft'|'job'|'bundle'|'ai'>) {
  if (meta.id==='xhs') throw new PrivacyError('小红书只能由本人手动发布。',403);
  return save({ ...meta, status:'reserved', at:new Date().toISOString() }, true);
}
// The only new XHS receipt comes from a later read of the creator's
// work list, after the human has submitted. No pre-click reservation.
export function recordManualResult(meta:Pick<ReleaseRow,'identity'|'draft'|'job'|'bundle'|'ai'>,
  outcome:Pick<PublicationReceipt,'status'|'url'>) {
  const {status,url}=outcome;
  if (!['review','published','rejected'].includes(status) || !validWorkUrl('xhs',url)) invalid();
  const now=new Date().toISOString();
  return save({...meta,id:'xhs',status,url,at:now,checkedAt:now,evidence:'manager'},true);
}
export function importReceipt(row: ReleaseRow) {
  if (!row.url || !row.checkedAt || !['review','published'].includes(row.status)) invalid();
  const old = readReceipt(row.id,row.identity);
  if (old) {
    if (old.url !== row.url || old.draft !== row.draft) invalid();
    return old;
  }
  return save({ ...row, evidence: 'history' }, true);
}
export function recordOutcome(id: Channel, key: string, draft: string, outcome: {status: PublicationReceipt['status']; url?: string}) {
  const prev = readReceipt(id, key);
  if (!prev || prev.draft !== draft) invalid();
  const { status,url } = outcome;
  if (!['submitted','review','published','rejected','uncertain'].includes(status) ||
      (url !== undefined && !validWorkUrl(id,url)) || (prev.url && url && prev.url.replace(/\/$/,'') !== url.replace(/\/$/,''))) invalid();
  if (['uncertain','submitted'].includes(status) &&
      (['published','review','rejected'].includes(prev.status) || (status === 'uncertain' && prev.status === 'submitted'))) return prev;
  // A manager can place a published item back into moderation. A newer
  // explicit review result wins over the earlier positive receipt.
  const evidence = status === 'submitted' ? 'platform' : status === 'uncertain' ? prev.evidence : 'manager';
  return save({ ...prev, status, evidence, ...((url || prev.url) ? {url:url || prev.url} : {}), checkedAt: new Date().toISOString() },false);
}

export function preferredOwner(id:Channel) {
  const file=path.join(root(),'owners.json');
  const st=fs.lstatSync(file,{throwIfNoEntry:false});
  if (!st) return;
  if (!st.isFile() || st.nlink!==1 || st.size>4096) invalid();
  const owners=JSON.parse(fs.readFileSync(file,'utf8'));
  if (!Object.hasOwn(owners,id)) return;
  const name=owners[id];
  if (typeof name!=='string'||!name.trim()||name.length>96||/[\r\n]/.test(name)) invalid();
  return name;
}

// Local history is independent of the small rolling progress window.
// Expose only public links and times for the selected bundle.
export function bundleReceipts(bundle:string) {
  if (!hasReleaseHistory()) return [];
  if (!fs.lstatSync(root()).isDirectory()) invalid();
  const out: Array<PublicationReceipt & {id:Channel}> = [];
  for (const file of fs.readdirSync(root())) {
    const m=/^(bilibili|douyin|channels|xhs|x|gzh)-([a-f0-9]{64})\.json$/.exec(file);
    if (!m) continue;
    const row=readReceipt(m[1] as Channel,m[2]);
    if (row?.bundle===bundle) out.push({id:row.id,...publicReceipt(row)});
  }
  return out.sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
}
