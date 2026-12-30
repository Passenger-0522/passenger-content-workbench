import { uploadDone } from './upload-status.js';
import { startVideo, waitForForm, beginBody, review } from './common.js';
import { evaluate, setFiles, sleep, waitFor, insertText, focusEnd, typeLines, pressKey, click, byText, fire } from '../cdp.js';
import { checkTitle } from './common.js';

// 视频号助手的表单通常在 wujie 微前端的 Shadow DOM 里，安全兜底回退到 document 防空指针
const R = `(document.querySelector('wujie-app')?.shadowRoot || document)`;
const VIDEO_INPUT = `(${R}.querySelector('input[type=file][accept^=video]') || [...${R}.querySelectorAll('input[type=file]')].find(i=>/video|mp4/i.test(i.accept||'')))`;
const SHORT = `(${R}.querySelector('input[placeholder="填写短标题有机会获得更多流量"]') || ${R}.querySelector('input[placeholder*="短标题"], input[placeholder*="标题"]'))`;
const EDITOR = `(${R}.querySelector('.input-editor') || ${R}.querySelector('[contenteditable="true"]'))`;

// 视频号可能把网络定位直接放到作品上。只处理刚选好视频的新表单，
// 不改账号设置，不代选其他地点，也不覆盖已经打开的旧草稿。
async function avoidLocation(ctx) {
  const T = ctx.tabId;
  const display = `${R}.querySelector('.post-position-wrap .position-display-wrap')`;
  const place = `(${R}.querySelector('.post-position-wrap .location-name')||${R}.querySelector('.post-position-wrap .position-display'))`;
  if (ctx.p.location || !await evaluate(T, `!!(${place}?.getClientRects().length && ${place}.innerText.trim() && ${place}.innerText.trim()!=='不显示位置')`)) return;
  const option = `[...${R}.querySelectorAll('.post-position-wrap .option-item')].find(e =>
    e.getClientRects().length && e.innerText.trim()==='不显示位置')`;
  const hidden = `${display}?.innerText?.trim()==='不显示位置'`;
  await click(T, display);
  if (await waitFor(T, `!!(${option})`, 5000, 160)) {
    await evaluate(T, `(${option})?.click()`);
    if (await waitFor(T, hidden, 2000, 160)) { ctx.log('作品位置已选不显示'); return; }
  }
  review(ctx, '请检查作品位置，平台可能已自动填入地点');
}

// 定时发表：选「定时」→ 点开日期框 → 日历里点日期（跨月翻页）→ 时、分两列各点一下
async function schedule(ctx) {
  const T = ctx.tabId, s = ctx.schedule;
  const W = `${R}.querySelector('.post-time-wrap')`;
  const INPUTS = `[...${W}.querySelectorAll('input[type=text]')].map(i=>i.value)`;
  await evaluate(T, `(()=>{const l=[...${W}.querySelectorAll('label')].find(l=>l.textContent.trim()==='定时'); l && l.click(); return 1})()`);
  if (!await waitFor(T, `!!${W}.querySelector('input[placeholder="请选择发表时间"]')`, 5000)) { ctx.fail('找不到定时发表的时间框'); return; }
  await evaluate(T, `${W}.querySelector('input[placeholder="请选择发表时间"]').focus()`);
  await fire(T, `${W}.querySelector('input[placeholder="请选择发表时间"]')`); await sleep(600);
  const want = `${s.y}年${s.m}月`;
  for (let i = 0; i < 3; i++) {
    const title = await evaluate(T, `[...${W}.querySelectorAll('.weui-desktop-picker__panel__label')].map(e=>e.textContent.trim()).join('')`);
    if (title === want) break;
    await fire(T, `${W}.querySelector('.weui-desktop-picker__panel__hd .weui-desktop-btn__icon__right')`); await sleep(400);
  }
  await fire(T, `[...${W}.querySelectorAll('.weui-desktop-picker__table a')].find(a=>a.textContent.trim()==='${s.d}' && !/faded|disabled/.test(a.className))`);
  await sleep(500);
  await fire(T, `${W}.querySelector('input[placeholder="请选择时间"]')`); await sleep(500);
  const pick = (cls, v) => fire(T, `[...${W}.querySelectorAll('.weui-desktop-picker__time__${cls} li')].find(l=>l.textContent.trim()==='${String(v).padStart(2, '0')}')`);
  await pick('hour', s.hh); await sleep(300);
  await pick('minute', s.mm); await sleep(500);
  await fire(T, `${W}.querySelector('.label')`); await sleep(300);   // 点别处收起面板
  const got = (await evaluate(T, INPUTS))[0];
  if (got === s.text) ctx.log(`定时发表：${got}`);
  else ctx.fail(`定时没设对：页面上是「${got}」，应该是「${s.text}」`);
}

export default {
  id: 'channels',
  name: '视频号',
  url: 'https://channels.weixin.qq.com/platform/post/create',
  ready: `!!${VIDEO_INPUT}`,

  async fill(ctx) {
    const { tabId: T, p } = ctx;
    await startVideo(ctx, VIDEO_INPUT);
    await waitForForm(ctx, `!!${SHORT} && !!${EDITOR}`);

    await evaluate(T, `(()=>{const i=${SHORT};i.focus();i.select();return true})()`);
    await insertText(T, p.shortTitle);
    await checkTitle(ctx, `${SHORT}.value`, p.shortTitle, '短标题');

    if (await beginBody(ctx, EDITOR, p.body || '')) await typeLines(T, p.body || '');
    // 话题直接输入「#话题 」就会高亮，不用选联想
    if (p.topics && p.topics.length) {
      await pressKey(T, 'Enter');
      for (const t of p.topics) { await insertText(T, '#' + t + ' '); await sleep(120); }
      const got = await evaluate(T, `[...${EDITOR}.querySelectorAll('.topic, [class*=topic]')].map(e=>e.innerText.trim())`);
      if (got.length < p.topics.length) review(ctx, '视频号话题需核对识别结果');
      else ctx.log(`话题：${got.join(' ')}`);
    }
    ctx.log(`描述：${p.body.length} 字`);
    await avoidLocation(ctx);
    if (ctx.schedule) await schedule(ctx);
    if (ctx.cover('3x4') || ctx.cover('4x3')) ctx.note('视频上传后自动补封面');
  },

  uploadDone: uploadDone('channels'),
  readBack: `[${SHORT}?.value,${EDITOR}?.innerText]`,

  // 视频传完后：前台顺序设置个人主页卡片 3:4、分享卡片 4:3，严格限定在当前可见弹窗内传图与确认，避免 3:4 残留隐藏 input 导致 4:3 传空
  async afterUpload(ctx) {
    const T = ctx.tabId;
    ctx._doneCovers = ctx._doneCovers || new Set();
    await ctx.withFocus(async () => {
      // 优先找当前可见弹窗内部的 image input；避免命中已关闭的 3:4 弹窗残留 input
      const ACTIVE_DIALOG = `(()=>{
        const root = ${R};
        const ds = [...root.querySelectorAll('.weui-desktop-dialog, [class*=cover-dialog], [class*=crop-dialog], [class*=dialog__wrp], [class*=modal]')].filter(d => {
          const st = getComputedStyle(d);
          if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
          const r = d.getBoundingClientRect();
          return r.width > 200 && r.height > 150;
        });
        return ds.at(-1) || null;
      })()`;

      const VISIBLE_IMG = `(()=>{
        const root = ${R};
        const dlg = ${ACTIVE_DIALOG};
        const pick = (scope) => [...scope.querySelectorAll('input[type=file]')].filter(i => {
          if (!/image|png|jpg|jpeg/i.test(i.accept || '')) return false;
          let p = i.parentElement;
          while (p && p !== scope) {
            const st = getComputedStyle(p);
            if (st.display === 'none' || st.visibility === 'hidden') return false;
            p = p.parentElement;
          }
          return true;
        });
        if (dlg) {
          const inDlg = pick(dlg);
          if (inDlg.length) return inDlg.at(-1);
          const anyInDlg = [...dlg.querySelectorAll('input[type=file]')].filter(i => /image|png|jpg|jpeg/i.test(i.accept || ''));
          if (anyInDlg.length) return anyInDlg.at(-1);
        }
        return null;
      })()`;

      const VISIBLE_CONFIRM = `(()=>{
        const root = ${R};
        const scope = ${ACTIVE_DIALOG}; if (!scope) return null;
        const btns = [...scope.querySelectorAll('button, a, .weui-desktop-btn, [role=button]')].filter(e => {
          const st = getComputedStyle(e);
          if (st.display === 'none' || st.visibility === 'hidden') return false;
          const r = e.getBoundingClientRect();
          if (r.width < 20 || r.height < 16) return false;
          if (e.disabled || /disabled/.test(e.className || '')) return false;
          const t = (e.innerText || e.textContent || '').trim();
          return /^(确认|确定|完成)$/.test(t);
        });
        return btns.find(b => /primary/.test(b.className || '')) || btns.at(-1) || null;
      })()`;

      const set = async (wrap, file, label, key) => {
        if (ctx._doneCovers.has(key)) return;
        if (!await waitFor(T, `!(${ACTIVE_DIALOG})`, 3000, 150)) throw new Error('请先关闭原有封面弹窗，再只补封面');
        const source = `(()=>{const el=${R}.querySelector('${wrap}');if(!el)return '';
          const img=el.querySelector('img');return img?.currentSrc||img?.src||el.querySelector('[style*=background-image]')?.style.backgroundImage||''})()`;
        const before = await evaluate(T, source);
        const edit = `(${R}.querySelector('${wrap} .edit-btn') || ${R}.querySelector('${wrap} [class*=edit], ${wrap} .cover-edit'))`;
        const opened = await evaluate(T, `(()=>{const e=${edit};
          if(!e?.getClientRects().length || e.disabled || !e.innerText.includes('编辑'))return false;
          e.scrollIntoView({block:'center',behavior:'instant'});e.click();return true})()`);
        if (!opened) throw new Error(`找不到${label}的编辑按钮`);
        const bubble = `(${byText('直接编辑', R)} || ${byText('更换封面', R)} || ${byText('上传封面', R)} || ${byText('本地上传', R)})`;
        const step = await waitFor(T, `(${VISIBLE_IMG})?'input':(${bubble})?'bubble':false`, 7000, 160);
        if (!step) throw new Error(`${label}编辑框没有打开`);
        if (step === 'bubble') {
          // Mouse movement can dismiss this popover. Click its own control in
          // place, never the adjacent “使用素材” or the main publish button.
          const clicked = await evaluate(T, `(()=>{const e=${bubble};
            if (!e?.getClientRects().length || !/^(直接编辑|更换封面|上传封面|本地上传)$/.test(e.innerText.trim())) return false;
            e.click();return true})()`);
          if (!clicked) throw new Error(`${label}编辑入口已变化，请在原页检查`);
        }
        if (!await waitFor(T, `!!(${VISIBLE_IMG})`, 8000, 160)) throw new Error(`${label}编辑框没有打开`);
        await setFiles(T, VISIBLE_IMG, [file]);
        const next = byText('下一步', ACTIVE_DIALOG);
        await sleep(250);
        if (await waitFor(T, `!!(${next})||!!(${VISIBLE_CONFIRM})`, 7500, 180)) {
          if (await evaluate(T, `!!(${next})`)) await click(T, next);
        }
        const ready = `!!(${VISIBLE_CONFIRM}) && !/上传中|正在上传|正在处理/.test((${ACTIVE_DIALOG})?.innerText||'')`;
        if (!await waitFor(T, ready, 12000, 160) || !await click(T, VISIBLE_CONFIRM)) throw new Error(`${label}找不到可用的确认按钮`);
        if (!await waitFor(T, `!(${ACTIVE_DIALOG})&&!!${source}&&${source}!==${JSON.stringify(before)}`, 10000, 180)) {
          throw new Error(`${label}未回读到新封面，请保留原页`);
        }
        ctx.coverDone?.(key);
        ctx._doneCovers.add(key);
        ctx.log(`${label}：已设置`);
      };

      const v = ctx.cover('3x4'), h = ctx.cover('4x3');
      if (v) await set('.vertical-cover-wrap', v, '个人主页卡片 3:4', '3x4');
      if (h) await set('.horizon-cover-wrap', h, '分享卡片 4:3', '4x3');
    });
  },

  // 发布后回传状态：视频号作品没有网页链接，只记状态和时间
  links: {
    url: 'https://channels.weixin.qq.com/platform/post/list',
    ready: `!!(document.querySelector('wujie-app')?.shadowRoot?.querySelector('.post-feed-item'))`,
    async collect(T, p) {
      const first = p.body.split('\n')[0].trim();
      const text = await evaluate(T, `(()=>{const c=[...${R}.querySelectorAll('.post-feed-item')].find(c=>c.innerText.trim().startsWith(${JSON.stringify(first)})); return c?c.innerText:null})()`);
      if (!text) return null;
      const m = text.match(/将于\s*(\d{4}年\d{2}月\d{2}日\s*\d{2}:\d{2})/) || text.match(/(\d{4}年\d{2}月\d{2}日\s*\d{2}:\d{2})/);
      return { status: /将于/.test(text) ? '定时' : '已发布', url: '', time: m ? m[1] : '', note: '视频号作品没有网页链接' };
    },
  },
};
