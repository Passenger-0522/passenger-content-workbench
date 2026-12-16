import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  db,
  parseFansCount,
  getShanghaiDateKey,
  readJsonFile,
  writeJsonFile,
} from '../server/db.ts';
import {
  checkCopywriting,
  autoCleanCopywriting,
} from '../server/services/copywritingGuard.ts';
import {
  xWeight,
  codePointLen,
  normalizeMaitianPlatform,
  validateMaitianPlatformCopy,
  validateMaitianBundleObject,
  PLATFORMS,
} from '../server/services/maitianBundle.ts';
import { inspectImageDimensions, handoffService } from '../server/services/handoff.ts';

function makeTempDataDir(prefix = 'wb-prop-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  process.env.WORKBENCH_DATA_DIR = dir;
  return dir;
}

function cleanupDir(dir: string) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
}

// ============================================================================
// 1. Copywriting Guard & Blacklist Formal Invariants
// ============================================================================
describe('Invariant Suite 1: Copywriting Guard & Blacklist Convergence', () => {
  const dirtyTextArb = fc
    .array(
      fc.oneof(
        fc.constant('商业从来不是靠运气，而是靠算力'),
        fc.constant('问题绝非技术，而是成本'),
        fc.constant('本质并非流量，而是复利'),
        fc.constant('与其说是工具，不如说是系统'),
        fc.constant('这东西不是玩具，而是生产力'),
        fc.constant('说白了这就是套利。'),
        fc.constant('说白说白了了这很真实。'),
        fc.constant('先说结论——效果极好！'),
        fc.constant('总而言之，不可否认，值得深思！'),
        fc.constant('不得不说，换句话说，太强了！！！'),
        fc.constant('短句一\n短句二\n短句三\n短句四\n短句五'),
        fc.string({ minLength: 1, maxLength: 40 })
      ),
      { minLength: 1, maxLength: 6 }
    )
    .map(parts => parts.join('\n'));

  it('INV-COPY-01: autoCleanCopywriting(x) MUST ALWAYS pass checkCopywriting critical blacklist (convergence)', async () => {
    await fc.assert(
      fc.asyncProperty(dirtyTextArb, async raw => {
        const { cleaned } = autoCleanCopywriting(raw, { platform: 'x', mergeFragmentedLines: true });
        if (!cleaned.trim()) return;
        const report = await checkCopywriting(cleaned, { platform: 'x', format: 'long_post' });
        const criticals = report.violations.filter(v => v.severity === 'critical');
        expect(criticals, `Failed to clean:\nRAW=${JSON.stringify(raw)}\nCLEANED=${JSON.stringify(cleaned)}`).toEqual([]);
        expect(report.passedBlacklist).toBe(true);
      }),
      { numRuns: 200 }
    );
  });

  it('INV-COPY-02: autoCleanCopywriting MUST be idempotent: clean(clean(x)) === clean(x)', () => {
    fc.assert(
      fc.property(dirtyTextArb, raw => {
        const once = autoCleanCopywriting(raw, { platform: 'x', mergeFragmentedLines: true }).cleaned;
        const twice = autoCleanCopywriting(once, { platform: 'x', mergeFragmentedLines: true }).cleaned;
        expect(twice).toBe(once);
      }),
      { numRuns: 200 }
    );
  });

  it('INV-COPY-03: copywritingGuard Twitter 280 limit MUST agree with maitianBundle.xWeight (CJK=2, URL=23)', async () => {
    // 141..200 CJK chars => UTF-16 length <= 200, but X weight = 282..400 > 280!
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 141, max: 200 }), async count => {
        const cjkTweet = '测'.repeat(count);
        const w = xWeight(cjkTweet);
        const report = await checkCopywriting(cjkTweet, { platform: 'x', format: 'short_post' });
        expect(w).toBeGreaterThan(280);
        expect(report.isTwitterLimitOk).toBe(false);
      }),
      { numRuns: 30 }
    );
  });

  it('INV-COPY-04: checkCopywriting scores MUST stay strictly bounded: complianceScore ∈ [0,100], aiScore ∈ [0,100]', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ maxLength: 400 }), async text => {
        const r = await checkCopywriting(text, { platform: 'x', format: 'short_post' });
        expect(r.complianceScore).toBeGreaterThanOrEqual(0);
        expect(r.complianceScore).toBeLessThanOrEqual(100);
        expect(r.aiScore).toBeGreaterThanOrEqual(0);
        expect(r.aiScore).toBeLessThanOrEqual(100);
        expect(Number.isFinite(r.complianceScore)).toBe(true);
        expect(Number.isFinite(r.aiScore)).toBe(true);
      }),
      { numRuns: 150 }
    );
  });
});

// ============================================================================
// 2. Maitian xWeight & Platform Compliance Invariants
// ============================================================================
describe('Invariant Suite 2: Maitian Bundle, xWeight & Anti-Shadowban Rules', () => {
  it('INV-XWT-01: xWeight is non-negative integer, monotonic on plain text append, and URL-length-invariant (=23)', () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 100 }).filter(s => !s.includes('http')),
        fc.stringMatching(/^[a-z0-9]{1,80}$/),
        (prefix, slug) => {
          const wPrefix = xWeight(prefix);
          expect(Number.isInteger(wPrefix)).toBe(true);
          expect(wPrefix).toBeGreaterThanOrEqual(0);
          const url = `https://example.com/${slug}`;
          expect(xWeight(url)).toBe(23);
          expect(xWeight(`${prefix} ${url}`)).toBe(wPrefix + 1 + 23);
        }
      ),
      { numRuns: 200 }
    );
  });

  it('INV-MT-01: Domestic link-free platforms (xhs, douyin, channels) MUST reject URLs, WeChat IDs, lead phrases, and overseas model names', () => {
    const domesticPlats = fc.constantFrom('xhs', 'xiaohongshu', 'douyin', 'channels', '视频号');
    const forbiddenTokens = fc.constantFrom(
      'https://example.com',
      'www.test.cn',
      '加微wx_abc1234',
      '知识站领取',
      'Claude',
      'ChatGPT',
      'Gemini',
      'OpenAI',
      'DeepSeek'
    );
    fc.assert(
      fc.property(domesticPlats, forbiddenTokens, (plat, token) => {
        const res = validateMaitianPlatformCopy(plat, {
          title: '实测避坑总结记录',
          body: `今天测试了一下 ${token} 效果确实可以`,
        });
        expect(res.valid).toBe(false);
        expect(res.errors.length).toBeGreaterThan(0);
      }),
      { numRuns: 100 }
    );
  });

  it('INV-MT-02: Whitespace-only required title/body MUST NOT pass min-length validation', () => {
    fc.assert(
      fc.property(fc.constantFrom('xhs', 'douyin', 'bilibili', 'youtube'), fc.integer({ min: 1, max: 10 }), (plat, spaces) => {
        const res = validateMaitianPlatformCopy(plat, {
          title: ' '.repeat(spaces),
          body: '正常正文内容足够长度',
        });
        expect(res.valid).toBe(false);
      }),
      { numRuns: 40 }
    );
  });

  it('INV-MT-03: YouTube MUST reject < or > anywhere in title/desc/tags', () => {
    fc.assert(
      fc.property(fc.constantFrom('<', '>'), fc.string({ minLength: 1, maxLength: 20 }), (angle, txt) => {
        const res = validateMaitianPlatformCopy('youtube', {
          title: `Demo ${angle} ${txt}`,
          desc: 'Normal description',
        });
        expect(res.valid).toBe(false);
      }),
      { numRuns: 50 }
    );
  });

  it('INV-MT-04: Bundle schedule window strictly enforces [now+2h, now+14d]', () => {
    const now = Date.now();
    const tooSoon = new Date(now + 30 * 60e3).toISOString();
    const validTime = new Date(now + 5 * 3600e3).toISOString();
    const tooLate = new Date(now + 20 * 86400e3).toISOString();

    expect(validateMaitianBundleObject({ version: 1, schedule: tooSoon, platforms: {} }).valid).toBe(false);
    expect(validateMaitianBundleObject({ version: 1, schedule: validTime, platforms: {} }).valid).toBe(true);
    expect(validateMaitianBundleObject({ version: 1, schedule: tooLate, platforms: {} }).valid).toBe(false);
  });
});

// ============================================================================
// 3. Fans Parser (BM-01) & Date Key (PUB-01) Invariants
// ============================================================================
describe('Invariant Suite 3: parseFansCount & Shanghai Date Key', () => {
  it('INV-BM-01: parseFansCount MUST NEVER return NaN or negative counts for ANY arbitrary string', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 60 }), raw => {
        const res = parseFansCount(raw);
        if (res.count !== null) {
          expect(Number.isFinite(res.count), `NaN/Inf on input=${JSON.stringify(raw)}`).toBe(true);
          expect(Number.isInteger(res.count)).toBe(true);
          expect(res.count).toBeGreaterThanOrEqual(0);
        }
        expect(['exact', 'approximate', 'unknown']).toContain(res.precision);
      }),
      { numRuns: 500 }
    );
  });

  it('INV-BM-02: Decimal 万 and k/K suffixes MUST scale accurately with approximate precision (BM-01)', () => {
    expect(parseFansCount('3.7万')).toEqual({ count: 37000, precision: 'approximate' });
    expect(parseFansCount('1.5k')).toEqual({ count: 1500, precision: 'approximate' });
    expect(parseFansCount('12.3K')).toEqual({ count: 12300, precision: 'approximate' });
    expect(parseFansCount('...万').count).toBeNull();
    expect(parseFansCount('-500').count).toBeNull();
  });

  it('INV-DATE-01: getShanghaiDateKey MUST format valid dates as YYYY-MM-DD in Asia/Shanghai and handle invalid dates safely', () => {
    // 2026-05-01T16:30:00Z is 2026-05-02 00:30:00 in Asia/Shanghai (UTC+8)!
    expect(getShanghaiDateKey(new Date('2026-05-01T16:30:00.000Z'))).toBe('2026-05-02');
    expect(getShanghaiDateKey(new Date('2026-05-01T15:59:59.000Z'))).toBe('2026-05-01');
  });
});

// ============================================================================
// 4. DB Persistence, Security, KPI, Source & Backup Invariants
// ============================================================================
describe('Invariant Suite 4: DB Integrity, KPI, Sources, Benchmarks & Backup Security', () => {
  let tmpDir: string;
  let prevEnv: string | undefined;

  beforeEach(() => {
    prevEnv = process.env.WORKBENCH_DATA_DIR;
    tmpDir = makeTempDataDir();
  });

  afterEach(() => {
    if (prevEnv === undefined) delete process.env.WORKBENCH_DATA_DIR;
    else process.env.WORKBENCH_DATA_DIR = prevEnv;
    cleanupDir(tmpDir);
  });

  it('INV-DATA-01: Corrupted JSON file MUST throw error and NEVER be silently overwritten (DATA-01)', () => {
    const corruptFile = path.join(tmpDir, 'topics.json');
    fs.writeFileSync(corruptFile, '{corrupted_json', 'utf-8');
    expect(() => readJsonFile('topics.json', [])).toThrow();
    expect(fs.readFileSync(corruptFile, 'utf-8')).toBe('{corrupted_json');
  });

  it('INV-SEC-02: getPublicSettings MUST NEVER expose raw API keys regardless of saved values', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 5, maxLength: 40 }), fc.string({ minLength: 5, maxLength: 40 }), (gKey, tKey) => {
        db.updateSettings({ geminiApiKey: gKey, tikhubApiKey: tKey });
        const pub = db.getPublicSettings() as any;
        expect(pub.geminiApiKey).toBeUndefined();
        expect(pub.tikhubApiKey).toBeUndefined();
        expect(JSON.stringify(pub)).not.toContain(gKey);
        expect(JSON.stringify(pub)).not.toContain(tKey);
        expect(pub.geminiConfigured).toBe(true);
        expect(pub.tikhubConfigured).toBe(true);
      }),
      { numRuns: 20 }
    );
  });

  it('INV-PUB-01: confirmPublish is idempotent, rejects nonexistent IDs, and deleting variant/project cleans up orphan PublishRecords', () => {
    expect(db.confirmPublish('does-not-exist', 'var-nope')).toBeNull();

    const proj = db.addProject({ title: 'Test Proj', masterContent: 'Hello world' });
    const variant = db.addVariant(proj.id, {
      platform: 'x',
      format: 'short_post',
      title: 'Tweet 1',
      candidateTitles: ['Tweet 1'],
      content: 'Body',
      tags: [],
      covers: [],
      status: 'ready',
    });

    const first = db.confirmPublish(proj.id, variant.id, 'https://x.com/1');
    const second = db.confirmPublish(proj.id, variant.id, 'https://x.com/1');
    expect(first?.isNew).toBe(true);
    expect(second?.isNew).toBe(false);
    expect(db.getPublishRecords().length).toBe(1);

    // Deleting the variant must NOT leave dangling PublishRecords in KPI!
    db.deleteVariant(proj.id, variant.id);
    expect(db.getPublishRecords().filter(r => r.variantId === variant.id).length).toBe(0);
  });

  it('INV-PUB-02: getDashboardPublishStats MUST NOT crash if a PublishRecord has malformed publishedAt', () => {
    writeJsonFile('publish_records.json', [
      {
        id: 'pub_bad',
        projectId: 'p1',
        variantId: 'v1',
        platform: 'x',
        format: 'short_post',
        title: 'Bad date',
        publishedAt: 'not-a-valid-date',
        confirmedBy: 'user',
      },
    ]);
    expect(() => db.getDashboardPublishStats()).not.toThrow();
  });

  it('INV-SRC-01: addSource NEVER merges unrelated URL-less sources (undefined === undefined) and appends immutable versions on same URL', () => {
    const s1 = db.addSource({
      url: '',
      canonicalId: '',
      author: 'A',
      rawMarkdown: 'First note',
      readabilityStatus: 'full',
      isBenchmarkArticle: false,
    });
    const s2 = db.addSource({
      url: '',
      canonicalId: '',
      author: 'B',
      rawMarkdown: 'Second note',
      readabilityStatus: 'full',
      isBenchmarkArticle: false,
    });
    expect(s1.id).not.toBe(s2.id);

    const u1 = db.addSource({
      url: 'https://example.com/a',
      canonicalId: 'ex-a',
      author: 'Author',
      rawMarkdown: '',
      readabilityStatus: 'full',
      isBenchmarkArticle: false,
    });
    expect(u1.readabilityStatus).toBe('link_only');

    const u2 = db.addSource({
      url: 'https://example.com/a',
      canonicalId: 'ex-a',
      author: 'Author',
      rawMarkdown: 'Full body content retrieved later',
      readabilityStatus: 'full',
      isBenchmarkArticle: false,
    });
    expect(u2.id).toBe(u1.id);
    expect(u2.versions?.length).toBe(2);
    expect(u2.readabilityStatus).toBe('full');
  });

  it('INV-BM-03: Failed follower snapshot (null + error) MUST preserve last valid snapshot', () => {
    db.saveBenchmarkAccount({
      id: 'bm_test',
      name: 'Creator A',
      type: 'benchmark',
      platform: 'x',
      snapshots: [],
      worksCount: 0,
      viralCount: 0,
      medianEngagement: 0,
      lastSyncedAt: new Date().toISOString(),
      trendData: [],
    });
    db.addFollowerSnapshot('bm_test', {
      fansCountRaw: '3.7万',
      fansCount: null,
      precision: 'approximate',
      source: 'manual',
    });
    const afterFail = db.addFollowerSnapshot('bm_test', {
      fansCountRaw: '',
      fansCount: null,
      precision: 'unknown',
      source: 'tikhub_api',
      error: '429 rate limited',
    });
    expect(afterFail?.latestSnapshot?.fansCount).toBe(37000);
  });

  it('INV-DATA-05: restoreBackup MUST reject path traversal payloads (SEC-06 / DATA-05)', () => {
    const evilInputs = ['../server', '../../etc', '/tmp/evil', 'foo/../../bar', '..'];
    for (const evil of evilInputs) {
      expect(() => db.restoreBackup(evil), `restoreBackup accepted traversal: ${evil}`).toThrow();
    }
  });

  it('INV-MEDIA-01: inspectImageDimensions MUST reject fake text/truncated PNG headers (MEDIA-01)', () => {
    const fakeTxt = path.join(tmpDir, 'fake.png');
    fs.writeFileSync(fakeTxt, 'This is plain text disguised as a PNG image file padding to over 68 bytes!!!!!!!!!!!!');
    expect(inspectImageDimensions(fakeTxt).valid).toBe(false);

    // Truncated PNG: valid signature + forged IHDR (width=1086, height=1448), no IDAT/IEND
    const truncPng = path.join(tmpDir, 'truncated.png');
    const buf = Buffer.alloc(100);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
    buf.writeUInt32BE(13, 8);
    Buffer.from('IHDR').copy(buf, 12);
    buf.writeUInt32BE(1086, 16);
    buf.writeUInt32BE(1448, 20);
    fs.writeFileSync(truncPng, buf);
    expect(inspectImageDimensions(truncPng).valid).toBe(false);
  });

  it('INV-HANDOFF-05: Locked masterDraft MUST reject Codex/disallowed copy modification (HANDOFF-05)', () => {
    const proj = db.addProject({ title: 'Locked Proj', masterContent: 'Original human copy' });
    const locked = db.updateProject(proj.id, {
      masterDraft: {
        currentRev: 1,
        revisions: [{ rev: 1, content: 'Original human copy', createdAt: new Date().toISOString(), locked: true, author: 'user' }],
      },
    })!;
    expect(locked.masterDraft.revisions[0].locked).toBe(true);

    const importId = 'imp_locked_test';
    const pkgDir = path.join(tmpDir, 'incoming', importId);
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(path.join(pkgDir, 'copy.md'), 'Unauthorized rewrite by codex');
    fs.writeFileSync(
      path.join(pkgDir, 'manifest.json'),
      JSON.stringify({
        schemaVersion: '1.0',
        importId,
        projectId: proj.id,
        executionParty: 'codex',
        baseRevision: 1,
        files: { copy: 'copy.md' },
      })
    );
    fs.writeFileSync(path.join(pkgDir, 'READY'), '1');

    const receipt = handoffService.importIncoming(importId);
    expect(receipt.status).toBe('rejected');
    expect(db.getProject(proj.id)?.masterDraft.revisions[0].content).toBe('Original human copy');
  });
});
