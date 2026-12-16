import React, { useEffect, useState } from 'react';
import {
  Video, Sparkles, Zap, Copy, Check, ExternalLink, Trash2, ArrowUpRight, FileText, RefreshCw, AlertCircle,
} from 'lucide-react';
import { api } from '../api';

interface VideoTranscriptPipelineProps {
  onSourceCreated?: () => void;
  onRefreshProjects?: () => void;
  onOpenProject?: (projectId: string) => void;
  onOpenInMaitian?: (projectId: string) => void;
}

const PLATFORMS = [
  { id: 'x', label: '𝕏 推特' },
  { id: 'xiaohongshu', label: '小红书' },
  { id: 'gzh', label: '公众号' },
  { id: 'douyin', label: '抖音' },
  { id: 'channels', label: '视频号' },
] as const;

export const VideoTranscriptPipeline: React.FC<VideoTranscriptPipelineProps> = ({
  onSourceCreated,
  onRefreshProjects,
  onOpenProject,
  onOpenInMaitian,
}) => {
  const [runtime, setRuntime] = useState<any>(null);
  const [history, setHistory] = useState<any[]>([]);
  const [active, setActive] = useState<any>(null);
  const [editedTranscript, setEditedTranscript] = useState('');
  const [inputUrl, setInputUrl] = useState('');
  const [proofread, setProofread] = useState(true);
  const [preferSubtitles, setPreferSubtitles] = useState(true);
  const [useBrowserCookies, setUseBrowserCookies] = useState(false);

  const [extracting, setExtracting] = useState(false);
  const [compiling, setCompiling] = useState(false);
  const [userAngle, setUserAngle] = useState('');
  const [selectedPlatforms, setSelectedPlatforms] = useState<string[]>(['x', 'xiaohongshu', 'gzh', 'douyin', 'channels']);
  const [useGemini, setUseGemini] = useState(true);
  const [compiledResult, setCompiledResult] = useState<any>(null);
  const [activeVariantIdx, setActiveVariantIdx] = useState(0);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const loadHistory = async () => {
    try {
      const res = await api.getVideoTranscripts();
      setRuntime(res.runtime || null);
      const items = Array.isArray(res.items) ? res.items : [];
      setHistory(items);
      if (!active && items[0]) {
        setActive(items[0]);
        setEditedTranscript(items[0].transcript || '');
      }
    } catch {}
  };

  useEffect(() => { loadHistory(); }, []);

  const copyText = (key: string, text: string) => {
    navigator.clipboard.writeText(text).then(() => {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 2000);
    });
  };

  const runExtract = async (andCompile = false) => {
    if (!inputUrl.trim() || extracting || compiling) return;
    setErrorMsg('');
    setStatusMsg('');
    setExtracting(true);
    try {
      const res = await api.extractVideoTranscript({
        input: inputUrl.trim(),
        proofread,
        preferSubtitles,
        useBrowserCookies,
        saveToSources: true,
      });
      const rec = res.record;
      setActive(rec);
      setEditedTranscript(rec.transcript || '');
      setCompiledResult(null);
      setInputUrl('');
      setStatusMsg(
        `✅ 提取完成 (${(rec.elapsedMs / 1000).toFixed(1)}s · ${rec.method === 'subtitles' ? '原生字幕极速提取' : rec.modelUsed}${rec.proofreadApplied ? ' · 已同音温和校对' : ''})：共 ${rec.charCount} 字，已自动归档至来源资料库`
      );
      onSourceCreated?.();
      await loadHistory();

      if (andCompile) {
        await runCompile(rec, rec.transcript);
      }
    } catch (e: any) {
      setErrorMsg(e.message || '提取视频口播失败');
    } finally {
      setExtracting(false);
    }
  };

  const runCompile = async (recOverride?: any, textOverride?: string) => {
    const target = recOverride || active;
    const text = (textOverride ?? editedTranscript).trim();
    if (!text || compiling) return;
    setErrorMsg('');
    setCompiling(true);
    try {
      const res = await api.compileVideoTranscript({
        transcriptId: target?.id,
        title: target?.title,
        transcript: text,
        url: target?.url,
        author: target?.author,
        userAngle: userAngle.trim() || undefined,
        platforms: selectedPlatforms,
        useModel: useGemini,
        model: 'gemini-4-hydrogen',
      });
      setCompiledResult(res);
      setActiveVariantIdx(0);
      setStatusMsg(
        `⚡ 已立项「${res.project?.title}」并并发改写 ${res.compiled?.variantCount || 0} 个平台（耗时 ${(res.compiled?.totalDurationMs / 1000).toFixed(1)}s · 门禁：${res.compiled?.allGatesGreen ? '全部绿灯 ✓' : '需微调'}）`
      );
      onRefreshProjects?.();
      await loadHistory();
    } catch (e: any) {
      setErrorMsg(e.message || '改写多平台失败');
    } finally {
      setCompiling(false);
    }
  };

  const handleDelete = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await api.deleteVideoTranscript(id);
      if (active?.id === id) {
        setActive(null);
        setEditedTranscript('');
        setCompiledResult(null);
      }
      await loadHistory();
    } catch {}
  };

  const activeVariant = compiledResult?.compiled?.variants?.[activeVariantIdx];

  return (
    <div className="panel p-4 space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <Video className="w-4 h-4 text-accent" />
            <h3 className="text-sm font-bold text-primary">粘贴视频链接 → 秒提口播逐字稿 → 一键改写多平台</h3>
            <span className={`text-[10px] px-2 py-0.5 rounded-full border font-mono ${runtime?.ready ? 'bg-success/10 text-success border-subtle' : 'bg-warning/10 text-warning border-subtle'}`}>
              {runtime?.ready ? 'yt-dlp + ffmpeg + Gemini 3.5 ASR 已就绪' : '检测工具链中...'}
            </span>
          </div>
          <p className="text-[11px] text-muted">
            直接粘贴抖音 / B站 / YouTube / 小红书 / X 的分享文案或链接，自动抽链、优先秒抓原生字幕或走 Gemini 语音转写 + 同音错字温和校对，转头直接 100x 并发改写五平台。
          </p>
        </div>
      </div>

      {/* Step 1: Paste URL & Extract */}
      <div className="space-y-2.5">
        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={inputUrl}
            onChange={e => setInputUrl(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') runExtract(false); }}
            placeholder="粘贴抖音/B站/YouTube/小红书/X 视频链接或整段 App 分享文案..."
            className="field flex-1 text-xs"
          />
          <button
            type="button"
            onClick={() => runExtract(false)}
            disabled={extracting || compiling || !inputUrl.trim()}
            className="px-3.5 py-2 rounded-xl bg-surface-subtle hover:bg-surface-hover border border-strong text-primary text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-40 whitespace-nowrap"
          >
            <FileText className={`w-3.5 h-3.5 text-accent ${extracting ? 'animate-pulse' : ''}`} />
            <span>{extracting ? '提取口播中...' : '秒提口播逐字稿'}</span>
          </button>
          <button
            type="button"
            onClick={() => runExtract(true)}
            disabled={extracting || compiling || !inputUrl.trim()}
            className="btn-primary text-xs whitespace-nowrap disabled:opacity-40"
          >
            <Zap className="w-3.5 h-3.5" />
            <span>{extracting || compiling ? '流水线执行中...' : '提取并一键改写多平台'}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-[11px] text-muted">
          <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
            <input type="checkbox" checked={proofread} onChange={e => setProofread(e.target.checked)} className="rounded" />
            <span>同音错字温和校对（仅修错词/专有名词，保留原口吻）</span>
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
            <input type="checkbox" checked={preferSubtitles} onChange={e => setPreferSubtitles(e.target.checked)} className="rounded" />
            <span>优先原生字幕极速秒提</span>
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
            <input type="checkbox" checked={useBrowserCookies} onChange={e => setUseBrowserCookies(e.target.checked)} className="rounded" />
            <span>读取 Chrome 登录态（抖音/B站防拦截）</span>
          </label>
        </div>
      </div>

      {errorMsg && (
        <div className="px-3 py-2 rounded-xl bg-danger/10 border border-strong text-xs text-danger flex items-center gap-1.5">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}
      {statusMsg && (
        <div className="px-3 py-2 rounded-xl bg-success/10 border border-subtle text-xs text-success">
          {statusMsg}
        </div>
      )}

      {/* Recent Extracted History Pills */}
      {history.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-muted mr-1">已提口播 ({history.length})：</span>
          {history.slice(0, 8).map(item => (
            <button
              key={item.id}
              type="button"
              onClick={() => { setActive(item); setEditedTranscript(item.transcript || ''); setCompiledResult(null); }}
              className={`px-2.5 py-1 rounded-lg border text-[11px] flex items-center gap-1.5 max-w-[240px] transition ${active?.id === item.id ? 'bg-accent-soft border-accent text-accent font-semibold' : 'bg-surface-subtle border-subtle text-secondary hover:bg-surface-hover'}`}
            >
              <span className="uppercase font-mono text-[10px] opacity-75">{item.platform}</span>
              <span className="truncate">{item.title}</span>
              <span onClick={e => handleDelete(item.id, e)} className="opacity-60 hover:text-danger ml-0.5"><Trash2 className="w-2.5 h-2.5" /></span>
            </button>
          ))}
        </div>
      )}

      {/* Step 2: Active Transcript & 1-Click Multi-Platform Rewrite */}
      {active && (
        <div className="p-3.5 rounded-xl bg-surface-subtle border border-subtle space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                <span className="px-1.5 py-0.5 rounded bg-surface border border-subtle text-accent uppercase">{active.platform}</span>
                <span className="px-1.5 py-0.5 rounded bg-surface border border-subtle text-secondary">
                  {active.method === 'subtitles' ? '原生字幕' : active.modelUsed}
                </span>
                {active.proofreadApplied && <span className="px-1.5 py-0.5 rounded bg-success/10 text-success">已同音温和校对</span>}
                {active.durationSec != null && <span className="text-muted">{active.durationSec}s</span>}
                <span className="text-muted">{editedTranscript.length} 字</span>
              </div>
              <div className="text-xs font-bold text-primary truncate">{active.title}</div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => copyText('transcript', editedTranscript)}
                className="px-2.5 py-1 rounded-lg bg-surface hover:bg-surface-hover border border-subtle text-[11px] text-secondary flex items-center gap-1"
              >
                {copiedKey === 'transcript' ? <><Check className="w-3 h-3 text-success" />已复制</> : <><Copy className="w-3 h-3" />复制逐字稿</>}
              </button>
              {active.url && (
                <a href={active.url} target="_blank" rel="noopener noreferrer" className="px-2.5 py-1 rounded-lg bg-surface hover:bg-surface-hover border border-subtle text-[11px] text-secondary flex items-center gap-1">
                  <ExternalLink className="w-3 h-3" />原视频
                </a>
              )}
            </div>
          </div>

          <textarea
            rows={6}
            value={editedTranscript}
            onChange={e => setEditedTranscript(e.target.value)}
            className="w-full p-3 rounded-xl bg-surface border border-strong text-xs text-primary leading-relaxed focus:outline-none focus:border-accent"
          />

          <div className="space-y-2 pt-1 border-t border-subtle">
            <input
              type="text"
              value={userAngle}
              onChange={e => setUserAngle(e.target.value)}
              placeholder="可选：补一句你的独家切入观点（会自动揉进 X / 小红书 / 公众号 / 抖音 / 视频号 五平台改写中）"
              className="field text-xs"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {PLATFORMS.map(p => {
                  const on = selectedPlatforms.includes(p.id);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setSelectedPlatforms(prev => on ? prev.filter(x => x !== p.id) : [...prev, p.id])}
                      className={`px-2 py-1 rounded-lg text-[11px] border transition ${on ? 'bg-accent-soft border-accent text-accent font-semibold' : 'bg-surface border-subtle text-muted'}`}
                    >
                      {p.label}
                    </button>
                  );
                })}
                <label className="inline-flex items-center gap-1 text-[11px] text-secondary ml-1 cursor-pointer select-none">
                  <input type="checkbox" checked={useGemini} onChange={e => setUseGemini(e.target.checked)} className="rounded" />
                  <Sparkles className="w-3 h-3 text-accent" /><span>Gemini 4 深度重写</span>
                </label>
              </div>
              <button
                type="button"
                onClick={() => runCompile()}
                disabled={compiling || !editedTranscript.trim() || selectedPlatforms.length === 0}
                className="btn-primary text-xs disabled:opacity-40"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${compiling ? 'animate-spin' : ''}`} />
                <span>{compiling ? '正在并发改写多平台...' : '⚡ 立项并 100x 并发改写多平台'}</span>
              </button>
            </div>
          </div>

          {/* Inline Compiled Multi-Platform Preview */}
          {compiledResult?.compiled?.variants?.length > 0 && (
            <div className="p-3 rounded-xl bg-surface border border-strong space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {compiledResult.compiled.variants.map((v: any, idx: number) => (
                    <button
                      key={`${v.platform}-${idx}`}
                      type="button"
                      onClick={() => setActiveVariantIdx(idx)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition ${idx === activeVariantIdx ? 'bg-accent-soft border-accent text-accent' : 'bg-surface-subtle border-subtle text-secondary'}`}
                    >
                      {v.platform} · {v.guardReport?.passedBlacklist && v.maitianValidation?.valid ? '✓' : '!'}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2 text-[11px]">
                  {onOpenProject && compiledResult.project?.id && (
                    <button type="button" onClick={() => onOpenProject(compiledResult.project.id)} className="text-accent hover:underline font-semibold">打开项目工坊 →</button>
                  )}
                  {onOpenInMaitian && compiledResult.project?.id && (
                    <button type="button" onClick={() => onOpenInMaitian(compiledResult.project.id)} className="px-2.5 py-1 rounded-lg bg-warning/15 text-warning font-bold flex items-center gap-1">
                      去麦田发车<ArrowUpRight className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
              {activeVariant && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="font-bold text-primary">{activeVariant.title}</span>
                    <div className="flex items-center gap-2 font-mono text-[10px]">
                      <span className="text-success">铁律 {activeVariant.guardReport?.passedBlacklist ? '✓' : '✗'}</span>
                      <span className="text-info">防限流 {activeVariant.maitianValidation?.valid ? '✓' : '✗'}</span>
                      <span className="text-muted">AI风险 {activeVariant.guardReport?.aiScore}%</span>
                      <button
                        type="button"
                        onClick={() => copyText('variant', activeVariant.content)}
                        className="px-2 py-0.5 rounded bg-surface-subtle hover:bg-surface-hover border border-subtle text-secondary font-sans flex items-center gap-1"
                      >
                        {copiedKey === 'variant' ? <><Check className="w-2.5 h-2.5 text-success" />已复制</> : <><Copy className="w-2.5 h-2.5" />复制成稿</>}
                      </button>
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-surface-subtle border border-subtle text-xs text-primary whitespace-pre-wrap leading-relaxed max-h-56 overflow-y-auto">
                    {activeVariant.content}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
