import React from 'react';
import { Lock, Unlock, FileDown } from 'lucide-react';
import type { ContentProject } from '../../types';

interface MasterDraftCardProps {
  project: ContentProject;
  onToggleLock: () => void;
  onOpenNewRevision: () => void;
}

export const MasterDraftCard: React.FC<MasterDraftCardProps> = ({ project, onToggleLock, onOpenNewRevision }) => {
  const isLocked = project.masterDraft?.revisions?.some(r => r.locked);
  const latestContent = project.masterDraft?.revisions?.[0]?.content || '';

  return (
    <div className="panel p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5 min-w-0">
          <span className="text-[11px] tabular-nums text-secondary uppercase tracking-wider flex items-center space-x-1.5">
            <span>项目权威母稿 (Master Draft)</span>
            {project.isLegacyDraft && (
              <span className="px-1.5 py-0.5 rounded bg-surface-hover text-muted text-[11px] lowercase font-sans">
                {project.sourceFile || '历史存档'}
              </span>
            )}
          </span>
          <h3 className="text-sm font-bold text-primary truncate">{project.title}</h3>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <a href={`/api/export/markdown?projectId=${encodeURIComponent(project.id)}`} download={`project-${project.id}.md`} className="px-2.5 py-1 rounded-lg bg-surface hover:bg-surface-hover border border-strong text-xs font-medium text-secondary flex items-center space-x-1 transition">
            <FileDown className="w-3.5 h-3.5 text-secondary" /><span>导出母稿</span>
          </a>
          <button onClick={onToggleLock} className={`px-2.5 py-1 rounded-lg text-xs font-medium border flex items-center space-x-1 transition ${isLocked ? 'bg-warning/10 border-subtle text-warning hover:bg-surface-hover' : 'bg-surface border-strong text-secondary hover:bg-surface-hover'}`}>
            {isLocked ? <><Lock className="w-3.5 h-3.5 text-warning" /><span>已锁定保护</span></> : <><Unlock className="w-3.5 h-3.5 text-muted" /><span>未锁定</span></>}
          </button>
          <button onClick={onOpenNewRevision} className="px-2.5 py-1 rounded-lg bg-surface hover:bg-surface-hover border border-strong text-xs font-medium text-primary transition">
            产生新修订 (Rev {(project.masterDraft?.currentRev || 1) + 1})
          </button>
        </div>
      </div>

      <div className="p-3 bg-surface-subtle border border-subtle rounded-xl text-sm text-secondary whitespace-pre-wrap break-words leading-7 max-h-40 overflow-y-auto font-sans">
        {latestContent}
      </div>

      <div className="flex items-center space-x-2 overflow-x-auto pt-0.5 text-[11px] text-muted">
        <span className="shrink-0 text-muted tabular-nums">修订历史:</span>
        {project.masterDraft?.revisions?.map(rev => (
          <span key={rev.rev} title={rev.changeNote || ''} className="px-2 py-0.5 rounded-md bg-surface border border-subtle text-secondary shrink-0 tabular-nums">
            Rev {rev.rev} ({rev.author}) {rev.locked ? '· 已锁定' : ''}
          </span>
        ))}
      </div>
    </div>
  );
};
