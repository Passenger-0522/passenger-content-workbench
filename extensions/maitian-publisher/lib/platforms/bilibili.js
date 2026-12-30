import { uploadDone } from './upload-status.js';
import { startVideo, waitForForm, beginBody, review } from './common.js';
import { evaluate, setFiles, insertText, pressKey, sleep, waitFor, setValue, byText, click, fire } from '../cdp.js';
import { checkTitle } from './common.js';

// 严格匹配 B站视频上传框，绝不退回匹配页面其他无关的 image/字幕 file input
const VIDEO_INPUT = `(document.querySelector('.bcc-upload-wrapper input[type=file]') || [...document.querySelectorAll('input[type=file]')].find(i=>/mp4|video|flv|mov/i.test(i.accept||'')))`;
const TITLE = `(document.querySelector('input[placeholder="请输入稿件标题"]') || document.querySelector('input[placeholder*="稿件标题"], input[placeholder*="标题"]'))`;
const TAG_INPUT = `(document.querySelector('input[placeholder="按回车键Enter创建标签"]') || document.querySelector('input[placeholder*="创建标签"], input[placeholder*="标签"]'))`;
const TAGS = `[...document.querySelectorAll('.tag-pre-wrp .label-item-v2-content')].map(e=>e.innerText.trim())`;

// 主封面槽里出现了真图（不再是「添加主封面」的空位）
const COVER_PREVIEW = `(()=>{const root=document.querySelector('.cover-module-main');
  if(!root)return '';
  const image=[...root.querySelectorAll('img')].find(i=>i.getClientRects().length && i.src && !/empty|placeholder/i.test(i.src));
  if(image)return image.currentSrc||image.src;
  const bg=[...root.querySelectorAll('.cover-slot,[class*=preview],[class*=cover-img]')].find(e=>e.getClientRects().length && getComputedStyle(e).backgroundImage!=='none');
  return bg ? getComputedStyle(bg).backgroundImage : ''})()`;
const MODAL = `(()=>{
  const visible=e=>e?.getClientRects().length && getComputedStyle(e).visibility!=='hidden';
  const candidates=[...document.querySelectorAll('[role=dialog],[class*=cover-modal],[class*=cover-dialog],[class*=bcc-dialog],[class*=cover-maker],.cover-editor')];
  const known=candidates.filter(e=>visible(e)&&e.querySelector('input[type=file]')&&/封面|裁剪/.test(e.innerText)).at(-1);
  if(known)return known;
  let p=[...document.querySelectorAll('div,span,h3')].find(e=>!e.childElementCount && e.textContent.trim()==='封面制作' && visible(e));
  for(let i=0;i<8&&p&&p!==document.body;i++,p=p.parentElement)if(p.querySelector('input[type=file]'))return p;
  return null})()`;
const IMG_INPUT = `[...(${MODAL}?.querySelectorAll('input[type=file]')||[])].find(i=>/image|png|jpe?g/.test(i.accept))`;
const CONFIRM = `[...(${MODAL}?.querySelectorAll('button,[role=button],.bcc-button')||[])].find(e=>
  /^(完成|确认|确定)$/.test(e.innerText.trim())&&e.getClientRects().length&&!e.disabled&&!/disabled|loading/.test(e.className))`;
async function setCover(T, file) {
  const before = await evaluate(T, COVER_PREVIEW);
  if (!await evaluate(T, `!!(${MODAL})`)) {
    const entry = `[...document.querySelectorAll('.cover-module-main .cover-empty,.cover-module-main .cover-slot,.cover-module-main .edit-text')].find(e=>e.getClientRects().length)`;
    if (!await click(T, entry)) throw new Error('找不到封面制作入口');
  }
  if (!await waitFor(T, `!!(${IMG_INPUT})`, 6500, 160)) throw new Error('没有找到封面弹窗里的图片框');
  const sync = `(()=>{const c=${MODAL}?.querySelector('.operation .sync'); const i=c?.querySelector('input');
    if(i&&!i.checked)(c.querySelector('label.sync-checkbox')||i).click();return i?.checked||false})()`;
  await evaluate(T, sync);
  await setFiles(T, IMG_INPUT, [file]);
  const ready = `!!(${CONFIRM})&&!${MODAL}?.querySelector('[aria-busy=true],.uploading,.loading:not([style*="display: none"])')`;
  await sleep(400);
  if (!await waitFor(T, ready, 12000, 200)) throw new Error('B 站封面未载入，请检查裁剪框');
  await evaluate(T, sync);
  if (!await click(T, CONFIRM)) throw new Error('封面弹窗里找不到完成按钮');
  const applied = await waitFor(T, `!${MODAL}&&!!${COVER_PREVIEW}&&${COVER_PREVIEW}!==${JSON.stringify(before)}`, 10000, 220);
  if (!applied) throw new Error('没看到更新后的封面，请检查 B 站原页');
}

const TC = '.time-container';
async function schedule(ctx) {
  const T = ctx.tabId, s = ctx.schedule;
  await evaluate(T, `(()=>{const w=document.querySelector('${TC} .switch-container'); if(!w.classList.contains('switch-container-active')) w.click(); return 1})()`);
  if (!await waitFor(T, `!!document.querySelector('${TC} .date-picker-date')`, 5000)) { ctx.fail('定时发布的开关没打开'); return; }
  const tz = await evaluate(T, `(document.querySelector('${TC} .bcc-select-input-inner')||{}).value||''`);
  if (!/UTC\+08:00/.test(tz)) ctx.note(`B 站定时的时区是「${tz}」，不是北京时间，请检查`);

  await fire(T, `document.querySelector('${TC} .date-picker-date')`); await sleep(500);
  const want = `${s.y}年${s.m}月`;
  for (let i = 0; i < 3; i++) {
    const title = await evaluate(T, `(document.querySelector('${TC} .date-picker-nav-title')||{}).textContent||''`);
    if (title.trim() === want) break;
    await fire(T, `document.querySelector('${TC} .next-btn-day')`); await sleep(400);
  }
  await fire(T, `[...document.querySelectorAll('${TC} .date-wrp .date-item, ${TC} .date-wrp .date-item-selected')].find(e=>e.textContent.trim()==='${s.d}')`);
  await sleep(500);

  await fire(T, `document.querySelector('${TC} .date-picker-timer')`); await sleep(500);
  const col = (i, v) => `[...(document.querySelectorAll('${TC} .time-picker-panel-select-wrp')[${i}]||{children:[]}).children].find(e=>e.textContent.trim()==='${String(v).padStart(2, '0')}')`;
  await fire(T, col(0, s.hh)); await sleep(400);
  await fire(T, col(1, s.mm)); await sleep(400);
  await fire(T, `document.querySelector('${TC} .date-picker-timer')`); await sleep(400);   // 收起时间面板

  const got = await evaluate(T, `[...document.querySelectorAll('${TC} .date-show')].map(e=>e.textContent.trim()).join(' ')`);
  if (got === s.text) ctx.log(`定时发布：${got}`);
  else ctx.fail(`定时没设对：页面上是「${got}」，应该是「${s.text}」`);
}

export default {
  id: 'bilibili',
  name: 'B 站',
  url: 'https://member.bilibili.com/platform/upload/video/frame',
  ready: `!!${VIDEO_INPUT}`,

  async fill(ctx) {
    const { tabId: T, p } = ctx;
    await startVideo(ctx, VIDEO_INPUT);
    await waitForForm(ctx, `!!${TITLE}`);
    await setValue(T, TITLE, p.title);
    await checkTitle(ctx, `${TITLE}.value`, p.title);

    const desc = await evaluate(T, `(()=>{const ed=[...document.querySelectorAll('.ql-editor')].find(e=>(e.dataset.placeholder||'').startsWith('填写更全面'));
      const q=ed && ed.closest('.ql-container').__quill; if(!q) return null; q.setText(${JSON.stringify(p.desc)}); return ed.innerText.length})()`);
    if (desc == null) ctx.fail('简介编辑器没找到，简介没有填');
    else ctx.log(`简介：${p.desc.length} 字`);

    // 标签：先快速删掉自动生成的，再事件驱动逐个输入（从 ~18s 提速到 ~2s）
    for (let i = 0; i < 12; i++) {
      const n = await evaluate(T, `(()=>{const c=document.querySelector('.tag-pre-wrp .label-item-v2-container svg.close'); if(!c) return 0; c.dispatchEvent(new MouseEvent('click',{bubbles:true})); return 1})()`);
      if (!n) break; await sleep(100);
    }
    const skipped = [];
    for (const t of p.tags || []) {
      const before = (await evaluate(T, TAGS)).length;
      await evaluate(T, `${TAG_INPUT}.focus()`);
      await insertText(T, t); await sleep(120);
      await pressKey(T, 'Enter');
      const added = await waitFor(T, `${TAGS}.length > ${before}`, 1200, 120);
      if (!added) {
        skipped.push(t);
        await setValue(T, TAG_INPUT, '');
      }
    }
    const got = await evaluate(T, TAGS);
    ctx.log(`标签：${got.join('、')}`);
    if (skipped.length) review(ctx, `B 站拒收、已跳过的标签：${skipped.join('、')}`);
    // 分区：固定「人工智能」（2026-11-13 麦当），publish.json 可用 p.category 覆盖
    const cat = p.category;
    const CUR = `(document.querySelector('.video-human-type .select-item-cont')?.innerText||'').trim()`;
    if (cat && await evaluate(T, CUR) !== cat) {
      await evaluate(T, `document.querySelector('.video-human-type .select-controller')?.click()`); await sleep(800);
      await evaluate(T, `[...document.querySelectorAll('.video-human-type .item-cont-main')].find(e=>e.innerText.trim()===${JSON.stringify(cat)})?.click()`); await sleep(800);
    }
    const gotCat = await evaluate(T, CUR);
    if (!cat && (!gotCat || /请选择/.test(gotCat))) review(ctx, '请核对 B 站分区');
    else if (!cat) ctx.log(`当前分区 · ${gotCat}`);
    else if (gotCat === cat) ctx.log(`分区：${cat}`); else ctx.fail(`分区没选上：页面上是「${gotCat}」，应该是「${cat}」`);
    if (ctx.schedule) await schedule(ctx);
    if (!ctx.direct) review(ctx, '请在 B 站选择创作声明');
  },

  async afterUpload(ctx) {
    const file = ctx.cover('4x3');
    if (!file || ctx._doneCovers?.has('4x3')) return;
    await ctx.withFocus(() => setCover(ctx.tabId, file));
    ctx.coverDone?.('4x3');
    ctx.log('4:3 封面已回读');
  },

  uploadDone: uploadDone('bilibili'),
  readBack: `[${TITLE}?.value,[...document.querySelectorAll('.ql-editor')].find(e=>(e.dataset.placeholder||'').startsWith('填写更全面'))?.innerText]`,

  // 发布后回传链接：稿件管理页的接口能直接拿到 BV 号、状态和定时时间
  links: {
    url: 'https://member.bilibili.com/platform/upload-manager/article',
    ready: `location.hostname === 'member.bilibili.com' && document.readyState === 'complete'`,
    async collect(T, p) {
      const list = await evaluate(T, `fetch('/x/web/archives?status=is_pubing%2Cpubed%2Cnot_pubed&pn=1&ps=30&coop=1',{credentials:'include'})
        .then(r=>r.json()).then(d=>(d.data&&d.data.arc_audits||[]).map(a=>a.Archive))`);
      const a = (list || []).find(x => x.title === p.title);
      if (!a) return null;
      const sched = a.dtime && a.dtime * 1000 > Date.now();
      return { status: sched ? '定时' : (a.state === 0 ? '已发布' : a.state_desc), url: `https://www.bilibili.com/video/${a.bvid}`, time: (sched ? a.dtime : a.ptime) * 1000 };
    },
  },
};
