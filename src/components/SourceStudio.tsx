import { PageHeader } from './ui/PageHeader';
import React, { useState, useEffect } from 'react';
import { Link, Plus, Sparkles, ExternalLink, RefreshCw, FolderPlus } from 'lucide-react';
import { ArticleSource } from '../types';
import { api } from '../api';
import { VideoTranscriptPipeline } from './VideoTranscriptPipeline';

interface SourceStudioProps {
  onGoToTopic?: (topicId: string) => void;
  onRefreshProjects?: () => void;
  onOpenProject?: (projectId: string) => void;
  onOpenInMaitian?: (projectId: string) => void;
}

const INPUT_CLS = 'field';

const ModalShell: React.FC<{ title: React.ReactNode; onClose: () => void; onSubmit: () => void; submitLabel: string; children: React.ReactNode }> = ({
  title, onClose, onSubmit, submitLabel, children,
}) => (
  <div className="modal-backdrop">
    <div role="dialog" aria-modal="true" className="modal-panel max-w-lg p-5 space-y-4">
      <h3 className="text-sm font-bold text-primary flex items-center gap-2">{title}</h3>
      <div className="space-y-3">{children}</div>
      <div className="flex justify-end gap-3 pt-1">
        <button onClick={onClose} className="px-3.5 py-1.5 rounded-xl text-xs text-muted hover:text-primary">取消</button>
        <button onClick={onSubmit} className="px-4 py-1.5 btn-primary">{submitLabel}</button>
      </div>
    </div>
  </div>
);

export const SourceStudio: React.FC<SourceStudioProps> = ({
  onGoToTopic, onRefreshProjects, onOpenProject, onOpenInMaitian,
}) => {
  const [sources, setSources] = useState<ArticleSource[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState<'none' | 'add' | 'decon'>('none');
  const [draft, setDraft] = useState({ url: '', author: '', rawMarkdown: '' });
  const [decon, setDecon] = useState({ audience: '', hook: '', structure: '', evidence: '', actionable: '' });

  const loadSources = async () => {
    setLoading(true);
    try {
      const list = await api.getSources();
      setSources(list);
      if (list.length) setSelectedId(prev => prev || list[0].id);
    } catch (e) { console.error('Failed to load sources:', e); }
    finally { setLoading(false); }
  };

  useEffect(() => { loadSources(); }, []);

  const current = sources.find(s => s.id === selectedId) || null;

  const handleCreate = async () => {
    if (!draft.url.trim() && !draft.rawMarkdown.trim()) return alert('请至少输入来源 URL 或文章 Markdown 内容');
    try {
      const created = await api.createSource({
        url: draft.url.trim() || undefined, canonicalId: draft.url.trim() || undefined,
        author: draft.author.trim() || '未知作者', rawMarkdown: draft.rawMarkdown,
        readabilityStatus: draft.rawMarkdown.trim() ? 'full' : 'link_only',
      });
      setSources([created, ...sources.filter(s => s.id !== created.id)]);
      setSelectedId(created.id);
      setModal('none');
      setDraft({ url: '', author: '', rawMarkdown: '' });
    } catch (e: any) { alert('保存来源失败: ' + e.message); }
  };

  const handleDeconstruct = async () => {
    if (!current) return;
    if (!current.rawMarkdown || current.readabilityStatus === 'link_only') return alert('⚠️ 该文章当前仅为外链，未抓取到全文，请先填入正文 Markdown。');
    if (!decon.hook.trim() && !decon.structure.trim() && !decon.evidence.trim() && !decon.actionable.trim()) return alert('请填写至少一项拆解分析');
    try {
      await api.deconstructSource(current.id, {
        audience: decon.audience.trim(), topicHook: decon.hook.trim(), structure: decon.structure.trim(),
        evidence: decon.evidence.trim(), rhythm: '', visuals: '', ending: '',
        actionablePoints: decon.actionable.split('\n').map(s => s.trim()).filter(Boolean),
      });
      alert('✅ 文章深度拆解报告已保存！');
      setModal('none');
      setDecon({ audience: '', hook: '', structure: '', evidence: '', actionable: '' });
      loadSources();
    } catch (e: any) { alert('拆解保存失败: ' + e.message); }
  };

  const handleExportHandoff = async () => {
    if (!current) return;
    try {
      const res = await api.exportSourceHandoff(current.id);
      alert(`📦 外部交接任务包已导出至：\n${res.taskDir}\n（任务ID: ${res.taskId}）`);
    } catch (e: any) { alert('导出外部拆解任务失败: ' + e.message); }
  };

  const handleConvert = async () => {
    if (!current) return;
    try {
      const d = current.deconstructions?.[0];
      const topic = await api.convertSourceToTopic(current.id, {
        title: `对标拆解转化：${current.title || current.author || current.canonicalId}`,
        angleHook: d?.topicHook || '', deconstructionId: d?.id,
      });
      alert(`🎉 已生成新选题：${topic.title}！`);
      onGoToTopic?.(topic.id);
    } catch (e: any) { alert('转化为选题失败: ' + e.message); }
  };

  return (
    <div className="studio-page">
      <PageHeader eyebrow="素材库 · 原文留档" title="来源资料与爆款拆解"
        description="保留原文，分开记录证据与推论。支持粘贴视频链接秒提口播并一键并发改写多平台。">
        <button onClick={() => setModal('add')} className="btn-primary">
          <Plus className="w-4 h-4" />收藏新文章 / 链接
        </button>
      </PageHeader>

      <VideoTranscriptPipeline
        onSourceCreated={loadSources}
        onRefreshProjects={onRefreshProjects}
        onOpenProject={onOpenProject}
        onOpenInMaitian={onOpenInMaitian}
      />

      <div className="grid grid-cols-12 gap-5">
        <div className="col-span-12 lg:col-span-4 panel p-3.5 space-y-2.5">
          <div className="flex items-center justify-between text-xs text-muted px-1 font-medium">
            <span>收藏资料库 ({sources.length})</span>
            <button onClick={loadSources} className="hover:text-primary"><RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /></button>
          </div>
          <div className="space-y-2 max-h-[700px] overflow-y-auto pr-1">
            {sources.map(s => {
              const linkOnly = s.readabilityStatus === 'link_only';
              return (
                <div key={s.id} onClick={() => setSelectedId(s.id)} className={`p-3 rounded-xl border cursor-pointer transition ${s.id === selectedId ? 'bg-accent-soft border-accent' : 'bg-surface border-subtle hover:bg-surface-hover'}`}>
                  <div className="flex items-start justify-between gap-1.5">
                    <span className="text-xs font-semibold text-primary line-clamp-1">{s.url || s.title || '未命名来源'}</span>
                    <span className={`text-[11px] px-1.5 py-0.5 rounded tabular-nums shrink-0 border ${linkOnly ? 'bg-warning/10 text-warning border-subtle' : 'bg-success/10 text-success border-subtle'}`}>{linkOnly ? '仅外链' : '全文已抓'}</span>
                  </div>
                  <div className="flex items-center gap-2 mt-1 text-[11px] text-muted">
                    <span>作者: {s.author || '未知'}</span><span>·</span><span>拆解: {s.deconstructions?.length || 0} 份</span>
                  </div>
                </div>
              );
            })}
            {!sources.length && !loading && <div className="empty-state">暂无资料，点击右上角添加</div>}
          </div>
        </div>

        <div className="col-span-12 lg:col-span-8 space-y-4">
          {current ? (
            <>
              <div className="panel p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="text-[11px] tabular-nums text-secondary uppercase">来源事实源档案</span>
                    <h3 className="text-sm font-bold text-primary flex items-center gap-2">
                      <span className="truncate max-w-md">{current.url || current.title || '无URL'}</span>
                      {current.url && <a href={current.url} target="_blank" rel="noreferrer" className="text-muted hover:text-accent"><ExternalLink className="w-3.5 h-3.5" /></a>}
                    </h3>
                  </div>
                  <div className="flex items-center gap-2">
                    <button onClick={handleExportHandoff} className="px-3 py-1.5 rounded-lg bg-surface-subtle hover:bg-surface-hover text-primary border border-strong text-xs font-semibold flex items-center gap-1.5"><ExternalLink className="w-3.5 h-3.5 text-accent" />导出交接任务</button>
                    <button onClick={() => setModal('decon')} className="px-3 py-1.5 btn-primary"><Sparkles className="w-3.5 h-3.5" />开展深度拆解</button>
                    {current.deconstructions?.length > 0 && (
                      <button onClick={handleConvert} className="px-3 py-1.5 btn-primary"><FolderPlus className="w-3.5 h-3.5" />转为新选题</button>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between text-[11px] font-semibold text-muted">
                  <div className="flex items-center gap-2">
                    <span>原文 Markdown 存盘</span>
                    {current.versions && current.versions.length > 1 && <span className="px-1.5 py-0.5 rounded bg-surface-subtle text-secondary border border-subtle text-[11px] tabular-nums">{current.versions.length} 个快照版本</span>}
                  </div>
                  <span className="text-[11px] text-muted tabular-nums">{current.rawMarkdown ? `${current.rawMarkdown.length} 字符` : '空'}{current.currentContentHash && ` · ${current.currentContentHash}`}</span>
                </div>
                <div className="p-3 bg-surface-subtle border border-subtle rounded-xl text-xs text-secondary whitespace-pre-wrap leading-relaxed max-h-56 overflow-y-auto">
                  {current.rawMarkdown || '（当前仅存外链，未抓取到全文）'}
                </div>

                {current.versions && current.versions.length > 1 && (
                  <div className="p-2.5 bg-surface border border-subtle rounded-lg space-y-1 max-h-28 overflow-y-auto">
                    {current.versions.map((v, i) => (
                      <div key={v.versionId} className="flex justify-between text-[11px] text-muted tabular-nums bg-surface-subtle px-2 py-1 rounded">
                        <span>v{current.versions!.length - i} · {v.versionId} ({v.contentHash})</span>
                        <span>{new Date(v.capturedAt).toLocaleString()} · {v.method}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="panel p-4 space-y-3">
                <div className="flex justify-between text-xs">
                  <span className="font-semibold text-primary">拆解分析报告 ({current.deconstructions?.length || 0})</span>
                  <span className="text-[11px] text-muted">前3秒钩子 · 结构框架 · 落地动作清单</span>
                </div>
                {current.deconstructions?.length ? current.deconstructions.map(d => (
                  <div key={d.id} className="p-3.5 rounded-xl bg-surface-subtle border border-subtle space-y-2 text-xs">
                    <div className="flex justify-between text-[11px] text-muted tabular-nums border-b border-subtle pb-1">
                      <span>报告 ID: {d.id}</span>
                      {d.sourceVersionId && <span className="text-secondary">来源版本: {d.sourceVersionId} ({d.sourceContentHash?.slice(0, 8)})</span>}
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div><span className="text-[11px] text-secondary tabular-nums block">开头钩子:</span><p className="text-primary font-medium">{d.topicHook}</p></div>
                      <div><span className="text-[11px] text-secondary tabular-nums block">行文结构:</span><p className="text-primary">{d.structure}</p></div>
                    </div>
                    <div className="pt-1 border-t border-subtle"><span className="text-[11px] text-secondary tabular-nums block">核心论据:</span><p className="text-secondary">{d.evidence}</p></div>
                    {d.actionablePoints?.length > 0 && (
                      <div className="pt-1 border-t border-subtle">
                        <span className="text-[11px] text-secondary tabular-nums block">可借鉴落地动作:</span>
                        <ul className="list-disc list-inside text-secondary">{d.actionablePoints.map((pt, i) => <li key={i}>{pt}</li>)}</ul>
                      </div>
                    )}
                  </div>
                )) : <div className="empty-state">尚未拆解，点击上方「开展深度拆解」</div>}
              </div>
            </>
          ) : <div className="panel p-12 text-center text-muted text-xs">请从左侧选择一个来源，或点击右上角添加新文章</div>}
        </div>
      </div>

      {modal === 'add' && (
        <ModalShell title={<><Link className="w-4 h-4 text-secondary" />收藏新文章 / 来源链接</>} onClose={() => setModal('none')} onSubmit={handleCreate} submitLabel="保存到资料库">
          <input value={draft.url} onChange={e => setDraft({ ...draft, url: e.target.value })} placeholder="文章公开 URL (https://...)" className={INPUT_CLS} />
          <input value={draft.author} onChange={e => setDraft({ ...draft, author: e.target.value })} placeholder="博主 / 作者" className={INPUT_CLS} />
          <textarea rows={6} value={draft.rawMarkdown} onChange={e => setDraft({ ...draft, rawMarkdown: e.target.value })} placeholder="文章全文 Markdown (可选)" className={INPUT_CLS} />
        </ModalShell>
      )}

      {modal === 'decon' && (
        <ModalShell title={<><Sparkles className="w-4 h-4 text-accent" />录入深度拆解分析</>} onClose={() => setModal('none')} onSubmit={handleDeconstruct} submitLabel="保存拆解报告">
          <input value={decon.hook} onChange={e => setDecon({ ...decon, hook: e.target.value })} placeholder="开头钩子 Hook" className={INPUT_CLS} />
          <input value={decon.structure} onChange={e => setDecon({ ...decon, structure: e.target.value })} placeholder="行文结构 Structure（如：痛点 → 逻辑 → SOP）" className={INPUT_CLS} />
          <textarea rows={3} value={decon.evidence} onChange={e => setDecon({ ...decon, evidence: e.target.value })} placeholder="原文核心论据与证据" className={INPUT_CLS} />
          <textarea rows={3} value={decon.actionable} onChange={e => setDecon({ ...decon, actionable: e.target.value })} placeholder="可借鉴落地动作 (一行一条)" className={INPUT_CLS} />
        </ModalShell>
      )}
    </div>
  );
};
