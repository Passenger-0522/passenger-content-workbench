import { uploadDone } from './upload-status.js';
import { startVideo, waitForForm, beginBody, review } from './common.js';
import { evaluate, setFiles, sleep, waitFor, insertText, focusEnd, typeLines, pressKey, click, byText, firstByText } from '../cdp.js';
import { pickTopics, checkTitle } from './common.js';

const VIDEO_INPUT = `([...document.querySelectorAll('input[type=file]')].find(i=>/video|mp4/i.test(i.accept||'')) || document.querySelector('input[type=file]'))`;
const TITLE = `(document.querySelector('input[placeholder="填写作品标题，为作品获得更多流量"]') || document.querySelector('input[placeholder*="作品标题"], input[placeholder*="标题"]'))`;
const EDITOR = `(document.querySelector('.editor-kit-container[contenteditable=true]') || document.querySelector('.zone-container[contenteditable=true], [contenteditable=true][data-slate-editor], [contenteditable=true]'))`;
// 封面弹窗里「上传封面」那个输入框（同一弹窗里还有「生成参考图」的输入框，别传错）
const COVER_DIALOG = `[...document.querySelectorAll('.semi-modal-content,[role=dialog],[class*=cover-modal],[class*=cover-dialog]')]
  .filter(e=>e.getClientRects().length && getComputedStyle(e).visibility!=='hidden' && /上传封面|设置竖封面|选择封面/.test(e.innerText)).at(-1)`;
const COVER_INPUT = `(()=>{const d=${COVER_DIALOG};if(!d)return null;
  const inputs=[...d.querySelectorAll('input[type=file]')].filter(i=>!i.accept||/image|jpe?g|png/i.test(i.accept));
  return inputs.find(i=>{let e=i;while((e=e.parentElement)&&e!==d){
    if(!e.getClientRects().length)continue;
    if(/生成参考图/.test(e.innerText))return false;
    if(/上传封面/.test(e.innerText))return true;
  }return false}) || (inputs.length===1?inputs[0]:null)})()`;
const coverButton = text => `[...(${COVER_DIALOG}?.querySelectorAll('button,[role=button],[role=tab],span,div')||[])]
  .filter(e=>e.getClientRects().length&&e.innerText.trim()===${JSON.stringify(text)}&&!e.closest('[disabled],[aria-disabled=true],.semi-button-disabled')).at(-1)`;
const coverSources = root => `[...((${root})?.querySelectorAll('img,canvas,[style*=background-image]')||[])]
  .filter(e=>e.getClientRects().length).map(e=>e.currentSrc||e.src||e.style.backgroundImage||(e.tagName==='CANVAS'?e.width+'x'+e.height:'')).filter(Boolean).join('|')`;
const THUMBS = `[...document.querySelectorAll('[class*=coverControl-]')].filter(e=>e.getClientRects().length)`;
const OUTSIDE = coverSources(`document.querySelector('[class*=cover-container],[class*=cover-wrapper],[class*=cover-area],[class*=cover-part],[class*=cover]')`);

// 定时发布：选「定时发布」，在日期框里直接输入「2026-11-05 18:00」，Esc 收起日历
async function schedule(ctx) {
  const T = ctx.tabId, s = ctx.schedule;
  const IN = `document.querySelector('[class*=schedule-part] input.semi-input')`;
  const ok = await evaluate(T, `(()=>{const l=[...document.querySelectorAll('[class*=schedule-part] label')].find(l=>l.textContent.includes('定时发布')); if(!l) return false; l.click(); return true})()`);
  if (!ok || !await waitFor(T, `!!${IN}`, 5000)) { ctx.fail('找不到定时发布的选项'); return; }
  await evaluate(T, `(()=>{const i=${IN}; i.focus(); i.select(); return 1})()`);
  await insertText(T, s.text); await sleep(500);
  await pressKey(T, 'Enter'); await sleep(400);
  await pressKey(T, 'Escape'); await sleep(400);
  await evaluate(T, `${IN}.blur()`); await sleep(400);
  const got = await evaluate(T, `${IN}.value`);
  if (got === s.text) ctx.log(`定时发布：${got}`);
  else ctx.fail(`定时没设对：页面上是「${got}」，应该是「${s.text}」`);
}

export default {
  id: 'douyin',
  name: '抖音',
  url: 'https://creator.douyin.com/creator-micro/content/upload',
  ready: `!!${VIDEO_INPUT}`,

  async fill(ctx) {
    const { tabId: T, p } = ctx;
    await startVideo(ctx, VIDEO_INPUT);
    await waitForForm(ctx, `!!${TITLE} && !!${EDITOR}`);

    await evaluate(T, `(()=>{const i=${TITLE};i.focus();i.select();return true})()`);
    await insertText(T, p.title);
    await checkTitle(ctx, `${TITLE}.value`, p.title);

    if (await beginBody(ctx, EDITOR, p.body || '')) await typeLines(T, p.body || '');
    if (p.topics && p.topics.length) {
      await pressKey(T, 'Enter');
      // 联想下拉里每一项是 [class*=tag-hash]；外层 item-container 包着全部项，不能点它
      const picked = await pickTopics(ctx, p.topics, `[...document.querySelectorAll('[class*=mention-suggest] [class*=tag-hash]')]`, {
        countExpr: `${EDITOR}.querySelectorAll('[data-mention="#"],[data-type=mention],[data-type=topic],.mention,[class*=hash-tag],[class*=topic],.hashtag').length`,
        editorExpr: EDITOR,
      });
      ctx.log(`话题：${picked.join('、') || '无'}`);
    }
    ctx.log(`简介：${p.body.length} 字`);

    if (ctx.schedule) await schedule(ctx);
  },

  async afterUpload(ctx) {
    const T = ctx.tabId, h = ctx.cover('4x3'), v = ctx.cover('3x4');
    if ((!h && !v) || ((!h || ctx._doneCovers?.has('4x3')) && (!v || ctx._doneCovers?.has('3x4')))) return;
    await ctx.withFocus(async () => {
      const before = await evaluate(T, OUTSIDE);
      const prior = await evaluate(T, `${THUMBS}.map(e=>e.querySelector('img')?.src||'')`);
      if (!await evaluate(T, `!!(${COVER_DIALOG})`) && !await click(T, firstByText('选择封面'))) throw new Error('找不到「选择封面」');
      if (!await waitFor(T, `!!(${COVER_INPUT})`, 8000, 160)) throw new Error('封面弹窗未就绪');
      const put = async (file, label) => {
        const preview = coverSources(COVER_DIALOG);
        const previous = await evaluate(T, preview);
        await setFiles(T, COVER_INPUT, [file]);
        const seen = await waitFor(T, `(()=>{const d=${COVER_DIALOG};
          return d&&!/正在上传|上传中/.test(d.innerText)&&!d.querySelector('[aria-busy=true],.semi-upload-file-card-uploading')
            && (${preview}!==${JSON.stringify(previous)}||!!d.querySelector('canvas,[class*=cropper] img[src]')||d.innerText.includes('上传成功'))})()`, 12000, 180);
        if (!seen) throw new Error(`${label}未显示上传预览`);
        ctx.log(`${label}已载入`);
      };
      if (h) {
        if (await evaluate(T, `!!(${coverButton('设置横封面')})`)) await click(T, coverButton('设置横封面'));
        await put(h, '横封面 4:3');
      }
      if (v) {
        if (!await click(T, coverButton('设置竖封面'))) throw new Error('未找到竖封面选项，请核对横竖封面');
        await sleep(250);
        if (!await waitFor(T, `!!(${COVER_INPUT})`, 5000, 150)) throw new Error('未找到竖封面上传框');
        await put(v, '竖封面 3:4');
      }
      const done = coverButton('完成');
      if (!await waitFor(T, `!!(${done})`, 5000, 150) || !await click(T, done)) throw new Error('封面弹窗里找不到「完成」');
      if (!await waitFor(T, `!(${COVER_DIALOG})`, 65000, 350)) throw new Error('抖音封面窗口仍然打开，请检查原页面');
      // The real editor has two separate slots. It may keep using a
      // 16:9 frame in both for several seconds after the modal closes.
      const slots = `(()=>{const items=${THUMBS},prev=${JSON.stringify(prior)};
        const matches=(label,ratio)=>items.some((item,index)=>{
          const img=item.querySelector('img');
          return item.innerText.includes(label)&&img?.complete&&img.naturalWidth>50&&img.src!==prev[index]&&
            Math.abs(img.naturalWidth/img.naturalHeight-ratio)<0.02;
        });
        return (${!h}||matches('横封面',4/3))&&(${!v}||matches('竖封面',3/4))})()`;
      const updated = prior.length ? await waitFor(T, slots, 18000, 260)
        : await waitFor(T, `!!(${OUTSIDE})&&(${OUTSIDE})!==${JSON.stringify(before)}`, 3500, 180);
      if (!updated) review(ctx, '横竖封面已提交给编辑器，请核对页面缩略图');
      else for (const key of ['4x3', '3x4']) if (ctx.cover(key)) ctx.coverDone?.(key);
    });
  },

  uploadDone: uploadDone('douyin'),
  readBack: `[${TITLE}?.value,${EDITOR}?.innerText]`,

  // 发布后回传链接：作品管理页的 React 数据里有作品 ID 和发布时间
  links: {
    url: 'https://creator.douyin.com/creator-micro/content/manage',
    ready: `document.querySelectorAll('[class*=video-card-info]').length > 0`,
    async collect(T, p) {
      const a = await evaluate(T, `(()=>{const out=[];
        for (const c of document.querySelectorAll('[class*=video-card-info]')) {
          const k=Object.keys(c).find(k=>k.startsWith('__reactFiber')); let f=c[k];
          for (let i=0;i<25&&f;i++,f=f.return){ const pr=f.memoizedProps; if(!pr) continue;
            const v=Object.values(pr).find(v=>v&&typeof v==='object'&&v.aweme_id&&v.desc!==undefined);
            if(v){ out.push({id:v.aweme_id, title:v.item_title||'', desc:v.desc||'', t:v.publish_time||v.create_time, review:!!(v.status&&v.status.in_reviewing)}); break; } } }
        return out.find(x=>x.title===${JSON.stringify(p.title)} || x.desc.startsWith(${JSON.stringify(p.title)}))||null})()`);
      if (!a) return null;
      const sched = a.t * 1000 > Date.now();
      return { status: sched ? '定时' : a.review ? '审核中' : '已发布', url: `https://www.douyin.com/video/${a.id}`, time: a.t * 1000 };
    },
  },
};
