export interface Env {
  ANALYTICS_KV: KVNamespace;
  ASSETS: Fetcher;
  MOBILE_ACCESS_KEY: string;
  PUSH_SECRET: string;
}

const SNAPSHOT_KV_KEY = 'mobile:snapshot:v1';
const HISTORY_KV_KEY = 'mobile:history:v1';
const OPS_KV_KEY = 'mobile:ops:v1';
const AUTH_COOKIE_NAME = 'wb_mobile_key';

export type CloudMobileOp =
  | {
      id: string;
      type: 'triage';
      signalId: string;
      decision: 'accept' | 'reject';
      title?: string;
      createdAt: string;
    }
  | {
      id: string;
      type: 'custom_interest';
      input: string;
      createdAt: string;
    };

function extractHeaderOnlyToken(req: Request, headerName: string): string {
  const hdr = req.headers.get(headerName) || req.headers.get('authorization') || '';
  if (!hdr) return '';
  return hdr.startsWith('Bearer ') ? hdr.slice(7).trim() : hdr.trim();
}

async function readPendingOps(kv: KVNamespace): Promise<CloudMobileOp[]> {
  const raw = await kv.get(OPS_KV_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CloudMobileOp[]) : [];
  } catch {
    return [];
  }
}

async function writePendingOps(kv: KVNamespace, ops: CloudMobileOp[]): Promise<void> {
  await kv.put(OPS_KV_KEY, JSON.stringify(ops.slice(-200)));
}

function applyOpToSnapshot(snap: any, op: CloudMobileOp): void {
  const b = snap?.briefing;
  if (!b) return;
  if (op.type === 'triage') {
    const allLists = [b.todayItems || [], b.recentItems || [], b.acceptedItems || []];
    let targetItem: any = null;
    for (const list of allLists) {
      const hit = list.find((x: any) => x.id === op.signalId);
      if (hit) {
        targetItem = { ...hit, status: op.decision === 'accept' ? 'accepted' : 'rejected' };
        break;
      }
    }
    b.todayItems = (b.todayItems || []).filter((x: any) => x.id !== op.signalId);
    b.recentItems = (b.recentItems || []).filter((x: any) => x.id !== op.signalId);
    if (op.decision === 'accept' && targetItem) {
      b.acceptedItems = [targetItem, ...(b.acceptedItems || []).filter((x: any) => x.id !== op.signalId)].slice(0, 20);
    } else if (op.decision === 'reject') {
      b.acceptedItems = (b.acceptedItems || []).filter((x: any) => x.id !== op.signalId);
    }
    b.todayCount = b.todayItems.length;
    b.mustHitCount = b.todayItems.filter((s: any) => s.verdict === 'must_hit' || s.alphaScore >= 75).length;
    b.acceptedCount = (b.acceptedItems || []).length;
    return;
  }
  if (op.type === 'custom_interest') {
    const text = (op.input || '').trim();
    if (!text) return;
    const urlMatch = text.match(/https?:\/\/[^\s<>")]+/i);
    const syntheticId = `sig_cloud_${op.id}`;
    if ((b.todayItems || []).some((x: any) => x.id === syntheticId)) return;
    const newItem = {
      id: syntheticId,
      title: urlMatch ? (text.replace(urlMatch[0], '').trim() || urlMatch[0].replace(/^https?:\/\/(www\.)?/i, '').slice(0, 60)) : text,
      summary: urlMatch
        ? '已入同步队列：电脑端在线后将自动收录该链接到工作台'
        : '已入同步队列：电脑端在线后将自动用 DeepSeek + Last30Days 深挖并推送结果',
      url: urlMatch ? urlMatch[0] : '',
      heatLabel: '待同步到电脑',
      source: 'manual',
      sourceGroup: 'custom',
      sourceTier: 'T1',
      originRegion: 'domestic',
      alphaScore: 95,
      verdict: 'must_hit',
      trendBadge: 'new',
      uniqueSourceCount: 1,
      matchedThemes: ['待同步'],
      recommendedAngle: '电脑端同步队列拉取后将自动转为正式信号并深挖',
      capturedAt: op.createdAt,
      dateKey: op.createdAt.slice(0, 10),
      status: 'pending',
    };
    b.todayItems = [newItem, ...(b.todayItems || [])].slice(0, 25);
    b.recentItems = [newItem, ...(b.recentItems || [])].slice(0, 30);
    b.todayCount = b.todayItems.length;
    b.mustHitCount = b.todayItems.filter((s: any) => s.verdict === 'must_hit' || s.alphaScore >= 75).length;
    b.sourceCounts = {
      ...(b.sourceCounts || { custom: 0, deepseek: 0, last30days: 0, aihot: 0, community: 0 }),
      custom: (b.sourceCounts?.custom || 0) + 1,
    };
  }
}

function timingSafeEquals(a: string, b: string): boolean {
  if (!a || !b) return false;
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.byteLength !== bb.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < ab.byteLength; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

function readCookie(req: Request, name: string): string {
  const raw = req.headers.get('cookie') || '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return '';
}

function extractToken(req: Request, url: URL, headerName: string, allowCookie = false): string {
  const hdr = req.headers.get(headerName) || req.headers.get('authorization') || '';
  if (hdr) return hdr.startsWith('Bearer ') ? hdr.slice(7).trim() : hdr.trim();
  const q = (url.searchParams.get('key') || '').trim();
  if (q) return q;
  return allowCookie ? readCookie(req, AUTH_COOKIE_NAME) : '';
}

function makeAuthCookieHeader(key: string): string {
  return `${AUTH_COOKIE_NAME}=${encodeURIComponent(key)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=31536000`;
}

function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      ...extraHeaders,
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;

    // 1. Lightweight health check
    if (pathname === '/api/mobile/ping') {
      return jsonResponse({ ok: true, mode: 'cloudflare_edge', time: new Date().toISOString() });
    }

    // 2. Mac <-> Cloudflare Sync endpoints (protected by PUSH_SECRET via header ONLY, never URL query)
    if (pathname === '/api/mobile/ops' && request.method === 'GET') {
      const provided = extractHeaderOnlyToken(request, 'x-push-secret');
      if (!env.PUSH_SECRET || !timingSafeEquals(provided, env.PUSH_SECRET)) {
        return jsonResponse({ error: 'Unauthorized push secret' }, 401);
      }
      const ops = await readPendingOps(env.ANALYTICS_KV);
      return jsonResponse({ ok: true, ops });
    }

    if (pathname === '/api/mobile/ops/ack' && request.method === 'POST') {
      const provided = extractHeaderOnlyToken(request, 'x-push-secret');
      if (!env.PUSH_SECRET || !timingSafeEquals(provided, env.PUSH_SECRET)) {
        return jsonResponse({ error: 'Unauthorized push secret' }, 401);
      }
      let body: { ids?: string[] } = {};
      try { body = (await request.json()) as { ids?: string[] }; } catch {}
      const ackSet = new Set(Array.isArray(body.ids) ? body.ids.map(String) : []);
      const existing = await readPendingOps(env.ANALYTICS_KV);
      const remaining = existing.filter((op) => !ackSet.has(op.id));
      if (remaining.length !== existing.length) {
        await writePendingOps(env.ANALYTICS_KV, remaining);
      }
      return jsonResponse({ ok: true, ackedCount: existing.length - remaining.length, remainingCount: remaining.length });
    }

    if (pathname === '/api/mobile/push' && request.method === 'POST') {
      const provided = extractHeaderOnlyToken(request, 'x-push-secret');
      if (!env.PUSH_SECRET || !timingSafeEquals(provided, env.PUSH_SECRET)) {
        return jsonResponse({ error: 'Unauthorized push secret' }, 401);
      }
      let body: { snapshot?: unknown; history?: Record<string, unknown[]>; ackOpIds?: string[] };
      try {
        body = (await request.json()) as { snapshot?: unknown; history?: Record<string, unknown[]>; ackOpIds?: string[] };
      } catch {
        return jsonResponse({ error: 'Invalid JSON payload' }, 400);
      }
      if (!body?.snapshot) {
        return jsonResponse({ error: 'Missing snapshot field' }, 400);
      }
      const pushedAt = new Date().toISOString();
      let pendingOps = await readPendingOps(env.ANALYTICS_KV);
      const writes: Promise<void>[] = [];
      if (Array.isArray(body.ackOpIds) && body.ackOpIds.length > 0) {
        const ackSet = new Set(body.ackOpIds.map(String));
        const nextOps = pendingOps.filter((op) => !ackSet.has(op.id));
        if (nextOps.length !== pendingOps.length) {
          pendingOps = nextOps;
          writes.push(writePendingOps(env.ANALYTICS_KV, pendingOps));
        }
      }
      // Replay any still-unacknowledged phone operations on top of Mac's snapshot so in-flight phone taps never vanish
      const nextSnapshot: Record<string, unknown> = {
        ...(body.snapshot as Record<string, unknown>),
        cloudPushedAt: pushedAt,
        pendingOpsCount: pendingOps.length,
      };
      for (const op of pendingOps) {
        applyOpToSnapshot(nextSnapshot, op);
      }
      writes.push(env.ANALYTICS_KV.put(SNAPSHOT_KV_KEY, JSON.stringify(nextSnapshot)));
      if (body.history && typeof body.history === 'object') {
        writes.push(env.ANALYTICS_KV.put(HISTORY_KV_KEY, JSON.stringify(body.history)));
      }
      await Promise.all(writes);
      return jsonResponse({ ok: true, pushedAt, pendingOpsCount: pendingOps.length });
    }

    // 3. Authenticated Mobile Viewer APIs (protected by MOBILE_ACCESS_KEY via Header, Query, or 1-year HttpOnly Cookie)
    if (pathname.startsWith('/api/mobile/')) {
      const key = extractToken(request, url, 'x-mobile-key', true);
      if (!env.MOBILE_ACCESS_KEY || !timingSafeEquals(key, env.MOBILE_ACCESS_KEY)) {
        return jsonResponse({ error: '需要有效的手机端访问口令，请重新扫描电脑端工作台二维码' }, 401);
      }

      const cookieHdr = readCookie(request, AUTH_COOKIE_NAME) === key ? {} : { 'set-cookie': makeAuthCookieHeader(key) };

      if (pathname === '/api/mobile/snapshot' && request.method === 'GET') {
        const raw = await env.ANALYTICS_KV.get(SNAPSHOT_KV_KEY);
        if (!raw) {
          return jsonResponse({
            generatedAt: new Date().toISOString(),
            updatedAt: null,
            summary: {
              totalFollowers: 0, todayNetFollowers: 0, totalPosts: 0, autoDiscoveredCount: 0,
              totalViews: 0, totalLikes: 0, totalFavorites: 0, totalComments: 0, totalShares: 0,
              totalNewFollowersFromPosts: 0, delta24h: { views: 0, likes: 0, favorites: 0, newFollowers: 0 },
            },
            platforms: [],
            posts: [],
            sync: { isSyncing: false, startedAt: null, state: { enabled: true, intervalMinutes: 120, dailySweepHour: 22, dailySweepMinute: 30, lastRunAt: null, lastStatus: 'idle', lastDurationMs: null, lastNewDiscovered: 0 } },
          }, 200, cookieHdr);
        }
        return new Response(raw, {
          status: 200,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
            'x-edge-cache': 'kv',
            ...cookieHdr,
          },
        });
      }

      if (pathname === '/api/mobile/post' && request.method === 'GET') {
        const postKey = url.searchParams.get('postKey') || url.searchParams.get('key_id') || '';
        if (!postKey) return jsonResponse({ error: '缺少 postKey' }, 400);
        const [snapRaw, histRaw] = await Promise.all([
          env.ANALYTICS_KV.get(SNAPSHOT_KV_KEY),
          env.ANALYTICS_KV.get(HISTORY_KV_KEY),
        ]);
        if (!snapRaw) return jsonResponse({ error: '尚无快照数据' }, 404);
        const snap = JSON.parse(snapRaw) as { posts?: Array<{ key: string }> };
        const post = (snap.posts || []).find((p) => p.key === postKey);
        if (!post) return jsonResponse({ error: '未找到该作品记录' }, 404);
        const historyMap = histRaw ? (JSON.parse(histRaw) as Record<string, unknown[]>) : {};
        return jsonResponse({ post, history: historyMap[postKey] || [] });
      }

      if (pathname === '/api/mobile/sync' && request.method === 'POST') {
        const raw = await env.ANALYTICS_KV.get(SNAPSHOT_KV_KEY);
        const snapshot = raw ? JSON.parse(raw) : null;
        return jsonResponse({
          success: true,
          cloudOnly: true,
          message: '已刷新云端最新快照（电脑开机时会按定时自动抓取 5 平台与每日早报并秒推到 Cloudflare）',
          snapshot,
        }, 200, cookieHdr);
      }

      if (pathname === '/api/mobile/intel/custom' && request.method === 'POST') {
        let body: { input?: string } = {};
        try { body = (await request.json()) as { input?: string }; } catch {}
        const text = (body.input || '').trim();
        if (!text) return jsonResponse({ error: '请输入想看的话题或粘贴链接' }, 400, cookieHdr);
        const now = new Date().toISOString();
        const op: CloudMobileOp = {
          id: `op_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          type: 'custom_interest',
          input: text,
          createdAt: now,
        };
        const [raw, existingOps] = await Promise.all([
          env.ANALYTICS_KV.get(SNAPSHOT_KV_KEY),
          readPendingOps(env.ANALYTICS_KV),
        ]);
        const nextOps = [...existingOps, op];
        const snap = raw ? (JSON.parse(raw) as any) : null;
        const writes: Promise<void>[] = [writePendingOps(env.ANALYTICS_KV, nextOps)];
        if (snap) {
          applyOpToSnapshot(snap, op);
          snap.pendingOpsCount = nextOps.length;
          writes.push(env.ANALYTICS_KV.put(SNAPSHOT_KV_KEY, JSON.stringify(snap)));
        }
        await Promise.all(writes);
        const isUrl = /https?:\/\//i.test(text);
        return jsonResponse({
          success: true,
          queued: true,
          pendingOpsCount: nextOps.length,
          message: isUrl
            ? '已记入云端同步队列，电脑在线后自动收录该链接（不会被下次推送覆盖）'
            : '已记入云端同步队列，电脑在线后自动跑 DeepSeek + Last30Days 深挖并推送结果',
          snapshot: snap,
        }, 200, cookieHdr);
      }

      const triageMatch = pathname.match(/^\/api\/mobile\/intel\/([^/]+)\/triage$/);
      if (triageMatch && request.method === 'POST') {
        const signalId = decodeURIComponent(triageMatch[1]);
        let body: { decision?: string; title?: string } = {};
        try { body = (await request.json()) as { decision?: string; title?: string }; } catch {}
        const decision = body.decision;
        if (decision !== 'accept' && decision !== 'reject') {
          return jsonResponse({ error: 'decision 必须为 accept 或 reject' }, 400, cookieHdr);
        }
        const [raw, existingOps] = await Promise.all([
          env.ANALYTICS_KV.get(SNAPSHOT_KV_KEY),
          readPendingOps(env.ANALYTICS_KV),
        ]);
        const op: CloudMobileOp = {
          id: `op_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          type: 'triage',
          signalId,
          decision,
          ...(body.title ? { title: String(body.title).slice(0, 80) } : {}),
          createdAt: new Date().toISOString(),
        };
        const nextOps = [
          ...existingOps.filter((x) => !(x.type === 'triage' && x.signalId === signalId)),
          op,
        ];
        const snap = raw ? (JSON.parse(raw) as any) : null;
        const writes: Promise<void>[] = [writePendingOps(env.ANALYTICS_KV, nextOps)];
        if (snap) {
          applyOpToSnapshot(snap, op);
          snap.pendingOpsCount = nextOps.length;
          writes.push(env.ANALYTICS_KV.put(SNAPSHOT_KV_KEY, JSON.stringify(snap)));
        }
        await Promise.all(writes);
        return jsonResponse({
          success: true,
          queued: true,
          pendingOpsCount: nextOps.length,
          decision,
          signalId,
          message: decision === 'accept'
            ? '已收藏并加入同步队列（电脑在线后自动立项并喂给品味规则）'
            : '已跳过并加入同步队列（电脑在线后自动同步，不会复活）',
          snapshot: snap,
        }, 200, cookieHdr);
      }

      return jsonResponse({ error: 'Not found' }, 404);
    }

    // 4. Redirect bare root -> /m (preserving query string like ?key=...)
    if (pathname === '/') {
      const target = new URL(request.url);
      target.pathname = '/m';
      return Response.redirect(target.toString(), 302);
    }

    // Serve SPA shell directly (200 OK, zero 307 redirect from ASSETS /index.html -> /)
    // If ?key=<valid_key> is present, set 1-year HttpOnly Cookie on the edge and redirect cleanly to /m!
    if (pathname === '/m' || pathname.startsWith('/m/')) {
      const urlKey = (url.searchParams.get('key') || '').trim();
      if (urlKey && env.MOBILE_ACCESS_KEY && timingSafeEquals(urlKey, env.MOBILE_ACCESS_KEY)) {
        const cleanUrl = new URL(request.url);
        cleanUrl.searchParams.delete('key');
        return new Response(null, {
          status: 302,
          headers: {
            location: cleanUrl.toString(),
            'set-cookie': makeAuthCookieHeader(urlKey),
            'cache-control': 'no-store',
          },
        });
      }
      const rootUrl = new URL('/', request.url);
      const htmlRes = await env.ASSETS.fetch(new Request(rootUrl.toString(), { method: 'GET' }));
      return new Response(htmlRes.body, {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-cache',
        },
      });
    }

    return env.ASSETS.fetch(request);
  },
};
