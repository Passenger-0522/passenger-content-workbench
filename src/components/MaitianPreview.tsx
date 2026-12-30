import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Pencil, Download, Image as ImageIcon, LoaderCircle } from 'lucide-react';
import { api, localJson } from '../api';
import { names, platformDraft, videoCoverPlan, coverKey, type Channel } from '../maitian';
import { isIllustrated,renderArticle,validateArticle,escapeArticle,type WechatArticle } from '../maitianArticle';
import type { MaitianBundleSummary } from '../types';

const captions: Record<string, string> = { '3x4': '竖版 3:4', '4x3': '横版 4:3', '16x9': '宽屏 16:9', '235x100': '头图 2.35:1', '1x1': '方图 1:1' };

// Share one inspected response across equal cover slots in this open
// preview. No disk cache. Reopen, version change or failure forces a fresh
// request. Upload always checks the actual source bytes independently.
function previewReader(dir: string) {
  const pending = new Map<string, Promise<string>>();
  let retained = 0;
  return (key: string, ratio: string) => {
    const id = JSON.stringify([key, ratio]);
    const same = pending.get(id);
    if (same) return same;
    const read = localJson<{ image: string }>('/api/maitian/bundles/preview-cover', 'POST', { bundleDir: dir, key, ratio })
      .then(({ image }) => {
        if (retained + image.length <= 24 * 1024 * 1024) retained += image.length;
        else pending.delete(id);
        return image;
      }).catch(e => { pending.delete(id); throw e; });
    pending.set(id, read);
    return read;
  };
}

function Cover({ read, ratio, code, name, large=false }: { large?:boolean; read: ReturnType<typeof previewReader>; ratio: string; code: string; name: string }) {
  const [src, setSrc] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    setSrc(''); setError('');
    read(code, ratio)
      .then(image => { if (live) setSrc(image); })
      .catch(e => { if (live) setError(e.message || '封面无法预览'); });
    return () => { live = false; };
  }, [read, code, ratio]);
  return <figure className={large?"w-full max-w-full space-y-1.5":"w-36 max-w-full space-y-1.5"}>
    <div className="rounded-lg bg-surface-subtle border border-subtle flex items-center justify-center min-h-20 overflow-hidden">
      {src ? <img src={src} className="w-full max-h-56 object-contain" alt={name + ' ' + captions[ratio]}/> :
        error ? <span className="text-warning p-2">{error}</span> : <LoaderCircle size={16} className="animate-spin text-muted"/>}
    </div>
    <figcaption className="flex items-center justify-between gap-2 text-[11px] text-secondary">
      {captions[ratio] || ratio}
      {src && <a className="inline-flex gap-1 items-center text-accent" href={src} download={`${name}-${ratio}.${src.slice(11, src.indexOf(';')).replace('jpeg','jpg')}`}><Download size={12}/>保存</a>}
    </figcaption>
  </figure>;
}

function FrameRow({frame,read}:{frame:WechatArticle['figures'][number];read:ReturnType<typeof previewReader>}) {
  const [src,setSrc]=useState('');
  useEffect(()=>{let live=true;setSrc('');read(frame.key,'').then(v=>{if(live)setSrc(v);}).catch(()=>{});return ()=>{live=false;};},[frame.key,read]);
  const time=String(Math.floor(frame.at/60)).padStart(2,'0')+':'+String(Math.floor(frame.at%60)).padStart(2,'0');
  return <figure className="flex gap-3 items-center min-w-0">
    <div className="w-[105px] shrink-0 aspect-video flex items-center justify-center rounded-md overflow-hidden bg-surface-subtle">
      {src?<img alt={'原片 '+time} className="w-full h-full object-contain" src={src}/>:<ImageIcon size={14}/>}
    </div>
    <figcaption className="min-w-0 break-words"><p className="text-[11px] text-muted mb-1 tabular-nums">{time} · 第 {frame.after} 段后</p>
      <p className="text-xs leading-5 text-secondary">{frame.caption.replace(/^\d+:\d+\s*/,'')}</p>
    </figcaption>
  </figure>;
}

function ArticleView({article,read}:{article:WechatArticle;read:ReturnType<typeof previewReader>}){
  const [doc,setDoc]=useState(''),[error,setError]=useState('');
  useEffect(()=>{
    let live=true;setDoc('');setError('');
    void (async()=>{
      const a=validateArticle(article);
      const entries=await Promise.all(a.figures.map(async f=>[f.key,await read(f.key,'')]));
      const html=renderArticle(a,Object.fromEntries(entries),true);
      if(live)setDoc(`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';img-src data:;style-src 'unsafe-inline'"><body style="margin:16px;background:white;color:#27272a;font-family:-apple-system,BlinkMacSystemFont,sans-serif"><h1 style="font-size:21px;line-height:1.4;margin:8px 10px 26px">${escapeArticle(a.title)}</h1>${html}</body>`);
    })().catch(e=>{if(live)setError(e.message||'无法读取文章配图');});
    return ()=>{live=false;};
  },[read,article.body,article.title]);
  return <div className="space-y-3">
    <p className="text-xs text-secondary leading-5">分享摘要 · {article.digest}</p>
    {doc?<iframe title="公众号手机排版预览" sandbox="" srcDoc={doc} className="w-full max-w-[405px] h-[570px] rounded-xl border border-subtle bg-white"/>
     :error?<p className="text-warning" role="alert">{error}</p>:<p className="inline-flex gap-2"><LoaderCircle size={15} className="animate-spin"/>正在核对正文配图</p>}
  </div>;
}

function CopyEditor({ id, p, bundle, close, saved }: { id: Channel; p: any; bundle: MaitianBundleSummary;
  close: () => void; saved: (b: MaitianBundleSummary) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState(p.shortTitle || p.title || '');
  const [body, setBody] = useState(p.body ?? p.desc ?? p.text ?? '');
  const wx=id==='gzh'&&isIllustrated(p);
  const [digest,setDigest]=useState(p.digest||'');
  const [headline,setHeadline]=useState(p.coverTitle||'');
  const [tags, setTags] = useState((p.topics || p.tags || []).join('，'));
  const [warn, setWarn] = useState('');
  const [pending, setPending] = useState(false);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pending) return;
    setPending(true); setWarn('');
    try {
      if(wx){
        const built=await localJson<{bundleDir:string}>('/api/maitian/bundles/article','POST',{
          bundleDir:bundle.bundleDir,expectedVersion:bundle.updatedAt,
          article:{title,digest,body,coverTitle:headline,coverAt:p.coverAt,figures:p.figures,sourceKey:p.sourceKey,aiGenerated:p.aiGenerated},
        });
        const updated=(await api.getMaitianBundles()).find(b=>b.bundleDir===built.bundleDir);
        if(!updated)throw Error('没有找到更新后的排版，请刷新。');
        saved(updated);close();return;
      }
      const result = await localJson<Pick<MaitianBundleSummary, 'publishJson' | 'validation' | 'updatedAt'>>('/api/maitian/bundles/copy', 'POST', {
        bundleDir: bundle.bundleDir, version: bundle.updatedAt, id, title, body,
        tags: tags.split(/[,，\n]/).map(t => t.trim()).filter(Boolean),
      });
      saved({ ...bundle, ...result, platforms: [...new Set([...bundle.platforms, id])] });
      close();
    } catch (error: any) { setWarn(error.message || '保存失败，可复制当前文案后重试。'); setPending(false); }
  };
  return <dialog ref={ref} aria-label={names[id]+'文案'} onCancel={e => { e.preventDefault(); if (!pending) close(); }}
    className="max-w-[95vw] max-h-[94dvh] w-[560px] rounded-xl border border-subtle shadow-xl text-primary bg-surface backdrop:bg-black/45 overflow-y-auto">
    <form onSubmit={save} className="p-5 space-y-4 text-sm">
      <div><h3 className="font-semibold text-base">调整{names[id]}文案</h3>
        <p className="text-xs text-secondary leading-5 mt-1">{wx?'另存一个图文版本。按原段落号插图，请检查图片位置。':'只更新这份工程包。原项目、文案备份和已经填好的平台页面保持原样。'}</p></div>
      {id !== 'x' && <label className="block">标题
        <input aria-label="平台标题" className="field mt-1.5 w-full" value={title} onChange={e=>setTitle(e.target.value)}/>
      </label>}
      {wx&&<><label className="block">分享摘要<input className="field mt-1.5 w-full" value={digest} onChange={e=>setDigest(e.target.value)}/></label>
        <label className="block">封面标题，用 | 分行<input className="field mt-1.5 w-full" value={headline} onChange={e=>setHeadline(e.target.value)}/></label></>}
      <label className="block">正文 <span className="text-xs text-muted tabular-nums">{[...body].length} 字</span>
        <textarea aria-label="平台正文" rows={8} className="field mt-1.5 w-full leading-relaxed resize-y" value={body} onChange={e=>setBody(e.target.value)}/>
      </label>
      {id !== 'x' && id !== 'gzh' && <label className="block">话题或标签 <span className="text-xs text-muted">用逗号分隔</span>
        <input aria-label="平台标签" className="field mt-1.5 w-full" value={tags} onChange={e=>setTags(e.target.value)}/>
      </label>}
      {warn && <p role="alert" className="text-danger text-xs">{warn}</p>}
      <div className="flex justify-end gap-2">
        <button className="btn-secondary py-2 px-4" type="button" disabled={pending} onClick={close}>取消</button>
        <button className="btn-primary py-2 px-4" disabled={pending}>{pending ? '正在检查…' : '保存这一版'}</button>
      </div>
    </form>
  </dialog>;
}

export function MaitianPreview({ bundle, ids, copy, saved, busy }: {
  saved: (b: MaitianBundleSummary) => void; busy: boolean;
  bundle: MaitianBundleSummary; ids: Channel[]; copy: (text: string, key: string, msg: string) => void;
}) {
  const [edit, setEdit] = useState<{id: Channel; p: any; bundle: MaitianBundleSummary} | null>(null);
  const [key, setKey] = useState<Channel | null>(null);
  const id = key && ids.includes(key) ? key : ids[0];
  const b = bundle.publishJson;
  const read = useMemo(() => previewReader(bundle.bundleDir), [bundle.bundleDir, bundle.updatedAt]);
  const chosen = ids.join(',');
  useEffect(() => {
    if (!b || !chosen || busy) return;
    let live = true;
    // At most one prefetch in flight. The current platform gets priority.
    const warm = async () => {
      for (const target of chosen.split(',')) {
        const p = videoCoverPlan(b,target,platformDraft(b, target));
        if (!Array.isArray(p?.covers)) continue;
        for (const ratio of p.covers) {
          if (!live) return;
          if (typeof ratio !== 'string' || !Object.hasOwn(captions, ratio)) continue;
          await read(coverKey(p, ratio), ratio).catch(() => {});
        }
      }
    };
    const timer = window.setTimeout(() => void warm(), 180);
    return () => { live = false; window.clearTimeout(timer); };
  }, [read, chosen, busy, b]);
  if (!id || !b) return null;
  const raw = videoCoverPlan(b,id,platformDraft(b, id));
  // Allow fixing malformed legacy text fields without making the other
  // platform tabs unusable. This view never writes until the user saves.
  const p = raw && {
    ...raw,
    ...Object.fromEntries(['title','shortTitle','text','body','desc','video'].map(k =>
      [k, typeof raw[k] === 'string' ? raw[k] : undefined])),
    ...Object.fromEntries(['topics','tags','covers'].map(k =>
      [k, Array.isArray(raw[k]) ? raw[k].filter((x: unknown) => typeof x === 'string') : undefined])),
  };
  const title = p?.shortTitle || p?.title || '';
  const body = p?.body || p?.desc || p?.text || '';
  const list = p?.topics || p?.tags || [];
  const tags = (Array.isArray(list) ? list : []).map(t => '#' + t).join(' ');
  const rich=id==='gzh'&&isIllustrated(p);
  const complete = [body, tags].filter(Boolean).join('\n\n');
  return <div className="space-y-3 text-xs" aria-label="各平台文案和封面">
    {edit && <CopyEditor {...edit} saved={saved} close={() => setEdit(null)}/>}
    <div className="flex flex-wrap gap-x-1 gap-y-1 border-b border-subtle">
      {ids.map(k => <button key={k} type="button" aria-pressed={id === k} onClick={() => setKey(k)}
        className={`px-3 py-2 border-b-2 ${k === id ? 'border-accent text-accent font-semibold' : 'border-transparent text-muted hover:text-primary'}`}>{names[k]}</button>)}
    </div>
    {p ? <div className={rich?"grid gap-6 xl:grid-cols-[minmax(0,440px)_minmax(0,1fr)]":"flex flex-col md:flex-row gap-5"}>
      <div className="min-w-0 flex-1 space-y-2.5">
        {p.derivedFrom && <p className="text-warning">沿用{names[p.derivedFrom]}现有文案，请确认适合公众号。</p>}
        {title && <div className="flex gap-2 justify-between"><strong className="text-sm break-words">{title}</strong><button type="button" className="shrink-0 flex items-center gap-1 text-muted hover:text-accent" onClick={() => copy(title, 'm-title', '已复制标题')}><Copy size={12}/>复制标题</button></div>}
        {id==='gzh'&&isIllustrated(p)?<ArticleView article={p} read={read}/>:<p className="whitespace-pre-wrap break-words max-h-56 overflow-y-auto text-[13px] text-secondary leading-relaxed">{body}</p>}
        {tags && <p className="text-accent leading-6">{tags}</p>}
        <div className="flex gap-3 flex-wrap text-muted text-[11px] items-center">
          <button type="button" disabled={!complete} className="btn-secondary px-2.5 py-1.5" onClick={() => copy(complete, 'm-body', '已复制正文和话题')}><Copy size={12}/>复制正文</button>
          {!(id === 'x' && ['article', 'article+quote'].includes(p.mode)) &&
            <button type="button" disabled={busy} className="btn-secondary px-2.5 py-1.5" onClick={() => setEdit({id, p, bundle})}><Pencil size={12}/>调整文案</button>}
          <span>{[...body].length} 字</span>
          {id !== 'gzh' && (p.video || b.video) && <span>视频 · {p.video || b.video}</span>}
        </div>
      </div>
      {rich?<aside className="min-w-0 space-y-4" aria-label="分享卡片与配图">
        <h3 className="text-sm font-semibold">分享卡片</h3>
        <div className="grid gap-4 grid-cols-[minmax(0,2.35fr)_minmax(0,1fr)]">
          {p.covers.map(ratio=><Cover large key={id+ratio+bundle.updatedAt} read={read} name={names[id]} ratio={ratio} code={coverKey(p,ratio)}/>)}
        </div>
        <div className="border-t border-subtle pt-4 space-y-3">
          <div className="flex gap-2 items-baseline"><h3 className="text-sm font-semibold">正文配图</h3><span className="text-muted">原片取帧 · {p.figures.length} 张</span></div>
          {p.figures.map(f=><FrameRow key={f.key} read={read} frame={f}/>)}
        </div>
      </aside>:<div className="flex flex-wrap items-start gap-3">
        {p.covers?.length ? p.covers.map((ratio: string) => <Cover key={id + ratio + bundle.updatedAt} read={read} name={names[id]} ratio={ratio} code={coverKey(p, ratio)}/>)
          : <span className="flex items-center gap-1 text-muted"><ImageIcon size={13}/>{id === 'x' ? '沿用视频预览' : '未配独立封面'}</span>}
      </div>}
    </div> : <p>这份工程包里还没有{names[id]}文案。</p>}
  </div>;
}
