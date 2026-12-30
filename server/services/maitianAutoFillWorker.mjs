/**
 * The workbench runs the installed extension's adapters in its own CDP
 * profile. Each platform has a complete, independently progressing pipeline.
 * Only an explicit publish batch with a durable parent reservation may submit.
 */
import fs from 'node:fs';
import path from 'node:path';
import { evaluate, send, detach, sleep, guardEditor, click } from '../../extensions/maitian-publisher/lib/cdp.js';
import { bjTime } from '../../extensions/maitian-publisher/lib/platforms/common.js';
import { uploadProbe } from '../../extensions/maitian-publisher/lib/platforms/upload-status.js';
import bilibili from '../../extensions/maitian-publisher/lib/platforms/bilibili.js';
import xhs from '../../extensions/maitian-publisher/lib/platforms/xhs.js';
import douyin from '../../extensions/maitian-publisher/lib/platforms/douyin.js';
import channels from '../../extensions/maitian-publisher/lib/platforms/channels.js';
import youtube from '../../extensions/maitian-publisher/lib/platforms/youtube.js';
import x from '../../extensions/maitian-publisher/lib/platforms/x.js';
import gzh from '../../extensions/maitian-publisher/lib/platforms/gzh.js';
import { handleReply, beforeUpload, prepareManualPost, publish, verifyRelease } from './maitianPublish.mjs';
import { acceptsPage } from './maitianOrigins.mjs';

const PORT = Number(process.env.CDP_PORT || 9333);
const BASE = `http://127.0.0.1:${PORT}`;
const adapters = { bilibili, xhs, douyin, channels, youtube, x, gzh };
const loginUrl = /\/login(?:[/?#]|$)|passport\.|signin|accounts\.google\.com|sso\.douyin\.com|\/i\/flow\/login/i;
const loginWall = `(()=>{
 const sr=document.querySelector('wujie-app')?.shadowRoot;
 const txt=(document.body?.innerText||'')+' '+(sr?[...sr.children].map(e=>e.innerText||'').join(' '):'');
 return /扫码登录|微信扫码|请使用微信扫描|扫描二维码登录|验证码登录|密码登录|请先登录|手机扫码登录|短信登录|请完成安全验证|请完成验证/.test(txt)
   && !/发表视频|发布笔记|发布视频|新的创作/.test(txt)
})()`;

const emit = payload => {
  if (process.send) { if (process.connected) process.send(payload, err => { if (err) process.exit(1); }); }
  else process.stdout.write(JSON.stringify(payload) + '\n');
};
const terminate = () => process.exit(0);
process.once('SIGTERM', terminate);
process.once('SIGINT', terminate);
process.once('disconnect', terminate);
let pendingList;
function pages() {
  if (!pendingList) {
    pendingList = fetch(BASE + '/json/list', { redirect: 'error', signal: AbortSignal.timeout(3500) })
      .then(r => r.json()).then(all => all.filter(t => t.type === 'page'))
      .finally(() => { pendingList = undefined; });
  }
  return pendingList;
}

// Background creation avoids stealing keyboard focus while the user is
// typing in another app. No GET retry on ambiguous network timeouts.
async function openTab(url) {
  const r = await fetch(BASE + '/json/version', { redirect: 'error', signal: AbortSignal.timeout(3500) });
  const endpoint = new URL((await r.json()).webSocketDebuggerUrl);
  if (endpoint.protocol !== 'ws:' || !['localhost', '127.0.0.1'].includes(endpoint.hostname) ||
      endpoint.port !== String(PORT) || !endpoint.pathname.startsWith('/devtools/browser/')) throw new Error('专用浏览器连接无效');
  const ws = new WebSocket(endpoint);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(), 6000);
    let ended = false;
    function finish(id) {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      ws.close();
      if (id) resolve(id);
      else reject(new Error('专用浏览器没有返回新页面，请核对窗口'));
    }
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Target.createTarget', params: { url, background: true } }));
    ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id === 1) finish(m.result?.targetId); };
    ws.onerror = ws.onclose = () => finish();
  });
}

// Only real foreground controls share a lock. Neither page loading, QR,
// upload progress, nor another platform's error can hold up this queue.
let focusQueue = Promise.resolve();
function focused(tabId, fn) {
  const task = focusQueue.then(async () => {
    await send(tabId, 'Page.bringToFront');
    await sleep(90);
    return fn();
  });
  focusQueue = task.catch(() => {});
  return task;
}

function trackerFor(seed) {
  const started = Date.now();
  const state = {
    ...seed, name: adapters[seed.id].name, tabId: seed.tabId || null, status: '准备中', logs: [], attention: [],
    completedCovers: seed.completedCovers || [],
  };
  function update(fields) {
    Object.assign(state, fields, { elapsedMs: Date.now() - started });
    emit({ type: 'state', state });
  }
  function write(kind, msg, fields = {}) {
    // Keep the ledger and UI free of debugging URLs, private paths and stacks.
    const text = String(msg).split('\n')[0].replace(/(?:https?:\/\/|file:\/\/|\/Users\/)\S+/gi, '[地址]').slice(0, 160);
    state.logs = [...state.logs.slice(-11), { kind, msg: text, ts: Date.now() }];
    update(fields);
  }
  return { state, update,
    log: msg => write('ok', msg), note: msg => write('info', msg),
    review: msg => { if (!state.attention.includes(msg)) { state.attention.push(msg); write('info', msg); } },
    error: (status, msg) => write('err', msg, { status, progress: '' }),
  };
}

function fault(status, message) { return Object.assign(new Error(message), { status }); }

async function preflight(tr, ad) {
  const st = tr.state, id = st.id;
  tr.update({ status: st.sent ? '找回原页' : '检查登录', stage: 'login' });
  let tabId = st.tabId;
  if (tabId) {
    const tab = (await pages()).find(t => t.id === tabId);
    if (!tab || !acceptsPage(id, tab.url, !st.sent)) {
      if (st.sent) throw fault('需核对', '原上传页面已关闭或已离开编辑器，未重传视频');
      tabId = null;
    }
  }
  // A signed-in official-account home can retain its session when opening
  // the public login root would ask for another QR scan. Never adopt an
  // existing article editor. Use only a unique home and its native entry.
  if (!tabId && id === 'gzh') {
    const homes = (await pages()).filter(p => acceptsPage(id, p.url) && new URL(p.url).pathname === '/cgi-bin/home');
    if (homes.length === 1) {
      const candidate = homes[0].id;
      guardEditor(candidate, url => acceptsPage(id, url));
      const ready = await evaluate(candidate, `!(${ad.loginWall}) && !!(${ad.entry}) && !(${ad.ready})`).catch(() => false);
      if (ready) { tabId = candidate; tr.note('复用已登录的公众号首页'); }
      else await detach(candidate);
    }
  }
  if (!tabId) tabId = await openTab(ad.url);
  tr.update({ tabId });
  let deadline = Date.now() + 55000;
  const began = Date.now();
  let wallSince = 0, prompted = false, returned = false, nudged = false, entered = 0, disconnected = 0;
  let previousTabs;
  while (Date.now() < deadline) {
    const open = await pages().catch(() => null);
    if (!open) {
      if (++disconnected >= 3) throw fault('连接中断', '专用浏览器未响应，请检查浏览器连接');
      await sleep(500); continue;
    }
    disconnected = 0;
    if (entered && id === 'gzh') {
      const editor = open.find(p => !previousTabs.has(p.id) && p.openerId === tabId &&
        acceptsPage(id, p.url) && /appmsg_edit|action=edit/.test(p.url));
      if (editor) {
        await detach(tabId);
        tabId = editor.id;
        tr.update({ tabId });
      }
    }
    const page = open.find(t => t.id === tabId);
    if (!page) throw fault(st.sent ? '需核对' : '连接中断', '原页面已关闭');
    if (!page.url || page.url === 'about:blank') { await sleep(160); continue; }
    if (!acceptsPage(id, page.url, true)) throw fault('连接中断', '页面已离开创作者后台，停止操作');
    const editorHost = acceptsPage(id, page.url);
    const info = await evaluate(tabId, `(()=>{const wall=${ad.loginWall || loginWall};return {wall,settled:document.readyState!=='loading',
      unreachable:location.protocol==='chrome-error:'||!!document.querySelector('#main-frame-error .error-code'),
      ready:!!(${ad.ready}), entry:!!(${ad.entry || 'false'})}})()`).catch(() => null);
    if (!info?.settled) { await sleep(230); continue; }
    if (info.unreachable) throw fault('连接中断', '浏览器没有连上该平台，请先检查网络，未要求重新登录');
    const wall = !editorHost || loginUrl.test(page.url.split('?')[0]) || (info.wall && (!info.ready || id === 'gzh'));
    if (wall) {
      if (st.sent) throw fault('需核对', '上传后登录状态变化，已保留原页，未重复提交');
      if (!wallSince) wallSince = Date.now();
      if (!prompted && Date.now() - wallSince >= (id === 'channels' ? 9500 : 1300)) {
        prompted = true;
        deadline = Date.now() + 180000;
        tr.note('请在原页完成扫码或验证，3 分钟内会自动继续');
        tr.update({ status: '等你验证' });
      }
      await sleep(prompted ? 800 : 320);
      continue;
    }
    wallSince = 0;
    if (editorHost && (info.ready || st.sent)) {
      guardEditor(tabId, url => acceptsPage(id, url));
      tr.log(st.sent ? '已找回原页面，不重新选择视频' : '编辑器已就绪');
      return tabId;
    }
    if (info.entry && !entered && id === 'gzh') {
      previousTabs = new Set(open.map(t => t.id));
      // Blank links with implicit noopener have no CDP openerId. Keep the
      // site's own new-article link in this same, verified tab. The page
      // may also use a script popup, in which case require its openerId.
      guardEditor(tabId, url => acceptsPage(id, url));
      const entry = `(()=>{const a=${ad.entry};
        if (a?.tagName==='A' && a.origin===location.origin && a.target==='_blank') a.target='_self';
        return a})()`;
      if (await click(tabId, entry)) {
        entered = Date.now();
        tr.note('正在打开公众号新文章');
        tr.update({ status: '打开新文章' });
      }
    }
    if (prompted && !returned && id !== 'gzh' && !page.url.startsWith(ad.url.split('?')[0])) {
      returned = true;
      tr.update({ status: '返回编辑器' });
      await send(tabId, 'Page.navigate', { url: ad.url });
      deadline = Date.now() + 55000;
    }
    if (!nudged && Date.now() - began > 9000 && !prompted) {
      nudged = true;
      if (id === 'gzh' && !entered) tr.note('未识别新建入口，请在原页打开空白文章，系统会接着填写');
      else await focused(tabId, () => sleep(130)).catch(() => {});
    }
    await sleep(330);
  }
  if (wallSince) throw fault('未登录', '等待验证超时，请完成扫码后继续');
  throw fault('页面超时', '编辑器没有就绪，请检查页面或网络，无需重新登录');
}

const norm = value => String(value || '').normalize('NFKC').replace(/[\s\u200b-\u200d\ufeff]/g, '');
async function verifyFields(tabId, ad, p) {
  const title = norm(p.shortTitle || p.title);
  const body = norm(p.text ?? p.body ?? p.desc);
  for (let attempt = 0; attempt < 4; attempt++) {
    const [actualTitle, actualBody] = await evaluate(tabId, ad.readBack);
    if ((!title || norm(actualTitle) === title) && (!body || norm(actualBody).includes(body))) return;
    await sleep(160);
  }
  throw fault('需核对', '回读的标题或正文与本次稿件不一致，已保留原页');
}

async function waitForUpload(tr, ctx) {
  const { state: st } = tr;
  tr.update({ status: '上传中', stage: 'upload' });
  const start = Date.now();
  let changed = start, last = '';
  let errors = 0, positive = 0;
  while (Date.now() - start < 2 * 3600 * 1000) {
    let signal;
    try { signal = await evaluate(ctx.tabId, ctx.uploadProbe); errors = 0; }
    catch {
      if (++errors >= 3) throw fault('连接中断', '无法读取原上传页，请保留当前页面后重试');
      positive = 0; await sleep(500); continue;
    }
    if (signal?.error) throw fault('上传失败', `平台提示「${signal.error}」，请先检查原页`);
    if (signal?.done) {
      if (++positive >= 2) {
        tr.update({ uploaded: true, progress: '' });
        tr.log('已回读上传完成状态');
        return;
      }
    } else {
      positive = 0;
      if (signal?.progress && signal.progress !== last) {
        last = signal.progress; changed = Date.now();
        tr.update({progress:last});
      }
      if (last && last !== '100%' && Date.now() - changed > 90000 && !st.stalled) {
        tr.note('上传进度停滞，检查专用浏览器线路，保留原分片');
        tr.update({stalled:true});
        emit({type:'stalled',id:st.id});
      }
      if (!signal?.progress && Date.now() - start > 120000) {
        throw fault('需核对', '没有读到明确的上传状态，请在原页面核对，未重复上传');
      }
    }
    await sleep(positive ? 220 : Date.now() - start < 10000 ? 480 : 1600);
  }
  throw fault('上传超时', '等待上传超时，请保留原页面');
}

async function runPlatform(dir, b, seed) {
  const { id } = seed;
  const ad = adapters[id], p = b.platforms[id], tr = trackerFor(seed), st = tr.state;
  try {
    if (seed.reconcile) {
      if (!seed.receipt && !(id==='xhs' && seed.manualCheck)) throw fault('需核对','缺少待核验回执');
      await verifyRelease(tr,ad,p,openTab);
      return;
    }
    if (seed.inspectOnly) {
      // Do not use preflight here. It can open a new tab or navigate.
      const tab = seed.sent && seed.tabId && (await pages()).find(t => t.id === seed.tabId);
      if (!tab || !['xhs','douyin','channels'].includes(id) || !acceptsPage(id, tab.url)) {
        throw fault('需核对', '找不到原编辑页，未打开新页面');
      }
      guardEditor(tab.id, url => acceptsPage(id, url));
      tr.update({ status: '回读原页', stage: 'review' });
      await verifyFields(tab.id, ad, p);
      const probe = uploadProbe(id);
      for (let pass = 0; pass < 2; pass++) {
        if (pass) await sleep(300);
        const result = await evaluate(tab.id, probe);
        if (!result?.done || result.error) {
          throw fault('需核对', result?.error || (result?.progress
            ? '视频仍在上传 ' + result.progress + '，原页已保留'
            : '未能确认视频上传完成，原页已保留'));
        }
      }
      await verifyFields(tab.id, ad, p);
      tr.log('已回读标题、正文和上传完成状态，未改动原页面');
      tr.review('请在原页核对封面和声明，尚未发布');
      tr.update({ formDone: true, uploaded: true, status: '需补充', stage: 'review', progress: '' });
      return;
    }
    const tabId = await preflight(tr, ad);
    if (seed.direct && !st.sent) await beforeUpload(tr,ad,p,openTab);
    const file = rel => {
      if (!rel || typeof rel !== 'string') return null;
      const absolute = path.resolve(dir, rel);
      if (!absolute.startsWith(dir + path.sep) || !fs.statSync(absolute).isFile() ||
          !fs.realpathSync(absolute).startsWith(fs.realpathSync(dir) + path.sep)) throw new Error('本轮素材文件不可用');
      return absolute;
    };
    const ctx = {
      tabId, p, direct:seed.direct, video: file(p.video || b.video), projectId: b.id, durationSec: b.durationSec || 0,
      cover: k => (p.covers || []).includes(k) ? file(b.covers?.[p.coverKeys?.[k] || k]) : null,
      log: tr.log, note: tr.note, review: tr.review, fail: msg => { throw fault('需核对', msg); },
      uploadProbe: uploadProbe(id), withFocus: fn => focused(tabId, fn),
      onSelect: () => tr.update({ sent: true, stage: 'upload', status: '等待表单' }),
      onProgress: progress=>tr.update({stage:'upload',status:'上传中',progress}),
      onStall: ()=>{
        if (st.stalled) return;
        tr.update({stalled:true});
        tr.note('检查停滞的上传连接，保留原分片');
        emit({type:'stalled',id});
      },
      onForm: () => tr.update({ stage: 'form', status: '填写中', progress:'' }),
      _doneCovers: new Set(st.completedCovers),
      coverDone: key => {
        ctx._doneCovers.add(key);
        tr.update({ completedCovers: [...ctx._doneCovers] });
      },
      schedule: b.schedule ? bjTime(b.schedule) : null,
    };
    if (st.sent) {
      if (!st.formDone) throw fault('需核对', '无法确认原页内容，未重复输入');
      await verifyFields(tabId, ad, p);
      if (id === 'bilibili' && !seed.direct) tr.review('请在 B 站选择创作声明');
      if (seed.coverOnly && id !== 'gzh' && !(await evaluate(tabId, ctx.uploadProbe))?.done) {
        throw fault('需核对', '原页没有显示上传完成，未更换原稿');
      }
    } else {
      tr.update({ stage: 'form', status: '填写中' });
      await ad.fill(ctx);
      await verifyFields(tabId, ad, p);
      tr.update({ formDone: true, sent: true });
      tr.log('文案已回读');
    }
    if (ad.uploadDone && ctx.video && !st.uploaded) await waitForUpload(tr, ctx);
    else if (!ctx.video) tr.update({ uploaded: true });
    if (ad.afterUpload && (id === 'gzh' || p.covers?.length)) {
      tr.update({ stage: 'cover', status: '补封面中' });
      try { await ad.afterUpload(ctx); }
      catch (error) { throw fault('封面待补', error.message || '请保留原页，重试只补封面'); }
    }
    if (ad.uploadDone && st.uploaded && (ctx.video || seed.coverOnly)) {
      const signal = await evaluate(tabId, ctx.uploadProbe);
      if (signal?.error) throw fault('上传失败', signal.error);
      if (!signal?.done) throw fault('需核对', '平台上传状态有变化，请检查原页');
    }
    await verifyFields(tabId, ad, p);
    if (seed.direct && id==='xhs') {
      try { await prepareManualPost(tr,ctx,ad); }
      catch (err) { throw fault('需核对',err.message || '请检查小红书原页，未发布'); }
      return;
    }
    if (seed.direct) {
      await publish(tr,ctx,ad,openTab);
      return;
    }
    if (id === 'youtube') tr.review('请确认视频受众和公开范围');
    tr.log('内容留在编辑器，尚未发布');
    tr.update({ status: st.attention.length ? '需补充' : '待你检查', stage: 'review', progress: '' });
  } catch (error) {
    const reason = error?.message || '平台编辑器没有响应';
    const status = error?.status || (/无视频流|上传失败|文件已损坏|格式不支持/.test(reason) ? '上传失败'
      : /标签页|WebSocket|CDP|fetch failed/.test(reason) ? '连接中断' : st.sent ? '需核对' : '异常');
    tr.error(status, reason);
  } finally {
    if (st.tabId) await detach(st.tabId);
  }
}

const jobs = new Map();
function batch(dir, states) {
  const b = JSON.parse(fs.readFileSync(path.join(dir, 'publish.json'), 'utf8'));
  for (const seed of states) {
    if (!Object.hasOwn(adapters, seed.id) || !b.platforms[seed.id] || b.platforms[seed.id].skip || jobs.has(seed.id)) continue;
    jobs.set(seed.id, runPlatform(dir, b, seed));
  }
}
async function finish() {
  await Promise.all(jobs.values());
  emit({ type: 'done' });
  if (process.connected) process.disconnect();
}
function failed() {
  emit({ type: 'fatal', error: '填表进程异常' });
  process.exitCode = 1;
  if (process.connected) process.disconnect();
}
if (process.send) {
  process.on('message', msg => {
    try {
      if (msg.type === 'releaseReply') handleReply(msg);
      if (msg.type === 'batch') batch(msg.dir, msg.states);
      if (msg.type === 'finish') void finish().catch(failed);
    } catch { failed(); }
  });
} else {
  // Existing Gemini handoffs use this exact path. Route them through the
  // same local service, so they cannot bypass consent, progress or dedupe.
  try {
    const { handoff } = await import('../../scripts/maitian.mjs');
    await handoff(process.argv.slice(2), true);
  } catch (error) {
    emit({ type: 'fatal', error: error.message });
    process.exitCode = 1;
  }
}
