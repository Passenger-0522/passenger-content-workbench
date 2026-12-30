import { uploadDone } from './upload-status.js';
import { startVideo, waitForForm, beginBody, review } from './common.js';
import { evaluate, setFiles, sleep, waitFor, setValue, focusEnd, typeLines, pressKey, hover, click, byText, fire, insertText } from '../cdp.js';
import { pickTopics, checkTitle } from './common.js';

const VIDEO_INPUT = `([...document.querySelectorAll('input[type=file]')].find(i=>/mp4|video/i.test(i.accept||'')) || document.querySelector('.upload-input[type=file], input[type=file]'))`;
const TITLE = `(document.querySelector('input[placeholder="填写标题会有更多赞哦"]') || document.querySelector('input[placeholder*="填写标题"], input[placeholder*="标题"]'))`;
const EDITOR = `(document.querySelector('.tiptap.ProseMirror') || document.querySelector('[contenteditable="true"].ql-editor, [contenteditable="true"][role="textbox"], [contenteditable="true"]'))`;

// 定时发布：打开开关，在日期框里直接输入「2026-11-05 18:00」
async function schedule(ctx) {
  const T = ctx.tabId, s = ctx.schedule;
  const SW = `document.querySelector('.post-time-switch-container .d-switch-simulator')`;
  const IN = `document.querySelector('.post-time-wrapper .d-datepicker-input-filter input')`;
  if (!await evaluate(T, `!!${SW}`)) { ctx.fail('找不到定时发布开关'); return; }
  if (!await evaluate(T, `${SW}.classList.contains('checked')`)) await fire(T, SW);
  if (!await waitFor(T, `!!${IN}`, 5000)) { ctx.fail('定时发布的时间框没出现'); return; }
  await evaluate(T, `(()=>{const i=${IN}; i.focus(); i.select(); return 1})()`);
  await insertText(T, s.text); await sleep(400);
  await pressKey(T, 'Enter'); await sleep(500);
  await evaluate(T, `${IN}.blur()`); await sleep(500);
  const got = await evaluate(T, `${IN}.value`);
  if (got === s.text) ctx.log(`定时发布：${got}`);
  else ctx.fail(`定时没设对：页面上是「${got}」，应该是「${s.text}」`);
}

export default {
  id: 'xhs',
  name: '小红书',
  url: 'https://creator.xiaohongshu.com/publish/publish?source=official&target=video',
  ready: `!!${VIDEO_INPUT}`,

  async fill(ctx) {
    const { tabId: T, p } = ctx;
    await startVideo(ctx, VIDEO_INPUT);
    await waitForForm(ctx, `!!${TITLE} && !!${EDITOR}`);
    await click(T, byText('我知道了'));   // 「PK 封面」引导弹窗，有就关掉

    await setValue(T, TITLE, p.title);
    await checkTitle(ctx, `${TITLE}.value`, p.title);

    if (await beginBody(ctx, EDITOR, p.body || '')) await typeLines(T, p.body || '');
    if (p.topics && p.topics.length) {
      await pressKey(T, 'Enter'); await pressKey(T, 'Enter');
      // 精准定位小红书话题联想弹层里的选项，绝不误点页面其他无关的 .item 元素；每次点击后验证 a.tiptap-topic 数量是否真正增加
      const XHS_TOPIC_ITEMS = `(()=>{
        const exact = [...document.querySelectorAll('#creator-editor-topic-container .item, [class*=topic-list] .item, [class*=topic-suggest] .item, [class*=mention] .item, .ql-mention-list-item, [class*=topic-popover] [class*=item]')].filter(e => e.getClientRects().length);
        return exact;
      })()`;
      const XHS_TOPIC_COUNT = `(${EDITOR}?.querySelectorAll('a.tiptap-topic, [data-type="topic"], .tiptap-topic, a[data-topic]').length || 0)`;
      const picked = await pickTopics(ctx, p.topics, XHS_TOPIC_ITEMS, {
        editorExpr: EDITOR,
        countExpr: XHS_TOPIC_COUNT,
        loadingExpr: `[...document.querySelectorAll('.tippy-content, #creator-editor-topic-container')].some(e => e.getClientRects().length && e.innerText.trim().startsWith('加载中'))`,
      });
      ctx.log(`话题：${picked.join('、') || '无'}`);
    }
    const len = await evaluate(T, `${EDITOR}.innerText.length`);
    ctx.log(`正文：${p.body.length} 字（编辑器 ${len}）`);
    if (ctx.schedule) await schedule(ctx);
    if (ctx.cover('3x4')) ctx.note('视频上传后自动补竖封面');
  },

  uploadDone: uploadDone('xhs'),
  readBack: `[${TITLE}?.value,${EDITOR}?.innerText]`,

  // 视频传完后：前台悬停封面左侧缩略图（避开右侧AI推荐区）→ 打开封面编辑器 → 上传 3:4 → 强制切「裁剪」→ 选中并回读确认 3:4 生效 → 完成
  async afterUpload(ctx) {
    const T = ctx.tabId;
    const cover = ctx.cover('3x4');
    if (!cover) return;
    await ctx.withFocus(async () => {
      // 严禁悬停整个 .cover / .cover-container（宽 632px，中心会落到右侧 AI 推荐封面区导致 hover 失效）
      const COVER_THUMB = `(document.querySelector('.cover .default') || document.querySelector('.cover > div:first-child') || document.querySelector('[class*=cover-box]'))`;
      // 严禁兜底 byText('设置封面')——那会点到封面区上方的静态标题文字！
      const EDIT_BTN = `(document.querySelector('.cover-edit-entry-text') || document.querySelector('.cover-edit-stack') || ${byText('编辑封面')} || ${byText('修改封面')} || ${byText('更换封面')})`;
      const DIALOG = `([...document.querySelectorAll('.d-modal.cover-modal')].find(d=>d.getClientRects().length&&d.innerText.includes('设置封面')) ||
        [...document.querySelectorAll('[role=dialog],[class*=modal],[class*=dialog],[class*=cover-editor],.d-modal')]
        .filter(d=>d.getClientRects().length&&getComputedStyle(d).visibility!=='hidden' &&
          /上传封面|上传图片|本地上传|裁剪|截取视频帧/.test(d.innerText)).at(-1))`;
      const IMG = `[...(${DIALOG}?.querySelectorAll('input[type=file]')||[])]
        .filter(i=>/image|png|jpe?g|webp/i.test(i.accept||'')).at(-1)`;
      const src = `(()=>{const t=${COVER_THUMB};return t?.style.backgroundImage||t?.src||t?.querySelector('img:not(.coverDetectTag)')?.src||''})()`;
      const before = await evaluate(T, src);
      if (!await evaluate(T, `!!(${DIALOG})`)) {
        await hover(T, COVER_THUMB).catch(() => {});
        if (!await waitFor(T, `!!(${EDIT_BTN})`, 3500, 140) || !await click(T, EDIT_BTN)) throw new Error('找不到「编辑封面」入口');
      }
      if (!await waitFor(T, `!!(${DIALOG})`, 5000, 150)) throw new Error('小红书封面弹窗未显示');
      if (!await evaluate(T, `!!(${IMG})`)) {
        for (const text of ['上传封面', '本地上传', '上传图片', '更换封面']) {
          if (await click(T, byText(text, DIALOG))) break;
        }
      }
      if (!await waitFor(T, `!!(${IMG})`, 7000, 160)) throw new Error('封面编辑器没有图片上传框');
      await setFiles(T, IMG, [cover]);
      const crop = byText('裁剪', DIALOG);
      if (await waitFor(T, `!!(${crop})`, 4500, 160)) await click(T, crop);
      const ratio = `[...(${DIALOG}?.querySelectorAll('.ratio-option,[role=radio]')||[])]
        .find(e=>e.getClientRects().length&&e.innerText.trim().replace('：',':')==='3:4')`;
      const active = `(()=>{const e=${ratio};return !!(e?.classList.contains('active')||e?.getAttribute('aria-checked')==='true')})()`;
      if (!await waitFor(T, `!!(${ratio})`, 1600, 160)) {
        // The uploader can reset the sidebar to AI editing after loading a photo.
        const openCrop = `(()=>{const d=${DIALOG}; if(!d)return false;
          const tabs=[...d.querySelectorAll('.items .item')].filter(e=>e.getClientRects().length&&e.innerText.trim()==='裁剪');
          if(tabs.length!==1||d.querySelector('.crop-panel'))return false;
          tabs[0].click();return true})()`;
        await evaluate(T,openCrop);
        if (!await waitFor(T, `!!(${ratio})`, 6000, 160)) throw new Error('未找到 3:4 比例选项');
      }
      if (!await evaluate(T, active)) await click(T, ratio);
      if (!await waitFor(T, active, 4000, 150)) throw new Error('竖版裁剪未切到 3:4，已保留原页');
      const done = `[...(${DIALOG}?.querySelectorAll('button,[role=button],.d-button')||[])]
        .find(e=>e.getClientRects().length && /^(完成|确定|确认)$/.test(e.innerText.trim()) && !e.disabled && !/disabled|loading/.test(e.className))`;
      if (!await waitFor(T, `!!(${done})&&!/上传中|正在上传/.test(${DIALOG}?.innerText||'')`, 8000, 180) ||
          !await click(T, done)) throw new Error('封面弹窗没有可用的完成按钮');
      if (!await waitFor(T, `!(${DIALOG})`, 8000, 160)) throw new Error('小红书裁剪弹窗没有关闭');
      const ok = await waitFor(T, `(!!${src}&&${src}!==${JSON.stringify(before)})||document.body.innerText.includes('封面效果评估通过')`, 4000, 200);
      if (!ok) review(ctx, '已选择 3:4，请核对小红书封面缩略图');
      else { ctx.coverDone?.('3x4'); ctx.log('已回读 3:4 封面'); }
    });
  },

  // 发布后回传链接：笔记管理页的卡片里埋着笔记 ID
  links: {
    url: 'https://creator.xiaohongshu.com/new/note-manager',
    ready: `document.querySelectorAll('.note-card').length > 0`,
    async collect(T, p, b) {
      // 先按标题找；标题在平台上改过就按定时时间找（只认唯一一条）。只读页面，不调接口
      const at = b && b.schedule ? new Date(Date.parse(b.schedule) + 8 * 3600e3).toISOString().slice(0, 16).replace('T', ' ') : '';
      const c = await evaluate(T, `(()=>{const all=[...document.querySelectorAll('.note-card')];let c=all.find(c=>((c.querySelector('.note-card__title')||{}).innerText||'').trim()===${JSON.stringify(p.title)});
        if(!c&&${JSON.stringify(at)}){const hit=all.filter(c=>c.innerText.includes(${JSON.stringify(at)}));if(hit.length===1)c=hit[0]}
        if(!c) return null; let id=''; try{id=JSON.parse(c.getAttribute('data-impression')).noteTarget.value.noteId}catch(e){}
        return {id, text:c.innerText}})()`);
      if (!c || !c.id) return null;
      const time = (c.text.match(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/) || [''])[0];
      return { status: /定时发布/.test(c.text) ? '定时' : /审核/.test(c.text) ? '审核中' : '已发布', url: `https://www.xiaohongshu.com/explore/${c.id}`, time };
    },
  },
};
