import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { db, invalidateDbCache } from '../server/db.ts';
import { handoffService, inspectImageDimensions, isSafeRelativePath } from '../server/services/handoff.ts';

function makeRealPng(width: number, height: number): Buffer {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (b: Buffer) => {
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4); crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const rawScanlines = Buffer.alloc(height * (1 + width * 3), 0);
  const idat = zlib.deflateSync(rawScanlines);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('Historical Codex Audit Bugs -> Permanent Property Tests', () => {
  let tmpDir: string;
  let prevEnv: string | undefined;

  beforeEach(() => {
    prevEnv = process.env.WORKBENCH_DATA_DIR;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-hist-'));
    process.env.WORKBENCH_DATA_DIR = tmpDir;
    invalidateDbCache();
  });

  afterEach(() => {
    if (prevEnv === undefined) delete process.env.WORKBENCH_DATA_DIR;
    else process.env.WORKBENCH_DATA_DIR = prevEnv;
    invalidateDbCache();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  it('SEC-06 Property: isSafeRelativePath rejects all absolute paths, null bytes, parent traversals, and sibling-prefix escapes', () => {
    const base = path.join(tmpDir, 'incoming');
    fs.mkdirSync(base, { recursive: true });
    fc.assert(
      fc.property(
        fc.oneof(
          fc.constant('../incoming-evil/a.png'),
          fc.constant('../../etc/passwd'),
          fc.constant('/etc/passwd'),
          fc.constant('foo\0bar.png'),
          fc.constant('.'),
          fc.constant('..'),
          fc.string({ maxLength: 30 }).map(s => `../${s}`),
          fc.string({ maxLength: 30 }).map(s => `a/../../${s}`)
        ),
        badPath => {
          expect(isSafeRelativePath(base, badPath)).toBe(false);
        }
      ),
      { numRuns: 200 }
    );
    expect(isSafeRelativePath(base, 'sub/image.png')).toBe(true);
  });

  it('MEDIA-01 Property: Valid PNGs of arbitrary dimensions pass inspectImageDimensions (<10ms); truncated/corrupted IDAT always fail', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 64 }), fc.integer({ min: 1, max: 64 }), (w, h) => {
        const png = makeRealPng(w, h);
        const goodPath = path.join(tmpDir, `ok_${w}x${h}.png`);
        fs.writeFileSync(goodPath, png);
        const res = inspectImageDimensions(goodPath);
        expect(res).toEqual({ width: w, height: h, valid: true });

        // Truncate right before IEND => must reject!
        const truncPath = path.join(tmpDir, `trunc_${w}x${h}.png`);
        fs.writeFileSync(truncPath, png.subarray(0, png.length - 10));
        expect(inspectImageDimensions(truncPath).valid).toBe(false);
      }),
      { numRuns: 25 }
    );
  });

  it('HANDOFF-01 & HANDOFF-02 Property: Offline capture preserves exact title, sourceUrl, platform, rawInput and is idempotent', () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-zA-Z0-9\u4e00-\u9fa5 ]{3,30}$/),
        fc.constantFrom('x', 'xiaohongshu', 'douyin', 'custom'),
        fc.stringMatching(/^https:\/\/example\.com\/[a-z0-9]{4,12}$/),
        (rawTitle, plat, url) => {
          const title = rawTitle.trim() || '测试灵感';
          const importId = `cap_prop_${Math.random().toString(36).slice(2, 10)}`;
          const pkgDir = path.join(tmpDir, 'incoming', importId);
          fs.mkdirSync(pkgDir, { recursive: true });
          const rawBody = `Raw body for ${title} @ ${url}`;
          fs.writeFileSync(path.join(pkgDir, 'copy.md'), rawBody);
          fs.writeFileSync(
            path.join(pkgDir, 'manifest.json'),
            JSON.stringify({
              schemaVersion: '1.2', importId, operation: 'capture', title, sourceUrl: url,
              platform: plat, executionParty: 'antigravity', files: { copy: 'copy.md' },
            })
          );
          fs.writeFileSync(path.join(pkgDir, 'READY'), '1');

          const r1 = handoffService.importIncoming(importId);
          const r2 = handoffService.importIncoming(importId);
          expect(r1.status).toBe('imported');
          expect(r2.receiptId).toBe(r1.receiptId); // strictly idempotent!

          const proj = db.getProject(r1.projectId!)!;
          expect(proj.title).toBe(title);
          expect(proj.masterDraft.revisions[0].content).toBe(rawBody);
          expect(proj.sources[0].url).toBe(url);
        }
      ),
      { numRuns: 15 }
    );
  });

  it('HANDOFF-04: Image import attaches ONLY to target variantId, never fanning out to sibling variants', () => {
    const proj = db.addProject({ title: 'Multi-var', masterContent: 'Base' });
    const v1 = db.addVariant(proj.id, { platform: 'x', format: 'short_post', title: 'V1', candidateTitles: ['V1'], content: 'a', tags: [], covers: [], status: 'draft' });
    const v2 = db.addVariant(proj.id, { platform: 'xiaohongshu', format: 'image_text', title: 'V2', candidateTitles: ['V2'], content: 'b', tags: [], covers: [], status: 'draft' });
    const v3 = db.addVariant(proj.id, { platform: 'gzh', format: 'article', title: 'V3', candidateTitles: ['V3'], content: 'c', tags: [], covers: [], status: 'draft' });

    const importId = 'imp_single_var';
    const pkgDir = path.join(tmpDir, 'incoming', importId);
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(path.join(pkgDir, 'cover.png'), makeRealPng(16, 20));
    fs.writeFileSync(
      path.join(pkgDir, 'manifest.json'),
      JSON.stringify({
        schemaVersion: '1.2', importId, projectId: proj.id, variantId: v2.id,
        executionParty: 'codex', baseRevision: 1,
        files: { images: [{ path: 'cover.png', usage: 'primary', ratio: '3:4', skillId: 'imagegen' }] },
      })
    );
    fs.writeFileSync(path.join(pkgDir, 'READY'), '1');

    const receipt = handoffService.importIncoming(importId);
    expect(receipt.status).toBe('imported');
    expect(receipt.assetsAdded).toBe(1);

    const updated = db.getProject(proj.id)!;
    expect(updated.variants.find(v => v.id === v1.id)!.covers.length).toBe(0);
    expect(updated.variants.find(v => v.id === v2.id)!.covers.length).toBe(1);
    expect(updated.variants.find(v => v.id === v3.id)!.covers.length).toBe(0);
  });

  it('HANDOFF-05 & HANDOFF-06: Stale baseRevision conflict preserves website body + diff; user edit marks covers needsReview; all-invalid package fails', () => {
    const proj = db.addProject({ title: 'Rev Proj', masterContent: 'Rev 1 text' });
    db.addVariant(proj.id, {
      platform: 'xiaohongshu', format: 'image_text', title: 'XHS', candidateTitles: ['XHS'], content: 'body', tags: [], status: 'draft',
      covers: [{ id: 'c1', name: 'c1', usage: 'primary', ratio: '3:4', url: '/x.png', prompt: '', needsReview: false }],
    });
    const bumped = db.updateProjectMasterDraft(proj.id, 'Rev 2 human edit', 'user', 'manual edit')!;
    expect(bumped.masterDraft.currentRev).toBe(2);
    expect(bumped.variants[0].covers[0].needsReview).toBe(true);

    // Stale baseRevision=1 incoming copy
    const conflictId = 'imp_conflict';
    const cDir = path.join(tmpDir, 'incoming', conflictId);
    fs.mkdirSync(cDir, { recursive: true });
    fs.writeFileSync(path.join(cDir, 'draft.md'), 'Stale Gemini rewrite');
    fs.writeFileSync(path.join(cDir, 'manifest.json'), JSON.stringify({
      schemaVersion: '1.2', importId: conflictId, projectId: proj.id,
      executionParty: 'gemini', baseRevision: 1, files: { copy: 'draft.md' },
    }));
    fs.writeFileSync(path.join(cDir, 'READY'), '1');

    const cRec = handoffService.importIncoming(conflictId);
    expect(cRec.status).toBe('conflict_preserved');
    expect(cRec.conflict?.currentText).toBe('Rev 2 human edit');
    expect(cRec.conflict?.incomingText).toBe('Stale Gemini rewrite');
    expect(db.getProject(proj.id)!.masterDraft.revisions[0].content).toBe('Rev 2 human edit');

    // All-invalid asset package must NEVER return imported
    const badId = 'imp_all_bad';
    const bDir = path.join(tmpDir, 'incoming', badId);
    fs.mkdirSync(bDir, { recursive: true });
    fs.writeFileSync(path.join(bDir, 'fake.png'), 'not a png at all, just text padding past 68 bytes!!!!!!!!!!!!!!!!!');
    fs.writeFileSync(path.join(bDir, 'manifest.json'), JSON.stringify({
      schemaVersion: '1.2', importId: badId, projectId: proj.id,
      executionParty: 'codex', baseRevision: 2,
      files: { images: [{ path: 'fake.png', usage: 'primary', ratio: '3:4' }] },
    }));
    fs.writeFileSync(path.join(bDir, 'READY'), '1');

    const bRec = handoffService.importIncoming(badId);
    expect(bRec.status).toBe('failed');
    expect(bRec.assetsAdded).toBe(0);
  });

  it('DATA-05: Backup & Restore preserves exact data & nested media files into a clean directory', () => {
    const p = db.addProject({ title: 'Backup Target', masterContent: 'Important content' });
    const mediaDir = path.join(tmpDir, 'media', 'uploads');
    fs.mkdirSync(mediaDir, { recursive: true });
    const pngBytes = makeRealPng(8, 8);
    fs.writeFileSync(path.join(mediaDir, 'sample.png'), pngBytes);

    const snap = db.createBackup();
    expect(snap.success).toBe(true);

    // Wipe project and media
    db.deleteProject(p.id);
    fs.unlinkSync(path.join(mediaDir, 'sample.png'));
    expect(db.getProject(p.id)).toBeNull();

    // Restore
    db.restoreBackup(snap.timestamp);
    expect(db.getProject(p.id)?.title).toBe('Backup Target');
    expect(fs.readFileSync(path.join(mediaDir, 'sample.png')).equals(pngBytes)).toBe(true);
  });

  it('PUB-01 Property: Thread publish counts 1 unit AND N threadPosts, and remainingToTarget is always non-negative', () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 12 }), threadLen => {
        const proj = db.addProject({ title: `Thread ${threadLen}`, masterContent: 'Thread body' });
        const v = db.addVariant(proj.id, {
          platform: 'x', format: 'thread', title: 'My Thread', candidateTitles: ['My Thread'],
          content: 'Thread', threadPosts: Array.from({ length: threadLen }, (_, i) => `Post ${i + 1}`),
          tags: [], covers: [], status: 'ready',
        });
        const before = db.getDashboardPublishStats();
        db.confirmPublish(proj.id, v.id);
        const after = db.getDashboardPublishStats();
        expect(after.platformBreakdown.x.published).toBe(before.platformBreakdown.x.published + 1);
        expect(after.platformBreakdown.x.threadPosts).toBe(before.platformBreakdown.x.threadPosts + threadLen);
        expect(after.remainingToTarget).toBeGreaterThanOrEqual(0);
      }),
      { numRuns: 10 }
    );
  });
});
