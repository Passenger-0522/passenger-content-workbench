// 开发用：lib/cdp.js 的 Node 版，命令经开发桥（tools/bridge-server.mjs + 侧边栏）转给插件执行。
// 配合 tools/try-adapter.mjs 在命令行里直接跑适配器的 fill()，对着真实上传页调试。
// 设了 CDP_PORT（比如 9333）就不走开发桥，直连那个用 --remote-debugging-port 启动的 Chrome，tabId 是标签页 id 的前缀。
import { call } from './cdp.mjs';

export const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const PORT = process.env.CDP_PORT;
const conns = new Map();
const guards = new Map();
export function guardEditor(tabId, allowed) {
  guards.set(String(tabId), allowed);
}
function checkEditor(key, url) {
  const accepts = guards.get(key);
  if (accepts && !accepts(url)) throw new Error('已离开原平台编辑页，停止输入');
}

async function ensureConn(tabId) {
  const key = String(tabId);
  const existing = conns.get(key);
  if (existing && existing.ws.readyState === WebSocket.OPEN) return existing;
  if (existing) { try { existing.ws.close(); } catch {} conns.delete(key); }

  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`, { redirect: 'error', signal: AbortSignal.timeout(3500) })).json();
  const t = list.find(x => x.id === key) || (!guards.has(key) && !process.send && list.find(x => x.id.startsWith(key)));
  if (!t || !t.webSocketDebuggerUrl) throw new Error(`找不到标签页 ${tabId}`);
  const endpoint = new URL(t.webSocketDebuggerUrl);
  if (endpoint.protocol !== 'ws:' || !['127.0.0.1', 'localhost'].includes(endpoint.hostname) ||
      endpoint.port !== String(PORT) || endpoint.pathname !== '/devtools/page/' + t.id) throw new Error('无效的本机页面连接');
  checkEditor(key, t.url);
  const ws = new WebSocket(endpoint);
  const c = { ws, id: 0, pend: new Map(), url: t.url };
  ws.onmessage = (e) => {
    try {
      const m = JSON.parse(e.data);
      if (m.method === 'Page.frameNavigated' && !m.params.frame.parentId) c.url = m.params.frame.url;
      const f = c.pend.get(m.id);
      if (f) { c.pend.delete(m.id); clearTimeout(f.timer); f.resolve(m); }
    } catch {}
  };
  ws.onclose = () => {
    for (const [, f] of c.pend) { clearTimeout(f.timer); f.reject(new Error('CDP WebSocket closed')); }
    c.pend.clear();
    if (conns.get(key) === c) conns.delete(key);
  };
  await new Promise((r, j) => {
    const timer = setTimeout(() => { ws.close(); j(new Error('CDP 连接超时')); }, 5000);
    ws.onopen = () => { clearTimeout(timer); r(); };
    ws.onerror = () => { clearTimeout(timer); j(new Error('CDP 连接失败')); };
  });
  conns.set(key, c);
  await sendRaw(c, 'Page.enable', {}, 3000);
  // 后台标签页焦点模拟：防止被浏览器节流导致 focus/输入/下拉失效
  await sendRaw(c, 'Emulation.setFocusEmulationEnabled', { enabled: true }, 3000).catch(() => {});
  return c;
}

function sendRaw(c, method, params, timeoutMs = 25000) {
  const id = ++c.id;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (c.pend.delete(id)) reject(new Error(`CDP 超时: ${method}`));
    }, timeoutMs);
    c.pend.set(id, { resolve, reject, timer });
    try {
      c.ws.send(JSON.stringify({ id, method, params }));
    } catch (err) {
      c.pend.delete(id); clearTimeout(timer); reject(err);
    }
  });
}

async function direct(tabId, method, params) {
  const c = await ensureConn(tabId);
  checkEditor(String(tabId), c.url);
  // A lost acknowledgement is not proof that a mutation failed. Never
  // replay insertText, DOM.setFileInputFiles or mouse/key events on reconnect.
  const m = await sendRaw(c, method, params, 15000);
  if (m.error) throw new Error(m.error.message || `CDP error (${method})`);
  return m.result;
}
export const send = (tabId, method, params = {}) => PORT ? direct(tabId, method, params) : call({ op: 'cdp', tabId, method, params });
export const detach = (tabId) => {
  if (PORT) {
    const key = String(tabId);
    guards.delete(key);
    try { conns.get(key)?.ws.close(); } catch {}
    conns.delete(key);
    return;
  }
  return call({ op: 'detach', tabId });
};

export async function evaluate(tabId, expression) {
  const r = await send(tabId, 'Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
export async function waitFor(tabId, expression, timeoutMs = 20000, intervalMs = 500) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try { const v = await evaluate(tabId, expression); if (v) return v; }
    catch (error) { if (/已离开原平台|找不到标签页|WebSocket closed|无效的本机/.test(error.message)) throw error; }
    await sleep(intervalMs);
  }
  return null;
}
export async function setFiles(tabId, expr, files) {
  const r = await send(tabId, 'Runtime.evaluate', { expression: expr });
  if (!r.result || !r.result.objectId) throw new Error('找不到上传框');
  if (!files?.length || files.some(f => !f)) throw new Error('未找到要上传的本地素材');
  try { await send(tabId, 'DOM.setFileInputFiles', { objectId: r.result.objectId, files }); }
  finally { await send(tabId, 'Runtime.releaseObject', { objectId: r.result.objectId }).catch(() => {}); }
}
export const insertText = (tabId, text) => send(tabId, 'Input.insertText', { text });
const KEYS = { Enter: 13, Escape: 27 };
export async function pressKey(tabId, key = 'Enter') {
  const base = { key, code: key, windowsVirtualKeyCode: KEYS[key], nativeVirtualKeyCode: KEYS[key] };
  const text = key === 'Enter' ? { text: '\r' } : {};
  await send(tabId, 'Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base, ...text });
  if (key === 'Enter') await send(tabId, 'Input.dispatchKeyEvent', { type: 'char', ...base, text: '\r' });
  await send(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}
export async function typeLines(tabId, text) {
  const lines = text.split('\n');
  for (const [i, l] of lines.entries()) {
    if (l) await insertText(tabId, l);
    if (i < lines.length - 1) await pressKey(tabId, 'Enter');
    await sleep(50);
  }
}
export async function rectOf(tabId, expr) {
  return evaluate(tabId, `(()=>{const e=${expr}; if(!e) return null; e.scrollIntoView({block:'center'});
    const r=e.getBoundingClientRect(); return {x:r.x+r.width/2, y:r.y+r.height/2}})()`);
}
const mouse = (tabId, type, x, y, extra = {}) => send(tabId, 'Input.dispatchMouseEvent', { type, x, y, button: 'left', ...extra });
export async function hover(tabId, expr) {
  const r = await rectOf(tabId, expr);
  if (!r) throw new Error('找不到要悬停的元素');
  await mouse(tabId, 'mouseMoved', r.x, r.y, { button: 'none' });
}
export async function click(tabId, expr) {
  const r = await rectOf(tabId, expr);
  if (!r) return false;
  await mouse(tabId, 'mouseMoved', r.x, r.y, { button: 'none' });
  await mouse(tabId, 'mousePressed', r.x, r.y, { clickCount: 1 });
  await mouse(tabId, 'mouseReleased', r.x, r.y, { clickCount: 1 });
  return true;
}
export const byText = (text, root = 'document.body') => `(()=>{const w=document.createTreeWalker(${root},NodeFilter.SHOW_TEXT);let n;const h=[];
  while((n=w.nextNode())) if(n.nodeValue.trim()===${JSON.stringify(text)}) h.push(n.parentElement);
  return h.filter(e=>e.getClientRects().length).at(-1)||null})()`;
export const clickText = (tabId, text, root) => click(tabId, byText(text, root));
export const firstByText = (text, root = 'document.body') => byText(text, root).replace('.at(-1)', '[0]');
export const setValue = (tabId, expr, value) => evaluate(tabId, `(()=>{const el=${expr}; if(!el) return null;
  Object.getOwnPropertyDescriptor(el.constructor.prototype,'value').set.call(el, ${JSON.stringify(value)});
  el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true})); return el.value})()`);
export const focusEnd = (tabId, expr) => evaluate(tabId, `(()=>{const e=${expr}; if(!e) return false; e.focus();
  const s=getSelection(); s.selectAllChildren(e); s.collapseToEnd(); return true})()`);
export const focusSelectAll = (tabId, expr) => evaluate(tabId, `(()=>{const e=${expr}; if(!e) return false; e.focus();
  const s=getSelection(); s.selectAllChildren(e); return true})()`);
export const fire = (tabId, expr) => evaluate(tabId, `(()=>{const e=${expr}; if(!e) return false;
  for (const t of ['pointerdown','mousedown','pointerup','mouseup','click']) e.dispatchEvent(new MouseEvent(t,{bubbles:true,cancelable:true,view:window}));
  return true})()`);
