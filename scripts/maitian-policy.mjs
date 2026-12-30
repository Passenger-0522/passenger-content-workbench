// The allowlist is intentionally exact. A new file under src/ is not an
// invitation to publish it. These are source files, never a directory glob.
export const sources = new Set(`.agents/skills/codex-video-handoff/SKILL.md
.agents/skills/maitian-publish/SKILL.md
.gitignore
docs/MAITIAN.md
extensions/maitian-publisher/lib/bundle.js
extensions/maitian-publisher/lib/platforms/bilibili.js
extensions/maitian-publisher/lib/platforms/channels.js
extensions/maitian-publisher/lib/platforms/common.js
extensions/maitian-publisher/lib/platforms/douyin.js
extensions/maitian-publisher/lib/platforms/gzh.js
extensions/maitian-publisher/lib/platforms/upload-status.js
extensions/maitian-publisher/lib/platforms/wechat-state.js
extensions/maitian-publisher/lib/platforms/x.js
extensions/maitian-publisher/lib/platforms/xhs.js
extensions/maitian-publisher/lib/platforms/youtube.js
extensions/maitian-publisher/lib/publish.js
extensions/maitian-publisher/tools/cdp-node.mjs
package.json
scripts/launchd-service.sh
scripts/maitian-deliver.mjs
scripts/maitian-policy.mjs
scripts/maitian-sync.mjs
scripts/maitian.mjs
server/index.ts
server/services/handoff.ts
server/services/maitianArticle.ts
server/services/maitianArticleCover.m
server/services/maitianArticleWriter.ts
server/services/maitianEvidence.ts
server/services/maitianWeChat.ts
server/services/maitianWeChatApi.ts
server/services/maitianWeChatPage.mjs
server/services/maitianWeChatPortal.ts
server/services/maitianAutoFill.ts
server/services/maitianAutoFillWorker.mjs
server/services/maitianBundle.ts
server/services/maitianClip.ts
server/services/maitianCopy.ts
server/services/maitianCovers.ts
server/services/maitianManager.mjs
server/services/maitianNetwork.ts
server/services/maitianOrigins.mjs
server/services/maitianPlan.ts
server/services/maitianPrepare.ts
server/services/maitianPublish.mjs
server/services/maitianReceipts.ts
server/services/maitianRepo.ts
server/services/maitianRunner.ts
server/services/maitianSplit.mjs
server/services/maitianSubmit.mjs
server/services/maitianUpload.ts
server/services/maitianVideo.ts
server/services/redaction-gateway.ts
server/services/redaction/asset-source.ts
server/services/redaction/bundle.ts
server/services/redaction/detect.ts
server/services/redaction/document.ts
server/services/redaction/inspect-cover.m
server/services/redaction/media.ts
server/services/redaction/optical.ts
server/services/redaction/policy.ts
server/services/redaction/router.ts
server/services/redaction/rules.ts
server/services/redaction/view.ts
server/services/video.ts
src/App.tsx
src/api.ts
src/components/MaitianPreview.tsx
src/components/MaitianProgress.tsx
src/components/MaitianStudio.tsx
src/components/ProjectStudio.tsx
src/components/RedactionGuardPanel.tsx
src/maitian.ts
src/maitianArticle.ts
tests/isolation.ts
tests/maitian-article.test.ts
tests/maitian-browser/article.mjs
tests/maitian-browser/browser.mjs
tests/maitian-browser/driver.mjs
tests/maitian-browser/pages.mjs
tests/maitian-browser/release.mjs
tests/maitian-browser/workbench.mjs
tests/maitian-distribution.test.ts
tests/maitian-release.test.ts
tests/maitian-sync.test.ts
vite.config.ts
vitest.config.ts`.split('\n'));

// Shared workbench files may have several concurrent edits. A delivery
// may collect exclusively maintained distribution modules, never those
// shared files, the sync policy or changes to the release tooling itself.
export const standalone = file => sources.has(file) && (
  /^server\/services\/maitian(?!Repo)[A-Z]\w*\.(?:ts|mjs|m)$/.test(file) ||
  /^src\/(?:maitian(?:Article)?\.ts|components\/Maitian\w+\.tsx)$/.test(file) ||
  /^extensions\/maitian-publisher\/(?:lib|tools)\//.test(file) ||
  /^tests\/maitian(?:-browser\/|-article\.|-distribution\.|-release\.)/.test(file) ||
  file === 'docs/MAITIAN.md' || file === 'scripts/maitian.mjs'
);

export class SyncRefusal extends Error {
  constructor(code,message) { super(message); this.code=code; }
}
export function refuse(code,message) { throw new SyncRefusal(code,message); }

const sensitive = [
  /-----BEGIN (?:[\w ]+ )?PRIVATE KEY-----|\b(?:gh[pousr]_[\w]{28,}|github_pat_[\w]{30,}|sk-[\w-]{18,}|(?:AKIA|ASIA)[A-Z\d]{16}|AIza[\w-]{30,}|xox[baprs]-[\w-]{12,})/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /(?:api[_-]?key|secret|token|session[_-]?id|session[_-]?key|password|passwd|cookie|credential|passphrase|private[_-]?key|authorization|密码|密钥|令牌|登录凭据)["']?\s*[:=]\s*["'`](?!\[凭据已脱敏\]["'`])[^"'\s`]{5,}["'`]/i,
  /(?:^|\n)\s*(?:export\s+)?[A-Z0-9_]*(?:TOKEN|SECRET|KEY|PASSWORD|COOKIE|SESSION_ID|PROXY_URL)\s*=\s*["']?[^\s"'$]+/m,
  /(?:^|[\s;"'`?&])(?:SESSDATA|DedeUserID|bili_jct|web_session|sessionid(?:_ss)?|sid_guard|wxuin|wx_sid|pass_ticket|auth_token|session_token|access_token|refresh_token|xsec_token|user_token|api_?key)=[^&;\s"'`$]{4,}/i,
  /(?:^|[\r\n])\s*(?:Cookie|Set-Cookie)\s*:\s*[^;\n]{1,48}=[^;\s]{4,}|\bBearer\s+[\w.~+/=-]{12,}/im,
  /["'](?:cookies|origins|localStorage|sessionStorage)["']\s*:\s*\[\s*\{|["'](?:httpOnly|sameSite)["']\s*:\s*(?:true|false|["'](?:Strict|Lax|None)["'])/i,
  /(?:https?|socks[45]h?):\/\/[^/\s@]+:[^/\s@]+@/i,
  /(?:^|[\s="'`])\/(?:Users|home)\/[a-z_][a-z0-9._-]{1,}\//i,
  /(?:^|[\r\n])version https:\/\/git-lfs\.github\.com\/spec\/v1\b|data:\s*(?:video|image|audio|application\/octet-stream)\/?[^,\s]{0,70},[a-z0-9+/]{12,}/i,
  /(?:^|[^a-z\d_/])[a-z\d+/]{240,}={0,2}(?=$|[^a-z\d_/])/i,
  /(?:^|[^a-z0-9_])[\w.+-]+@(?!example\.(?:com|org|invalid)\b|localhost\b|(?:users\.)?noreply\.github\.com\b)[\w.-]+\.[a-z]{2,}\b/i,
];
export function checkText(value) {
  let text;
  try { text=typeof value==='string'?value:new TextDecoder('utf-8',{fatal:true}).decode(value); }
  catch { refuse('private','代码里含二进制数据，未同步。'); }
  if (/[\x00-\x08\x0e-\x1f]/.test(text) || sensitive.some(rule=>rule.test(text))) {
    refuse('private','发现疑似登录信息、私有地址或内嵌素材，已保留在本机。');
  }
}
export function checkFile(file, mode, body) {
  if (!sources.has(file)) refuse('path','文件不在麦田代码清单，已停止同步。');
  if (!['100644','100755'].includes(mode) || body.length>1024*1024) refuse('format','发现链接、模块或大文件，未同步。');
  checkText(body);
}

// Validate every individual commit and its complete changed blobs. Checking
// only the final tree would miss a cookie added in commit A and removed in B.
export function verifyRange(git, base, tip, protectIdentity=false) {
  const changes = new Set(), seen = new Set();
  if (base===tip) return changes;
  if (![base,tip].every(v=>/^[\da-f]{40}$/.test(v))) refuse('history','提交标识无效。');
  const rows=git('rev-list','--reverse','--parents',base+'..'+tip).trim().split('\n');
  let expected=base;
  for (const row of rows) {
    const [commit,parent,...other]=row.split(' ');
    if (parent!==expected || other.length) refuse('history','存在分叉、合并或不相关的历史，保留两边版本。');
    expected=commit;
    const [author,committer,writer,sender,msg]=git('show','--no-patch','--no-notes','--format=%ae%x00%ce%x00%an%x00%cn%x00%B',commit).split('\0');
    if (protectIdentity && [author,committer].some(email=>!/^[-\w+.]+@(?:users\.)?noreply\.github\.com$/i.test(email))) {
      refuse('identity','提交署名含个人邮箱，暂不公开同步。');
    }
    checkText(writer); checkText(sender); checkText(msg);
    const fields=git('diff-tree','--no-commit-id','--no-abbrev','--no-renames','--raw','-r','-z',parent,commit).split('\0');
    for(let n=0;n<fields.length-1;n+=2) {
      const [,mode,,oid,action]=fields[n].split(' ');
      const file=fields[n+1];
      if(!sources.has(file)) refuse('path','提交包含麦田代码清单以外的文件，已停止同步。');
      if(!/^[AM]$/.test(action)) refuse('removed','有删除、改名或文件类型变化，未自动应用。');
      changes.add(file);
      if(!/^[a-f0-9]{40}$/.test(oid)||!/^100(?:644|755)$/.test(mode))
        refuse('format','发现链接或模块，未同步。');
      if(seen.has(oid))continue;
      if(Number(git('cat-file','-s',oid))>1048576)
        refuse('format','发现大文件，未同步。');
      checkFile(file,mode,git.bytes('cat-file','blob',oid));
      seen.add(oid);
    }
  }
  if(!changes.size||expected!==tip) refuse('history','提交范围与工作台版本不匹配。');
  return changes;
}
