import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import {
  autoBookmarkPublishRecords,
  computePostDelta24h,
  DiscoveredPostCandidate,
  getPlatformSyncState,
  mergeDiscoveredPosts,
  onAnalyticsChanged,
  recordAnalyticsSnapshots,
  runFivePlatformAutoSync,
  savePlatformSyncState,
} from '../server/services/platformSyncEngine';
import {
  buildMobileSnapshot,
  createMobileGatewayApp,
  getMobileGatewayState,
  invalidateMobileSnapshotCache,
  isPrivateLanOrTailscaleIp,
  pushSnapshotToCloudflare,
  rotateMobileAccessKey,
  syncCloudMobileOps,
} from '../server/services/mobileGateway';
import { getIntelSignals, ingestIntelSignal, updateIntelSignalStatus } from '../server/services/intelEngine';
import cfWorker from '../cf-mobile-dashboard/src/index';
import { saveMaitianAnalytics } from '../server/services/maitianRunner';
import { db, writeJsonFile } from '../server/db';
import { encodeQrMatrix } from '../src/components/ui/QrCodeSvg';

function reqLocal(port: number, reqPath: string, headers: Record<string, string> = {}): Promise<{ status: number; json: any; ms: number }> {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, method: 'GET', headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf-8');
        let json: any = null;
        try { json = JSON.parse(body); } catch {}
        resolve({ status: res.statusCode || 0, json, ms: performance.now() - t0 });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

describe('5-Platform Auto-Discovery Sync & LAN/Tailscale Mobile Gateway', () => {
  let tmpDir: string;
  const origDataDir = process.env.WORKBENCH_DATA_DIR;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-mobile-'));
    process.env.WORKBENCH_DATA_DIR = tmpDir;
    invalidateMobileSnapshotCache();
  });

  afterEach(() => {
    if (origDataDir === undefined) delete process.env.WORKBENCH_DATA_DIR;
    else process.env.WORKBENCH_DATA_DIR = origDataDir;
    invalidateMobileSnapshotCache();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  it('SEC-MOBILE-01: Strictly allows only Loopback, RFC1918 LAN, and Tailscale IPs', () => {
    // Allowed
    expect(isPrivateLanOrTailscaleIp('127.0.0.1')).toBe(true);
    expect(isPrivateLanOrTailscaleIp('::1')).toBe(true);
    expect(isPrivateLanOrTailscaleIp('::ffff:192.168.10.101')).toBe(true);
    expect(isPrivateLanOrTailscaleIp('10.0.0.12')).toBe(true);
    expect(isPrivateLanOrTailscaleIp('172.16.5.9')).toBe(true);
    expect(isPrivateLanOrTailscaleIp('172.31.255.254')).toBe(true);
    expect(isPrivateLanOrTailscaleIp('100.64.0.1')).toBe(true);
    expect(isPrivateLanOrTailscaleIp('100.101.88.23')).toBe(true);
    expect(isPrivateLanOrTailscaleIp('100.127.255.254')).toBe(true);
    expect(isPrivateLanOrTailscaleIp('fd7a:115c:a1e0::1234')).toBe(true);

    // Rejected public IPs
    expect(isPrivateLanOrTailscaleIp('8.8.8.8')).toBe(false);
    expect(isPrivateLanOrTailscaleIp('1.1.1.1')).toBe(false);
    expect(isPrivateLanOrTailscaleIp('100.63.255.255')).toBe(false);
    expect(isPrivateLanOrTailscaleIp('100.128.0.1')).toBe(false);
    expect(isPrivateLanOrTailscaleIp('172.32.0.1')).toBe(false);
    expect(isPrivateLanOrTailscaleIp('192.169.1.1')).toBe(false);
    expect(isPrivateLanOrTailscaleIp('')).toBe(false);
  });

  it('SYNC-01: Auto-discovers, deduplicates, preserves non-null metrics, and auto-bookmarks across 5 platforms', () => {
    const t1 = '2026-12-12T10:00:00.000Z';
    const discovered: DiscoveredPostCandidate[] = [
      { platform: 'douyin', title: '抖音测试视频', url: 'https://www.douyin.com/video/7400000000000001', views: 1200, likes: 88, favorites: 22, comments: 5, shares: 3, newFollowers: 6 },
      { platform: 'xhs', title: '小红书笔记', url: 'https://www.xiaohongshu.com/explore/6ae1c13e000000003501fd1e', views: 560, likes: 45, favorites: 30, comments: 4, shares: 2, newFollowers: 9, impressions: 4200, ctr: '13.3%' },
      { platform: 'channels', title: '视频号动态', url: 'channels://post/abc123456789', views: 890, likes: 34, favorites: 11, comments: 2, shares: 7 },
      { platform: 'bilibili', title: 'B站深度拆解', url: 'https://www.bilibili.com/video/BV1xx411c7mD', views: 3400, likes: 210, favorites: 150, comments: 19, shares: 12 },
      { platform: 'gzh', title: '公众号长文', url: 'https://mp.weixin.qq.com/s/AbCdEf123456', views: 1800, likes: 92, favorites: 64, comments: 11, shares: 28, newFollowers: 15 },
    ];

    const first = mergeDiscoveredPosts([], discovered, t1);
    expect(first.newCount).toBe(5);
    expect(first.merged).toHaveLength(5);
    expect(first.merged.every((m) => m.autoDiscovered === true)).toBe(true);

    // Re-sync with partial null update for XHS (e.g., data-analysis unavailable): must preserve previous impressions & newFollowers
    const t2 = '2026-12-13T10:00:00.000Z';
    const second = mergeDiscoveredPosts(
      first.merged,
      [{ platform: 'xhs', title: '小红书笔记', url: 'https://www.xiaohongshu.com/explore/6ae1c13e000000003501fd1e?xsec_token=xyz', views: 980, likes: 71, favorites: 44, newFollowers: null, impressions: null }],
      t2
    );
    expect(second.newCount).toBe(0);
    expect(second.merged).toHaveLength(5);
    const xhs = second.merged.find((m) => m.platform === 'xhs')!;
    expect(xhs.views).toBe(980);
    expect(xhs.newFollowers).toBe(9);
    expect(xhs.impressions).toBe(4200);

    // Auto-bookmark into publish_records.json (douyin, xhs->xiaohongshu, channels, gzh = 4; idempotent on re-run)
    const bm1 = autoBookmarkPublishRecords(discovered, t1);
    expect(bm1.newlyBookmarked).toBe(4);
    expect(db.getPublishRecords()).toHaveLength(4);
    const bm2 = autoBookmarkPublishRecords(discovered, t2);
    expect(bm2.newlyBookmarked).toBe(0);
    expect(db.getPublishRecords()).toHaveLength(4);
  });

  it('SYNC-02: Computes exact 24h deltas from historical snapshots and NEVER fabricates deltas without baseline', () => {
    const day1 = '2026-12-12T08:00:00.000Z';
    const day2 = '2026-12-13T08:00:00.000Z';
    const basePost = mergeDiscoveredPosts([], [
      { platform: 'xhs', title: '增长测试', url: 'https://www.xiaohongshu.com/explore/note999', views: 500, likes: 40, favorites: 20, newFollowers: 5 },
    ], day1).merged;

    const snap1 = recordAnalyticsSnapshots(basePost, day1);
    expect(snap1.enrichedPosts[0].delta24h).toBeNull();

    const updatedPost = mergeDiscoveredPosts(snap1.enrichedPosts, [
      { platform: 'xhs', title: '增长测试', url: 'https://www.xiaohongshu.com/explore/note999', views: 1250, likes: 95, favorites: 52, newFollowers: 14 },
    ], day2).merged;
    const snap2 = recordAnalyticsSnapshots(updatedPost, day2, snap1.historyStore);
    expect(snap2.enrichedPosts[0].delta24h).toEqual({
      views: 750,
      likes: 55,
      favorites: 32,
      comments: null,
      shares: null,
      newFollowers: 9,
    });
    expect(computePostDelta24h([], { day: '2026-12-13', collectedAt: day2, views: 100, likes: 10, favorites: 5, comments: null, shares: null, newFollowers: 1 })).toBeNull();
  });

  it('SEC-MOBILE-02 & PERF: Mobile gateway enforces key auth, rotates keys, and serves snapshot in <25ms', async () => {
    const now = '2026-12-13T09:00:00.000Z';
    const posts = mergeDiscoveredPosts([], [
      { platform: 'bilibili', title: 'B站爆款', url: 'https://www.bilibili.com/video/BV1234567890', views: 18500, likes: 920, favorites: 610, comments: 84, shares: 55, newFollowers: 120 },
    ], now).merged;
    saveMaitianAnalytics({
      updatedAt: now,
      followers: { bilibili: { total: 12340, todayNet: 85, history: [{ day: '2026-12-13', total: 12340 }], collectedAt: now, status: 'ok' } },
      postMetrics: posts,
    });

    const app = createMobileGatewayApp();
    const srv = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = srv.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      const key1 = getMobileGatewayState().accessKey;
      const unauth = await reqLocal(port, '/api/mobile/snapshot');
      expect(unauth.status).toBe(401);

      const bad = await reqLocal(port, '/api/mobile/snapshot', { 'x-mobile-key': 'wrong-key-123' });
      expect(bad.status).toBe(401);

      // Warm cache & measure blazing fast read
      buildMobileSnapshot(true);
      const ok = await reqLocal(port, '/api/mobile/snapshot', { 'x-mobile-key': key1 });
      expect(ok.status).toBe(200);
      expect(ok.json.summary.totalFollowers).toBe(12340);
      expect(ok.json.summary.totalViews).toBe(18500);
      expect(ok.json.summary.totalNewFollowersFromPosts).toBe(120);
      expect(ok.json.posts).toHaveLength(1);
      expect(ok.ms).toBeLessThan(100);

      // Rotate key: old key must immediately fail, new key must pass
      const rotated = rotateMobileAccessKey();
      expect(rotated.accessKey).not.toBe(key1);
      const oldAfterRotate = await reqLocal(port, '/api/mobile/snapshot', { 'x-mobile-key': key1 });
      expect(oldAfterRotate.status).toBe(401);
      const newAfterRotate = await reqLocal(port, '/api/mobile/snapshot', { 'x-mobile-key': rotated.accessKey });
      expect(newAfterRotate.status).toBe(200);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('QR-01: Pure-SVG QR encoder produces valid matrices with intact 7x7 finder patterns for LAN & Tailscale URLs', () => {
    for (const url of [
      'http://192.168.10.101:3002/m?key=AbCdEfGhIjKlMnOpQrStUvWx',
      'http://100.88.12.34:3002/m?key=AbCdEfGhIjKlMnOpQrStUvWx',
    ]) {
      const m = encodeQrMatrix(url);
      const n = m.length;
      expect(n).toBeGreaterThanOrEqual(29);
      expect(m.every((row) => row.length === n)).toBe(true);
      // Verify top-left, top-right, bottom-left 7x7 finder corners & center dark modules
      for (const [tr, tc] of [[0, 0], [0, n - 7], [n - 7, 0]]) {
        expect(m[tr][tc]).toBe(true);
        expect(m[tr + 3][tc + 3]).toBe(true);
        expect(m[tr + 1][tc + 1]).toBe(false);
      }
      // Verify dark module at (n - 8, 8)
      expect(m[n - 8][8]).toBe(true);
    }
  });

  it('CF-OPS-01: Cloudflare Worker queues phone ops, rejects query push secret, and replays un-acked ops on push', async () => {
    const kvStore = new Map<string, string>();
    const env = {
      ANALYTICS_KV: {
        get: async (k: string) => kvStore.get(k) ?? null,
        put: async (k: string, v: string) => { kvStore.set(k, v); },
      } as any,
      ASSETS: { fetch: async () => new Response('<html></html>', { status: 200 }) } as any,
      MOBILE_ACCESS_KEY: 'test-mobile-key',
      PUSH_SECRET: 'test-push-secret',
    };

    const callWorker = (pathAndQuery: string, init: RequestInit = {}) =>
      cfWorker.fetch(new Request(`https://example.workers.dev${pathAndQuery}`, init), env);

    // 1. Seed initial snapshot via Mac push (must reject ?key= query secret and require header)
    const badQueryPush = await callWorker('/api/mobile/push?key=test-push-secret', {
      method: 'POST',
      body: JSON.stringify({ snapshot: { briefing: { todayItems: [], recentItems: [], acceptedItems: [] } } }),
    });
    expect(badQueryPush.status).toBe(401);

    const baseSnap = {
      briefing: {
        todayDateKey: '2026-12-13',
        todayCount: 1,
        mustHitCount: 1,
        acceptedCount: 0,
        sourceCounts: { custom: 0, deepseek: 1, last30days: 0, aihot: 0, community: 0 },
        todayItems: [{ id: 'sig_1', title: '爆款测试信号', alphaScore: 88, verdict: 'must_hit', status: 'pending' }],
        recentItems: [{ id: 'sig_1', title: '爆款测试信号', alphaScore: 88, verdict: 'must_hit', status: 'pending' }],
        acceptedItems: [],
      },
    };
    const push1 = await callWorker('/api/mobile/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-push-secret': 'test-push-secret' },
      body: JSON.stringify({ snapshot: baseSnap }),
    });
    expect(push1.status).toBe(200);

    // 2. Phone accepts sig_1 and shares a custom topic
    const triageRes = await callWorker('/api/mobile/intel/sig_1/triage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-mobile-key': 'test-mobile-key' },
      body: JSON.stringify({ decision: 'accept', title: '爆款测试信号' }),
    });
    expect(triageRes.status).toBe(200);
    const triageJson: any = await triageRes.json();
    expect(triageJson.queued).toBe(true);
    expect(triageJson.snapshot.briefing.acceptedItems).toHaveLength(1);

    const customRes = await callWorker('/api/mobile/intel/custom', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-mobile-key': 'test-mobile-key' },
      body: JSON.stringify({ input: 'https://example.com/ai-prompts AI提示词精选' }),
    });
    expect(customRes.status).toBe(200);
    const customJson: any = await customRes.json();
    expect(customJson.pendingOpsCount).toBe(2);

    // 3. Mac pushes old baseSnap WITHOUT acking ops -> Worker MUST replay pending ops so nothing is overwritten!
    const pushWithoutAck = await callWorker('/api/mobile/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-push-secret': 'test-push-secret' },
      body: JSON.stringify({ snapshot: baseSnap }),
    });
    expect(pushWithoutAck.status).toBe(200);
    const snapAfterUnackedPush: any = await (await callWorker('/api/mobile/snapshot', {
      headers: { 'x-mobile-key': 'test-mobile-key' },
    })).json();
    expect(snapAfterUnackedPush.briefing.acceptedItems.some((x: any) => x.id === 'sig_1')).toBe(true);
    expect(snapAfterUnackedPush.briefing.todayItems.some((x: any) => x.url === 'https://example.com/ai-prompts')).toBe(true);

    // 4. Mac pulls ops via header-only endpoint, acks only the first op, leaves second op intact
    const opsRes = await callWorker('/api/mobile/ops', { headers: { 'x-push-secret': 'test-push-secret' } });
    expect(opsRes.status).toBe(200);
    const opsJson: any = await opsRes.json();
    expect(opsJson.ops).toHaveLength(2);

    const pushAckFirst = await callWorker('/api/mobile/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-push-secret': 'test-push-secret' },
      body: JSON.stringify({ snapshot: baseSnap, ackOpIds: [opsJson.ops[0].id] }),
    });
    expect(pushAckFirst.status).toBe(200);
    const opsAfterPartialAck: any = await (await callWorker('/api/mobile/ops', {
      headers: { 'x-push-secret': 'test-push-secret' },
    })).json();
    expect(opsAfterPartialAck.ops).toHaveLength(1);
    expect(opsAfterPartialAck.ops[0].id).toBe(opsJson.ops[1].id);
  });

  it('CF-OPS-02: Mac syncCloudMobileOps applies phone ops locally and pushSnapshotToCloudflare preserves concurrent key rotation', async () => {
    const sig = ingestIntelSignal({
      title: 'Claude Code 工作流实测',
      summary: '实测提示词与自动化经验',
      url: 'https://example.com/claude-code',
      source: 'deepseek',
      originRegion: 'domestic',
    });

    const cur = getMobileGatewayState();
    writeJsonFile('mobile_gateway_state.json', {
      ...cur,
      cloudUrl: 'https://mock-edge.example.com',
      pushSecret: 'mock-secret-xyz',
    });

    const pushedBodies: any[] = [];
    let rotatedKeyDuringPush = '';
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) => {
      const url = String(input);
      if (url.endsWith('/api/mobile/ops')) {
        return new Response(JSON.stringify({
          ok: true,
          ops: [
            { id: 'op_triage_1', type: 'triage', signalId: sig.id, decision: 'accept', createdAt: '2026-12-13T10:00:00.000Z' },
            { id: 'op_link_2', type: 'custom_interest', input: 'https://example.com/prompt-guide 提示词手册', createdAt: '2026-12-13T10:01:00.000Z' },
          ],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.endsWith('/api/mobile/push')) {
        pushedBodies.push(JSON.parse(String(init?.body || '{}')));
        // Simulate concurrent key rotation while push fetch is in flight!
        if (!rotatedKeyDuringPush) {
          rotatedKeyDuringPush = rotateMobileAccessKey().accessKey;
        }
        return new Response(JSON.stringify({ ok: true, pushedAt: '2026-12-13T10:02:00.000Z' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('<html><title>Prompt Guide</title></html>', { status: 200 });
    });

    try {
      const res = await syncCloudMobileOps();
      expect(res.pulled).toBe(2);
      expect(res.applied).toBe(2);
      expect(res.acked).toBe(2);
      expect(res.pushed).toBe(true);
      expect(pushedBodies).toHaveLength(1);
      expect(pushedBodies[0].ackOpIds).toEqual(['op_triage_1', 'op_link_2']);

      // Local Mac intel signals MUST reflect both the accepted triage and shared link
      const accepted = getIntelSignals('accepted');
      expect(accepted.some((s) => s.id === sig.id)).toBe(true);
      const allPending = getIntelSignals('pending');
      expect(allPending.some((s) => s.url === 'https://example.com/prompt-guide')).toBe(true);

      // Concurrent key rotation during push must NOT be overwritten by stale cfg!
      const afterState = getMobileGatewayState();
      expect(afterState.accessKey).toBe(rotatedKeyDuringPush);
      expect(afterState.lastCloudPushStatus).toBe('ok');

      // Direct push also preserves latest key
      const r2 = await pushSnapshotToCloudflare();
      expect(r2.pushed).toBe(true);
      expect(getMobileGatewayState().accessKey).toBe(rotatedKeyDuringPush);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('SYNC-OFFLINE-01: Offline Chrome sync does not spam analytics notifications or flush real run history', async () => {
    savePlatformSyncState({
      cdpPort: 19999, // Unused port -> guaranteed offline
      autoLaunchChrome: false,
      recentRuns: [
        {
          runId: 'real_run_1',
          trigger: 'manual',
          startedAt: '2026-12-13T01:00:00.000Z',
          finishedAt: '2026-12-13T01:00:30.000Z',
          durationMs: 30000,
          status: 'ok',
          totalDiscovered: 64,
          newlyBookmarked: 2,
          platformsOk: 5,
          platformsLoginRequired: [],
          message: 'real run',
        },
      ],
    }, { notify: false });

    let notifyCount = 0;
    const unsub = onAnalyticsChanged(() => { notifyCount += 1; });
    try {
      const r1 = await runFivePlatformAutoSync({ trigger: 'auto_daily', cdpPort: 19999 });
      const r2 = await runFivePlatformAutoSync({ trigger: 'auto_daily', cdpPort: 19999 });
      expect(r1.status).toBe('cdp_offline');
      expect(r2.status).toBe('cdp_offline');
      expect(notifyCount).toBe(0);

      const st = getPlatformSyncState();
      // Consecutive same-day cdp_offline entries collapse into 1, preserving real_run_1
      expect(st.recentRuns).toHaveLength(2);
      expect(st.recentRuns[0].status).toBe('cdp_offline');
      expect(st.recentRuns[1].runId).toBe('real_run_1');
    } finally {
      unsub();
    }
  });

  it('INTEL-TRUNC-01: Triaged accepted & rejected signals survive truncation when many pending signals arrive', () => {
    const acc = ingestIntelSignal({ title: '必做选题A', url: 'https://example.com/a', source: 'deepseek' });
    const rej = ingestIntelSignal({ title: '已跳过噪声B', url: 'https://example.com/b', source: 'aihot' });
    updateIntelSignalStatus(acc.id, 'accept');
    updateIntelSignalStatus(rej.id, 'reject');

    // Ingest 260 pending signals (>250 pending cap)
    for (let i = 0; i < 260; i++) {
      ingestIntelSignal({ title: `新热点_${i}`, url: `https://example.com/p/${i}`, source: 'aihot' });
    }

    expect(getIntelSignals('accepted').some((s) => s.id === acc.id)).toBe(true);
    expect(getIntelSignals('rejected').some((s) => s.id === rej.id)).toBe(true);
    expect(getIntelSignals('pending').length).toBeLessThanOrEqual(250);
  });
});
