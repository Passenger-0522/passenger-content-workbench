import { click, evaluate, focusEnd, insertText, setFiles, setValue, waitFor, byText } from '../cdp.js';
import { review } from './common.js';
import { wechatState } from './wechat-state.js';

// Follow the site's own "new article" action. Never construct a token URL,
// take over an existing draft, send a mass message or click "发表".
const TITLE = `document.querySelector('.title-editor__input .ProseMirror,#title-editor .ProseMirror,.ProseMirror[data-placeholder*="输入标题"],.title-editor__input[contenteditable=true],#title,input[name=title]')`;
const BODY = `([...document.querySelectorAll('#ueditor_0 .ProseMirror,.appmsg_edit_area .ProseMirror,.ProseMirror[contenteditable=true],#edui1_iframeholder [contenteditable=true]')]
  .find(e=>e!==${TITLE}&&!e.closest('.title-editor__input,#title-editor')&&e.getClientRects().length))`;
const CONTENT = `[${TITLE}?.value||${TITLE}?.innerText||'',${BODY}?.innerText||'']`;
const COVER = `document.querySelector('.appmsg_cover,.appmsg_thumb_wrap,.js_cover,[class*=cover_area]')`;
const PHOTO = `(${COVER}?.querySelector('img')?.src||${COVER}?.style?.backgroundImage||'')`;
const DIALOG = `[...document.querySelectorAll('.weui-desktop-dialog,[role=dialog],.weui-desktop-dialog__wrp,.dialog')]
  .filter(e=>e.getClientRects().length && getComputedStyle(e).visibility!=='hidden' && /图片|裁剪|封面/.test(e.innerText)).at(-1)`;

export default {
  id: 'gzh', name: '公众号', url: 'https://mp.weixin.qq.com/',
  ready: `!!(${TITLE})&&!!(${BODY})`,
  readBack: CONTENT,
  loginWall: `(${wechatState}).loginWall`,
  entry: `(()=>{const a=[...document.querySelectorAll('a[href]')].find(e=>e.origin===location.origin&&
    e.pathname.endsWith('/appmsg_edit')&&new URL(e.href).searchParams.get('isNew')==='1'&&e.getClientRects().length);
    if(a)return a;
    return [...document.querySelectorAll('[class*=new-creation] [class*=title],.new-creation__menu-item,.new-creation__menu-title,[class*=create] [role=button]')]
      .find(e=>e.getClientRects().length&&/^(文章|新建图文|写新文章|新建文章|写文章|图文消息)$/.test(e.innerText.trim()))||null})()`,
  async fill(ctx) {
    const T = ctx.tabId, p = ctx.p;
    const old = await evaluate(T, CONTENT);
    if (old.some(s => s.trim()) || await evaluate(T, `!!${BODY}?.querySelector('img,video,iframe')`)) throw new Error('公众号已载入已有草稿，已保留原文');
    if (await evaluate(T, `${TITLE}.matches('input,textarea')`)) await setValue(T, TITLE, p.title);
    else {
      if (!await focusEnd(T, TITLE)) throw new Error('公众号标题输入框未就绪');
      await insertText(T, p.title);
    }
    if (!await focusEnd(T, BODY)) throw new Error('公众号正文输入框未就绪');
    // Plain text by construction. Do not import arbitrary HTML or retrieve
    // embedded URLs from Markdown that may refer to private files.
    await insertText(T, p.body);
    ctx.log('标题和正文已填入公众号新文章');
    if (p.derivedFrom) review(ctx, '已沿用已有平台文案，请核对公众号排版');
    if (/!\[.*?\]\(|<img\b/.test(p.body)) review(ctx, '正文含配图引用，请在公众号内确认配图');
    if (ctx.schedule) review(ctx, '请在公众号内核对定时时间');
  },
  async afterUpload(ctx) {
    const T = ctx.tabId, cover = ctx.cover('235x100');
    if (!cover) { review(ctx, '尚无公众号横版封面，请在编辑页选择'); return; }
    await ctx.withFocus(async () => {
      const before = await evaluate(T, PHOTO);
      if (!await click(T, COVER)) throw new Error('未找到公众号封面入口');
      const choose = byText('从图片库选择');
      if (!await waitFor(T, `!!(${choose})`, 4000, 150) || !await click(T, choose)) throw new Error('图片库入口没有出现');
      const input = `${DIALOG}?.querySelector('.js_upload_btn_container input[type=file],input[type=file][accept*=image]')`;
      if (!await waitFor(T, `!!(${input})`, 7000, 150)) throw new Error('图片库尚未就绪');
      const images = `[...(${DIALOG}?.querySelectorAll('img')||[])].map(e=>e.src).filter(Boolean)`;
      const existing = await evaluate(T, images);
      await setFiles(T, input, [cover]);
      const fresh = `[...(${DIALOG}?.querySelectorAll('img')||[])].filter(e=>e.getClientRects().length&&e.src&&!${JSON.stringify(existing)}.includes(e.src))`;
      if (!await waitFor(T, `(${fresh}).length===1`, 12000, 200)) throw new Error('未能唯一识别新封面，请在图片库核对');
      const photo = `(${fresh})[0]`;
      if (!await evaluate(T, `!!${photo}?.closest('.selected,.is_selected,.weui-desktop-img-picker__item_selected,[aria-selected=true]')`)) {
        if (!await click(T, photo)) throw new Error('请在图片库选择刚上传的封面');
      }
      const done = `[...(${DIALOG}?.querySelectorAll('button,a.weui-desktop-btn,[role=button]')||[])].find(e=>
        !e.disabled&&!/disabled/.test(e.className)&&e.getClientRects().length&&/^(下一步|确定|完成)$/.test(e.innerText.trim()))`;
      if (!await waitFor(T, `!!(${done})`, 4000, 160) || !await click(T, done)) throw new Error('请在图片库确认封面');
      const crop = `(${DIALOG})?.innerText?.match(/裁剪|封面展示|2.35:1/)&&!!(${done})`;
      if (await waitFor(T, crop, 2400, 160)) await click(T, done);
      if (!await waitFor(T, `!(${DIALOG})&&!!${PHOTO}&&${PHOTO}!==${JSON.stringify(before)}`, 7500, 180)) throw new Error('请核对公众号的封面裁剪结果');
      ctx.coverDone?.('235x100');
      review(ctx, '已回读公众号横封面，请确认方形缩略图');
    });
  },
};
