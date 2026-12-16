import React, { useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck, Globe, Clock, Sparkles, CheckCircle2, AlertCircle } from 'lucide-react';
import { api } from '../api';
import { useToast } from './ToastProvider';

interface ExternalXSyncBarProps {
  onSynced?: () => void;
  compact?: boolean;
}

interface XSyncStatus {
  xHandle: string;
  preferredChannel: 'grok_cli' | 'maitian_chrome';
  nightlyAutoEnabled: boolean;
  nightlyHour: number;
  nightlyMinute: number;
  feedWriteLikeMe: boolean;
  lastSyncAt?: string;
  lastResultSummary?: string;
  grokCliAvailable?: boolean;
}

export const ExternalXSyncBar: React.FC<ExternalXSyncBarProps> = ({ onSynced, compact }) => {
  const { showToast } = useToast();
  const [status, setStatus] = useState<XSyncStatus>({
    xHandle: '',
    preferredChannel: 'grok_cli',
    nightlyAutoEnabled: false,
    nightlyHour: 23,
    nightlyMinute: 0,
    feedWriteLikeMe: true,
    grokCliAvailable: true,
  });
  const [handleInput, setHandleInput] = useState('');
  const [days, setDays] = useState(2);
  const [syncing, setSyncing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    api.getExternalXSyncStatus()
      .then((res) => {
        setStatus((prev) => ({ ...prev, ...res }));
        setHandleInput(res.xHandle || '');
      })
      .catch(() => {});
  }, []);

  const persistConfig = async (patch: Partial<XSyncStatus>, silent = true) => {
    try {
      const saved = await api.saveExternalXSyncConfig(patch);
      setStatus((prev) => ({ ...prev, ...saved }));
      if (saved.xHandle !== undefined) setHandleInput(saved.xHandle);
      if (!silent) showToast('站外 X 同步配置已保存', 'success');
    } catch (err: any) {
      if (!silent) showToast(err.message || '保存配置失败', 'error');
    }
  };

  const handleRunSync = async () => {
    if (syncing) return;
    setErrorMsg(null);
    const cleanedHandle = handleInput.trim().replace(/^@+/, '');
    if (status.preferredChannel === 'grok_cli' && !cleanedHandle) {
      const msg = '请先输入你的 X 用户名（例如 @yourname），只需填一次，后续自动记住';
      setErrorMsg(msg);
      showToast(msg, 'warning');
      return;
    }
    setSyncing(true);
    try {
      if (cleanedHandle !== status.xHandle) {
        await persistConfig({ xHandle: cleanedHandle }, true);
      }
      const res = await api.runExternalXSync({
        xHandle: cleanedHandle || undefined,
        channel: status.preferredChannel,
        days,
        feedWriteLikeMe: status.feedWriteLikeMe,
      });
      setStatus((prev) => ({
        ...prev,
        xHandle: res.xHandle || cleanedHandle || prev.xHandle,
        lastSyncAt: new Date().toISOString(),
        lastResultSummary: res.message,
      }));
      if (res.xHandle) setHandleInput(res.xHandle);
      showToast(res.message, 'success');
      onSynced?.();
    } catch (err: any) {
      const msg = err.message || '同步站外已发 X 推文失败';
      setErrorMsg(msg);
      showToast(msg, 'error');
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className={`panel ${compact ? 'p-3' : 'p-4'} space-y-2.5`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center space-x-1.5 text-xs font-bold text-secondary">
            <span className="px-1.5 py-0.5 rounded bg-surface-hover text-primary font-black text-[11px] border border-strong">𝕏</span>
            <span>站外已发 X 自动回流 KPI</span>
          </span>
          <span className={`text-[11px] px-2 py-0.5 rounded-full border font-medium ${status.grokCliAvailable ? 'bg-success/10 text-success border-subtle' : 'bg-warning/10 text-warning border-subtle'}`}>
            {status.grokCliAvailable ? 'Grok Build CLI 已就绪 · 零封号 · 0 额外费用' : '未检测到 grok CLI · 可切换麦田只读'}
          </span>
        </div>

        <div className="segments text-[11px]">
          <button
            type="button"
            onClick={() => persistConfig({ preferredChannel: 'grok_cli' })}
            className={`px-2 py-1 rounded-md flex items-center space-x-1 transition ${status.preferredChannel === 'grok_cli' ? 'segment-active' : 'text-muted hover:text-primary'}`}
          >
            <ShieldCheck className="w-3 h-3" /><span>Grok Build 零封号</span>
          </button>
          <button
            type="button"
            onClick={() => persistConfig({ preferredChannel: 'maitian_chrome' })}
            className={`px-2 py-1 rounded-md flex items-center space-x-1 transition ${status.preferredChannel === 'maitian_chrome' ? 'segment-active' : 'text-muted hover:text-primary'}`}
          >
            <Globe className="w-3 h-3" /><span>麦田 Chrome 手动只读</span>
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center bg-surface-subtle border border-subtle rounded-xl px-2.5 py-1.5 flex-1 min-w-[180px] focus-within:border-accent">
          <span className="text-muted text-xs tabular-nums mr-1">@</span>
          <input
            type="text"
            value={handleInput}
            onChange={(e) => setHandleInput(e.target.value)}
            onBlur={() => {
              const cleaned = handleInput.trim().replace(/^@+/, '');
              if (cleaned !== status.xHandle) persistConfig({ xHandle: cleaned }, true);
            }}
            placeholder={status.preferredChannel === 'grok_cli' ? '输入你的 X 用户名（如 elonmusk）' : '留空将自动识别专用 Chrome 当前登录账号'}
            className="w-full bg-transparent text-xs text-primary placeholder-muted focus:outline-none"
          />
        </div>

        <select
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
          className="px-2.5 py-1.5 rounded-xl bg-surface-subtle border border-subtle text-xs text-secondary focus:outline-none focus:border-accent"
        >
          <option value={1}>近 24 小时</option>
          <option value={2}>近 2 天</option>
          <option value={7}>近 7 天</option>
        </select>

        <button
          type="button"
          onClick={handleRunSync}
          disabled={syncing}
          className="px-3.5 py-1.5 btn-secondary disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
          <span>{syncing ? '正在拉取对账...' : '同步站外已发 X 到今日 KPI'}</span>
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex items-center space-x-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={status.nightlyAutoEnabled}
              onChange={(e) => persistConfig({ nightlyAutoEnabled: e.target.checked })}
              className="rounded border-strong bg-surface-subtle text-secondary"
            />
            <Clock className="w-3 h-3 text-secondary" />
            <span>每晚自动对账（仅走 Grok 零封号）</span>
          </label>
          {status.nightlyAutoEnabled && (
            <select
              value={`${status.nightlyHour}:${status.nightlyMinute}`}
              onChange={(e) => {
                const [h, m] = e.target.value.split(':').map(Number);
                persistConfig({ nightlyHour: h, nightlyMinute: m });
              }}
              className="px-2 py-0.5 rounded bg-surface-subtle border border-subtle text-[11px] text-primary"
            >
              <option value="22:0">22:00 北京时间</option>
              <option value="23:0">23:00 北京时间</option>
              <option value="23:30">23:30 北京时间</option>
            </select>
          )}
          <label className="inline-flex items-center space-x-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={status.feedWriteLikeMe}
              onChange={(e) => persistConfig({ feedWriteLikeMe: e.target.checked })}
              className="rounded border-strong bg-surface-subtle text-secondary"
            />
            <Sparkles className="w-3 h-3 text-accent" />
            <span>仅精选长推反哺 write-like-me</span>
          </label>
        </div>
        {status.lastSyncAt && (
          <span className="text-[11px] text-muted tabular-nums">
            上次同步：{new Date(status.lastSyncAt).toLocaleString('zh-CN', { hour12: false })}
          </span>
        )}
      </div>

      {errorMsg && (
        <div className="px-3 py-1.5 rounded-lg bg-danger/10 border border-subtle text-[11px] text-danger flex items-center space-x-1.5">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}
      {!errorMsg && status.lastResultSummary && (
        <div className="px-3 py-1.5 rounded-lg bg-surface-subtle border border-subtle text-[11px] text-secondary flex items-center space-x-1.5">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>{status.lastResultSummary}</span>
        </div>
      )}
    </div>
  );
};
