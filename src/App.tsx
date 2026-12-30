import React, { useState, useEffect, useLayoutEffect, Suspense, lazy } from 'react';
import { Sidebar } from './components/Sidebar';
import { CommandPalette } from './components/CommandPalette';
import { SettingsModal } from './components/SettingsModal';
import { QuickCaptureModal } from './components/QuickCaptureModal';
import { ToastProvider } from './components/ToastProvider';
import { KpiDashboard } from './components/KpiDashboard';
import { TwitterStudio } from './components/TwitterStudio';
import { ProjectStudio } from './components/ProjectStudio';
import type {
  Topic, PersonaProfile, Settings, PublicSettings, Post, BenchmarkAccount,
  ContentProject, ArticleSource, LeadRecord, PublishRecord, PlatformType,
} from './types';
import { api } from './api';

type TabKey = 'briefing' | 'factory' | 'today' | 'twitter' | 'projects' | 'maitian' | 'mobile' | 'sources' | 'leads' | 'receipts' | 'benchmarks' | 'radar' | 'ideas' | 'studio' | 'matrix' | 'persona' | 'kpi' | 'schedule';
type MatrixPlatform = 'wechatArticle' | 'wechatChannels' | 'douyin' | 'xiaohongshu' | 'twitter' | 'covers';

const lazyNamed = <T extends React.ComponentType<any>>(loader: () => Promise<Record<string, T>>, name: string) =>
  lazy(() => loader().then(m => ({ default: m[name] })));

const BenchmarkStudio = lazyNamed(() => import('./components/BenchmarkStudio'), 'BenchmarkStudio');
const TopicRadar = lazyNamed(() => import('./components/TopicRadar'), 'TopicRadar');
const IdeaStudio = lazyNamed(() => import('./components/IdeaStudio'), 'IdeaStudio');
const PersonaManager = lazyNamed(() => import('./components/PersonaManager'), 'PersonaManager');
const PostStudio = lazyNamed(() => import('./components/PostStudio'), 'PostStudio');
const MatrixStudio = lazyNamed(() => import('./components/MatrixStudio'), 'MatrixStudio');
const SourceStudio = lazyNamed(() => import('./components/SourceStudio'), 'SourceStudio');
const LeadStudio = lazyNamed(() => import('./components/LeadStudio'), 'LeadStudio');
const ReceiptStudio = lazyNamed(() => import('./components/ReceiptStudio'), 'ReceiptStudio');
const MaitianStudio = lazyNamed(() => import('./components/MaitianStudio'), 'MaitianStudio');
const MobileSyncPanel = lazyNamed(() => import('./components/MobileSyncPanel'), 'MobileSyncPanel');
const DailyBriefingPanel = lazyNamed(() => import('./components/DailyBriefingPanel'), 'DailyBriefingPanel');
const FactoryCockpit = lazyNamed(() => import('./components/FactoryCockpit'), 'FactoryCockpit');

const SubNav: React.FC<{ active: string; activeBg: string; items: Array<[TabKey, string]>; onSelect: (k: TabKey) => void }> = ({ active, activeBg, items, onSelect }) => (
  <div className="segments">
    {items.map(([k, label]) => (
      <button key={k} onClick={() => onSelect(k)} aria-pressed={active === k} className={active === k ? `segment ${activeBg}` : 'segment'}>
        {label}
      </button>
    ))}
  </div>
);

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<TabKey>(() => window.location.hash === '#maitian' ? 'maitian' : 'today');
  const [projectInitialPlatform, setProjectInitialPlatform] = useState<PlatformType>('x');
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [matrixInitialPlatform, setMatrixInitialPlatform] = useState<MatrixPlatform>('wechatArticle');

  const [benchmarks, setBenchmarks] = useState<BenchmarkAccount[]>([]);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [posts, setPosts] = useState<Post[]>([]);
  const [projects, setProjects] = useState<ContentProject[]>([]);
  const [sources, setSources] = useState<ArticleSource[]>([]);
  const [leads, setLeads] = useState<LeadRecord[]>([]);
  const [publishRecords, setPublishRecords] = useState<PublishRecord[]>([]);
  const [receiptsCount, setReceiptsCount] = useState(0);
  const [pendingHandoffCount, setPendingHandoffCount] = useState(0);
  const [persona, setPersona] = useState<PersonaProfile | null>(null);
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [kpiStats, setKpiStats] = useState<any>(null);

  const [activeTopicId, setActiveTopicId] = useState<string | null>(null);
  const [activePostForMatrix, setActivePostForMatrix] = useState<Post | null>(null);
  const [modals, setModals] = useState({ settings: false, search: false, capture: false });
  const [isLoading, setIsLoading] = useState(true);
  const [isDarkMode, setIsDarkMode] = useState(() => {
    try { const s = window.localStorage.getItem('workbench_dark_mode'); return s !== null ? s === 'true' : true; } catch { return true; }
  });

  const toggleModal = (key: keyof typeof modals, val?: boolean) =>
    setModals(m => ({ ...m, [key]: val ?? !m[key] }));

  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', isDarkMode);
    document.documentElement.style.colorScheme = isDarkMode ? 'dark' : 'light';
  }, [isDarkMode]);

  const handleToggleTheme = () => setIsDarkMode(prev => {
    const next = !prev;
    try { window.localStorage.setItem('workbench_dark_mode', String(next)); } catch {}
    return next;
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const k = e.key.toLowerCase();
      if (k === 'k') { e.preventDefault(); toggleModal('search'); }
      else if (k === 'j') { e.preventDefault(); toggleModal('capture'); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const boot = await api.getBootstrap();
        setSettings(boot.settings); setKpiStats(boot.kpi); setPublishRecords(boot.publishRecords || []);
        setProjects(boot.projects || []); setTopics(boot.topics || []); setBenchmarks(boot.benchmarks || []);
        setSources(boot.sources || []); setLeads(boot.leads || []); setPersona(boot.persona || null);
        setPosts(boot.posts || []); setReceiptsCount(boot.receiptsCount || 0); setPendingHandoffCount(boot.pendingHandoffCount || 0);
      } catch {
        try {
          const [b, t, p, s, k, po, pr, so, l, r] = await Promise.all([
            api.getBenchmarks().catch(() => []), api.getTopics().catch(() => []), api.getPersona().catch(() => null),
            api.getSettings().catch(() => null), api.getKpiStats().catch(() => ({ today: null, history: [] })),
            api.getPosts().catch(() => []), api.getProjects().catch(() => []), api.getSources().catch(() => []),
            api.getLeads().catch(() => []), api.getReceipts().catch(() => []),
          ]);
          setBenchmarks(b); setTopics(t); setPersona(p); setSettings(s); setKpiStats(k.today);
          setPosts(po); setProjects(pr); setSources(so); setLeads(l); setReceiptsCount(Array.isArray(r) ? r.length : 0);
        } catch (err) { console.error('Failed to load initial data:', err); }
      } finally { setIsLoading(false); }
    })();
  }, []);

  const refreshBenchmarks = async () => setBenchmarks(await api.getBenchmarks());
  const refreshTopics = async () => setTopics(await api.getTopics());
  const refreshLeads = async () => { try { setLeads(await api.getLeads()); } catch {} };
  const refreshPersona = async () => setPersona(await api.getPersona());
  const refreshKpi = async () => {
    try {
      const [k, projs, recs, tList] = await Promise.all([api.getPublishDashboard(), api.getProjects(), api.getPublishRecords(), api.getTopics()]);
      setKpiStats(k); setProjects(projs); setPublishRecords(recs); setTopics(tList);
    } catch {}
  };

  const handleSaveSettings = async (s: Partial<Settings>) => { setSettings(await api.updateSettings(s)); refreshKpi(); };
  useEffect(() => {
    const jump = () => { if (window.location.hash === '#maitian') { setSelectedProjectId(null); setActiveTab('maitian'); } };
    window.addEventListener('hashchange', jump);
    return () => window.removeEventListener('hashchange', jump);
  }, []);
  useEffect(() => {
    if (activeTab === 'maitian' && location.hash !== '#maitian') history.replaceState(null, '', '#maitian');
    if (activeTab !== 'maitian' && location.hash === '#maitian') history.replaceState(null, '', location.pathname + location.search);
  }, [activeTab]);

  const handleTabChange = (tab: string, platform?: string) => {
    if (tab === 'maitian') setSelectedProjectId(null);
    if (tab === 'projects' && platform) setProjectInitialPlatform(platform as PlatformType);
    else if (tab === 'matrix' && platform) setMatrixInitialPlatform(platform as MatrixPlatform);
    setActiveTab(tab as TabKey);
  };
  const openProject = (pid: string, tab: TabKey = 'projects') => { setSelectedProjectId(pid); setActiveTab(tab); };
  const openTopic = (tid: string, tab: TabKey = 'ideas') => { setActiveTopicId(tid); setActiveTab(tab); };

  const handleGoToMatrixWithPost = (data: { title: string; content: string }) => {
    const now = new Date().toISOString();
    setActivePostForMatrix({
      id: `custom-${Date.now()}`, title: data.title, candidateTitles: [data.title], content: data.content,
      tags: [], wordCount: data.content.length, status: 'completed', createdAt: now, updatedAt: now, dateKey: now.split('T')[0],
    });
    setActiveTab('matrix');
  };

  const platformCounts: Record<string, { ready: number; published: number }> = {
    x: { ready: 0, published: 0 }, xiaohongshu: { ready: 0, published: 0 },
    gzh: { ready: 0, published: 0 }, douyin: { ready: 0, published: 0 }, channels: { ready: 0, published: 0 },
  };
  let readyTotal = 0;
  (projects || []).forEach(p => (p?.variants || []).forEach(v => {
    if (!v || !platformCounts[v.platform]) return;
    if (v.status === 'ready') { platformCounts[v.platform].ready++; readyTotal++; }
    else if (v.status === 'published') platformCounts[v.platform].published++;
  }));

  const todayDeficit = kpiStats?.remainingToTarget ?? (kpiStats?.target ? Math.max(0, kpiStats.target - (kpiStats.publishedCount || 0)) : settings?.dailyKpiTarget || 20);
  const spinner = <div className="h-64 flex items-center justify-center"><div className="w-6 h-6 border-2 border-accent border-t-transparent rounded-full animate-spin" /></div>;

  return (
    <ToastProvider>
      <div className="min-h-screen bg-canvas text-primary md:flex">
        <Sidebar
          activeTab={activeTab} activeProjectPlatform={projectInitialPlatform} onTabChange={handleTabChange}
          onOpenSettings={() => toggleModal('settings', true)} onOpenSearch={() => toggleModal('search', true)}
          onOpenQuickCapture={() => toggleModal('capture', true)} isDarkMode={isDarkMode} onToggleTheme={handleToggleTheme}
          counts={{ todayDeficit, projectsCount: projects.length, sourcesCount: sources.length, leadsCount: leads.length, receiptsCount, pendingHandoffCount, benchmarksCount: benchmarks.length, readyCount: readyTotal, platformCounts }}
        />

        <div className="flex-1 flex flex-col min-w-0 min-h-screen overflow-x-clip">
          <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 lg:py-8">
            {isLoading ? (
              <div className="h-96 flex flex-col items-center justify-center space-y-3">
                <div className="w-8 h-8 border-2 border-accent border-t-transparent rounded-full animate-spin" />
                <p className="text-xs text-muted">正在启动 passenger 的工作台...</p>
              </div>
            ) : (
              <Suspense fallback={spinner}>
                {activeTab === 'briefing' && (
                  <DailyBriefingPanel onOpenProject={pid => openProject(pid)} onRefreshProjects={refreshKpi} />
                )}
                {activeTab === 'factory' && (
                  <FactoryCockpit projects={projects} onRefreshProjects={refreshKpi} onOpenInMaitian={pid => openProject(pid, 'maitian')} onOpenProject={pid => openProject(pid)} />
                )}
                {['today', 'kpi', 'schedule'].includes(activeTab) && (
                  <KpiDashboard kpiStats={kpiStats} onRefreshKpi={refreshKpi} onEditPost={tid => { if (tid) setActiveTopicId(tid); setActiveTab('studio'); }} initialProjects={projects} initialLeads={leads} initialPublishRecords={publishRecords} onNavigateTab={handleTabChange} onSelectProject={pid => openProject(pid)} />
                )}
                {activeTab === 'twitter' && <TwitterStudio onRefreshKpi={refreshKpi} onGoToProjects={() => setActiveTab('projects')} initialProjects={projects} />}
                {activeTab === 'projects' && <ProjectStudio onRefreshKpi={refreshKpi} initialProjectId={selectedProjectId} initialPlatform={projectInitialPlatform} initialProjects={projects} onOpenInMaitian={pid => openProject(pid, 'maitian')} />}
                {activeTab === 'maitian' && <MaitianStudio projects={projects} initialProjectId={selectedProjectId} onRefreshProjects={() => { refreshKpi(); refreshBenchmarks(); }} onJumpToProject={pid => openProject(pid)} />}
                {activeTab === 'mobile' && <MobileSyncPanel />}
                {activeTab === 'sources' && (
                  <SourceStudio
                    onGoToTopic={tid => openTopic(tid)}
                    onRefreshProjects={refreshKpi}
                    onOpenProject={pid => openProject(pid)}
                    onOpenInMaitian={pid => openProject(pid, 'maitian')}
                  />
                )}
                {activeTab === 'leads' && <LeadStudio leads={leads} projects={projects} onRefreshLeads={refreshLeads} />}
                {activeTab === 'receipts' && <ReceiptStudio />}

                {['benchmarks', 'radar', 'ideas'].includes(activeTab) && (
                  <div className="space-y-4">
                    <SubNav active={activeTab} activeBg="segment-active" onSelect={setActiveTab} items={[['benchmarks', `老师与对标账号 (${benchmarks.length})`], ['radar', `全网爆款雷达 (${topics.length})`], ['ideas', '破题大纲构思']]} />
                    {activeTab === 'benchmarks' && <BenchmarkStudio accounts={benchmarks} onRefreshAccounts={refreshBenchmarks} onNavigateTab={tab => setActiveTab(tab as TabKey)} onOpenDeconstructModal={() => setActiveTab('ideas')} />}
                    {activeTab === 'radar' && <TopicRadar topics={topics} onRefreshTopics={refreshTopics} onGoToIdeas={tid => openTopic(tid)} />}
                    {activeTab === 'ideas' && <IdeaStudio topics={topics} activeTopicId={activeTopicId} setActiveTopicId={setActiveTopicId} onRefreshTopics={refreshTopics} onGoToStudioWithTopic={tid => openTopic(tid, 'studio')} persona={persona} />}
                  </div>
                )}

                {['studio', 'matrix'].includes(activeTab) && (
                  <div className="space-y-4">
                    <SubNav active={activeTab} activeBg="segment-active" onSelect={setActiveTab} items={[['studio', '单篇声线精修工坊'], ['matrix', '全矩阵分发包 (一鱼多吃)']]} />
                    {activeTab === 'studio' ? (
                      <PostStudio topics={topics} activeTopicId={activeTopicId} onRefreshTopics={refreshTopics} onRefreshKpi={refreshKpi} persona={persona} kpiStats={kpiStats} onGoToMatrix={handleGoToMatrixWithPost} />
                    ) : (
                      <MatrixStudio posts={posts} activePost={activePostForMatrix} persona={persona} initialPlatform={matrixInitialPlatform} />
                    )}
                  </div>
                )}

                {activeTab === 'persona' && <PersonaManager persona={persona} onRefreshPersona={refreshPersona} />}
              </Suspense>
            )}
          </main>
        </div>

        <CommandPalette isOpen={modals.search} onClose={() => toggleModal('search', false)} onNavigate={handleTabChange} onSelectProject={pid => openProject(pid)} onSelectTopic={tid => openTopic(tid)} onOpenQuickCapture={() => toggleModal('capture', true)} accounts={benchmarks} projects={projects} topics={topics} />
        <QuickCaptureModal isOpen={modals.capture} onClose={() => toggleModal('capture', false)} onCaptured={refreshKpi} onJumpToProject={pid => openProject(pid)} onJumpToTwitter={() => setActiveTab('twitter')} />
        <SettingsModal isOpen={modals.settings} onClose={() => toggleModal('settings', false)} settings={settings} onSave={handleSaveSettings} />
      </div>
    </ToastProvider>
  );
};

export default App;
