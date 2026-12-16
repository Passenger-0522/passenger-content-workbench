import React, { useState, useEffect } from 'react';
import { Zap, X, Link2, Send, CheckCircle2, ArrowRight } from 'lucide-react';
import { api } from '../api';
import type { PlatformType } from '../types';
import { useToast } from './ToastProvider';

interface QuickCaptureModalProps {
  isOpen: boolean; onClose: () => void; onCaptured?: (projectId?: string) => void;
  onJumpToProject?: (projectId: string) => void; onJumpToTwitter?: () => void;
}

const PLATFORMS: Array<[PlatformType | 'custom', string]> = [
  ['x', '首发平台：𝕏 推特'], ['xiaohongshu', '首发平台：小红书'], ['gzh', '首发平台：微信公众号'],
  ['douyin', '首发平台：抖音'], ['channels', '首发平台：视频号'], ['custom', '通用母稿 / 待定'],
];

export const QuickCaptureModal: React.FC<QuickCaptureModalProps> = ({
  isOpen, onClose, onCaptured, onJumpToProject, onJumpToTwitter,
}) => {
  const { showToast } = useToast();
  const [rawInput, setRawInput] = useState('');
  const [customTitle, setCustomTitle] = useState('');
  const [platform, setPlatform] = useState<PlatformType | 'custom'>('x');
  const [isSaving, setIsSaving] = useState(false);
  const [lastResult, setLastResult] = useState<{ projectId: string; title: string } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;
  const detectedUrl = rawInput.match(/https?:\/\/[^\s)]+/i)?.[0];

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!rawInput.trim()) return;
    setIsSaving(true);
    try {
      const res = await api.captureChat(rawInput, { title: customTitle.trim() || undefined, sourceUrl: detectedUrl, platform });
      setLastResult({ projectId: res.project.id, title: res.project.title });
      setRawInput(''); setCustomTitle('');
      showToast(`已保存到工作台：「${res.project.title}」`, 'success');
      onCaptured?.(res.project.id);
    } catch (err: any) { showToast(err.message || '捕获保存失败', 'error'); }
    finally { setIsSaving(false); }
  };

  return (
    <div className="modal-backdrop items-start pt-[8dvh]" onClick={onClose}>
      <div role="dialog" aria-modal="true" className="modal-panel max-w-xl" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 py-3 border-b border-subtle bg-surface-subtle">
          <div className="flex items-center space-x-2">
            <div className="w-6 h-6 rounded-lg bg-surface-subtle border border-subtle flex items-center justify-center text-accent"><Zap className="w-3.5 h-3.5" /></div>
            <div>
              <h3 className="text-xs font-bold text-primary">闪念灵感与链接速记 (Quick Capture)</h3>
              <p className="text-[11px] text-muted">原样保留原始输入 · 自动生成选题与母稿项目 · 快捷键 ⌘J</p>
            </div>
          </div>
          <button aria-label="关闭" onClick={onClose} className="text-muted hover:text-primary p-1"><X className="w-4 h-4" /></button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 space-y-3">
          <textarea
            autoFocus rows={5} value={rawInput} onChange={e => setRawInput(e.target.value)}
            onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); handleSubmit(); } }}
            placeholder="随手粘贴外部好文链接、一条突发吐槽、推文草稿或商业选题灵感...（支持 ⌘+Enter 秒存）"
            className="field leading-relaxed"
          />
          <div className="grid grid-cols-12 gap-2.5">
            <input type="text" value={customTitle} onChange={e => setCustomTitle(e.target.value)} placeholder="可选标题（留空自动从首行提炼）" className="col-span-7 px-3 py-1.5 bg-surface-subtle border border-strong rounded-lg text-xs text-primary" />
            <select value={platform} onChange={e => setPlatform(e.target.value as any)} className="col-span-5 px-2.5 py-1.5 bg-surface-subtle border border-strong rounded-lg text-xs text-primary">
              {PLATFORMS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
          </div>
          {detectedUrl && (
            <div className="flex items-center space-x-1.5 text-[11px] text-secondary bg-surface-subtle border border-subtle px-2.5 py-1.5 rounded-lg">
              <Link2 className="w-3.5 h-3.5 shrink-0" /><span className="truncate">已自动识别外部链接：{detectedUrl}</span>
            </div>
          )}
          {lastResult && (
            <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-surface-subtle border border-subtle text-xs text-secondary">
              <span className="flex items-center space-x-1.5 min-w-0"><CheckCircle2 className="w-4 h-4 text-success shrink-0" /><span className="truncate">已入库：{lastResult.title}</span></span>
              <span className="flex items-center space-x-2 shrink-0 ml-2">
                {onJumpToTwitter && platform === 'x' && (
                  <button type="button" onClick={() => { onClose(); onJumpToTwitter(); }} className="px-2 py-0.5 rounded bg-surface-subtle hover:bg-surface-hover text-accent text-[11px] flex items-center space-x-1"><span>去推特台</span><ArrowRight className="w-3 h-3" /></button>
                )}
                {onJumpToProject && (
                  <button type="button" onClick={() => { onClose(); onJumpToProject(lastResult.projectId); }} className="px-2 py-0.5 rounded bg-surface-subtle hover:bg-surface-hover text-accent text-[11px] flex items-center space-x-1"><span>打开项目</span><ArrowRight className="w-3 h-3" /></button>
                )}
              </span>
            </div>
          )}
          <div className="flex items-center justify-between pt-1">
            <span className="text-[11px] text-muted">按 ⌘+Enter 立即捕获入库</span>
            <div className="flex items-center space-x-2">
              <button type="button" onClick={onClose} className="px-3 py-1.5 rounded-lg text-xs text-muted hover:text-primary">关闭</button>
              <button type="submit" disabled={isSaving || !rawInput.trim()} className="px-4 py-1.5 btn-primary disabled:opacity-40">
                <Send className="w-3.5 h-3.5" /><span>{isSaving ? '正在入库...' : '保存到工作台'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
