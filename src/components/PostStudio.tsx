import { PageHeader } from './ui/PageHeader';
import React, { useState, useEffect } from 'react';
import { PenTool, Sparkles, Copy, Check, Wand2, Save, CheckCircle2, Zap, Leaf, Layers } from 'lucide-react';
import { Topic, PersonaProfile } from '../types';
import { api } from '../api';

interface PostStudioProps {
  topics: Topic[];
  activeTopicId: string | null;
  onRefreshTopics: () => void;
  onRefreshKpi: () => void;
  persona: PersonaProfile | null;
  kpiStats: any;
  onGoToMatrix?: (data: { title: string; content: string }) => void;
}

const POLISH_PRESETS: Array<[string, string]> = [
  ['更犀利点', '把语气改得更辛辣直接，砍掉任何废话，增强反差感'],
  ['小红书精排版', '改写成小红书风格，段落极短，适当加入高频emoji和标签，视觉更吸引人'],
  ['强化互动CTA', '在文末强化金句总结，并设计一个引发强烈评论欲望的高互动提问'],
];

export const PostStudio: React.FC<PostStudioProps> = ({
  topics, activeTopicId, onRefreshTopics, onRefreshKpi, persona, kpiStats, onGoToMatrix,
}) => {
  const [viewMode, setViewMode] = useState<'studio' | 'batch'>('studio');
  const accepted = topics.filter(t => t.status !== 'rejected');
  const [selectedId, setSelectedId] = useState(activeTopicId || accepted[0]?.id || '');
  const current = accepted.find(t => t.id === selectedId) || accepted[0] || null;

  const [busy, setBusy] = useState({ gen: false, polish: false, clean: false, batch: false });
  const [flags, setFlags] = useState({ aiTone: false, copied: false, saved: false });
  const [post, setPost] = useState({ id: null as string | null, title: '', candidateTitles: [] as string[], content: '', tags: [] as string[] });
  const [batchIds, setBatchIds] = useState<string[]>([]);
  const [autoClean, setAutoClean] = useState(true);

  useEffect(() => { if (activeTopicId) setSelectedId(activeTopicId); }, [activeTopicId]);

  useEffect(() => {
    if (!current) return;
    api.getPosts().then(list => {
      const p = list.find(x => x.topicId === current.id);
      setPost(p
        ? { id: p.id, title: p.title, candidateTitles: p.candidateTitles || [p.title], content: p.content, tags: p.tags || [] }
        : { id: null, title: current.title, candidateTitles: [current.title], content: '', tags: ['爆款认知', '干货复盘', '超级个体'] });
    }).catch(console.error);
  }, [current?.id]);

  const flash = (k: keyof typeof flags, ms = 2000) => {
    setFlags(f => ({ ...f, [k]: true }));
    setTimeout(() => setFlags(f => ({ ...f, [k]: false })), ms);
  };

  const handleGenerate = async () => {
    if (!current) return;
    setBusy(b => ({ ...b, gen: true }));
    try {
      const { post: p } = await api.generatePost(current.id);
      if (p) {
        setPost({ id: p.id, title: p.title, candidateTitles: p.candidateTitles || [p.title], content: p.content, tags: p.tags || [] });
        onRefreshTopics();
        onRefreshKpi();
      }
    } catch (err: any) { alert(err.message || '生成文案失败，请检查 Gemini API 配置'); }
    finally { setBusy(b => ({ ...b, gen: false })); }
  };

  const handleTransform = async (mode: 'polish' | 'clean', prompt?: string) => {
    if (!post.content.trim()) return;
    setBusy(b => ({ ...b, [mode]: true }));
    try {
      const res = mode === 'polish' ? await api.polishPost(post.content, prompt || '') : await api.cleanWithLessAiTone(post.content);
      if (res.polished) {
        setPost(s => ({ ...s, content: res.polished }));
        if (post.id) await api.updatePost(post.id, { content: res.polished });
        if (mode === 'clean') flash('aiTone', 3500);
      }
    } catch (err: any) { alert(err.message || '处理失败'); }
    finally { setBusy(b => ({ ...b, [mode]: false })); }
  };

  const handleSave = async () => {
    try {
      if (!post.id) {
        await api.updatePost('new', { topicId: current?.id, title: post.title, candidateTitles: post.candidateTitles, content: post.content, tags: post.tags, status: 'completed' });
        onRefreshKpi();
      } else {
        await api.updatePost(post.id, { title: post.title, content: post.content, tags: post.tags });
      }
      flash('saved');
    } catch (e) { console.error(e); }
  };

  const handleBatch = async () => {
    if (!batchIds.length) return alert('请勾选至少一个选题！');
    setBusy(b => ({ ...b, batch: true }));
    try {
      await api.batchGeneratePosts(batchIds, autoClean);
      onRefreshTopics();
      onRefreshKpi();
      alert('🎉 批量流水线已生产完成，今日 KPI 已累计！');
      setBatchIds([]);
    } catch (err: any) { alert(err.message || '批量生产失败'); }
    finally { setBusy(b => ({ ...b, batch: false })); }
  };

  return (
    <div className="studio-page">
      <PageHeader eyebrow="内容精修 · 写作流水线" title="爆款文案生成与精修"
        description="沿用选题思路与个人口吻逐篇打磨，或批量生成每日 20 篇文案。">
        <div className="segments">
          <button onClick={() => setViewMode('studio')} aria-pressed={viewMode === 'studio'} className="segment"><PenTool className="w-3.5 h-3.5" />单篇精修工坊</button>
          <button onClick={() => setViewMode('batch')} aria-pressed={viewMode === 'batch'} className="segment"><Zap className="w-3.5 h-3.5 text-accent" />极速批量流水线</button>
        </div>
      </PageHeader>

      {viewMode === 'studio' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-4 p-4 panel space-y-3.5 h-fit">
            <div className="flex justify-between text-xs pb-2 border-b border-subtle"><span className="font-bold text-secondary">切换撰写选题</span><span className="text-muted">{accepted.length} 篇备选</span></div>
            <select value={selectedId} onChange={e => setSelectedId(e.target.value)} className="field font-medium">
              {accepted.map(t => <option key={t.id} value={t.id}>{t.status === 'generated' ? '已生成 · ' : '待生成 · '}{t.title}</option>)}
            </select>
            {current && (
              <div className="p-3.5 rounded-xl bg-surface-subtle border border-subtle space-y-2.5 text-xs">
                <div className="font-bold text-primary">{current.selectedOutline?.name || '默认大纲'}</div>
                <div className="p-2 bg-surface rounded-lg border border-subtle text-muted">
                  <span className="text-secondary font-semibold block text-[11px]">开篇 Hook：</span>
                  <p className="text-[11px] line-clamp-3">{current.selectedOutline?.hook || current.angleHook}</p>
                </div>
                {current.selectedOutline?.points?.length ? (
                  <div className="p-2 bg-surface rounded-lg border border-subtle text-muted">
                    <span className="text-secondary font-semibold block text-[11px]">核心要点：</span>
                    <ul className="text-[11px] list-disc list-inside space-y-0.5">{current.selectedOutline.points.map((pt, i) => <li key={i} className="line-clamp-2">{pt}</li>)}</ul>
                  </div>
                ) : null}
                <div className="pt-1.5 border-t border-subtle flex justify-between text-[11px] text-muted">
                  <span>注入口吻：</span><span className="text-secondary font-medium truncate max-w-[150px]">{persona?.toneStyle || '极度凝练犀利'}</span>
                </div>
              </div>
            )}
            <button onClick={handleGenerate} disabled={busy.gen || !current} className="w-full py-2.5 disabled:opacity-50 btn-primary">
              <Sparkles className={`w-4 h-4 ${busy.gen ? 'animate-spin' : ''}`} />{busy.gen ? 'Gemini 正在模仿口吻撰写...' : '开始生成正文文案'}
            </button>
          </div>

          <div className="lg:col-span-8 p-5 panel space-y-4">
            <div className="space-y-2">
              <div className="flex justify-between text-xs"><span className="font-semibold text-secondary">备选爆款标题：</span><span className="text-muted tabular-nums">字数: {post.content.length}</span></div>
              {post.candidateTitles.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {post.candidateTitles.map((t, i) => (
                    <button key={i} onClick={() => setPost(s => ({ ...s, title: t }))} className={`px-2.5 py-1 rounded-lg text-xs border ${post.title === t ? 'bg-accent-soft border-accent text-accent font-bold' : 'bg-surface-subtle border-subtle text-muted hover:border-strong'}`}>{t}</button>
                  ))}
                </div>
              )}
              <input value={post.title} onChange={e => setPost(s => ({ ...s, title: e.target.value }))} placeholder="标题..." className="w-full px-4 py-2.5 bg-surface-subtle border border-strong rounded-lg text-sm font-bold text-primary" />
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-secondary">正文内容：</span>
                  {flags.aiTone && <span className="flex items-center gap-1 text-[11px] text-success bg-success/10 border border-subtle px-2 py-0.5 rounded-full"><CheckCircle2 className="w-3 h-3" />去AI味净化完成</span>}
                </div>
                <div className="flex items-center gap-1.5 overflow-x-auto">
                  <button onClick={() => handleTransform('clean')} disabled={busy.clean || !post.content} className={`px-2.5 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap flex items-center gap-1 border disabled:opacity-40 ${flags.aiTone ? 'bg-success/10 text-success border-subtle' : 'bg-surface-subtle hover:bg-surface-hover text-accent border-subtle'}`}>
                    <Leaf className={`w-3 h-3 ${busy.clean ? 'animate-spin' : ''}`} />{busy.clean ? '净化中...' : '躺平·去AI味'}
                  </button>
                  <Wand2 className="w-3 h-3 text-secondary shrink-0" />
                  {POLISH_PRESETS.map(([lbl, pr]) => (
                    <button key={lbl} onClick={() => handleTransform('polish', pr)} disabled={busy.polish || !post.content} className="px-2.5 py-1 rounded-lg bg-surface-subtle hover:bg-surface-hover text-secondary text-[11px] whitespace-nowrap disabled:opacity-40">{lbl}</button>
                  ))}
                </div>
              </div>
              <textarea rows={14} value={post.content} onChange={e => setPost(s => ({ ...s, content: e.target.value }))} placeholder="文案正文将在此生成，可随时编辑..." className="w-full p-4 bg-surface-subtle border border-strong rounded-lg text-xs sm:text-sm text-primary leading-relaxed whitespace-pre-wrap" />
            </div>

            <input value={post.tags.join(' ')} onChange={e => setPost(s => ({ ...s, tags: e.target.value.split(/\s+/).filter(Boolean) }))} placeholder="话题标签（空格分隔）" className="w-full px-3 py-1.5 bg-surface-subtle border border-strong rounded-lg text-xs text-primary tabular-nums" />

            <div className="pt-3 border-t border-subtle flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button onClick={() => { navigator.clipboard.writeText(`${post.title}\n\n${post.content}\n\n${post.tags.map(t => `#${t}`).join(' ')}`); flash('copied'); }} disabled={!post.content} className="px-3.5 py-2 rounded-lg bg-surface-subtle hover:bg-surface-hover text-primary text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40">
                  {flags.copied ? <><Check className="w-3.5 h-3.5 text-success" />已复制</> : <><Copy className="w-3.5 h-3.5" />复制全文</>}
                </button>
                <button onClick={handleSave} disabled={!post.content} className="px-3.5 py-2 rounded-lg bg-surface-subtle hover:bg-surface-hover text-secondary text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40">
                  {flags.saved ? <><Check className="w-3.5 h-3.5 text-success" />已保存</> : <><Save className="w-3.5 h-3.5" />保存修改</>}
                </button>
              </div>
              <div className="flex items-center gap-2">
                {onGoToMatrix && (
                  <button onClick={() => onGoToMatrix({ title: post.title, content: post.content })} disabled={!post.content} className="px-4 py-2 disabled:opacity-40 btn-secondary">
                    <Layers className="w-4 h-4 text-secondary" />全矩阵分发
                  </button>
                )}
                <button onClick={handleSave} className="px-4 py-2 btn-primary">
                  <CheckCircle2 className="w-4 h-4" />定稿！计入 KPI
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="p-5 panel space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-primary flex items-center gap-2"><Zap className="w-5 h-5 text-accent" />极速流水线：批量产出今日帖子</h3>
              <p className="text-xs text-muted mt-0.5">勾选选题并发构思 + 注入个人口吻撰写，完成后自动累计 KPI。</p>
            </div>
            <div className="flex items-center gap-2">
              <button onClick={() => setBatchIds(accepted.map(t => t.id))} className="px-3 py-1.5 rounded-lg bg-surface-subtle hover:bg-surface-hover text-xs text-primary">全选 ({accepted.length})</button>
              <button onClick={() => setBatchIds([])} className="px-3 py-1.5 rounded-lg bg-surface-subtle hover:bg-surface-hover text-xs text-muted">清空</button>
            </div>
          </div>
          <div className="p-3.5 rounded-xl bg-surface-subtle border border-subtle flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-secondary">已选 <strong className="text-warning">{batchIds.length}</strong> 个</span>
              <span className="text-muted">|</span>
              <span className="text-muted">今日进度: {kpiStats?.completedCount || 0} / {kpiStats?.target || 20} 篇</span>
              <label className="flex items-center gap-1.5 cursor-pointer bg-surface-subtle border border-subtle px-2.5 py-1 rounded-lg text-[11px] text-accent">
                <input type="checkbox" checked={autoClean} onChange={e => setAutoClean(e.target.checked)} className="rounded border-strong text-primary bg-surface" />
                <Leaf className="w-3.5 h-3.5 text-secondary" />自动去AI味
              </label>
            </div>
            <button onClick={handleBatch} disabled={busy.batch || !batchIds.length} className="px-5 py-2 disabled:opacity-40 btn-primary">
              <Zap className={`w-4 h-4 ${busy.batch ? 'animate-bounce' : ''}`} />{busy.batch ? '正在批量生产...' : `启动批量生产 (${batchIds.length}篇)`}
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 max-h-[500px] overflow-y-auto pr-1">
            {accepted.map(t => {
              const sel = batchIds.includes(t.id);
              return (
                <div key={t.id} onClick={() => setBatchIds(p => (p.includes(t.id) ? p.filter(x => x !== t.id) : [...p, t.id]))} className={`p-3 rounded-xl border text-xs cursor-pointer flex items-start gap-2.5 ${sel ? 'bg-surface-subtle border-accent' : 'bg-surface-subtle border-subtle hover:border-strong'}`}>
                  <input type="checkbox" checked={sel} onChange={() => {}} className="mt-0.5 rounded border-strong text-primary bg-surface" />
                  <div className="flex-1 min-w-0">
                    <div className="flex justify-between text-[11px] mb-0.5">
                      <span className="text-secondary font-semibold">{t.category}</span>
                      {t.status === 'generated' && <span className="text-success tabular-nums">✓ 已成稿</span>}
                    </div>
                    <div className="font-bold text-primary line-clamp-2">{t.title}</div>
                    <div className="text-[11px] text-muted mt-0.5 line-clamp-1">{t.selectedOutline?.hook || t.angleHook}</div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
