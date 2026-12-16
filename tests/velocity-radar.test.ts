import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { db, invalidateDbCache, writeJsonFile } from '../server/db.ts';
import {
  SNAPSHOT_MIN_INTERVAL_MS,
  computeMedian,
  computeWorkVelocity,
  getSnapshotStore,
  getVelocityRadar,
  makeWorkKey,
  recordWorkSnapshots,
  shouldStopIncrementalSync,
  upsertBenchmarkWork,
} from '../server/services/velocityRadar.ts';

describe('Velocity & Breakout Radar Properties & Invariants', () => {
  let tmpData: string;
  let prevData: string | undefined;

  beforeEach(() => {
    prevData = process.env.WORKBENCH_DATA_DIR;
    tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-radar-data-'));
    process.env.WORKBENCH_DATA_DIR = tmpData;
    invalidateDbCache();
  });

  afterEach(() => {
    if (prevData === undefined) delete process.env.WORKBENCH_DATA_DIR;
    else process.env.WORKBENCH_DATA_DIR = prevData;
    invalidateDbCache();
    try { fs.rmSync(tmpData, { recursive: true, force: true }); } catch {}
  });

  it('Property: computeMedian is always within [min, max] and exact on odd/even lists', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 1_000_000 }), { minLength: 1, maxLength: 50 }), (arr) => {
        const med = computeMedian(arr);
        expect(Number.isFinite(med)).toBe(true);
        expect(med).toBeGreaterThanOrEqual(Math.min(...arr));
        expect(med).toBeLessThanOrEqual(Math.max(...arr));
      }),
      { numRuns: 100 }
    );
    expect(computeMedian([10, 50, 200])).toBe(50);
    expect(computeMedian([10, 20, 40, 100])).toBe(30);
    expect(computeMedian([])).toBe(0);
  });

  it('Invariant: recordWorkSnapshots throttles unchanged snapshots within 30 min but records metric changes or >=30 min gaps', () => {
    const t0 = Date.parse('2026-12-16T10:00:00Z');
    const r1 = recordWorkSnapshots([{ accountId: 'bm1', workId: 'w1', likes: 100, favorites: 20 }], t0);
    expect(r1).toEqual({ written: 1, skipped: 0 });

    // Unchanged 5 minutes later -> MUST be skipped
    const r2 = recordWorkSnapshots([{ accountId: 'bm1', workId: 'w1', likes: 100, favorites: 20 }], t0 + 5 * 60e3);
    expect(r2).toEqual({ written: 0, skipped: 1 });

    // Changed 5 minutes later -> MUST be written
    const r3 = recordWorkSnapshots([{ accountId: 'bm1', workId: 'w1', likes: 150, favorites: 25 }], t0 + 5 * 60e3);
    expect(r3).toEqual({ written: 1, skipped: 0 });

    // Unchanged >= 30 minutes later -> MUST be written
    const r4 = recordWorkSnapshots([{ accountId: 'bm1', workId: 'w1', likes: 150, favorites: 25 }], t0 + 5 * 60e3 + SNAPSHOT_MIN_INTERVAL_MS);
    expect(r4).toEqual({ written: 1, skipped: 0 });

    expect(getSnapshotStore()[makeWorkKey('bm1', 'w1')]).toHaveLength(3);
  });

  it('Invariant: computeWorkVelocity prefers measured snapshot delta and falls back to average-since-publish', () => {
    const t0 = Date.parse('2026-12-16T08:00:00Z');
    const t1 = Date.parse('2026-12-16T10:00:00Z');
    const t2 = Date.parse('2026-12-16T12:00:00Z');

    // Single snapshot -> average fallback (400 likes over 4h = 100 likes/h)
    const avg = computeWorkVelocity(
      [{ capturedAt: new Date(t2).toISOString(), likes: 400, favorites: 0, comments: 0, shares: 0, views: 0 }],
      { likes: 400, favorites: 0, comments: 0, shares: 0, publishedAt: new Date(t0).toISOString() },
      t2
    );
    expect(avg.velocityMode).toBe('average');
    expect(avg.velocityLikesPerHour).toBe(100);

    // Two snapshots (100 -> 400 in 2h = 150 likes/h measured!)
    const meas = computeWorkVelocity(
      [
        { capturedAt: new Date(t1).toISOString(), likes: 100, favorites: 10, comments: 5, shares: 2, views: 0 },
        { capturedAt: new Date(t2).toISOString(), likes: 400, favorites: 40, comments: 15, shares: 12, views: 0 },
      ],
      { likes: 400, favorites: 40, comments: 15, shares: 12, publishedAt: new Date(t0).toISOString() },
      t2
    );
    expect(meas.velocityMode).toBe('measured');
    expect(meas.deltaLikes).toBe(300);
    expect(meas.deltaHours).toBe(2);
    expect(meas.velocityLikesPerHour).toBe(150);
  });

  it('Invariant: upsertBenchmarkWork + getVelocityRadar compute exact breakout multiplier, measured velocity, and self Maitian posts', () => {
    const baseMs = Date.parse('2026-12-16T04:00:00Z');
    const acc = db.saveBenchmarkAccount({
      id: 'bm_test_1',
      name: '出海实战对标号',
      type: 'benchmark',
      platform: 'douyin',
      fansCount: '5万',
      medianEngagement: 100,
      worksCount: 0,
      viralCount: 0,
      lastSyncedAt: new Date(baseMs).toISOString(),
      trendData: [],
      works: [],
    } as any);

    // 4 normal works (~100 likes) + 1 breakout work (600 likes)
    for (let i = 0; i < 4; i++) {
      upsertBenchmarkWork(acc.id, {
        title: `日常复盘工作流技巧 ${i + 1}`,
        likes: 90 + i * 5,
        favorites: 15,
        publishTime: new Date(baseMs - (i + 1) * 12 * 3600e3).toISOString(),
      }, baseMs);
    }
    const breakout = upsertBenchmarkWork(acc.id, {
      title: 'AI Agent 独立开发自动化带货实测 10 倍提效',
      url: 'https://douyin.com/video/999',
      likes: 600,
      favorites: 180,
      shares: 90,
      publishTime: new Date(baseMs - 4 * 3600e3).toISOString(),
    }, baseMs)!;

    // 2 hours later: breakout work climbs +200 likes -> 100 likes/h measured!
    const t2 = baseMs + 2 * 3600e3;
    upsertBenchmarkWork(acc.id, {
      workId: breakout.work.id,
      title: 'AI Agent 独立开发自动化带货实测 10 倍提效',
      url: 'https://douyin.com/video/999',
      likes: 800,
      favorites: 240,
      shares: 120,
      publishTime: new Date(baseMs - 4 * 3600e3).toISOString(),
    }, t2);

    // Seed Maitian self post metrics to prove unified benchmark + self radar
    writeJsonFile('maitian_analytics.json', {
      updatedAt: new Date(t2).toISOString(),
      followers: {},
      postMetrics: [
        { platform: 'x', title: '普通短推', url: 'https://x.com/p/status/1', likes: 20, favorites: 2, comments: 1, shares: 0, views: 500, publishedAt: new Date(baseMs).toISOString() },
        { platform: 'x', title: '爆款长推复盘', url: 'https://x.com/p/status/2', likes: 120, favorites: 30, comments: 10, shares: 15, views: 9000, publishedAt: new Date(baseMs).toISOString() },
        { platform: 'x', title: '常规观察', url: 'https://x.com/p/status/3', likes: 22, favorites: 3, comments: 1, shares: 0, views: 600, publishedAt: new Date(baseMs).toISOString() },
      ],
    });

    const radar = getVelocityRadar({ windowHours: 168, minBreakout: 2.5, nowMs: t2 });
    expect(radar.summary.totalTrackedWorks).toBe(8);
    expect(radar.summary.measuredCount).toBeGreaterThanOrEqual(1);
    expect(radar.summary.selfBreakoutCount).toBe(1);

    const topVel = radar.velocityTop[0];
    expect(topVel.workId).toBe(breakout.work.id);
    expect(topVel.velocityMode).toBe('measured');
    expect(topVel.velocityLikesPerHour).toBe(100);
    expect(topVel.breakoutMultiplier).toBeGreaterThanOrEqual(7);
    expect(topVel.commerceSignal).toBe(true);

    const bmProfile = radar.profiles.find(p => p.accountId === acc.id)!;
    expect(bmProfile.worksCount).toBe(5);
    expect(bmProfile.breakoutCount).toBe(1);
    expect(bmProfile.breakoutRatePct).toBe(20);
    expect(bmProfile.commerceRatePct).toBe(20);
  });

  it('Property: shouldStopIncrementalSync ignores top-3 pinned slots and stops once stopAfter consecutive known IDs appear', () => {
    const known = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
    // First 3 pinned items are all known -> must NOT stop yet
    const s1 = shouldStopIncrementalSync(['a', 'b', 'c'], known, { count: 0, streak: 0 }, { stopAfter: 4 });
    expect(s1.stop).toBe(false);
    expect(s1.count).toBe(3);

    // Next 4 known items -> streak hits 4 -> MUST stop in incremental mode
    const s2 = shouldStopIncrementalSync(['d', 'e', 'f', 'g'], known, s1, { stopAfter: 4 });
    expect(s2.stop).toBe(true);

    // Full mode NEVER stops early
    const sFull = shouldStopIncrementalSync(['d', 'e', 'f', 'g'], known, s1, { mode: 'full', stopAfter: 4 });
    expect(sFull.stop).toBe(false);
  });
});
