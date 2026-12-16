import { PageHeader } from './ui/PageHeader';
import React, { useState, useEffect } from 'react';
import { CheckCircle2, Download, Clock, ArrowUpRight, ExternalLink, DollarSign, Plus, Send, Zap, Layers } from 'lucide-react';
import type { DashboardPublishStats, PublishRecord, LeadRecord, LeadType, ContentProject, PlatformVariant, PlatformType } from '../types';
import { api } from '../api';
import { useToast } from './ToastProvider';
import { ExternalXSyncBar } from './ExternalXSyncBar';

interface KpiDashboardProps {
  kpiStats: any; onRefreshKpi: () => void; onEditPost: (topicId?: string) => void;
  initialProjects?: ContentProject[]; initialLeads?: LeadRecord[]; initialPublishRecords?: PublishRecord[];
  onNavigateTab?: (tab: string, platform?: string) => void; onSelectProject?: (projectId: string) => void;
}

type ScheduleTab = 'ready' | 'today_due' | 'overdue' | 'unscheduled' | 'in_progress' | 'all_unpublished';
type VariantEntry = { project: ContentProject; variant: PlatformVariant };

const PLATFORMS: PlatformType[] = ['x', 'xiaohongshu', 'gzh', 'douyin', 'channels'];
const PLATFORM_NAMES: Record<PlatformType, string> = { x: 'X (推特)', xiaohongshu: '小红书', gzh: '微信公众号', douyin: '抖音', channels: '视频号' };
const LEAD_TYPES: Record<LeadType, string> = { commercial_order: '商单合作', consulting: '付费咨询', coaching: 'IP陪跑', platform_incentive: '平台分成' };
const LEAD_STATUS: Record<LeadRecord['status'], string> = { inquiry: '初洽', negotiating: '谈判中', confirmed: '已签约', delivered: '已交付', paid: '已到账' };
const SCHEDULE_TABS: Array<[ScheduleTab, string]> = [
  ['ready', '待发就绪'],
  ['today_due', '今日应发'],
  ['overdue', '逾期未发'],
  ['unscheduled', '未排期待定'],
  ['in_progress', '制作中草稿'],
  ['all_unpublished', '全部未发布'],
];
const EMPTY_LEAD = { title: '', client: '', type: 'commercial_order' as LeadType, amount: '', amountUnknown: false, platform: 'xiaohongshu' as PlatformType };
const INPUT_CLS = 'field';

export const KpiDashboard: React.FC<KpiDashboardProps> = ({
  kpiStats, onRefreshKpi, initialProjects, initialLeads, initialPublishRecords, onNavigateTab,
}) => {
  const { showToast } = useToast();
  const [quickIdea, setQuickIdea] = useState('');
  const [capturing, setCapturing] = useState(false);
  const [stats, setStats] = useState<DashboardPublishStats | null>(kpiStats || null);
  const [records, setRecords] = useState<PublishRecord[]>(initialPublishRecords || []);
  const [projects, setProjects] = useState<ContentProject[]>(initialProjects || []);
  const [leads, setLeads] = useState<LeadRecord[]>(initialLeads || []);
  const [scheduleTab, setScheduleTab] = useState<ScheduleTab>('ready');
  const [confirming, setConfirming] = useState<{ projectId: string; variantId: string; platform: PlatformType; title: string } | null>(null);
  const [publishUrl, setPublishUrl] = useState('');
  const [isConfirming, setIsConfirming] = useState(false);
  const [isAddLeadOpen, setIsAddLeadOpen] = useState(false);
  const [leadForm, setLeadForm] = useState(EMPTY_LEAD);

  const loadV12Data = async () => {
    try {
      const [s, r, p, l] = await Promise.all([api.getPublishDashboard(), api.getPublishRecords(), api.getProjects(), api.getLeads()]);
      setStats(s); setRecords(r); setProjects(p); setLeads(l);
    } catch (e) { console.error('Failed to load v1.2 KPI data:', e); }
  };

  useEffect(() => {
    if (kpiStats && initialProjects && initialLeads && initialPublishRecords) {
      setStats(kpiStats); setProjects(initialProjects); setLeads(initialLeads); setRecords(initialPublishRecords);
    } else loadV12Data();
  }, [kpiStats, initialProjects, initialLeads, initialPublishRecords]);

  const handleQuickCapture = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickIdea.trim() || capturing) return;
    setCapturing(true);
    try {
      const res = await api.captureChat(quickIdea, { sourceUrl: quickIdea.match(/https?:\/\/[^\s)]+/i)?.[0], platform: 'x' });
      setQuickIdea('');
      showToast(`已捕获入库：「${res.project.title}」`, 'success');
      onRefreshKpi();
    } catch (err: any) { showToast(err.message || '捕获失败', 'error'); }
    finally { setCapturing(false); }
  };

  const handleConfirmPublish = async () => {
    if (!confirming) return;
    setIsConfirming(true);
    try {
      await api.confirmPublish(confirming.projectId, confirming.variantId, publishUrl.trim() || undefined);
      setConfirming(null); setPublishUrl('');
      await loadV12Data(); onRefreshKpi();
    } catch (e: any) { alert(e.message || '确认发布失败'); }
    finally { setIsConfirming(false); }
  };

  const handleCreateLead = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!leadForm.title.trim() || !leadForm.client.trim()) return;
    try {
      await api.createLead({
        title: leadForm.title.trim(), clientOrPlatform: leadForm.client.trim(), type: leadForm.type,
        amount: leadForm.amountUnknown ? null : (parseFloat(leadForm.amount) || null),
        amountUnknown: leadForm.amountUnknown, status: 'inquiry', platform: leadForm.platform,
      });
      setIsAddLeadOpen(false); setLeadForm(EMPTY_LEAD);
      setLeads(await api.getLeads());
    } catch (e: any) { alert(e.message || '创建商业线索失败'); }
  };

  const handleUpdateSchedule = async (projectId: string, variantId: string, date: string) => {
    const proj = projects.find(p => p.id === projectId);
    if (!proj) return;
    const variants = proj.variants.map(v => (v.id === variantId ? { ...v, plannedPublishDate: date || undefined } : v));
    try {
      await api.updateProject(projectId, { variants });
      setProjects(projects.map(p => (p.id === projectId ? { ...p, variants } : p)));
    } catch (err: any) { alert('更新排期失败: ' + err.message); }
  };

  const target = stats?.target || kpiStats?.target || 20;
  const published = stats?.publishedCount ?? (kpiStats?.completedCount || 0);
  const remaining = stats?.remainingToTarget ?? Math.max(0, target - published);
  const rate = Math.min(100, Math.round((published / target) * 100));
  const todayStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());

  const buckets: Record<ScheduleTab, VariantEntry[]> = { ready: [], today_due: [], overdue: [], unscheduled: [], in_progress: [], all_unpublished: [] };
  const xStats = { short_post: 0, long_post: 0, threadUnits: 0, threadTotalPosts: 0, quote: 0, long_article: 0 };

  (projects || []).forEach(project => (project?.variants || []).forEach(variant => {
    const entry = { project, variant };
    if (variant.status !== 'published') {
      buckets.all_unpublished.push(entry);
      if (variant.status === 'ready') buckets.ready.push(entry);
      if (variant.status === 'draft') buckets.in_progress.push(entry);
      if (variant.plannedPublishDate === todayStr) buckets.today_due.push(entry);
      else if (variant.plannedPublishDate && variant.plannedPublishDate < todayStr) buckets.overdue.push(entry);
      else buckets.unscheduled.push(entry);
    }
    if (variant.platform === 'x') {
      if (variant.format === 'thread') { xStats.threadUnits++; xStats.threadTotalPosts += variant.threadPosts?.length || 3; }
      else if (variant.format in xStats) (xStats as any)[variant.format]++;
    }
  }));

  const displayList = buckets[scheduleTab];

  return (
    <div className="studio-page">
      <PageHeader eyebrow="今天 · 五平台日更" title="发布进度与排期"
        description="仅统计已确认上线的内容。建议 X 每日 10–15 条，小红书、公众号、抖音和视频号各 1–2 条。">
        {onNavigateTab && (
          <>
            <button onClick={() => onNavigateTab('twitter')} className="btn-primary">
              <span>𝕏 去写今日推文</span><ArrowUpRight className="w-3.5 h-3.5" />
            </button>
            <button onClick={() => onNavigateTab('projects')} className="btn-secondary">
              <Layers className="w-3.5 h-3.5 text-secondary" /><span>项目工坊</span>
            </button>
          </>
        )}
        <a href={api.getExportUrl()} download className="btn-secondary">
          <Download className="w-3.5 h-3.5" /><span>导出今日合集包</span>
        </a>
      </PageHeader>
      <section aria-label="今日关键指标" className="panel grid grid-cols-2 gap-px overflow-hidden lg:grid-cols-5">
        {[
          ['真实已发布 (KPI)', <div className="metric"><span className={published >= target ? 'text-success' : 'text-accent'}>{published}</span> <span className="text-sm font-medium text-muted">/ {target} 篇</span></div>, published >= target ? '目标达成！' : `差 ${remaining} 篇`],
          ['发布达成率', <div className="metric">{rate}%</div>, <div className="mt-2 w-full bg-surface-hover rounded-full h-1 overflow-hidden"><div className={`h-full rounded-full transition-all duration-500 ${published >= target ? 'bg-success' : 'bg-accent'}`} style={{ width: `${rate}%` }} /></div>],
          ['待发已就绪', <div className="metric">{stats?.readyCount ?? 0} <span className="text-sm text-muted">篇</span></div>, '文案与配图已通过'],
          ['加工制作中', <div className="metric">{stats?.inProgressCount ?? 0} <span className="text-sm text-muted">篇</span></div>, '写稿 / 作图 / 排版中'],
          ['商业线索与收益', <div className="metric">{leads.length} <span className="text-sm text-muted">条</span></div>, '商单 · 咨询 · 陪跑'],
        ].map(([label, main, sub]) => (
          <div key={label as string} className="space-y-1 px-5 py-4 lg:border-l lg:first:border-l-0 last:col-span-2 lg:last:col-span-1">
            <div className="text-xs font-medium text-secondary">{label}</div>
            {main}
            <div className="text-[11px] text-muted">{sub}</div>
          </div>
        ))}
      </section>

      {/* 3-Second Quick Capture Bar */}
      <form onSubmit={handleQuickCapture} className="p-3 panel flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
        <div className="flex items-center space-x-2 text-accent text-xs font-semibold shrink-0 px-1"><Zap className="w-4 h-4" /><span>3秒闪念入库</span></div>
        <input type="text" value={quickIdea} onChange={e => setQuickIdea(e.target.value)} placeholder="随时粘贴好文链接、一条吐槽或爆款灵感，回车自动生成选题与内容项目..." className="flex-1 px-3 py-2 bg-surface-subtle border border-strong rounded-lg text-xs text-primary" />
        <button type="submit" disabled={capturing || !quickIdea.trim()} className="px-4 py-2 btn-primary disabled:opacity-40 shrink-0 whitespace-nowrap">
          <Send className="w-3.5 h-3.5" /><span>{capturing ? '入库中...' : '立即捕获'}</span>
        </button>
      </form>

      {/* Publishing & Scheduling Queue */}
      <div className="p-5 panel space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Clock className="w-4 h-4 text-secondary" />
            <h3 className="font-semibold text-[15px] text-primary">排期与发布确认工作流</h3>
            <span className="text-xs text-muted">（单平台发布不隐藏其他版本）</span>
          </div>
          <div className="segments">
            {SCHEDULE_TABS.map(([id, label]) => (
              <button key={id} onClick={() => setScheduleTab(id)} aria-pressed={scheduleTab === id} className="segment px-2.5 py-1">
                <span>{label}</span><span className="text-[11px] px-1 text-muted">{buckets[id].length}</span>
              </button>
            ))}
          </div>
        </div>

        {displayList.length === 0 ? (
          <div className="empty-state">当前分类暂无变体版本。可在上方选择其他排期视图或在项目工坊中排期。</div>
        ) : (
          <div className="space-y-2.5">
            {displayList.map(({ project, variant }) => (
              <div key={variant.id} className="p-3 rounded-lg bg-surface-subtle border border-subtle flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1 min-w-0 flex-[1_1_18rem]">
                  <div className="flex items-center space-x-2">
                    <span className="text-[11px] px-1.5 py-0.5 rounded bg-surface-subtle text-secondary tabular-nums border border-subtle shrink-0">{PLATFORM_NAMES[variant.platform] || variant.platform}</span>
                    <span className="text-xs font-bold text-primary truncate">{variant.title}</span>
                    <span className={`text-[11px] px-1.5 py-0.5 rounded tabular-nums shrink-0 ${variant.status === 'ready' ? 'bg-warning/10 text-warning border border-subtle' : 'bg-surface-hover text-muted'}`}>
                      {variant.status === 'ready' ? '就绪待发' : '制作中草稿'}
                    </span>
                  </div>
                  <div className="text-[11px] text-muted truncate">母项目: {project.title} · 形式: {variant.format} · 配图: {variant.covers?.length || 0} 张</div>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <label className="flex items-center space-x-1.5 text-xs">
                    <span className="text-muted text-[11px]">计划发布日:</span>
                    <input type="date" value={variant.plannedPublishDate || ''} onChange={e => handleUpdateSchedule(project.id, variant.id, e.target.value)} className="px-2 py-1 bg-surface-subtle border border-strong rounded text-primary font-mono text-[11px]" />
                  </label>
                  <button onClick={() => setConfirming({ projectId: project.id, variantId: variant.id, platform: variant.platform, title: variant.title })} className="px-3 py-1.5 btn-secondary whitespace-nowrap" title="手动确认已在平台公开发布，累加今日 KPI">
                    <CheckCircle2 className="w-3.5 h-3.5" /><span>记录已发布</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 5-Platform Breakdown */}
      {stats?.byPlatform && (
        <div className="p-4 panel space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-secondary">各平台日更目标拆解与实时状态</span>
            <span className="text-[11px] text-muted">各平台目标总和: {Object.values(stats.byPlatform).reduce((a, b) => a + b.target, 0)} 篇/天</span>
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            {PLATFORMS.map(pk => {
              const d = stats.byPlatform[pk] || { target: 2, ready: 0, published: 0 };
              const met = d.published >= d.target;
              return (
                <div key={pk} className="px-1 py-1 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-primary">{PLATFORM_NAMES[pk]}</span>
                    <span className={`text-[11px] px-1.5 py-0.5 rounded tabular-nums ${met ? 'bg-success/10 text-success border border-subtle' : 'bg-surface-hover text-muted'}`}>{d.published} / {d.target}</span>
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-muted tabular-nums"><span>就绪待发: {d.ready}</span><span>已发: {d.published}</span></div>
                  <div className="w-full bg-surface-hover h-1 rounded-full overflow-hidden">
                    <div className={`h-full ${met ? 'bg-success' : 'bg-accent'}`} style={{ width: `${Math.min(100, Math.round((d.published / Math.max(1, d.target)) * 100))}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* External X Auto-Sync Bar */}
      <ExternalXSyncBar onSynced={() => { loadV12Data(); onRefreshKpi(); }} />

      {/* X Format Breakdown */}
      <div className="panel p-4 space-y-3">
        <div className="flex items-center justify-between text-xs font-semibold text-secondary">
          <span>X (推特) 细分发布形式统计 (Thread 1 篇 = 1 单元 / N 条 Posts 计入)</span>
          <span className="text-[11px] text-secondary tabular-nums">高频主阵地拆解</span>
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
          {[
            ['短推 (<280字)', `${xStats.short_post} 条`, 'text-primary', '单条精炼观点'],
            ['长推 (300~800字)', `${xStats.long_post} 条`, 'text-secondary', '单条信息流长推'],
            ['推文串 (Thread)', `${xStats.threadUnits} 篇`, 'text-secondary', `共 ${xStats.threadTotalPosts} 条 Post (按 1 篇计)`],
            ['引用推 (Quote)', `${xStats.quote} 条`, 'text-primary', '带观点引述'],
            ['X 长文', `${xStats.long_article} 篇`, 'text-primary', 'X Articles 深度长文'],
          ].map(([label, val, cls, sub]) => (
            <div key={label} className="px-1 py-1 space-y-1">
              <span className="text-muted text-[11px] block">{label}</span>
              <div className={`text-lg font-semibold tabular-nums ${cls}`}>{val}</div>
              <span className="text-[11px] text-muted">{sub}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Commercial Leads */}
      <div className="p-5 panel space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center space-x-2">
            <DollarSign className="w-4 h-4 text-secondary" /><h3 className="font-semibold text-[15px] text-primary">商业线索与变现转化</h3>
            <span className="text-xs tabular-nums text-secondary">({leads.length} 笔)</span>
          </div>
          <button onClick={() => setIsAddLeadOpen(true)} className="px-3 py-1 rounded-lg bg-surface-subtle hover:bg-surface-hover text-accent border border-subtle text-xs font-semibold flex items-center space-x-1 transition">
            <Plus className="w-3.5 h-3.5" /><span>新增线索 / 商单</span>
          </button>
        </div>
        {leads.length === 0 ? (
          <div className="empty-state">暂无商业转化记录。点击右上角记录商单合作、付费咨询或分成。</div>
        ) : (
          <div className="space-y-2">
            {leads.map(lead => (
              <div key={lead.id} className="p-3 rounded-lg bg-surface-subtle border border-subtle flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-0.5">
                  <div className="flex items-center space-x-2">
                    <span className="text-[11px] px-1.5 py-0.5 rounded bg-surface-subtle text-secondary border border-subtle">{LEAD_TYPES[lead.type] || '平台分成'}</span>
                    <span className="text-xs font-bold text-primary">{lead.title}</span>
                  </div>
                  <div className="text-[11px] text-muted">
                    客户/平台: <span className="text-secondary">{lead.clientOrPlatform}</span>
                    {lead.platform && ` · 来源平台: ${PLATFORM_NAMES[lead.platform] || lead.platform}`}
                    {lead.notes && ` · 备注: ${lead.notes}`}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-xs tabular-nums font-bold text-secondary">
                    {lead.amountUnknown || lead.amount === null ? <span className="text-muted italic">金额未知 / 待结算</span> : `¥${lead.amount.toLocaleString()}`}
                  </div>
                  <span className="text-[11px] px-1.5 py-0.5 rounded bg-surface-hover text-muted tabular-nums">{LEAD_STATUS[lead.status] || lead.status}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Published History */}
      {records.length > 0 && (
        <div className="p-5 panel space-y-3">
          <div className="flex items-center space-x-2">
            <CheckCircle2 className="w-4 h-4 text-success" /><h3 className="font-semibold text-[15px] text-primary">已确认发布历史</h3>
            <span className="text-xs tabular-nums text-secondary">({records.length} 篇)</span>
          </div>
          <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
            {records.map(rec => (
              <div key={rec.id} className="p-2.5 rounded-lg bg-surface-subtle border border-subtle flex items-center justify-between text-xs">
                <div className="flex items-center space-x-2 min-w-0">
                  <span className="text-[11px] px-1.5 py-0.5 rounded bg-surface-subtle text-secondary tabular-nums shrink-0">{PLATFORM_NAMES[rec.platform] || rec.platform}</span>
                  <span className="font-medium text-primary truncate">{rec.title}</span>
                </div>
                <div className="flex items-center space-x-2 text-[11px] text-muted shrink-0 ml-2">
                  <span>{new Date(rec.publishedAt).toLocaleString()}</span>
                  {rec.externalUrl && <a href={rec.externalUrl} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline"><ExternalLink className="w-3 h-3" /></a>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Confirm Publish Modal */}
      {confirming && (
        <div className="modal-backdrop">
          <div role="dialog" aria-modal="true" className="modal-panel max-w-md p-5 space-y-4">
            <h3 className="text-sm font-bold text-primary flex items-center space-x-2"><CheckCircle2 className="w-4 h-4 text-success" /><span>确认在平台已真实发布</span></h3>
            <p className="text-xs text-muted">项目「{confirming.title}」已在 {PLATFORM_NAMES[confirming.platform]} 上线发布？确认后将真实计入今日 KPI。</p>
            <div>
              <label className="block text-xs font-medium text-secondary mb-1">线上发布链接 (可选)：</label>
              <input type="text" value={publishUrl} onChange={e => setPublishUrl(e.target.value)} placeholder="https://..." className={`${INPUT_CLS} tabular-nums`} />
            </div>
            <div className="flex justify-end space-x-2 pt-2">
              <button onClick={() => setConfirming(null)} className="px-3 py-1.5 rounded-lg text-xs text-muted hover:text-primary">取消</button>
              <button onClick={handleConfirmPublish} disabled={isConfirming} className="px-4 py-1.5 btn-primary disabled:opacity-50">{isConfirming ? '确认中...' : '确认已发布'}</button>
            </div>
          </div>
        </div>
      )}

      {/* Add Lead Modal */}
      {isAddLeadOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="新增商业线索与变现记录">
          <form onSubmit={handleCreateLead} className="modal-panel max-w-md p-5 space-y-3 text-xs">
            <h3 className="text-sm font-bold text-primary flex items-center space-x-2"><DollarSign className="w-4 h-4 text-secondary" /><span>新增商业线索与变现记录</span></h3>
            <label className="block"><span className="text-secondary block mb-1">合作类型</span>
              <select value={leadForm.type} onChange={e => setLeadForm(f => ({ ...f, type: e.target.value as LeadType }))} className={INPUT_CLS}>
                <option value="commercial_order">商单合作</option><option value="consulting">1v1 付费咨询</option>
                <option value="coaching">超级个体陪跑</option><option value="platform_incentive">平台创作分成</option>
              </select>
            </label>
            <label className="block"><span className="text-secondary block mb-1">标的名称 / 需求简介</span>
              <input type="text" required value={leadForm.title} onChange={e => setLeadForm(f => ({ ...f, title: e.target.value }))} placeholder="例如：AI工具测评植入商单" className={INPUT_CLS} />
            </label>
            <label className="block"><span className="text-secondary block mb-1">客户名称 / 平台方</span>
              <input type="text" required value={leadForm.client} onChange={e => setLeadForm(f => ({ ...f, client: e.target.value }))} placeholder="例如：某科技公司市场部" className={INPUT_CLS} />
            </label>
            <div>
              <span className="text-secondary block mb-1">预估/成交金额 (元)</span>
              <div className="flex items-center space-x-2">
                <input type="number" disabled={leadForm.amountUnknown} value={leadForm.amount} onChange={e => setLeadForm(f => ({ ...f, amount: e.target.value }))} placeholder="例如：3500" className={`${INPUT_CLS} disabled:opacity-40`} />
                <label className="flex items-center space-x-1 text-[11px] text-muted whitespace-nowrap cursor-pointer">
                  <input type="checkbox" checked={leadForm.amountUnknown} onChange={e => setLeadForm(f => ({ ...f, amountUnknown: e.target.checked }))} className="rounded border-strong" /><span>金额未知</span>
                </label>
              </div>
            </div>
            <label className="block"><span className="text-secondary block mb-1">来源平台</span>
              <select value={leadForm.platform} onChange={e => setLeadForm(f => ({ ...f, platform: e.target.value as PlatformType }))} className={INPUT_CLS}>
                {PLATFORMS.map(p => <option key={p} value={p}>{PLATFORM_NAMES[p]}</option>)}
              </select>
            </label>
            <div className="flex justify-end space-x-2 pt-2">
              <button type="button" onClick={() => setIsAddLeadOpen(false)} className="px-3 py-1.5 rounded-lg text-muted hover:text-primary">取消</button>
              <button type="submit" className="px-4 py-1.5 btn-primary">保存线索</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
