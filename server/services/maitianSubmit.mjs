import { evaluate, send, waitFor, click, sleep } from '../../extensions/maitian-publisher/lib/cdp.js';
import { acceptsPage } from './maitianOrigins.mjs';

const labels = { xhs:'笔记含AI合成内容', douyin:'内容由AI生成', channels:'含AI生成内容', bilibili:'含AI生成内容' };
const editorPaths = { xhs:'/publish/publish', douyin:'/creator-micro/content/post/video',
  channels:'/platform/post/create', bilibili:'/platform/upload/video/frame', x:'/compose/post' };
const code = (fn,...args) => `(${fn.toString()})(...${JSON.stringify(args)})`;

function declarationControl(id, expected, op) {
  const root = id === 'channels' ? document.querySelector('wujie-app')?.shadowRoot || document : document;
  const visible = e => e?.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
  const get = s => [...root.querySelectorAll(s)].filter(visible);
  const single = a => a.length === 1 ? a[0] : null;
  const text = e => String(e.value || e.innerText || '').trim();
  const selector = {xhs:'.declaration-control',douyin:'[class*=selectBox]',channels:'.mark-tag-select',bilibili:'.statement-content input'}[id];
  const boxes = get(selector);
  if (op === 'read') {
    if (boxes.some(e => text(e) === expected)) return 'matched';
    if (boxes.some(e => /AI生成|AI合成/.test(text(e)))) return 'other';
    if (id === 'bilibili' && boxes.some(e=>text(e) && !/请选择|添加声明/.test(text(e)))) return 'declared';
    return 'missing';
  }
  if (op === 'open') {
    const controls = get({xhs:'.declaration-control .d-select-content',douyin:'[class*=selectBox]',
      channels:'.mark-tag-select .select-display',bilibili:'.statement-content input'}[id]);
    return single(controls.filter(e => !text(e) || /添加内容类型声明|请选择自主声明|选择视频标注|选择创作声明|选择声明|请选择/.test(text(e))));
  }
  if (op === 'option') {
    return single(get({ xhs:'.d-option-name',douyin:'label.semi-radio',channels:'.mark-tag-option',
      bilibili:'.statement-content .bcc-select-list-item,.bcc-select-option,.bcc-select-list-item,.bcc-select-item,[role=option],.bcc-option,.statement-list .item,.bcc-select-list li,.bcc-select-dropdown li' }[id])
      .filter(e => text(e) === expected && (id !== 'douyin' || /请选择声明类型|对作品内容添加声明/.test(e.closest('[role=dialog],.semi-modal-content')?.innerText || root.body?.innerText || ''))));
  }
  if (op === 'confirm' && id === 'douyin') return single(get('button').filter(e=>{
    const t=e.closest('.semi-modal-content,[role=dialog]')?.innerText || e.parentElement?.parentElement?.innerText || '';
    return text(e) === '确定' && t.includes('请选择声明类型') && t.replace(/\s+/g,'').includes('作者声明：' + expected);
  }));
}

export async function setDeclaration(tr, ctx) {
  const {id, ai, tabId:T} = tr.state;
  if (!labels[id]) return;
  const ctrl = op => code(declarationControl,id,labels[id],op);
  const read = () => evaluate(T,ctrl('read'));
  if (!ai) {
    if (['other','matched'].includes(await read())) throw Error('平台的 AI 标注和本次素材说明不一致');
    return;
  }
  if (await read() === 'matched') return;
  await ctx.withFocus(async()=>{
    if (await read() !== 'missing') throw Error('原有声明不同，已保留原选择');
    for (const op of id === 'douyin' ? ['open','option','confirm'] : ['open','option']) {
      const control = ctrl(op);
      if (!await waitFor(T,`!!(${control})`,6000,125) || !await click(T,control)) throw Error('没有找到唯一的 AI 声明选项，已保留原页');
      await sleep(160);
    }
    if (!await waitFor(T,`(${ctrl('read')})==='matched'`,4500,150)) throw Error('平台没有回显 AI 标注，未发布');
  });
  tr.log('已核对平台声明 · ' + labels[id]);
}

// One synchronous read from a known editor. Verify exact text (including
// any suffix), attached cut, cards, privacy, timing and the scoped control.
function checkEditor(expectedPath,id,p,readback,upload,seconds,ai,declared,file,owner,scroll) {
  const root = id === 'channels' ? document.querySelector('wujie-app')?.shadowRoot || document : document;
  const visible = e => e?.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
  const all = (s,r = root) => [...r.querySelectorAll(s)];
  const norm = s => String(s||'').normalize('NFKC').replace(/[\s\u200b-\u200d\ufeff]/g,'');
  const text = root === document ? document.body?.innerText || '' : [...root.children].map(e=>e.innerText || '').join('\n');
  const settings = text.split('\n').map(norm);
  const bad = why => ({why});
  if (location.pathname !== expectedPath || /(?:bvid|aid|draft_id|item_id|note_id|postId)=|type=edit/i.test(location.search) ||
    document.visibilityState !== 'visible') return bad('当前页不是本次的新投稿页');
  if (!upload?.done || upload.error) return bad('上传完成状态有变化');
  if (owner && !settings.some(line=>line === norm(owner))) return bad('登录账号与原来不同');
  if (!Array.isArray(readback) || norm(readback[0]) !== norm(p.shortTitle || p.title)) return bad('标题发生了变化');
  const body = norm(p.text ?? p.body ?? p.desc);
  const got = norm(readback[1]);
  const tail = got.slice(body.length).replaceAll('[话题]#','').replaceAll('[话题]','');
  const wanted = (p.topics || []).map(t=>'#'+norm(t).replace(/^#+/,'')).join('');
  if (!got.startsWith(body) || tail !== wanted) return bad('正文或话题和待发稿不一致');
  if (ai && declared !== 'matched') return bad('AI 标注未生效');
  if (!ai && ['other','matched'].includes(declared)) return bad('检测到未确认的 AI 标注');
  const conflict = all('input[type=file]').filter(i=>i.files?.length && /\.(mp4|mov|webm|mkv)$/i.test(i.files[0].name));
  if (conflict.some(i=>i.files[0].name !== file)) return bad('文件名不符合本次成片');
  const videos = all('video').filter(v => v.videoWidth>0 && Number.isFinite(v.duration));
  if ((['douyin','xhs','channels'].includes(id) || videos.length) && !videos.some(v=>Math.abs(v.duration-seconds)<1.1)) return bad('无法确认本次视频时长');
  const privacy = all('input:checked,[aria-checked=true],[aria-selected=true],.permission-display,.privacy-display')
    .map(el=>norm(el.tagName==='INPUT'?el.parentElement?.innerText:el.innerText));
  if (privacy.some(t=>/^(仅自己可见|仅好友可见|仅粉丝可见|好友可见|私密|私密作品|仅自己|不公开)$/.test(t)) ||
      settings.some(t=>/^(定时发表中|请完成验证|请先登录|账号异常|投稿失败)$/.test(t))) return bad('平台可见范围或校验状态异常');
  const ratio = (selector,r) => all(selector).some(img => visible(img) && img.complete && img.naturalWidth>50 &&
    !/placeholder|default.cover|empty/i.test(img.src) && Math.abs(img.naturalWidth/img.naturalHeight-r)<.025);
  const checked = t => all('input:checked').some(e=>norm(e.parentElement?.innerText) === t);
  if (id === 'xhs') {
    const name = root.querySelector('.cover-container .preview-new .name');
    if (name && norm(name.innerText) !== norm(file)) return bad('当前文件名与本次选择不一致');
    if (!settings.some(s=>s.includes('公开可见')) || root.querySelector('.post-time-switch-container input')?.checked !== false)
      return bad('未确认公开可见和立即发布');
    const cover = root.querySelector('.cover .default');
    if (!visible(cover) || Math.abs(cover.offsetWidth/cover.offsetHeight-.75)>.025 ||
      !(cover.querySelector('img,canvas') || getComputedStyle(cover).backgroundImage !== 'none')) return bad('小红书竖封面未就绪');
  } else if (id === 'douyin') {
    if (!checked('公开') || !checked('立即发布')) return bad('未确认抖音公开和立即发布');
    if (!ratio('[class*=coverControl-] img',4/3) || !ratio('[class*=coverControl-] img',3/4)) return bad('抖音的横竖封面尚未同时生效');
  } else if (id === 'channels') {
    if (!checked('不定时') || norm(root.querySelector('.post-position-wrap .position-display')?.innerText) !== '不显示位置')
      return bad('请检查视频号定时和位置');
    if (!ratio('.vertical-cover-wrap img',3/4) || !ratio('.horizon-cover-wrap img',4/3)) return bad('视频号主页或分享卡片比例异常');
  } else if (id === 'bilibili') {
    if (root.querySelector('.time-container .switch-container-active') || settings.includes('编辑视频') || !/上传完成|上传成功|视频已上传/.test(text)) return bad('未确认 B 站新稿或上传状态');
    const cat = norm(root.querySelector('.video-human-type .select-item-cont')?.innerText);
    if (!cat || /请选择/.test(cat) || (p.category && cat!==norm(p.category))) return bad('B 站分区未生效');
    const tags = all('.tag-pre-wrp .label-item-v2-content,.tag-pre-wrp .label-item-content').filter(visible).map(e=>norm(e.innerText));
    if (!tags.length || (p.tags||[]).some(t=>!tags.includes(norm(t)))) return bad('B 站标签未被接收');
    if (!all('.cover-module-main img,.cover-module-main .cover-slot,.cover-module-main [class*=preview],.cover-module-main [class*=cover-img]')
      .some(e=>visible(e) && (e.complete && e.naturalWidth>50 || getComputedStyle(e).backgroundImage!=='none'))) return bad('B 站主封面未生效');
  } else if (id === 'x') {
    if (!root.querySelector('[data-testid=attachments] video,[data-testid=videoComponent],[data-testid=videoPlayer]') ||
        root.querySelector('[data-testid=scheduledConfirmationPrimaryAction]')) return bad('X 视频或定时状态异常');
  }
  const sel = {xhs:'xhs-publish-btn', douyin:'[class*=content-confirm-container] button',
    channels:'.form-btns button.weui-desktop-btn_primary',bilibili:'.submit-container .submit-button-anchor .submit-add',
    x:'[role=dialog] [data-testid=tweetButton]'}[id];
  const labels = {xhs:['','发布'],douyin:['发布'],channels:['发表'],bilibili:['立即投稿'],x:['Post','发帖','发布']};
  const options = all(sel).filter(e=>visible(e) && !e.disabled && !e.closest('[disabled],[aria-disabled=true],.disabled,.semi-button-disabled') &&
    !/disabled|loading/i.test(e.className) && labels[id].includes(norm(e.innerText)));
  if (options.length !== 1) return bad('没有唯一且可用的发布按钮');
  const e = options[0];
  if (scroll) e.scrollIntoView({block:'center',behavior:'instant'});
  const r = e.getBoundingClientRect();
  const x=r.left+r.width/2, y=r.top+r.height/2;
  const hit = root.elementFromPoint(x,y);
  if (id !== 'xhs' && (!hit || (hit!==e && !e.contains(hit)))) return bad('发布按钮被遮挡');
  return {x,y,left:r.left,top:r.top,right:r.right,bottom:r.bottom};
}

// XHS renders a separate draft action and a publish action in a closed
// shadow tree. Resolve the real labelled control; never guess a pixel offset.
async function xhsButton(T, box) {
  const {root} = await send(T,'DOM.getDocument',{depth:0});
  const {nodeIds} = await send(T,'DOM.querySelectorAll',{nodeId:root.nodeId, selector:'xhs-publish-btn'});
  const matches = [];
  for (const nodeId of nodeIds) {
    const {node} = await send(T,'DOM.describeNode',{ nodeId, depth:-1, pierce:true });
    const children = n=>[...(n.children||[]),...(n.shadowRoots||[])];
    const text = n => n.nodeType===3 ? n.nodeValue.trim() : children(n).map(text).join('');
    const walk = (n,disabled=false) => {
      const a = {};
      for(let i=0;i<(n.attributes||[]).length;i+=2) a[n.attributes[i]]=n.attributes[i+1];
      const blocked = disabled || 'disabled' in a || a['aria-disabled']==='true' || /disabled|loading/.test(a.class||'');
      if (blocked) return;
      if ((n.localName === 'button' || a.role==='button' || /(?:^|[-_ ])(?:publish|submit|primary|btn)(?:[-_ ]|$)/.test(a.class||'')) &&
          (text(n).replace(/\s/g,'') === '发布' || (!text(n) && a['aria-label'] === '发布'))) {
        matches.push(n.backendNodeId);
        return;
      }
      children(n).forEach(k=>walk(k,blocked));
    };
    walk(node);
  }
  const visible = [];
  for (const backendNodeId of matches) {
    const q = (await send(T,'DOM.getBoxModel',{ backendNodeId }).catch(()=>null))?.model?.border;
    if (!q) continue;
    const x=(q[0]+q[4])/2, y=(q[1]+q[5])/2;
    if (x>box.left && x<box.right && y>box.top && y<box.bottom &&
        await evaluate(T,`document.elementFromPoint(${x},${y})?.closest('xhs-publish-btn')!=null`)) visible.push({x,y,backendNodeId});
  }
  if (!visible.length) {
    // Some versions expose a button only in the accessibility tree.
    const {nodes}=await send(T,'Accessibility.getFullAXTree');
    for (const n of nodes.filter(n=>!n.ignored && n.backendDOMNodeId && n.role?.value==='button' &&
        n.name?.value?.trim()==='发布' && !n.properties?.some(p=>p.name==='disabled' && p.value?.value))) {
      const backendNodeId=n.backendDOMNodeId;
      const q=(await send(T,'DOM.getBoxModel',{backendNodeId}).catch(()=>null))?.model?.border;
      if (!q) continue;
      const x=(q[0]+q[4])/2, y=(q[1]+q[5])/2;
      if (x>box.left && x<box.right && y>box.top && y<box.bottom &&
          await evaluate(T,`document.elementFromPoint(${x},${y})?.closest('xhs-publish-btn')!=null`)) visible.push({x,y,backendNodeId});
    }
  }
  if (visible.length!==1) throw Error('无法区分小红书暂存与发布按钮');
  return visible[0];
}

export async function submitOnce(tr, ctx, ad, reserve) {
  const {id,tabId:T,ai,owner} = tr.state;
  if (!editorPaths[id] || ctx.schedule || !ctx.video || !ctx.durationSec) throw Error('仅支持已核对的非定时视频');
  if ((ctx.p.covers||[]).some(k=>!ctx._doneCovers.has(k))) throw Error('并非所有封面都已回读');
  const declaration = labels[id] ? code(declarationControl,id,labels[id],'read') : "''";
  const point = async scroll => {
    const url = await evaluate(T,'location.href');
    if (!acceptsPage(id,url) || new URL(url).pathname !== editorPaths[id]) throw Error('编辑页已变化');
    const params = [editorPaths[id],id,ctx.p];
    const expr = `(${checkEditor.toString()})(...${JSON.stringify(params)},(${ad.readBack}),(${ctx.uploadProbe}),${ctx.durationSec},${!!ai && !!labels[id]},(${declaration}),${JSON.stringify(ctx.video.split('/').at(-1))},${JSON.stringify(owner||'')},${scroll})`;
    const box = await evaluate(T,expr);
    if (box?.why || !box) throw Error(box?.why || '未能核实发布按钮');
    return id === 'xhs' ? xhsButton(T,box) : box;
  };
  await ctx.withFocus(async()=>{
    await point(true);
    await sleep(180);
    const before = await point(false);
    // The parent checks the route and atomically writes + syncs the receipt
    // before replying. Missing ack is terminal. Never retry mouse events.
    await reserve();
    const final = await point(false);
    if (final.backendNodeId !== before.backendNodeId || Math.hypot(final.x-before.x,final.y-before.y)>2) throw Error('发布控件位置发生变化，请核实原页面');
    const pt = {x:final.x, y:final.y, button:'left',clickCount:1};
    await send(T,'Input.dispatchMouseEvent',{...pt,type:'mousePressed',buttons:1});
    await send(T,'Input.dispatchMouseEvent',{...pt,type:'mouseReleased',buttons:0});
  });
}

export async function submissionNotice(T,id) {
  const read = `(()=>{
    const r=document.querySelector('wujie-app')?.shadowRoot||document;
    let t=r===document?document.body?.innerText||'':[...r.children].map(e=>e.innerText||'').join('\\n');
    for(const el of r.querySelectorAll('[contenteditable=true],.ql-editor,.input-editor,textarea')) if(el.innerText)t=t.replace(el.innerText,'');
    return (${JSON.stringify(id)}==='xhs' && location.pathname==='/publish/success') ||
      /^(?:发布成功|投稿成功|稿件投递成功|提交成功|发表成功|上传投稿成功|Your post was sent|你的帖子已发送)[!！。]?$/mi.test(t.trim()) ||
      [...r.querySelectorAll('[role=alert],[role=status],.success-title,.weui-desktop-toast')].some(e=>/发布成功|发表成功|稿件投递成功|投稿成功/.test(e.innerText));
  })()`;
  return !!await waitFor(T,read,2800,110).catch(()=>false);
}
