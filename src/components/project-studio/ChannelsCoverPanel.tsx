import React, { useState } from 'react';
import { Settings2, AlertTriangle, Download } from 'lucide-react';
import type { ChannelsCoverProfile, VariantCover } from '../../types';

interface ChannelsCoverPanelProps {
  covers: VariantCover[]; channelsProfiles: ChannelsCoverProfile[]; onChangeProfiles: (profiles: ChannelsCoverProfile[]) => void;
}
const getRatio = (c: VariantCover) => {
  if (c.width && c.height) return c.width / c.height;
  const p = (c.ratio || '').split(':').map(Number);
  return p.length === 2 && p[1] > 0 ? p[0] / p[1] : null;
};

export const ChannelsCoverPanel: React.FC<ChannelsCoverPanelProps> = ({ covers, channelsProfiles, onChangeProfiles }) => {
  const [editing, setEditing] = useState(false);
  const patch = (i: number, p: Partial<ChannelsCoverProfile>) => onChangeProfiles(channelsProfiles.map((x, idx) => (idx === i ? { ...x, ...p } : x)));

  return (
    <div className="p-3 bg-surface-subtle border border-subtle rounded-xl space-y-3">
      <div className="flex items-center justify-between text-xs font-semibold text-secondary">
        <div className="flex items-center space-x-2"><span>视频号双封面规范 (竖屏 9:16 + 横屏 16:9)</span><span className="text-[11px] text-secondary tabular-nums">双比例独立输出</span></div>
        <button type="button" onClick={() => setEditing(v => !v)} className="px-2 py-0.5 rounded bg-surface-subtle hover:bg-surface-hover text-accent text-[11px] flex items-center space-x-1"><Settings2 className="w-3 h-3" /><span>{editing ? '完成规格编辑' : '编辑封面规格'}</span></button>
      </div>

      {editing && (
        <div className="p-2.5 rounded-lg bg-surface-subtle border border-subtle space-y-2 text-xs">
          <span className="text-[11px] text-secondary font-semibold block">编辑目标封面推荐尺寸：</span>
          <div className="grid grid-cols-2 gap-3">
            {channelsProfiles.map((p, idx) => (
              <div key={p.id || p.usage || idx} className="p-2 rounded bg-surface border border-subtle space-y-1.5">
                <span className="font-semibold text-primary text-[11px]">{p.name} ({p.targetRatioStr || p.targetRatio})</span>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <label><span className="text-muted block">宽 (px)</span><input type="number" value={p.targetWidth} onChange={e => patch(idx, { targetWidth: parseInt(e.target.value) || 1080 })} className="w-full px-1.5 py-1 bg-surface-subtle border border-strong rounded text-primary tabular-nums" /></label>
                  <label><span className="text-muted block">高 (px)</span><input type="number" value={p.targetHeight} onChange={e => patch(idx, { targetHeight: parseInt(e.target.value) || 1920 })} className="w-full px-1.5 py-1 bg-surface-subtle border border-strong rounded text-primary tabular-nums" /></label>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        {channelsProfiles.map((p, idx) => {
          const targetR = p.targetWidth / p.targetHeight;
          const matched = (p.assignedCoverId && covers.find(c => c.id === p.assignedCoverId))
            || covers.reduce<VariantCover | null>((b, c) => (!b || Math.abs((getRatio(c) ?? 1) - targetR) < Math.abs((getRatio(b) ?? 1) - targetR) ? c : b), null);
          const actualR = matched ? getRatio(matched) : null;
          const diff = actualR !== null ? Math.abs(actualR - targetR) / targetR : 0;
          const isVert = p.id === 'vertical' || p.usage === 'channels_vertical' || p.targetHeight > p.targetWidth;
          const ratioLabel = p.targetRatioStr || p.targetRatio || (isVert ? '9:16' : '16:9');
          return (
            <div key={p.id || p.usage || idx} className="p-2.5 rounded-lg bg-surface-subtle border border-subtle space-y-2">
              <div className="flex items-center justify-between text-[11px] font-medium text-primary">
                <span>{p.name} ({ratioLabel})</span>
                <span className="tabular-nums text-[11px] text-secondary">{p.purpose || (isVert ? '竖版流' : '横版卡片')}</span>
              </div>
              {covers.length > 1 && (
                <div className="flex items-center space-x-1.5 text-[11px]">
                  <span className="text-muted shrink-0">指定素材:</span>
                  <select value={p.assignedCoverId || matched?.id || ''} onChange={e => patch(idx, { assignedCoverId: e.target.value })} className="w-full px-1.5 py-0.5 bg-surface-subtle border border-strong rounded text-primary text-[11px]">
                    <option value="">自动就近匹配</option>
                    {covers.map((c, ci) => <option key={c.id} value={c.id}>素材 {ci + 1}: {c.name || c.id} ({c.width && c.height ? `${c.width}×${c.height}` : c.ratio})</option>)}
                  </select>
                </div>
              )}
              <div className={`bg-surface rounded-lg flex items-center justify-center overflow-hidden border border-subtle max-h-36 ${isVert ? 'aspect-[9/16]' : 'aspect-video'}`}>
                {matched?.url ? <img src={matched.url} alt={p.name} className="w-full h-full object-cover" /> : <span className="text-[11px] text-muted">待上传 {ratioLabel} 素材</span>}
              </div>
              {diff > 0.08 && actualR !== null && (
                <div className="text-[11px] text-warning font-medium flex items-center space-x-1 bg-warning/10 p-1.5 rounded border border-subtle">
                  <AlertTriangle className="w-3 h-3 shrink-0" /><span>尺寸比例偏差 {(diff * 100).toFixed(0)}% (实际: {actualR.toFixed(2)}, 目标: {targetR.toFixed(2)})</span>
                </div>
              )}
              {matched?.url && (
                <a href={matched.url} download={`channels-cover-${isVert ? 'vertical' : 'horizontal'}.png`} className="w-full py-1 rounded bg-surface-subtle hover:bg-surface-hover text-primary text-[11px] flex items-center justify-center space-x-1">
                  <Download className="w-3 h-3" /><span>下载 {p.name}</span>
                </a>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
