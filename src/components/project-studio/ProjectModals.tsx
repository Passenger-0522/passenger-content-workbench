import React from 'react';
import { Plus, FolderPlus, Sparkles, CheckCircle2 } from 'lucide-react';
import type { ContentProject, PlatformType, PlatformVariant, VariantFormat } from '../../types';
import { PLATFORM_LABELS, PLATFORM_ALLOWED_FORMATS, FORMAT_LABELS } from './constants';

interface ProjectModalsProps {
  selectedPlatform: PlatformType; currentProject: ContentProject | null;
  isAddingVariantFormat: boolean; onCloseVariantFormat: () => void; onAddNewFormatVariant: (fmt: VariantFormat) => void;
  isCreatingProject: boolean; newProjectTitle: string; newProjectMaster: string;
  onChangeNewProjectTitle: (v: string) => void; onChangeNewProjectMaster: (v: string) => void;
  onCloseCreateProject: () => void; onCreateProject: () => void;
  isAddingRevision: boolean; revisionNote: string; revisionContent: string;
  onChangeRevisionNote: (v: string) => void; onChangeRevisionContent: (v: string) => void;
  onCloseAddRevision: () => void; onAddRevision: () => void;
  confirmingVariant: PlatformVariant | null; publishUrl: string;
  onChangePublishUrl: (v: string) => void; onCloseConfirmPublish: () => void; onConfirmPublish: () => void;
}

const INP = 'field';
const Modal: React.FC<{ maxW?: string; title: React.ReactNode; children: React.ReactNode }> = ({ maxW = 'max-w-lg', title, children }) => (
  <div className="modal-backdrop">
    <div role="dialog" aria-modal="true" className={`modal-panel ${maxW} p-5 space-y-4`}>
      <h3 className="text-sm font-bold text-primary flex items-center space-x-2">{title}</h3>
      {children}
    </div>
  </div>
);

export const ProjectModals: React.FC<ProjectModalsProps> = ({
  selectedPlatform, currentProject,
  isAddingVariantFormat, onCloseVariantFormat, onAddNewFormatVariant,
  isCreatingProject, newProjectTitle, newProjectMaster, onChangeNewProjectTitle, onChangeNewProjectMaster, onCloseCreateProject, onCreateProject,
  isAddingRevision, revisionNote, revisionContent, onChangeRevisionNote, onChangeRevisionContent, onCloseAddRevision, onAddRevision,
  confirmingVariant, publishUrl, onChangePublishUrl, onCloseConfirmPublish, onConfirmPublish,
}) => (
  <>
    {isAddingVariantFormat && (
      <Modal maxW="max-w-md" title={<><Plus className="w-4 h-4 text-accent" /><span>添加 {PLATFORM_LABELS[selectedPlatform].name} 格式变体</span></>}>
        <p className="text-xs text-muted">同一个发布平台支持制作多个不同形式的文案与物料变体：</p>
        <div className="space-y-2">
          {PLATFORM_ALLOWED_FORMATS[selectedPlatform].map(fmt => (
            <div key={fmt} onClick={() => onAddNewFormatVariant(fmt)} className="p-3 panel hover:border-accent cursor-pointer flex items-center justify-between text-xs">
              <div><span className="font-semibold text-primary block">{FORMAT_LABELS[fmt]?.name || fmt}</span><span className="text-[11px] text-muted">{FORMAT_LABELS[fmt]?.desc}</span></div>
              <span className="px-2 py-0.5 rounded bg-surface-subtle text-secondary text-[11px] tabular-nums border border-subtle">创建</span>
            </div>
          ))}
        </div>
        <div className="flex justify-end"><button onClick={onCloseVariantFormat} className="px-3 py-1.5 rounded-xl text-xs text-muted hover:text-primary">关闭</button></div>
      </Modal>
    )}
    {isCreatingProject && (
      <Modal title={<><FolderPlus className="w-4 h-4 text-secondary" /><span>新建内容项目 (母稿权威创建)</span></>}>
        <div className="space-y-3">
          <label className="block"><span className="text-xs font-medium text-primary block mb-1">项目标题</span><input type="text" value={newProjectTitle} onChange={e => onChangeNewProjectTitle(e.target.value)} placeholder="例如：2026跨境出海AI自动化踩坑复盘" className={INP} /></label>
          <label className="block"><span className="text-xs font-medium text-primary block mb-1">母稿正文内容</span><textarea rows={6} value={newProjectMaster} onChange={e => onChangeNewProjectMaster(e.target.value)} placeholder="输入最初确认的核心文案或对话灵感..." className={INP} /></label>
        </div>
        <div className="flex justify-end space-x-3">
          <button onClick={onCloseCreateProject} className="px-3.5 py-1.5 rounded-xl text-xs text-muted hover:text-primary">取消</button>
          <button onClick={onCreateProject} className="px-4 py-1.5 btn-primary">立即创建</button>
        </div>
      </Modal>
    )}
    {isAddingRevision && (
      <Modal title={<><Sparkles className="w-4 h-4 text-accent" /><span>产生新修订版本 (Rev {(currentProject?.masterDraft.currentRev || 1) + 1})</span></>}>
        <div className="space-y-3">
          <label className="block"><span className="text-xs font-medium text-primary block mb-1">修订说明</span><input type="text" value={revisionNote} onChange={e => onChangeRevisionNote(e.target.value)} placeholder="例如：调整黄金前3秒钩子，强化出海实操细节" className={INP} /></label>
          <label className="block"><span className="text-xs font-medium text-primary block mb-1">修订后正文</span><textarea rows={6} value={revisionContent} onChange={e => onChangeRevisionContent(e.target.value)} className={INP} /></label>
        </div>
        <p className="text-[11px] text-warning">提示：保存新修订后，该项目下所有旧封面将自动标记为「待重新核验」，确保图文事实一致。</p>
        <div className="flex justify-end space-x-3">
          <button onClick={onCloseAddRevision} className="px-3.5 py-1.5 rounded-xl text-xs text-muted hover:text-primary">取消</button>
          <button onClick={onAddRevision} className="px-4 py-1.5 btn-primary">提交新修订</button>
        </div>
      </Modal>
    )}
    {confirmingVariant && (
      <Modal maxW="max-w-md" title={<><CheckCircle2 className="w-4 h-4 text-success" /><span>记录已发布 · 计入今日 KPI</span></>}>
        <p className="text-xs text-secondary">您已在 <strong className="text-primary">{PLATFORM_LABELS[confirmingVariant.platform].name}</strong> 完成手动发布？确认后将真实计入今日发布统计。</p>
        <label className="block"><span className="text-xs font-medium text-primary block mb-1">公开链接 (可选)</span><input type="text" value={publishUrl} onChange={e => onChangePublishUrl(e.target.value)} placeholder="例如：https://x.com/... 或 https://xhslink.com/..." className={INP} /></label>
        <div className="flex justify-end space-x-3">
          <button onClick={onCloseConfirmPublish} className="px-3.5 py-1.5 rounded-xl text-xs text-muted hover:text-primary">取消</button>
          <button onClick={onConfirmPublish} className="px-4 py-1.5 btn-primary">确认已发布 (+1)</button>
        </div>
      </Modal>
    )}
  </>
);
