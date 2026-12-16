import { PageHeader } from './ui/PageHeader';
import React, { useState, useEffect } from 'react';
import { Layers, Sparkles, Copy, Check, Download, Video, FileText, Image as ImageIcon, Palette, RefreshCw, Zap, CheckCircle2, Trash2, Feather, Smartphone } from 'lucide-react';
import { MatrixPack, PlatformMaterial, CoverDesign, CarouselCard, Post, PersonaProfile } from '../types';
import { api } from '../api';

type PlatformKey = 'wechatArticle' | 'wechatChannels' | 'douyin' | 'xiaohongshu' | 'twitter';
type MatrixTab = PlatformKey | 'covers';

interface MatrixStudioProps {
  posts: Post[];
  activePost?: Post | null;
  persona: PersonaProfile | null;
  initialPlatform?: MatrixTab;
}

const PLATFORMS: Record<PlatformKey, { tab: string; title: string; badge: string; sub: string; tLbl: string; cLbl: string; tipLbl: string; aspect: string; Icon?: React.FC<{ className?: string }> }> = {
  wechatArticle: { tab: '微信公众号', title: '微信公众号 · 深度图文专栏', badge: '深度排版长文', sub: '长图文深度排版 · 2.35:1 头图封面 · 金句引用', tLbl: '公众号主打文章标题：', cLbl: '正文排版长文：', tipLbl: '公众号发布建议', aspect: 'aspect-[2.35/1]' },
  wechatChannels: { tab: '微信视频号 (双封面)', title: '微信视频号 · 短视频专栏', badge: '双封面方案', sub: '短视频口播 · ①原本封面 + ②朋友圈转发卡片', tLbl: '视频号标题（30字内情绪共鸣）：', cLbl: '短视频口播脚本 / 简介：', tipLbl: '视频号运营诀窍', aspect: 'aspect-[3/4] max-h-48', Icon: Video },
  douyin: { tab: '抖音 (视频+图文)', title: '抖音 · 视频与图文双栖', badge: '9:16 竖版封面', sub: '短视频分镜口播 · 4张图文轮播卡片', tLbl: '抖音反差吸睛标题：', cLbl: '短视频口播脚本：', tipLbl: '抖音流量抓手', aspect: 'aspect-[9/16] max-h-56 mx-auto', Icon: Smartphone },
  xiaohongshu: { tab: '小红书 (图文卡片)', title: '小红书 · 视觉图文与视频', badge: '3:4 封面 + 卡片', sub: '3:4 封面 · 4-6张图文卡片拆解 · Emoji排版', tLbl: '小红书爆款标题 (带Emoji)：', cLbl: '笔记全文：', tipLbl: '小红书运营核心', aspect: 'aspect-[3/4] max-h-56 mx-auto', Icon: ImageIcon },
  twitter: { tab: '推特 / X (纯文字)', title: '推特 / X · 纯文字深度矩阵', badge: '纯文字模式', sub: '纯文字单条爆款推文 · 长 Thread 串联', tLbl: '', cLbl: '① 极简爆款单推（<280 字符）：', tipLbl: '推特发布策略', aspect: '', Icon: Feather },
};

const CoverCard: React.FC<{ cover: CoverDesign; aspect: string; grad: string; copyKey: string; copiedKey: string | null; onCopy: (t: string, k: string) => void; accent: string; titlePrefix?: string }> = ({
  cover, aspect, grad, copyKey, copiedKey, onCopy, accent, titlePrefix = '',
}) => (
  <div className="p-3.5 rounded-xl bg-surface-subtle border border-subtle space-y-2.5 flex flex-col justify-between">
    <div className="flex items-center justify-between text-xs">
      <span className={`font-bold flex items-center gap-1 ${accent}`}><Palette className="w-3.5 h-3.5" />{titlePrefix}{cover.name}</span>
      <span className="text-[11px] tabular-nums px-1.5 py-0.5 rounded bg-surface text-muted border border-subtle">{cover.ratio}</span>
    </div>
    <div className={`${aspect} rounded-lg ${grad} border p-3.5 flex flex-col justify-between text-center shadow-panel`}>
      <div className="text-[11px] uppercase tabular-nums text-muted">{cover.name}</div>
      <div>
        <h4 className="text-sm font-black text-primary leading-tight">{cover.headline}</h4>
        {cover.subheadline && <p className="text-[11px] text-secondary mt-1">{cover.subheadline}</p>}
      </div>
    </div>
    <div className="space-y-1 text-xs">
      <div className="flex justify-between text-[11px] text-muted">
        <span>AI 生图 Prompt：</span>
        <button onClick={() => onCopy(cover.visualPrompt, copyKey)} className={`${accent} hover:opacity-80 flex items-center gap-1`}>
          {copiedKey === copyKey ? <Check className="w-3 h-3 text-success" /> : <Copy className="w-3 h-3" />}复制
        </button>
      </div>
      <div className="p-2 rounded bg-surface border border-subtle text-[11px] text-secondary font-mono line-clamp-2">{cover.visualPrompt}</div>
      {cover.layoutNotes && <p className="text-[11px] text-muted">{cover.layoutNotes}</p>}
    </div>
  </div>
);

const CardsGrid: React.FC<{ cards: CarouselCard[]; cols?: string; accent: string }> = ({ cards, cols = 'sm:grid-cols-2', accent }) => (
  <div className={`grid grid-cols-1 ${cols} gap-2.5`}>
    {cards.map((c, i) => (
      <div key={i} className="p-3 rounded-xl bg-surface-subtle border border-subtle space-y-1">
        <div className="flex justify-between text-[11px]">
          <span className={`font-bold ${accent}`}>Card {c.pageIndex}: {c.title}</span>
          <span className="text-[11px] text-muted tabular-nums">[{c.pageType}]</span>
        </div>
        <ul className="text-[11px] text-secondary space-y-0.5 pl-3 list-disc">{c.bulletPoints.map((bp, j) => <li key={j}>{bp}</li>)}</ul>
      </div>
    ))}
  </div>
);

const PlatformEditorCard: React.FC<{
  platformKey: PlatformKey;
  data: PlatformMaterial;
  onUpdate: (field: string, val: any) => void;
  onCopy: () => void;
  copiedKey: string | null;
  onCopySnippet: (t: string, k: string) => void;
}> = ({ platformKey, data, onUpdate, onCopy, copiedKey, onCopySnippet }) => {
  const [douyinTab, setDouyinTab] = useState<'video' | 'imageText'>('video');
  const m = PLATFORMS[platformKey];
  const copied = copiedKey === `platform-${platformKey}`;

  return (
    <div className="p-5 panel space-y-4 animate-fade-in">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-subtle">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-base font-bold text-primary">{m.title}</span>
            <span className="text-[11px] px-2 py-0.5 rounded-full border font-medium platform-label">{m.badge}</span>
          </div>
          <p className="text-xs text-muted mt-0.5">{m.sub}</p>
        </div>
        <div className="flex items-center gap-2">
          {platformKey === 'douyin' && (
            <div className="flex p-1 bg-surface-subtle rounded-xl border border-subtle">
              {([['video', '口播'], ['imageText', '图文卡片']] as const).map(([k, lbl]) => (
                <button key={k} onClick={() => setDouyinTab(k)} className={`px-2.5 py-1 rounded-lg text-xs font-semibold ${douyinTab === k ? 'segment-active' : 'text-muted hover:text-primary'}`}>{lbl}</button>
              ))}
            </div>
          )}
          <button onClick={onCopy} className="px-3.5 py-1.5 btn-primary">
            {copied ? <><Check className="w-3.5 h-3.5" />已复制</> : <><Copy className="w-3.5 h-3.5" />一键复制</>}
          </button>
        </div>
      </div>

      {platformKey !== 'twitter' && (
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-secondary">{m.tLbl}</label>
          <input value={data.title} onChange={e => onUpdate('title', e.target.value)} className="w-full px-3.5 py-2 bg-surface-subtle border border-strong rounded-lg text-sm font-bold text-primary focus:outline-none focus:border-accent" />
          {data.candidateTitles?.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <span className="text-[11px] text-muted">备选：</span>
              {data.candidateTitles.map((cand, i) => <button key={i} onClick={() => onUpdate('title', cand)} className="text-[11px] px-2 py-0.5 rounded bg-surface-subtle hover:bg-surface-hover text-secondary">{cand}</button>)}
            </div>
          )}
        </div>
      )}

      {platformKey !== 'twitter' && data.covers?.length > 0 && (
        <div className={`grid grid-cols-1 ${data.covers.length > 1 ? 'md:grid-cols-2' : ''} gap-3`}>
          {data.covers.slice(0, platformKey === 'wechatChannels' ? 2 : 1).map((cov, i) => (
            <CoverCard
              key={cov.id || i} cover={cov}
              aspect={platformKey === 'wechatChannels' && i === 1 ? 'aspect-[2.35/1]' : m.aspect}
              grad="bg-surface border-subtle"
              copyKey={`prompt-${platformKey}-${i}`} copiedKey={copiedKey} onCopy={onCopySnippet}
              accent="text-accent"
              titlePrefix={platformKey === 'wechatChannels' ? (i === 0 ? '① ' : '② ') : ''}
            />
          ))}
        </div>
      )}

      {platformKey === 'xiaohongshu' && data.cards?.length ? (
        <div className="space-y-2">
          <span className="text-xs font-bold text-primary flex items-center gap-1.5"><ImageIcon className="w-3.5 h-3.5 text-secondary" />多图轮播卡片 ({data.cards.length} 张)</span>
          <CardsGrid cards={data.cards} cols="sm:grid-cols-2 md:grid-cols-3" accent="text-secondary" />
        </div>
      ) : null}

      {platformKey === 'douyin' && douyinTab === 'imageText' ? (
        <div className="space-y-3">
          {data.cards && <CardsGrid cards={data.cards} accent="text-secondary" />}
          {data.secondaryContent !== undefined && (
            <textarea rows={3} value={data.secondaryContent} onChange={e => onUpdate('secondaryContent', e.target.value)} placeholder="图文配文描述..." className="w-full p-2.5 bg-surface-subtle border border-strong rounded-lg text-xs text-primary" />
          )}
        </div>
      ) : (
        <div className="space-y-1">
          <div className="flex justify-between text-xs"><label className="font-medium text-secondary">{m.cLbl}</label>{platformKey === 'twitter' && <span className="text-[11px] text-muted tabular-nums">{data.content.length} 字符</span>}</div>
          <textarea rows={platformKey === 'twitter' ? 5 : 10} value={data.content} onChange={e => onUpdate('content', e.target.value)} className="w-full p-3.5 bg-surface-subtle border border-strong rounded-lg text-xs sm:text-sm text-primary focus:outline-none focus:border-accent leading-relaxed whitespace-pre-wrap" />
        </div>
      )}

      {platformKey === 'twitter' && (
        <>
          <div className="space-y-1">
            <div className="flex justify-between text-xs">
              <label className="font-medium text-secondary">② 深度长 Thread 线程：</label>
              <button onClick={() => onCopySnippet(data.secondaryContent || '', 'thread-copy')} className="text-[11px] text-accent hover:underline flex items-center gap-1">
                {copiedKey === 'thread-copy' ? <Check className="w-3 h-3 text-success" /> : <Copy className="w-3 h-3" />}复制 Thread
              </button>
            </div>
            <textarea rows={9} value={data.secondaryContent || ''} onChange={e => onUpdate('secondaryContent', e.target.value)} placeholder="1/n 线程推文内容..." className="w-full p-3.5 bg-surface-subtle border border-strong rounded-lg text-xs text-primary leading-relaxed whitespace-pre-wrap font-mono" />
          </div>
          {data.tags?.length > 0 && (
            <div className="flex flex-wrap gap-1.5 text-xs">{data.tags.map((t, i) => <span key={i} className="px-2 py-0.5 rounded bg-surface border border-subtle text-secondary tabular-nums text-[11px]">#{t}</span>)}</div>
          )}
        </>
      )}

      <div className="p-3 rounded-xl border text-xs flex items-start gap-2 platform-label">
        <Sparkles className="w-4 h-4 shrink-0 mt-0.5 text-muted" /><span><strong>{m.tipLbl}</strong>：{data.platformTips}</span>
      </div>
    </div>
  );
};

export const MatrixStudio: React.FC<MatrixStudioProps> = ({ posts, activePost, initialPlatform }) => {
  const [packs, setPacks] = useState<MatrixPack[]>([]);
  const [currentPack, setCurrentPack] = useState<MatrixPack | null>(null);
  const [sourceTitle, setSourceTitle] = useState(activePost?.title || '');
  const [sourceContent, setSourceContent] = useState(activePost?.content || '');
  const [selectedPostId, setSelectedPostId] = useState(activePost?.id || '');
  const [generating, setGenerating] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [activeTab, setActiveTab] = useState<MatrixTab>(initialPlatform || 'wechatArticle');

  useEffect(() => { if (initialPlatform) setActiveTab(initialPlatform); }, [initialPlatform]);
  useEffect(() => { if (activePost) { setSourceTitle(activePost.title); setSourceContent(activePost.content); setSelectedPostId(activePost.id); } }, [activePost]);

  const loadPacks = async () => {
    try {
      const list = await api.getMatrixPacks();
      setPacks(list);
      if (list.length && !currentPack) { setCurrentPack(list[0]); setSourceTitle(list[0].sourceTitle); setSourceContent(list[0].sourceContent); }
    } catch (e) { console.error(e); }
  };

  useEffect(() => { loadPacks(); }, []);

  const copySnippet = (text: string, key: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const handleGenerate = async () => {
    if (!sourceContent.trim()) return alert('请先填写或选择母本文案内容！');
    setGenerating(true);
    try {
      const res = await api.generateMatrixPack(sourceTitle || '未命名爆款', sourceContent, selectedPostId);
      if (res.pack) { setCurrentPack(res.pack); setPacks(p => [res.pack, ...p.filter(x => x.id !== res.pack.id)]); }
    } catch (err: any) { alert(err.message || '生成全矩阵物料失败'); }
    finally { setGenerating(false); }
  };

  const handleCopyPlatform = (mat: PlatformMaterial) => {
    const parts = [`【${mat.platformName}】${mat.title}`, mat.content];
    if (mat.secondaryContent) parts.push(`--- 附加内容 ---\n${mat.secondaryContent}`);
    if (mat.tags?.length) parts.push(`标签：${mat.tags.map(t => `#${t}`).join(' ')}`);
    copySnippet(parts.join('\n\n'), `platform-${mat.platform}`);
  };

  const handleSave = async () => {
    if (!currentPack) return;
    try { await api.saveMatrixPack(currentPack.id, currentPack); setSaved(true); setTimeout(() => setSaved(false), 2000); }
    catch { alert('保存修改失败'); }
  };

  const handleDelete = async (id: string) => {
    if (!confirm('确定删除该矩阵物料包吗？')) return;
    try {
      await api.deleteMatrixPack(id);
      const rest = packs.filter(p => p.id !== id);
      setPacks(rest);
      if (currentPack?.id === id) setCurrentPack(rest[0] || null);
    } catch (e) { console.error(e); }
  };

  const updatePlatform = (k: PlatformKey, field: string, val: any) =>
    currentPack && setCurrentPack({ ...currentPack, platforms: { ...currentPack.platforms, [k]: { ...currentPack.platforms[k], [field]: val } } });

  const allCovers = currentPack
    ? (['wechatArticle', 'wechatChannels', 'douyin', 'xiaohongshu'] as PlatformKey[]).flatMap(k =>
        (currentPack.platforms[k]?.covers || []).map(cover => ({ label: currentPack.platforms[k].platformName, cover })),
      )
    : [];

  return (
    <div className="studio-page">
      <PageHeader eyebrow="内容精修 · 已嵌入 lieflat-less-ai-tone" title="全平台矩阵分发"
        description="用一篇母本生成公众号、视频号、抖音、小红书和推特的全套物料。">
        {currentPack && (
          <div className="page-actions">
            <a href={api.getMatrixExportUrl(currentPack.id)} download className="btn-secondary">
              <Download className="w-3.5 h-3.5 text-secondary" />导出 Markdown
            </a>
            <button onClick={handleSave} className="btn-primary">
              {saved ? <><Check className="w-3.5 h-3.5 text-success" />已保存</> : <><CheckCircle2 className="w-3.5 h-3.5" />保存物料包</>}
            </button>
          </div>
        )}
      </PageHeader>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-4 space-y-4">
          <div className="p-4 panel space-y-3">
            <h3 className="text-sm font-bold text-primary flex items-center gap-2"><FileText className="w-4 h-4 text-secondary" />输入母本内容</h3>
            {posts.length > 0 && (
              <select value={selectedPostId} onChange={e => { setSelectedPostId(e.target.value); const p = posts.find(x => x.id === e.target.value); if (p) { setSourceTitle(p.title); setSourceContent(p.content); } }} className="field">
                <option value="">-- 从已有文案快速载入 --</option>
                {posts.map(p => <option key={p.id} value={p.id}>{p.title} ({p.wordCount}字)</option>)}
              </select>
            )}
            <input value={sourceTitle} onChange={e => setSourceTitle(e.target.value)} placeholder="母本标题..." className="w-full px-3.5 py-2 bg-surface-subtle border border-strong rounded-lg text-xs text-primary" />
            <div>
              <textarea rows={11} value={sourceContent} onChange={e => setSourceContent(e.target.value)} placeholder="粘贴文章正文、初稿或口播稿..." className="w-full p-3 bg-surface-subtle border border-strong rounded-lg text-xs text-primary leading-relaxed whitespace-pre-wrap" />
              <div className="flex justify-between text-[11px] text-muted mt-1"><span>字数：{sourceContent.length}</span><span className="text-success tabular-nums">已接入去AI味守则</span></div>
            </div>
            <button onClick={handleGenerate} disabled={generating || !sourceContent.trim()} className="w-full py-2.5 disabled:opacity-40 btn-primary">
              {generating ? <><RefreshCw className="w-4 h-4 animate-spin" />正在适配 5 大平台...</> : <><Zap className="w-4 h-4 text-accent" />一键生成全平台物料包 </>}
            </button>
          </div>

          {packs.length > 0 && (
            <div className="p-4 panel space-y-2">
              <div className="text-xs font-semibold text-secondary flex justify-between">
                <span>历史矩阵包 ({packs.length})</span>
                <button onClick={loadPacks} className="text-[11px] text-accent hover:underline flex items-center gap-1"><RefreshCw className="w-3 h-3" />刷新</button>
              </div>
              <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
                {packs.map(pack => (
                  <div key={pack.id} onClick={() => { setCurrentPack(pack); setSourceTitle(pack.sourceTitle); setSourceContent(pack.sourceContent); }} className={`p-2.5 rounded-xl border text-xs cursor-pointer flex items-center justify-between ${currentPack?.id === pack.id ? 'bg-accent-soft border-accent text-primary' : 'bg-surface-subtle border-subtle text-muted hover:text-primary'}`}>
                    <div className="min-w-0 flex-1 mr-2">
                      <p className="font-medium truncate">{pack.sourceTitle || '未命名物料包'}</p>
                      <p className="text-[11px] text-muted">{new Date(pack.createdAt).toLocaleDateString()}</p>
                    </div>
                    <button onClick={e => { e.stopPropagation(); handleDelete(pack.id); }} className="p-1 text-muted hover:text-secondary"><Trash2 className="w-3.5 h-3.5" /></button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="lg:col-span-8 space-y-4">
          {!currentPack ? (
            <div className="empty-state bg-surface space-y-4">
              <Layers className="w-8 h-8 text-secondary mx-auto" />
              <h3 className="text-base font-bold text-primary">全平台矩阵工坊就绪</h3>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 max-w-xl mx-auto text-left">
                {(Object.keys(PLATFORMS) as PlatformKey[]).map(k => (
                  <div key={k} className="p-3 rounded-xl bg-surface-subtle border border-subtle text-xs space-y-0.5">
                    <span className="text-primary font-bold block">{PLATFORMS[k].tab}</span>
                    <span className="text-[11px] text-muted block">{PLATFORMS[k].sub}</span>
                  </div>
                ))}
                <div className="p-3 rounded-xl bg-surface-subtle border border-subtle text-xs space-y-0.5">
                  <span className="text-secondary font-bold block">封面视觉工坊</span>
                  <span className="text-[11px] text-muted block">全平台封面比例与 AI 生图 Prompt</span>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="segments">
                {(Object.keys(PLATFORMS) as PlatformKey[]).map(k => {
                  const Icon = PLATFORMS[k].Icon;
                  return (
                    <button key={k} onClick={() => setActiveTab(k)} className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 ${activeTab === k ? 'segment-active' : 'text-muted hover:text-primary hover:bg-surface-hover'}`}>
                      {Icon && <Icon className="w-3.5 h-3.5" />}{PLATFORMS[k].tab}
                    </button>
                  );
                })}
                <button onClick={() => setActiveTab('covers')} className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 ${activeTab === 'covers' ? 'segment-active' : 'text-muted hover:text-primary hover:bg-surface-hover'}`}>
                  <Palette className="w-3.5 h-3.5" />封面工坊
                </button>
              </div>

              {activeTab !== 'covers' && currentPack.platforms[activeTab] && (
                <PlatformEditorCard
                  platformKey={activeTab} data={currentPack.platforms[activeTab]}
                  onUpdate={(f, v) => updatePlatform(activeTab, f, v)}
                  onCopy={() => handleCopyPlatform(currentPack.platforms[activeTab])}
                  copiedKey={copiedKey} onCopySnippet={copySnippet}
                />
              )}

              {activeTab === 'covers' && (
                <div className="p-5 panel space-y-4">
                  <div className="pb-2 border-b border-subtle">
                    <h3 className="text-base font-bold text-primary flex items-center gap-2"><Palette className="w-4 h-4 text-secondary" />全平台封面视觉汇总 ({allCovers.length} 款)</h3>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    {allCovers.map((item, i) => (
                      <CoverCard
                        key={i} cover={item.cover} aspect="min-h-[100px]" grad="bg-surface border-subtle"
                        copyKey={`cover-all-${i}`} copiedKey={copiedKey} onCopy={copySnippet} accent="text-accent" titlePrefix={`${item.label} · `}
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
