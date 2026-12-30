// Shared by the original workbench and its local distribution service.
// Keep v1 manifests readable by the extension, including hand-made bundles.
export const channels = ['xhs', 'douyin', 'channels', 'gzh', 'bilibili', 'x', 'youtube'] as const;
export type Channel = typeof channels[number];
export const names: Record<Channel, string> = {
  xhs: '小红书', douyin: '抖音', channels: '视频号', gzh: '公众号', bilibili: 'B站', x: 'X', youtube: 'YouTube',
};
export const domestic = (id: string) => id !== 'x' && id !== 'youtube';
export const videoRequired = (id: string) => id !== 'x' && id !== 'gzh';
export const defaultVideoChannels: Channel[] = ['bilibili','xhs','douyin','channels'];
export const directChannels: Channel[] = [...defaultVideoChannels, 'x', 'gzh'];
export const receiptLabels = {
  reserved: '提交待核验', submitted: '已提交待核验', review: '审核中', published: '已发布',
  rejected: '平台退回', uncertain: '结果待核验',
} as const;
export interface PublicationReceipt {
  status: keyof typeof receiptLabels;
  url?: string; at: string; checkedAt?: string; ai?: boolean; evidence?: 'manager'|'platform'|'history';
}
export type ArticleMode = 'draft'|'publish';
export type MaitianAction = 'fill'|'publish'|'verify';
export const hasReceipt = (status: string) => Object.values<string>(receiptLabels).includes(status);
export const humanReview = '待你检查';
export const manualReview = '需补充';
export const finished = (status: string) => hasReceipt(status) || [humanReview, manualReview, '待你发布', '已填写', '草稿已核对', '需要本人确认'].includes(status);
export const retryable = (status: string) => ['未登录', '异常', '上传超时', '已停止', '页面超时', '上传失败', '封面待补', '连接中断', '网络待确认', '需核对'].includes(status);

export function platformDraft(b: any, id: string) {
  const entry = b?.platforms?.[id];
  if (id !== 'gzh') return entry;
  if (b?.articleDraft || entry) return b.articleDraft || entry;
  // Older video bundles have no article slot. Use only the author's existing
  // words, mark the origin in the preview, and never select this implicitly
  // for a legacy API request with no list of targets.
  for (const key of ['bilibili', 'xhs', 'channels', 'douyin', 'x']) {
    const p = b?.platforms?.[key];
    const body = [p?.desc, p?.body, p?.text].find(s => typeof s === 'string' && s.trim())?.trim();
    if (p?.skip || !body) continue;
    // Resolve the two missing article formats without editing the source.
    const coverKeys: Record<string, string> = {};
    for (const [target, choices] of Object.entries({
      '235x100': ['235x100', '16x9', '4x3', '1x1', '3x4'],
      '1x1': ['1x1', '4x3', '3x4', '16x9', '235x100'],
    })) {
      const source = choices.find(k => b.covers?.[k]);
      if (source) coverKeys[target] = source;
    }
    const title = [p.title, p.shortTitle, b.name].find(s => typeof s === 'string' && s.trim()) || '';
    return { title, body, derivedFrom: key, covers: Object.keys(coverKeys), coverKeys };
  }
}
export function coverKey(p: any, ratio: string): string { return p?.coverKeys?.[ratio] || ratio; }

// Same input choice for preview and the direct-publish snapshot. Never
// borrow a platform-specific design from another channel.
export function videoCoverPlan(b:any,id:string,draft:any) {
  if (!defaultVideoChannels.includes(id as Channel) || !draft || !(draft.video || b.video)) return draft;
  const original=Array.isArray(draft.covers)?draft.covers.filter((r:any)=>typeof r==='string'):[];
  const ratios=id==='xhs'?['3x4']:id==='bilibili'?['4x3']:['4x3','3x4'];
  const coverKeys={};
  for (const ratio of ratios) {
    const key=coverKey(draft,ratio);
    coverKeys[ratio]=original.includes(ratio) || b.covers?.[key] ? key :
      original.length ? coverKey(draft,original[0]) :
      ['16x9','4x3','3x4','1x1'].find(k=>b.covers?.[k]) || 'frame:'+id;
  }
  return {...draft,covers:ratios,coverKeys};
}

// A preview already built for a superset of targets can safely serve a
// subset. Never pick a hand-written v1 package by project name alone.
export function matchesProjectExport(b: any, project: { id: string; updatedAt: string },
  ids: Channel[], schedule: string | undefined, episode: string, tags: string[]) {
  if (!b || b.id !== project.id || !b.sourceUpdatedAt || b.sourceUpdatedAt !== project.updatedAt ||
      b.schedule !== schedule || String(b.episode ?? '') !== episode.trim() ||
      JSON.stringify(b.requiredTags || []) !== JSON.stringify(tags)) return false;
  return ids.length > 0 && ids.every(id => {
    const entry = id === 'gzh' ? b.articleDraft : b.platforms?.[id];
    return entry && !entry.skip && (!videoRequired(id) || b.video || entry.video);
  });
}

export interface AutoFillLogEntry { kind: 'ok' | 'info' | 'err'; msg: string; ts: number; }
export interface AutoFillPlatformState {
  id: Channel; name: string; status: string; logs: AutoFillLogEntry[];
  tabId: string | null; stage?: 'login' | 'upload' | 'form' | 'cover' | 'review' | 'submit' | 'verify';
  receipt?: PublicationReceipt; identity?: string; ai?: boolean; lastCheckFailed?:boolean;
  sent?: boolean; uploaded?: boolean; formDone?: boolean; completedCovers?: string[];
  progress?: string; attention?: string[]; elapsedMs?: number; fingerprint?: string; videoStamp?: string;
}
export interface AutoFillJobSnapshot {
  jobId: string; bundleDir: string; name: string; cdpPort: number; running: boolean;
  startedAt: string; finishedAt?: string; error?: string;
  action?: MaitianAction; articleMode?: ArticleMode; ai?: boolean; states: AutoFillPlatformState[];
  network?: { region?: string; split?: 'active'|'restored'|'changed'|'failed'; probes?: number; renewed?: number; status: 'checking' | 'mainland' | 'other' | 'unknown' };
  reused?: boolean;
}
