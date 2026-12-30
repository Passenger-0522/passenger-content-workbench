import React, { useState } from 'react';
import { AlertCircle, ArrowUpRight, CheckCircle2, LoaderCircle, RotateCcw, Square, QrCode } from 'lucide-react';
import { localJson } from '../api';
import { type PublicationReceipt, names, receiptLabels, finished, hasReceipt, manualReview, retryable, type AutoFillJobSnapshot, type AutoFillPlatformState, type Channel } from '../maitian';

export function MaitianProgress({ job, busy, stop, focus, retry, verify }: {
  job: AutoFillJobSnapshot; busy: boolean; stop: () => void; focus: (tab: string) => void;
  verify:(ids:Channel[])=>void;
  retry: (ids: Channel[], force?: boolean) => void;
}) {
  const [repeat, setRepeat] = useState<Channel | null>(null);
  const needsCheck = (s: AutoFillPlatformState) => s.status === '需核对' || s.status === '上传失败' || (s.sent && !s.formDone);
  const fixes = job.states.filter(s => job.action!=='verify' && !s.receipt && retryable(s.status) && !needsCheck(s));
  const manual=job.states.find(s=>s.id==='xhs'&&s.status==='待你发布'&&!s.receipt);
  const receipts = job.states.filter(s => s.receipt);
  const pending=manual?1:0;
  const draft=job.articleMode==='draft';
  const results = Boolean(receipts.length || job.action==='publish' || job.action==='verify');
  const online = job.states.filter(s=>!s.lastCheckFailed && s.status==='已发布' && s.receipt?.status==='published').length;
  const reviewing = job.states.filter(s=>!s.lastCheckFailed && s.status==='审核中' && s.receipt?.status==='review').length;
  const remaining=job.states.length-online-reviewing-pending;
  const ready = job.states.filter(s => finished(s.status)).length;
  const attention = job.states.filter(s => s.status === manualReview || retryable(s.status) || s.status === '素材待补').length;
  return (
    <section className="panel p-4 sm:p-5 text-xs space-y-3" aria-label="分发进度">
      <div className="flex flex-wrap gap-3 justify-between items-center">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold break-words">{job.running ? '分发进行中' : '上次分发'} · {job.name}</h2>
          <p aria-live="polite" className="text-muted mt-1">{draft ? (job.running?"正在保存微信草稿":job.states[0]?.status==="草稿已核对"?"草稿已核对 · 未发表、未群发":"微信草稿需查看 · 未发表") : results
            ? [online+' 已发布',reviewing+' 审核中',manual&&(manual.lastCheckFailed?'小红书待核验':'小红书等你手动发布'),remaining>0&&remaining+(job.running?' 处理中':' 需查看')].filter(Boolean).join(' · ')
            : `${ready} / ${job.states.length} 已填表${attention ? ' · '+attention+' 项需查看':''} · 未公开发布`}
            {job.network && <span> · {({ checking: '正检查国内出口', mainland: '国内检测站返回大陆出口', other: '检测站返回非大陆出口', unknown: '国内出口未确认' })[job.network.status]}</span>}
            {job.network?.split && <span> · {({active:'临时规则分流中',restored:'已恢复全局模式',changed:'已保留当前网络设置',failed:'请检查分流恢复'})[job.network.split]}</span>}</p>
        </div>
        {!job.running && manual && <button type="button" className="btn-secondary px-3 py-2" disabled={busy} onClick={()=>verify(['xhs'])}>我已手动发布，核验小红书</button>}
        {!job.running && receipts.length>0 && <button type="button" className="btn-secondary px-3 py-2" disabled={busy} onClick={()=>verify(receipts.map(s=>s.id))}><RotateCcw size={13}/>只核验回执</button>}
        {job.running
          ? <button type="button" className="btn-secondary text-danger px-3 py-2" onClick={stop}><Square className="h-3 w-3" />停止后续操作</button>
          : fixes.length > 1 && <button type="button" className="btn-secondary px-3 py-2" disabled={busy} onClick={() => retry(fixes.map(s => s.id))}><RotateCcw className="h-3.5 w-3.5"/>{job.action==='publish'?'继续处理未完成的':'只重试未完成的'} {fixes.length} 项</button>}
      </div>
      {job.error && <p className="text-danger" role="alert">{job.error}</p>}
      <div className="divide-y divide-[rgb(var(--border-subtle))]">
        {job.states.map(s => {
          const ready = finished(s.status), error = retryable(s.status) || s.status === '素材待补';
          const wall = ['等你验证','未登录','需要本人确认'].includes(s.status);
          const urgent = s===manual || s.lastCheckFailed || wall || error || s.status === manualReview || (hasReceipt(s.status) && !['已发布','审核中'].includes(s.status));
          const Icon = wall ? QrCode : urgent ? AlertCircle : ready ? CheckCircle2 : LoaderCircle;
          const tip = s===manual ? (s.lastCheckFailed?'暂未查到唯一匹配的笔记，请稍后再核验，不要重复发布':'已上传填好，请在小红书原页手动点发布。已发过请只核验')
            : s.receipt && hasReceipt(s.status) ? (s.attention?.at(-1) ||
            (s.receipt.evidence==='history'?'已导入原有回执':s.receipt.evidence==='manager'?'作品管理页已核对':'已有提交记录，后续只核验')) : ready && s.attention?.length ? s.attention.join(' · ')
            : s.logs.at(-1)?.msg || (ready ? '可以到原页核对' : '检查原页面后再继续');
          const label = s.status === '封面待补' ? '只补封面' : s.status === '网络待确认' ? '再测并继续' : s.sent ? '继续检查' : '单独重试';
          return (
            <div key={s.id} className="py-3 last:pb-0 flex flex-wrap items-start gap-x-4 gap-y-2" data-channel={s.id}>
              <div className="flex items-center gap-2 min-w-[158px] mt-1">
                <Icon size={15} className={urgent ? 'text-warning' : ready ? 'text-success' : 'animate-spin text-accent'}/>
                <span className="font-semibold w-14">{s.name}</span>
                <span className={urgent ? 'text-warning font-semibold' : ready ? 'text-success' : 'text-secondary'}>{s===manual&&s.lastCheckFailed?'待核验':s.lastCheckFailed&&s.receipt&&!wall?'核验未更新':s.status} {s.progress}</span>
              </div>
              <div className="flex-1 basis-56 min-w-0 mt-1 text-secondary break-words">
                {s.id==='gzh'&&s.logs.length?s.logs.at(-1)?.msg:s.lastCheckFailed&&s.receipt ? (s.status==='网络待确认'?'本次线路未通过检测':'本次未取得新的核验结果')+'，保留上次回执，未重复提交' : tip}
                {s.receipt && <div className="text-[11px] text-muted mt-1">
                  {s.receipt.ai && <span>含 AI 生成内容 · </span>}{s.receipt.checkedAt?'核验于 ':'记录于 '}
                  {new Date(s.receipt.checkedAt||s.receipt.at).toLocaleString('zh-CN',{hour12:false})}
                  {s.status==='审核中' && ' · 公开时间以平台为准'}
                </div>}
                {s.logs.length > 1 && <details className="mt-1 text-[11px] text-muted">
                  <summary className="cursor-pointer w-max">查看过程</summary>
                  <ul className="mt-1 space-y-0.5">{s.logs.map((l, i) => <li key={i} className={l.kind === 'err' ? 'text-danger' : ''}>{new Date(l.ts).toLocaleTimeString('zh-CN', { hour12: false })}　{l.msg}</li>)}</ul>
                </details>}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {s.receipt?.url && <a className="btn-secondary text-accent px-2.5 py-1.5" href={s.receipt.url} target="_blank" rel="noopener noreferrer">作品链接<ArrowUpRight size={13}/></a>}
                {s.tabId && (!s.receipt||wall) && <button type="button" className={`${wall || s===manual ? 'btn-primary' : 'btn-secondary'} px-2.5 py-1.5`} onClick={() => focus(s.tabId!)}>{s===manual?'打开小红书原页':wall ? '去验证' : '查看原页'}<ArrowUpRight size={13}/></button>}
                {!job.running && !results && s.status === '需核对' && s.sent && s.tabId && s.videoStamp && ['xhs','douyin','channels'].includes(s.id) &&
                  <button type="button" disabled={busy} onClick={() => retry([s.id])} className="btn-secondary px-2.5 py-1.5">只核对原页</button>}
                {!job.running && fixes.includes(s) && <button type="button" disabled={busy} onClick={() => retry([s.id])} className="btn-secondary px-2.5 py-1.5">{draft?'继续存稿':job.action==='publish'?(s.id==='xhs'?'继续填表':'继续发布'):label}</button>}
                {!job.running && !results && (s.sent || ready || needsCheck(s)) && (
                  repeat === s.id ? <div className="flex items-center gap-2 text-warning">
                    <span>会再开一页{!['gzh','x'].includes(s.id) ? '并重传视频' : '并重新填入'}。</span>
                    <button type="button" disabled={busy} className="font-semibold underline" onClick={() => { setRepeat(null); retry([s.id], true); }}>确认重做</button>
                    <button type="button" onClick={() => setRepeat(null)}>取消</button>
                  </div> : <button type="button" className="text-[11px] text-muted hover:text-primary px-1 py-1.5" disabled={busy} onClick={() => setRepeat(s.id)}>重新填表</button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function MaitianReceipts({bundleDir,version,visibleUrls,onVerify,busy}:{
  bundleDir:string; version:string; visibleUrls:string[]; busy:boolean; onVerify:(ids:Channel[])=>void;
}) {
  const [data,setData]=useState<Array<PublicationReceipt & {id:Channel}>>([]);
  const [error,setError]=useState('');
  React.useEffect(()=>{
    let live=true;
    setData([]);setError('');
    if (bundleDir) void localJson<{receipts:Array<PublicationReceipt & {id:Channel}>}>('/api/maitian/publish/receipts','POST',{bundleDir})
      .then(r=>{if(live)setData(r.receipts||[]);})
      .catch(()=>{if(live)setError('这份工程包的历史回执暂时无法读取。');});
    return ()=>{live=false;};
  },[bundleDir,version]);
  const rows=data.filter(r=>!r.url || !visibleUrls.includes(r.url));
  if (error) return <p className="text-xs text-warning">{error}</p>;
  if (!rows.length) return null;
  return <details className="panel p-4 text-xs" open>
    <summary className="cursor-pointer font-semibold">本工程包的历史发布记录 · {rows.length}</summary>
    <div className="mt-2 divide-y divide-[rgb(var(--border-subtle))]">
      {rows.map(r=><div className="py-2 flex flex-wrap items-center gap-3" key={r.id+r.at}>
        <strong className="w-14">{names[r.id]}</strong>
        <span className={r.status==='published'?'text-success':'text-warning'}>{receiptLabels[r.status]}</span>
        <span className="text-muted flex-1">{new Date(r.checkedAt||r.at).toLocaleString('zh-CN',{hour12:false})}</span>
        {r.url && <a href={r.url} target="_blank" rel="noopener noreferrer" className="text-accent inline-flex items-center">作品链接<ArrowUpRight size={13}/></a>}
      </div>)}
    </div>
    <button type="button" className="btn-secondary py-1.5 px-2.5 mt-2" disabled={busy} onClick={()=>onVerify([...new Set(data.map(r=>r.id))])}>核验当前成片</button>
  </details>;
}
