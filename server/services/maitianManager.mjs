// These functions run in the dedicated browser. Only return the matched
// work's canonical public identifier, never the list or a creator session URL.
export function inspectManager(id, p, duration, want, getNode = false) {
  const root = id === 'channels' ? document.querySelector('wujie-app')?.shadowRoot || document : document;
  const all = (s,r = root) => [...r.querySelectorAll(s)];
  const norm = s => String(s || '').normalize('NFKC').replace(/[\s\u200b-\u200d\ufeff]/g,'');
  const visible = e => e?.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
  const text = root === document ? document.body?.innerText || '' : [...root.children].map(e=>e.innerText || '').join('\n');
  const selectors = { xhs:'.note-card', douyin:'[class*=creator-work-card-][class*=video-card-]',
    bilibili:'.meta-wrp',channels:'.post-feed-item',x:'article[data-testid=tweet]' };
  let els = all(selectors[id]).filter(visible);
  if (!els.length && id === 'douyin') els = all('[class*=video-card-info]').filter(visible);
  const wall = !els.length && /验证码登录|请先登录|扫码登录|微信扫码|登录已过期|登录后|请完成验证|Log in to X/.test(text);
  const empty = /^(暂无作品|还没有作品|暂无笔记|暂无稿件|还没有投稿|暂无视频|暂无内容|还没有发表作品|You haven.t posted yet)[！!，,\s]*$/m.test(text);
  const rows = [];
  const title = norm(p.title || p.shortTitle), body = norm(p.body || p.text || p.desc);
  const tags = (p.topics || []).map(t => '#' + norm(t)).join('');
  const expected = want?.replace(/\/$/,'');
  const mine = document.querySelector('[data-testid=AppTabBar_Profile_Link]')?.pathname;
  let ambiguous = false;
  for (const item of els) {
    const e = id === 'bilibili' ? item.parentElement?.parentElement : item;
    if (!e) continue;
    const raw = e.innerText || '';
    const lines = raw.split(/\n/).map(norm).filter(Boolean);
    const copy = lines.join('');
    const time = lines.find(t => /^(?:\d{1,2}:)?\d{1,3}:\d\d$/.test(t));
    const seconds = time?.split(':').reduce((s,n) => 60 * s + Number(n), 0);
    const matchesTime = !duration || seconds == null || Math.abs(seconds-duration) <= 1;
    let url, same = false, collision = false;
    if (id === 'channels') {
      same = Boolean(body) && copy.startsWith(body + tags) && matchesTime;
      collision = Boolean(body) && copy.startsWith(body);
      url = all('a[href]',e).find(a=>/^https:\/\/weixin\.qq\.com\/sph\/[\w-]+$/.test(a.href))?.href;
    } else if (id === 'xhs') {
      let key;
      try { key = JSON.parse(e.getAttribute('data-impression')).noteTarget.value.noteId; } catch {}
      if (!key) key = e.querySelector('a[href*="/explore/"]')?.pathname.match(/\/explore\/([a-f0-9]{24})/)?.[1];
      if (/^[a-f0-9]{24}$/.test(key)) url = 'https://www.xiaohongshu.com/explore/' + key;
      collision = lines.includes(title);
      same = collision && matchesTime && (seconds != null || expected === url && !!url);
    } else if (id === 'bilibili') {
      const key = all('a[href]',e).map(a=>a.pathname.match(/\/video\/(BV[a-zA-Z0-9]{10})(?:\/|$)/)?.[1]).find(Boolean);
      if (key) url = 'https://www.bilibili.com/video/' + key + '/';
      collision = lines.includes(title) || norm(item.querySelector('a[title]')?.title) === title;
      same = collision && matchesTime && (seconds != null || expected === url?.replace(/\/$/,'') && !!url);
    } else if (id === 'douyin') {
      let key = all('a[href]',e).map(a=>a.pathname.match(/\/video\/(\d{15,25})(?:\/|$)/)?.[1]).find(Boolean);
      let data;
      for (const el of [e, ...all('[class*=video-card-info]',e)]) {
        let f = el[Object.keys(el).find(k=>k.startsWith('__reactFiber'))];
        for (let i=0; f && i<25; i++,f=f.return) {
          data = Object.values(f.memoizedProps || {}).find(v=>v && typeof v==='object' && v.aweme_id && v.desc!==undefined);
          if (data) break;
        }
        if (data) break;
      }
      if (!key && typeof data?.aweme_id === 'string') key = data.aweme_id;
      if (/^\d{15,25}$/.test(key)) url = 'https://www.douyin.com/video/' + key;
      collision = copy.includes(title) || norm(data?.item_title) === title;
      same = collision && matchesTime && (copy.includes(title+body) ||
        (norm(data?.item_title) === title && norm(data?.desc).includes(body))) &&
        (!!body || seconds != null);
    } else if (id === 'x') {
      const a = e.querySelector('time')?.closest('a');
      if (!mine || !a?.pathname.startsWith(mine + '/status/') || !/^\/[\w]{1,15}\/status\/\d{10,25}$/.test(a.pathname)) continue;
      url = 'https://x.com' + a.pathname;
      collision = norm(e.querySelector('[data-testid=tweetText]')?.innerText) === body;
      same = collision && !!e.querySelector('video,[data-testid=videoComponent],[data-testid=videoPlayer]');
    }
    if (expected && url && url.replace(/\/$/,'') !== expected) continue;
    if (!same) { if (collision) ambiguous = true; continue; }
    if (!url && id !== 'channels') { ambiguous = true; continue; }
    const labels = lines.filter(l => l !== title && !l.includes(body || title));
    const status = labels.some(s => /^(未通过|不通过|审核未通过|审核不通过|审核失败|退稿|已撤回|非公开|仅自己可见|发布失败|投稿失败|已退回|已下架|已删除|已锁定|不公开|仅好友可见|仅粉丝可见|好友可见|已隐藏|私密|已屏蔽|违规|稿件被退回|转码失败|已失效)/.test(s))
      ? 'rejected' : labels.some(s => /^(审核中|审核处理中|待审核|待审中|审核排队中|转码中|正在审核|发布中|处理中|待发布|投稿中|定时发布|排队中|复审中|重新审核中|审核暂缓|生成中)/.test(s)) ? 'review' : 'published';
    rows.push({status,url,e});
  }
  const unique = rows.length === 1 && !ambiguous;
  if (getNode) return unique ? rows[0].e : null;
  return { ready:!wall && (!!els.length || empty), wall, ambiguous:ambiguous || rows.length>1,
    match: unique ? {status:rows[0].status, url:rows[0].url} : null };
}

// Use a newly opened management page. Capture only the share command's
// own output in that disposable page. Never read or overwrite the Mac clipboard.
export async function channelShare(row) {
  if (!row) return;
  const wait = ms => new Promise(r=>setTimeout(r,ms));
  const visible = e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
  const more = [...row.querySelectorAll('.opr-item-wrap .more-actions,.more-actions')].filter(visible);
  if (more.length !== 1) return;
  more[0].click();
  let opts;
  for (let n=0;n<10;n++) {
    // The menu is mounted before its action handlers and child document
    // are ready. A click during that transition returns no link.
    await wait(n===0 ? 500 : 140);
    opts = [...row.querySelectorAll('.action-item')].filter(e=>visible(e) && e.innerText.trim()==='复制视频链接');
    if (opts.length===1) break;
  }
  if (opts?.length !== 1 || !row.isConnected) return;
  let link;
  const read = s => { link = String(s||'').match(/https:\/\/weixin\.qq\.com\/sph\/[a-zA-Z0-9_-]{4,100}(?![a-zA-Z0-9_-])/)?.[0] || link; };
  // The visible card lives in a shadow root, but Wujie can run its copy
  // handler inside a different same-origin window. Register only while
  // collecting the link in this disposable management tab. Never paste.
  const frames = new Set([window]);
  const include = w => {
    try { if (w && w.location.origin === location.origin && w.document) frames.add(w); } catch {}
  };
  include(row.ownerDocument?.defaultView);
  for (let i=0; i<window.frames.length; i++) include(window.frames[i]);
  const undo = [];
  const clips = new Set();
  try {
    for (const w of frames) {
      const copy = e => {
        e.preventDefault(); e.stopImmediatePropagation();
        const el = row.getRootNode()?.activeElement || w.document.activeElement;
        read(el?.tagName === 'TEXTAREA' || el?.tagName === 'INPUT' ? el.value : w.getSelection()?.toString());
      };
      w.addEventListener('copy',copy,true);
      undo.push(()=>w.removeEventListener('copy',copy,true));
      const clip=w.navigator.clipboard;
      if (!clip || clips.has(clip)) continue;
      clips.add(clip);
      for (const [key,capture] of [
        ['writeText', async text=>read(text)],
        ['write', async items=>{
          for (const item of items) if (item.types?.includes('text/plain')) read(await (await item.getType('text/plain')).text());
        }],
      ]) {
        if (typeof clip[key] !== 'function') continue;
        const old=Object.getOwnPropertyDescriptor(clip,key);
        Object.defineProperty(clip,key,{configurable:true,value:capture});
        undo.push(()=>{if(old) Object.defineProperty(clip,key,old);else delete clip[key];});
      }
    }
    if (!clips.size || !row.isConnected || !visible(opts[0]) || !row.contains(opts[0]) ||
        opts[0].innerText.trim()!=='复制视频链接') return;
    opts[0].click();
    for (let n=0;n<25 && !link;n++) await wait(140);
    return link;
  } finally {
    for (const restore of undo.reverse()) { try { restore(); } catch {} }
  }
}
