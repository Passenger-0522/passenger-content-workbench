import { PageHeader } from './ui/PageHeader';
import React, { useState, useEffect } from 'react';
import { Clock, AlertTriangle, CheckCircle2, XCircle, RefreshCw, ShieldAlert, Database, Sparkles, Info, Copy } from 'lucide-react';
import { ImportReceipt } from '../types';
import { api } from '../api';

const STATUS_META: Record<string, [string, string, React.FC<{ className?: string }>]> = {
  imported: ['已入库', 'bg-success/10 text-success border-subtle', CheckCircle2],
  success: ['已入库', 'bg-success/10 text-success border-subtle', CheckCircle2],
  conflict_preserved: ['正文冲突已保护', 'bg-warning/10 text-warning border-subtle', AlertTriangle],
  rejected: ['修改被拒绝', 'bg-danger/10 text-danger border-subtle', ShieldAlert],
  failed: ['导入失败', 'bg-danger/10 text-danger border-subtle', XCircle],
  partial: ['部分素材有效', 'bg-info/10 text-info border-subtle', Info],
};

const StatusBadge: React.FC<{ status: string }> = ({ status }) => {
  const [label, cls, Icon] = STATUS_META[status] || [status, 'bg-surface-hover text-secondary border-strong', null];
  return (
    <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border inline-flex items-center gap-1 ${cls}`}>
      {Icon && <Icon className="w-3 h-3" />}{label}
    </span>
  );
};

const CostBadge: React.FC<{ costPath?: string; executor?: string }> = ({ costPath, executor }) => {
  const [label, cls] =
    costPath === 'subscription_quota' || executor === 'gemini'
      ? ['订阅额度 (未知余额)', 'bg-info/10 text-info border-subtle']
      : costPath === 'local_imagegen' || executor === 'codex'
      ? ['本地生图 (无付费回退)', 'bg-surface-subtle text-secondary border-subtle']
      : costPath === 'tikhub_billing'
      ? ['TikHub 独立计费', 'bg-warning/10 text-warning border-subtle']
      : ['本地免费 (0费用)', 'bg-surface-subtle text-secondary border-subtle'];
  return <span className={`px-2 py-0.5 rounded text-[11px] border ${cls}`}>{label}</span>;
};

const renderQuotaStatus = (q?: string) => {
  if (q === 'paused' || q === 'paused_quota') return <span className="tabular-nums text-warning font-semibold">{q} (配额耗尽已暂停，无付费回退)</span>;
  if (q === 'active') return <span className="tabular-nums text-accent font-semibold">active (订阅配额正常生效)</span>;
  return <span className="tabular-nums text-muted">{q || 'unknown'} (订阅余额不可查，严禁伪造余额)</span>;
};

export const ReceiptStudio: React.FC = () => {
  const [pending, setPending] = useState<string[]>([]);
  const [receipts, setReceipts] = useState<ImportReceipt[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<ImportReceipt | null>(null);

  const loadData = async () => {
    setLoading(true);
    try {
      const [p, list] = await Promise.all([
        api.getPendingHandoff().catch(() => ({ pendingImportIds: [] })),
        api.getReceipts().catch(() => []),
      ]);
      setPending(p.pendingImportIds || []);
      setReceipts(list);
      if (list.length) setSelected(prev => list.find(r => r.importId === prev?.importId) || list[0]);
    } catch (e) { console.error('Failed to load receipts:', e); }
    finally { setLoading(false); }
  };

  useEffect(() => { loadData(); }, []);

  const handleManualImport = async (importId: string) => {
    try {
      const res = await api.importHandoff(importId);
      alert(`✅ 导入成功！回执状态：${res.receipt.status}，增加素材：${res.receipt.assetsAdded}`);
      loadData();
    } catch (e: any) { alert('导入失败: ' + e.message); }
  };

  const promptText = selected
    ? `请读取 data/incoming/${selected.importId}/manifest.json 任务包，并根据其中的正文和规范生成对应封面图片或排版，完成后写入 READY 标记。`
    : '';

  const auditRows: Array<[string, React.ReactNode]> = selected ? [
    ['导入包标识 (importId)', <span className="font-mono text-accent font-medium">{selected.importId}</span>],
    ['目标项目 ID (projectId)', <span className="tabular-nums text-secondary">{selected.projectId || '无关联项目'}</span>],
    ...(selected.taskId ? [['任务 ID (taskId)', <span className="font-mono text-secondary">{selected.taskId}</span>] as [string, React.ReactNode]] : []),
    ['处理状态 (status)', <StatusBadge status={selected.status} />],
    ['执行主体 (executor)', <span className="tabular-nums text-primary">{selected.executionParty || '外部工具'}</span>],
    ['调用技能 (skillId)', <span className="tabular-nums text-primary">{selected.skillId || '默认生图/交接'}</span>],
    ['计费路径 (costPath)', <CostBadge costPath={selected.costPath} executor={selected.executionParty} />],
    ['配额安全状态 (quotaStatus)', renderQuotaStatus(selected.quotaStatus)],
    ['落盘新增素材数 (assetsAdded)', <span className="tabular-nums text-accent font-semibold">{selected.assetsAdded ?? 0}</span>],
  ] : [];

  return (
    <div className="studio-page">
      <PageHeader eyebrow="系统 · 任务审计" title="外部工具交接回执与任务日志"
        description="查看落盘回执、执行方、技能与计费路径。不会静默回退到付费 API。">
        <button onClick={loadData} className="btn-secondary">
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />刷新回执
        </button>
      </PageHeader>

      <div className="grid grid-cols-12 gap-5">
        <div className="col-span-12 lg:col-span-6 panel p-4 space-y-3">
          {pending.length > 0 && (
            <div className="space-y-2 p-3 bg-surface-subtle border border-subtle rounded-xl">
              <div className="flex justify-between text-xs font-semibold text-secondary">
                <span>待入库 READY 就绪包 ({pending.length})</span>
                <span className="text-[11px] text-secondary tabular-nums">后台自动扫描中</span>
              </div>
              {pending.map(pkg => (
                <div key={pkg} className="p-2 rounded-lg bg-surface border border-subtle flex items-center justify-between text-xs">
                  <span className="tabular-nums text-secondary">{pkg}</span>
                  <button onClick={() => handleManualImport(pkg)} className="px-2 py-0.5 btn-primary text-[11px]">手动扫入</button>
                </div>
              ))}
            </div>
          )}

          <div className="flex justify-between text-xs font-semibold text-primary">
            <span className="flex items-center gap-1.5"><Database className="w-3.5 h-3.5 text-muted" />已归档历史任务回执 ({receipts.length})</span>
            <span className="text-[11px] text-muted tabular-nums">data/receipts/</span>
          </div>

          <div className="space-y-2 max-h-[560px] overflow-y-auto pr-1">
            {receipts.map(rec => (
              <div
                key={rec.receiptId || rec.importId} onClick={() => setSelected(rec)}
                className={`p-3 rounded-xl border text-xs cursor-pointer transition ${selected?.importId === rec.importId ? 'bg-accent-soft border-accent' : 'bg-surface border-subtle hover:bg-surface-hover'}`}
              >
                <div className="flex items-center justify-between mb-1.5">
                  <span className="font-mono text-primary font-medium truncate max-w-[220px]">{rec.importId}</span>
                  <StatusBadge status={rec.status} />
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
                  <span className="px-1.5 rounded bg-surface-hover text-secondary tabular-nums">执行方: {rec.executionParty || 'external'}</span>
                  <span className="px-1.5 rounded bg-surface-hover text-secondary tabular-nums">技能: {rec.skillId || 'native'}</span>
                  <CostBadge costPath={rec.costPath} executor={rec.executionParty} />
                </div>
                <div className="flex justify-between text-[11px] text-muted tabular-nums mt-2 pt-1.5 border-t border-subtle">
                  <span>增加资产: {rec.assetsAdded ?? 0} 件</span>
                  <span>{rec.importedAt ? new Date(rec.importedAt).toLocaleString('zh-CN', { hour12: false }) : '时间未知'}</span>
                </div>
              </div>
            ))}
            {!receipts.length && <div className="empty-state">暂无历史交接回执</div>}
          </div>
        </div>

        <div className="col-span-12 lg:col-span-6 panel p-4 space-y-3.5">
          <div className="text-xs font-bold text-primary flex items-center justify-between">
            <span className="flex items-center gap-1.5"><Clock className="w-4 h-4 text-secondary" />回执详情审计</span>
            {selected && <span className="font-mono text-[11px] text-muted">ID: {selected.receiptId || selected.importId}</span>}
          </div>

          {selected ? (
            <div className="space-y-3">
              <div className="p-3.5 panel space-y-2 text-xs">
                {auditRows.map(([k, v]) => <div key={k} className="flex items-center justify-between gap-2"><span className="text-muted">{k}:</span><div>{v}</div></div>)}
              </div>

              <div className="p-3 panel space-y-2 text-xs">
                <div className="text-secondary font-bold flex items-center justify-between">
                  <span className="flex items-center gap-1.5"><Sparkles className="w-3.5 h-3.5 text-accent" />技能路径与外部接续指令</span>
                  <button onClick={() => { navigator.clipboard.writeText(promptText); alert('已复制任务接续 Prompt！'); }} className="text-[11px] text-accent hover:underline flex items-center gap-1 font-normal">
                    <Copy className="w-3 h-3" />复制指令
                  </button>
                </div>
                <div className="text-[11px] tabular-nums text-muted flex flex-wrap justify-between gap-1">
                  <span>.agents/skills/{selected.skillId || 'native'}/</span>
                  <span className="text-secondary">ENABLE_MODEL_API=false</span>
                </div>
                <div className="p-2 bg-surface-subtle border border-subtle rounded-lg text-[11px] font-mono text-muted select-all">{promptText}</div>
              </div>

              {selected.conflict && (
                <div className="p-3 bg-surface-subtle border border-subtle rounded-xl text-xs text-secondary space-y-1">
                  <div className="flex items-center gap-1.5 font-bold"><AlertTriangle className="w-4 h-4 text-warning" />正文版本冲突保护生效</div>
                  <p className="text-[11px] text-warning">{selected.conflict.message || '外部任务基于旧修订版本，已保护网站权威正文。'}</p>
                  <div className="text-[11px] tabular-nums text-accent">基准: Rev {selected.conflict.baseRevision} · 当前: Rev {selected.conflict.currentRevision}</div>
                </div>
              )}

              {selected.warnings && selected.warnings.length > 0 && (
                <div className="p-3 panel text-[11px] space-y-1">
                  <span className="text-muted font-semibold block">审计提示 ({selected.warnings.length}):</span>
                  <ul className="list-disc list-inside text-secondary">{selected.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
                </div>
              )}

              <pre className="p-3 bg-surface-subtle border border-subtle rounded-xl text-[11px] font-mono text-muted overflow-x-auto max-h-44">{JSON.stringify(selected, null, 2)}</pre>
            </div>
          ) : (
            <div className="empty-state">请在左侧选择一份交接回执查看审计细节</div>
          )}

          <div className="p-3 bg-surface-subtle border border-subtle rounded-xl text-[11px] text-muted space-y-1">
            <span className="text-[11px] text-secondary tabular-nums font-semibold block">PRD v1.2 交接与计费准则</span>
            <p>配额耗尽即受控暂停，严禁静默回退付费 API · TikHub 独立结算 · 正文锁定期间禁止覆写 Approved Copy。</p>
          </div>
        </div>
      </div>
    </div>
  );
};
