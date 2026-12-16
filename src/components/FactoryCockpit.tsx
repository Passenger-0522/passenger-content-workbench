import { PageHeader } from './ui/PageHeader';
import React, { useEffect, useState, useCallback } from 'react';
import { Zap, Radar, Search, Cpu, Sparkles, Check, X, RefreshCw, ArrowUpRight, ShieldCheck, GitCommit, Flame, Send, ChevronRight, Clock, ExternalLink, Globe, BookOpen, Trash2 } from 'lucide-react';
import { api } from '../api';
import type { ContentProject } from '../types';

interface Props {
  projects: ContentProject[];
  onRefreshProjects: () => void;
  onOpenInMaitian: (projectId: string) => void;
  onOpenProject: (projectId: string) => void;
}

type Mode = 'daily' | 'research' | 'compile' | 'evolve';
const PLATFORMS = [
  { id: 'x', label: '𝕏 推特' },
  { id: 'xiaohongshu', label: '小红书' },
  { id: 'gzh', label: '公众号' },
  { id: 'douyin', label: '抖音' },
  { id: 'channels', label: '视频号' },
] as const;

const REJECT_REASONS = ['太水/无干货', '跟人设无关', '国内已烂大街', '无商业变现价值'];
const TREND_META: Record<string, { label: string; cls: string }> = {
  new: { label: '新事件', cls: 'bg-surface-subtle text-secondary border-subtle' },
  rising: { label: '飙升', cls: 'bg-accent-soft text-accent border-subtle' },
  followup: { label: '新进展', cls: 'bg-surface-subtle text-secondary border-subtle' },
  cooling: { label: '旧题降权', cls: 'bg-surface text-muted border-subtle' },
};

export const FactoryCockpit: React.FC<Props> = ({ projects, onRefreshProjects, onOpenInMaitian, onOpenProject }) => {
  const [mode, setMode] = useState<Mode>('daily');
  const [overview, setOverview] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [statusMsg, setStatusMsg] = useState('');

  // Mode A: Daily Auto-Hunter (你每天自动帮我找选题，我来选)
  const [hunterEnabled, setHunterEnabled] = useState(true);
  const [hunterHour, setHunterHour] = useState(7);
  const [hunterMin, setHunterMin] = useState(30);
  const [tracksInput, setTracksInput] = useState('AI Agent, Claude Gemini Codex, 一人公司 独立开发, 跨境出海 自动化');
  const [includeTikHub, setIncludeTikHub] = useState(false);
  const [sweeping, setSweeping] = useState(false);
  const [sweepMeta, setSweepMeta] = useState<any>(null);
  const [activeIdx, setActiveIdx] = useState(0);
  const [angleInput, setAngleInput] = useState('');
  const [banKeyword, setBanKeyword] = useState('');
  const [sourcePreview, setSourcePreview] = useState<any>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [researchPreviewUrl, setResearchPreviewUrl] = useState<string | null>(null);
  const [researchPreviewData, setResearchPreviewData] = useState<any>(null);
  const [showSavedExemplars, setShowSavedExemplars] = useState(false);

  // Mode B: On-Demand Custom Topic Deep Research (我自己想一个选题，你去全网搜)
  const [customTopic, setCustomTopic] = useState('');
  const [researching, setResearching] = useState(false);
  const [dossier, setDossier] = useState<any>(null);
  const [researchAngle, setResearchAngle] = useState('');
  const [adopting, setAdopting] = useState(false);

  // Tab 3: 100x Parallel Compiler & Edit-Diff Lab
  const [selectedProjectId, setSelectedProjectId] = useState<string>(projects[0]?.id || '');
  const [selectedPlatforms, setSelectedPlatforms] = useState<string[]>(['x', 'xiaohongshu', 'gzh', 'douyin', 'channels']);
  const [compileAngle, setCompileAngle] = useState('');
  const [useGeminiModel, setUseGeminiModel] = useState(true);
  const [geminiModel, setGeminiModel] = useState('gemini-4-hydrogen');
  const [compiling, setCompiling] = useState(false);
  const [compileResult, setCompileResult] = useState<any>(null);
  const [activeVariantIdx, setActiveVariantIdx] = useState(0);
  const [editedText, setEditedText] = useState('');
  const [distilling, setDistilling] = useState(false);

  const loadOverview = useCallback(async () => {
    try {
      const data = await api.getFactoryOverview();
      setOverview(data);
      if (data?.hunter) {
        setHunterEnabled(Boolean(data.hunter.enabled));
        setHunterHour(Number(data.hunter.scheduledHour ?? 7));
        setHunterMin(Number(data.hunter.scheduledMinute ?? 30));
        if (Array.isArray(data.hunter.tracks) && data.hunter.tracks.length) {
          setTracksInput(data.hunter.tracks.join(', '));
        }
        setIncludeTikHub(Boolean(data.hunter.includeTikHub));
      }
    } catch (e: any) {
      setStatusMsg(e.message || '加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadOverview(); }, [loadOverview]);
  useEffect(() => {
    if (!selectedProjectId && projects[0]?.id) setSelectedProjectId(projects[0].id);
  }, [projects, selectedProjectId]);

  const signals: any[] = overview?.signals || [];
  const proposals: any[] = overview?.proposals || [];
  const pendingProposals = proposals.filter((p: any) => p.status === 'pending');
  const currentSignal = signals[Math.min(activeIdx, Math.max(0, signals.length - 1))];

  useEffect(() => {
    setSourcePreview(null);
    setPreviewError('');
  }, [currentSignal?.id]);

  const handleLoadSourcePreview = async (url?: string, storyUrl?: string) => {
    if (!url && !storyUrl) return;
    setPreviewLoading(true);
    setPreviewError('');
    try {
      const res = await api.previewFactorySource({ url, storyUrl });
      setSourcePreview(res.preview);
    } catch (e: any) {
      setPreviewError(e.message || '站内抓取失败，请直接点击「打开原网站」阅读');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleLoadResearchEvidencePreview = async (ev: any) => {
    const key = ev.url || ev.storyUrl;
    if (!key) return;
    if (researchPreviewUrl === key) {
      setResearchPreviewUrl(null);
      setResearchPreviewData(null);
      return;
    }
    setResearchPreviewUrl(key);
    setResearchPreviewData({ loading: true });
    try {
      const res = await api.previewFactorySource({ url: ev.url, storyUrl: ev.storyUrl });
      setResearchPreviewData(res.preview);
    } catch (e: any) {
      setResearchPreviewData({ error: e.message || '抓取失败，请直接点击原网页链接阅读' });
    }
  };

  const handleRemoveExemplar = async (id: string) => {
    try {
      const res = await api.removeVoiceExemplar(id);
      setStatusMsg(`已从 write-like-me 范本库移除该条（当前剩余 ${res.totalExemplars} 条）`);
      await loadOverview();
    } catch (e: any) {
      setStatusMsg(e.message);
    }
  };

  const getDomainLabel = (u?: string) => {
    try { return u ? new URL(u).hostname.replace(/^www\./, '') : ''; } catch { return ''; }
  };

  const handleSaveHunterConfig = async () => {
    const tracks = tracksInput.split(/[,，\n]+/).map(s => s.trim()).filter(Boolean);
    try {
      await api.saveFactoryHunterConfig({ enabled: hunterEnabled, scheduledHour: hunterHour, scheduledMinute: hunterMin, tracks, includeTikHub });
      setStatusMsg(`⏰ 已保存每日自动寻题计划：每天 ${String(hunterHour).padStart(2, '0')}:${String(hunterMin).padStart(2, '0')}（北京时间）自动拉取 ${tracks.length} 个赛道`);
      await loadOverview();
    } catch (e: any) {
      setStatusMsg(e.message);
    }
  };

  const handleRunDailyHunt = async () => {
    setSweeping(true); setStatusMsg('');
    const tracks = tracksInput.split(/[,，\n]+/).map(s => s.trim()).filter(Boolean);
    try {
      const res = await api.runFactoryIntelSweep({ tracks, includeTikHub });
      setSweepMeta(res);
      setActiveIdx(0);
      setStatusMsg(`🔥 今日自动寻题完成 (${res.durationMs}ms)：全网新捞回 ${res.addedCount} 条一手热点，当前待选 ${res.totalPending} 条`);
      await loadOverview();
    } catch (e: any) {
      setStatusMsg(e.message || '寻题失败');
    } finally {
      setSweeping(false);
    }
  };

  const handleTriage = useCallback(async (decision: 'accept' | 'reject', reason?: string) => {
    if (!currentSignal) return;
    try {
      const res = await api.triageFactorySignal(currentSignal.id, {
        decision, userAngle: angleInput, rejectReason: reason, banKeyword: decision === 'reject' ? banKeyword : undefined,
      });
      setAngleInput(''); setBanKeyword('');
      if (decision === 'accept' && res.project) {
        setSelectedProjectId(res.project.id);
        setStatusMsg(`✅ 已选定立项「${res.project.title}」并同步反哺 taste-filter Skill`);
        onRefreshProjects();
      } else {
        setStatusMsg(`🚫 已跳过并记录品味样本${res.proposals?.length ? `（生成 ${res.proposals.length} 条进化提案）` : ''}`);
      }
      await loadOverview();
    } catch (e: any) {
      setStatusMsg(e.message);
    }
  }, [currentSignal, angleInput, banKeyword, loadOverview, onRefreshProjects]);

  useEffect(() => {
    if (mode !== 'daily') return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.metaKey || e.ctrlKey) return;
      const k = e.key.toLowerCase();
      if (k === 'j') setActiveIdx(i => Math.min(Math.max(0, signals.length - 1), i + 1));
      else if (k === 'k') setActiveIdx(i => Math.max(0, i - 1));
      else if (k === 'y' && currentSignal) handleTriage('accept');
      else if (k === 'n' && currentSignal) handleTriage('reject', '键盘速毙');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode, signals.length, currentSignal, handleTriage]);

  // Mode B handlers
  const handleResearchTopic = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!customTopic.trim()) return;
    setResearching(true); setStatusMsg('');
    try {
      const res = await api.researchCustomTopic(customTopic.trim(), { includeTikHub });
      setDossier(res.dossier);
      setResearchAngle(res.dossier?.suggestedAngles?.[0]?.angleText || '');
      setStatusMsg(`🔎 专题「${res.dossier.topic}」全网深搜完成 (${res.dossier.durationMs}ms)：海外 ${res.dossier.overseasEvidence.length} 条 · 国内 ${res.dossier.domesticEvidence.length} 条`);
    } catch (e: any) {
      setStatusMsg(e.message || '深搜失败');
    } finally {
      setResearching(false);
    }
  };

  const handleAdoptDossier = async (jumpToCompile: boolean) => {
    if (!dossier) return;
    setAdopting(true);
    try {
      const evidence = [...(dossier.overseasEvidence || []), ...(dossier.domesticEvidence || [])];
      const res = await api.adoptResearchDossier({ topic: dossier.topic, userAngle: researchAngle, evidence });
      setSelectedProjectId(res.project.id);
      setCompileAngle(researchAngle);
      onRefreshProjects();
      setStatusMsg(`✅ 已带着 ${evidence.length} 条全网一手证据立项「${res.project.title}」`);
      if (jumpToCompile) {
        setMode('compile');
        const compiled = await api.compileFactoryParallel({
          projectId: res.project.id,
          userAngle: researchAngle,
          platforms: selectedPlatforms,
          useModel: useGeminiModel && Boolean(overview?.geminiCli?.available),
          model: geminiModel,
        });
        setCompileResult(compiled);
        setActiveVariantIdx(0);
        setEditedText(compiled.variants?.[0]?.content || '');
        setStatusMsg(`⚡ 立项并 100x 并发编译完成 (${compiled.totalDurationMs}ms)，${compiled.variantCount} 平台全部通过门禁！`);
        onRefreshProjects();
      }
    } catch (e: any) {
      setStatusMsg(e.message);
    } finally {
      setAdopting(false);
    }
  };

  // Tab 3 Compile & Diff handlers
  const handleCompile = async (exportMaitian = false) => {
    if (!selectedProjectId) return;
    setCompiling(true); setStatusMsg('');
    try {
      const res = await api.compileFactoryParallel({
        projectId: selectedProjectId,
        userAngle: compileAngle,
        platforms: selectedPlatforms,
        useModel: useGeminiModel && Boolean(overview?.geminiCli?.available),
        model: geminiModel,
        exportMaitian,
      });
      setCompileResult(res);
      setActiveVariantIdx(0);
      setEditedText(res.variants?.[0]?.content || '');
      setStatusMsg(`⚡ ${res.variantCount} 平台全并发编译完成，仅耗时 ${res.totalDurationMs}ms（门禁：${res.allGatesGreen ? '全部绿灯' : '需微调'}）`);
      onRefreshProjects();
    } catch (e: any) {
      setStatusMsg(e.message || '编译失败');
    } finally {
      setCompiling(false);
    }
  };

  const activeCompiled = compileResult?.variants?.[activeVariantIdx];

  const handleSaveAndDistillDiff = async () => {
    if (!activeCompiled) return;
    setDistilling(true);
    try {
      const res = await api.recordFactoryEditDiff({
        aiDraft: activeCompiled.aiDraftSnapshot,
        userFinal: editedText,
        platform: activeCompiled.platform,
        projectId: compileResult.projectId,
        variantId: activeCompiled.variantId,
        hookType: activeCompiled.hookUsed,
      });
      setStatusMsg(`🧬 定稿已保存！捕获 ${res.event?.vocabSwaps?.length || 0} 条口语替换、${res.event?.deletedPhrases?.length || 0} 条删词，生成 ${res.proposals?.length || 0} 条 write-like-me 进化提案`);
      await loadOverview();
      onRefreshProjects();
    } catch (e: any) {
      setStatusMsg(e.message);
    } finally {
      setDistilling(false);
    }
  };

  const handleApplyProposal = async (id: string) => {
    try {
      const res = await api.applyEvolutionProposal(id);
      setStatusMsg(`🚀 进化已写入 .agents/skills/（新版本 v${res.newVersion}），工作台与 CLI 全端已同步！`);
      await loadOverview();
      if (res.spinoutProject) onRefreshProjects();
    } catch (e: any) {
      setStatusMsg(e.message);
    }
  };

  const handleDismissProposal = async (id: string) => {
    await api.dismissEvolutionProposal(id);
    await loadOverview();
  };

  const handleAnalyzeTelemetry = async () => {
    const res = await api.analyzeFactoryTelemetry();
    setStatusMsg(`📊 已分析 ${res.evaluatedPosts} 篇麦田实测数据（中位互动 ${res.medianEngagement}），新发现 ${res.proposals?.length || 0} 条爆款裂变提案`);
    await loadOverview();
  };

  const skills = overview?.skills;
  const hunter = overview?.hunter;

  return (
    <div className="studio-page">
      <PageHeader eyebrow="自治工厂 · 双模式寻题与 Skill 进化" title="100x 自治内容工厂"
        description="每天自动从全网筛选候选选题，也可以输入自己的点子发起专题深搜。" />
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[11px] text-muted">
          <span>
            taste-filter v{skills?.tasteFilter?.version ?? 1}{skills?.selectBench?.total > 0 ? ` · SelectBench 准确 ${skills.selectBench.accuracy}%` : ''}
          </span>
          <span>
            write-like-me v{skills?.writeLikeMe?.version ?? 1} ({skills?.writeLikeMe?.vocabSwaps?.length ?? 0} 替换 / {skills?.writeLikeMe?.goldenExemplars?.length ?? 0} 范例)
          </span>
          <span>
            viral-playbook v{skills?.viralPlaybook?.version ?? 1}
          </span>
          {overview?.geminiCli?.available && (
            <span>
              Gemini API 已连通（{overview.geminiCli.authSource} · {overview.geminiCli.maskedKey || 'Keychain'}）
            </span>
          )}
        </div>
        <div className="segments">
          {([
            ['daily', `① 每日自动找选题 (${signals.length})`, Radar],
            ['research', '② 我想选题 · 全网深搜', Search],
            ['compile', '③ 并发编译与改稿训练', Cpu],
            ['evolve', `④ Skill 复利进化 (${pendingProposals.length})`, Sparkles],
          ] as const).map(([k, label, Icon]) => (
            <button
              key={k}
              onClick={() => setMode(k)}
              aria-pressed={mode === k} className="segment"
            >
              <Icon className="w-3.5 h-3.5" /><span>{label}</span>
            </button>
          ))}
        </div>
      </div>

      {statusMsg && (
        <div className="px-4 py-2.5 rounded-xl bg-surface-subtle border border-subtle text-xs text-secondary flex items-center justify-between gap-2">
          <span>{statusMsg}</span>
          <button onClick={() => setStatusMsg('')} className="text-accent hover:text-primary shrink-0"><X className="w-3.5 h-3.5" /></button>
        </div>
      )}

      {loading ? (
        <div className="h-48 flex items-center justify-center text-xs text-muted">正在加载自治工厂内核...</div>
      ) : mode === 'daily' ? (
        /* ==================== MODE A: DAILY AUTO TOPIC HUNTER ==================== */
        <div className="space-y-4">
          {/* Auto-Schedule Control Strip */}
          <div className="p-4 panel space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-primary">
                <Clock className="w-4 h-4 text-secondary" />
                <span>每天自动寻题</span><span className="text-[11px] font-normal text-muted">AIHOT T1 · HN · GitHub · Polymarket · V2EX · 掘金 · last30days · DeepSeek</span>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <label className="flex items-center space-x-1.5 text-secondary cursor-pointer">
                  <input type="checkbox" checked={hunterEnabled} onChange={e => setHunterEnabled(e.target.checked)} className="rounded" />
                  <span>每天自动跑</span>
                </label>
                <div className="flex items-center space-x-1 bg-surface-subtle border border-subtle rounded-lg px-2 py-1 tabular-nums text-primary">
                  <input type="number" min={0} max={23} value={hunterHour} onChange={e => setHunterHour(Number(e.target.value))} className="w-8 bg-transparent text-center focus:outline-none" />
                  <span>:</span>
                  <input type="number" min={0} max={59} value={hunterMin} onChange={e => setHunterMin(Number(e.target.value))} className="w-8 bg-transparent text-center focus:outline-none" />
                </div>
                <label className="flex items-center space-x-1 text-muted cursor-pointer">
                  <input type="checkbox" checked={includeTikHub} onChange={e => setIncludeTikHub(e.target.checked)} className="rounded" />
                  <span>+TikHub</span>
                </label>
                <button onClick={handleSaveHunterConfig} className="px-2.5 py-1.5 rounded-lg bg-surface-subtle hover:bg-surface-hover text-primary font-semibold">保存定时</button>
                <button onClick={handleRunDailyHunt} disabled={sweeping} className="px-3.5 py-1.5 btn-primary disabled:opacity-50">
                  <RefreshCw className={`w-3.5 h-3.5 ${sweeping ? 'animate-spin' : ''}`} />
                  <span>{sweeping ? '正在全网寻题...' : '立刻帮我找今日选题'}</span>
                </button>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center gap-2 text-xs">
              <span className="text-muted shrink-0">自动蹲守赛道词：</span>
              <input value={tracksInput} onChange={e => setTracksInput(e.target.value)} className="flex-1 px-3 py-1.5 rounded-lg bg-surface-subtle border border-strong text-primary" />
              {hunter?.lastRunAt && (
                <span className="text-[11px] text-muted tabular-nums shrink-0">
                  上次自动寻题：{hunter.lastRunDate}（+{hunter.lastAddedCount} 条）
                </span>
              )}
            </div>

            {sweepMeta?.sources && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {Object.entries(sweepMeta.sources).map(([k, s]: [string, any]) => (
                  <span key={k} className={`text-[11px] tabular-nums px-2 py-0.5 rounded border ${s.count > 0 ? 'bg-surface-subtle border-subtle text-secondary' : 'bg-surface border-subtle text-muted'}`}>
                    {k}: {s.count}条
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Triage Split Pane */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-5 p-3 panel space-y-2 max-h-[540px] overflow-y-auto">
              <div className="flex flex-wrap items-center justify-between gap-1 px-1 text-[11px] text-muted">
                <span>今日为你挑出的候选选题（按 Alpha 排序）</span>
                <span className="tabular-nums">J/K 切换 · Y 选中 · N 跳过</span>
              </div>
              {signals.length === 0 ? (
                <div className="py-12 text-center text-xs text-muted space-y-3">
                  <div>还没有拉取今日候选选题</div>
                  <button onClick={handleRunDailyHunt} disabled={sweeping} className="px-4 py-2 btn-secondary">
                    立刻全网自动找今日选题
                  </button>
                </div>
              ) : signals.map((s, idx) => (
                <div
                  key={s.id}
                  onClick={() => setActiveIdx(idx)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setActiveIdx(idx); }}
                  className={`w-full text-left p-2.5 rounded-xl border transition cursor-pointer ${
                    idx === activeIdx ? 'bg-accent-soft border-accent text-primary' : 'bg-surface-subtle border-subtle text-secondary hover:border-strong'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-xs font-semibold line-clamp-2">{s.title}</span>
                    <div className="flex items-center gap-1 shrink-0">
                      {s.url && (
                        <a
                          href={s.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          title="直接打开原网站阅读"
                          className="p-1 rounded bg-surface-subtle hover:bg-surface-hover text-secondary border border-subtle"
                        >
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                      <span className={`text-[11px] tabular-nums px-1.5 py-0.5 rounded ${
                        s.score.verdict === 'must_hit' ? 'bg-success/10 text-success' : s.score.verdict === 'consider' ? 'bg-warning/10 text-warning' : 'bg-surface-hover text-muted'
                      }`}>Alpha {s.score.alphaScore}</span>
                    </div>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
                    {s.score.sourceTier && <span className={`px-1 py-0.5 rounded tabular-nums font-bold ${s.score.sourceTier === 'T1' ? 'bg-warning/10 text-warning' : s.score.sourceTier === 'T2' ? 'bg-info/10 text-info' : 'bg-surface-hover text-muted'}`}>{s.score.sourceTier}</span>}
                    {s.trendBadge && TREND_META[s.trendBadge] && <span className={`px-1.5 py-0.5 rounded border tabular-nums ${TREND_META[s.trendBadge].cls}`}>{TREND_META[s.trendBadge].label}</span>}
                    {(s.uniqueSourceCount || 1) >= 2 && <span className="px-1.5 py-0.5 rounded bg-surface-subtle text-secondary tabular-nums">{s.uniqueSourceCount}源聚合</span>}
                    <span className="px-1.5 py-0.5 rounded bg-surface tabular-nums">{s.heatLabel || s.source}</span>
                    {s.url && <span className="text-secondary font-mono truncate max-w-[110px]">{getDomainLabel(s.url)}</span>}
                    {s.coveredByProject && <span className="px-1.5 py-0.5 rounded bg-surface-hover text-warning tabular-nums">已写过</span>}
                    {s.score.arbitrageBonus > 0 && <span className="text-info tabular-nums">跨海+{s.score.arbitrageBonus}</span>}
                  </div>
                </div>
              ))}
            </div>

            <div className="lg:col-span-7">
              {currentSignal ? (
                <div className="p-5 panel space-y-4">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      {currentSignal.score.sourceTier && <span className="px-2 py-0.5 rounded bg-warning/10 text-warning tabular-nums font-bold">{currentSignal.score.sourceTier}</span>}
                      {currentSignal.trendBadge && TREND_META[currentSignal.trendBadge] && <span className={`px-2 py-0.5 rounded border tabular-nums ${TREND_META[currentSignal.trendBadge].cls}`}>{TREND_META[currentSignal.trendBadge].label}</span>}
                      {(currentSignal.uniqueSourceCount || 1) >= 2 && <span className="px-2 py-0.5 rounded bg-surface-subtle text-secondary tabular-nums">{currentSignal.uniqueSourceCount} 独立信源聚合</span>}
                      <span className="px-2 py-0.5 rounded bg-surface-subtle text-secondary tabular-nums">{currentSignal.heatLabel || currentSignal.source}</span>
                      <span className="px-2 py-0.5 rounded bg-success/10 text-success tabular-nums">Alpha {currentSignal.score.alphaScore}</span>
                      {currentSignal.score.arbitrageBonus > 0 && <span className="px-2 py-0.5 rounded bg-info/10 text-info tabular-nums">跨海时间差 +{currentSignal.score.arbitrageBonus}</span>}
                    </div>
                    <h2 className="text-lg font-bold text-primary leading-snug">{currentSignal.title}</h2>

                    {/* Step 1: Read Source First Bar */}
                    {(currentSignal.url || currentSignal.storyUrl) && (
                      <div className="p-3 rounded-xl bg-surface-subtle border border-subtle flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="text-[11px] font-bold text-secondary">① 先看原文与信源，再决定要不要写</div>
                          <a
                            href={sourcePreview?.openUrl || currentSignal.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[11px] text-secondary hover:text-accent underline tabular-nums truncate block"
                          >
                            {sourcePreview?.openUrl || currentSignal.url}
                          </a>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <a
                            href={sourcePreview?.openUrl || currentSignal.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="px-3 py-1.5 btn-primary"
                          >
                            <ExternalLink className="w-3.5 h-3.5" /><span>打开原网站</span>
                          </a>
                          <button
                            type="button"
                            onClick={() => handleLoadSourcePreview(currentSignal.url, currentSignal.storyUrl)}
                            disabled={previewLoading}
                            className="px-3 py-1.5 rounded-lg bg-surface-subtle hover:bg-surface-hover border border-subtle text-secondary text-xs font-semibold flex items-center space-x-1.5 disabled:opacity-50"
                          >
                            <BookOpen className="w-3.5 h-3.5" />
                            <span>{previewLoading ? '正在抓取原文...' : sourcePreview ? '刷新原文速读' : currentSignal.storyUrl ? '站内读完整来龙去脉' : '站内速读原文'}</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {previewError && (
                      <div className="px-3 py-2 rounded-lg bg-danger/10 border border-subtle text-[11px] text-danger">
                        {previewError}
                      </div>
                    )}

                    {sourcePreview && (
                      <div className="p-3.5 rounded-xl bg-surface-subtle border border-subtle space-y-2.5 max-h-[340px] overflow-y-auto">
                        <div className="flex items-center justify-between gap-2 border-b border-subtle pb-2">
                          <div className="text-xs font-bold text-secondary">站内原文速读 · {sourcePreview.domain}</div>
                          <a href={sourcePreview.openUrl} target="_blank" rel="noopener noreferrer" className="text-[11px] text-accent hover:underline flex items-center space-x-1 shrink-0">
                            <span>去原站看完整版</span><ExternalLink className="w-3 h-3" />
                          </a>
                        </div>
                        {sourcePreview.latestUpdate && (
                          <div className="text-xs font-semibold text-secondary bg-surface-subtle border border-subtle px-2.5 py-1.5 rounded-lg">
                            {sourcePreview.latestUpdate}
                          </div>
                        )}
                        {sourcePreview.paragraphs?.length > 0 ? (
                          <div className="space-y-2 text-xs text-primary leading-relaxed">
                            {sourcePreview.paragraphs.map((para: string, i: number) => (
                              <p key={i}>{para}</p>
                            ))}
                          </div>
                        ) : (
                          <p className="text-xs text-secondary leading-relaxed">{sourcePreview.overview}</p>
                        )}
                        {sourcePreview.timeline?.length > 0 && (
                          <div className="pt-2 border-t border-subtle space-y-1.5">
                            <div className="text-[11px] font-bold text-secondary">多源原始报道时间线（点击可直达各媒体原文）</div>
                            {sourcePreview.timeline.map((item: any, idx: number) => (
                              <a
                                key={idx}
                                href={item.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-surface hover:bg-surface-hover text-[11px] text-secondary hover:text-accent transition"
                              >
                                <span className="truncate"><span className="text-muted font-mono mr-1.5">{item.time}</span><span className="text-secondary mr-1.5">[{item.source}]</span>{item.title}</span>
                                <ExternalLink className="w-3 h-3 shrink-0 text-secondary" />
                              </a>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                    {currentSignal.coveredByProject && (
                      <div className="text-[11px] text-secondary bg-surface-subtle border border-subtle px-2.5 py-1 rounded-lg flex items-center justify-between">
                        <span>检测到已有相似项目：「{currentSignal.coveredByProject.title}」（若无新进展可跳过，有新进展可写续集）</span>
                        <button onClick={() => onOpenProject(currentSignal.coveredByProject.id)} className="underline ml-2 shrink-0">查看旧项目</button>
                      </div>
                    )}
                  </div>

                  {currentSignal.recommendedAngle && (
                    <div className="p-3 rounded-xl bg-surface-subtle border border-subtle text-xs text-secondary">
                      {currentSignal.recommendedAngle}
                    </div>
                  )}

                  {currentSignal.summary && <p className="text-xs text-secondary leading-relaxed bg-surface-subtle p-3.5 rounded-xl border border-subtle">{currentSignal.summary}</p>}

                  {currentSignal.relatedItems?.length > 0 && (
                    <div className="p-3 rounded-xl bg-surface-subtle border border-subtle space-y-1.5">
                      <div className="text-[11px] font-bold text-secondary">同事件聚簇关联信源（立项时自动打包全部出处）</div>
                      {currentSignal.relatedItems.map((rel: any, i: number) => (
                        <div key={i} className="text-[11px] text-secondary flex items-center justify-between gap-2">
                          <span className="truncate">[{rel.heatLabel || rel.source}] {rel.title}</span>
                          {rel.url && <a href={rel.url} target="_blank" rel="noreferrer" className="text-accent shrink-0"><ExternalLink className="w-3 h-3" /></a>}
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="space-y-2 pt-2 border-t border-subtle">
                    <label className="text-xs font-bold text-secondary">选中这个选题？顺手补 1~2 句你的独家看法（按 Y 立项）</label>
                    <textarea
                      rows={3}
                      value={angleInput}
                      onChange={e => setAngleInput(e.target.value)}
                      placeholder="留空也可以直接立项，填了你的真实观点后会同步注入所有平台变体..."
                      className="w-full p-3 rounded-xl bg-surface-subtle border border-subtle text-xs text-primary"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <button onClick={() => handleTriage('accept')} className="px-4 py-2 btn-primary">
                        <Check className="w-3.5 h-3.5" /><span>选中立项 (Y)</span>
                      </button>
                      <button onClick={async () => { await handleTriage('accept'); setMode('compile'); }} className="px-3.5 py-2 btn-secondary">
                        <span>选中并直达 100x 编译台</span><ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="space-y-2 pt-3 border-t border-subtle">
                    <div className="text-xs font-bold text-danger">不想发这个？点原因毙掉，让 taste-filter 越筛越准</div>
                    <div className="flex flex-wrap items-center gap-2">
                      <input value={banKeyword} onChange={e => setBanKeyword(e.target.value)} placeholder="可选：拉黑关键词（自动屏蔽此类题）" className="px-3 py-1.5 rounded-lg bg-surface-subtle border border-strong text-xs text-primary w-56" />
                      {REJECT_REASONS.map(r => (
                        <button key={r} onClick={() => handleTriage('reject', r)} className="px-2.5 py-1.5 rounded-lg bg-surface-subtle hover:bg-danger/10 border border-subtle text-secondary hover:text-danger text-[11px]">{r}</button>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="h-72 panel flex flex-col items-center justify-center text-xs text-muted space-y-2">
                  <Radar className="w-8 h-8 text-secondary" />
                  <span>点击上方「立刻帮我找今日选题」，系统会在 1~2 秒内并发拉回全网一手候选选题</span>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : mode === 'research' ? (
        /* ==================== MODE B: ON-DEMAND CUSTOM TOPIC DEEP RESEARCH ==================== */
        <div className="space-y-4">
          <form onSubmit={handleResearchTopic} className="p-5 panel space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-sm font-bold text-primary flex items-center space-x-2">
                <Search className="w-4 h-4 text-secondary" />
                <span>模式 B：我自己想一个选题，你立刻帮我全网深搜证据与切入角</span>
              </div>
              <label className="flex items-center space-x-1.5 text-xs text-muted cursor-pointer">
                <input type="checkbox" checked={includeTikHub} onChange={e => setIncludeTikHub(e.target.checked)} className="rounded" />
                <span>同时探查 TikHub</span>
              </label>
            </div>
            <div className="flex flex-col sm:flex-row gap-2.5">
              <input
                value={customTopic}
                onChange={e => setCustomTopic(e.target.value)}
                placeholder="输入你想到的任何点子，例如：AI Agent 跨境运营 / Claude Code 替代外包 / 独立开发出海变现..."
                className="flex-1 px-4 py-2.5 rounded-xl bg-surface-subtle border border-strong text-sm text-primary focus:border-accent focus:outline-none"
              />
              <button type="submit" disabled={researching || !customTopic.trim()} className="px-5 py-2.5 btn-primary shrink-0 disabled:opacity-50">
                <Search className={`w-4 h-4 ${researching ? 'animate-pulse' : ''}`} />
                <span>{researching ? '全网并发深搜中...' : '全网深搜这个选题'}</span>
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              <span className="text-muted">快捷示例：</span>
              {['AI Agent automation', 'Claude Code workflow', '独立开发 出海', 'DeepSeek 本地部署'].map(ex => (
                <button key={ex} type="button" onClick={() => setCustomTopic(ex)} className="px-2 py-0.5 rounded bg-surface hover:bg-surface-hover text-secondary border border-subtle">{ex}</button>
              ))}
            </div>
          </form>

          {dossier && (
            <div className="space-y-4">
              {/* Arbitrage Verdict Banner */}
              <div className="p-4 rounded-2xl bg-surface-subtle border border-subtle flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="text-xs font-bold text-primary">{dossier.arbitrageSummary}</div>
                  <div className="text-[11px] text-muted tabular-nums">
                    耗时 {dossier.durationMs}ms · Taste Alpha {dossier.tasteScore.alphaScore} · 海外信源 {dossier.overseasEvidence.length} 条 · 国内讨论 {dossier.domesticEvidence.length} 条
                  </div>
                </div>
              </div>

              {/* Overseas vs Domestic Evidence */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {[
                  { title: `海外一手信源（${dossier.overseasEvidence.length}）`, list: dossier.overseasEvidence, cls: 'border-subtle' },
                  { title: `🇨🇳 国内中文供给与讨论（${dossier.domesticEvidence.length}）`, list: dossier.domesticEvidence, cls: 'border-subtle' },
                ].map(col => (
                  <div key={col.title} className={`p-4 rounded-2xl bg-surface border ${col.cls} space-y-2.5 max-h-[340px] overflow-y-auto`}>
                    <div className="text-xs font-bold text-primary flex items-center space-x-1.5"><Globe className="w-3.5 h-3.5" /><span>{col.title}</span></div>
                    {col.list.length === 0 ? (
                      <div className="empty-state">该侧暂无公开命中（若为国内侧为空 = 强跨海蓝海信号！）</div>
                    ) : col.list.map((ev: any, i: number) => {
                      const evKey = ev.url || ev.storyUrl;
                      const isPreviewOpen = Boolean(evKey && researchPreviewUrl === evKey);
                      return (
                        <div key={i} className="p-2.5 rounded-xl bg-surface-subtle border border-subtle space-y-1.5">
                          <div className="flex items-start justify-between gap-2">
                            {ev.url ? (
                              <a href={ev.url} target="_blank" rel="noopener noreferrer" className="text-xs font-semibold text-primary hover:text-accent hover:underline">
                                {ev.title}
                              </a>
                            ) : (
                              <span className="text-xs font-semibold text-primary">{ev.title}</span>
                            )}
                            <span className="text-[11px] tabular-nums px-1.5 py-0.5 rounded bg-surface-hover text-secondary shrink-0">{ev.heatLabel}</span>
                          </div>
                          <div className="text-[11px] text-muted">{ev.summary}</div>
                          {(ev.url || ev.storyUrl) && (
                            <div className="flex flex-wrap items-center gap-2 pt-0.5">
                              {ev.url && (
                                <a href={ev.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center space-x-1 px-2 py-0.5 rounded bg-surface-subtle hover:bg-surface-hover border border-subtle text-[11px] text-accent font-semibold">
                                  <ExternalLink className="w-2.5 h-2.5" /><span>打开原网站 ({getDomainLabel(ev.url) || '原文'})</span>
                                </a>
                              )}
                              <button
                                type="button"
                                onClick={() => handleLoadResearchEvidencePreview(ev)}
                                className="inline-flex items-center space-x-1 px-2 py-0.5 rounded bg-surface-subtle hover:bg-surface-hover text-[11px] text-primary"
                              >
                                <BookOpen className="w-2.5 h-2.5" /><span>{isPreviewOpen ? '收起正文' : '站内速读正文'}</span>
                              </button>
                            </div>
                          )}
                          {isPreviewOpen && researchPreviewData && (
                            <div className="mt-1.5 p-2.5 rounded-lg bg-surface border border-subtle text-[11px] text-primary space-y-1.5 max-h-48 overflow-y-auto">
                              {researchPreviewData.loading ? (
                                <div className="text-muted">正在抓取原文正文...</div>
                              ) : researchPreviewData.error ? (
                                <div className="text-danger">{researchPreviewData.error}</div>
                              ) : (
                                <>
                                  {(researchPreviewData.paragraphs?.length ? researchPreviewData.paragraphs.slice(0, 5) : [researchPreviewData.overview]).map((p: string, pi: number) => (
                                    <p key={pi} className="leading-relaxed">{p}</p>
                                  ))}
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>

              {/* Pick Angle & 1-Click Compile */}
              <div className="p-4 panel space-y-3">
                <div className="text-xs font-bold text-secondary">选择切入角度（可自由修改），一键带着全部一手证据立项出稿</div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                  {(dossier.suggestedAngles || []).map((a: any) => (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() => setResearchAngle(a.angleText)}
                      className={`text-left p-3 rounded-xl border transition ${researchAngle === a.angleText ? 'bg-accent-soft border-accent text-primary' : 'bg-surface-subtle border-subtle text-secondary hover:border-strong'}`}
                    >
                      <div className="text-[11px] font-bold text-secondary">{a.label}</div>
                      <div className="text-xs font-semibold mt-1">{a.hook}</div>
                    </button>
                  ))}
                </div>
                <textarea rows={3} value={researchAngle} onChange={e => setResearchAngle(e.target.value)} className="w-full p-3 rounded-lg bg-surface-subtle border border-strong text-xs text-primary" />
                <div className="flex flex-wrap gap-2">
                  <button onClick={() => handleAdoptDossier(true)} disabled={adopting} className="px-4 py-2 btn-primary disabled:opacity-50">
                    <Zap className="w-3.5 h-3.5" /><span>{adopting ? '正在立项并编译...' : '采纳证据包立项 + 立刻 100x 并发出稿'}</span>
                  </button>
                  <button onClick={() => handleAdoptDossier(false)} disabled={adopting} className="px-3.5 py-2 rounded-lg bg-surface-subtle hover:bg-surface-hover text-primary text-xs font-semibold">
                    仅存为待写项目
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      ) : mode === 'compile' ? (
        /* ==================== TAB 3: 100x PARALLEL COMPILER & EDIT-DIFF ==================== */
        <div className="space-y-4">
          <div className="p-4 panel space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
              <div className="md:col-span-5">
                <label className="block text-[11px] text-muted mb-1">选择要一鱼多吃的项目（共 {projects.length} 个）</label>
                <select value={selectedProjectId} onChange={e => setSelectedProjectId(e.target.value)} className="w-full px-3 py-2 rounded-lg bg-surface-subtle border border-strong text-xs text-primary">
                  {projects.slice(0, 80).map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
                </select>
              </div>
              <div className="md:col-span-7">
                <label className="block text-[11px] text-muted mb-1">补充独家观点（可选，会同时注入所有平台原生变体）</label>
                <input value={compileAngle} onChange={e => setCompileAngle(e.target.value)} placeholder="例如：核心算盘是把重复搬运压到 1 分钟内..." className="w-full px-3 py-2 rounded-lg bg-surface-subtle border border-strong text-xs text-primary" />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-1.5">
                {PLATFORMS.map(p => {
                  const on = selectedPlatforms.includes(p.id);
                  return (
                    <button key={p.id} onClick={() => setSelectedPlatforms(prev => on ? prev.filter(x => x !== p.id) : [...prev, p.id])} className={`px-2.5 py-1 rounded-lg text-xs border transition ${on ? 'bg-accent-soft border-accent text-accent font-semibold' : 'bg-surface-subtle border-subtle text-muted'}`}>
                      {p.label}
                    </button>
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {overview?.geminiCli?.available && (
                  <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-surface-subtle border border-subtle text-[11px] text-secondary">
                    <label className="flex items-center space-x-1 cursor-pointer select-none font-semibold">
                      <input type="checkbox" checked={useGeminiModel} onChange={e => setUseGeminiModel(e.target.checked)} className="rounded" />
                      <span>Gemini 深度重写</span>
                    </label>
                    {useGeminiModel && (
                      <select value={geminiModel} onChange={e => setGeminiModel(e.target.value)} className="bg-surface-subtle border border-strong rounded px-1.5 py-0.5 text-[11px] tabular-nums text-primary">
                        <option value="gemini-4-hydrogen">gemini-4-hydrogen (默认)</option>
                        <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite (极速)</option>
                        <option value="gemini-4-neon">gemini-4-neon (旗舰)</option>
                      </select>
                    )}
                  </div>
                )}
                <button onClick={() => handleCompile(false)} disabled={compiling || selectedPlatforms.length === 0} className="px-4 py-2 btn-primary disabled:opacity-50">
                  <Zap className="w-3.5 h-3.5" /><span>{compiling ? (useGeminiModel ? 'Gemini 并发重写中...' : '并发编译中...') : '100x 并发编译 + 三重门禁'}</span>
                </button>
                <button onClick={() => handleCompile(true)} disabled={compiling || selectedPlatforms.length === 0} className="px-3.5 py-2 btn-secondary disabled:opacity-50">
                  <Send className="w-3.5 h-3.5" /><span>编译并直出麦田包</span>
                </button>
              </div>
            </div>
          </div>

          {compileResult && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-4 space-y-2">
                <div className="px-3 py-2 rounded-xl bg-surface-subtle border border-subtle text-xs text-secondary flex items-center justify-between tabular-nums">
                  <span>全并发总耗时：{compileResult.totalDurationMs} ms</span>
                  <span>{compileResult.allGatesGreen ? 'ALL GREEN ✓' : 'CHECK'}</span>
                </div>
                {compileResult.variants.map((v: any, idx: number) => (
                  <button key={`${v.platform}-${idx}`} onClick={() => { setActiveVariantIdx(idx); setEditedText(v.content); }} className={`w-full text-left p-3 rounded-xl border transition ${idx === activeVariantIdx ? 'bg-accent-soft border-accent text-primary' : 'bg-surface border-subtle text-secondary hover:border-strong'}`}>
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold">{v.platform} · {v.format}</span>
                      <span className="text-[11px] tabular-nums text-secondary">{v.compileMs}ms</span>
                    </div>
                    <div className="text-[11px] text-muted truncate mt-1">{v.title}</div>
                    <div className="flex items-center gap-1.5 mt-1.5 text-[11px] tabular-nums">
                      <span className={`px-1.5 py-0.5 rounded ${v.guardReport.passedBlacklist ? 'bg-success/10 text-success' : 'bg-danger/10 text-danger'}`}>铁律 {v.guardReport.passedBlacklist ? '✓' : '✗'}</span>
                      <span className={`px-1.5 py-0.5 rounded ${v.maitianValidation.valid ? 'bg-surface-subtle text-secondary' : 'bg-danger/10 text-danger'}`}>防限流 {v.maitianValidation.valid ? '✓' : '✗'}</span>
                      <span className="text-muted">AI风险 {v.guardReport.aiScore}%</span>
                    </div>
                  </button>
                ))}
                <button onClick={() => onOpenInMaitian(compileResult.projectId)} className="w-full py-2 rounded-lg bg-surface-subtle hover:bg-surface-hover border border-subtle text-accent text-xs font-bold flex items-center justify-center space-x-1.5">
                  <span>去麦田发车台一键填表</span><ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              </div>

              {activeCompiled && (
                <div className="lg:col-span-8 p-4 panel space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-sm font-bold text-primary">{activeCompiled.title}</div>
                      <div className="text-[11px] text-muted">直接在这里手改文案，点「保存并蒸馏 Diff」会自动把你的改法写进 write-like-me 进化提案！</div>
                    </div>
                    <button onClick={() => onOpenProject(compileResult.projectId)} className="text-xs text-accent hover:underline">打开完整项目 →</button>
                  </div>
                  {activeCompiled.factAnchors?.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] text-secondary font-semibold">硬事实锚点：</span>
                      {activeCompiled.factAnchors.map((a: string, i: number) => (
                        <span key={i} className="text-[11px] tabular-nums px-1.5 py-0.5 rounded bg-surface-subtle border border-subtle text-secondary">{a}</span>
                      ))}
                    </div>
                  )}
                  {activeCompiled.appliedSkillFixes?.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {activeCompiled.appliedSkillFixes.map((f: string, i: number) => (
                        <span key={i} className="text-[11px] px-2 py-0.5 rounded bg-surface-subtle border border-subtle text-secondary">✓ {f}</span>
                      ))}
                    </div>
                  )}
                  <textarea rows={10} value={editedText} onChange={e => setEditedText(e.target.value)} className="w-full p-3.5 rounded-lg bg-surface-subtle border border-strong text-sm text-primary leading-relaxed focus:border-accent focus:outline-none" />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-[11px] text-muted tabular-nums">
                      字符：{editedText.length} {activeCompiled.maitianValidation?.xCharWeight != null ? `· X 权重：${activeCompiled.maitianValidation.xCharWeight}/280` : ''}
                    </div>
                    <button onClick={handleSaveAndDistillDiff} disabled={distilling} className="px-4 py-2 btn-primary disabled:opacity-50">
                      <GitCommit className="w-3.5 h-3.5" />
                      <span>{distilling ? '蒸馏中...' : '保存定稿并蒸馏改稿 Diff（反哺 Skill）'}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        /* ==================== TAB 4: SKILL COMPOUNDING & SPINOUT LAB ==================== */
        <div className="space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {[
              { name: 'taste-filter', title: '热点品味过滤 (SelectBench)', ver: skills?.tasteFilter?.version, stat: `入选 ${skills?.tasteFilter?.triageStats?.accepted ?? 0} / 毙稿 ${skills?.tasteFilter?.triageStats?.rejected ?? 0} · 黄金集 ${skills?.selectBench?.total ?? 0} 条`, detail: skills?.selectBench?.total > 0 ? `历史回测：准确率 ${skills.selectBench.accuracy}% · 好题召回 ${skills.selectBench.recall}% · 噪声拦截 ${skills.selectBench.noiseBlockRate}%` : `T1/T2/T3 分级已启用 · 高权主题 ${skills?.tasteFilter?.mustHitThemes?.length ?? 0} 个`, cls: 'border-subtle' },
              { name: 'write-like-me', title: 'Write Like Me 活体声线', ver: skills?.writeLikeMe?.version, stat: `${skills?.writeLikeMe?.vocabSwaps?.length ?? 0} 口语替换 · ${skills?.writeLikeMe?.forbiddenPhrases?.length ?? 0} 禁用词`, detail: `黄金范例库 ${skills?.writeLikeMe?.goldenExemplars?.length ?? 0} 条（同步写回 SKILL.md）`, cls: 'border-subtle' },
              { name: 'viral-playbook', title: '爆款结构与自动裂变', ver: skills?.viralPlaybook?.version, stat: `裂变阈值 ${skills?.viralPlaybook?.spinoutPolicy?.minEngagementMultiplier ?? 2.5}x 均值`, detail: (skills?.viralPlaybook?.hooks || []).map((h: any) => `${h.name}(${h.weight}%)`).join(' · '), cls: 'border-subtle' },
            ].map(card => (
              <div key={card.name} className={`p-4 rounded-2xl bg-surface border ${card.cls} space-y-1.5`}>
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold text-primary">{card.title}</span>
                  <span className="text-[11px] tabular-nums px-2 py-0.5 rounded bg-surface text-secondary">v{card.ver ?? 1}</span>
                </div>
                <div className="text-xs text-primary font-semibold">{card.stat}</div>
                <div className="text-[11px] text-muted">{card.detail}</div>
              </div>
            ))}
          </div>

          {/* Current Saved write-like-me Golden Exemplars Manager */}
          <div className="p-4 panel space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold text-secondary flex items-center space-x-2">
                <Sparkles className="w-4 h-4" />
                <span>当前 write-like-me 黄金声线范本库（{skills?.writeLikeMe?.goldenExemplars?.length ?? 0} 条 · 建议只保留 5~10 篇代表作长文）</span>
              </div>
              <button
                type="button"
                onClick={() => setShowSavedExemplars(v => !v)}
                className="px-2.5 py-1 rounded-lg bg-surface-subtle hover:bg-surface-hover text-[11px] text-primary"
              >
                {showSavedExemplars ? '收起已收录范本' : '查看 / 管理已收录范本'}
              </button>
            </div>
            {showSavedExemplars && (
              <div className="space-y-2">
                {(skills?.writeLikeMe?.goldenExemplars || []).length === 0 ? (
                  <div className="text-xs text-muted py-2">还没有收录范本。可在下方批准精品长推提案，或去「推特主战场」点任意推文的「设为声线范本」。</div>
                ) : (skills.writeLikeMe.goldenExemplars || []).map((ex: any) => (
                  <div key={ex.id} className="p-3 rounded-xl bg-surface-subtle border border-subtle flex items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="text-[11px] tabular-nums text-muted">[{ex.platform}] {ex.hookType} · {String(ex.text || '').length} 字</div>
                      <p className="text-xs text-primary whitespace-pre-wrap leading-relaxed line-clamp-4">{ex.text}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemoveExemplar(ex.id)}
                      className="px-2 py-1 rounded-lg bg-danger/10 hover:bg-surface-hover text-danger text-[11px] flex items-center space-x-1 shrink-0"
                    >
                      <Trash2 className="w-3 h-3" /><span>移除</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="p-4 panel space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-bold text-primary flex items-center space-x-2">
                <ShieldCheck className="w-4 h-4 text-secondary" />
                <span>待审批 Skill 进化提案与爆款裂变建议（{pendingProposals.length}）</span>
              </div>
              <button onClick={handleAnalyzeTelemetry} className="px-3 py-1.5 rounded-lg bg-surface-subtle hover:bg-surface-hover border border-subtle text-accent text-xs font-semibold flex items-center space-x-1.5">
                <Flame className="w-3.5 h-3.5" /><span>扫描麦田流量数据生成爆款裂变提案</span>
              </button>
            </div>
            {pendingProposals.length === 0 ? (
              <div className="empty-state">暂无待审批提案。去「① 每日自动找选题」点毙稿、去「推特主战场」点「设为声线范本」，或同步长推自动严选即可生成提案！</div>
            ) : (
              <div className="space-y-2.5">
                {pendingProposals.map((p: any) => (
                  <div key={p.id} className="p-3.5 rounded-xl bg-surface-subtle border border-subtle space-y-2.5">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[11px] tabular-nums px-1.5 py-0.5 rounded bg-surface-subtle text-secondary">{p.skill}</span>
                          <span className="text-xs font-bold text-primary">{p.title}</span>
                          {p.payload?.sourceUrl && (
                            <a href={p.payload.sourceUrl} target="_blank" rel="noopener noreferrer" className="text-[11px] text-accent hover:underline inline-flex items-center space-x-0.5">
                              <span>原推链接</span><ExternalLink className="w-2.5 h-2.5" />
                            </a>
                          )}
                        </div>
                        <p className="text-[11px] text-muted">{p.rationale}</p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button onClick={() => handleApplyProposal(p.id)} className="px-3 py-1.5 btn-primary">
                          <Check className="w-3.5 h-3.5" /><span>批准写入 Skill</span>
                        </button>
                        <button onClick={() => handleDismissProposal(p.id)} className="px-2.5 py-1.5 rounded-lg bg-surface-subtle hover:bg-surface-hover text-secondary text-xs">忽略</button>
                      </div>
                    </div>
                    {p.payload?.text && (
                      <div className="p-3 rounded-lg bg-surface border border-subtle text-xs text-primary whitespace-pre-wrap leading-relaxed max-h-44 overflow-y-auto">
                        {p.payload.text}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
