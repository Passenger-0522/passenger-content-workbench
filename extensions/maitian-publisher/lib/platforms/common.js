// 适配器共用的小工具
import { evaluate, insertText, pressKey, sleep, click } from '../cdp.js';

// 富文本编辑器里输入「#话题」，从联想列表里忽略大小写匹配同名项；若超时无精确匹配则选前缀/包含的首个联想项，避免变黑字。
// itemsExpr：返回联想项元素数组的表达式
// editorExpr（可选）：每次输入下一个话题前重新聚焦到编辑器末尾，防止弹窗失焦导致后续话题全变黑字
// countExpr（可选）：返回当前已高亮蓝字话题数量的表达式，用于验证点击后是否真正转成了蓝字 tag
export async function pickTopics(
  ctx,
  topics,
  itemsExpr,
  { realClick = false, editorExpr = '', countExpr = '' } = {}
) {
  const picked = [], plain = [];
  for (const rawTopic of topics) {
    const t = String(rawTopic || '').replace(/^#+/, '').trim();
    if (!t) continue;

    // 每次输入前确保光标在编辑器末尾、且与前一个蓝字标签隔开一个空格
    if (editorExpr) {
      await evaluate(ctx.tabId, `(()=>{
        const e = ${editorExpr};
        if (!e) return false;
        e.focus();
        const s = getSelection();
        s.selectAllChildren(e);
        s.collapseToEnd();
        return true;
      })()`).catch(() => {});
      await sleep(120);
    }

    const beforeCount = countExpr
      ? Number(await evaluate(ctx.tabId, countExpr).catch(() => 0))
      : -1;

    // 先单独输入 # 触发 Tiptap / Slate 话题联想状态，再输入话题词（部分编辑器一次性粘贴 #xxx 不会触发 mention 插件）
    await insertText(ctx.tabId, '#');
    await sleep(140);
    await insertText(ctx.tabId, t);

    // 联想列表会滞后刷新：最多等 5 秒，前 2.25 秒找忽略大小写完全同名，之后允许匹配前缀/包含项或首个联想项
    // realClick：抖音的联想项只认真实鼠标点击
    let hit = 'none';
    const matchExpr = (allowFuzzy) => `(()=>{
      const want = ${JSON.stringify(t)}.toLowerCase();
      const it = (${itemsExpr}).filter(e => e && e.getClientRects().length);
      const norm = (e) => (e.innerText || e.textContent || '').split('\\n')[0].trim().replace(/^#+/, '').trim().toLowerCase();
      let h = it.find(e => norm(e) === want);
      if (!h && ${allowFuzzy ? 'true' : 'false'}) {
        h = it.find(e => norm(e).startsWith(want) || norm(e).includes(want)) || it[0] || null;
      }
      return h || null;
    })()`;

    for (let i = 0; i < 20 && hit !== 'picked'; i++) {
      await sleep(250);
      const allowFuzzy = i >= 9;
      const status = await evaluate(ctx.tabId, `(()=>{
        const h = ${matchExpr(allowFuzzy)};
        if (h) {
          if (${realClick ? 'true' : 'false'}) return 'found';
          for (const ev of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
            h.dispatchEvent(new MouseEvent(ev, { bubbles: true, cancelable: true, view: window }));
          }
          return 'clicked';
        }
        const cnt = (${itemsExpr}).filter(e => e && e.getClientRects().length).length;
        return cnt ? 'nomatch' : 'none';
      })()`).catch(() => 'none');

      if (status === 'found') {
        hit = (await click(ctx.tabId, matchExpr(allowFuzzy))) ? 'clicked' : 'none';
      } else if (status === 'clicked') {
        hit = 'clicked';
      } else {
        hit = status;
      }

      if (hit === 'clicked') {
        await sleep(280);
        if (countExpr && beforeCount >= 0) {
          const afterCount = Number(await evaluate(ctx.tabId, countExpr).catch(() => beforeCount));
          if (afterCount > beforeCount) {
            hit = 'picked';
          } else {
            // 合成点击没触发转化时，补一次真实鼠标点击 + Enter 兜底
            await click(ctx.tabId, matchExpr(allowFuzzy)).catch(() => false);
            await sleep(280);
            const after2 = Number(await evaluate(ctx.tabId, countExpr).catch(() => beforeCount));
            if (after2 > beforeCount) {
              hit = 'picked';
            } else {
              await pressKey(ctx.tabId, 'Enter').catch(() => {});
              await sleep(250);
              const after3 = Number(await evaluate(ctx.tabId, countExpr).catch(() => beforeCount));
              hit = after3 > beforeCount ? 'picked' : 'nomatch';
            }
          }
        } else {
          hit = 'picked';
        }
      }
    }

    if (hit === 'picked') {
      picked.push(t);
      await sleep(320);
      // 确保话题节点后留有空格分隔，避免下一个 # 粘连在上一个话题节点上无法触发联想
      await insertText(ctx.tabId, ' ');
      await sleep(180);
    } else {
      plain.push(t);
      // 用真实 Escape 键关闭残留的联想弹窗，再补空格避免和下一个话题粘连
      await pressKey(ctx.tabId, 'Escape').catch(() => {});
      await sleep(150);
      await insertText(ctx.tabId, ' ');
      await sleep(220);
    }
  }
  if (plain.length) ctx.note(`没有匹配到联想话题，保留为普通文字：${plain.join('、')}`);
  return picked;
}

// 读回标题，和期望不一致就报异常
export async function checkTitle(ctx, expr, expected, label = '标题') {
  const got = await evaluate(ctx.tabId, expr);
  if ((got || '').trim() !== expected.trim()) ctx.fail(`${label}异常：期望「${expected}」，页面上是「${got || '空'}」`);
  else ctx.log(`${label}：${expected}`);
}

// 定时发布时间（ISO，带时区）→ 北京时间的各个字段
export function bjTime(iso) {
  const d = new Date(Date.parse(iso) + 8 * 3600e3);
  const p = (n) => String(n).padStart(2, '0');
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1, day = d.getUTCDate(), hh = d.getUTCHours(), mm = d.getUTCMinutes();
  return { y, m, d: day, hh, mm, ymd: `${y}-${p(m)}-${p(day)}`, hm: `${p(hh)}:${p(mm)}`, text: `${y}-${p(m)}-${p(day)} ${p(hh)}:${p(mm)}` };
}
