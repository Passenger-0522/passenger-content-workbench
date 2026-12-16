import React, { useState, useEffect } from 'react';
import { X, Cpu, Radio, Target, Sparkles, Check } from 'lucide-react';
import { Settings, PublicSettings, PlatformTargets } from '../types';
import { api } from '../api';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  settings: PublicSettings | Settings | null;
  onSave: (newSettings: Partial<Settings>) => Promise<void>;
}

const DEFAULT_TARGETS: PlatformTargets = { x: 10, xiaohongshu: 2, gzh: 2, douyin: 2, channels: 2 };
const PLATFORM_TARGETS: Array<[keyof PlatformTargets, string]> = [
  ['x', 'X (推特)'], ['xiaohongshu', '小红书'], ['gzh', '公众号'], ['douyin', '抖音'], ['channels', '视频号'],
];
const SCHEDULER_PLATFORMS: Array<[string, string]> = [
  ['x', 'X (推特)'], ['douyin', '抖音'], ['xiaohongshu', '小红书'], ['tiktok', 'TikTok'],
];
const INPUT_CLS = 'field';

export const SettingsModal: React.FC<SettingsModalProps> = ({ isOpen, onClose, settings, onSave }) => {
  const [formData, setFormData] = useState<Settings>({
    geminiApiKey: '', geminiBaseUrl: 'https://generativelanguage.googleapis.com', geminiModel: 'gemini-4-hydrogen',
    tikhubApiKey: '', tikhubBaseUrl: 'https://api.tikhub.io', dailyKpiTarget: 20,
    niche: 'AI与效率工具 / 个人超级个体 / 商业认知', targets: DEFAULT_TARGETS,
  });
  const [scheduler, setScheduler] = useState({
    enabled: true, scheduledHour: 9, scheduledMinute: 30,
    keywords: ['AI', '效率工具', '个人IP'], platforms: ['x', 'douyin'],
    missedRunPolicy: 'catch_up' as 'catch_up' | 'skip' | 'ignore',
    maxDailyRequests: 20,
  });
  const [traces, setTraces] = useState<any[]>([]);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [triggering, setTriggering] = useState(false);

  useEffect(() => {
    if (settings) {
      setFormData(prev => ({
        ...prev,
        geminiBaseUrl: settings.geminiBaseUrl || 'https://generativelanguage.googleapis.com',
        geminiModel: settings.geminiModel || 'gemini-4-hydrogen',
        dailyKpiTarget: settings.dailyKpiTarget || 20,
        niche: settings.niche || 'AI与效率工具 / 个人超级个体 / 商业认知',
        tikhubBaseUrl: settings.tikhubBaseUrl || 'https://api.tikhub.io',
        targets: settings.targets || DEFAULT_TARGETS,
        geminiApiKey: '', tikhubApiKey: '',
      }));
    }
    api.getSchedulerStatus().then(res => {
      if (!res) return;
      setScheduler({
        enabled: res.enabled ?? true,
        scheduledHour: res.scheduledHour ?? 9,
        scheduledMinute: res.scheduledMinute ?? 30,
        keywords: res.keywords || ['AI', '效率工具', '个人IP'],
        platforms: res.platforms || ['x', 'douyin'],
        missedRunPolicy: res.missedRunPolicy || 'catch_up',
        maxDailyRequests: res.maxDailyRequests ?? res.maxRequests ?? 20,
      });
      setTraces(res.traces || []);
    }).catch(() => {});
  }, [settings]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await Promise.all([onSave(formData), api.saveSchedulerConfig(scheduler).catch(() => {})]);
      setSaved(true);
      setTimeout(() => { setSaved(false); onClose(); }, 700);
    } catch (err) { console.error(err); }
    finally { setSaving(false); }
  };

  const handleRunNow = async () => {
    setTriggering(true);
    try {
      const res = await api.runSchedulerNow(true);
      alert(`🎉 调度完成！抓取 ${res.itemsCount || 0} 条热搜，状态: ${res.status}`);
      const updated = await api.getSchedulerStatus();
      if (updated?.traces) setTraces(updated.traces);
    } catch (e: any) { alert('调度执行失败: ' + e.message); }
    finally { setTriggering(false); }
  };

  const geminiReady = Boolean((settings as PublicSettings)?.geminiConfigured);

  return (
    <div className="modal-backdrop">
      <div role="dialog" aria-modal="true" className="modal-panel max-w-2xl flex flex-col">
        <div className="px-6 py-4 border-b border-subtle flex items-center justify-between bg-surface">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-surface-subtle rounded-lg text-accent"><Sparkles className="w-5 h-5" /></div>
            <div>
              <h2 className="text-base font-bold text-primary">工作台核心参数配置</h2>
              <p className="text-xs text-muted">配置 Gemini、TikHub API 密钥、定时调度与日更 KPI 目标</p>
            </div>
          </div>
          <button aria-label="关闭" onClick={onClose} className="p-1.5 rounded-lg text-muted hover:text-primary hover:bg-surface-hover"><X className="w-5 h-5" /></button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5 overflow-y-auto flex-1">
          <div className="space-y-3">
            <div className="flex justify-between border-b border-subtle pb-1.5 text-xs font-semibold text-secondary">
              <span className="flex items-center gap-1.5"><Cpu className="w-4 h-4" />底座大模型 (Google Gemini)</span>
              <span className="text-[11px] font-normal text-muted">支持原生 Google AI 或代理</span>
            </div>
            <div>
              <label className="text-xs font-medium text-secondary mb-1 flex items-center justify-between">
                <span className="flex items-center gap-2">
                  Gemini / Vertex Express API Key
                  {geminiReady && <span className="px-1.5 py-0.5 rounded bg-success/10 text-success border border-subtle text-[11px] tabular-nums">✓ 已配置（留空不覆盖）</span>}
                </span>
                <span className="text-[11px] text-secondary">AQ... 或 AIzaSy...</span>
              </label>
              <input type="password" value={formData.geminiApiKey || ''} onChange={e => setFormData({ ...formData, geminiApiKey: e.target.value })} placeholder={geminiReady ? '已保存密钥（如需更换请粘贴新密钥）' : '粘贴 AQ... 或 AIzaSy...'} className={`${INPUT_CLS} tabular-nums`} />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <select value={formData.geminiModel} onChange={e => setFormData({ ...formData, geminiModel: e.target.value })} className={INPUT_CLS}>
                <option value="gemini-4-hydrogen">Gemini 4 Hydrogen (主力推荐)</option>
                <option value="gemini-4-argon">Gemini 4 Argon (高速编码与深度分析)</option>
                <option value="gemini-4-carbon">Gemini 4 Carbon (旗舰长程推理)</option>
                <option value="gemini-3.5-flash-lite">Gemini 3.5 Flash-Lite (极速高并发)</option>
              </select>
              <input value={formData.geminiBaseUrl} onChange={e => setFormData({ ...formData, geminiBaseUrl: e.target.value })} placeholder="Base URL (留空默认官方)" className={`${INPUT_CLS} tabular-nums`} />
            </div>
          </div>

          <div className="space-y-3">
            <div className="flex justify-between border-b border-subtle pb-1.5 text-xs font-semibold text-secondary">
              <span className="flex items-center gap-1.5"><Radio className="w-4 h-4" />热点聚合引擎 (TikHub API)</span>
              <span className="text-[11px] font-normal text-muted">未配置时如实显示待配置</span>
            </div>
            <input type="password" value={formData.tikhubApiKey || ''} onChange={e => setFormData({ ...formData, tikhubApiKey: e.target.value })} placeholder="TikHub Bearer Token（已配置可留空）" className={`${INPUT_CLS} tabular-nums focus:border-accent`} />

            <div className="p-3.5 bg-surface-subtle border border-subtle rounded-xl space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-primary">定时热点自动抓取 (Scheduler)</span>
                <label className="flex items-center gap-2 cursor-pointer text-secondary">
                  <input type="checkbox" checked={scheduler.enabled} onChange={e => setScheduler({ ...scheduler, enabled: e.target.checked })} className="rounded accent-accent w-4 h-4" />启用每日调度
                </label>
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-muted text-[11px] mb-1">抓取时间 (时:分)</label>
                  <div className="flex items-center gap-1">
                    <input type="number" min={0} max={23} value={scheduler.scheduledHour} onChange={e => setScheduler({ ...scheduler, scheduledHour: parseInt(e.target.value) || 0 })} className="w-12 px-1.5 py-1 bg-surface-subtle border border-strong rounded text-center text-primary tabular-nums" />
                    <span className="text-muted">:</span>
                    <input type="number" min={0} max={59} value={scheduler.scheduledMinute} onChange={e => setScheduler({ ...scheduler, scheduledMinute: parseInt(e.target.value) || 0 })} className="w-12 px-1.5 py-1 bg-surface-subtle border border-strong rounded text-center text-primary tabular-nums" />
                  </div>
                </div>
                <div>
                  <label className="block text-muted text-[11px] mb-1">漏跑策略</label>
                  <select value={scheduler.missedRunPolicy} onChange={e => setScheduler({ ...scheduler, missedRunPolicy: e.target.value as any })} className="w-full px-2 py-1 bg-surface-subtle border border-strong rounded text-primary">
                    <option value="catch_up">自动补跑</option><option value="skip">跳过今日</option><option value="ignore">忽略</option>
                  </select>
                </div>
                <div>
                  <label className="block text-muted text-[11px] mb-1">每日请求上限</label>
                  <input type="number" min={1} max={200} value={scheduler.maxDailyRequests} onChange={e => setScheduler({ ...scheduler, maxDailyRequests: Math.max(1, Math.min(200, parseInt(e.target.value) || 20)) })} className="w-full px-2 py-1 bg-surface-subtle border border-strong rounded text-primary tabular-nums" />
                </div>
              </div>
              <input value={scheduler.keywords.join(', ')} onChange={e => setScheduler({ ...scheduler, keywords: e.target.value.split(',').map(s => s.trim()).filter(Boolean) })} placeholder="检索关键词 (逗号分隔)" className="w-full px-2.5 py-1.5 bg-surface-subtle border border-strong rounded text-primary tabular-nums" />
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-[11px] text-muted">平台:</span>
                {SCHEDULER_PLATFORMS.map(([k, lbl]) => (
                  <label key={k} className="flex items-center gap-1.5 text-secondary cursor-pointer">
                    <input type="checkbox" checked={scheduler.platforms.includes(k)} onChange={e => setScheduler({ ...scheduler, platforms: e.target.checked ? [...scheduler.platforms, k] : scheduler.platforms.filter(p => p !== k) })} className="accent-accent rounded" />{lbl}
                  </label>
                ))}
              </div>
              <div className="pt-2 border-t border-subtle flex items-center justify-between gap-2">
                <button type="button" onClick={handleRunNow} disabled={triggering} className="px-3 py-1 btn-secondary font-medium disabled:opacity-50">
                  <Radio className="w-3 h-3" />{triggering ? '执行中...' : '立即手动触发抓取'}
                </button>
                <span className="text-[11px] text-muted tabular-nums">最近: {traces[0] ? `${traces[0].executedAt?.slice(0, 16)} (${traces[0].status})` : '无记录'}</span>
              </div>
              {traces.length > 0 && (
                <div className="max-h-20 overflow-y-auto space-y-1">
                  {traces.slice(0, 3).map((tr, i) => (
                    <div key={i} className="p-1.5 rounded bg-surface border border-subtle text-[11px] flex justify-between tabular-nums">
                      <span className="text-muted">{tr.executedAt?.slice(5, 16)} · {tr.platform} ({tr.keyword || '热搜'})</span>
                      <span className={tr.status === 'success' ? 'text-success' : 'text-danger'}>{tr.status} ({tr.error || `${tr.count}条`})</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="space-y-3">
            <div className="border-b border-subtle pb-1.5 text-xs font-semibold text-secondary flex items-center gap-1.5"><Target className="w-4 h-4" />日更 KPI 与赛道定位</div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div><label className="block text-[11px] text-muted mb-1">每日总目标 (篇/天)</label><input type="number" min={1} max={100} value={formData.dailyKpiTarget} onChange={e => setFormData({ ...formData, dailyKpiTarget: parseInt(e.target.value) || 20 })} className={`${INPUT_CLS} font-bold`} /></div>
              <div><label className="block text-[11px] text-muted mb-1">垂直赛道定位</label><input value={formData.niche} onChange={e => setFormData({ ...formData, niche: e.target.value })} className={INPUT_CLS} /></div>
            </div>
            <div className="grid grid-cols-5 gap-2">
              {PLATFORM_TARGETS.map(([k, lbl]) => (
                <div key={k} className="bg-surface-subtle p-2 rounded-lg border border-subtle text-center">
                  <div className="text-[11px] text-muted mb-1">{lbl}</div>
                  <input type="number" min={0} max={50} value={formData.targets?.[k] ?? DEFAULT_TARGETS[k]} onChange={e => setFormData({ ...formData, targets: { ...(formData.targets || DEFAULT_TARGETS), [k]: parseInt(e.target.value) || 0 } })} className="w-full text-center py-1 bg-surface-subtle border border-strong rounded text-xs text-primary tabular-nums font-bold" />
                </div>
              ))}
            </div>
          </div>

          <div className="border-t border-subtle pt-3 flex items-center justify-between gap-3">
            <span className="text-xs text-muted"><strong className="text-secondary">快照备份：</strong>全量导出数据与素材至 backups/</span>
            <button type="button" onClick={async () => { try { const r = await api.createBackup(); alert(`✅ 备份成功：${r.backupDir}`); } catch (e: any) { alert('备份失败：' + e.message); } }} className="px-3 py-1.5 rounded-lg bg-info/10 hover:bg-surface-hover text-info border border-subtle text-xs font-medium shrink-0">
              立即创建完整备份
            </button>
          </div>

          <div className="pt-3 border-t border-subtle flex justify-end gap-3">
            <button type="button" onClick={onClose} className="px-4 py-2 rounded-xl text-xs font-medium text-muted hover:text-primary hover:bg-surface-hover">取消</button>
            <button type="submit" disabled={saving} className="px-5 py-2 disabled:opacity-50 btn-primary">
              {saved ? <><Check className="w-4 h-4 text-success" />已保存</> : saving ? '保存中...' : '保存配置'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
