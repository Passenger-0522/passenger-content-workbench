import React, { useState, useEffect, useMemo } from 'react';
import { Search, Layers, Sparkles, FileText, Share2, Compass, BarChart3, User, Zap, DollarSign, Inbox } from 'lucide-react';
import type { BenchmarkAccount, ContentProject, Topic } from '../types';

interface CommandPaletteProps {
  isOpen: boolean; onClose: () => void; onNavigate: (tab: string, platform?: string) => void;
  onSelectProject?: (projectId: string) => void; onSelectTopic?: (topicId: string) => void;
  onOpenQuickCapture?: () => void; accounts: BenchmarkAccount[]; projects?: ContentProject[]; topics?: Topic[];
}

const QUICK_PAGES = [
  { title: '今天 · KPI 进度与排期看板', desc: '每日目标跟踪、待发变体排期与发布确认', tab: 'today', icon: BarChart3 },
  { title: '𝕏 推特主战场（日更 15-20 篇）', desc: '卧槽体/第一性原理/极客实操、铁律净化与排期', tab: 'twitter', icon: Zap },
  { title: '项目与多平台工坊', desc: '权威母稿、小红书/公众号/抖音/视频号多变体', tab: 'projects', icon: Layers },
  { title: '原文素材与深度拆解', desc: '外部好文收录、防重复归档与结构化拆解', tab: 'sources', icon: FileText },
  { title: '对标与老师账号库', desc: '追踪对标爆款样本与粉丝快照', tab: 'benchmarks', icon: Compass },
  { title: '全网爆款热点雷达', desc: 'TikHub 实时热搜转化与选题池', tab: 'radar', icon: Sparkles },
  { title: '单篇精修与矩阵包分发', desc: '人设声线润色与一鱼多吃导出', tab: 'studio', icon: Share2 },
  { title: '商业收益线索', desc: '商单、咨询陪跑与平台激励记录', tab: 'leads', icon: DollarSign },
  { title: '任务与捕获回执', desc: '查看双客户端交接包与对话捕获状态', tab: 'receipts', icon: Inbox },
  { title: '我是谁 · 人设声线档案', desc: '历史爆款语料、词汇特征与禁词偏好', tab: 'persona', icon: User },
];

const ROW = 'flex items-center justify-between px-3 py-2 rounded-xl hover:bg-surface-hover cursor-pointer transition-colors group';

const Group: React.FC<{ label: string; color: string; children: React.ReactNode }> = ({ label, color, children }) => (
  <div className="py-1.5">
    <div className={`px-3 py-1 text-[11px] font-semibold uppercase tracking-wider ${color}`}>{label}</div>
    {children}
  </div>
);

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  isOpen, onClose, onNavigate, onSelectProject, onSelectTopic, onOpenQuickCapture,
  accounts, projects = [], topics = [],
}) => {
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!isOpen) { setQuery(''); return; }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const q = query.trim().toLowerCase();
  const filteredPages = useMemo(() => QUICK_PAGES.filter(p => !q || p.title.toLowerCase().includes(q) || p.desc.toLowerCase().includes(q)), [q]);
  const matchedProjects = useMemo(() => {
    const safe = Array.isArray(projects) ? projects : [];
    return q ? safe.filter(p => (p.title || '').toLowerCase().includes(q) || (p.masterDraft?.revisions?.[0]?.content || '').toLowerCase().includes(q)).slice(0, 8) : safe.slice(0, 5);
  }, [projects, q]);
  const matchedTopics = useMemo(() => (q ? topics.filter(t => t.title.toLowerCase().includes(q) || (t.angleHook || '').toLowerCase().includes(q)).slice(0, 5) : []), [topics, q]);
  const matchedAccounts = useMemo(() => (q ? accounts.filter(a => a.name.toLowerCase().includes(q)).slice(0, 5) : []), [accounts, q]);

  if (!isOpen) return null;

  return (
    <div className="modal-backdrop items-start pt-[8dvh]" onClick={onClose}>
      <div role="dialog" aria-modal="true" className="modal-panel max-w-2xl" onClick={e => e.stopPropagation()}>
        <div className="flex flex-wrap items-center gap-y-2 px-4 py-3 border-b border-subtle bg-surface-subtle">
          <Search className="w-4 h-4 text-muted mr-2.5 shrink-0" />
          <input type="text" autoFocus value={query} onChange={e => setQuery(e.target.value)} placeholder="全文搜索：内容项目、推文草稿、选题、对标账号或页面跳转..." className="min-w-[9rem] flex-1 bg-transparent text-xs sm:text-sm" />
          {onOpenQuickCapture && (
            <button type="button" onClick={() => { onClose(); onOpenQuickCapture(); }} className="mr-2 px-2 py-1 rounded-md bg-surface-subtle hover:bg-surface-hover text-accent border border-subtle text-[11px] font-semibold shrink-0">速记灵感 (⌘J)</button>
          )}
          <kbd className="text-[11px] bg-surface-hover text-muted px-1.5 py-0.5 rounded border border-strong tabular-nums">ESC</kbd>
        </div>

        <div className="max-h-[420px] overflow-y-auto p-2 divide-y divide-subtle text-xs">
          {matchedProjects.length > 0 && (
            <Group label={q ? `匹配的内容项目与推文 (${matchedProjects.length})` : '最近活跃项目'} color="text-muted">
              {matchedProjects.map(proj => (
                <div key={proj.id} className={ROW} onClick={() => {
                  if (proj.title.startsWith('[X] ') && (proj.variants?.length || 0) <= 1) onNavigate('twitter');
                  else if (onSelectProject) onSelectProject(proj.id);
                  else onNavigate('projects');
                  onClose();
                }}>
                  <div className="min-w-0 pr-3">
                    <div className="font-semibold text-primary group-hover:text-accent truncate">{proj.title}</div>
                    <div className="text-[11px] text-muted truncate">{proj.masterDraft?.revisions?.[0]?.content?.slice(0, 80) || '无正文'}</div>
                  </div>
                  <span className="text-[11px] px-1.5 py-0.5 rounded bg-surface-hover text-muted shrink-0 tabular-nums">{proj.variants?.length || 0} 变体</span>
                </div>
              ))}
            </Group>
          )}

          {matchedTopics.length > 0 && (
            <Group label={`匹配的选题 (${matchedTopics.length})`} color="text-muted">
              {matchedTopics.map(t => (
                <div key={t.id} className={ROW} onClick={() => { onSelectTopic ? onSelectTopic(t.id) : onNavigate('ideas'); onClose(); }}>
                  <div className="min-w-0 pr-3">
                    <div className="font-semibold text-primary truncate">{t.title}</div>
                    <div className="text-[11px] text-muted truncate">{t.angleHook || t.sourceHot}</div>
                  </div>
                  <span className="text-[11px] text-muted shrink-0">去拆解 →</span>
                </div>
              ))}
            </Group>
          )}

          {filteredPages.length > 0 && (
            <Group label="功能工作台跳转" color="text-muted">
              {filteredPages.map(({ tab, title, desc, icon: Icon }) => (
                <div key={tab} className={ROW} onClick={() => { onNavigate(tab); onClose(); }}>
                  <div className="flex items-center space-x-2.5">
                    <div className="w-6 h-6 rounded-lg bg-surface-hover group-hover:bg-accent-soft text-secondary group-hover:text-accent flex items-center justify-center"><Icon className="w-3.5 h-3.5" /></div>
                    <div><div className="font-semibold text-primary group-hover:text-primary">{title}</div><div className="text-[11px] text-muted">{desc}</div></div>
                  </div>
                  <span className="text-[11px] text-muted opacity-0 group-hover:opacity-100 focus-visible:opacity-100">跳转 →</span>
                </div>
              ))}
            </Group>
          )}

          {matchedAccounts.length > 0 && (
            <Group label="对标与老师账号" color="text-muted">
              {matchedAccounts.map(acc => (
                <div key={acc.id} className={ROW} onClick={() => { onNavigate('benchmarks'); onClose(); }}>
                  <div className="flex items-center space-x-2">
                    <span className={`px-1.5 py-0.5 rounded text-[11px] font-medium ${acc.type === 'mentor' ? 'bg-accent-soft text-accent' : 'bg-surface-hover text-secondary'}`}>{acc.type === 'mentor' ? '老师' : '对标'}</span>
                    <span className="font-medium text-primary">{acc.name}</span>
                    <span className="text-[11px] text-muted tabular-nums">({acc.fansCount})</span>
                  </div>
                  <span className="text-[11px] text-muted">中位 {acc.medianEngagement.toLocaleString()}</span>
                </div>
              ))}
            </Group>
          )}
        </div>
      </div>
    </div>
  );
};
