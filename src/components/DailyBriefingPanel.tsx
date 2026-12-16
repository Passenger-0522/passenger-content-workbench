import React, { useCallback, useEffect, useState } from 'react';
import { ExternalLink, Flame, RefreshCw, Sparkles, Star, X } from 'lucide-react';
import { PageHeader } from './ui/PageHeader';
import { useToast } from './ToastProvider';

type SourceGroup = 'deepseek' | 'last30days' | 'aihot' | 'community' | 'custom';

interface BriefingItem {
  id: string;
  title: string;
  summary: string;
  url: string;
  heatLabel: string;
  source?: string;
  sourceGroup?: SourceGroup;
  sourceTier: string;
  alphaScore: number;
  verdict: string;
  uniqueSourceCount: number;
  matchedThemes: string[];
  recommendedAngle: string;
  capturedAt: string;
  dateKey: string;
  status: 'pending' | 'accepted' | 'rejected';
}

interface BriefingSection {
  todayDateKey: string;
  lastSweepAt: string | null;
  scheduledTime: string;
  tracks?: string[];
  sourceCounts?: Record<SourceGroup, number>;
  todayCount: number;
  mustHitCount: number;
  acceptedCount: number;
  todayItems: BriefingItem[];
  recentItems: BriefingItem[];
  acceptedItems: BriefingItem[];
}

let cachedTok = '';
async function authedPost<T>(url: string, body: unknown): Promise<T> {
  const getTok = async () => {
    if (cachedTok) return cachedTok;
    const r = await fetch('/api/auth/token').catch(() => null);
    return (cachedTok = (r?.ok ? (await r.json().catch(() => ({}))).token : '') || '');
  };
  const send = (tok: string) =>
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(tok ? { 'x-workbench-token': tok } : {}) },
      body: JSON.stringify(body),
    });
  let res = await send(await getTok());
  if (res.status === 401 && cachedTok) {
    cachedTok = '';
    res = await send(await getTok());
  }
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d?.error || `HTTP ${res.status}`);
  return d as T;
}

export const DailyBriefingPanel: React.FC<{ onOpenProject?: (projectId: string) => void; onRefreshProjects?: () => void }> = ({
  onOpenProject,
  onRefreshProjects,
}) => {
  const { showToast } = useToast();
  const [briefing, setBriefing] = useState<BriefingSection | null>(null);
  const [loading, setLoading] = useState(true);
  const [sweeping, setSweeping] = useState(false);
  const [triagingId, setTriagingId] = useState<string | null>(null);
  const [bucket, setBucket] = useState<'today' | 'recent' | 'accepted'>('today');
  const [sourceFilter, setSourceFilter] = useState<'all' | SourceGroup>('all');
  const [customInput, setCustomInput] = useState('');
  const [submittingCustom, setSubmittingCustom] = useState(false);

  const loadBriefing = useCallback(async () => {
    try {
      const res = await fetch('/api/mobile-gateway/snapshot');
      const data = await res.json();
      if (data?.briefing) setBriefing(data.briefing);
    } catch (err: any) {
      showToast(err?.message || '读取今日热点早报失败', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => { loadBriefing(); }, [loadBriefing]);

  const handleSweep = async () => {
    if (sweeping) return;
    setSweeping(true);
    try {
      const res = await authedPost<any>('/api/factory/intel/sweep', {});
      showToast(`已抓取最新热点：新增 ${res?.addedCount ?? 0} 条，并已同步手机早报`, 'success');
      await loadBriefing();
    } catch (err: any) {
      showToast(err?.message || '抓取最新热点失败', 'error');
    } finally {
      setSweeping(false);
    }
  };

  const handleCustomSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = customInput.trim();
    if (!val || submittingCustom) return;
    setSubmittingCustom(true);
    try {
      const res = await authedPost<any>('/api/factory/intel/custom', { input: val });
      showToast(res?.message || '已收录并更新早报', 'success');
      setCustomInput('');
      if (res?.snapshot?.briefing) setBriefing(res.snapshot.briefing);
      else await loadBriefing();
    } catch (err: any) {
      showToast(err?.message || '处理失败', 'error');
    } finally {
      setSubmittingCustom(false);
    }
  };

  const handleTriage = async (item: BriefingItem, decision: 'accept' | 'reject') => {
    if (triagingId) return;
    setTriagingId(item.id);
    try {
      const res = await authedPost<any>(`/api/factory/intel/${encodeURIComponent(item.id)}/triage`, { decision });
      if (decision === 'accept') {
        showToast(`已立项：「${item.title.slice(0, 22)}」`, 'success');
        onRefreshProjects?.();
        if (res?.project?.id && onOpenProject) onOpenProject(res.project.id);
      } else {
        showToast('已跳过该热点，同时喂给品味模型降噪', 'info');
      }
      await loadBriefing();
    } catch (err: any) {
      showToast(err?.message || '操作失败', 'error');
    } finally {
      setTriagingId(null);
    }
  };

  if (loading && !briefing) {
    return (
      <div className="flex h-64 items-center justify-center">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-accent border-t-transparent" />
      </div>
    );
  }

  const rawList = bucket === 'today'
    ? (briefing?.todayItems || [])
    : bucket === 'recent'
      ? (briefing?.recentItems || [])
      : (briefing?.acceptedItems || []);
  const list = sourceFilter === 'all' ? rawList : rawList.filter((it) => it.sourceGroup === sourceFilter);

  return (
    <div className="studio-page">
      <PageHeader
        eyebrow={`每日实战早报 · DeepSeek 中文 + Last30Days 海外 + AIHOT`}
        title="今日热点早报（新模型玩法 · 提示词 · 实战长文）"
        description="已过滤深奥学术/安全评级类资讯，多信源均衡展示。下方可随时输入你想看的任意话题（不限 AI）或粘贴链接。"
      >
        <button type="button" onClick={handleSweep} disabled={sweeping} className="btn-primary">
          <RefreshCw className={`h-3.5 w-3.5 ${sweeping ? 'animate-spin' : ''}`} />
          <span>{sweeping ? '正在多源抓新...' : '立即多源刷新早报'}</span>
        </button>
      </PageHeader>

      {/* Custom Topic / Share Link Bar */}
      <form onSubmit={handleCustomSubmit} className="panel p-4 flex flex-wrap items-center gap-3">
        <input
          type="text"
          value={customInput}
          onChange={(e) => setCustomInput(e.target.value)}
          placeholder="输入你想看的任意话题（不限 AI，例如：Blender 提示词 / Mac 效率神器 / 独立小生意）或直接粘贴链接..."
          className="field flex-1 min-w-[240px]"
        />
        <button type="submit" disabled={submittingCustom || !customInput.trim()} className="btn-primary px-4 py-2">
          {submittingCustom ? 'DeepSeek + Last30Days 抓取中...' : '立刻搜 / 收藏分享'}
        </button>
      </form>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="segments">
          {([
            ['today', `今日必看 (${briefing?.todayItems.length ?? 0})`],
            ['recent', `近3天精选 (${briefing?.recentItems.length ?? 0})`],
            ['accepted', `已立项 (${briefing?.acceptedItems.length ?? 0})`],
          ] as const).map(([k, lbl]) => (
            <button key={k} type="button" aria-pressed={bucket === k} onClick={() => setBucket(k)} className={`segment ${bucket === k ? 'segment-active' : ''}`}>
              {lbl}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {([
            ['all', '精选混排', briefing?.todayCount ?? 0],
            ['deepseek', 'DeepSeek 中文', briefing?.sourceCounts?.deepseek ?? 0],
            ['last30days', 'Last30Days 海外', briefing?.sourceCounts?.last30days ?? 0],
            ['aihot', 'AIHOT', briefing?.sourceCounts?.aihot ?? 0],
            ['custom', '我分享的', briefing?.sourceCounts?.custom ?? 0],
          ] as Array<['all' | SourceGroup, string, number]>).map(([k, lbl, cnt]) => (
            <button
              key={k}
              type="button"
              onClick={() => setSourceFilter(k)}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors tabular-nums ${
                sourceFilter === k ? 'border-accent bg-accent-soft text-accent font-semibold' : 'border-subtle bg-surface text-secondary hover:text-primary'
              }`}
            >
              {lbl} {cnt > 0 ? `(${cnt})` : ''}
            </button>
          ))}
        </div>
      </div>

      {list.length === 0 ? (
        <div className="empty-state">
          当前分组暂无条目。点击右上角「立即刷新今日热点」即可 2 秒抓回全网最新高分情报。
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {list.map((item, idx) => (
            <article key={item.id} className="panel flex flex-col justify-between p-5 space-y-3">
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`rounded-md px-2 py-0.5 font-bold tabular-nums ${item.alphaScore >= 75 || item.verdict === 'must_hit' ? 'bg-accent-soft text-accent' : 'bg-surface-subtle text-secondary border border-subtle'}`}>
                      #{idx + 1} · {item.alphaScore}分
                    </span>
                    <span className="rounded-md border border-subtle bg-surface-subtle px-2 py-0.5 text-secondary">
                      {item.heatLabel}
                    </span>
                    {item.matchedThemes.map((t) => (
                      <span key={t} className="rounded-md bg-surface-subtle px-1.5 py-0.5 text-muted">{t}</span>
                    ))}
                  </div>
                  <span className="text-muted tabular-nums">{item.dateKey}</span>
                </div>

                <h3 className="text-base font-bold leading-snug text-primary flex items-start gap-1.5">
                  {(item.alphaScore >= 75 || item.verdict === 'must_hit') && <Flame className="mt-0.5 h-4 w-4 shrink-0 text-accent" />}
                  <span>{item.title}</span>
                </h3>

                {item.summary && (
                  <p className="text-xs leading-relaxed text-secondary line-clamp-3">{item.summary}</p>
                )}

                {item.recommendedAngle && (
                  <div className="rounded-xl border border-subtle bg-surface-subtle px-3 py-2 text-xs leading-relaxed text-primary">
                    <span className="inline-flex items-center gap-1 font-semibold text-accent">
                      <Sparkles className="h-3 w-3" />切入建议：
                    </span>
                    <span>{item.recommendedAngle}</span>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2 pt-2 border-t border-subtle">
                {bucket !== 'accepted' && (
                  <button
                    type="button"
                    disabled={triagingId === item.id}
                    onClick={() => handleTriage(item, 'accept')}
                    className="btn-primary flex-1 py-2"
                  >
                    <Star className="h-3.5 w-3.5" />
                    <span>{triagingId === item.id ? '处理中...' : '拍这个（直接立项）'}</span>
                  </button>
                )}
                {/^https?:\/\//i.test(item.url) && (
                  <a href={item.url} target="_blank" rel="noreferrer" className="btn-secondary px-3 py-2">
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>看原文</span>
                  </a>
                )}
                {bucket !== 'accepted' && (
                  <button
                    type="button"
                    disabled={triagingId === item.id}
                    onClick={() => handleTriage(item, 'reject')}
                    className="btn-secondary px-3 py-2 text-muted"
                    title="跳过并降权同类噪音"
                  >
                    <X className="h-3.5 w-3.5" />
                    <span>跳过</span>
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
};

export default DailyBriefingPanel;
