// 适配器共用的小工具
import { evaluate, insertText, pressKey, sleep, click, waitFor, setFiles, focusEnd } from '../cdp.js';

// Called exactly once per fresh editor. If Chrome disconnects after selection
// we cannot prove that the platform did not receive it, so don't try twice.
export async function startVideo(ctx, input) {
  if (!ctx.video) throw new Error('没有可上传的成片');
  if (ctx._selected) throw new Error('本页已选择过视频，请先检查上传状态');
  const state = await evaluate(ctx.tabId, `(()=>{const i=${input};return !i ? 'missing' : i.files?.length ? 'busy' : 'ok'})()`);
  if (state !== 'ok') throw new Error(state === 'busy' ? '当前页面已有素材，已保留原稿' : '找不到视频上传框');
  ctx._selected = true;
  ctx.onSelect?.();
  await setFiles(ctx.tabId, input, [ctx.video]);
  ctx.log('已选择视频，正在上传');
}

export function review(ctx, msg) {
  if (ctx.review) ctx.review(msg);
  else ctx.note(msg);
}

// Wait on the observable control instead of a fixed sleep. Surface a real
// rejection as soon as the platform reports it, even before a form appears.
export async function waitForForm(ctx, condition, timeout = 50000) {
  const status = ctx.uploadProbe || '({})';
  const start=Date.now();
  let limit=start+timeout, progress='', last=start;
  // Some large uploads reveal the form only after processing. An active
  // transfer extends the wait, without selecting the file a second time.
  while (Date.now()<limit) {
    const result=await evaluate(ctx.tabId, `(()=>{const r=${status};if(r.error)return r;return (${condition})?{ready:true}:r})()`)
      .catch(err=>{if (/已离开原平台|找不到标签页|无效的本机/.test(err.message)) throw err;return null;});
    if (result?.error) throw new Error(result.error);
    if (result?.ready) { ctx.onForm?.(); return; }
    if (result?.progress) {
      if (progress!==result.progress) {
        progress=result.progress; last=Date.now();
        limit=Math.min(start+7200000,Math.max(limit,last+300000));
        ctx.onProgress?.(progress);
      } else if (Date.now()-last>90000 && progress!=='100%') ctx.onStall?.();
    }
    await sleep(Date.now()-start<8000?250:1200);
  }
  throw new Error('已选择视频，但页面还没有出现表单，请检查当前页');
}

export async function beginBody(ctx, editor, text) {
  // Douyin uses a zero-width space as its empty line. Never replace a real draft.
  const raw = await evaluate(ctx.tabId, `(${editor})?.innerText?.trim() || ''`);
  const old = /^[\s\u200b\ufeff]*$/.test(raw) ? '' : raw;
  if (old && old !== text.trim()) throw new Error('编辑器已有正文，已保留原稿，请在页面核对');
  if (!await focusEnd(ctx.tabId, editor)) throw new Error('正文输入框未就绪');
  return !old;
}

// Never click an unrelated suggestion. Only an exact result with a real topic
// node counts as a recognized hashtag. Limit the entire wait when offline.
export async function pickTopics(ctx, topics, itemsExpr, { editorExpr = '', countExpr = '', loadingExpr = '' } = {}) {
  const picked = [], plain = [];
  const end = Date.now() + 7000;
  for (const t of [...new Set(topics.map(s => String(s || '').replace(/^#+/, '').trim()).filter(Boolean))]) {
    if (editorExpr && !await focusEnd(ctx.tabId, editorExpr)) throw new Error('话题输入框已离开');
    const before = countExpr ? Number(await evaluate(ctx.tabId, countExpr)) : 0;
    await insertText(ctx.tabId, '#');
    await sleep(70);
    await insertText(ctx.tabId, t);
    const exact = `(()=>{const want=${JSON.stringify(t.toLowerCase())};
      return (${itemsExpr}).find(e=>e?.getClientRects().length &&
        (e.innerText||e.textContent||'').split('\\n')[0].trim().replace(/^#+/,'').trim().toLowerCase()===want)||null})()`;
    let exists = await waitFor(ctx.tabId, `!!(${exact})`, Math.max(120, Math.min(1800, end - Date.now())), 110);
    // A slow response should not turn a real XHS topic into plain text.
    // Finish immediately on an exact hit or once the loading row goes away.
    if (!exists && loadingExpr && await evaluate(ctx.tabId, loadingExpr)) {
      await waitFor(ctx.tabId, `!!(${exact}) || !(${loadingExpr})`, 24000, 240);
      exists = await evaluate(ctx.tabId, `!!(${exact})`);
    }
    const clicked = exists && await click(ctx.tabId, exact);
    const recognized = clicked && countExpr && await waitFor(ctx.tabId, `(${countExpr})>${before}`, 800, 100);
    if (recognized) picked.push(t);
    else {
      plain.push(t);
      await pressKey(ctx.tabId, 'Escape');
    }
    if (editorExpr) await focusEnd(ctx.tabId, editorExpr);
    await insertText(ctx.tabId, ' ');
  }
  if (plain.length) review(ctx, `请核对话题是否被识别 · ${plain.join('、')}`);
  return picked;
}

// 读回标题，和期望不一致就报异常
export async function checkTitle(ctx, expr, expected, label = '标题') {
  const got = await evaluate(ctx.tabId, expr);
  if ((got || '').trim() !== expected.trim()) ctx.fail(`${label}异常：期望「${expected}」，页面上是「${got || '空'}」`);
  else ctx.log(`${label}：${expected}`);
}

// 定时发布时间（ISO，带时区）→ 北京时间的各个字段
export function bjTime(iso) {
  const d = new Date(Date.parse(iso) + 8 * 3600e3);
  const p = (n) => String(n).padStart(2, '0');
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1, day = d.getUTCDate(), hh = d.getUTCHours(), mm = d.getUTCMinutes();
  return { y, m, d: day, hh, mm, ymd: `${y}-${p(m)}-${p(day)}`, hm: `${p(hh)}:${p(mm)}`, text: `${y}-${p(m)}-${p(day)} ${p(hh)}:${p(mm)}` };
}
