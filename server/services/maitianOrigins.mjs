// Only interact with editors on their real creator origins. Login hosts may
// be observed while waiting for the user but must never receive files/text.
const editors = {
  xhs: ['creator.xiaohongshu.com'], douyin: ['creator.douyin.com'],
  channels: ['channels.weixin.qq.com'], gzh: ['mp.weixin.qq.com'],
  bilibili: ['member.bilibili.com'], x: ['x.com', 'twitter.com'],
  youtube: ['studio.youtube.com', 'www.youtube.com'],
};
const logins = {
  bilibili: ['passport.bilibili.com'], douyin: ['sso.douyin.com', 'www.douyin.com'],
  xhs: ['www.xiaohongshu.com'], youtube: ['accounts.google.com'],
  gzh: ['open.weixin.qq.com'], channels: ['open.weixin.qq.com'],
};
export function acceptsPage(id, raw, login = false) {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
      (editors[id]?.includes(url.hostname) || Boolean(login && logins[id]?.includes(url.hostname)));
  } catch { return false; }
}
