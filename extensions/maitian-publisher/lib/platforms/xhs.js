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
    await setFiles(T, VIDEO_INPUT, [ctx.video]);
    ctx.log('视频开始上传');
    if (!await waitFor(T, `!!${TITLE}`, 30000, 300)) throw new Error('上传后没有出现笔记表单');
    await sleep(600);
    await click(T, byText('我知道了'));   // 「PK 封面」引导弹窗，有就关掉

    await setValue(T, TITLE, p.title);
    await sleep(300);
    await checkTitle(ctx, `${TITLE}.value`, p.title);

    await focusEnd(T, EDITOR);
    await typeLines(T, p.body);
    if (p.topics && p.topics.length) {
      await pressKey(T, 'Enter'); await pressKey(T, 'Enter');
      // 精准定位小红书话题联想弹层里的选项，绝不误点页面其他无关的 .item 元素；每次点击后验证 a.tiptap-topic 数量是否真正增加
      const XHS_TOPIC_ITEMS = `(()=>{
        const exact = [...document.querySelectorAll('#creator-editor-topic-container .item, [class*=topic-list] .item, [class*=topic-suggest] .item, [class*=mention] .item, .ql-mention-list-item, [class*=topic-popover] [class*=item]')].filter(e => e.getClientRects().length);
        if (exact.length) return exact;
        return [...document.querySelectorAll('.item')].filter(e => {
          if (!e.getClientRects().length) return false;
          const txt = (e.innerText || '').trim();
          return txt.startsWith('#') || /浏览|参与|话题/.test(txt);
        });
      })()`;
      const XHS_TOPIC_COUNT = `(${EDITOR}?.querySelectorAll('a.tiptap-topic, [data-type="topic"], .tiptap-topic, a[data-topic]').length || 0)`;
      const picked = await pickTopics(ctx, p.topics, XHS_TOPIC_ITEMS, {
        editorExpr: EDITOR,
        countExpr: XHS_TOPIC_COUNT,
      });
      ctx.log(`话题：${picked.join('、') || '无'}`);
    }
    const len = await evaluate(T, `${EDITOR}.innerText.length`);
    ctx.log(`正文：${p.body.length} 字（编辑器 ${len}）`);
    if (ctx.schedule) await schedule(ctx);
    ctx.note('封面要等视频上传完才能设置，传完会自动补上');
  },

  uploadDone: `(()=>{const t=document.body?.innerText||''; return !/上传中|取消上传|正在上传/.test(t) && (t.includes('重新上传') || t.includes('上传成功') || !!document.querySelector('.cover .default, .cover-edit-entry-text'))})()`,

  // 视频传完后：前台悬停封面 → 打开封面编辑器 → 自动切「上传封面」→ 上传 3:4 → 裁剪 3:4 → 完成
  async afterUpload(ctx) {
    const T = ctx.tabId;
    const cover = ctx.cover('3x4');
    if (!cover) return;
    await ctx.withFocus(async () => {
      const COVER_BOX = `(document.querySelector('.cover .default') || document.querySelector('.cover-container, [class*=cover-wrapper], .cover'))`;
      const EDIT_BTN = `(document.querySelector('.cover-edit-entry-text') || ${byText('编辑封面')} || ${byText('设置封面')} || ${byText('修改封面')} || ${byText('选择封面')})`;
      const IMG = `([...document.querySelectorAll('input[type=file]')].filter(i=>/image|png|jpg|jpeg|webp/i.test(i.accept||'')).at(-1) || [...document.querySelectorAll('[class*=modal] input[type=file], [class*=dialog] input[type=file], .d-modal input[type=file]')].at(-1))`;

      if (await evaluate(T, `!!${COVER_BOX}`)) {
        await hover(T, COVER_BOX).catch(() => {});
        await sleep(500);
      }
      let opened = await click(T, EDIT_BTN);
      if (!opened) {
        opened = await evaluate(T, `(()=>{const b=${EDIT_BTN}; if(!b) return false; b.click(); return true})()`);
      }
      if (!opened) throw new Error('找不到「编辑封面」入口');
      await sleep(1000);

      // 新版小红书封面弹窗可能默认停在「截取视频帧」页签，需要先点「上传封面 / 本地上传」才会渲染图片 input
      let hasImg = await waitFor(T, `!!${IMG}`, 4000, 300);
      if (!hasImg) {
        for (const tabText of ['上传封面', '本地上传', '上传图片', '更换封面']) {
          if (await click(T, byText(tabText))) { await sleep(800); break; }
        }
        hasImg = await waitFor(T, `!!${IMG}`, 15000, 350);
      }
      if (!hasImg) throw new Error('封面编辑器没有打开（未找到图片上传框）');
      await sleep(700);
      await setFiles(T, IMG, [cover]);
      await sleep(3000);
      await click(T, byText('裁剪')).catch(() => {});
      await sleep(800);
      await click(T, `(${byText('3:4')})?.parentElement || ${byText('3:4')}`).catch(() => {});
      await sleep(1000);
      const done = (await click(T, byText('完成'))) || (await click(T, byText('确定'))) || (await click(T, byText('确认')));
      if (!done) throw new Error('封面编辑器里找不到「完成/确定」');
      await sleep(2200);
      const ok = await evaluate(T, `document.body.innerText.includes('封面效果评估通过')`).catch(() => false);
      ctx.log(`封面：3:4${ok ? '（平台评估通过）' : ''}`);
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
