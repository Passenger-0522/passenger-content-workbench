import { PageHeader } from './ui/PageHeader';
import React, { useState, useEffect } from 'react';
import { Sparkles, Copy, Check, CheckCircle2, Layers, RefreshCw, Plus, Trash2, Edit3, ExternalLink, ChevronDown, ChevronUp, Download, FileText, MessageSquare, Calendar, Sliders, Search } from 'lucide-react';
import type { TwitterTweetItem, ContentProject } from '../types';
import { api } from '../api';
import { CopywritingScannerBar } from './CopywritingScannerBar';
import { ExternalXSyncBar } from './ExternalXSyncBar';
import { useToast } from './ToastProvider';

export type TweetEmotionKey = 'wtf' | 'first_principle' | 'geek' | 'rapid';
type TweetFormat = 'short_post' | 'long_post' | 'thread' | 'quote' | 'long_article';
type FilterTab = 'all' | 'today' | 'ready' | 'draft' | 'published' | 'native' | 'synced';
type SyncMode = 'gemini_condense' | 'thread' | 'raw';

export interface EmotionPreset {
  id: TweetEmotionKey; name: string; emoji: string; badge: string; desc: string; tag: string; colorClass: string; activeClass: string;
}

export const EMOTION_PRESETS: EmotionPreset[] = [
  { id: 'wtf', name: '卧槽体', emoji: '💥', badge: '暴躁震惊 / 情绪拉满', desc: '卧槽起手，冲击力极强，2~3饱满自然段，零句号零破折号，大白话击碎认知', tag: '卧槽体', colorClass: 'bg-surface text-secondary border-subtle hover:border-strong', activeClass: 'bg-accent-soft text-accent border-accent' },
  { id: 'first_principle', name: '商业认知', emoji: '🧠', badge: '第一性原理 / 变现壁垒', desc: '结合咨询陪跑与业务本质，直切商业护城河，大白话大实话，零句号', tag: '第一性原理', colorClass: 'bg-surface text-secondary border-subtle hover:border-strong', activeClass: 'bg-accent-soft text-accent border-accent' },
  { id: 'geek', name: '极客实操', emoji: '🛠️', badge: '工具流 / 案例复刻', desc: '硬核案例剖析，从伪代码到落地复现，干货满满，开发者必看，零句号', tag: '极客实操', colorClass: 'bg-surface text-secondary border-subtle hover:border-strong', activeClass: 'bg-accent-soft text-accent border-accent' },
  { id: 'rapid', name: '短推快打', emoji: '⚡', badge: '百字曝光 / 高频速发', desc: '百字极致压缩，干脆利落，日更 15-20 篇随手刷屏必备，零句号', tag: '高频快打', colorClass: 'bg-surface text-secondary border-subtle hover:border-strong', activeClass: 'bg-accent-soft text-accent border-accent' },
];

const CURATED_REA: Record<TweetEmotionKey, string> = {
  wtf: '卧槽！GitHub 上这个 5 万星的开源项目把逆向门槛干碎了，居然直接给 AI Agent 装上了全栈反编译外挂！\n\n它把 Hopper、Ghidra、IDA 以及 Electron 解包工具打包成了标准 MCP，你对着 Cursor 讲人话让它去把 Notion 剪切板底层逻辑扒出来，Agent 就会自己在本地跑反编译、查调用栈、理证据链，转头直接写出能跑的可用代码\n\n以前看别人做只能干瞪眼，现在动动嘴皮子就能让 AI 像素级复现，客户端交互在 Agent 面前彻底成了明牌，独立开发真该狠狠抄作业！\n\n代码地址：github.com/morluto/rea',
  first_principle: '这可能是最近最值得所有人警惕的开源项目，GitHub 刚破 5 万星的 REA，把 AI 时代的代码护城河直接推平了\n\n它做的事情极其纯粹，把反编译引擎和进程调试工具全做成 MCP 接进 Cursor，不管别人有没有开源代码，Agent 都能直接逆向客户端逻辑并重写出可用版本，官方甚至已经完整复刻了 Notion 的剪切板跨进程架构\n\n纯代码实现的秘密在 AI 面前越来越透明，以后的真正壁垒就是吃透真实业务、搞定客户信任和咨询交付飞轮，早点筑起自己的商业闭环才是硬道理\n\n项目地址：github.com/morluto/rea',
  geek: '抄竞品作业的方式彻底变天了，GitHub 5 万星的 REA 专门干一件事，让 Cursor 和 Claude 去逆向分析没有源码的应用\n\n不管是复杂的 Electron 客户端还是底层的二进制文件，它把 Hopper 和 Ghidra 逆向工具全接进了本地环境，你在聊天框里问它这个交互怎么实现的，它读完伪代码转头就帮你把业务代码写好了\n\n官方演示里甚至直接逆出了 Notion 的 IPC 桥接协议，连古早游戏的算法都能一比一还原，所有客户端黑盒在 Agent 面前都成了明牌，想要研究竞品底层机制的强烈建议去跑跑看\n\n项目地址：github.com/morluto/rea',
  rapid: '卧槽！以后客户端真没有技术秘密了，GitHub 5 万星的 REA 把 Hopper 和 Ghidra 反编译工具全打包成了 MCP！\n\n现在只要在 Cursor 里敲一行提示词，Agent 就会自动去反编译竞品客户端，扒出底层实现细节并直接写出可用代码，代码本身的护城河彻底没了，抓紧建自己的商业飞轮和个人 IP 才是正事！\n\ngithub.com/morluto/rea',
};

const FORMATS: Array<[TweetFormat, string, string, string]> = [
  ['short_post', '短推 (<280字)', '短推 (<280)', '默认首推【卧槽体】高能起手：写 2~3 个自然连贯饱满段落，绝对零句号、零破折号、禁“不是…而是…”，控制在 280 字以内...'],
  ['long_post', '长推 (300~800字)', '长推 (300~800)', '单条信息流长推（300~800字，非文章体不加小标题）：3~5 个自然饱满段落把干货讲透，绝对零句号、零破折号、禁“不是…而是…”...'],
  ['thread', '推文串 (Thread)', 'Thread', ''],
  ['quote', '观点引用 (Quote)', '观点引用', '写下你对引用内容的犀利评价、反直觉洞察或商业底层逻辑...'],
  ['long_article', 'X 长文', 'X 长文', '写下 X 长文正文（保持自然分段、零句号、零破折号）...'],
];
const QUICK_TAGS = ['思考', 'AI', '超级个体', '出海', '认知', '实操'];
const getTodayStr = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());

function transformTextWithEmotion(raw: string, emotion: TweetEmotionKey): string {
  if (!raw.trim() || /morluto|rea|逆向|反编译/.test(raw)) return CURATED_REA[emotion];
  const cleaned = raw
    .replace(/。+(?=\s*(?:\n|$))/g, '').replace(/[。]/g, '，').replace(/——+|—+|[-]{2,}/g, '，')
    .replace(/(?:说白了|说穿了|先说结论|总而言之|换句话说|不得不说|不可否认|值得深思)[，,：:\s]*/g, '')
    .replace(/与其说是?[^，,。！!？?\n]{1,60}[，,\s]*不如说是?\s*/g, '')
    .replace(/(?:从来|根本|绝非|并非)?不是[^，,。！!？?\n]{1,60}[，,\s]*(?:而是|却是)\s*/g, '')
    .replace(/[，,]{2,}/g, '，').replace(/[，,]\s*$/gm, '').trim();
  const paras = cleaned.split(/\n\s*\n/).map(p => p.replace(/\n+/g, '，').replace(/[，,]{2,}/g, '，').replace(/[，,]+$/, '').trim()).filter(Boolean);
  if (!paras.length) return '';
  if (emotion === 'wtf' && !/^(?:卧槽|我操)/.test(paras[0])) paras[0] = '卧槽！' + paras[0];
  else if (emotion === 'first_principle' && !/第一性原理|底层逻辑/.test(paras[0])) paras[0] = '这事的商业底层逻辑很直接，' + paras[0];
  else if (emotion === 'geek' && !/实操|底层/.test(paras[0])) paras[0] = '硬核实操拆解，' + paras[0];
  else if (emotion === 'rapid') {
    const last = paras[paras.length - 1];
    const hasLink = /(?:https?:\/\/|[a-zA-Z0-9-]+\.[a-zA-Z]{2,}\/)/.test(last) && last.length < 80;
    let body = (hasLink && paras.length > 1 ? paras.slice(0, -1) : paras).join('，').replace(/[，,]{2,}/g, '，');
    if (body.length > 180) { const c = body.slice(0, 180), i = c.lastIndexOf('，'); body = (i > 80 ? c.slice(0, i) : c).replace(/[，,]+$/, ''); }
    return hasLink && paras.length > 1 ? `${body}\n\n${last}` : body;
  }
  return paras.join('\n\n');
}

interface TwitterStudioProps { onRefreshKpi?: () => void; onGoToProjects?: () => void; initialProjects?: ContentProject[] }

export const TwitterStudio: React.FC<TwitterStudioProps> = ({ onRefreshKpi, initialProjects }) => {
  const { showToast } = useToast();
  const todayStr = getTodayStr();
  const [tweets, setTweets] = useState<TwitterTweetItem[]>([]);
  const [projects, setProjects] = useState<ContentProject[]>(initialProjects || []);
  const [searchQuery, setSearchQuery] = useState('');
  const [dailyTarget, setDailyTarget] = useState(18);
  const [draftContent, setDraftContent] = useState('');
  const [draftFormat, setDraftFormat] = useState<TweetFormat>('short_post');
  const [draftThreadPosts, setDraftThreadPosts] = useState<string[]>(['', '']);
  const [draftTags, setDraftTags] = useState<string[]>(['思考', 'AI']);
  const [quoteUrl, setQuoteUrl] = useState('');
  const [plannedDate, setPlannedDate] = useState(todayStr);
  const [editingTweetId, setEditingTweetId] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [isSyncOpen, setIsSyncOpen] = useState(false);
  const [syncProjectId, setSyncProjectId] = useState<string | null>(null);
  const [syncMode, setSyncMode] = useState<SyncMode>('gemini_condense');
  const [isSyncing, setIsSyncing] = useState(false);

  const [filterTab, setFilterTab] = useState<FilterTab>('all');
  const [formatFilter, setFormatFilter] = useState<'all' | TweetFormat>('all');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [pinnedExemplarIds, setPinnedExemplarIds] = useState<Record<string, boolean>>({});
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [activeEmotion, setActiveEmotion] = useState<TweetEmotionKey>('wtf');
  const [showCompare, setShowCompare] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const flash = (msg: string, ms = 3000) => { setNotice(msg); setTimeout(() => setNotice(null), ms); };
  const resetDrafter = () => { setEditingTweetId(null); setDraftContent(''); setDraftThreadPosts(['', '']); setQuoteUrl(''); setDraftFormat('short_post'); };

  const loadData = async () => {
    try {
      const [tw, pr] = await Promise.all([
        api.getTwitterTweets().catch(() => []),
        initialProjects?.length && projects.length ? Promise.resolve(projects) : api.getProjects().catch(() => []),
      ]);
      setTweets(tw); setProjects(pr);
      if (pr.length && !syncProjectId) setSyncProjectId(pr[0].id);
    } catch (e) { console.error('Failed to load Twitter Studio data:', e); }
  };
  useEffect(() => { loadData(); }, []);

  const switchEmotion = (emotion: TweetEmotionKey) => {
    setActiveEmotion(emotion);
    setDraftContent(transformTextWithEmotion(draftContent, emotion));
    const p = EMOTION_PRESETS.find(x => x.id === emotion);
    if (p) {
      setDraftTags([p.tag, ...draftTags.filter(t => !EMOTION_PRESETS.some(ep => ep.tag === t))]);
      flash(`已切换为【${p.name}】（已自动去句号 · 零破折号）`);
    }
  };

  const switchCardEmotion = async (tweet: TwitterTweetItem, emotion: TweetEmotionKey) => {
    const p = EMOTION_PRESETS.find(x => x.id === emotion);
    try {
      await api.updateTwitterTweet(tweet.projectId, tweet.variantId, {
        content: transformTextWithEmotion(tweet.content, emotion),
        notes: `已切换为【${p?.name}】风格 (零句号 零破折号)`,
        tags: p ? [p.tag, ...(tweet.tags?.filter(t => !EMOTION_PRESETS.some(ep => ep.tag === t)) || [])] : tweet.tags,
      });
      await loadData();
      showToast(`推文已切换为【${p?.name}】并自动保存`, 'success');
    } catch (err: any) { showToast('切换情绪失败: ' + err.message, 'error'); }
  };

  const handleSaveTweet = async (status: 'draft' | 'ready' | 'published' = 'draft') => {
    const threadClean = draftThreadPosts.filter(p => p.trim());
    const content = draftFormat === 'thread' ? threadClean.join('\n\n') : draftContent.trim();
    if (!content) return showToast('请输入推特正文内容', 'warning');
    try {
      setIsSubmitting(true);
      const payload = { content, format: draftFormat, threadPosts: draftFormat === 'thread' ? threadClean : undefined, tags: draftTags, status, plannedPublishDate: plannedDate };
      if (editingTweetId) {
        const target = tweets.find(t => t.id === editingTweetId);
        if (target) await api.updateTwitterTweet(target.projectId, target.variantId, payload);
      } else {
        await api.createTwitterTweet({ ...payload, quoteUrl: draftFormat === 'quote' ? quoteUrl : undefined });
      }
      resetDrafter(); await loadData(); onRefreshKpi?.();
      showToast(status === 'published' ? '已记录发布并计入今日 KPI (+1)' : status === 'ready' ? '推文已标为待发就绪' : '推文草稿已保存', 'success');
    } catch (e: any) { showToast('保存失败: ' + e.message, 'error'); }
    finally { setIsSubmitting(false); }
  };

  const handleStartEdit = (t: TwitterTweetItem) => {
    setEditingTweetId(t.id); setDraftFormat(t.format); setDraftTags(t.tags || ['思考']); setPlannedDate(t.plannedPublishDate || todayStr);
    if (t.format === 'thread' && t.threadPosts?.length) { setDraftThreadPosts(t.threadPosts); setDraftContent(''); }
    else { setDraftContent(t.content); setDraftThreadPosts(['', '']); }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleTogglePublish = async (t: TwitterTweetItem) => {
    try {
      if (t.status === 'published') await api.updateTwitterTweet(t.projectId, t.variantId, { status: 'ready' });
      else await api.recordTwitterPublish(t.projectId, t.variantId);
      await loadData(); onRefreshKpi?.();
    } catch (e: any) { alert('更新发布状态失败: ' + e.message); }
  };

  const handleDeleteTweet = async (t: TwitterTweetItem) => {
    if (!window.confirm(t.status === 'published' ? '确认删除这篇已发布的推文吗？\n删除后将移出推特工作台，并扣减已发布统计。' : '确认删除这篇不想发布的推文吗？\n删除后不可恢复。')) return;
    try {
      setDeletingId(t.id);
      await api.deleteTwitterTweet(t.projectId, t.variantId);
      if (editingTweetId === t.id) resetDrafter();
      await loadData(); onRefreshKpi?.();
      flash('🗑️ 推文已成功删除', 2500);
    } catch (err: any) { alert('删除推文失败: ' + (err?.message || '未知错误')); }
    finally { setDeletingId(null); }
  };

  const handleSyncFromProject = async () => {
    if (!syncProjectId) return;
    try {
      setIsSyncing(true);
      await api.syncProjectToTwitter({ projectId: syncProjectId, mode: syncMode, plannedPublishDate: todayStr });
      setIsSyncOpen(false); await loadData(); onRefreshKpi?.();
      showToast('已从项目母稿同步生成推文并自动完成铁律去句号', 'success');
    } catch (e: any) { showToast('同步失败: ' + e.message, 'error'); }
    finally { setIsSyncing(false); }
  };

  const copyTweet = (t: TwitterTweetItem) => {
    const text = t.format === 'thread' && t.threadPosts?.length ? t.threadPosts.join('\n\n---\n\n') : t.content;
    navigator.clipboard.writeText(text).then(() => { setCopiedId(t.id); setTimeout(() => setCopiedId(null), 2500); });
  };

  const handlePinAsVoiceExemplar = async (t: TwitterTweetItem) => {
    const text = t.format === 'thread' && t.threadPosts?.length ? t.threadPosts.join('\n\n') : t.content;
    try {
      const res = await api.promoteVoiceExemplar({ text, platform: 'x', hookType: t.format || 'short_post' });
      setPinnedExemplarIds(prev => ({ ...prev, [t.id]: true }));
      showToast(res.added ? `已收录为 write-like-me 声线范本（v${res.newVersion}，共 ${res.totalExemplars} 条）` : '该条推文已在 write-like-me 范本库中', 'success');
    } catch (e: any) {
      showToast(e.message || '收录声线范本失败', 'error');
    }
  };

  const toShanghaiDate = (iso?: string) => {
    if (!iso) return '';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(d);
  };
  const todayTweets = tweets.filter(t => t.plannedPublishDate === todayStr || (!t.plannedPublishDate && toShanghaiDate(t.createdAt) === todayStr));
  const publishedToday = tweets.filter(t => t.status === 'published' && toShanghaiDate(t.publishedAt || t.updatedAt) === todayStr);
  const readyToday = todayTweets.filter(t => t.status === 'ready');
  const draftsToday = todayTweets.filter(t => t.status === 'draft');
  const pct = Math.min(100, Math.round((publishedToday.length / dailyTarget) * 100));
  const remaining = Math.max(0, dailyTarget - publishedToday.length);

  const filteredTweets = tweets.filter(t => {
    if (filterTab === 'today' && !(t.plannedPublishDate === todayStr || t.createdAt.startsWith(todayStr))) return false;
    if ((filterTab === 'ready' || filterTab === 'draft' || filterTab === 'published') && t.status !== filterTab) return false;
    if (filterTab === 'native' && t.isSyncedFromProject) return false;
    if (filterTab === 'synced' && !t.isSyncedFromProject) return false;
    if (formatFilter !== 'all' && t.format !== formatFilter) return false;
    const q = searchQuery.trim().toLowerCase();
    return !q || (t.content || '').toLowerCase().includes(q) || (t.projectTitle || '').toLowerCase().includes(q) || (t.tags || []).some(tg => tg.toLowerCase().includes(q));
  });

  const exportTodayPack = () => {
    const lines = [
      '---', 'exportType: "twitter_daily_pack"', `date: "${todayStr}"`, `totalTweets: ${filteredTweets.length}`,
      `dailyTarget: ${dailyTarget}`, `publishedCount: ${publishedToday.length}`, '---', '',
      `# 𝕏 推特每日发布包 (${todayStr})`, `> 目标: 每日 ${dailyTarget} 篇 · 当前就绪/已发总数: ${filteredTweets.length} 篇`, '',
      ...filteredTweets.flatMap((t, idx) => [
        `## [推文 ${idx + 1}] 形态: ${t.format} | 状态: ${t.status}`, `- 关联母稿: ${t.projectTitle}`,
        `- 标签: ${t.tags?.join(' ') || '#思考'}`, `- 排期: ${t.plannedPublishDate || '今日'}`, '',
        ...(t.format === 'thread' && t.threadPosts?.length ? ['### Thread 串逐条内容:', ...t.threadPosts.flatMap((tp, i) => [`${i + 1}/${t.threadPosts!.length} ${tp}`, ''])] : [t.content, '']),
        '---', '',
      ]),
    ];
    const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' }));
    Object.assign(document.createElement('a'), { href: url, download: `twitter-daily-pack-${todayStr}.md` }).click();
    URL.revokeObjectURL(url);
  };

  const charCount = draftContent.length;
  const isOverLimit = draftFormat === 'short_post' && charCount > 280;
  const activeFmt = FORMATS.find(f => f[0] === draftFormat)!;

  return (
    <div className="studio-page">
      <PageHeader eyebrow="推特 · X Studio" title="推特独立工作台"
        description="创作原生推文，切换情绪风格，或从母稿导入素材。">
        <button onClick={() => setIsSyncOpen(true)} className="btn-primary">
          <RefreshCw className="w-3.5 h-3.5 text-secondary" /><span>从母稿素材一键导入</span>
        </button>
        <button onClick={exportTodayPack} className="btn-secondary">
          <Download className="w-3.5 h-3.5 text-muted" /><span>导出今日推文包</span>
        </button>
      </PageHeader>
      <div className="panel p-5 space-y-3">

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-semibold text-primary">今日发布进度: <span className="text-accent text-xl font-bold">{publishedToday.length}</span> / {dailyTarget} 篇</span>
            <span className="text-muted">|</span>
            <span className="text-muted">待发就绪: <span className="text-warning tabular-nums font-semibold">{readyToday.length}</span> 篇</span>
            <span className="text-muted">灵感草稿: <span className="text-secondary tabular-nums font-semibold">{draftsToday.length}</span> 篇</span>
          </div>
          <div className="flex items-center space-x-2">
            <span className="text-muted text-[11px]">每日目标:</span>
            <div className="flex bg-surface border border-subtle rounded-lg p-0.5 text-[11px] tabular-nums">
              {[15, 18, 20].map(n => <button key={n} onClick={() => setDailyTarget(n)} className={`px-2 py-0.5 rounded transition ${dailyTarget === n ? 'segment-active' : 'text-muted hover:text-primary'}`}>{n}篇</button>)}
            </div>
          </div>
        </div>
        <div className="w-full bg-surface-hover rounded-full h-1.5 overflow-hidden flex">
          <div className="bg-success h-full transition-all" style={{ width: `${pct}%` }} />
          <div className="bg-warning h-full transition-all" style={{ width: `${Math.min(100 - pct, (readyToday.length / dailyTarget) * 100)}%` }} />
        </div>
        <div className="flex items-center justify-between text-[11px] text-muted">
          <span>{remaining === 0 ? <span className="text-success font-semibold">今日推特目标已达成！继续保持高频创作！</span> : <>距离今日目标还差 <span className="text-warning font-bold tabular-nums">{remaining}</span> 篇达标（建议分早中晚批次发推）</>}</span>
          <span className="text-muted tabular-nums">完成率 {pct}%</span>
        </div>
      </div>

      {/* 2. Quick Drafter */}
      <div className="panel p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center space-x-2">
            <span className="text-sm font-semibold text-primary">{editingTweetId ? '编辑推文' : '极速发推 / 随手记'}</span>
            {editingTweetId && <button onClick={resetDrafter} className="text-[11px] text-muted hover:text-secondary underline">取消编辑新建</button>}
          </div>
          <div className="segments">
            {FORMATS.map(([id, label]) => (
              <button key={id} onClick={() => setDraftFormat(id)} className={`px-2.5 py-1 rounded-lg font-medium transition ${draftFormat === id ? 'segment-active' : 'text-muted hover:text-primary'}`}>{label}</button>
            ))}
          </div>
        </div>

        {draftFormat === 'quote' && (
          <input type="text" value={quoteUrl} onChange={e => setQuoteUrl(e.target.value)} placeholder="引用的原推链接：https://x.com/username/status/... 或行业热点新闻链接" className="w-full px-3 py-1.5 bg-surface-subtle border border-strong rounded-lg text-xs text-primary tabular-nums" />
        )}

        <div className="bg-surface-subtle border border-subtle rounded-xl p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center space-x-2">
              <Sparkles className="w-3.5 h-3.5 text-accent" /><span className="text-xs font-bold text-primary">一键切换情绪风格:</span>
              <span className="text-[11px] text-muted tabular-nums hidden sm:inline">严格去AI化 · 零句号 · 零破折号</span>
            </div>
            <button type="button" onClick={() => setShowCompare(true)} className="text-[11px] px-2.5 py-1 rounded-lg bg-surface-subtle hover:bg-surface-hover text-accent border border-subtle flex items-center space-x-1">
              <Sliders className="w-3 h-3" /><span>对比 4 种预设选项</span>
            </button>
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
            {EMOTION_PRESETS.map(p => (
              <button key={p.id} type="button" onClick={() => switchEmotion(p.id)} className={`p-2.5 rounded-xl border text-left transition space-y-1 ${activeEmotion === p.id ? p.activeClass : p.colorClass}`}>
                <div className="flex items-center justify-between"><span className="font-bold text-xs">{p.name}</span>{activeEmotion === p.id && <Check className="w-3 h-3 text-primary" />}</div>
                <p className="text-[11px] leading-relaxed">{p.badge}</p>
              </button>
            ))}
          </div>
          {notice && <div className="text-[11px] px-2.5 py-1 rounded-lg bg-success/10 text-success border border-subtle flex items-center space-x-1.5"><CheckCircle2 className="w-3 h-3 text-success shrink-0" /><span>{notice}</span></div>}
        </div>

        {draftFormat === 'thread' ? (
          <div className="space-y-3">
            {draftThreadPosts.map((postText, idx) => (
              <div key={idx} className="bg-surface-subtle border border-subtle rounded-xl p-3 space-y-1.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-bold text-secondary tabular-nums">{idx + 1}/{draftThreadPosts.length} 推</span>
                  <div className="flex items-center space-x-2">
                    <span className="text-muted tabular-nums">{postText.length}/280 字</span>
                    {draftThreadPosts.length > 2 && <button onClick={() => setDraftThreadPosts(draftThreadPosts.filter((_, i) => i !== idx))} className="text-muted hover:text-danger p-0.5"><Trash2 className="w-3 h-3" /></button>}
                  </div>
                </div>
                <textarea value={postText} rows={2} onChange={e => setDraftThreadPosts(draftThreadPosts.map((v, i) => (i === idx ? e.target.value : v)))} placeholder={idx === 0 ? '第 1 条：黄金开头钩子，点明核心命题...' : `第 ${idx + 1} 条：展开关键事实或逻辑...`} className="w-full p-2 bg-surface-subtle border border-strong rounded-lg text-xs text-primary resize-none" />
              </div>
            ))}
            <button onClick={() => setDraftThreadPosts([...draftThreadPosts, ''])} className="w-full py-2 bg-surface hover:bg-surface-hover border border-dashed border-subtle rounded-xl text-xs text-accent hover:underline flex items-center justify-center space-x-1 transition">
              <Plus className="w-3.5 h-3.5" /><span>增加一条推文 (+1 Tweet)</span>
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            <CopywritingScannerBar content={draftContent} onChangeContent={setDraftContent} platform="x" format={draftFormat} />
            <textarea
              value={draftContent} onChange={e => setDraftContent(e.target.value)}
              onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); handleSaveTweet(e.shiftKey ? 'draft' : 'ready'); } }}
              placeholder={activeFmt[3]} rows={draftFormat === 'long_post' || draftFormat === 'long_article' ? 8 : 5}
              className="w-full p-3 bg-surface-subtle border border-subtle rounded-xl text-xs text-primary placeholder-muted focus:outline-none focus:border-accent resize-y leading-relaxed"
            />
            <div className="flex items-center justify-between text-[11px] text-muted px-1">
              <span>快捷键：⌘+Enter 标为待发就绪 · ⌘+Shift+Enter 存为草稿</span>
              <span className={`tabular-nums font-medium ${isOverLimit ? 'text-danger font-bold' : 'text-muted'}`}>
                {draftFormat === 'short_post' ? `${charCount} / 280 字符${isOverLimit ? ' (已超长)' : ''}` : draftFormat === 'long_post' ? `${charCount} 字 · 建议 300~800 字 (长推)` : `${charCount} 字`}
              </span>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-subtle text-xs">
          <div className="flex items-center space-x-2">
            <span className="text-[11px] text-muted">标签:</span>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_TAGS.map(tag => (
                <button key={tag} onClick={() => setDraftTags(draftTags.includes(tag) ? draftTags.filter(t => t !== tag) : [...draftTags, tag])} className={`px-2 py-0.5 rounded-full text-[11px] font-medium border transition ${draftTags.includes(tag) ? 'bg-surface-subtle text-accent border-subtle' : 'bg-surface text-muted border-subtle hover:text-secondary'}`}>#{tag}</button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center space-x-1 text-muted text-[11px]">
              <Calendar className="w-3.5 h-3.5 text-muted" /><span>排期:</span>
              <input type="date" value={plannedDate} onChange={e => setPlannedDate(e.target.value)} className="bg-surface-subtle border border-strong rounded px-1.5 py-0.5 text-primary text-xs font-mono" />
            </label>
            {editingTweetId && (
              <button type="button" onClick={() => { const t = tweets.find(i => i.id === editingTweetId); if (t) handleDeleteTweet(t); }} disabled={isSubmitting || deletingId === editingTweetId} className="px-3 py-1.5 rounded-xl bg-danger/10 hover:bg-surface-hover text-danger border border-subtle text-xs font-medium flex items-center space-x-1 disabled:opacity-50">
                <Trash2 className="w-3.5 h-3.5" /><span>删除此篇</span>
              </button>
            )}
            <button onClick={() => handleSaveTweet('draft')} disabled={isSubmitting} className="px-3 py-1.5 rounded-lg bg-surface-subtle hover:bg-surface-hover text-primary border border-strong text-xs font-medium disabled:opacity-50">存为草稿</button>
            <button onClick={() => handleSaveTweet('ready')} disabled={isSubmitting} className="px-3 py-1.5 rounded-xl bg-warning/10 hover:bg-surface-hover text-warning border border-subtle text-xs font-semibold disabled:opacity-50">标为待发就绪</button>
            <button onClick={() => handleSaveTweet('published')} disabled={isSubmitting} className="px-3.5 py-1.5 btn-primary disabled:opacity-50">
              <CheckCircle2 className="w-3.5 h-3.5" /><span>记录已发布 (计入KPI)</span>
            </button>
          </div>
        </div>
      </div>

      <ExternalXSyncBar compact onSynced={() => { loadData(); onRefreshKpi?.(); }} />

      {/* 3. Tweets Stream */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-subtle pb-3">
          <div className="segments">
            {([
              ['all', '全部推文', tweets.length], ['today', '今日推特', todayTweets.length],
              ['ready', '待发就绪', tweets.filter(t => t.status === 'ready').length],
              ['draft', '草稿', tweets.filter(t => t.status === 'draft').length],
              ['published', '已发布', tweets.filter(t => t.status === 'published').length],
              ['native', '原生独立', tweets.filter(t => !t.isSyncedFromProject).length],
              ['synced', '母稿同步', tweets.filter(t => t.isSyncedFromProject).length],
            ] as Array<[FilterTab, string, number]>).map(([id, label, cnt]) => (
              <button key={id} onClick={() => setFilterTab(id)} className={`px-2.5 py-1 rounded-lg text-xs font-medium transition flex items-center space-x-1.5 ${filterTab === id ? 'segment-active' : 'text-muted hover:text-primary hover:bg-surface-hover'}`}>
                <span>{label}</span><span className="text-[11px] tabular-nums text-muted">{cnt}</span>
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select value={formatFilter} onChange={e => setFormatFilter(e.target.value as any)} className="px-2 py-1 bg-surface-subtle border border-strong rounded-lg text-xs text-primary">
              <option value="all">全部形态</option>
              {FORMATS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-muted absolute left-2.5 top-2" />
              <input type="text" value={searchQuery} onChange={e => setSearchQuery(e.target.value)} placeholder="筛选推文关键词..." className="pl-7 pr-3 py-1 bg-surface-subtle border border-strong rounded-lg text-xs text-primary w-44" />
            </div>
            <span className="text-[11px] text-muted shrink-0">共 {filteredTweets.length} 篇</span>
          </div>
        </div>

        <div className="space-y-3">
          {filteredTweets.map(tweet => {
            const isThread = tweet.format === 'thread' && Boolean(tweet.threadPosts?.length);
            const fmtBadge = tweet.format === 'thread' ? `Thread (${tweet.threadPosts?.length || 2}条)` : (FORMATS.find(f => f[0] === tweet.format)?.[2] || tweet.format);
            const stCls = tweet.status === 'published' ? 'bg-success/10 text-success border-subtle' : tweet.status === 'ready' ? 'bg-warning/10 text-warning border-subtle' : 'bg-surface text-muted border-subtle';
            return (
              <div key={tweet.id} className={`p-4 rounded-2xl border transition-colors space-y-3 ${tweet.status === 'published' ? 'bg-surface-subtle border-subtle' : tweet.status === 'ready' ? 'bg-surface border-subtle shadow-panel' : 'bg-surface border-subtle hover:border-strong shadow-panel'}`}>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2 py-0.5 rounded-full text-[11px] tabular-nums font-semibold bg-surface-subtle text-secondary border border-subtle">{fmtBadge}</span>
                    <span className={`px-2 py-0.5 rounded-full text-[11px] tabular-nums border flex items-center space-x-1 ${tweet.isSyncedFromProject ? 'bg-surface-subtle text-secondary border-subtle' : 'bg-surface text-muted border-subtle'}`}>
                      {tweet.isSyncedFromProject ? <><RefreshCw className="w-2.5 h-2.5" /><span>同步自母稿</span></> : <span>𝕏 原生独立</span>}
                    </span>
                    <span className={`px-2 py-0.5 rounded-full text-[11px] tabular-nums border ${stCls}`}>{tweet.status === 'published' ? '已发布' : tweet.status === 'ready' ? '待发就绪' : '草稿'}</span>
                    {tweet.plannedPublishDate && <span className="text-[11px] text-muted font-mono">{tweet.plannedPublishDate}</span>}
                  </div>
                  <div className="flex items-center space-x-1.5 flex-wrap gap-y-1">
                    <div className="flex flex-wrap items-center gap-1 bg-surface-subtle rounded-lg p-0.5">
                      {EMOTION_PRESETS.map(ep => {
                        const match = tweet.tags?.includes(ep.tag) || (ep.id === 'wtf' && /卧槽|我操/.test(tweet.content));
                        return (
                          <button key={ep.id} type="button" onClick={() => switchCardEmotion(tweet, ep.id)} className={`px-1.5 py-0.5 rounded text-[11px] transition flex items-center space-x-0.5 ${match ? 'segment-active' : 'text-muted hover:text-primary hover:bg-surface-hover'}`}>
                            <span>{ep.name}</span>
                          </button>
                        );
                      })}
                    </div>
                    <button onClick={() => copyTweet(tweet)} className="px-2.5 py-1 rounded-lg bg-surface hover:bg-surface-hover text-secondary text-[11px] flex items-center space-x-1 border border-subtle">
                      {copiedId === tweet.id ? <><Check className="w-3 h-3 text-success" /><span className="text-success font-semibold">已复制</span></> : <><Copy className="w-3 h-3 text-muted" /><span>复制</span></>}
                    </button>
                    <a href={`https://x.com/intent/tweet?text=${encodeURIComponent(isThread ? tweet.threadPosts![0] : tweet.content)}`} target="_blank" rel="noopener noreferrer" onClick={() => copyTweet(tweet)} className="px-2.5 py-1 rounded-lg bg-surface-subtle hover:bg-surface-hover text-accent border border-subtle text-[11px] font-semibold flex items-center space-x-1">
                      <ExternalLink className="w-3 h-3" /><span>去X发推</span>
                    </a>
                    <button onClick={() => handlePinAsVoiceExemplar(tweet)} className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold flex items-center space-x-1 border transition ${pinnedExemplarIds[tweet.id] ? 'bg-success/10 text-success border-subtle' : 'bg-surface-subtle hover:bg-surface-hover text-accent border-subtle'}`}>
                      <Sparkles className="w-3 h-3" /><span>{pinnedExemplarIds[tweet.id] ? '已入声线库' : '设为声线范本'}</span>
                    </button>
                    <button onClick={() => handleStartEdit(tweet)} className="px-2.5 py-1 rounded-lg bg-surface hover:bg-surface-hover text-secondary text-[11px] flex items-center space-x-1 border border-subtle"><Edit3 className="w-3 h-3 text-muted" /><span>编辑</span></button>
                    <button onClick={() => handleTogglePublish(tweet)} className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold flex items-center space-x-1 border ${tweet.status === 'published' ? 'bg-surface text-muted hover:text-accent border-subtle' : 'bg-success/10 hover:bg-surface-hover text-success border-subtle'}`}>
                      <CheckCircle2 className="w-3 h-3" /><span>{tweet.status === 'published' ? '撤销已发布' : '记录已发布'}</span>
                    </button>
                    <button type="button" onClick={() => handleDeleteTweet(tweet)} disabled={deletingId === tweet.id} className="px-2.5 py-1 rounded-lg bg-surface hover:bg-surface-hover text-muted hover:text-danger text-[11px] flex items-center space-x-1 border border-subtle hover:border-accent disabled:opacity-50">
                      <Trash2 className="w-3 h-3" /><span>{deletingId === tweet.id ? '删除中...' : '删除'}</span>
                    </button>
                  </div>
                </div>

                {isThread ? (
                  <div className="space-y-2">
                    <div className="p-3 bg-surface-subtle border border-subtle rounded-xl text-xs text-primary leading-relaxed whitespace-pre-wrap">
                      <span className="text-secondary tabular-nums font-bold mr-1.5">1/{tweet.threadPosts!.length}</span>{tweet.threadPosts![0]}
                    </div>
                    {expanded[tweet.id] ? (
                      <div className="space-y-2 pl-3 border-l-2 border-subtle ml-2">
                        {tweet.threadPosts!.slice(1).map((tp, i) => (
                          <div key={i} className="p-2.5 bg-surface-subtle border border-subtle rounded-lg text-xs text-secondary whitespace-pre-wrap"><span className="text-secondary tabular-nums font-bold mr-1.5">{i + 2}/{tweet.threadPosts!.length}</span>{tp}</div>
                        ))}
                        <button onClick={() => setExpanded({ ...expanded, [tweet.id]: false })} className="text-[11px] text-accent hover:underline flex items-center space-x-1"><ChevronUp className="w-3 h-3" /><span>收起 Thread 展开</span></button>
                      </div>
                    ) : tweet.threadPosts!.length > 1 && (
                      <button onClick={() => setExpanded({ ...expanded, [tweet.id]: true })} className="text-[11px] text-accent hover:underline flex items-center space-x-1 font-mono"><ChevronDown className="w-3 h-3" /><span>展开全部 {tweet.threadPosts!.length} 条 Thread 串</span></button>
                    )}
                  </div>
                ) : (
                  <div className="p-3 bg-surface-subtle border border-subtle rounded-xl text-xs text-primary leading-relaxed whitespace-pre-wrap">{tweet.content}</div>
                )}

                <div className="flex items-center justify-between text-[11px] text-muted">
                  <div className="flex items-center space-x-1.5 flex-wrap">
                    {tweet.tags?.map(tag => <span key={tag} className="text-secondary tabular-nums">#{tag}</span>)}
                    {tweet.notes && <span className="italic ml-2">({tweet.notes})</span>}
                  </div>
                  <div className="flex items-center space-x-3 text-[11px] tabular-nums">
                    <span>字数: {tweet.content.length}</span><span>更新: {new Date(tweet.updatedAt).toLocaleTimeString()}</span>
                  </div>
                </div>
              </div>
            );
          })}
          {filteredTweets.length === 0 && (
            <div className="empty-state space-y-2">
              <MessageSquare className="w-8 h-8 text-muted mx-auto" /><div>暂无符合筛选条件的推文</div>
            </div>
          )}
        </div>
      </div>

      {/* 4. Sync Modal */}
      {isSyncOpen && (
        <div className="modal-backdrop">
          <div role="dialog" aria-modal="true" className="modal-panel max-w-2xl p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-subtle pb-3">
              <div className="flex items-center space-x-2"><RefreshCw className="w-4 h-4 text-secondary" /><h3 className="text-sm font-bold text-primary">从母稿素材一键导入并转为推特</h3></div>
              <button onClick={() => setIsSyncOpen(false)} className="text-muted hover:text-primary text-sm font-bold p-1">✕</button>
            </div>
            <select value={syncProjectId || ''} onChange={e => setSyncProjectId(e.target.value)} className="w-full p-2 bg-surface-subtle border border-strong rounded-lg text-xs text-primary">
              {projects.map(p => <option key={p.id} value={p.id}>{p.isLegacyDraft ? '[历史存稿] ' : '[项目] '}{p.title} ({p.masterDraft?.revisions?.[0]?.content?.length || 0} 字)</option>)}
            </select>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {([
                ['gemini_condense', 'Gemini 网感提炼', '去除客套引言与标题，压缩为280字高浓度短推', <Sparkles className="w-3.5 h-3.5 text-accent" />],
                ['thread', '智能拆分 Thread 串', '按要点拆解为 3~7 条有序推文串，适合干货复盘', <Layers className="w-3.5 h-3.5 text-secondary" />],
                ['raw', '保留原文转长推', '完整转入长推格式，不改变原始文字', <FileText className="w-3.5 h-3.5 text-muted" />],
              ] as Array<[SyncMode, string, string, React.ReactNode]>).map(([id, title, desc, icon]) => (
                <button key={id} type="button" onClick={() => setSyncMode(id)} className={`p-3 rounded-xl border text-left transition space-y-1 ${syncMode === id ? 'bg-accent-soft border-accent text-primary' : 'bg-surface-subtle border-subtle text-muted hover:text-primary'}`}>
                  <div className="font-bold text-xs flex items-center space-x-1">{icon}<span>{title}</span></div>
                  <p className="text-[11px] text-muted leading-relaxed">{desc}</p>
                </button>
              ))}
            </div>
            {syncProjectId && (
              <div className="p-3 bg-surface-subtle border border-subtle rounded-xl text-xs text-secondary max-h-36 overflow-y-auto whitespace-pre-wrap leading-relaxed">
                {projects.find(p => p.id === syncProjectId)?.masterDraft?.revisions?.[0]?.content?.slice(0, 500) || '暂无内容'}
              </div>
            )}
            <div className="flex justify-end space-x-2.5 pt-3 border-t border-subtle">
              <button type="button" onClick={() => setIsSyncOpen(false)} className="px-3.5 py-1.5 rounded-lg bg-surface-subtle hover:bg-surface-hover text-secondary text-xs font-medium">取消</button>
              <button type="button" onClick={handleSyncFromProject} disabled={isSyncing} className="px-4 py-1.5 btn-primary disabled:opacity-50">
                <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} /><span>{isSyncing ? '正在同步提炼...' : '确认同步到推特工作台'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 5. Four Emotion Options Comparison Modal */}
      {showCompare && (
        <div className="modal-backdrop">
          <div role="dialog" aria-modal="true" className="modal-panel max-w-4xl flex flex-col p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-subtle pb-3">
              <div className="flex items-center space-x-2.5">
                <Sparkles className="w-5 h-5 text-accent" />
                <div><h3 className="text-sm font-bold text-primary">4 种推特情绪与风格选项对比</h3><p className="text-[11px] text-muted">严格去AI化 · 全文零句号 · 全文零破折号 · 大实话</p></div>
              </div>
              <button onClick={() => setShowCompare(false)} className="text-muted hover:text-primary text-sm font-bold p-1">✕</button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 overflow-y-auto flex-1 pr-1">
              {EMOTION_PRESETS.map(p => {
                const preview = transformTextWithEmotion(draftContent, p.id);
                return (
                  <div key={p.id} className="bg-surface-subtle border border-subtle hover:border-strong rounded-xl p-4 flex flex-col justify-between space-y-3">
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-primary text-sm">{p.name} <span className="text-[11px] px-2 py-0.5 rounded-full bg-surface border border-subtle text-muted tabular-nums ml-1">{p.badge}</span></span>
                        <span className="text-[11px] text-muted tabular-nums">{preview.length}字</span>
                      </div>
                      <p className="text-[11px] text-muted">{p.desc}</p>
                      <div className="p-3 bg-surface-subtle border border-subtle rounded-xl text-xs text-primary whitespace-pre-wrap leading-relaxed max-h-56 overflow-y-auto select-text">{preview}</div>
                    </div>
                    <div className="pt-2 border-t border-subtle flex items-center justify-between">
                      <span className="text-[11px] text-muted tabular-nums">#{p.tag}</span>
                      <button type="button" onClick={() => { switchEmotion(p.id); setShowCompare(false); }} className="px-3 py-1.5 btn-primary"><Check className="w-3.5 h-3.5" /><span>选用此选项填入</span></button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
