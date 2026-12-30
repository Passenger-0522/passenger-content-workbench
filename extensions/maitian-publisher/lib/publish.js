// 视频分发：扫描 NAS 上的发布工程（publish.json），按平台打开上传页并填写。
// 只填写、不发布；最后的「发布」由人点。
import { validate, PLATFORMS } from './bundle.js';
import { bjTime } from './platforms/common.js';
import { waitFor, evaluate, detach, sleep } from './cdp.js';
import bilibili from './platforms/bilibili.js';
import xhs from './platforms/xhs.js';
import douyin from './platforms/douyin.js';
import channels from './platforms/channels.js';
import youtube from './platforms/youtube.js';
import x from './platforms/x.js';
import instagram from './platforms/instagram.js';
import { adapters as extraAdapters } from './platforms/extra.js';

export const ADAPTERS = { bilibili, xhs, douyin, channels, youtube, x, instagram, ...extraAdapters };
export const ORDER = ['bilibili', 'xhs', 'douyin', 'channels', 'youtube', 'x', 'instagram', ...Object.keys(extraAdapters)];

// 在 NAS 根目录（如 视频导出/）下找 publish.json，最多往下 3 层；
// 只有视频、还没有 publish.json 的目录记为草稿（draft），可以用 AI 写文案生成
export async function scanProjects(root) {
  const out = [];
  async function walk(dir, path, depth) {
    let pj = null, video = null;
    const subs = [];
    for await (const [name, h] of dir.entries()) {
      if (h.kind === 'file' && name === 'publish.json') pj = h;
      else if (h.kind === 'file' && /\.(mp4|mov|m4v)$/i.test(name) && !name.startsWith('.')) video = video || h;
      else if (h.kind === 'directory' && !name.startsWith('.') && depth < 3) subs.push([name, h]);
    }
    if (!pj && video && depth > 0) {
      const f = await video.getFile();
      out.push({ dir: path, handle: dir, draft: true, video: video.name, mtime: f.lastModified });
      return;
    }
    if (pj) {
      try {
        const data = JSON.parse(await (await pj.getFile()).text());
        const f = await pj.getFile();
        out.push({ dir: path, handle: dir, data, mtime: f.lastModified });
      } catch (e) { out.push({ dir: path, handle: dir, error: `publish.json 解析失败：${e.message}` }); }
      return;    // 工程目录里不再往下找
    }
    for (const [name, h] of subs) await walk(h, path ? `${path}/${name}` : name, depth + 1);
  }
  await walk(root, '', 0);
  return out.sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
}

// 列出工程目录里的所有文件（相对路径），用于校验
export async function listFiles(dir) {
  const files = new Set();
  async function walk(d, prefix) {
    for await (const [name, h] of d.entries()) {
      if (h.kind === 'directory') await walk(h, prefix + name + '/');
      else files.add(prefix + name);
    }
  }
  await walk(dir, '');
  return files;
}

export async function check(project) {
  return validate(project.data, await listFiles(project.handle));
}

// 一个平台的运行状态；onChange 由界面订阅
function makeState(id, onChange) {
  const st = { id, name: PLATFORMS[id].name, status: '等待', logs: [], tabId: null, failed: false };
  const push = (kind, msg) => { st.logs.push({ kind, msg }); onChange(st); };
  st.log = (m) => push('ok', m);
  st.note = (m) => push('info', m);
  st.fail = (m) => { st.failed = true; push('err', m); };
  st.set = (s) => { st.status = s; onChange(st); };
  return st;
}

// 有些步骤在后台标签页里做不成（比如要真实悬停或渲染画布）：通过 focusLock 串行切到前台重试，做完切回用户原来的页面
let focusQueue = Promise.resolve();
function withFocus(tabId, fn) {
  const runTask = async () => {
    const tab = await chrome.tabs.get(tabId);
    const [prev] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
    await chrome.tabs.update(tabId, { active: true });
    await sleep(450);
    try { return await fn(); }
    finally { if (prev && prev.id !== tabId) await chrome.tabs.update(prev.id, { active: true }).catch(() => {}); }
  };
  const next = focusQueue.then(runTask, runTask);
  focusQueue = next.catch(() => {});
  return next;
}

const LOGIN_URL = /login|passport|signin|accounts\.google\.com|ServiceLogin|\/i\/flow\/login|sso\.douyin\.com/i;

/**
 * 登录预检（SSO 防误杀 + 快速轮询 + 卡住自动唤醒）：
 * 后台同时打开各平台上传页，判断是否已登录。
 * 返回 { id: { ok, tabId, reason } }；keepTabs=false 时检查完就关掉页面。
 */
export async function preflight(ids, { windowId, keepTabs = true } = {}) {
  const out = {};
  await Promise.all(ids.map(async (id) => {
    const ad = ADAPTERS[id];
    const started = Date.now();
    let tab;
    try {
      tab = await chrome.tabs.create({ url: ad.url, active: false, ...(windowId ? { windowId } : {}) });
      const end = Date.now() + 60000;
      let res = null;
      let loginUrlHits = 0;
      let loginWallHits = 0;
      let nudged = false;
      while (!res && Date.now() < end) {
        await sleep(450);
        const t = await chrome.tabs.get(tab.id).catch(() => null);
        if (!t) { res = { ok: false, reason: '页面被关掉了' }; break; }

        // 先检查是否已满足就绪条件（哪怕 URL 带历史参数也以实际 DOM 为准）
        const ready = await evaluate(tab.id, ad.ready).catch(() => false);
        if (ready) {
          const who = ad.loggedIn ? await evaluate(tab.id, ad.loggedIn).catch(() => false) : true;
          res = who ? { ok: true } : { ok: false, reason: `${ad.name}没有登录${ad.loginHint ? `（${ad.loginHint}）` : ''}` };
          break;
        }

        // SSO 防误杀：必须页面加载完成且连续 4 次（约 2 秒）停留在登录页，才判未登录
        const curUrl = t.url || '';
        if (LOGIN_URL.test(curUrl)) {
          if (t.status === 'complete') loginUrlHits++;
          if (loginUrlHits >= 4) { res = { ok: false, reason: `${ad.name}没有登录（停留在登录页）` }; break; }
          continue;
        }
        loginUrlHits = 0;

        // 有的平台（抖音/小红书/视频号）掉登录后不跳转，同地址显示扫码框：同样连续确认 4 次防 SPA 首屏闪现误杀
        const hasWall = await evaluate(tab.id, `(()=>{const sr=document.querySelector('wujie-app')?.shadowRoot; const txt=(document.body?.innerText||'')+' '+(sr?.textContent||''); return (/扫码登录/.test(txt)&&/验证码登录|密码登录|抖音APP/.test(txt)) || (/微信扫码登录|扫描二维码|请使用微信扫码/.test(txt)&&!/发表视频/.test(txt)) || (/短信登录|手机号登录/.test(txt)&&!/发布笔记|发布视频/.test(txt))})()`).catch(() => false);
        if (hasWall) {
          if (t.status === 'complete') loginWallHits++;
          if (loginWallHits >= 4) { res = { ok: false, reason: `${ad.name}没有登录（页面显示扫码登录）` }; break; }
          continue;
        }
        loginWallHits = 0;

        // 后台标签页超过 10 秒还没渲染出上传框时，短暂切前台唤醒 SPA（例如视频号 wujie-app / 抖音）
        if (!nudged && Date.now() - started > 10000) {
          nudged = true;
          await withFocus(tab.id, () => sleep(900)).catch(() => {});
        }
      }
      out[id] = { ...(res || { ok: false, reason: '上传页 60 秒没打开（可能没登录或网络慢）' }), tabId: tab.id, secs: Math.round((Date.now() - started) / 1000) };
    } catch (e) {
      out[id] = { ok: false, reason: e.message, tabId: tab && tab.id };
    }
    if (!keepTabs && tab) { await detach(tab.id); chrome.tabs.remove(tab.id).catch(() => {}); }
  }));
  return out;
}

/**
 * 跑一次分发（全并发版）。在扩展后台（service worker）里运行，关掉面板也不受影响。
 * opts: { rootPath: NAS 根目录绝对路径, platforms: [id], windowId, onChange(state), shouldStop() }
 */
export async function run(project, opts) {
  const b = project.data;
  const abs = (rel) => `${opts.rootPath.replace(/\/$/, '')}/${project.dir}/${rel}`;
  const states = {};
  const pending = [];

  const todo = ORDER.filter(id => b.platforms[id] && opts.platforms.includes(id) && !b.platforms[id].skip);
  for (const id of todo) { const st = states[id] = makeState(id, opts.onChange); st.set('检查登录'); }
  for (const id of ORDER) {
    const p = b.platforms[id];
    if (p && opts.platforms.includes(id) && p.skip) {
      const st = states[id] = makeState(id, opts.onChange);
      st.note(`跳过：${p.skip}`); st.set('跳过');
    }
  }

  const pre = await preflight(todo, { windowId: opts.windowId });

  // 全平台并发注入视频与填表（仅需焦点的个别步骤通过 focusLock 自动排他，不阻塞其他平台上传！）
  await Promise.all(todo.map(async (id) => {
    const p = b.platforms[id];
    const st = states[id];
    if (!pre[id] || !pre[id].ok) {
      st.tabId = pre[id]?.tabId || null;
      st.fail(`${pre[id]?.reason || '页面未就绪'}，扫码登录后可点「重试」单独补填`);
      st.set('未登录');
      return;
    }
    if (opts.shouldStop()) { st.set('已停止'); return; }

    const ad = ADAPTERS[id];
    const ctx = {
      p, video: abs(p.video || b.video), projectId: b.id, durationSec: b.durationSec || 0,
      cover: (k) => ((p.covers || []).includes(k) && b.covers[p.coverKeys?.[k] || k]) ? abs(b.covers[p.coverKeys?.[k] || k]) : null,
      log: st.log, note: st.note, fail: st.fail,
      schedule: b.schedule ? bjTime(b.schedule) : null,
      withFocus: (fn) => withFocus(ctx.tabId, fn),
    };
    try {
      st.tabId = ctx.tabId = pre[id].tabId;
      await sleep(300);
      st.set('填写中');
      await ad.fill(ctx);
      st.set(st.failed ? '异常' : (ad.uploadDone ? '上传中' : '已填写'));
      if (ad.uploadDone) pending.push({ st, ad, ctx });
    } catch (e) {
      st.fail(e.message);
      st.set('异常');
    }
  }));

  // 高速轮询上传进度（每 2.5 秒检查一次，传完秒级补封面）
  const deadline = Date.now() + 4 * 3600 * 1000;
  while (pending.length && Date.now() < deadline && !opts.shouldStop()) {
    await Promise.all([...pending].map(async (item) => {
      const { st, ad, ctx } = item;
      let done = false;
      try { done = await evaluate(ctx.tabId, ad.uploadDone); }
      catch (e) {
        st.fail(`页面丢失：${e.message}`); st.set('异常');
        const idx = pending.indexOf(item); if (idx >= 0) pending.splice(idx, 1);
        return;
      }
      if (!done) {
        if (ad.progress) { const txt = await evaluate(ctx.tabId, ad.progress).catch(() => ''); if (txt && txt !== st.status) st.set(txt); }
        return;
      }
      const idx = pending.indexOf(item); if (idx >= 0) pending.splice(idx, 1);
      st.log('视频上传完成');
      if (ad.afterUpload) {
        try { await ad.afterUpload(ctx); }
        catch (e) {
          st.note(`后台补封面没成功（${e.message}），切到前台重试一次`);
          try { await withFocus(ctx.tabId, () => ad.afterUpload(ctx)); }
          catch (e2) { st.fail(e2.message); }
        }
      }
      st.set(st.failed ? '异常' : '待你发布');
    }));
    if (pending.length) await sleep(2500);
  }
  for (const { st } of pending) st.set(opts.shouldStop() ? '已停止' : '上传超时');
  for (const st of Object.values(states)) if (st.tabId) await detach(st.tabId);
  return states;
}

/**
 * 发布后回传链接：后台打开各平台的作品管理页，按标题找到这一期，取回状态和链接。
 * 返回 { id: { status, url, time, note } }；没找到的 status 为「未找到」。
 */
export async function collectLinks(project, platforms, { windowId } = {}) {
  const b = project.data;
  const out = {};
  for (const id of ORDER) {
    const p = b.platforms[id];
    const ad = ADAPTERS[id];
    if (!p || !platforms.includes(id)) continue;
    if (!ad.links) { out[id] = { status: '不支持', url: '' }; continue; }
    let tab;
    try {
      tab = await chrome.tabs.create({ url: ad.links.url, active: false, ...(windowId ? { windowId } : {}) });
      const t = await chrome.tabs.get(tab.id);
      if (!await waitFor(tab.id, ad.links.ready, 45000, 1000)) {
        const now = await chrome.tabs.get(tab.id).catch(() => t);
        out[id] = { status: LOGIN_URL.test(now.url || '') ? '未登录' : '页面没打开', url: '' };
        continue;
      }
      let r = null;
      for (let i = 0; i < 3 && !r; i++) {        // 列表是异步加载的，多试几次
        await sleep(2500);
        r = await ad.links.collect(tab.id, p, b).catch((e) => ({ status: '出错', url: '', note: e.message }));
      }
      out[id] = r || { status: '未找到', url: '', note: '管理页里没找到同标题的作品（可能还没发，或标题改过）' };
    } catch (e) {
      out[id] = { status: '出错', url: '', note: e.message };
    } finally {
      if (tab) { await detach(tab.id); await chrome.tabs.remove(tab.id).catch(() => {}); }
    }
  }
  return out;
}
