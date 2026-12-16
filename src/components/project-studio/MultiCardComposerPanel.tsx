import React, { useState, useEffect } from 'react';
import { Layers, Download, ArrowUp, ArrowDown, Film, Play, AlertCircle, Mic, Volume2, Sparkles } from 'lucide-react';
import type { ContentProject, PlatformVariant, VariantCover } from '../../types';
import { api } from '../../api';
import { useToast } from '../ToastProvider';

interface MultiCardComposerPanelProps {
  project: ContentProject; variant: PlatformVariant; liveContent?: string;
  cardTexts: Record<string, string>; onChangeCardTexts: (texts: Record<string, string>) => void;
  onUpdateCovers: (covers: VariantCover[]) => void;
}

const GEMINI_VOICES = [
  ['Puck', 'Puck · 极客松弛男声（教程/科技首推）'],
  ['Zephyr', 'Zephyr · 清亮活力（快节奏口播）'],
  ['Kore', 'Kore · 干练稳重（深度拆解/商业）'],
  ['Aoede', 'Aoede · 温暖自然女声（故事/种草）'],
  ['Charon', 'Charon · 磁性浑厚（硬核纪录/旁白）'],
] as const;

const COVER_USAGES = [
  ['primary', '主封面 (primary)'], ['card', '图文卡片 (card)'], ['body_image', '公众号正文插图 (body_image)'],
  ['channels_vertical', '视频号竖版 (channels_vertical)'], ['channels_horizontal', '视频号横版 (channels_horizontal)'], ['poster', '海报 (poster)'],
] as const;

export const MultiCardComposerPanel: React.FC<MultiCardComposerPanelProps> = ({
  project, variant, liveContent, cardTexts, onChangeCardTexts, onUpdateCovers,
}) => {
  const { showToast } = useToast();
  const [compose, setCompose] = useState({ busy: false, duration: 3, musicPath: '', result: null as any, error: null as string | null });
  const [tts, setTts] = useState({
    voice: 'Puck', style: '干脆利落、自然松弛的年轻技术博主口吻，中英术语发音纯正，不拿腔拿调',
    script: variant.content || '', busy: false, error: null as string | null,
    result: null as { audioUrl: string; durationSec?: number; voice?: string; authMode?: string } | null,
  });

  useEffect(() => { setTts(t => ({ ...t, script: variant.content || '' })); }, [variant.id]);
  const covers = variant.covers || [];

  const handleGenerateTts = async () => {
    const clean = tts.script.trim();
    if (!clean) return showToast('请先输入或同步需要配音的旁白台词', 'warning');
    try {
      setTts(t => ({ ...t, busy: true, error: null }));
      const res = await api.generateGeminiTts({ text: clean, voice: tts.voice, style: tts.style.trim() || undefined, model: 'gemini-3.8-flash-tts' });
      if (!res.success || !res.audioUrl) return setTts(t => ({ ...t, error: res.error || 'Gemini 3.8 语音合成未返回音频' }));
      setTts(t => ({ ...t, result: { audioUrl: res.audioUrl!, durationSec: res.durationSec, voice: res.voice, authMode: res.authMode } }));
      setCompose(c => ({ ...c, musicPath: res.audioUrl! }));
      showToast(`Gemini 真人口播已生成（${res.durationSec ? `${res.durationSec}s · ` : ''}${res.voice || tts.voice}），已自动填入合成音轨`, 'success');
    } catch (e: any) { setTts(t => ({ ...t, error: e.message || '调用配音接口失败' })); }
    finally { setTts(t => ({ ...t, busy: false })); }
  };

  const reorder = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= covers.length) return;
    const next = [...covers]; [next[idx], next[target]] = [next[target], next[idx]];
    onUpdateCovers(next);
  };

  const exportDeck = () => {
    const lines = [
      '---', `projectId: "${project.id}"`, `variantId: "${variant.id}"`, `format: "${variant.format}"`, `cardsCount: ${covers.length}`, `date: "${new Date().toISOString()}"`, '---', '',
      `# 有序图文卡片清单: ${variant.title}`, '', variant.content, '', '## 卡片分页与独立文案清单', '',
      ...covers.flatMap((c, i) => [`### 卡片 P${i + 1} (${c.ratio})`, `- 图片URL: ${c.url}`, `- 尺寸: ${c.width || '?'}×${c.height || '?'}`, `- 本页独立卡片文案: ${cardTexts[c.id] || '（无单独卡片文案，使用主文案）'}`, '']),
    ];
    const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' }));
    Object.assign(document.createElement('a'), { href: url, download: `ordered-deck-${project.id}.md` }).click();
    URL.revokeObjectURL(url); showToast('有序图文包 Markdown 已下载', 'success');
  };

  const runComposeVideo = async () => {
    try {
      setCompose(c => ({ ...c, busy: true, error: null, result: null }));
      const res = await api.composeImagesToVideo({ imagePaths: covers.map(c => c.url).filter(Boolean), durationPerImage: compose.duration, musicPath: compose.musicPath.trim() || undefined });
      if (!res.success) {
        setCompose(c => ({ ...c, error: res.missingDependency === 'ffmpeg' ? '缺少本地视频合成运行器 ffmpeg 依赖，请使用上方「导出有序图文包」交付，或在 PATH 中安装 ffmpeg。' : res.error || '合成执行异常' }));
      } else {
        setCompose(c => ({ ...c, result: res }));
        showToast(`本地视频合成完成（时长 ${res.duration}s）`, 'success');
      }
    } catch (e: any) { setCompose(c => ({ ...c, error: e.message })); }
    finally { setCompose(c => ({ ...c, busy: false })); }
  };

  return (
    <div className="space-y-3">
      {/* Gemini 3.8 TTS */}
      <div className="p-3.5 bg-surface-subtle border border-subtle rounded-xl space-y-2.5">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center space-x-2">
            <Mic className="w-4 h-4 text-secondary" /><span className="text-xs font-bold text-primary">Gemini 3.8 真人口播旁白工坊</span>
            <span className="text-[11px] px-1.5 py-0.5 rounded bg-surface-subtle text-secondary border border-subtle tabular-nums">支持 Google Cloud $100 赠金 & AI Studio</span>
          </div>
          <div className="flex items-center space-x-2">
            <button type="button" onClick={() => { setTts(t => ({ ...t, script: liveContent ?? variant.content ?? '' })); showToast('已同步上方当前文案至配音台词框', 'info'); }} className="px-2.5 py-1 rounded-lg bg-surface-subtle hover:bg-surface-hover text-secondary text-[11px] font-medium border border-strong">同步当前文案</button>
            <button type="button" onClick={handleGenerateTts} disabled={tts.busy} className="px-3 py-1 btn-primary disabled:opacity-50">
              <Sparkles className="w-3.5 h-3.5" /><span>{tts.busy ? '正在合成真人口播...' : '生成 Gemini 真人口播'}</span>
            </button>
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
          <label><span className="text-muted text-[11px] block mb-1">播报音色 (Gemini 3.8 Prebuilt Voices)</span>
            <select value={tts.voice} onChange={e => setTts(t => ({ ...t, voice: e.target.value }))} className="w-full px-2.5 py-1.5 bg-surface-subtle border border-strong rounded-lg text-primary text-xs">
              {GEMINI_VOICES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          <label><span className="text-muted text-[11px] block mb-1">语气导演指令 (speech_metadata.style，勿混入正文)</span>
            <input type="text" value={tts.style} onChange={e => setTts(t => ({ ...t, style: e.target.value }))} placeholder="例如：干脆利落的技术博主口吻" className="w-full px-2.5 py-1.5 bg-surface-subtle border border-strong rounded-lg text-primary text-xs" />
          </label>
        </div>
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px] text-muted">
            <span>配音逐字稿（支持呼吸停顿标签）</span>
            <div className="flex items-center space-x-1.5">
              {['<short pause>', '<breath>'].map(tag => <button key={tag} type="button" onClick={() => setTts(t => ({ ...t, script: `${t.script} ${tag} ` }))} className="px-1.5 py-0.5 rounded bg-surface hover:bg-surface-hover text-accent border border-subtle tabular-nums">+ {tag}</button>)}
            </div>
          </div>
          <textarea rows={3} value={tts.script} onChange={e => setTts(t => ({ ...t, script: e.target.value }))} placeholder="输入需要 Gemini 3.8 朗读的旁白台词..." className="w-full p-2.5 bg-surface-subtle border border-strong rounded-lg text-xs text-primary leading-relaxed" />
        </div>
        {tts.error && <div className="p-2.5 bg-danger/10 border border-subtle rounded-lg text-[11px] text-danger flex items-start space-x-1.5"><AlertCircle className="w-3.5 h-3.5 text-danger shrink-0 mt-0.5" /><span>{tts.error}</span></div>}
        {tts.result && (
          <div className="p-2.5 bg-surface-subtle border border-subtle rounded-lg space-y-2">
            <div className="flex items-center justify-between flex-wrap gap-2 text-xs">
              <div className="flex items-center space-x-2 text-secondary font-semibold">
                <Volume2 className="w-4 h-4 text-secondary" />
                <span>真人口播已就绪 ({tts.result.voice} · {tts.result.durationSec ? `${tts.result.durationSec}s` : 'WAV'})</span>
                <span className="text-[11px] px-1.5 py-0.5 rounded bg-accent-soft text-accent border border-subtle tabular-nums">{tts.result.authMode === 'vertex_express' ? 'Vertex $100 赠金通道' : 'Gemini 3.8 原生音频'}</span>
              </div>
              <a href={tts.result.audioUrl} download={`gemini-voiceover-${project.id}.wav`} className="px-2.5 py-1 btn-primary text-[11px] font-medium"><Download className="w-3 h-3" /><span>下载 .wav 旁白音轨</span></a>
            </div>
            <audio src={tts.result.audioUrl} controls className="w-full h-8" />
          </div>
        )}
      </div>

      {/* Multi-Card Deck & FFmpeg Composer */}
      {covers.length > 0 && (
        <div className="p-3.5 panel space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-primary flex items-center space-x-2"><Layers className="w-4 h-4 text-secondary" /><span>多图卡片分页与排序管理 ({covers.length} 页)</span></span>
            <button type="button" onClick={exportDeck} className="px-2.5 py-1 rounded-lg bg-surface-subtle hover:bg-surface-hover text-primary text-xs font-medium flex items-center space-x-1 border border-strong"><Download className="w-3.5 h-3.5 text-accent" /><span>导出有序图文包 (Markdown)</span></button>
          </div>
          <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
            {covers.map((cov, idx) => (
              <div key={cov.id} className="p-2.5 bg-surface-subtle border border-subtle rounded-xl flex items-start gap-3">
                <div className="w-20 shrink-0 space-y-1.5">
                  <div className="aspect-[3/4] bg-surface rounded-lg overflow-hidden border border-subtle flex items-center justify-center">
                    {cov.url ? <img src={cov.url} alt={cov.name} className="w-full h-full object-cover" /> : <span className="text-[11px] text-muted">待导入</span>}
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-muted tabular-nums"><span>P{idx + 1}</span><span>{cov.width && cov.height ? `${cov.width}×${cov.height}` : cov.ratio}</span></div>
                  <div className="flex items-center space-x-1">
                    <button type="button" onClick={() => reorder(idx, -1)} disabled={idx === 0} className="p-1 rounded bg-surface-subtle hover:bg-surface-hover disabled:opacity-30 text-secondary" title="向上移动"><ArrowUp className="w-3 h-3" /></button>
                    <button type="button" onClick={() => reorder(idx, 1)} disabled={idx === covers.length - 1} className="p-1 rounded bg-surface-subtle hover:bg-surface-hover disabled:opacity-30 text-secondary" title="向下移动"><ArrowDown className="w-3 h-3" /></button>
                  </div>
                </div>
                <div className="flex-1 space-y-1.5 min-w-0">
                  <div className="flex items-center justify-between text-[11px]"><span className="font-semibold text-secondary">本页独立卡片文案 (与发布正文分离)</span><span className="text-[11px] text-muted font-mono">{cardTexts[cov.id]?.length || 0} 字</span></div>
                  <textarea value={cardTexts[cov.id] ?? ''} rows={2} onChange={e => onChangeCardTexts({ ...cardTexts, [cov.id]: e.target.value })} placeholder="填写此单页卡片上的标题或正文..." className="w-full p-2 bg-surface-subtle border border-strong rounded-lg text-xs text-primary resize-none" />
                  <div className="flex items-center space-x-3 text-[11px]">
                    <label className="flex items-center space-x-1.5"><span className="text-muted">素材角色:</span>
                      <select value={cov.usage || 'card'} onChange={e => onUpdateCovers(covers.map((c, i) => (i === idx ? { ...c, usage: e.target.value as any } : c)))} className="bg-surface-subtle border border-strong rounded px-1.5 py-0.5 text-primary text-[11px]">
                        {COVER_USAGES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                      </select>
                    </label>
                    {cov.usage === 'body_image' && (
                      <label className="flex items-center space-x-1"><span className="text-muted">插图标记:</span>
                        <input type="text" value={cov.name || `[插图${idx + 1}]`} onChange={e => onUpdateCovers(covers.map((c, i) => (i === idx ? { ...c, name: e.target.value } : c)))} className="bg-surface-subtle border border-strong rounded px-1 py-0.5 text-primary text-[11px] w-20 font-mono" />
                      </label>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className="p-3 bg-surface-subtle border border-subtle rounded-xl space-y-2.5">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center space-x-1.5">
                <Film className="w-4 h-4 text-secondary" /><span className="text-xs font-bold text-primary">合成动感视频 (本地 FFmpeg 运行器)</span>
                <span className="text-[11px] px-1.5 py-0.5 rounded bg-surface-subtle text-secondary border border-subtle tabular-nums">{compose.musicPath.trim() ? '挂载真人口播/配乐 MP4' : '无音乐静音 MP4'}</span>
              </div>
              <button type="button" onClick={runComposeVideo} disabled={compose.busy} className="px-3 py-1 btn-primary disabled:opacity-50"><Play className="w-3.5 h-3.5" /><span>{compose.busy ? '正在合成...' : '运行本地视频合成'}</span></button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <label><span className="text-muted text-[11px] block mb-1">每张卡片停留时长 (秒)</span>
                <input type="number" min="1" max="10" value={compose.duration} onChange={e => setCompose(c => ({ ...c, duration: Math.max(1, parseInt(e.target.value) || 3) }))} className="w-full px-2 py-1 bg-surface-subtle border border-strong rounded text-primary tabular-nums text-xs" />
              </label>
              <label><span className="text-muted text-[11px] block mb-1">旁白/配乐音轨路径</span>
                <input type="text" value={compose.musicPath} onChange={e => setCompose(c => ({ ...c, musicPath: e.target.value }))} placeholder="留空即输出无音乐静音视频" className="w-full px-2 py-1 bg-surface-subtle border border-strong rounded text-primary tabular-nums text-xs" />
              </label>
            </div>
            {compose.error && <div className="p-2.5 bg-danger/10 border border-subtle rounded-lg text-[11px] text-danger flex items-start space-x-1.5"><AlertCircle className="w-3.5 h-3.5 text-danger shrink-0 mt-0.5" /><span>{compose.error}</span></div>}
            {compose.result && (
              <div className="p-2.5 bg-surface-subtle border border-subtle rounded-lg space-y-2">
                <div className="flex items-center justify-between text-xs font-semibold text-secondary">
                  <span>本地视频合成成功 (时长: {compose.result.duration}s)</span>
                  <a href={compose.result.videoUrl} download="composed-cards.mp4" className="px-2.5 py-1 btn-primary text-[11px]"><Download className="w-3 h-3" /><span>下载生成的 MP4</span></a>
                </div>
                <div className="aspect-video bg-media rounded-lg overflow-hidden border border-subtle max-h-40 flex items-center justify-center"><video src={compose.result.videoUrl} controls className="w-full h-full object-contain" /></div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
