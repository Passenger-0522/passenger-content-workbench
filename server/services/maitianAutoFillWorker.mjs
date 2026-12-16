/**
 * Maitian Direct Parallel Auto-Fill Worker (Node + Loopback CDP 9333)
 * Spawned with `--import extensions/maitian-publisher/tools/adapter-loader.mjs`
 * Reuses 100% of the hardened platform adapters with full parallelism, SSO-safe login check,
 * 2.5s upload completion polling, auto-cover backfill, and strict no-auto-publish safety.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { evaluate, send, detach, sleep } from '../../extensions/maitian-publisher/lib/cdp.js';
import { bjTime } from '../../extensions/maitian-publisher/lib/platforms/common.js';
import bilibili from '../../extensions/maitian-publisher/lib/platforms/bilibili.js';
import xhs from '../../extensions/maitian-publisher/lib/platforms/xhs.js';
import douyin from '../../extensions/maitian-publisher/lib/platforms/douyin.js';
import channels from '../../extensions/maitian-publisher/lib/platforms/channels.js';
import youtube from '../../extensions/maitian-publisher/lib/platforms/youtube.js';
import x from '../../extensions/maitian-publisher/lib/platforms/x.js';

const PORT = Number(process.env.CDP_PORT || 9333);
const BASE = `http://127.0.0.1:${PORT}`;
const ADAPTERS = { bilibili, xhs, douyin, channels, youtube, x };
const ORDER = ['bilibili', 'xhs', 'douyin', 'channels', 'youtube', 'x'];
const LOGIN_URL = /login|passport|signin|accounts\.google\.com|ServiceLogin|\/i\/flow\/login|sso\.douyin\.com/i;

let stopRequested = false;
process.on('SIGTERM', () => { stopRequested = true; });
process.on('SIGINT', () => { stopRequested = true; });

function emit(payload) {
  process.stdout.write(JSON.stringify(payload) + '\n');
}

async function listPages() {
  const res = await fetch(`${BASE}/json/list`);
  const arr = await res.json();
  return Array.isArray(arr) ? arr.filter((t) => !t.type || t.type === 'page') : [];
}

async function openTab(url) {
  const p = `${BASE}/json/new?${encodeURI(url)}`;
  let res = await fetch(p, { method: 'PUT' }).catch(() => null);
  if (!res || !res.ok) res = await fetch(p, { method: 'GET' });
  if (!res.ok) throw new Error(`打开标签页失败 (${res.status})`);
  const data = await res.json();
  if (!data?.id) throw new Error('Chrome 未返回新标签页 ID');
  return data.id;
}

async function activateTab(tabId) {
  await fetch(`${BASE}/json/activate/${encodeURIComponent(tabId)}`).catch(() => {});
}

// Mutex so only one platform borrows foreground focus at a time
let focusQueue = Promise.resolve();
function withFocus(tabId, fn) {
  const task = async () => {
    await activateTab(tabId);
    await send(tabId, 'Page.bringToFront', {}).catch(() => {});
    await sleep(450);
    return await fn();
  };
  const next = focusQueue.then(task, task);
  focusQueue = next.catch(() => {});
  return next;
}

function makeState(id, name) {
  const st = { id, name, status: '等待', logs: [], tabId: null, failed: false };
  const push = (kind, msg) => {
    st.logs.push({ kind, msg, ts: Date.now() });
    emit({ type: 'state', state: { id: st.id, name: st.name, status: st.status, logs: st.logs, tabId: st.tabId } });
  };
  return {
    st,
    log: (m) => push('ok', m),
    note: (m) => push('info', m),
    fail: (m) => { st.failed = true; push('err', m); },
    set: (s) => {
      st.status = s;
      emit({ type: 'state', state: { id: st.id, name: st.name, status: st.status, logs: st.logs, tabId: st.tabId } });
    },
  };
}

/**
 * SSO-safe preflight for a single platform:
 * - Never aborts on first transient LOGIN_URL bounce (Google/Bilibili/Douyin passive SSO)
 * - Wakes up stalled background SPAs after 9s via brief foreground focus
 */
async function preflightPlatform(id, ad, tracker) {
  tracker.set('检查登录');
  const started = Date.now();
  const tabId = await openTab(ad.url);
  tracker.st.tabId = tabId;
  tracker.set('检查登录');

  const deadline = started + 55000;
  let loginUrlHits = 0;
  let loginWallHits = 0;
  let nudged = false;

  while (Date.now() < deadline && !stopRequested) {
    await sleep(450);
    const pages = await listPages().catch(() => []);
    const tab = pages.find((t) => t.id === tabId);
    if (!tab) return { ok: false, tabId: null, reason: '标签页被手动关闭' };

    const ready = await evaluate(tabId, ad.ready).catch(() => false);
    if (ready) {
      const who = ad.loggedIn ? await evaluate(tabId, ad.loggedIn).catch(() => false) : true;
      if (who) return { ok: true, tabId, secs: Math.round((Date.now() - started) / 1000) };
      return { ok: false, tabId, reason: `${ad.name}未登录${ad.loginHint ? `（${ad.loginHint}）` : ''}` };
    }

    const pageInfo = await evaluate(tabId, '({ href: location.href, state: document.readyState })').catch(() => null);
    const curUrl = pageInfo?.href || tab.url || '';
    const settled = pageInfo?.state === 'complete';

    if (LOGIN_URL.test(curUrl)) {
      if (settled) loginUrlHits += 1;
      if (loginUrlHits >= 4) {
        return { ok: false, tabId, reason: `${ad.name}未登录（停留在登录页，请切到该页扫码登录后点「单独重试」）` };
      }
      continue;
    }
    loginUrlHits = 0;

    const hasWall = await evaluate(
      tabId,
      `(()=>{const sr=document.querySelector('wujie-app')?.shadowRoot; const txt=(document.body?.innerText||'')+' '+(sr?.textContent||''); return (/扫码登录/.test(txt)&&/验证码登录|密码登录|抖音APP/.test(txt)) || (/微信扫码登录|扫描二维码|请使用微信扫码/.test(txt)&&!/发表视频/.test(txt)) || (/短信登录|手机号登录/.test(txt)&&!/发布笔记|发布视频/.test(txt))})()`
    ).catch(() => false);
    if (hasWall) {
      if (settled) loginWallHits += 1;
      if (loginWallHits >= 4) {
        return { ok: false, tabId, reason: `${ad.name}未登录（页面显示扫码登录框，请切到该页扫码后点「单独重试」）` };
      }
      continue;
    }
    loginWallHits = 0;

    if (!nudged && Date.now() - started > 9000) {
      nudged = true;
      tracker.note('页面后台渲染较慢，正在短暂切前台唤醒');
      await withFocus(tabId, () => sleep(900)).catch(() => {});
    }
  }

  return {
    ok: false,
    tabId,
    reason: stopRequested ? '已手动停止' : `${ad.name}上传页 55 秒未就绪（可能未登录或网络较慢）`,
  };
}

async function main() {
  const [, , bundleDir, platformsJson] = process.argv;
  if (!bundleDir) throw new Error('缺少 bundleDir 参数');

  const publishJsonPath = path.join(bundleDir, 'publish.json');
  const b = JSON.parse(fs.readFileSync(publishJsonPath, 'utf-8'));
  const requested = platformsJson ? JSON.parse(platformsJson) : ORDER;
  const todo = ORDER.filter((id) => ADAPTERS[id] && b.platforms?.[id] && requested.includes(id) && !b.platforms[id].skip);

  const trackers = {};
  for (const id of todo) trackers[id] = makeState(id, ADAPTERS[id].name);

  emit({ type: 'started', platforms: todo, name: b.name || path.basename(bundleDir) });

  const pending = [];

  // Phase 1 & 2: Full parallel preflight + immediate upload & fill per platform (no waiting for slowest platform to start!)
  await Promise.all(todo.map(async (id) => {
    const ad = ADAPTERS[id];
    const p = b.platforms[id];
    const tracker = trackers[id];
    try {
      const pre = await preflightPlatform(id, ad, tracker);
      if (!pre.ok) {
        tracker.fail(pre.reason);
        tracker.set(stopRequested ? '已停止' : '未登录');
        return;
      }
      if (stopRequested) { tracker.set('已停止'); return; }

      tracker.log(`上传页就绪（${pre.secs}s）`);
      tracker.set('填写中');

      const videoRel = p.video || b.video;
      const videoAbs = videoRel ? path.join(bundleDir, videoRel) : '';
      const ctx = {
        tabId: pre.tabId,
        p,
        video: videoAbs && fs.existsSync(videoAbs) ? videoAbs : '',
        projectId: b.id,
        durationSec: b.durationSec || 0,
        cover: (k) => ((p.covers || []).includes(k) && b.covers?.[k]) ? path.join(bundleDir, b.covers[k]) : null,
        log: tracker.log,
        note: tracker.note,
        fail: tracker.fail,
        schedule: b.schedule ? bjTime(b.schedule) : null,
        withFocus: (fn) => withFocus(pre.tabId, fn),
      };

      await sleep(250);
      await ad.fill(ctx);

      if (tracker.st.failed) {
        tracker.set('异常');
      } else if (ad.uploadDone && ctx.video) {
        tracker.set('上传中');
        pending.push({ tracker, ad, ctx });
      } else {
        tracker.set('待你发布');
      }
    } catch (err) {
      tracker.fail(err?.message || String(err));
      tracker.set('异常');
    }
  }));

  // Phase 3: Fast parallel upload monitoring (2.5s interval) + automatic afterUpload covers
  const deadline = Date.now() + 2 * 3600 * 1000;
  while (pending.length > 0 && Date.now() < deadline && !stopRequested) {
    await Promise.all([...pending].map(async (item) => {
      const { tracker, ad, ctx } = item;
      let done = false;
      try {
        done = Boolean(await evaluate(ctx.tabId, ad.uploadDone));
      } catch (err) {
        tracker.fail(`标签页连接中断：${err?.message || err}`);
        tracker.set('异常');
        const idx = pending.indexOf(item); if (idx >= 0) pending.splice(idx, 1);
        return;
      }
      if (!done) {
        if (ad.progress) {
          const txt = await evaluate(ctx.tabId, ad.progress).catch(() => '');
          if (txt && txt !== tracker.st.status) tracker.set(txt);
        }
        return;
      }

      const idx = pending.indexOf(item); if (idx >= 0) pending.splice(idx, 1);
      tracker.log('视频上传完成');
      if (ad.afterUpload) {
        tracker.set('补封面中');
        try {
          await ad.afterUpload(ctx);
        } catch (err) {
          tracker.note(`后台补封面未成功（${err?.message || err}），切前台重试一次`);
          try {
            await withFocus(ctx.tabId, () => ad.afterUpload(ctx));
          } catch (err2) {
            tracker.fail(`封面设置失败：${err2?.message || err2}`);
          }
        }
      }
      tracker.set(tracker.st.failed ? '异常' : '待你发布');
    }));
    if (pending.length > 0) await sleep(2500);
  }

  for (const { tracker } of pending) {
    tracker.set(stopRequested ? '已停止' : '上传超时');
  }
  for (const tracker of Object.values(trackers)) {
    if (tracker.st.tabId) await detach(tracker.st.tabId);
  }
  emit({ type: 'done', stopped: stopRequested });
}

main().catch((err) => {
  emit({ type: 'fatal', error: err?.message || String(err) });
  process.exit(1);
});
