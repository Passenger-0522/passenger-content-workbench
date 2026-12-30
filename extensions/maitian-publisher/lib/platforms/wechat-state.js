// The public QR page has the same sidebar as the authenticated workbench.
// Only visible editor/authoring controls qualify. Do not read a session URL.
export const wechatState = `(() => {
  if (location.hostname !== 'mp.weixin.qq.com') return { ready: false, loginWall: false };
  const visible = e => !!e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
  const any = q => [...document.querySelectorAll(q)].some(visible);
  const loginWall = any('.login__type__container__scan,.login__type__container,.login__box,.login__qrcode,.login_panel,input[type=password]') ||
    [...document.querySelectorAll('.weui-desktop-global__info,[class*=login] h4')].some(e=>visible(e) && /^(登录|扫码登录|账号登录)$/.test(e.innerText?.trim()));
  const ready = !loginWall && (any('.new-creation__menu-item,.new-creation__menu-title,#ueditor_0 .ProseMirror,.appmsg_edit_area .ProseMirror') ||
    [...document.querySelectorAll('a[href]')].some(e=>visible(e) && e.hostname==='mp.weixin.qq.com' && e.pathname.endsWith('/appmsg_edit') && new URL(e.href).searchParams.get('isNew')==='1'));
  return { ready, loginWall };
})()`;
