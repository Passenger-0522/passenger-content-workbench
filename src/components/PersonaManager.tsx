import { PageHeader } from './ui/PageHeader';
import React, { useState, useEffect } from 'react';
import { Sparkles, Plus, Trash2, Check, Save, FileText, BadgeCheck, Code2, Leaf } from 'lucide-react';
import { PersonaProfile } from '../types';
import { api } from '../api';

interface PersonaManagerProps {
  persona: PersonaProfile | null;
  onRefreshPersona: () => void;
}

const LESS_AI_RULES = [
  '1. 翻案腔消解', '2. 顿号密排疏解', '3. 句式同构打散', '4. 破折号滥用抑制',
  '5. 提示冒号/空转句清理', '6. 序数词小标题去模版', '7. 拟人喻体还原机制', '8. 数据概括恢复动词',
  '9. 禁用八股起手式', '10. 5类定向翻译腔清洗', '11. 段首零主语补回指',
];

const INPUT_CLS = 'field';

export const PersonaManager: React.FC<PersonaManagerProps> = ({ persona, onRefreshPersona }) => {
  const [extracting, setExtracting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [form, setForm] = useState({
    toneStyle: '', vocabularyTraits: '', structureHabits: '',
    punctuationEmojiHabits: '', openingStyle: '', closingStyle: '', systemPromptTemplate: '',
  });
  const [sampleModal, setSampleModal] = useState(false);
  const [sample, setSample] = useState({ title: '', content: '', likesOrStats: '' });

  useEffect(() => {
    if (!persona) return;
    setForm({
      toneStyle: persona.toneStyle || '', vocabularyTraits: persona.vocabularyTraits?.join('、') || '',
      structureHabits: persona.structureHabits?.join('\n') || '', punctuationEmojiHabits: persona.punctuationEmojiHabits || '',
      openingStyle: persona.openingStyle || '', closingStyle: persona.closingStyle || '',
      systemPromptTemplate: persona.systemPromptTemplate || '',
    });
  }, [persona]);

  const setField = (k: keyof typeof form, v: string) => setForm(prev => ({ ...prev, [k]: v }));

  const handleExtract = async () => {
    setExtracting(true);
    try {
      const res = await api.extractPersona();
      if (res.persona) { onRefreshPersona(); alert('✨ Gemini 已成功完成口吻特征提炼！'); }
    } catch (err: any) { alert(err.message || '提炼口吻画像失败，请检查 Gemini API 配置'); }
    finally { setExtracting(false); }
  };

  const handleAddSample = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sample.title.trim() || !sample.content.trim()) return;
    try {
      await api.addHistoricalSample({ title: sample.title, content: sample.content, likesOrStats: sample.likesOrStats || '高赞爆款' });
      setSample({ title: '', content: '', likesOrStats: '' });
      setSampleModal(false);
      onRefreshPersona();
    } catch (err) { console.error(err); }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await api.updatePersona({
        ...form,
        vocabularyTraits: form.vocabularyTraits.split(/[、,，\s]+/).filter(Boolean),
        structureHabits: form.structureHabits.split('\n').filter(Boolean),
      });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
      onRefreshPersona();
    } catch (err) { console.error(err); }
    finally { setSaving(false); }
  };

  const samples = persona?.historicalSamples || [];

  return (
    <div className="studio-page">
      <PageHeader eyebrow="人设声线 · 历史样本" title="我的写作口吻"
        description="从历史爆款作品提取用词、语气和断句节奏，用于生成符合你个人风格的文案。">
        <button onClick={handleExtract} disabled={extracting} className="btn-primary">
          <Sparkles className={`w-4 h-4 ${extracting ? 'animate-spin' : ''}`} />
          {extracting ? '正在分析文字指纹...' : '一键从样本提炼口吻画像'}
        </button>
      </PageHeader>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-5 p-5 panel flex flex-col min-h-[500px]">
          <div className="flex items-center justify-between mb-2">
            <h3 className="font-bold text-sm text-primary flex items-center gap-2"><FileText className="w-4 h-4 text-accent" />历史爆款样本库 ({samples.length})</h3>
            <button onClick={() => setSampleModal(true)} className="px-3 py-1 rounded-lg bg-surface-subtle text-accent hover:bg-surface-hover border border-subtle text-xs font-medium flex items-center gap-1">
              <Plus className="w-3.5 h-3.5" />录入新样本
            </button>
          </div>
          <div className="flex-1 space-y-2.5 overflow-y-auto max-h-[480px] pr-1 mt-2">
            {!samples.length ? (
              <div className="empty-state">暂无样本，点击右上角录入历史爆款文案</div>
            ) : samples.map(s => (
              <div key={s.id} className="p-3 rounded-xl bg-surface-subtle border border-subtle space-y-1.5 group">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-xs font-bold text-primary line-clamp-1">{s.title}</h4>
                  <div className="flex items-center gap-2 shrink-0">
                    {s.likesOrStats && <span className="text-[11px] bg-surface-subtle text-secondary tabular-nums px-1.5 py-0.5 rounded">{s.likesOrStats}</span>}
                    <button onClick={async () => { await api.deleteHistoricalSample(s.id); onRefreshPersona(); }} className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-muted hover:text-danger"><Trash2 className="w-3.5 h-3.5" /></button>
                  </div>
                </div>
                <p className="text-[11px] text-muted line-clamp-4 leading-relaxed whitespace-pre-wrap bg-surface p-2 rounded-lg border border-subtle">{s.content}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="lg:col-span-7 p-5 panel space-y-3.5">
          <div className="flex items-center justify-between pb-3 border-b border-subtle">
            <h3 className="font-bold text-sm text-primary flex items-center gap-2"><BadgeCheck className="w-4 h-4 text-secondary" />我的专属口吻特征画像</h3>
            <button onClick={handleSave} disabled={saving} className="px-4 py-1.5 btn-primary disabled:opacity-50">
              {saved ? <><Check className="w-3.5 h-3.5 text-success" />画像已更新</> : <><Save className="w-3.5 h-3.5" />保存画像设置</>}
            </button>
          </div>

          <div>
            <label className="block text-xs font-medium text-secondary mb-1">口吻基调与情感色彩</label>
            <input value={form.toneStyle} onChange={e => setField('toneStyle', e.target.value)} placeholder="极度凝练、大白话直击本质" className={INPUT_CLS} />
          </div>
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">标志性用词与口头禅（顿号或空格隔开）</label>
            <input value={form.vocabularyTraits} onChange={e => setField('vocabularyTraits', e.target.value)} placeholder="本质上、闭环、信息差、手把手" className={`${INPUT_CLS} tabular-nums`} />
          </div>
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">段落呼吸感与排版节奏习惯（每行一条）</label>
            <textarea rows={3} value={form.structureHabits} onChange={e => setField('structureHabits', e.target.value)} className={`${INPUT_CLS} font-mono`} />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div><label className="block text-xs font-medium text-primary mb-1">标点与表情习惯</label><input value={form.punctuationEmojiHabits} onChange={e => setField('punctuationEmojiHabits', e.target.value)} className={INPUT_CLS} /></div>
            <div><label className="block text-xs font-medium text-primary mb-1">结尾 CTA 与互动风格</label><input value={form.closingStyle} onChange={e => setField('closingStyle', e.target.value)} className={INPUT_CLS} /></div>
          </div>

          <div className="p-3.5 rounded-xl bg-surface-subtle border border-subtle space-y-2">
            <div className="flex items-center gap-2 text-xs font-bold text-primary">
              <Leaf className="w-4 h-4 text-secondary" />lieflat-less-ai-tone (躺平·去AI味)
              <span className="text-[11px] tabular-nums px-1.5 py-0.5 rounded bg-success/10 text-success">已激活 · 11项规则</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
              {LESS_AI_RULES.map(r => <span key={r} className="text-[11px] px-2 py-1 rounded bg-surface border border-subtle text-secondary tabular-nums">{r}</span>)}
            </div>
          </div>

          <div>
            <label className="text-xs font-medium text-secondary mb-1 flex items-center justify-between">
              <span className="flex items-center gap-1"><Code2 className="w-3.5 h-3.5 text-secondary" />专属 System Prompt 写作指令</span>
              <span className="text-[11px] text-muted">每次调用 Gemini 时强制注入</span>
            </label>
            <textarea rows={4} value={form.systemPromptTemplate} onChange={e => setField('systemPromptTemplate', e.target.value)} className={`${INPUT_CLS} font-mono text-secondary leading-relaxed`} />
          </div>
        </div>
      </div>

      {sampleModal && (
        <div className="modal-backdrop">
          <div role="dialog" aria-modal="true" className="modal-panel max-w-lg p-6 space-y-4">
            <h3 className="text-base font-bold text-primary flex items-center gap-2"><Plus className="w-4 h-4 text-accent" />录入历史高赞爆款文案样本</h3>
            <form onSubmit={handleAddSample} className="space-y-3">
              <input required value={sample.title} onChange={e => setSample(s => ({ ...s, title: e.target.value }))} placeholder="样本标题 *" className={INPUT_CLS} />
              <input value={sample.likesOrStats} onChange={e => setSample(s => ({ ...s, likesOrStats: e.target.value }))} placeholder="历史互动数据/标签（如：2.3w点赞，选填）" className={INPUT_CLS} />
              <textarea rows={8} required value={sample.content} onChange={e => setSample(s => ({ ...s, content: e.target.value }))} placeholder="粘贴真实爆款文案全文..." className={`${INPUT_CLS} font-mono`} />
              <div className="flex justify-end gap-3 pt-1">
                <button type="button" onClick={() => setSampleModal(false)} className="px-4 py-2 rounded-xl text-xs text-muted hover:text-primary">取消</button>
                <button type="submit" className="px-5 py-2 btn-primary">保存至样本库</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
