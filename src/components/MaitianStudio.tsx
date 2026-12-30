import { PageHeader } from './ui/PageHeader';
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { defaultVideoChannels, type MaitianAction, channels, domestic, names, platformDraft, videoRequired, matchesProjectExport, type Channel, type AutoFillJobSnapshot } from '../maitian';
import { isIllustrated } from '../maitianArticle';
import { MaitianProgress, MaitianReceipts } from './MaitianProgress';
import { MaitianPreview } from './MaitianPreview';
import { Sparkles, Send, Copy, Check, CheckCircle2, AlertTriangle, AlertCircle, Info, Clock, Layers, RefreshCw, ExternalLink, ChevronDown, ChevronUp, FileText, Hash, Calendar, ArrowUpRight, TrendingUp, Eye, Video, Image as ImageIcon, Zap, Target, Search, Trash2 } from 'lucide-react';
import type {
  ContentProject, PlatformType, MaitianPlatformId, MaitianRuntimeStatus, MaitianLoginStatesResponse,
  MaitianBundleSummary, MaitianOpenPublishResult, MaitianAnalyticsPayload, MaitianPostMetricEntry,
} from '../types';
import { api, checkedTexts, localJson as maitianReq } from '../api';
import { useToast } from './ToastProvider';

export interface MaitianStudioProps {
  projects: ContentProject[]; initialProjectId?: string | null;
  onRefreshProjects?: () => void; onJumpToProject?: (projectId: string) => void;
}
interface SinglePostRes {
  success: boolean; cdpRunning: boolean; platform: string | null; loginRequired?: boolean; loginUrl?: string;
  metric: MaitianPostMetricEntry | null; postMetrics?: MaitianPostMetricEntry[]; updatedAt?: string | null; error?: string;
}
const usual = channels.filter(id => id !== 'youtube');
function savedPlatforms(): Channel[] {
  try {
    const saved = JSON.parse(localStorage.getItem('workbench.maitian.targets') || 'null');
    if (Array.isArray(saved)) return channels.filter(id => saved.includes(id));
  } catch {}
  return usual;
}
type MaitianProxyMode = 'bypass_domestic' | 'custom_domestic_proxy' | 'system_default';
interface MaitianProxyConfig { mode: MaitianProxyMode; domesticProxy: string; updatedAt?: string; }
interface MaitianExitIpProbe { ok: boolean; ip: string; location: string; isChina: boolean; source?: string; error?: string; }
interface MaitianExitIpCheckResult {
  cdpRunning: boolean; checkedAt?: string; proxyConfig: MaitianProxyConfig;
  domestic: MaitianExitIpProbe | null; global: MaitianExitIpProbe | null;
  verdict: 'ok_split' | 'tun_captured' | 'global_blocked' | 'not_running' | 'unknown';
  summary: string;
}
interface PlatformMeta { id: MaitianPlatformId | 'gzh'; label: string; shortLabel: string; region: 'domestic' | 'global'; accent: string }

const PLATFORMS: Array<PlatformMeta & { id: MaitianPlatformId }> = [
  { id: 'bilibili', label: 'B站 (Bilibili)', shortLabel: 'B站', region: 'domestic', accent: 'platform-label' },
  { id: 'xhs', label: '小红书', shortLabel: '小红书', region: 'domestic', accent: 'platform-label' },
  { id: 'douyin', label: '抖音', shortLabel: '抖音', region: 'domestic', accent: 'platform-label' },
  { id: 'channels', label: '微信视频号', shortLabel: '视频号', region: 'domestic', accent: 'platform-label' },
  { id: 'youtube', label: 'YouTube', shortLabel: 'YouTube', region: 'global', accent: 'platform-label' },
  { id: 'x', label: 'X (Twitter)', shortLabel: 'X', region: 'global', accent: 'platform-label' },
];
const GZH_META: PlatformMeta = { id: 'gzh', label: '微信公众号', shortLabel: '公众号', region: 'domestic', accent: 'platform-label' };
const WB_NAMES: Record<PlatformType, string> = { x: 'X / Twitter', xiaohongshu: '小红书', gzh: '公众号', douyin: '抖音', channels: '视频号' };
const DEF_EXT = '~/Downloads/个人内容工作台/extensions/maitian-publisher';
const DEF_OBS = '/Applications/个人数据库';
const DEF_POSTS = '~/Downloads/个人内容工作台/posts';

const normPlat = (k: string) => { const r = (k || '').toLowerCase(); return r === 'wechat' || r === 'mp' || r === 'gzh' ? 'gzh' : r === 'xiaohongshu' ? 'xhs' : r === 'twitter' ? 'x' : r; };
const getPlatMeta = (k: string): PlatformMeta | undefined => { const n = normPlat(k); return n === 'gzh' ? GZH_META : PLATFORMS.find(p => p.id === n); };
const fmtIso = (v: string) => {
  const s = v.trim();
  if (!s) return undefined;
  if (/[+-]\d{2}:\d{2}$|Z$/i.test(s)) return s;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) return `${s}:00+08:00`;
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(s) ? `${s}+08:00` : s;
};
const fmtTime = (iso?: string | null) => {
  if (!iso) return '尚未更新';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
};
const fmtNum = (v: number | null | undefined) => (v == null || Number.isNaN(v) ? '--' : v >= 10000 ? `${(v / 10000).toFixed(1)}w` : v.toLocaleString('zh-CN'));
const detectUrlPlat = (u: string) => {
  const s = u.trim();
  if (!s) return null;
  const rules: Array<[RegExp, string]> = [[/mp\.weixin\.qq\.com/i, '公众号'], [/xiaohongshu\.com|rednote\.com|xhslink\.com/i, '小红书'], [/bilibili\.com|b23\.tv/i, 'B站'], [/douyin\.com|iesdouyin\.com/i, '抖音'], [/channels\.weixin\.qq\.com/i, '视频号'], [/youtu\.be|youtube\.com/i, 'YouTube'], [/(?:x|twitter)\.com\/[^/]+\/status\/\d+/i, 'X']];
  return rules.find(([re]) => re.test(s))?.[1] || null;
};

function normBundle(raw: any): MaitianBundleSummary {
  const pj = raw?.publishJson;
  const coversCopied = Array.isArray(raw?.coversCopied) ? raw.coversCopied : Array.isArray(raw?.covers) ? raw.covers : pj?.covers ? Object.values(pj.covers).filter((v): v is string => typeof v === 'string' && Boolean(v)) : [];
  const platforms = Array.isArray(raw?.platforms) ? raw.platforms : pj?.platforms ? Object.keys(pj.platforms).filter(k => !pj.platforms[k]?.skip) : [];
  const rv = raw?.validation || {};
  const errors = Array.isArray(rv.errors) ? rv.errors : Array.isArray(raw?.errors) ? raw.errors : [];
  const warnings = Array.isArray(rv.warnings) ? rv.warnings : Array.isArray(raw?.warnings) ? raw.warnings : [];
  return {
    projectId: String(raw?.projectId || raw?.id || pj?.id || ''),
    projectTitle: String(raw?.projectTitle || raw?.name || raw?.title || pj?.name || raw?.projectId || '未命名工程包'),
    bundleDir: String(raw?.bundleDir || raw?.dir || raw?.path || ''), publishJson: pj,
    hasVideo: Boolean(raw?.hasVideo ?? raw?.videoExists ?? raw?.videoReady), coversCopied, platforms,
    schedule: raw?.schedule ?? pj?.schedule, episode: typeof raw?.episode === 'number' ? raw.episode : pj?.episode,
    validation: { valid: typeof rv.valid === 'boolean' ? rv.valid : typeof raw?.valid === 'boolean' ? raw.valid : errors.length === 0, errors, warnings },
    updatedAt: raw?.updatedAt || raw?.mtime,
  };
}

export const MaitianStudio: React.FC<MaitianStudioProps> = ({ projects, initialProjectId, onRefreshProjects, onJumpToProject }) => {
  const { showToast } = useToast();
  const [fallbackProjects, setFallbackProjects] = useState<ContentProject[]>([]);
  const safeProjects = useMemo(() => (projects?.length ? projects : fallbackProjects), [projects, fallbackProjects]);
  const [activeTab, setActiveTab] = useState<'all' | 'compile' | 'bundles' | 'analytics'>('compile');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [status, setStatus] = useState<MaitianRuntimeStatus | null>(null);
  const [loading, setLoading] = useState({ status: true, bundles: true, analytics: true });
  const [launching, setLaunching] = useState<'none' | 'chrome' | 'login'>('none');
  const [checkingLogins, setCheckingLogins] = useState(false);
  const [loginCheck, setLoginCheck] = useState<MaitianLoginStatesResponse | null>(null);
  const [proxyCfg, setProxyCfg] = useState<MaitianProxyConfig>({ mode: 'bypass_domestic', domesticProxy: '' });
  const [savingProxy, setSavingProxy] = useState(false);
  const [checkingIp, setCheckingIp] = useState(false);
  const [ipCheck, setIpCheck] = useState<MaitianExitIpCheckResult | null>(null);

  const [choice, setChoice] = useState(initialProjectId ? 'p:' + initialProjectId : '');
  const [filter, setFilter] = useState('');
  const [codeSync,setCodeSync]=useState<{operation:string;message?:string}>();
  useEffect(()=>{
    let mounted=true;
    // This request is independent of login, uploading and creator sites.
    maitianReq<{operation:string;message?:string}>('/api/maitian/repository/sync','POST',{})
      .then(res=>{if(mounted)setCodeSync(res);})
      .catch(()=>{if(mounted)setCodeSync({operation:'offline',message:'暂时未能核对 GitHub，分发不受影响。'});});
    return ()=>{mounted=false;};
  },[]);
  const [compiledKey, setCompiledKey] = useState('');
  const [preview, setPreview] = useState(false);
  const scrollToDetails = (target: string) => {
    requestAnimationFrame(() => {
      const region = document.querySelector('[aria-label="' + target + '"]');
      if (region && region.getBoundingClientRect().top > window.innerHeight * 0.66) {
        region.scrollIntoView({ block: 'start', behavior: 'instant' });
      }
    });
  };
  const [aiVideo, setAiVideo] = useState(false);
  const [writing,setWriting]=useState(false);
  const [includeArticle,setIncludeArticle]=useState(false);
  const [includeX, setIncludeX] = useState(false);
  useEffect(()=>{setAiVideo(false);setIncludeX(false);},[choice]);
  const [checkNetwork, setCheckNetwork] = useState(true);
  const [problem, setProblem] = useState('');
  const [pollFailed, setPollFailed] = useState(false);
  const lock = useRef(false);
  const poll = useRef(0);
  const [cfg, setCfg] = useState({ schedule: '', episode: '', tags: '' });
  const [preferred, setPreferred] = useState<Channel[]>(savedPlatforms);
  const [exporting, setExporting] = useState(false);
  const [blockedExport, setBlockedExport] = useState('');
  const [latestExport, setLatestExport] = useState<MaitianBundleSummary | null>(null);
  const [showJson, setShowJson] = useState(false);
  const [openingTabs, setOpeningTabs] = useState(false);
  const [lastOpenRes, setLastOpenRes] = useState<MaitianOpenPublishResult | null>(null);
  const [autoFillJob, setAutoFillJob] = useState<AutoFillJobSnapshot | null>(null);
  const [startingAutoFill, setStartingAutoFill] = useState(false);
  const [xGuideOpen, setXGuideOpen] = useState(false);

  const [bundles, setBundles] = useState<MaitianBundleSummary[]>([]);
  const [openingDir, setOpeningDir] = useState<string | null>(null);
  const [expandedDir, setExpandedDir] = useState<string | null>(null);
  const [kpi, setKpi] = useState({ dir: null as string | null, variantId: '', url: '', busy: false });

  const [analytics, setAnalytics] = useState<MaitianAnalyticsPayload>({ updatedAt: null, followers: {}, postMetrics: [] });
  const [xHandle, setXHandle] = useState('');
  const [collecting, setCollecting] = useState(false);
  const [metricsFilter, setMetricsFilter] = useState('all');
  const [single, setSingle] = useState({ url: '', title: '', querying: false, refreshingUrl: null as string | null, result: null as SinglePostRes | null });

  const copyText = useCallback(async (text: string, key: string, msg = '已复制到剪贴板') => {
    if (!text) return;
    if (key === 'copy-json' || key.startsWith('m-')) {
      try { [text] = await checkedTexts([text]); }
      catch (error: any) { showToast(error.message, 'error'); return; }
    }
    try { await navigator.clipboard.writeText(text); } catch {
      const ta = Object.assign(document.createElement('textarea'), { value: text });
      ta.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta);
    }
    setCopiedKey(key); showToast(msg, 'success');
    window.setTimeout(() => setCopiedKey(p => (p === key ? null : p)), 1800);
  }, [showToast]);

  const loadStatus = useCallback(async (silent = false) => {
    try {
      if (!silent) setLoading(l => ({ ...l, status: true }));
      const raw: any = await api.getMaitianStatus();
      setStatus(typeof raw?.cdpRunning === 'boolean' ? raw : raw?.status || raw);
    } catch {} finally { if (!silent) setLoading(l => ({ ...l, status: false })); }
  }, []);

  const loadBundles = useCallback(async (silent = false) => {
    try {
      if (!silent) setLoading(l => ({ ...l, bundles: true }));
      setBundles((await api.getMaitianBundles()).map(normBundle));
    } catch { setProblem('没能读取本机工程包，请刷新重试。'); } finally { if (!silent) setLoading(l => ({ ...l, bundles: false })); }
  }, []);

  const loadAnalytics = useCallback(async (silent = false) => {
    try {
      if (!silent) setLoading(l => ({ ...l, analytics: true }));
      const raw: any = await api.getMaitianAnalytics();
      const p = raw?.analytics || raw || {};
      setAnalytics({ updatedAt: p.updatedAt || null, followers: p.followers || {}, postMetrics: Array.isArray(p.postMetrics) ? p.postMetrics : [] });
    } catch {} finally { if (!silent) setLoading(l => ({ ...l, analytics: false })); }
  }, []);

  const loadAutoFillJob = useCallback(async () => {
    const ticket = ++poll.current;
    try {
      const r = await window.fetch('/api/maitian/publish/job', { cache: 'no-store', signal: AbortSignal.timeout(6000) });
      if (!r.ok) throw new Error();
      const data = await r.json();
      if (ticket === poll.current) { setPollFailed(false); setAutoFillJob(data?.job || null); }
    } catch { if (ticket === poll.current) setPollFailed(true); }
  }, []);

  const loadProxyConfig = useCallback(async () => {
    try {
      const r = await window.fetch('/api/maitian/proxy-config');
      if (!r.ok) return;
      const d = await r.json();
      if (d?.config) setProxyCfg(d.config);
    } catch {}
  }, []);

  useEffect(() => {
    loadStatus(); loadBundles(); loadAutoFillJob(); loadProxyConfig();
    if (!projects?.length) api.getProjects().then(l => Array.isArray(l) && setFallbackProjects(l)).catch(() => {});
  }, [loadStatus, loadBundles, loadAutoFillJob, loadProxyConfig]);

  useEffect(() => {
    if (activeTab === 'analytics' || activeTab === 'all') void loadAnalytics();
  }, [activeTab, loadAnalytics]);

  useEffect(() => {
    if (!autoFillJob?.running && !pollFailed) {
      // A spoken handoff may start while this tab is already open.
      const pollVisible=()=>{if(!document.hidden && !lock.current)void loadAutoFillJob();};
      const idle=window.setInterval(pollVisible,6500);
      window.addEventListener('focus',pollVisible);
      return ()=>{window.clearInterval(idle);window.removeEventListener('focus',pollVisible);};
    }
    let cancelled = false, timer = 0;
    const tick = async () => {
      await loadAutoFillJob();
      if (!cancelled) timer = window.setTimeout(tick, document.hidden || pollFailed ? 3300 : 800);
    };
    timer = window.setTimeout(tick, 500);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [autoFillJob?.running, pollFailed, loadAutoFillJob]);

  useEffect(() => {
    const resume = () => { if (!document.hidden) { void loadAutoFillJob(); void loadBundles(true); } };
    document.addEventListener('visibilitychange', resume);
    return () => document.removeEventListener('visibilitychange', resume);
  }, [loadAutoFillJob, loadBundles]);

  useEffect(() => { if (initialProjectId) setChoice('p:' + initialProjectId); }, [initialProjectId]);
  useEffect(() => {
    if (choice || loading.bundles) return;
    const latest = bundles.find(b => autoFillJob?.running && b.bundleDir === autoFillJob.bundleDir) || bundles[0];
    if (latest) setChoice('b:' + latest.bundleDir);
    else if (safeProjects.length) setChoice('p:' + safeProjects[0].id);
  }, [loading.bundles, safeProjects, choice, bundles, autoFillJob?.running]);

  const sourceBundle = choice.startsWith('b:') ? bundles.find(b => b.bundleDir === choice.slice(2)) : null;
  const selectedProjectId = choice.startsWith('p:') ? choice.slice(2) : '';
  const [currentVersion, setCurrentVersion] = useState<ContentProject | null>(null);
  const [binding, setBinding] = useState(false);
  const [reading, setReading] = useState(false);
  const listedProject = safeProjects.find(p => p.id === selectedProjectId);
  const selectedProject = currentVersion && currentVersion.id === selectedProjectId &&
    (!listedProject || currentVersion.updatedAt >= listedProject.updatedAt) ? currentVersion : listedProject;
  useEffect(() => {
    if (!selectedProjectId) { setReading(false); return; }
    let live = true;
    setReading(true);
    api.getProject(selectedProjectId).then(p => {
      if (live) setCurrentVersion(p);
    }).catch(() => { if (live) setProblem('未能刷新项目，请检查本机服务后重试。'); })
      .finally(() => { if (live) setReading(false); });
    return () => { live = false; };
  }, [selectedProjectId]);
  const selectedVariants = selectedProject?.variants || [];
  const hasVideo = sourceBundle ? sourceBundle.hasVideo || Object.values<any>(sourceBundle.publishJson?.platforms || {}).some(p => p?.video)
    : Boolean(selectedProject?.baseVideo?.path || selectedProject?.baseVideo?.url || selectedVariants.some(v => v.videoPath || v.videoUrl));
  const available = channels.filter(id => {
    if (!sourceBundle) return Boolean(selectedProject) && (hasVideo || !videoRequired(id));
    const p = platformDraft(sourceBundle.publishJson, id);
    if(id==='gzh'&&hasVideo&&!p?.skip)return true;
    return p && !p.skip && (!videoRequired(id) || p.video || sourceBundle.publishJson?.video);
  });
  const selectedPlatforms = available.filter(id => preferred.includes(id));
  const exportKey = JSON.stringify([selectedProjectId, selectedProject?.updatedAt, selectedPlatforms, cfg]);
  const requestedTags = cfg.tags.split(/[,，]/).map(t => t.trim().replace(/^#/, '')).filter(Boolean);
  const existingExport = selectedProject && bundles.find(b => b.validation.valid &&
    b.bundleDir.split('/').pop() === selectedProject.id &&
    matchesProjectExport(b.publishJson, selectedProject, selectedPlatforms, fmtIso(cfg.schedule), cfg.episode, requestedTags));
  const activeBundle = sourceBundle || existingExport || (exportKey === compiledKey ? latestExport : null);
  const manuscript=activeBundle?.publishJson?.articleDraft;
  const illustrated=isIllustrated(manuscript);
  const wxSelected=selectedPlatforms.includes('gzh');
  const directTargets=selectedPlatforms.filter(id=>defaultVideoChannels.includes(id)||
    (id==='x'&&(includeX||selectedPlatforms.length===1))||(id==='gzh'&&includeArticle&&illustrated));
  const waitForXhs=directTargets.includes('xhs');
  const autoTargets=directTargets.filter(id=>id!=='xhs');
  const autoCount=autoTargets.length;
  const hasVideoTarget=selectedPlatforms.some(id=>id!=='gzh');
  useEffect(()=>setIncludeArticle(false),[choice,activeBundle?.updatedAt,wxSelected]);
  const previewVersion = useRef('');
  useEffect(() => {
    if (!preview || !activeBundle) return;
    if (previewVersion.current && previewVersion.current !== activeBundle.updatedAt) {
      setPreview(false);
      setProblem('素材已更新，请打开最新预览。');
      setCompiledKey('');
    }
  }, [preview, activeBundle?.updatedAt]);
  const busy = writing || startingAutoFill || exporting || binding || reading || !!autoFillJob?.running;
  const bindFile = async (file?: File) => {
    if (!file || hasVideo || busy || lock.current || (!sourceBundle && !selectedProject)) return;
    setProblem(''); lock.current = true; setBinding(true);
    try {
      const result = await api.uploadVideo(file, sourceBundle || undefined);
      if (sourceBundle) {
        await loadBundles(true);
      } else {
        const fresh = await api.getProject(selectedProjectId);
        if (fresh.updatedAt !== selectedProject?.updatedAt || fresh.baseVideo?.url || fresh.baseVideo?.path) {
          setCurrentVersion(fresh);
          throw new Error('项目已更新，保留了原有的成片设置。');
        }
        const baseVideo = { id: result.assetId, url: result.url, path: result.path, name: result.filename };
        setCurrentVersion(await api.updateProject(selectedProjectId, { baseVideo }));
        onRefreshProjects?.();
      }
      setPreview(false); setCompiledKey('');
      showToast('成片已关联，可以直接预览或填表', 'success');
    } catch (e: any) { setProblem(e.message || '成片没能保存，请检查文件。'); }
    finally { setBinding(false); lock.current = false; }
  };
  const pick = (ids: Channel[]) => {
    setPreferred(ids);
    try { localStorage.setItem('workbench.maitian.targets', JSON.stringify(ids)); } catch {}
  };
  const choose = (value: string) => {
    setChoice(value); setFilter(''); setPreview(false); setLastOpenRes(null); setProblem('');
    setBlockedExport(''); setCfg({ schedule: '', episode: '', tags: '' });
  };
  const matches = (title: string) => (title || '').toLowerCase().includes(filter.trim().toLowerCase());
  const findBundles = bundles.filter(b => matches(b.projectTitle));
  const findProjects = safeProjects.filter(p => matches(p.title));

  const launchChrome = async (opts: { openLoginTabs?: boolean; urls?: string[] }, toastMsg: string) => {
    try {
      setLaunching(opts.openLoginTabs ? 'login' : 'chrome');
      const raw: any = await api.launchMaitianChrome({ ...opts, loginPlatforms: opts.openLoginTabs ? selectedPlatforms : undefined });
      if (typeof raw?.cdpRunning === 'boolean') setStatus(raw); else if (raw?.status) setStatus(raw.status); else await loadStatus(true);
      showToast(toastMsg, 'success');
    } catch (err: any) { showToast(err?.message || '启动专用 Chrome 失败', 'error'); }
    finally { setLaunching('none'); }
  };

  const handleSaveProxyAndRestart = async (nextMode?: MaitianProxyMode) => {
    const mode = nextMode ?? proxyCfg.mode;
    if (mode === 'custom_domestic_proxy' && !proxyCfg.domesticProxy.trim()) {
      return showToast('请先填写中国大陆出口代理地址（如 192.168.1.88:8888 或 socks5://ip:port）', 'warning');
    }
    try {
      setSavingProxy(true);
      const res = await maitianReq<{ success: boolean; config: MaitianProxyConfig; runtime?: MaitianRuntimeStatus }>('/api/maitian/proxy-config', 'POST', {
        mode, domesticProxy: proxyCfg.domesticProxy.trim(), restart: true,
      });
      if (res.config) setProxyCfg(res.config);
      if (res.runtime) setStatus(res.runtime); else await loadStatus(true);
      setIpCheck(null);
      showToast('分流配置已应用并重启麦田专用 Chrome，点「实测出口 IP」即可核验属地', 'success');
    } catch (err: any) {
      showToast(err?.message || '应用分流配置失败', 'error');
    } finally {
      setSavingProxy(false);
    }
  };

  const handleCheckExitIps = async () => {
    try {
      setCheckingIp(true);
      const r = await window.fetch('/api/maitian/chrome/ip-check');
      if (!r.ok) throw new Error('未能检测专用浏览器出口，请检查麦田浏览器是否在线。');
      const data = (await r.json()) as MaitianExitIpCheckResult;
      setIpCheck(data);
      showToast(data.summary || '出口 IP 检测完成', data.verdict === 'ok_split' ? 'success' : 'warning');
    } catch (err: any) {
      showToast(err?.message || '出口 IP 实测失败', 'error');
    } finally {
      setCheckingIp(false);
    }
  };

  const handleCheckLogins = async () => {
    try {
      setCheckingLogins(true);
      const res = await api.getMaitianChromeLogins(undefined, selectedPlatforms);
      setLoginCheck(res);
      if (!res.cdpRunning) return showToast('专用 Chrome (CDP 9333) 未启动，请先点击左侧按钮启动浏览器', 'warning');
      const cnt = selectedPlatforms.filter(id => res.states?.[id]?.loggedIn).length;
      showToast(`已确认 ${cnt}/${selectedPlatforms.length} 个平台的登录状态`, 'info');
    } catch (err: any) { showToast(err?.message || '检测平台登录态失败', 'error'); }
    finally { setCheckingLogins(false); }
  };

  const prepare = async (articleSource=false) => {
    if (activeBundle && (!articleSource||activeBundle.hasVideo||sourceBundle)) return activeBundle;
    if (!selectedProject || !selectedPlatforms.length) throw new Error('请选择项目和平台。');
    if (!selectedProjectId) throw new Error('找不到该工程包，请刷新列表。');
    const ep = cfg.episode.trim() ? Number(cfg.episode.trim()) : undefined;
    if (ep !== undefined && (!Number.isSafeInteger(ep) || ep < 1)) throw new Error('请输入正整数期数。');
    const requiredTags = requestedTags;
    try {
      setExporting(true);
      const raw: any = await api.exportMaitianBundle({
        projectId: selectedProjectId, expectedUpdatedAt: selectedProject.updatedAt, schedule: fmtIso(cfg.schedule),
        episode: ep, requiredTags, platforms: selectedPlatforms,forArticle:articleSource, redactionConfirmed: blockedExport === exportKey,
      });
      setBlockedExport('');
      const result = normBundle(raw?.bundle || raw);
      setCompiledKey(exportKey); setLatestExport(result); setLastOpenRes(null);
      setBundles(list => [result, ...list.filter(b => b.bundleDir !== result.bundleDir)]);
      return result;
    } catch (e: any) {
      setBlockedExport(e?.code === 'REDACTION_BLOCKED' ? exportKey : '');
      throw e;
    } finally { setExporting(false); }
  };

  const makeArticle = async (useGemini:boolean) => {
    if(lock.current||busy||!wxSelected)return;
    lock.current=true;setWriting(true);setProblem('');
    try {
      const from=await prepare(true);
      const built=await maitianReq<{bundleDir:string}>('/api/maitian/bundles/'+(useGemini?'write-article':'article'),'POST',{
        bundleDir:from.bundleDir,expectedVersion:from.updatedAt,ai:!!aiVideo||!!from.publishJson?.aiGenerated,
        ...(useGemini?{writer:'agent-cast:antigravity',intent:'compose-only'}:{}),
      });
      const list=(await api.getMaitianBundles()).map(normBundle);
      const result=list.find(b=>b.bundleDir===built.bundleDir);
      if(!result||!isIllustrated(result.publishJson?.articleDraft))throw Error('未能重新打开图文包，请刷新工作台。');
      setBundles(list);choose('b:'+result.bundleDir);setPreferred(['gzh']);
      previewVersion.current=result.updatedAt;setPreview(true);scrollToDetails('各平台文案和封面');
      showToast('图文已在本机排好，尚未上传或发表','success');
    } catch(e:any){setProblem(e.message||'图文准备失败，已保留原稿。');}
    finally{setWriting(false);lock.current=false;}
  };

  const showPreview = async () => {
    if (lock.current) return;
    if (preview && activeBundle) return setPreview(false);
    lock.current = true;
    setProblem('');
    try {
      const result = await prepare();
      previewVersion.current = result.updatedAt;
      setPreview(true);
      scrollToDetails('各平台文案和封面');
    }
    catch (e: any) { setProblem(e?.message || '准备文案失败'); }
    finally { lock.current = false; }
  };

  const handleStartAutoFill = async (targetDir?: string, plats?: string[], mergeRetry = false, force = false, action:MaitianAction='fill', draftOnly=false) => {
    const toRun = plats ?? selectedPlatforms;
    if (lock.current || busy || !toRun.length) return;
    lock.current = true; setStartingAutoFill(true); setProblem(''); ++poll.current;
    try {
      if (!targetDir && selectedProject) {
        const current = await api.getProject(selectedProject.id);
        if (current.updatedAt !== selectedProject.updatedAt) {
          setCurrentVersion(current); setPreview(false); setCompiledKey('');
          throw new Error('刚刚收到项目的新版本，请检查最新文案后开始。');
        }
      }
      const bundle = targetDir ? bundles.find(b => b.bundleDir === targetDir) : await prepare();
      if (!bundle && !mergeRetry) throw new Error('请刷新工程包后重试。');
      const endpoint = action==='fill' ? 'autofill' : 'release';
      const res = await maitianReq<{ success: boolean; job: AutoFillJobSnapshot }>('/api/maitian/publish/'+endpoint, 'POST', action!=='fill' ? {
        bundleDir:bundle?.bundleDir, platforms:toRun, expectedVersion:bundle?.updatedAt,action,
        ...(action==='publish' && toRun.includes('gzh')?{articleMode:draftOnly?'draft':'publish'}:{}),
        ai: action==='publish' && (targetDir ? autoFillJob?.ai : aiVideo),
      } : {
        bundleDir: targetDir || bundle?.bundleDir, platforms: toRun, mergeRetry, force, checkNetwork,
        expectedVersion: mergeRetry ? undefined : bundle?.updatedAt,
        previousJobId: mergeRetry ? autoFillJob?.jobId : undefined,
      });
      ++poll.current; setAutoFillJob(res.job);
      setActiveTab('compile'); setPollFailed(false);
      if (targetDir && !mergeRetry) choose('b:' + targetDir);
      scrollToDetails('分发进度');
      if (res.job.reused) showToast('沿用已有进度，没有重复上传', 'info');
      setPreview(false);
    } catch (err: any) {
      setProblem(err?.message || '启动填表失败');
      void loadAutoFillJob();
      if (err.code !== 'REDACTION_BLOCKED') { setCompiledKey(''); void loadBundles(true); }
    } finally { lock.current = false; setStartingAutoFill(false); }
  };

  const handleStopAutoFill = async () => {
    try {
      const res = await maitianReq<{ stopped: boolean; job: AutoFillJobSnapshot | null }>('/api/maitian/publish/stop', 'POST', { jobId: autoFillJob?.jobId });
      ++poll.current; setAutoFillJob(res.job);
      showToast(res.stopped ? '已停止后续填表。已传到平台的内容请在原页面查看。' : '任务已经结束。', 'info');
    } catch (err: any) { showToast(err?.message || '停止失败', 'error'); }
  };

  const handleFocusTab = async (tabId: string) => {
    try {
      await maitianReq('/api/maitian/publish/focus', 'POST', { tabId });
    } catch (err: any) { showToast(err?.message || '切换标签页失败', 'error'); }
  };

  const handleOpenPublish = async (targetDir?: string, plats?: string[]) => {
    const bundleDir = targetDir || activeBundle?.bundleDir;
    if (!bundleDir) return showToast('请先预览文案和封面', 'warning');
    const platformsToOpen = plats?.length ? plats : selectedPlatforms;
    if (!platformsToOpen.length) return showToast('请至少勾选一个需要打开的平台', 'warning');
    try {
      if (targetDir) setOpeningDir(targetDir); else setOpeningTabs(true);
      const res = await api.openMaitianPublishTabs({ bundleDir, platforms: platformsToOpen });
      setLastOpenRes(res); await loadStatus(true);
      showToast(res?.message || `已在专用 Chrome 拉起 ${res?.openedPlatforms?.length || platformsToOpen.length} 个平台上传页，请使用麦田助手填表并手动点发布`, 'success');
    } catch (err: any) { showToast(err?.message || '拉起平台上传页失败', 'error'); }
    finally { setOpeningTabs(false); setOpeningDir(null); }
  };

  const openKpiRow = (b: MaitianBundleSummary) => {
    if (kpi.dir === b.bundleDir) return setKpi(k => ({ ...k, dir: null }));
    const vars = safeProjects.find(p => p.id === b.projectId)?.variants || [];
    setKpi({ dir: b.bundleDir, variantId: (vars.find(v => v.status !== 'published') || vars[0])?.id || '', url: '', busy: false });
  };

  const handleConfirmKpi = async (b: MaitianBundleSummary) => {
    if (!b.projectId) return showToast('该工程包缺少关联的项目 ID', 'error');
    if (!kpi.variantId) return showToast('请先选择对应的平台版本', 'warning');
    if (!kpi.url.trim()) return showToast('请粘贴已发布的平台公开链接', 'warning');
    try {
      setKpi(k => ({ ...k, busy: true }));
      await api.confirmPublish(b.projectId, kpi.variantId, kpi.url.trim());
      showToast('已确认发布并计入今日 KPI，后续可一键采集该链接播放互动数据', 'success');
      setKpi({ dir: null, variantId: '', url: '', busy: false });
      onRefreshProjects?.();
      if (!projects?.length) api.getProjects().then(l => Array.isArray(l) && setFallbackProjects(l)).catch(() => {});
    } catch (err: any) { showToast(err?.message || '回填发布链接失败', 'error'); setKpi(k => ({ ...k, busy: false })); }
  };

  const handleCollectAnalytics = async () => {
    try {
      setCollecting(true);
      const raw: any = await api.collectMaitianAnalytics({ xHandle: xHandle.trim().replace(/^@/, '') || undefined });
      if (raw?.success === false) return showToast(raw?.error || '请先启动麦田专用 Chrome 并登录创作者后台', 'warning');
      const p = raw?.analytics || raw || {};
      if (p.followers || p.postMetrics) setAnalytics({ updatedAt: p.updatedAt || new Date().toISOString(), followers: p.followers || {}, postMetrics: Array.isArray(p.postMetrics) ? p.postMetrics : [] });
      else await loadAnalytics(true);
      onRefreshProjects?.();
      showToast('创作者后台粉丝与作品互动数据采集完成', 'success');
    } catch (err: any) { showToast(err?.message || '采集数据失败，请确认专用 Chrome 已启动且已登录后台', 'warning'); }
    finally { setCollecting(false); }
  };

  const handleQuerySinglePost = async (overrideUrl?: string, overrideTitle?: string) => {
    const url = (overrideUrl ?? single.url).trim();
    if (!url) return showToast('请先粘贴要查数据的帖子链接', 'warning');
    try {
      setSingle(s => (overrideUrl ? { ...s, refreshingUrl: overrideUrl } : { ...s, querying: true }));
      const res = await maitianReq<SinglePostRes>('/api/maitian/post-metrics/query', 'POST', { url, title: (overrideTitle ?? single.title).trim() || undefined, save: true });
      setSingle(s => ({ ...s, result: res }));
      if (Array.isArray(res.postMetrics)) setAnalytics(p => ({ ...p, updatedAt: res.updatedAt || new Date().toISOString(), postMetrics: res.postMetrics! }));
      if (res.success && res.metric) showToast(`已查到《${res.metric.title || '该帖子'}》的真实数据`, 'success');
      else showToast(res.error || (res.loginRequired ? '对应平台创作者后台未登录，请点击下方按钮登录' : '未能抓取到该帖子的完整数据'), 'warning');
    } catch (err: any) { showToast(err?.message || '查询单篇帖子数据失败', 'error'); }
    finally { setSingle(s => ({ ...s, querying: false, refreshingUrl: null })); }
  };

  const handleDeleteMetric = async (url: string) => {
    if (!url) return;
    try {
      const res = await maitianReq<{ postMetrics?: MaitianPostMetricEntry[] }>('/api/maitian/post-metrics', 'DELETE', { url });
      if (Array.isArray(res?.postMetrics)) setAnalytics(p => ({ ...p, postMetrics: res.postMetrics! }));
      else await loadAnalytics(true);
      if (single.result?.metric?.url === url) setSingle(s => ({ ...s, result: null }));
      showToast('已从明细列表移除该条记录', 'info');
    } catch (err: any) { showToast(err?.message || '移除记录失败', 'error'); }
  };

  const filteredMetrics = useMemo(() => metricsFilter === 'all' ? analytics.postMetrics : analytics.postMetrics.filter(m => normPlat(m.platform) === metricsFilter), [analytics.postMetrics, metricsFilter]);
  const extPath = status?.extensionPath || DEF_EXT;
  const obsPath = status?.obsidianVaultPath || DEF_OBS;
  const schedulePreview = fmtIso(cfg.schedule);
  const detectedPlat = useMemo(() => detectUrlPlat(single.url), [single.url]);
  const CopyIco = ({ id }: { id: string }) => copiedKey === id ? <Check className="w-3 h-3 text-success" /> : <Copy className="w-3 h-3 text-muted" />;

  return (
    <div className="studio-page">
      <PageHeader eyebrow="个人内容工作台" title="麦田多平台分发"
        description="一条成片，分平台配文和封面。发完自动回查作品，留存链接。">
        <div className="segments">
          {([['compile', '分发'], ['bundles', `工程包 (${bundles.length})`], ['analytics', '长势监控'], ['all', '全部']] as const).map(([id, label]) => (
            <button key={id} onClick={() => setActiveTab(id)} aria-pressed={activeTab === id} className="segment">{label}</button>
          ))}
        </div>
      </PageHeader>
      {codeSync?.message && <p role="status" className="text-xs text-warning px-1 break-words">代码同步 · {codeSync.message}</p>}

      {(activeTab === 'all' || activeTab === 'compile') && (
        <section className="space-y-4">
          <div className="panel p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap gap-2 items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <Layers size={16} className="text-accent"/>分发内容
              </h2>
              <div className="flex items-center gap-2">
                <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-subtle bg-surface-subtle text-muted text-xs">
                  <Search size={13}/><input type="search" value={filter} onChange={e => setFilter(e.target.value)}
                    disabled={binding || exporting || startingAutoFill} aria-label="搜索工程包或项目" placeholder="搜索工程包或项目" className="bg-transparent focus:outline-none text-primary w-32 sm:w-44"/>
                </label>
                <button type="button" className="p-1.5 text-muted hover:text-primary" aria-label="刷新工程包" onClick={() => void loadBundles()}>
                  <RefreshCw size={15} className={loading.bundles ? 'animate-spin' : ''}/>
                </button>
              </div>
            </div>
            <div className="space-y-2">
              <select value={filter ? '' : choice} disabled={binding || startingAutoFill || exporting} onChange={e => choose(e.target.value)} aria-label="工程包或内容项目"
                className="w-full min-w-0 truncate py-3 pl-3 pr-7 bg-surface-subtle text-sm text-primary font-semibold border border-strong rounded-lg focus:ring-2 focus:ring-accent">
                <option disabled value="">{filter ? `找到 ${findBundles.length + findProjects.length} 项，选择一项` : loading.bundles ? '正在读取本机素材…' : '请选择内容'}</option>
                {findBundles.length > 0 && <optgroup label="已备好的工程包">{findBundles.map(b => (
                  <option key={b.bundleDir} value={'b:' + b.bundleDir}>{b.projectTitle}　·　{fmtTime(b.updatedAt)}</option>
                ))}</optgroup>}
                {findProjects.length > 0 && <optgroup label="内容项目">{findProjects.map(p => (
                  <option key={p.id} value={'p:' + p.id}>{p.title || '未命名项目'}　·　{p.variants?.length || 0} 版</option>
                ))}</optgroup>}
              </select>
              {filter && <div className="max-h-44 overflow-y-auto divide-y divide-[rgb(var(--border-subtle))] text-xs">
                {findBundles.slice(0, 5).map(b => <button type="button" key={b.bundleDir} onClick={() => choose('b:' + b.bundleDir)} className="block w-full px-2 py-2.5 text-left hover:bg-surface-subtle"><span className="text-accent mr-2">工程包</span>{b.projectTitle}</button>)}
                {findProjects.slice(0, 8).map(p => <button type="button" key={p.id} onClick={() => choose('p:' + p.id)} className="block w-full px-2 py-2.5 text-left hover:bg-surface-subtle"><span className="text-muted mr-2">项目</span>{p.title}</button>)}
                {!findBundles.length && !findProjects.length && <p className="text-muted py-2">没有匹配内容，可尝试另一个关键词。</p>}
              </div>}
              <div className="flex items-center flex-wrap text-xs text-muted gap-x-4 gap-y-1.5">
                <span className="inline-flex items-center gap-1.5"><Video size={14}/>{hasVideo ? '视频已关联' : '纯文字或图文'}</span>
                {activeBundle ? <>
                  <span className="inline-flex items-center gap-1.5"><ImageIcon size={14}/>{activeBundle.coversCopied.length} 张封面</span>
                  <span>现成工程包 · 直接填表</span>
                  {activeBundle.schedule && <span className="text-warning">预定 {fmtTime(activeBundle.schedule)}</span>}
                </> : selectedProject && <span>{selectedVariants.length} 个平台版本 · 按当前母稿和各平台版本准备</span>}
                {selectedProject && onJumpToProject && <button type="button" className="ml-auto text-accent hover:underline" onClick={() => onJumpToProject(selectedProject.id)}>编辑原项目 ↗</button>}
              </div>
              {!hasVideo && !reading && (sourceBundle || selectedProject) && (
                <label className="flex justify-center items-center gap-2 py-3 px-2 border border-dashed border-strong text-xs rounded-lg text-accent cursor-pointer hover:bg-accent-soft"
                  onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); void bindFile(e.dataTransfer.files[0]); }}>
                  <input type="file" className="sr-only" aria-label="添加成片" disabled={busy} accept=".mp4,.mov,.mkv,.webm"
                    onChange={e => { void bindFile(e.target.files?.[0]); e.target.value = ''; }}/>
                  {binding ? <><RefreshCw size={14} className="animate-spin"/>正在本机保存并校验成片…</>
                    : <><Video size={14}/>拖入或选择成片，添加到当前{sourceBundle ? '工程包' : '项目'}</>}
                </label>
              )}
            </div>

            <div className="space-y-2.5 pt-3.5 border-t border-subtle">
              <div className="flex items-center gap-2 flex-wrap justify-between">
                <span className="font-semibold text-[13px]">发到哪里 <span className="font-normal text-muted tabular-nums">· 已选 {selectedPlatforms.length}</span></span>
                <div className="flex flex-wrap gap-3 text-[11px] text-muted">
                  <button type="button" className="hover:text-accent" onClick={() => pick(defaultVideoChannels)}>视频四站</button>
                  <button type="button" className="hover:text-accent" onClick={() => pick(usual)}>常用六平台</button>
                  <button type="button" className="hover:text-accent" onClick={() => pick(channels.filter(domestic))}>仅国内</button>
                  <button type="button" className="hover:text-accent" onClick={() => pick([...channels])}>全选</button>
                  <button type="button" className="hover:text-accent" onClick={() => pick([])}>清空</button>
                </div>
              </div>
              <div className="grid grid-cols-3 lg:grid-cols-4 gap-1.5 sm:gap-2">
                {channels.map(id => {
                  const checked = selectedPlatforms.includes(id), enabled = available.includes(id);
                  const draft = platformDraft(activeBundle?.publishJson, id);
                  const detail = !enabled ? (!hasVideo && videoRequired(id) ? '需关联成片' : '暂无此版本')
                    : id==='gzh' && illustrated ? '文章 · '+manuscript.figures.length+' 张配图' : draft?.derivedFrom ? `沿用${names[draft.derivedFrom]}文案`
                    : id === 'gzh' ? '文章 · 图文封面' : id === 'x' ? hasVideo ? '视频帖' : '文字帖'
                    : ({ channels: '个人页 + 分享卡片', xhs: '3:4 · 手动发布', douyin: '横竖双封面', bilibili: '横版 4:3', youtube: '宽屏 16:9' })[id];
                  const video = id === 'gzh' ? null : draft?.video || activeBundle?.publishJson?.video;
                  return (
                    <label key={id} className={`flex items-start gap-1.5 sm:gap-2 px-1.5 sm:px-3 py-2.5 rounded-lg border transition-colors min-w-0 ${checked ? 'border-accent/50 bg-accent-soft' : 'bg-surface border-subtle'} ${enabled ? 'cursor-pointer hover:border-accent' : 'opacity-60 cursor-default'}`}>
                      <input type="checkbox" aria-label={names[id]} checked={checked} disabled={!enabled || startingAutoFill || exporting}
                        onChange={e => pick(e.target.checked ? [...preferred, id] : preferred.filter(p => p !== id))}
                        className="mt-0.5 shrink-0 accent-[rgb(var(--accent))]"/>
                      <span className="min-w-0 space-y-0.5">
                        <span className="block text-[13px] font-semibold">{names[id]}</span>
                        <span className={`${enabled ? 'hidden sm:block' : 'block'} text-[11px] text-muted`}>{detail}</span>
                        {video && <span className="hidden sm:block text-[10px] text-muted truncate" title={video}>{video}</span>}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
            {selectedProject && <details className="text-xs text-muted">
              <summary className="cursor-pointer w-fit hover:text-primary">定时、期数与账号标签{cfg.schedule ? ` · ${cfg.schedule.replace('T', ' ')} 北京时间` : ''}</summary>
              <div className="mt-3 grid sm:grid-cols-3 gap-2">
                <label>预定时间（北京）<input type="datetime-local" value={cfg.schedule} onChange={e => setCfg(c => ({...c, schedule: e.target.value}))} className="mt-1 w-full bg-surface-subtle border border-subtle text-primary rounded-lg px-2 py-2"/></label>
                <label>期数<input type="number" min="1" value={cfg.episode} onChange={e => setCfg(c => ({...c, episode: e.target.value}))} className="mt-1 w-full bg-surface-subtle text-primary border border-subtle rounded-lg px-2 py-2"/></label>
                <label>标签（用逗号分隔）<input value={cfg.tags} onChange={e => setCfg(c => ({...c, tags: e.target.value}))} className="mt-1 w-full bg-surface-subtle text-primary border border-subtle rounded-lg px-2 py-2"/></label>
              </div>
            </details>}
            {(problem || pollFailed) && <div role="alert" className="text-xs text-danger px-3 py-2 bg-danger/10 rounded-lg">{problem || '本机连接暂时中断，正在恢复进度。请勿重复启动。'}</div>}
            {activeBundle?.validation.errors.length > 0 && <ul className="text-xs text-warning space-y-1">
              {activeBundle.validation.errors.map((e, i) => <li key={i}>· {e}</li>)}
            </ul>}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-subtle">
              <div className="text-[11px] text-muted leading-5 min-w-0">
                <div className="flex flex-wrap gap-x-3 gap-y-1">
                  <span className="inline-flex gap-1.5 items-center"><span className={`w-1.5 h-1.5 rounded-full ${status?.cdpRunning ? 'bg-success' : 'bg-muted'}`}/>{status?.cdpRunning ? '专用浏览器在线' : '按需启动专用浏览器'}</span>
                  {selectedPlatforms.some(domestic) && <span>{checkNetwork ? '国内上传前检查出口' : '已关闭本次出口检查'}</span>}
                </div>
                <p>复用原登录，填表模式停在编辑页。</p>
              </div>
              <div className="flex flex-wrap gap-2 items-center w-full sm:w-auto">
                {activeBundle && <button type="button" className="hidden sm:block text-xs text-muted px-1.5 hover:text-accent" disabled={busy || openingTabs || !selectedPlatforms.length} onClick={() => handleOpenPublish()}>{openingTabs ? '打开中…' : '仅打开页面'}</button>}
                <button type="button" className="btn-secondary text-xs sm:text-sm flex-1 sm:flex-initial py-2.5 px-1 sm:px-3.5" disabled={binding || reading || !!filter || exporting || startingAutoFill || !selectedPlatforms.length || (!activeBundle && busy)} onClick={showPreview}>
                  <Eye size={15}/>{blockedExport === exportKey ? '确认并生成匿名预览' : preview && activeBundle ? '收起预览' : '先看文案和封面'}
                </button>
                <button type="button" disabled={busy || !!filter || pollFailed || !selectedPlatforms.length || (illustrated&&!hasVideoTarget) || blockedExport === exportKey}
                  onClick={() => handleStartAutoFill(undefined,illustrated?selectedPlatforms.filter(id=>id!=='gzh'):selectedPlatforms)} className="btn-secondary text-xs sm:text-sm flex-1 sm:flex-initial py-2.5 px-1 sm:px-5">
                  {busy ? <RefreshCw size={15} className="animate-spin"/> : <Send size={15}/>}
                  {binding ? '校验成片中' : exporting ? '正在准备素材…' : startingAutoFill ? '启动中…' : autoFillJob?.running ? '分发进行中' : illustrated&&wxSelected?'视频上传并填表':'一键上传并填表'}
                </button>
              </div>
            </div>
            {hasVideo && (wxSelected||illustrated) && <section className="rounded-xl border border-subtle bg-surface p-3.5 space-y-3" aria-label="公众号图文">
              <div className="flex gap-3 items-start justify-between flex-wrap">
                <div className="space-y-1 flex-1 min-w-[160px]">
                  <h3 className="text-[13px] font-semibold flex items-center gap-1.5"><FileText size={15}/>公众号文章 <span className="text-[11px] text-muted font-normal">单篇发表 · 不群发</span></h3>
                  <p className="text-[13px] text-secondary break-words">{illustrated?manuscript.title:'根据成片写一篇独立长文'}</p>
                  <p className="text-[11px] text-muted leading-5">{writing?'正在核对成片、文稿和配图，请稍候…':illustrated?
                    '横版与方版封面 · '+manuscript.figures.length+' 张视频截图 · 发表后核对公开文章':
                    '点击写稿后，通过 Agent Cast 将已检查的画面、口播或字幕、现有文案交给 Gemini。只生成本机预览。'}</p>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  {!illustrated&&manuscript?.body&&!manuscript.derivedFrom&&<button type="button" disabled={busy||!!filter} onClick={()=>makeArticle(false)} className="btn-secondary text-xs px-3 py-2">用已有长文排版</button>}
                  {!illustrated&&<button type="button" disabled={busy||!!filter||blockedExport===exportKey} onClick={()=>makeArticle(true)} className="btn-secondary text-xs px-3 py-2"><Sparkles size={14}/>用 Gemini 写图文</button>}
                  {illustrated&&<>
                    {(!preview || !wxSelected)&&<button type="button" className="btn-secondary text-xs px-3 py-2" disabled={busy||!!filter}
                      onClick={()=>{setPreferred(['gzh']);previewVersion.current=activeBundle.updatedAt;setPreview(true);scrollToDetails('各平台文案和封面');}}>查看公众号图文</button>}
                    <button type="button" className="btn-secondary text-xs px-3 py-2" disabled={busy||!!filter||pollFailed||!!activeBundle?.schedule}
                      onClick={()=>handleStartAutoFill(undefined,['gzh'],false,false,'publish',true)}>存公众号草稿</button>
                    <button type="button" className="btn-primary text-xs px-3 py-2" disabled={busy||!!filter||pollFailed||!!activeBundle?.schedule}
                      onClick={()=>handleStartAutoFill(undefined,['gzh'],false,false,'publish')}><Send size={14}/>仅发表公众号</button>
                  </>}
                </div>
              </div>
              {illustrated&&wxSelected&&hasVideoTarget&&<label className="text-xs inline-flex gap-2 items-center"><input type="checkbox" disabled={busy} checked={includeArticle} onChange={e=>setIncludeArticle(e.target.checked)}/>这次发视频时同时发表这篇文章</label>}
            </section>}
            {hasVideo && hasVideoTarget && <div className="rounded-xl border border-accent/30 bg-accent-soft px-3.5 py-3 flex items-center gap-3 justify-between flex-wrap" aria-label="视频直发">
              <div className="space-y-1.5 min-w-0">
                <div className="text-[13px] font-semibold">{autoCount ? '公开发布到 '+autoTargets.map(id=>names[id]).join('、') : waitForXhs ? '小红书 · 上传并填表' : '当前选择仅支持填表'}</div>
                <div className="flex items-center flex-wrap gap-x-4 gap-y-1 text-xs text-secondary">
                  {directTargets.some(domestic) && <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={!!activeBundle?.publishJson?.aiGenerated||aiVideo}
                      disabled={busy||!!activeBundle?.publishJson?.aiGenerated} onChange={e=>setAiVideo(e.target.checked)}/>含 AI 生成内容</label>}
                  {selectedPlatforms.includes('x') && selectedPlatforms.length>1 && <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" disabled={busy} checked={includeX} onChange={e=>setIncludeX(e.target.checked)}/>同时发布到 X</label>}
                  {waitForXhs && <span className="text-accent">小红书自动上传填表，最后由你点发布</span>}
                  {selectedPlatforms.includes('youtube') && <span>YouTube 仅填表</span>}
                  {wxSelected && !includeArticle && <span>本次视频直发不含公众号</span>}
                </div>
                <p className="text-[11px] text-muted">{activeBundle?.schedule||(!sourceBundle&&cfg.schedule) ? '定时稿保留原计划，请使用填表模式' :
                  waitForXhs && !autoCount ? '填好后保留编辑页，不会自动提交' : directTargets.some(domestic) ? '自动检查国内分流，核对封面和声明，提交后查回执' : '复用专用浏览器，提交后核对作品链接'}</p>
              </div>
              <button type="button" className="btn-primary px-5 py-2.5 text-sm w-full sm:w-auto"
                disabled={busy || !!filter || pollFailed || !directTargets.length || blockedExport===exportKey || !!activeBundle?.schedule || (!sourceBundle && !!cfg.schedule)}
                onClick={()=>handleStartAutoFill(undefined,directTargets,false,false,'publish')}><Send size={15}/>{waitForXhs
                  ? (autoCount?'发布 '+autoCount+' 站 · 小红书仅填表':'填好小红书，等我发布')
                  : '直接发布'+(autoCount?' · '+autoCount+' 站':'')}</button>
            </div>}
            {blockedExport === exportKey && <p className="text-xs text-warning">原稿已拦截。确认后只生成经过复查的匿名副本，不会开始上传。</p>}
            {lastOpenRes && <p className="text-xs text-secondary">已打开 {lastOpenRes.openedPlatforms.map(o => o.name).join('、') || '0 个页面'}，未自动填写。</p>}
          </div>

          {autoFillJob && (!preview || autoFillJob.running) && <MaitianProgress key={autoFillJob.jobId} job={autoFillJob} busy={busy} stop={handleStopAutoFill} focus={handleFocusTab}
            verify={ids=>handleStartAutoFill(autoFillJob.bundleDir,ids,false,false,'verify')}
            retry={(ids, force) => autoFillJob.action==='publish' && !force
              ? handleStartAutoFill(autoFillJob.bundleDir,ids,false,false,'publish',autoFillJob.articleMode==='draft')
              : handleStartAutoFill(autoFillJob.bundleDir, ids, true, force)}/>}
          {activeBundle && !preview && !autoFillJob?.running && <MaitianReceipts key={activeBundle.bundleDir} bundleDir={activeBundle.bundleDir}
            version={(activeBundle.updatedAt || '')+(autoFillJob?.finishedAt || '')} busy={busy}
            visibleUrls={autoFillJob?.states.map(s=>s.receipt?.url).filter(Boolean)||[]}
            onVerify={ids=>handleStartAutoFill(activeBundle.bundleDir,ids,false,false,'verify')}/>}
          {preview && activeBundle && <div className="panel p-4 sm:p-5 space-y-3">
            <MaitianPreview key={activeBundle.bundleDir} bundle={activeBundle} ids={selectedPlatforms} copy={copyText} busy={busy} saved={updated => {
              previewVersion.current = updated.updatedAt;
              if(updated.bundleDir!==activeBundle.bundleDir){
                setBundles(list=>[updated,...list.filter(b=>b.bundleDir!==updated.bundleDir)]);
                setChoice('b:'+updated.bundleDir);setIncludeArticle(false);
              }else setBundles(list => list.map(b => b.bundleDir === updated.bundleDir ? updated : b));
              if (selectedProject) { setLatestExport(updated); setCompiledKey(exportKey); }
              setProblem(''); showToast('已更新当前平台文案', 'success');
              void loadBundles(true);
            }}/>
            <div className="text-[11px] space-y-1 text-warning">{activeBundle.validation.warnings.map((w, i) => <p key={i}>{w}</p>)}</div>
            <div className="flex items-center flex-wrap justify-between gap-2 pt-2 border-t border-subtle text-xs text-muted">
              <button type="button" className="hover:text-accent" onClick={() => setShowJson(v => !v)}>{showJson ? '收起工程信息' : '查看工程信息'}</button>
              <button type="button" className="inline-flex items-center gap-1 hover:text-accent" onClick={() => copyText(activeBundle.bundleDir, 'active-dir', '已复制工程包目录')}><CopyIco id="active-dir"/>复制工程包目录</button>
            </div>
            {showJson && <div className="space-y-2 text-xs text-secondary">
              <p>{activeBundle.bundleDir}</p>
              <button type="button" className="text-accent" onClick={() => copyText(JSON.stringify(activeBundle.publishJson, null, 2), 'copy-json')}>复制 publish.json</button>
              <pre className="max-h-64 overflow-auto bg-surface-subtle p-3 rounded-lg">{JSON.stringify(activeBundle.publishJson, null, 2)}</pre>
            </div>}
          </div>}

          <details className="panel p-4 text-xs">
            <summary className="cursor-pointer text-secondary font-semibold">登录与网络设置 <span className="text-muted ml-2 font-normal">专用 Chrome · 线路检测 · 扩展</span></summary>
            {codeSync && ['push','pull','unchanged','deferred'].includes(codeSync.operation) &&
              <p className="text-xs text-muted mt-2">GitHub · {({push:'已推送麦田代码',pull:'已拉取新代码',unchanged:'提交一致',deferred:'本次分发结束后再同步'})[codeSync.operation]}</p>}
            <div className="space-y-3.5 mt-4">
              <label className="flex gap-2 items-start text-secondary"><input type="checkbox" checked={checkNetwork} disabled={busy} onChange={e => setCheckNetwork(e.target.checked)}/>填表时检查国内出口。视频直发始终检查，未确认大陆出口时国内平台暂停，X 继续。</label>
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="inline-flex flex-wrap items-center gap-2 text-secondary">
              <span className="basis-full text-[11px] text-muted">国内直连模式下，必要时会临时将 Clash Verge 从全局切到规则，影响整台 Mac 的新连接。VPN 保持开启，任务结束后自动恢复。</span>
              <span className={`w-2 h-2 rounded-full ${status?.cdpRunning ? 'bg-success animate-pulse' : 'bg-muted'}`} />
              <span className="font-semibold">专用 Chrome (CDP {status?.cdpPort || 9333})</span>
              <span className={`px-1.5 py-0.5 rounded text-[11px] ${status?.cdpRunning ? 'bg-success/10 text-success' : 'bg-surface-hover text-muted'}`}>
                {loading.status ? '检测中...' : status?.cdpRunning ? `在线 · ${status.openTabsCount ?? 0} 标签页` : status?.chromeInstalled === false ? '未安装 Chrome' : '未启动'}
              </span>
            </div>
            <div className="inline-flex flex-wrap items-center gap-2 text-secondary">
              <Sparkles className="w-3.5 h-3.5 text-accent shrink-0" /><span className="font-semibold">麦田发布助手插件</span>
              <span className="px-1.5 py-0.5 rounded text-[11px] bg-surface-subtle text-secondary">{status?.extensionInstalledInWorkspace === false ? '待就绪' : '已就绪'}</span>
              <button type="button" onClick={() => copyText(extPath, 'ext', '已复制麦田发布助手插件路径')} title={extPath} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-surface hover:bg-surface-hover text-secondary border border-strong"><CopyIco id="ext" /><span className="text-[11px]">复制插件路径</span></button>
            </div>
            <div className="inline-flex flex-wrap items-center gap-2 text-secondary">
              <FileText className="w-3.5 h-3.5 text-secondary shrink-0" /><span className="font-semibold">Obsidian 笔记库</span>
              <span className="text-[11px]">{status?.obsidianVaultDetected ? '已连接' : '未连接'}</span>
              <button type="button" onClick={() => copyText(obsPath, 'obs', '已复制 Obsidian 笔记库路径')} title={obsPath} className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-surface hover:bg-surface-hover text-[11px] text-secondary border border-strong"><span className="tabular-nums max-w-[140px] truncate">{obsPath}</span><CopyIco id="obs" /></button>
            </div>
            <button type="button" onClick={() => loadStatus()} title="刷新运行状态" className="p-1.5 rounded-lg bg-surface hover:bg-surface-hover text-muted hover:text-primary border border-subtle"><RefreshCw className={`w-3.5 h-3.5 ${loading.status ? 'animate-spin' : ''}`} /></button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={launching !== 'none'} onClick={() => launchChrome({ openLoginTabs: false }, '专用 Chrome 已启动并自动加载麦田发布助手插件')} className="px-3 py-1.5 btn-secondary"><Zap className="w-3.5 h-3.5" />{launching === 'chrome' ? '启动中...' : '启动专用 Chrome (自动加载麦田插件)'}</button>
            <button type="button" disabled={launching !== 'none' || !selectedPlatforms.length} onClick={() => launchChrome({ openLoginTabs: true }, '已检查创作者后台窗口，仅在平台要求时登录')} className="px-3 py-1.5 btn-secondary"><ExternalLink className="w-3.5 h-3.5" />{launching === 'login' ? '正在拉起...' : '打开所选平台后台'}</button>
            <button type="button" disabled={checkingLogins || !selectedPlatforms.length} onClick={handleCheckLogins} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-surface-subtle hover:bg-surface-hover disabled:opacity-50 text-primary border border-strong"><RefreshCw className={`w-3.5 h-3.5 ${checkingLogins ? 'animate-spin' : ''}`} />{checkingLogins ? '检测登录态中...' : '检查所选平台登录'}</button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-subtle text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-muted font-medium">登录状态</span>
            {[...PLATFORMS, GZH_META].filter(p => selectedPlatforms.includes(p.id)).map(p => {
              const st = loginCheck?.states?.[p.id] || (p.id === 'xhs' ? loginCheck?.states?.xiaohongshu : undefined);
              const checked = Boolean(loginCheck?.cdpRunning && st), ok = Boolean(st?.loggedIn);
              return (
                <span key={p.id} title={st?.note || st?.url || '点「检查所选平台登录」查看'} className="inline-flex items-center gap-1.5 py-1 text-[11px] font-medium text-secondary">
                  <span className={`w-1.5 h-1.5 rounded-full ${!checked ? 'bg-muted' : ok ? 'bg-success' : 'bg-warning'}`} />
                  <span>{p.shortLabel}</span><span className="text-muted">{!checked ? '待检测' : ok ? '已登录' : /未登录|扫码登录/.test(st?.note || '') && !/可能|异常/.test(st?.note || '') ? '需验证' : '未确认'}</span>
                </span>
              );
            })}
          </div>
          <span className="text-[11px] text-muted">只使用麦田专用浏览器{loginCheck?.checkedAt ? ` · 检测于 ${fmtTime(loginCheck.checkedAt)}` : ''}</span>
        </div>

        {/* Domestic China IP Routing Strip (Never touches host VPN) */}
        <div className="pt-2.5 border-t border-subtle space-y-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-secondary font-semibold">🌐 麦田浏览器分流</span>
              <select
                value={proxyCfg.mode}
                onChange={e => setProxyCfg(c => ({ ...c, mode: e.target.value as MaitianProxyMode }))}
                className="px-2.5 py-1 rounded-lg bg-surface border border-strong text-xs text-primary focus:outline-none"
              >
                <option value="bypass_domestic">国内域名优先直连</option>
                <option value="custom_domestic_proxy">国内域名使用指定代理</option>
                <option value="system_default">跟随系统默认网络</option>
              </select>
              {proxyCfg.mode === 'custom_domestic_proxy' && (
                <input
                  type="text"
                  value={proxyCfg.domesticProxy}
                  onChange={e => setProxyCfg(c => ({ ...c, domesticProxy: e.target.value }))}
                  placeholder="中国代理，如 192.168.1.88:8888 或 socks5://ip:port"
                  className="w-72 px-2.5 py-1 rounded-lg bg-surface border border-strong text-xs text-primary placeholder-slate-500 font-mono focus:outline-none"
                />
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" disabled={savingProxy || busy} onClick={() => handleSaveProxyAndRestart()} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600/90 hover:bg-indigo-500 disabled:opacity-50 text-white text-[11px] font-medium">
                <RefreshCw className={`w-3 h-3 ${savingProxy ? 'animate-spin' : ''}`} />{savingProxy ? '重启生效中...' : '应用并重启专用 Chrome'}
              </button>
              <button type="button" disabled={checkingIp} onClick={handleCheckExitIps} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-surface hover:bg-surface-hover disabled:opacity-50 text-primary border border-strong text-[11px] font-medium">
                <Search className="w-3 h-3" />{checkingIp ? '正在实测...' : '实测国内/海外出口 IP'}
              </button>
            </div>
          </div>
          {ipCheck && (
            <div className={`px-3 py-2 rounded-xl border text-[11px] space-y-1 ${ipCheck.verdict === 'ok_split' ? 'bg-emerald-950/40 border-emerald-700/60 text-emerald-200' : 'bg-amber-950/40 border-amber-700/60 text-amber-200'}`}>
              <div className="flex flex-wrap items-center gap-3 font-medium">
                <span>国内检测站：{ipCheck.domestic?.ok ? `${ipCheck.domestic.location} (${ipCheck.domestic.ip})` : ipCheck.domestic?.error || '未测到'}</span>
                <span className="opacity-50">|</span>
                <span>海外 (YT/X) 实测出口：{ipCheck.global?.ok ? `${ipCheck.global.location} (${ipCheck.global.ip})` : ipCheck.global?.error || '未测到'}</span>
              </div>
              <div className="opacity-90">{ipCheck.summary}</div>
            </div>
          )}
        </div>
            </div>
          </details>

          {/* X Articles Guide */}
          <div className="panel overflow-hidden">
            <button type="button" onClick={() => setXGuideOpen(v => !v)} className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-surface-hover">
              <div className="flex items-center gap-2 text-xs font-semibold text-secondary">
                <span className="px-2 py-0.5 rounded bg-surface-subtle border border-subtle text-secondary font-bold">𝕏 Articles</span>
                <span>「𝕏 长文（Obsidian / 母稿带图一键灌入）操作卡」</span>
              </div>
              {xGuideOpen ? <ChevronUp className="w-4 h-4 text-muted" /> : <ChevronDown className="w-4 h-4 text-muted" />}
            </button>
            {xGuideOpen && (
              <div className="px-4 pb-4 pt-2 border-t border-subtle grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                <div className="p-3 panel space-y-2">
                  <div className="font-semibold text-secondary">第 1 步 · 打开 X 长文编辑页与侧边栏</div>
                  <p className="text-muted text-[11px] leading-relaxed">在专用 Chrome 打开 <code className="text-primary">x.com/compose/articles</code>，打开右侧「麦田发布助手」切到「X 长文」。</p>
                  <button type="button" onClick={() => launchChrome({ openLoginTabs: false, urls: ['https://x.com/compose/articles'] }, '已在专用 Chrome 打开 X 长文编辑页')} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-surface-subtle hover:bg-surface-hover text-accent border border-subtle text-[11px]"><ExternalLink className="w-3 h-3" />在专用 Chrome 打开 X 长文页</button>
                </div>
                <div className="p-3 panel space-y-2">
                  <div className="font-semibold text-secondary">第 2 步 · 绑定本地 Obsidian 或母稿目录</div>
                  {[[DEF_OBS, 'obs-dir', '已复制 Obsidian 目录路径'], [DEF_POSTS, 'posts-dir', '已复制工作台 posts 目录路径']].map(([dir, k, msg]) => (
                    <button key={k} type="button" onClick={() => copyText(dir, k, msg)} className="w-full flex items-center justify-between px-2 py-1 rounded bg-surface hover:bg-surface-hover border border-subtle text-[11px] text-secondary tabular-nums"><span className="truncate">{dir}</span><CopyIco id={k} /></button>
                  ))}
                </div>
                <div className="p-3 panel space-y-2">
                  <div className="font-semibold text-secondary">第 3 步 · 预览结构并一键灌入草稿</div>
                  <p className="text-muted text-[11px] leading-relaxed">选中目标笔记（兼容 <code className="text-primary">![[图片]]</code> 与标准 Markdown），点击「插入到当前长文草稿」，只写草稿不点发布。</p>
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {/* SECTION 3: Exported Bundles */}
      {(activeTab === 'all' || activeTab === 'bundles') && (
        <section className="panel p-5 space-y-4">
          <div className="flex items-center justify-between gap-2 border-b border-subtle pb-3">
            <div>
              <h2 className="text-sm font-bold text-primary flex items-center gap-2"><FileText className="w-4 h-4 text-success" />已生成的发布工程包列表 ({bundles.length})</h2>
              <p className="text-xs text-muted mt-0.5">管理本地 <code className="text-secondary">data/maitian-bundles/</code> 下的标准工程包，支持一键拉起上传页与发后回填公开链接计入今日 KPI</p>
            </div>
            <button type="button" onClick={() => loadBundles()} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs bg-surface-subtle hover:bg-surface-hover text-primary border border-strong"><RefreshCw className={`w-3.5 h-3.5 ${loading.bundles ? 'animate-spin' : ''}`} />刷新列表</button>
          </div>
          {loading.bundles ? <div className="empty-state">正在扫描本地麦田工程包...</div>
            : !bundles.length ? <div className="py-8 text-center panel text-xs text-muted">还没有工程包，在「分发」选择原项目就能准备。</div>
            : (
            <div className="space-y-3">
              {bundles.map(b => {
                const vars = safeProjects.find(p => p.id === b.projectId)?.variants || [];
                const isKpiOpen = kpi.dir === b.bundleDir, isJsonOpen = expandedDir === b.bundleDir;
                return (
                  <div key={b.bundleDir || b.projectId} className="p-4 panel space-y-3 text-xs">
                    <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
                      <div className="space-y-1.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-sm text-primary truncate">{b.projectTitle}</span>
                          {b.episode !== undefined && <span className="px-2 py-0.5 rounded bg-surface-subtle text-secondary border border-subtle text-[11px] tabular-nums">EP.{b.episode}</span>}
                          {b.schedule && <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-surface-subtle text-secondary border border-subtle text-[11px]"><Clock className="w-3 h-3" />定时 {b.schedule}</span>}
                          {b.updatedAt && <span className="text-[11px] text-muted">更新于 {fmtTime(b.updatedAt)}</span>}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] ${b.hasVideo ? 'bg-success/10 border-subtle text-success' : 'bg-surface-hover border-strong text-muted'}`}><Video className="w-3 h-3" />{b.hasVideo ? '成片就绪' : '无成片.mp4'}</span>
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] ${b.coversCopied.length ? 'bg-surface-subtle border-subtle text-secondary' : 'bg-surface-hover border-strong text-muted'}`}><ImageIcon className="w-3 h-3" />封面 {b.coversCopied.length} 张</span>
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] ${b.validation.valid ? 'bg-success/10 border-subtle text-success' : 'bg-danger/10 border-subtle text-danger'}`}>{b.validation.valid ? <><CheckCircle2 className="w-3 h-3" /> 校验通过</> : <><AlertCircle className="w-3 h-3" /> {b.validation.errors.length} 项错误</>}</span>
                          {b.platforms.map(pk => <span key={pk} className="px-2 py-0.5 rounded bg-surface-hover text-secondary text-[11px]">{getPlatMeta(pk)?.shortLabel || pk}</span>)}
                        </div>
                        <div className="flex items-center gap-2 pt-0.5">
                          <code className="px-2 py-0.5 rounded bg-surface-subtle border border-subtle text-[11px] text-muted font-mono truncate max-w-xl">{b.bundleDir}</code>
                          <button type="button" onClick={() => copyText(b.bundleDir, `dir-${b.bundleDir}`, '已复制工程包目录路径')} className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-surface-subtle hover:bg-surface-hover text-secondary text-[11px] shrink-0"><CopyIco id={`dir-${b.bundleDir}`} />复制目录</button>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {b.publishJson && <button type="button" onClick={() => setExpandedDir(isJsonOpen ? null : b.bundleDir)} className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-surface-subtle hover:bg-surface-hover text-secondary border border-strong text-xs"><Eye className="w-3.5 h-3.5" />{isJsonOpen ? '收起详情' : '查看配置'}</button>}
                        <button type="button" onClick={() => { choose('b:' + b.bundleDir); setActiveTab('compile'); window.scrollTo({ top: 0 }); }} className="btn-primary px-3 py-1.5">用这份分发</button>
                        <button type="button" disabled={busy || openingDir === b.bundleDir || !b.platforms.length} onClick={() => handleOpenPublish(b.bundleDir, b.platforms)} className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-surface-subtle hover:bg-surface-hover disabled:opacity-50 text-primary border border-strong font-medium text-xs"><Send className="w-3.5 h-3.5" />{openingDir === b.bundleDir ? '拉起中...' : '仅开上传页'}</button>
                        <button type="button" onClick={() => openKpiRow(b)} className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-medium text-xs border ${isKpiOpen ? 'btn-primary border-accent' : 'bg-success/10 hover:bg-surface-hover text-success border-subtle'}`}><CheckCircle2 className="w-3.5 h-3.5" />回填已发布链接计入 KPI</button>
                      </div>
                    </div>
                    {isJsonOpen && (
                      <div className="pt-2 border-t border-subtle space-y-2">
                        {b.validation.errors.length > 0 && <div className="p-2.5 rounded-lg bg-danger/10 border border-subtle text-[11px] text-danger">{b.validation.errors.join('；')}</div>}
                        {b.publishJson && <pre className="max-h-48 overflow-auto p-3 rounded-lg bg-surface-subtle border border-subtle text-[11px] text-secondary font-mono">{JSON.stringify(b.publishJson, null, 2)}</pre>}
                      </div>
                    )}
                    {isKpiOpen && (
                      <div className="pt-3 border-t border-subtle bg-surface-subtle -mx-4 -mb-4 px-4 py-3 rounded-b-xl space-y-2.5">
                        <div className="text-[11px] font-semibold text-success">回填已发布作品公开链接（写入发布台账、计入今日 KPI，并纳入下方长势自动采集队列）：</div>
                        {!vars.length ? (
                          <div className="flex items-center justify-between gap-2 text-[11px] text-secondary">
                            <span>该项目尚未建立平台子版本，请先前往项目工坊生成对应平台版本后再回填确认。</span>
                            {onJumpToProject && b.projectId && <button type="button" onClick={() => onJumpToProject(b.projectId)} className="px-2.5 py-1 rounded-lg bg-surface-subtle border border-subtle text-accent shrink-0">前往项目工坊</button>}
                          </div>
                        ) : (
                          <div className="flex flex-col md:flex-row items-stretch md:items-center gap-2">
                            <select value={kpi.variantId} onChange={e => setKpi(k => ({ ...k, variantId: e.target.value }))} className="md:w-64 px-3 py-2 rounded-lg bg-surface-subtle border border-strong text-xs text-primary">
                              {vars.map(v => <option key={v.id} value={v.id}>{WB_NAMES[v.platform] || v.platform} · {v.title || v.format} ({v.status === 'published' ? '已发布' : '待回填'})</option>)}
                            </select>
                            <input type="url" placeholder="粘贴已发布作品公开链接，如 https://www.bilibili.com/video/BV..." value={kpi.url} onChange={e => setKpi(k => ({ ...k, url: e.target.value }))} className="flex-1 px-3 py-2 rounded-lg bg-surface-subtle border border-strong text-xs text-primary" />
                            <div className="flex items-center gap-2">
                              <button type="button" disabled={kpi.busy} onClick={() => handleConfirmKpi(b)} className="px-3.5 py-2 btn-primary shrink-0">{kpi.busy ? '确认中...' : '确认回填计入 KPI'}</button>
                              <button type="button" onClick={() => setKpi(k => ({ ...k, dir: null }))} className="px-2.5 py-2 rounded-lg bg-surface-subtle hover:bg-surface-hover text-secondary text-xs">取消</button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* SECTION 4: Analytics & Post Metrics */}
      {(activeTab === 'all' || activeTab === 'analytics') && (
        <section className="panel p-5 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 border-b border-subtle pb-3.5">
            <div>
              <h2 className="text-sm font-bold text-primary flex items-center gap-2"><TrendingUp className="w-4 h-4 text-secondary" />全平台长势监控（真实粉丝与单篇播放互动采集）</h2>
              <p className="text-xs text-muted mt-0.5">通过本地只读 CDP 巡检六大创作者后台总粉丝与净增，并自动回访已回填公开链接采集真实播放与互动{analytics.updatedAt ? ` · 最近采集：${fmtTime(analytics.updatedAt)}` : ''}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input type="text" placeholder="可选：X 账号 Handle (如 czzzzzzJ_)" value={xHandle} onChange={e => setXHandle(e.target.value)} className="w-52 px-3 py-1.5 rounded-lg bg-surface-subtle border border-strong text-xs text-primary" />
              <button type="button" disabled={collecting} onClick={handleCollectAnalytics} className="px-3.5 py-1.5 btn-primary">
                <RefreshCw className={`w-3.5 h-3.5 ${collecting ? 'animate-spin' : ''}`} />{collecting ? '正在从后台只读采集中...' : '立即从创作者后台采集粉丝与播放量'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6 gap-3">
            {PLATFORMS.map(p => {
              const st = analytics.followers?.[p.id] || (p.id === 'xhs' ? analytics.followers?.xiaohongshu : undefined) || (p.id === 'x' ? analytics.followers?.twitter : undefined);
              const net = st?.todayNet ?? null;
              return (
                <div key={p.id} className="p-3.5 panel flex flex-col justify-between gap-2">
                  <div className="flex items-center justify-between"><span className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold ${p.accent}`}>{p.shortLabel}</span><span className="text-[11px] text-muted">{st?.collectedAt ? fmtTime(st.collectedAt) : '待采集'}</span></div>
                  <div className="my-1"><div className="text-xl font-bold tracking-tight text-primary">{st?.total != null ? st.total.toLocaleString('zh-CN') : '--'}</div><div className="text-[11px] text-muted">总粉丝数</div></div>
                  <div className="pt-2 border-t border-subtle flex items-center justify-between text-[11px]">
                    <span className="text-muted">今日净增</span>
                    {net == null ? <span className="text-muted">--</span> : net > 0 ? <span className="font-semibold text-success">+{net}</span> : net < 0 ? <span className="font-semibold text-danger">{net}</span> : <span className="text-secondary">0 持平</span>}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Single-Post Lookup */}
          <div className="p-4 panel space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div>
                <div className="text-xs font-bold text-primary flex items-center gap-1.5"><Search className="w-3.5 h-3.5 text-secondary" />单篇帖子即时查数（支持公众号 / 小红书 / B站 / 抖音 / 视频号 / YouTube / X）</div>
                <p className="text-[11px] text-muted mt-0.5">直接粘贴任意单条公开链接即可通过专用 Chrome 拉取后台深度数据，结果自动存入下方明细表</p>
              </div>
              {detectedPlat && <span className="self-start sm:self-auto px-2.5 py-1 rounded-lg bg-success/10 border border-subtle text-success text-[11px] font-medium shrink-0">已识别平台：{detectedPlat}</span>}
            </div>
            <div className="flex flex-col lg:flex-row gap-2">
              <input type="url" placeholder="粘贴单篇帖子链接，如 https://mp.weixin.qq.com/s/... 或 https://www.xiaohongshu.com/explore/..." value={single.url} onChange={e => setSingle(s => ({ ...s, url: e.target.value }))} onKeyDown={e => e.key === 'Enter' && !single.querying && handleQuerySinglePost()} className="flex-1 px-3 py-2 rounded-lg bg-surface-subtle border border-strong text-xs text-primary" />
              <input type="text" placeholder="可选：标题关键词（视频号/老帖兜底匹配）" value={single.title} onChange={e => setSingle(s => ({ ...s, title: e.target.value }))} onKeyDown={e => e.key === 'Enter' && !single.querying && handleQuerySinglePost()} className="lg:w-64 px-3 py-2 rounded-lg bg-surface-subtle border border-strong text-xs text-primary" />
              <button type="button" disabled={single.querying} onClick={() => handleQuerySinglePost()} className="px-4 py-2 btn-primary shrink-0"><Search className={`w-3.5 h-3.5 ${single.querying ? 'animate-pulse' : ''}`} />{single.querying ? '正在读取后台数据...' : '查这条帖子数据'}</button>
            </div>

            {single.result && (
              <div className="pt-2 border-t border-subtle space-y-2.5">
                {single.result.loginRequired && (
                  <div className="p-3 rounded-xl bg-surface-subtle border border-subtle flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs text-secondary">
                    <span className="flex items-start gap-2"><AlertTriangle className="w-4 h-4 text-warning shrink-0 mt-0.5" />{single.result.error || '该平台创作者后台未登录，扫码登录后可获取完整后台数据'}</span>
                    {single.result.loginUrl && <button type="button" disabled={launching !== 'none'} onClick={() => launchChrome({ openLoginTabs: false, urls: [single.result!.loginUrl!] }, '已在麦田专用 Chrome 打开登录页，扫码完成后再点一次查询即可')} className="px-3 py-1.5 rounded-lg bg-warning/10 hover:bg-surface-hover border border-subtle text-warning font-medium text-[11px] shrink-0">在专用 Chrome 打开登录页</button>}
                  </div>
                )}
                {!single.result.loginRequired && !single.result.metric && single.result.error && (
                  <div className="p-3 rounded-xl bg-danger/10 border border-subtle flex items-center gap-2 text-xs text-danger"><AlertCircle className="w-4 h-4 text-danger shrink-0" />{single.result.error}</div>
                )}
                {single.result.metric && (() => {
                  const m = single.result!.metric!;
                  const pm = getPlatMeta(m.platform);
                  const ch = m.extra?.channels && typeof m.extra.channels === 'object' ? (m.extra.channels as Record<string, string>) : null;
                  const cells: Array<[string, string, string]> = [
                    ...(m.impressions != null ? [['曝光', fmtNum(m.impressions), 'text-primary'] as [string, string, string]] : []),
                    [m.platform === 'gzh' ? '阅读人数' : '观看 / 播放', fmtNum(m.views), 'text-primary'],
                    ...(m.ctr ? [[m.platform === 'gzh' ? '送达阅读率' : '封面点击率', m.ctr, 'text-accent'] as [string, string, string]] : []),
                    ...(m.completionRate ? [['完读率', m.completionRate, 'text-secondary'] as [string, string, string]] : []),
                    ...(m.avgReadDuration ? [[m.platform === 'gzh' ? '平均阅读时长' : '人均观看时长', m.avgReadDuration, 'text-primary'] as [string, string, string]] : []),
                    ['点赞', fmtNum(m.likes), 'text-secondary'],
                    ...(m.recommends != null ? [['推荐 / 喜欢', fmtNum(m.recommends), 'text-primary'] as [string, string, string]] : []),
                    [m.platform === 'gzh' ? '留言' : '评论', fmtNum(m.comments), 'text-accent'],
                    ['收藏', fmtNum(m.favorites), 'text-secondary'], ['分享 / 转发', fmtNum(m.shares), 'text-secondary'],
                    ...(m.newFollowers != null ? [['新增关注 / 涨粉', `+${m.newFollowers}`, 'text-secondary'] as [string, string, string]] : []),
                    ...(m.sentTotal != null ? [['群发送达人数', fmtNum(m.sentTotal), 'text-secondary'] as [string, string, string]] : []),
                  ];
                  return (
                    <div className="p-3.5 rounded-xl bg-surface-subtle border border-subtle space-y-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${pm?.accent || 'bg-surface-hover border-strong text-secondary'}`}>{pm?.label || m.platform}</span>
                          <span className="font-bold text-sm text-primary truncate max-w-xl" title={m.title}>{m.title || '未命名帖子'}</span>
                          {m.accountName && <span className="text-[11px] text-muted">· {m.accountName}</span>}
                          {m.publishedAt && <span className="text-[11px] text-muted">发布于 {m.publishedAt}</span>}
                        </div>
                        <a href={m.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline">打开原帖 <ExternalLink className="w-3 h-3" /></a>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2">
                        {cells.map(([l, v, c]) => <div key={l} className="p-2.5 rounded-lg bg-surface border border-subtle"><div className="text-[11px] text-muted">{l}</div><div className={`text-base font-bold tabular-nums mt-0.5 ${c}`}>{v}</div></div>)}
                      </div>
                      {ch && Object.keys(ch).length > 0 && <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px] text-muted"><span className="text-muted">阅读来源：</span>{Object.entries(ch).map(([k, v]) => <span key={k} className="px-2 py-0.5 rounded bg-surface border border-subtle text-secondary">{k} {v}</span>)}</div>}
                      {m.note && <div className="text-[11px] text-muted flex items-center gap-1.5"><Info className="w-3.5 h-3.5 text-muted shrink-0" />{m.note}</div>}
                    </div>
                  );
                })()}
              </div>
            )}
          </div>

          {/* Post Metrics Table */}
          <div className="space-y-2.5 pt-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-primary flex items-center gap-2">
                <span>单篇已发布作品播放与互动明细 ({filteredMetrics.length})</span>
                {loading.analytics && <span className="text-muted font-normal">加载中...</span>}
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {[['all', '全部'], ['gzh', '公众号'], ...PLATFORMS.map(p => [p.id, p.shortLabel])].map(([id, label]) => (
                  <button key={id} type="button" onClick={() => setMetricsFilter(id)} className={`px-2.5 py-1 rounded-lg text-[11px] ${metricsFilter === id ? 'bg-surface-hover text-primary font-medium' : 'text-muted hover:text-primary'}`}>{label}</button>
                ))}
              </div>
            </div>
            {!filteredMetrics.length ? (
              <div className="py-7 px-4 text-center panel text-xs text-muted">暂无已采集的作品互动明细。可直接在上方「单篇帖子即时查数」粘贴链接秒查，或在工程包列表回填已发布链接后统一采集。</div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-subtle">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-surface text-muted border-b border-subtle text-[11px]">
                      {[['平台', ''], ['作品标题 & 深度指标', ''], ['阅读 / 播放', 'text-right'], ['点赞', 'text-right'], ['评论 / 留言', 'text-right'], ['收藏', 'text-right'], ['转发', 'text-right'], ['操作', ''], ['采集时间', 'text-right']].map(([h, a]) => <th key={h} className={`py-2.5 px-3 font-medium ${a}`}>{h}</th>)}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-subtle bg-surface-subtle">
                    {filteredMetrics.map((item, idx) => {
                      const pm = getPlatMeta(item.platform);
                      const isRef = single.refreshingUrl === item.url;
                      return (
                        <tr key={item.url || item.variantId || idx} className="hover:bg-surface-hover">
                          <td className="py-2.5 px-3 whitespace-nowrap align-top"><span className={`px-2 py-0.5 rounded border text-[11px] font-medium ${pm?.accent || 'bg-surface-hover border-strong text-secondary'}`}>{pm?.shortLabel || item.platform}</span></td>
                          <td className="py-2.5 px-3 max-w-[320px] align-top">
                            <div className="font-medium text-primary truncate" title={item.title}>{item.title || '未命名作品'}</div>
                            <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[11px]">
                              {item.impressions != null && <span className="px-1.5 py-0.5 rounded bg-surface-hover text-secondary tabular-nums">曝光 {fmtNum(item.impressions)}</span>}
                              {item.ctr && <span className="px-1.5 py-0.5 rounded bg-accent-soft border border-subtle text-accent tabular-nums">{item.platform === 'gzh' ? '送达读' : '点击率'} {item.ctr}</span>}
                              {item.completionRate && <span className="px-1.5 py-0.5 rounded bg-surface-subtle border border-subtle text-secondary tabular-nums">完读 {item.completionRate}</span>}
                              {item.avgReadDuration && <span className="px-1.5 py-0.5 rounded bg-surface-hover text-secondary tabular-nums">均读 {item.avgReadDuration}</span>}
                              {item.recommends != null && <span className="px-1.5 py-0.5 rounded bg-surface-subtle border border-subtle text-secondary tabular-nums">推荐 {item.recommends}</span>}
                              {item.newFollowers != null && item.newFollowers > 0 && <span className="px-1.5 py-0.5 rounded bg-surface-subtle border border-subtle text-secondary tabular-nums">涨粉 +{item.newFollowers}</span>}
                              {item.publishedAt && <span className="text-muted">{item.publishedAt}</span>}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-primary align-top">{fmtNum(item.views)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-secondary align-top">{fmtNum(item.likes)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-secondary align-top">{fmtNum(item.comments)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-secondary align-top">{fmtNum(item.favorites)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-secondary align-top">{fmtNum(item.shares)}</td>
                          <td className="py-2.5 px-3 whitespace-nowrap align-top">
                            {item.url ? (
                              <div className="inline-flex items-center gap-1">
                                <button type="button" disabled={Boolean(single.refreshingUrl)} onClick={() => handleQuerySinglePost(item.url, item.title)} className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-surface-subtle hover:bg-surface-hover disabled:opacity-50 text-primary text-[11px]" title="立即重查最新数据"><RefreshCw className={`w-3 h-3 ${isRef ? 'animate-spin' : ''}`} />{isRef ? '查询中' : '重查'}</button>
                                <a href={item.url} target="_blank" rel="noopener noreferrer" className="p-1 rounded hover:bg-surface-hover text-accent hover:underline" title="打开原帖链接"><ExternalLink className="w-3.5 h-3.5" /></a>
                                <button type="button" onClick={() => copyText(item.url, `m-${idx}`, '已复制作品公开链接')} className="p-1 rounded hover:bg-surface-hover text-muted hover:text-primary" title="复制公开链接"><CopyIco id={`m-${idx}`} /></button>
                                <button type="button" onClick={() => handleDeleteMetric(item.url)} className="p-1 rounded hover:bg-surface-hover text-muted hover:text-danger" title="从列表移除"><Trash2 className="w-3 h-3" /></button>
                              </div>
                            ) : <span className="text-muted">--</span>}
                          </td>
                          <td className="py-2.5 px-3 text-right text-[11px] text-muted whitespace-nowrap align-top">{item.collectedAt ? fmtTime(item.collectedAt) : '--'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
};

export default MaitianStudio;
