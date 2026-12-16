import { PageHeader } from './ui/PageHeader';
import React, { useState, useEffect } from 'react';
import { Sparkles, Check, Edit3, PenTool, Plus, Trash2, CheckCircle2, Layers } from 'lucide-react';
import { Topic, PersonaProfile } from '../types';
import { api } from '../api';

interface IdeaStudioProps {
  topics: Topic[];
  activeTopicId: string | null;
  setActiveTopicId: (id: string) => void;
  onRefreshTopics: () => void;
  onGoToStudioWithTopic: (topicId: string) => void;
  persona: PersonaProfile | null;
}

const INPUT_CLS = 'field';

export const IdeaStudio: React.FC<IdeaStudioProps> = ({
  topics, activeTopicId, setActiveTopicId, onRefreshTopics, onGoToStudioWithTopic,
}) => {
  const candidates = topics.filter(t => t.status !== 'rejected');
  const active = candidates.find(t => t.id === activeTopicId) || candidates[0] || null;

  const [generating, setGenerating] = useState(false);
  const [saved, setSaved] = useState(false);
  const [outline, setOutline] = useState({ id: 'angle-1', hook: '', points: [] as string[], cta: '', customNotes: '' });

  const loadOutline = (o?: { id: string; hook: string; points?: string[]; cta?: string; customNotes?: string }, keepNotes = false) =>
    setOutline(prev => ({
      id: o?.id || 'angle-1', hook: o?.hook || '', points: o?.points ? [...o.points] : [],
      cta: o?.cta || '', customNotes: keepNotes ? prev.customNotes : o?.customNotes || '',
    }));

  useEffect(() => {
    if (!active) return;
    if (!activeTopicId) setActiveTopicId(active.id);
    loadOutline(active.selectedOutline || active.outlines?.[0]);
  }, [active?.id]);

  const handleGenerate = async () => {
    if (!active) return;
    setGenerating(true);
    try {
      const res = await api.generateOutlines(active.id);
      if (res.outlines?.length) loadOutline(res.outlines[0]);
      onRefreshTopics();
    } catch (err: any) { alert(err.message || '生成思路失败，请检查 Gemini API 配置'); }
    finally { setGenerating(false); }
  };

  const handleSave = async () => {
    if (!active) return;
    const name = active.outlines?.find(o => o.id === outline.id)?.name || '自定义思路方案';
    try {
      await api.updateTopic(active.id, {
        selectedOutline: { ...outline, name },
        status: active.status === 'pending' ? 'accepted' : active.status,
      });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
      onRefreshTopics();
    } catch (err) { console.error(err); }
  };

  return (
    <div className="studio-page">
      <PageHeader eyebrow="选题研究 · 思路共创" title="破题大纲与独家观点"
        description="从 AI 提供的 3 种大纲中选一个，调整论点、补充个人案例，再按你的思路和口吻生成正文。" />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-4 p-4 panel h-fit">
          <div className="flex items-center justify-between mb-3 px-1">
            <span className="text-xs font-bold text-secondary flex items-center gap-1.5"><Layers className="w-4 h-4 text-secondary" />待定思路选题池</span>
            <span className="text-[11px] text-muted">{candidates.length} 个选题</span>
          </div>
          <div className="space-y-2 max-h-[580px] overflow-y-auto pr-1">
            {!candidates.length ? (
              <div className="empty-state">暂无入选选题，请先在“热点与选题”中勾选</div>
            ) : candidates.map(t => (
              <div key={t.id} onClick={() => setActiveTopicId(t.id)} className={`p-3 rounded-xl border text-xs cursor-pointer transition ${t.id === active?.id ? 'bg-accent-soft border-accent' : 'bg-surface-subtle border-subtle hover:border-strong'}`}>
                <div className="flex items-center justify-between text-[11px] mb-1">
                  <span className="text-secondary font-medium">{t.category}</span>
                  {(t.selectedOutline || t.outlines?.length) && <span className="text-success flex items-center gap-0.5"><CheckCircle2 className="w-3 h-3" />已有思路</span>}
                </div>
                <div className="font-semibold text-primary line-clamp-2 leading-relaxed">{t.title}</div>
              </div>
            ))}
          </div>
        </div>

        <div className="lg:col-span-8">
          {!active ? (
            <div className="empty-state">请在左侧选择一个选题开始思路共创</div>
          ) : (
            <div className="p-5 panel space-y-5">
              <div className="p-4 rounded-xl bg-surface-subtle border border-subtle flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="text-[11px] text-secondary font-semibold">当前研讨选题</div>
                  <h3 className="text-base font-bold text-primary">{active.title}</h3>
                  <div className="text-xs text-muted"><span className="text-muted">切入角度：</span>{active.angleHook}</div>
                </div>
                <button onClick={handleGenerate} disabled={generating} className="px-4 py-2 rounded-lg bg-surface-subtle hover:bg-surface-hover text-accent border border-subtle text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50">
                  <Sparkles className={`w-3.5 h-3.5 ${generating ? 'animate-spin' : ''}`} />{generating ? 'Gemini 构思中...' : '重新生成3套思路'}
                </button>
              </div>

              {active.outlines?.length ? (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  {active.outlines.map(o => (
                    <div key={o.id} onClick={() => loadOutline(o, true)} className={`p-3.5 rounded-xl border text-xs cursor-pointer transition flex flex-col justify-between ${outline.id === o.id ? 'bg-accent-soft border-accent ring-1 ring-accent' : 'bg-surface-subtle border-subtle hover:border-strong'}`}>
                      <div>
                        <div className="flex items-center justify-between mb-1.5"><span className="font-bold text-primary">{o.name}</span>{outline.id === o.id && <Check className="w-3.5 h-3.5 text-accent" />}</div>
                        <p className="text-[11px] text-muted line-clamp-3 mb-2">{o.hook}</p>
                      </div>
                      <span className="text-[11px] text-secondary tabular-nums">{o.points?.length || 3} 个核心要点</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="p-5 rounded-xl bg-surface-subtle border border-subtle text-center space-y-2.5">
                  <p className="text-xs text-muted">该选题尚未生成 AI 思路大纲</p>
                  <button onClick={handleGenerate} disabled={generating} className="px-4 py-2 btn-primary">
                    <Sparkles className="w-3.5 h-3.5" />立即生成 3 种思路大纲
                  </button>
                </div>
              )}

              <div className="space-y-3.5 pt-2 border-t border-subtle">
                <h4 className="text-xs font-bold text-secondary uppercase tracking-wider flex items-center gap-1.5"><Edit3 className="w-3.5 h-3.5 text-secondary" />我的定制化行文思路细节</h4>
                <div>
                  <label className="block text-xs font-medium text-secondary mb-1">黄金开篇 Hook (抓人眼球前3秒)</label>
                  <textarea rows={2} value={outline.hook} onChange={e => setOutline(o => ({ ...o, hook: e.target.value }))} placeholder="输入痛点或反常识开篇..." className={INPUT_CLS} />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-medium text-secondary">核心论述要点 ({outline.points.length} 点)</label>
                    <button onClick={() => setOutline(o => ({ ...o, points: [...o.points, '新要点：阐述支撑论据或案例'] }))} className="text-[11px] text-accent hover:underline flex items-center gap-1"><Plus className="w-3 h-3" />增加论点</button>
                  </div>
                  <div className="space-y-2">
                    {outline.points.map((pt, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        <span className="w-5 text-center text-xs tabular-nums font-bold text-secondary">{idx + 1}.</span>
                        <input value={pt} onChange={e => setOutline(o => ({ ...o, points: o.points.map((p, i) => (i === idx ? e.target.value : p)) }))} className={INPUT_CLS} />
                        <button onClick={() => setOutline(o => ({ ...o, points: o.points.filter((_, i) => i !== idx) }))} className="p-1.5 text-muted hover:text-danger"><Trash2 className="w-3.5 h-3.5" /></button>
                      </div>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-secondary mb-1">结尾转化与互动号召 CTA</label>
                  <input value={outline.cta} onChange={e => setOutline(o => ({ ...o, cta: e.target.value }))} placeholder="金句收尾或评论区互动..." className={INPUT_CLS} />
                </div>
                <div>
                  <label className="block text-xs font-medium text-secondary mb-1">独家见解 / 必须加入的个人案例与金句 (选填)</label>
                  <textarea rows={2} value={outline.customNotes} onChange={e => setOutline(o => ({ ...o, customNotes: e.target.value }))} placeholder="指定案例或口头禅..." className={INPUT_CLS} />
                </div>
                <div className="pt-3 border-t border-subtle flex items-center justify-between">
                  <button onClick={handleSave} className="px-4 py-2 rounded-lg bg-surface-subtle hover:bg-surface-hover text-primary text-xs font-medium flex items-center gap-1.5">
                    {saved ? <><Check className="w-3.5 h-3.5 text-success" /><span className="text-success">已保存思路</span></> : '暂存此思路'}
                  </button>
                  <button onClick={async () => { await handleSave(); onGoToStudioWithTopic(active.id); }} className="px-5 py-2 btn-primary">
                    <PenTool className="w-3.5 h-3.5" />确认思路，立即按我的口吻写稿 ➔
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
