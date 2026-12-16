import React from 'react';
import { Search, Calendar, Layers, Compass, PenTool, Settings, Moon, Sun, FileText, ChevronRight, Zap, DollarSign, Inbox, Feather, Menu, X, Send, Plus, Smartphone, Flame } from 'lucide-react';
import type { PlatformType } from '../types';

interface SidebarProps {
  activeTab: string;
  activeProjectPlatform?: PlatformType;
  onTabChange: (tab: string, platform?: string) => void;
  onOpenSettings: () => void;
  onOpenSearch: () => void;
  onOpenQuickCapture: () => void;
  isDarkMode: boolean;
  onToggleTheme: () => void;
  counts?: {
    todayDeficit?: number; projectsCount?: number; sourcesCount?: number; leadsCount?: number;
    receiptsCount?: number; pendingHandoffCount?: number; benchmarksCount?: number; readyCount?: number;
    platformCounts?: Record<string, { ready: number; published: number }>;
  };
}

const SUB_PLATFORMS: Array<[PlatformType, string]> = [
  ['xiaohongshu', '小红书'], ['gzh', '公众号'], ['douyin', '抖音'], ['channels', '视频号'],
];

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab, activeProjectPlatform, onTabChange, onOpenSettings,
  onOpenSearch, onOpenQuickCapture, isDarkMode, onToggleTheme, counts,
}) => {
  const [expanded, setExpanded] = React.useState(false);
  const navigate = (tab: string, platform?: PlatformType) => {
    onTabChange(tab, platform);
    setExpanded(false);
  };
  const xCounts = counts?.platformCounts?.x;
  const deficitText = counts?.todayDeficit != null ? (counts.todayDeficit > 0 ? `缺 ${counts.todayDeficit}` : '达标') : '冲刺';
  const item = (tab: string, icon: React.ReactNode, label: string, count?: React.ReactNode, aliases: string[] = []) => (
    <button type="button" onClick={() => navigate(tab)} className="studio-nav"
      aria-current={activeTab === tab || aliases.includes(activeTab) ? 'page' : undefined}>
      {icon}{label}
      {count != null && <span className="nav-count">{count}</span>}
    </button>
  );

  return (
    <aside className="sticky top-0 z-30 flex max-h-dvh shrink-0 flex-col border-b border-subtle bg-sidebar md:h-dvh md:w-60 md:border-b-0 md:border-r">
      <div className="flex items-center gap-2.5 px-5 py-4 md:pt-6">
        <Feather className="h-6 w-6 shrink-0 text-accent" />
        <div>
          <div className="text-sm font-bold">passenger 的工作台</div>
          <button onClick={() => navigate('persona')} className="mt-1 flex items-center text-[11px] text-muted hover:text-primary">
            我是谁 · 找到谁 · 卖什么<ChevronRight className="h-3 w-3" />
          </button>
        </div>
        <button className="nav-tool ml-auto md:hidden" aria-label="切换导航" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? <X size={18} /> : <Menu size={18} />}
        </button>
      </div>
      <div className={`${expanded ? 'flex' : 'hidden'} min-h-0 flex-1 flex-col md:flex`}>
        <div className="flex-1 space-y-5 overflow-y-auto px-3 pb-5">
          <div className="space-y-1">
            <button onClick={onOpenSearch} className="studio-nav border border-subtle bg-surface text-xs">
              <Search />搜索项目、推文与选题<kbd className="nav-key">⌘K</kbd>
            </button>
            <button onClick={onOpenQuickCapture} className="studio-nav text-xs">
              <Plus className="text-accent" />闪念灵感与链接速记<kbd className="nav-key">⌘J</kbd>
            </button>
          </div>
          <nav aria-label="日常创作" className="space-y-0.5">
            <h2 className="nav-group">日常创作</h2>
            {item('briefing', <Flame />, '今日热点早报', '07:30 精选')}
            {item('factory', <Zap />, '100x 自治工厂', '复利 Skill')}
            {item('today', <Calendar />, '今天 · 进度与排期', deficitText, ['kpi', 'schedule'])}
            {item('twitter', <span className="w-4 text-center">𝕏</span>, '推特主战场',
              xCounts?.ready ? `${xCounts.ready} 待发` : xCounts?.published ? `${xCounts.published} 已发` : '15-20/天')}
            {item('projects', <Layers />, '项目与多平台工坊', counts?.projectsCount ?? 0)}
            <div className="ml-[18px] border-l border-strong pl-2">
              {SUB_PLATFORMS.map(([key, label]) => {
                const stat = counts?.platformCounts?.[key];
                const selected = activeTab === 'projects' && activeProjectPlatform === key;
                return (
                  <button key={key} onClick={() => navigate('projects', key)} aria-pressed={selected}
                    className={`flex w-full items-center justify-between rounded-md px-2.5 py-1 text-xs hover:bg-surface-hover ${selected ? 'font-semibold text-accent' : 'text-muted'}`}>
                    {label}
                    <span className="text-[11px]">{stat?.ready ? `${stat.ready} 待发` : stat?.published ? `${stat.published} 已发` : null}</span>
                  </button>
                );
              })}
            </div>
            {item('maitian', <Send />, '麦田多平台分发', '6 平台')}
            {item('mobile', <Smartphone />, '手机数据台', '5 平台同步')}
          </nav>
          <nav aria-label="输入与精修" className="space-y-0.5">
            <h2 className="nav-group">输入与精修</h2>
            {item('sources', <FileText />, '原文素材与拆解', counts?.sourcesCount ?? 0)}
            {item('benchmarks', <Compass />, '对标与爆款雷达', counts?.benchmarksCount ?? 0, ['radar', 'ideas'])}
            {item('studio', <PenTool />, '单篇精修与矩阵包', counts?.readyCount ? `${counts.readyCount} 待发` : null, ['matrix'])}
          </nav>
          <nav aria-label="商业与系统" className="space-y-0.5">
            <h2 className="nav-group">商业与系统</h2>
            {item('leads', <DollarSign />, '商业收益线索', counts?.leadsCount ?? 0)}
            {item('receipts', <Inbox />, '任务与捕获回执', counts?.pendingHandoffCount ? `${counts.pendingHandoffCount} 待导` : counts?.receiptsCount ?? 0)}
          </nav>
        </div>
        <div className="flex items-center gap-1 border-t border-subtle px-3 py-3">
          <button onClick={() => navigate('persona')} aria-current={activeTab === 'persona' ? 'page' : undefined} className="studio-nav flex-1">
            <span className="grid h-6 w-6 place-items-center rounded-full bg-accent-soft text-xs text-accent">A</span>
            Anna <span className="text-[11px] text-muted">人设声线</span>
          </button>
          <button onClick={onToggleTheme} title={isDarkMode ? '切换浅色画布' : '切换深色画布'} className="nav-tool">
            {isDarkMode ? <Sun size={16} /> : <Moon size={16} />}
          </button>
          <button onClick={onOpenSettings} title="核心参数与备份设置" className="nav-tool"><Settings size={16} /></button>
        </div>
      </div>
    </aside>
  );
};
