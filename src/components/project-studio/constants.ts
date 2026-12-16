import type { PlatformType, VariantFormat, ChannelsCoverProfile } from '../../types';

export const PLATFORM_LABELS: Record<PlatformType, { name: string; color: string; badge: string }> = {
  x: { name: 'X (推特)', color: 'platform-label', badge: 'X' },
  xiaohongshu: { name: '小红书', color: 'platform-label', badge: '红' },
  gzh: { name: '微信公众号', color: 'platform-label', badge: '公' },
  douyin: { name: '抖音', color: 'platform-label', badge: '抖' },
  channels: { name: '微信视频号', color: 'platform-label', badge: '视' },
};

export const PLATFORM_ALLOWED_FORMATS: Record<PlatformType, VariantFormat[]> = {
  x: ['short_post', 'long_post', 'thread', 'quote', 'repost', 'long_article'],
  xiaohongshu: ['image_text', 'video'],
  gzh: ['article', 'mini_image'],
  douyin: ['image_combo', 'video'],
  channels: ['video', 'image_combo'],
};

export const FORMAT_LABELS: Record<VariantFormat, { name: string; desc: string }> = {
  short_post: { name: '短推', desc: '单条精炼短推 (≤280字)' },
  long_post: { name: '长推', desc: '单条信息流长推 (300~800字，非文章)' },
  thread: { name: '推文串 (Thread)', desc: '多条串联拆解' },
  quote: { name: '引用推 (Quote)', desc: '带观点引述' },
  repost: { name: '转推 (Repost)', desc: '纯转发' },
  long_article: { name: 'X 长文', desc: 'X Articles 深度长篇文章' },
  image_text: { name: '图文笔记', desc: '封面+文案卡片' },
  video: { name: '短视频', desc: '视频原片+文案' },
  article: { name: '深度长文', desc: '公众号排版图文' },
  mini_image: { name: '小图文', desc: '图片配文动态' },
  image_card: { name: '图文卡片', desc: '卡片式图文' },
  image_combo: { name: '动感图文组合', desc: '多图轮播' },
};

export function createDefaultChannelsProfiles(verticalCoverId = '', horizontalCoverId = ''): ChannelsCoverProfile[] {
  return [
    { id: 'vertical', name: '竖屏视频主封面', purpose: '流播放 / 个人主页作品流', usage: 'channels_vertical', targetRatio: '9:16', targetRatioStr: '9:16', targetWidth: 1080, targetHeight: 1920, assignedCoverId: verticalCoverId },
    { id: 'horizontal', name: '横屏分享/动态卡片封面', purpose: '分享卡片 / 公众号与朋友圈嵌入', usage: 'channels_horizontal', targetRatio: '16:9', targetRatioStr: '16:9', targetWidth: 1920, targetHeight: 1080, assignedCoverId: horizontalCoverId },
  ];
}
