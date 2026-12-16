import React, { useState, useMemo } from 'react';
import { RefreshCw, Search, Lock, AlertTriangle, Trash2, X } from 'lucide-react';
import type { ContentProject } from '../../types';
import { PLATFORM_LABELS, FORMAT_LABELS } from './constants';

interface ProjectListSidebarProps {
  projects: ContentProject[]; selectedProjectId: string | null; isLoading: boolean;
  onSelectProject: (id: string) => void; onRefresh: () => void; onDeleteProject: (project: ContentProject) => void;
}
const FILTERS = [['all', '全部'], ['non_x', '深度母稿'], ['ready', '有待发'], ['published', '已发布']] as const;

export const ProjectListSidebar: React.FC<ProjectListSidebarProps> = ({
  projects, selectedProjectId, isLoading, onSelectProject, onRefresh, onDeleteProject,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'ready' | 'published' | 'non_x'>('all');

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return projects.filter(p => {
      const vars = p?.variants || [];
      if (filterMode === 'ready' && !vars.some(v => v.status === 'ready')) return false;
      if (filterMode === 'published' && !vars.some(v => v.status === 'published')) return false;
      if (filterMode === 'non_x' && (p.title || '').startsWith('[X] ') && vars.length <= 1) return false;
      return !q || (p.title || '').toLowerCase().includes(q) || (p.masterDraft?.revisions?.[0]?.content || '').toLowerCase().includes(q);
    });
  }, [projects, searchQuery, filterMode]);

  return (
    <div className="col-span-12 lg:col-span-4 self-start lg:sticky lg:top-5 panel p-3.5 space-y-3">
      <div className="flex items-center justify-between text-xs text-muted px-1 font-medium">
        <span>项目列表 ({filtered.length}/{projects.length})</span>
        <button onClick={onRefresh} className="hover:text-primary p-1 rounded hover:bg-surface-hover" title="刷新项目"><RefreshCw className="w-3.5 h-3.5" /></button>
      </div>
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-muted absolute left-2.5 top-2.5" />
        <input type="text" value={searchQuery} onChange={e => setSearchQuery(e.target.value)} placeholder="搜索项目标题或母稿内容..." className="w-full pl-8 pr-7 py-1.5 bg-surface-subtle border border-strong rounded-lg text-xs text-primary" />
        {searchQuery && <button onClick={() => setSearchQuery('')} className="absolute right-2 top-2 text-muted hover:text-secondary"><X className="w-3.5 h-3.5" /></button>}
      </div>
      <div className="segments text-[11px]">
        {FILTERS.map(([k, label]) => (
          <button key={k} onClick={() => setFilterMode(k)} className={`px-1.5 py-1 rounded-lg font-medium shrink-0 transition ${filterMode === k ? 'segment-active' : 'text-muted hover:bg-surface-hover hover:text-primary'}`}>{label}</button>
        ))}
      </div>
      <div className="space-y-2 max-h-72 lg:max-h-[calc(100dvh-13rem)] overflow-y-auto pr-1">
        {filtered.map(p => {
          const vars = p?.variants || [], revs = p?.masterDraft?.revisions || [];
          return (
            <div key={p.id} onClick={() => onSelectProject(p.id)} className={`group p-3 rounded-xl border cursor-pointer transition-colors ${p.id === selectedProjectId ? 'bg-accent-soft border-accent' : 'bg-surface border-subtle hover:bg-surface-hover hover:border-strong'}`}>
              <div className="flex items-start justify-between gap-1.5">
                <h4 className="text-xs font-semibold text-primary line-clamp-1 flex-1">{p.title}</h4>
                <div className="flex items-center space-x-1 shrink-0">
                  {p.isLegacyDraft && <span className="text-[11px] px-1 rounded bg-surface-hover text-muted tabular-nums">历史</span>}
                  {revs.some(r => r.locked) && <Lock className="w-3.5 h-3.5 text-warning" />}
                  <button type="button" onClick={e => { e.stopPropagation(); onDeleteProject(p); }} className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 p-1 rounded text-muted hover:text-danger hover:bg-surface-hover" title="删除该项目"><Trash2 className="w-3 h-3" /></button>
                </div>
              </div>
              <p className="text-[11px] text-muted mt-1 line-clamp-2">{revs[0]?.content}</p>
              <div className="flex items-center justify-between mt-2.5 pt-2 border-t border-subtle text-[11px] text-muted">
                <span>Rev {p.masterDraft?.currentRev || 1}</span>
                <div className="flex flex-wrap justify-end gap-1">
                  {vars.map(v => (
                    <span key={v.id} title={`${PLATFORM_LABELS[v.platform]?.name || v.platform} - ${FORMAT_LABELS[v.format]?.name || v.format} (${v.status})`} className={`w-4 h-4 rounded text-[11px] font-bold flex items-center justify-center ${v.status === 'published' ? 'bg-success/10 text-success border border-subtle' : v.status === 'ready' ? 'bg-warning/10 text-warning border border-subtle' : 'bg-surface-hover text-secondary'}`}>
                      {PLATFORM_LABELS[v.platform]?.badge || String(v.platform || '文')[0].toUpperCase()}
                    </span>
                  ))}
                </div>
              </div>
              {vars.some(v => v.covers?.some(c => c.needsReview)) && (
                <div className="mt-1.5 px-2 py-0.5 rounded bg-warning/10 border border-subtle text-[11px] text-warning flex items-center space-x-1"><AlertTriangle className="w-3 h-3 text-warning shrink-0" /><span className="truncate">旧封面待重新核验</span></div>
              )}
            </div>
          );
        })}
        {!filtered.length && !isLoading && <div className="empty-state">{searchQuery || filterMode !== 'all' ? '未找到匹配的项目' : '暂无项目，点击右上角新建一个'}</div>}
      </div>
    </div>
  );
};
