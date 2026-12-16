import { PageHeader } from './ui/PageHeader';
import React, { useState, useEffect } from 'react';
import { Flame, Sparkles, RefreshCw, Plus, Lightbulb, ArrowRight, TrendingUp, Layers, Search, ExternalLink } from 'lucide-react';
import { Topic, TopicStatus, TrendingItem } from '../types';
import { api } from '../api';

interface TopicRadarProps {
  topics: Topic[];
  onRefreshTopics: () => void;
  onGoToIdeas: (topicId: string) => void;
}

type TrendPlatform = 'douyin' | 'xiaohongshu' | 'tiktok' | 'weibo';
type FilterStatus = 'all' | 'to_do' | 'in_progress' | 'done' | 'deferred' | 'abandoned' | 'pending' | 'accepted' | 'generated';

const PLATFORMS: Array<[TrendPlatform, string]> = [['douyin', '抖音热搜'], ['xiaohongshu', '小红书'], ['tiktok', 'TikTok'], ['weibo', '微博热搜']];

const STATUS_TABS: Array<[FilterStatus, string]> = [
  ['all', '全部'],
  ['to_do', '待做'],
  ['in_progress', '制作中'],
  ['done', '已完成'],
  ['deferred', '已搁置'],
  ['abandoned', '已放弃'],
  ['pending', '待筛选'],
  ['accepted', '已入选'],
];

const STATUS_OPTIONS: Array<[TopicStatus, string]> = [
  ['to_do', '待做 (To-Do)'], ['in_progress', '制作中 (In Progress)'], ['done', '已完成 (Done·未发布)'],
  ['pending', '待筛选 (Pending)'], ['deferred', '已搁置 (Deferred)'], ['abandoned', '已放弃 (Abandoned)'],
  ['accepted', '已入选 (Accepted)'],
];

export const TopicRadar: React.FC<TopicRadarProps> = ({ topics, onRefreshTopics, onGoToIdeas }) => {
  const [platform, setPlatform] = useState<TrendPlatform>('douyin');
  const [trends, setTrends] = useState<TrendingItem[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [loadingTrends, setLoadingTrends] = useState(false);
  const [mining, setMining] = useState(false);
  const [radarSource, setRadarSource] = useState('cached_radar');
  const [filterStatus, setFilterStatus] = useState<FilterStatus>('all');
  const [search, setSearch] = useState('');
  const [addModal, setAddModal] = useState(false);
  const [custom, setCustom] = useState({ title: '', angle: '' });

  const loadTrends = async (plat = platform) => {
    setLoadingTrends(true);
    try {
      const res = await api.getTrends(plat);
      setTrends(res.data || []);
      setRadarSource(res.source);
      setSelected((res.data || []).slice(0, 3).map(t => t.keyword));
    } catch (err) { console.error(err); }
    finally { setLoadingTrends(false); }
  };

  useEffect(() => { loadTrends(platform); }, [platform]);

  const toggleTrend = (kw: string) => setSelected(p => (p.includes(kw) ? p.filter(k => k !== kw) : [...p, kw]));

  const handleMine = async () => {
    if (!selected.length) return alert('请先勾选至少一个热点！');
    setMining(true);
    try {
      await api.mineTopics(selected, 6);
      onRefreshTopics();
      setFilterStatus('pending');
    } catch (err: any) { alert(err.message || '选题生成失败，请检查 Gemini API 配置'); }
    finally { setMining(false); }
  };

  const handleAddCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!custom.title.trim()) return;
    try {
      await api.createTopic({ title: custom.title, angleHook: custom.angle || '独创视角与观点阐述', platform: 'custom', sourceHot: '手动原创录入', category: '原创灵感' });
      setCustom({ title: '', angle: '' });
      setAddModal(false);
      onRefreshTopics();
      setFilterStatus('accepted');
    } catch (err) { console.error(err); }
  };

  const handleStatus = async (topicId: string, status: TopicStatus) => {
    try { await api.updateTopic(topicId, { status }); onRefreshTopics(); }
    catch (err: any) { alert('更新选题状态失败: ' + err.message); }
  };

  const countByTab = (k: FilterStatus) =>
    k === 'all' ? topics.length : k === 'accepted' ? topics.filter(t => t.status === 'accepted' || t.status === 'outline_ready').length : topics.filter(t => t.status === k).length;

  const filtered = topics.filter(t => {
    if (filterStatus === 'accepted' && t.status !== 'accepted' && t.status !== 'outline_ready') return false;
    if (filterStatus !== 'all' && filterStatus !== 'accepted' && t.status !== filterStatus) return false;
    if (search) {
      const q = search.toLowerCase();
      return t.title.toLowerCase().includes(q) || t.angleHook.toLowerCase().includes(q) || t.sourceHot.toLowerCase().includes(q);
    }
    return true;
  });

  return (
    <div className="studio-page">
      <PageHeader eyebrow="选题研究 · TikHub × Gemini" title="全网热点雷达"
        description="抓取实时热榜，结合垂直赛道推导高点击选题，跟踪选题的完整流转状态。">
        <button onClick={() => setAddModal(true)} className="btn-primary">
          <Plus className="w-3.5 h-3.5" />自建原创选题
        </button>
      </PageHeader>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-5 p-5 panel space-y-3 h-fit">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="font-bold text-sm text-primary flex items-center gap-1.5"><TrendingUp className="w-4 h-4 text-secondary" />TikHub 热点雷达</span>
              <span className={`text-[11px] px-2 py-0.5 rounded-full border ${radarSource === 'live_tikhub' ? 'bg-success/10 text-success border-subtle' : 'platform-label'}`}>
                {radarSource === 'live_tikhub' ? 'TikHub API 直连' : '热点雷达源'}
              </span>
            </div>
            <button onClick={() => loadTrends(platform)} disabled={loadingTrends} className="p-1.5 rounded-lg text-muted hover:text-primary hover:bg-surface-hover"><RefreshCw className={`w-3.5 h-3.5 ${loadingTrends ? 'animate-spin' : ''}`} /></button>
          </div>

          <div className="grid grid-cols-4 gap-1 p-1 bg-surface-subtle rounded-xl border border-subtle">
            {PLATFORMS.map(([k, lbl]) => (
              <button key={k} onClick={() => setPlatform(k)} className={`py-1.5 text-xs font-medium rounded-lg ${platform === k ? 'segment-active' : 'text-muted hover:text-primary'}`}>{lbl}</button>
            ))}
          </div>

          <div className="flex items-center justify-between text-xs text-muted px-1">
            <span>已勾选 {selected.length} 个热搜</span>
            <div className="space-x-2">
              <button onClick={() => setSelected(trends.slice(0, 3).map(t => t.keyword))} className="hover:text-accent">前3</button><span>·</span>
              <button onClick={() => setSelected(trends.slice(0, 5).map(t => t.keyword))} className="hover:text-accent">前5</button><span>·</span>
              <button onClick={() => setSelected([])} className="hover:text-danger">清空</button>
            </div>
          </div>

          <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
            {loadingTrends ? <div className="empty-state">正在抓取最新趋势...</div> : !trends.length ? (
              <div className="py-10 px-4 text-center text-xs text-muted space-y-1">
                <p className="font-semibold text-secondary">{radarSource === 'tikhub_unconfigured' ? 'TikHub API 未配置凭据' : '暂无热点数据'}</p>
                <p className="text-[11px] text-muted">{radarSource === 'tikhub_unconfigured' ? '不伪造热搜。请在设置填写 Token 或自建原创选题。' : '请切换平台重试'}</p>
              </div>
            ) : trends.map((item, idx) => {
              const checked = selected.includes(item.keyword);
              return (
                <div key={item.id || idx} onClick={() => toggleTrend(item.keyword)} className={`p-2.5 rounded-xl border text-xs cursor-pointer flex items-start gap-2.5 ${checked ? 'bg-accent-soft border-accent' : 'bg-surface-subtle border-subtle hover:border-strong'}`}>
                  <input type="checkbox" checked={checked} onChange={() => {}} className="mt-0.5 rounded border-strong text-primary bg-surface" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-primary truncate">{idx + 1}. {item.keyword}</span>
                      <span className="text-[11px] tabular-nums text-warning bg-warning/10 px-1.5 rounded whitespace-nowrap">{item.hotScore}</span>
                    </div>
                    {item.desc && <p className="text-[11px] text-muted mt-0.5 line-clamp-1">{item.desc}</p>}
                  </div>
                </div>
              );
            })}
          </div>

          <button onClick={handleMine} disabled={mining || !selected.length} className="w-full py-2.5 px-4 disabled:opacity-50 btn-primary">
            <Sparkles className={`w-4 h-4 ${mining ? 'animate-spin' : ''}`} />
            {mining ? 'Gemini 正在推导爆款切入点...' : `基于选中的 ${selected.length} 个热搜一键推导选题`}
          </button>
        </div>

        <div className="lg:col-span-7 p-5 panel flex flex-col min-h-[540px] space-y-3">
          <div className="flex items-center justify-between">
            <span className="font-bold text-sm text-primary flex items-center gap-2"><Layers className="w-4 h-4 text-secondary" />我的选题漏斗库</span>
            <span className="text-xs text-muted">共 {topics.length} 个</span>
          </div>
          <div className="segments">
            {STATUS_TABS.map(([k, lbl]) => (
              <button key={k} onClick={() => setFilterStatus(k)} className={`px-2 py-1 rounded-lg font-medium flex items-center gap-1 ${filterStatus === k ? 'segment-active' : 'text-muted hover:text-primary'}`}>
                {lbl}<span className="text-[11px] bg-surface-hover px-1 rounded-full">{countByTab(k)}</span>
              </button>
            ))}
          </div>
          <p className="text-[11px] text-muted">* 选题「已完成 (done)」仅表示内容产出就绪，绝不自动计入公开发布 KPI。</p>
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-muted" />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="搜索选题标题、痛点或热搜词..." className="w-full pl-9 pr-4 py-2 bg-surface-subtle border border-strong rounded-lg text-xs text-primary" />
          </div>

          <div className="flex-1 space-y-2.5 overflow-y-auto max-h-[480px] pr-1">
            {!filtered.length ? (
              <div className="h-56 flex flex-col items-center justify-center text-center p-6 border border-dashed border-subtle rounded-xl">
                <Lightbulb className="w-8 h-8 text-muted mb-2" />
                <p className="text-xs text-muted font-medium">当前列表暂无选题</p>
              </div>
            ) : filtered.map(topic => (
              <div key={topic.id} className="p-3.5 rounded-xl bg-surface-subtle border border-subtle hover:border-strong space-y-2">
                <div className="flex items-center justify-between text-[11px]">
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded bg-surface-subtle text-secondary border border-subtle font-medium">{topic.category || '自媒体'}</span>
                    <span className="text-muted truncate max-w-[200px]">来源: {topic.sourceHot}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-warning tabular-nums font-bold flex items-center gap-0.5"><Flame className="w-3 h-3" />{topic.estimatedViralScore}</span>
                    {topic.status === 'generated' && <span className="px-2 py-0.5 rounded-full bg-success/10 text-success border border-subtle text-[11px]">已成稿</span>}
                  </div>
                </div>
                <h4 className="text-sm font-bold text-primary leading-snug">{topic.title}</h4>
                <div className="p-2.5 rounded-lg bg-surface border border-subtle text-xs space-y-0.5">
                  <div className="text-secondary"><span className="text-secondary font-semibold">破题切入：</span>{topic.angleHook}</div>
                  {topic.targetAudience && <div className="text-muted text-[11px]">受众：{topic.targetAudience}</div>}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-subtle">
                  <div className="flex items-center gap-2">
                    <select value={topic.status} onChange={e => handleStatus(topic.id, e.target.value as TopicStatus)} className="px-2 py-1 rounded bg-surface-subtle border border-strong text-primary text-[11px] font-medium">
                      {STATUS_OPTIONS.map(([v, lbl]) => <option key={v} value={v}>{lbl}</option>)}
                    </select>
                    {topic.projectId && (
                      <button onClick={() => onGoToIdeas(topic.id)} title={`关联项目: ${topic.projectId}`} className="text-[11px] text-accent hover:underline flex items-center gap-1 border border-subtle px-2 py-1 rounded bg-surface-subtle">
                        母项目<ExternalLink className="w-2.5 h-2.5" />
                      </button>
                    )}
                  </div>
                  <button onClick={() => onGoToIdeas(topic.id)} className="px-3 py-1 btn-primary">
                    {topic.outlines ? '查看思路大纲' : '生成行文思路'}<ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {addModal && (
        <div className="modal-backdrop">
          <div role="dialog" aria-modal="true" className="modal-panel max-w-md p-6 space-y-4">
            <h3 className="text-base font-bold text-primary flex items-center gap-2"><Plus className="w-4 h-4 text-secondary" />录入自建原创选题</h3>
            <form onSubmit={handleAddCustom} className="space-y-3">
              <input required value={custom.title} onChange={e => setCustom({ ...custom, title: e.target.value })} placeholder="选题标题 / 灵感金句 *" className="w-full px-3.5 py-2.5 bg-surface-subtle border border-strong rounded-lg text-xs text-primary" />
              <textarea rows={3} value={custom.angle} onChange={e => setCustom({ ...custom, angle: e.target.value })} placeholder="破题切入点 / 核心观点 (选填)" className="w-full px-3.5 py-2 bg-surface-subtle border border-strong rounded-lg text-xs text-primary" />
              <div className="flex justify-end gap-3 pt-1">
                <button type="button" onClick={() => setAddModal(false)} className="px-4 py-2 rounded-xl text-xs text-muted hover:text-primary">取消</button>
                <button type="submit" className="px-5 py-2 btn-primary">确认加入选题库</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
