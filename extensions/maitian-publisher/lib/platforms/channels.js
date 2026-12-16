import { evaluate, setFiles, sleep, waitFor, insertText, focusEnd, typeLines, pressKey, click, byText, fire } from '../cdp.js';
import { checkTitle } from './common.js';

// 视频号助手的表单通常在 wujie 微前端的 Shadow DOM 里，安全兜底回退到 document 防空指针
const R = `(document.querySelector('wujie-app')?.shadowRoot || document)`;
const VIDEO_INPUT = `(${R}.querySelector('input[type=file][accept^=video]') || [...${R}.querySelectorAll('input[type=file]')].find(i=>/video|mp4/i.test(i.accept||'')))`;
const SHORT = `(${R}.querySelector('input[placeholder="填写短标题有机会获得更多流量"]') || ${R}.querySelector('input[placeholder*="短标题"], input[placeholder*="标题"]'))`;
const EDITOR = `(${R}.querySelector('.input-editor') || ${R}.querySelector('[contenteditable="true"]'))`;
const IMG = `[...${R}.querySelectorAll('input[type=file]')].find(i=>/image/.test(i.accept||''))`;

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
    await setFiles(T, VIDEO_INPUT, [ctx.video]);
    ctx.log('视频开始上传');
    if (!await waitFor(T, `!!${SHORT} && !!${EDITOR}`, 30000, 300)) throw new Error('上传后没有出现表单');
    await sleep(600);

    await evaluate(T, `${SHORT}.focus()`);
    await insertText(T, p.shortTitle);
    await sleep(300);
    await checkTitle(ctx, `${SHORT}.value`, p.shortTitle, '短标题');

    await focusEnd(T, EDITOR);
    await typeLines(T, p.body);
    // 话题直接输入「#话题 」就会高亮，不用选联想
    if (p.topics && p.topics.length) {
      await pressKey(T, 'Enter');
      for (const t of p.topics) { await insertText(T, '#' + t + ' '); await sleep(400); }
      const got = await evaluate(T, `[...${EDITOR}.querySelectorAll('.topic, [class*=topic]')].map(e=>e.innerText.trim())`);
      ctx.log(`话题：${got.join(' ')}`);
    }
    ctx.log(`描述：${p.body.length} 字`);
    if (ctx.schedule) await schedule(ctx);
    ctx.note('封面要等视频上传完才能设置，传完会自动补上');
  },

  uploadDone: `(()=>{const root=${R}; const t=(root.textContent||''); return !/取消上传|上传中|正在上传/.test(t) && (t.includes('重新上传') || t.includes('删除') || !!root.querySelector('.vertical-cover-wrap .edit-btn, .horizon-cover-wrap .edit-btn, video'))})()`,

  // 视频传完后：前台顺序设置个人主页卡片 3:4、分享卡片 4:3，记录已完成项避免重试时冲突
  async afterUpload(ctx) {
    const T = ctx.tabId;
    ctx._doneCovers = ctx._doneCovers || new Set();
    await ctx.withFocus(async () => {
      const VISIBLE_IMG = `[...${R}.querySelectorAll('input[type=file]')].filter(i=>/image|png|jpg|jpeg/i.test(i.accept||'')).at(-1)`;
      const VISIBLE_CONFIRM = `(()=>{
        const root = ${R};
        const btns = [...root.querySelectorAll('button, a, .weui-desktop-btn, [role=button]')].filter(e => {
          if (!e.getClientRects().length) return false;
          if (e.disabled || /disabled/.test(e.className || '')) return false;
          const t = (e.innerText || e.textContent || '').trim();
          return /^(确认|确定|完成)$/.test(t);
        });
        // 优先点弹窗内的主按钮
        return btns.find(b => /primary/.test(b.className || '')) || btns.at(-1) || null;
      })()`;

      const set = async (wrap, file, label, key) => {
        if (ctx._doneCovers.has(key)) return;
        const editExpr = `${R}.querySelector('${wrap} .edit-btn') || ${R}.querySelector('${wrap} [class*=edit], ${wrap} .cover-edit')`;
        await evaluate(T, `(()=>{const el=${editExpr}; if(el) el.scrollIntoView({block:'center'}); return !!el})()`);
        await sleep(300);
        let clicked = await click(T, editExpr);
        if (!clicked) clicked = await fire(T, editExpr);
        if (!clicked) throw new Error(`找不到${label}的「编辑」按钮`);
        await sleep(1000);

        // 分享卡片 4:3 点击后可能会先弹「使用此素材作为封面？」气泡，点「直接编辑」或「更换封面」进入真正裁剪弹窗
        for (const bubbleTxt of ['直接编辑', '更换封面', '本地上传', '上传封面']) {
          const hit = await click(T, byText(bubbleTxt, R)).catch(() => false);
          if (hit) { await sleep(900); break; }
        }

        if (!await waitFor(T, `!!${VISIBLE_IMG}`, 15000, 350)) throw new Error(`${label}编辑框没有打开`);
        await sleep(700);
        await setFiles(T, VISIBLE_IMG, [file]);

        // 等待图片加载完成且「确认/确定」主按钮可点击
        if (!await waitFor(T, `!!${VISIBLE_CONFIRM}`, 18000, 400)) throw new Error(`${label}编辑框里找不到可用的「确认」按钮`);
        await sleep(1200);
        const okClick = (await click(T, VISIBLE_CONFIRM)) || (await fire(T, VISIBLE_CONFIRM));
        if (!okClick) throw new Error(`${label}点击「确认」失败`);
        await sleep(2200);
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
