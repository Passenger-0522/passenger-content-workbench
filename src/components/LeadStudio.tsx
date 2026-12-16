import { PageHeader } from './ui/PageHeader';
import React, { useState, useMemo } from 'react';
import { LeadRecord, LeadType, PlatformType, ContentProject } from '../types';
import { api } from '../api';
import { Plus, Briefcase, UserCheck, Award, Filter, Layers } from 'lucide-react';

interface LeadStudioProps {
  leads: LeadRecord[];
  projects?: ContentProject[];
  onRefreshLeads: () => void;
}

const TYPE_CONFIG: Record<LeadType, { label: string; icon: React.FC<{ className?: string }>; activeCls: string; badge: string }> = {
  commercial_order: { label: '商单合作', icon: Briefcase, activeCls: 'segment-active', badge: 'platform-label' },
  consulting: { label: '付费咨询', icon: UserCheck, activeCls: 'segment-active', badge: 'platform-label' },
  coaching: { label: '陪跑辅导', icon: Layers, activeCls: 'segment-active', badge: 'platform-label' },
  platform_incentive: { label: '平台激励', icon: Award, activeCls: 'segment-active', badge: 'platform-label' },
};

const STATUS_OPTIONS: Array<{ value: LeadRecord['status']; label: string; color: string }> = [
  { value: 'inquiry', label: '初步咨询', color: 'text-muted bg-surface-subtle' },
  { value: 'negotiating', label: '洽谈跟进', color: 'text-info bg-info/10' },
  { value: 'confirmed', label: '已签约/待交付', color: 'text-warning bg-warning/10' },
  { value: 'delivered', label: '已交付/待打款', color: 'text-warning bg-warning/10' },
  { value: 'paid', label: '已结算到账', color: 'text-success bg-success/10 font-semibold' },
];
const STATUS_MAP = Object.fromEntries(STATUS_OPTIONS.map(s => [s.value, s]));

const EMPTY_FORM = {
  title: '', clientOrPlatform: '', type: 'commercial_order' as LeadType,
  amount: '', amountUnknown: true, status: 'inquiry' as LeadRecord['status'],
  platform: 'xiaohongshu' as PlatformType, relatedProjectId: '', notes: '',
};
const FIELD_CLS = 'field';

export const LeadStudio: React.FC<LeadStudioProps> = ({ leads, projects = [], onRefreshLeads }) => {
  const [filterType, setFilterType] = useState<LeadType | 'all'>('all');
  const [filterStatus, setFilterStatus] = useState<LeadRecord['status'] | 'all'>('all');
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);

  const filtered = useMemo(
    () => leads.filter(i => (filterType === 'all' || i.type === filterType) && (filterStatus === 'all' || i.status === filterStatus)),
    [leads, filterType, filterStatus],
  );

  const stats = useMemo(() => {
    let settled = 0, pipeline = 0, unknown = 0;
    for (const l of leads) {
      if (l.amount !== null) l.status === 'paid' ? (settled += l.amount) : (pipeline += l.amount);
      if (l.amountUnknown || l.amount === null) unknown++;
    }
    return {
      settled, pipeline, unknown,
      commercial: leads.filter(l => l.type === 'commercial_order').length,
      consulting: leads.filter(l => l.type === 'consulting').length,
    };
  }, [leads]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title.trim() || !form.clientOrPlatform.trim()) return alert('请填写合作标题和客户/平台');
    setSubmitting(true);
    try {
      await api.createLead({
        title: form.title.trim(), clientOrPlatform: form.clientOrPlatform.trim(), type: form.type,
        amount: form.amountUnknown ? null : parseFloat(form.amount) || null, amountUnknown: form.amountUnknown,
        status: form.status, platform: form.platform,
        relatedProjectId: form.relatedProjectId || undefined, notes: form.notes.trim() || undefined,
      });
      setIsAddOpen(false);
      setForm(EMPTY_FORM);
      onRefreshLeads();
    } catch (err: any) { alert('创建线索失败: ' + err.message); }
    finally { setSubmitting(false); }
  };

  const handleStatus = async (id: string, status: LeadRecord['status']) => {
    try { await api.updateLead(id, { status }); onRefreshLeads(); }
    catch (err: any) { alert('更新状态失败: ' + err.message); }
  };

  return (
    <div className="studio-page">
      <PageHeader eyebrow="商业化 · 商单与咨询" title="商单与收益线索本"
        description="记录商单、付费咨询、陪跑与平台激励。未知收益标为「待定」，不按零元计算。">
        <button onClick={() => setIsAddOpen(true)} className="btn-primary">
          <Plus className="w-3.5 h-3.5" />记录新线索
        </button>
      </PageHeader>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          ['已到账结算收益', `¥${stats.settled.toLocaleString()}`, 'text-success', '已实际交付并收款'],
          ['在跟洽谈总估值', `¥${stats.pipeline.toLocaleString()}`, 'text-primary', '进行中已报价金额'],
          ['金额待定线索', `${stats.unknown} 条`, 'text-warning', '意向初步接触，待核定'],
        ].map(([t, v, c, sub]) => (
          <div key={t} className="panel p-4 space-y-0.5">
            <span className="text-[11px] font-medium text-muted">{t}</span>
            <div className={`text-xl font-semibold tabular-nums break-words ${c}`}>{v}</div>
            <span className="text-[11px] text-muted">{sub}</span>
          </div>
        ))}
        <div className="panel p-4 space-y-1">
          <span className="text-[11px] font-medium text-muted">类型构成</span>
          <div className="flex flex-wrap items-center gap-2 text-xs pt-0.5">
            <span className="text-secondary font-medium">商单 {stats.commercial}</span>
            <span className="text-secondary font-medium">咨询 {stats.consulting}</span>
          </div>
          <span className="text-[11px] text-muted">独立分类，不合并成长分</span>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-subtle pb-2 text-xs">
        <div className="segments">
          <button onClick={() => setFilterType('all')} className={`px-2.5 py-1 rounded-md font-medium ${filterType === 'all' ? 'segment-active' : 'text-muted hover:bg-surface-hover'}`}>全部类型 ({leads.length})</button>
          {(Object.entries(TYPE_CONFIG) as Array<[LeadType, (typeof TYPE_CONFIG)[LeadType]]>).map(([k, cfg]) => (
            <button key={k} onClick={() => setFilterType(k)} className={`px-2.5 py-1 rounded-md font-medium ${filterType === k ? cfg.activeCls : 'text-muted hover:bg-surface-hover'}`}>{cfg.label}</button>
          ))}
        </div>
        <div className="flex items-center gap-1 text-muted">
          <Filter className="w-3.5 h-3.5" />
          <select value={filterStatus} onChange={e => setFilterStatus(e.target.value as any)} className="text-xs bg-transparent border-0 font-medium text-secondary cursor-pointer focus:ring-0">
            <option value="all">全流程阶段</option>
            {STATUS_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
      </div>

      {!filtered.length ? (
        <div className="panel p-10 text-center space-y-1.5">
          <Briefcase className="w-8 h-8 text-secondary mx-auto" />
          <h3 className="text-sm font-semibold text-secondary">暂无符合条件的线索记录</h3>
          <p className="text-xs text-muted">点击上方「记录新线索」收录合作或咨询意向。</p>
        </div>
      ) : (
        <div className="panel divide-y divide-subtle overflow-hidden">
          {filtered.map(item => {
            const tCfg = TYPE_CONFIG[item.type] || TYPE_CONFIG.commercial_order;
            const sCfg = STATUS_MAP[item.status] || STATUS_OPTIONS[0];
            const Icon = tCfg.icon;
            return (
              <div key={item.id} className="p-4 hover:bg-surface-hover flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium border ${tCfg.badge}`}><Icon className="w-3 h-3" />{tCfg.label}</span>
                    <span className={`text-[11px] px-2 py-0.5 rounded font-medium ${sCfg.color}`}>{sCfg.label}</span>
                    {item.platform && <span className="text-[11px] text-muted bg-surface-subtle px-1.5 py-0.5 rounded">来源: {item.platform.toUpperCase()}</span>}
                  </div>
                  <h3 className="text-sm font-semibold text-primary">{item.title}</h3>
                  <div className="flex flex-wrap items-center gap-x-4 text-xs text-muted">
                    <span>对接方: <strong className="text-secondary">{item.clientOrPlatform}</strong></span>
                    {item.notes && <span className="text-muted truncate max-w-md">备注: {item.notes}</span>}
                    <span className="text-[11px] text-muted">{new Date(item.createdAt).toLocaleDateString()}</span>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-4">
                  <div className="text-right">
                    <div className="text-[11px] text-muted">金额</div>
                    {item.amountUnknown || item.amount === null
                      ? <span className="text-xs font-medium text-warning bg-warning/10 px-2 py-0.5 rounded">待定 / 未知</span>
                      : <span className="text-base font-bold text-primary tabular-nums">¥{item.amount.toLocaleString()}</span>}
                  </div>
                  <select value={item.status} onChange={e => handleStatus(item.id, e.target.value as any)} className="text-xs border border-strong rounded-lg px-2.5 py-1 bg-surface-subtle text-primary">
                    {STATUS_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {isAddOpen && (
        <div className="modal-backdrop">
          <div role="dialog" aria-modal="true" className="modal-panel max-w-md p-5 space-y-3.5">
            <div className="flex items-center justify-between border-b border-subtle pb-2.5">
              <h3 className="text-sm font-bold text-primary">记录商单 / 咨询线索</h3>
              <button onClick={() => setIsAddOpen(false)} className="text-muted hover:text-secondary text-xs">✕</button>
            </div>
            <form onSubmit={handleCreate} className="space-y-3 text-xs">
              <input required placeholder="线索标题 / 合作项目 *" value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} className={FIELD_CLS} />
              <input required placeholder="客户称呼 / 机构 / 平台名称 *" value={form.clientOrPlatform} onChange={e => setForm({ ...form, clientOrPlatform: e.target.value })} className={FIELD_CLS} />
              <div className="grid grid-cols-2 gap-2.5">
                <select value={form.type} onChange={e => setForm({ ...form, type: e.target.value as LeadType })} className={FIELD_CLS}>
                  {(Object.entries(TYPE_CONFIG) as Array<[LeadType, (typeof TYPE_CONFIG)[LeadType]]>).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                </select>
                <select value={form.status} onChange={e => setForm({ ...form, status: e.target.value as LeadRecord['status'] })} className={FIELD_CLS}>
                  {STATUS_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <span className="font-medium text-secondary">预期/成交金额 (元)</span>
                  <label className="flex items-center gap-1.5 text-muted cursor-pointer">
                    <input type="checkbox" checked={form.amountUnknown} onChange={e => setForm({ ...form, amountUnknown: e.target.checked })} className="rounded border-strong" />金额待定 / 未知
                  </label>
                </div>
                {!form.amountUnknown
                  ? <input type="number" min={0} step={100} placeholder="输入金额 (例如 3000)" value={form.amount} onChange={e => setForm({ ...form, amount: e.target.value })} className={`${FIELD_CLS} tabular-nums`} />
                  : <div className="p-2 bg-surface-subtle rounded-lg border border-subtle text-muted text-[11px]">保留为未知收益，不参与金额累计，也不记为 0 元。</div>}
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <select value={form.platform} onChange={e => setForm({ ...form, platform: e.target.value as PlatformType })} className={FIELD_CLS}>
                  <option value="x">X / 推特</option><option value="xiaohongshu">小红书</option>
                  <option value="gzh">公众号</option><option value="douyin">抖音</option><option value="channels">微信视频号</option>
                </select>
                <select value={form.relatedProjectId} onChange={e => setForm({ ...form, relatedProjectId: e.target.value })} className={FIELD_CLS}>
                  <option value="">关联项目 (无)</option>
                  {projects.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
                </select>
              </div>
              <textarea rows={2} placeholder="线索备忘 / 需求要点..." value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} className={FIELD_CLS} />
              <div className="flex justify-end gap-2 pt-2 border-t border-subtle">
                <button type="button" onClick={() => setIsAddOpen(false)} className="px-3 py-1.5 rounded-lg border border-subtle text-muted">取消</button>
                <button type="submit" disabled={submitting} className="px-4 py-1.5 btn-primary font-medium disabled:opacity-50">{submitting ? '保存中...' : '确认收录'}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
