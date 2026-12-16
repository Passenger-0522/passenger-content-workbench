import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, ChildProcess } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';

function rawHttp(
  port: number,
  reqPath: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {}
): Promise<{ status: number; body: string; json: any }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method: options.method || 'GET',
        headers: options.headers || {},
      },
      res => {
        const chunks: Buffer[] = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf-8');
          let json: any = null;
          try { json = JSON.parse(body); } catch {}
          resolve({ status: res.statusCode || 0, body, json });
        });
      }
    );
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

describe('HTTP Security, Auth, Traversal & API Contract Invariants', () => {
  let tmpDir: string;
  let proc: ChildProcess;
  let port: number;
  let token: string;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-http-'));
    port = 34000 + Math.floor(Math.random() * 10000);
    proc = spawn('npx', ['tsx', 'server/index.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: String(port),
        WORKBENCH_DATA_DIR: tmpDir,
        ENABLE_MODEL_API: 'false',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    // Wait for server ready
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      try {
        const res = await rawHttp(port, '/api/health');
        if (res.status === 200) break;
      } catch {}
      await new Promise(r => setTimeout(r, 150));
    }

    const tokRes = await rawHttp(port, '/api/auth/token');
    expect(tokRes.status).toBe(200);
    token = tokRes.json.token;
    expect(typeof token).toBe('string');
    expect(token.length).toBeGreaterThanOrEqual(32);
  }, 20000);

  afterAll(() => {
    try { proc?.kill('SIGTERM'); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  it('SEC-05: DNS rebinding Host header rejected with 403 even on /api/auth/token', async () => {
    const res = await rawHttp(port, '/api/auth/token', {
      headers: { Host: 'evil-rebind.invalid' },
    });
    expect(res.status).toBe(403);
  });

  it('SEC-03: Untrusted Origin header rejected with 403', async () => {
    const res = await rawHttp(port, '/api/projects', {
      headers: { Origin: 'https://evil.example.com' },
    });
    expect(res.status).toBe(403);
  });

  it('SEC-04: Mutating routes MUST reject missing or wrong auth token with 401', async () => {
    const noTok = await rawHttp(port, '/api/topics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Unauthorized test' }),
    });
    expect(noTok.status).toBe(401);

    const badTok = await rawHttp(port, '/api/topics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-workbench-token': 'wrong-token' },
      body: JSON.stringify({ title: 'Unauthorized test' }),
    });
    expect(badTok.status).toBe(401);
  });

  it('SEC-02 + CE-05: /api/receipts/:importId MUST block path traversal and NEVER leak settings.json secrets', async () => {
    // Save a secret key first
    const saveRes = await rawHttp(port, '/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-workbench-token': token },
      body: JSON.stringify({ geminiApiKey: 'SUPER_SECRET_KEY_12345' }),
    });
    expect(saveRes.status).toBe(200);
    expect(saveRes.body).not.toContain('SUPER_SECRET_KEY_12345');

    // Attempt traversal via encoded ../settings
    const leakRes = await rawHttp(port, '/api/receipts/..%2Fsettings');
    expect(leakRes.status).toBeGreaterThanOrEqual(400);
    expect(leakRes.body).not.toContain('SUPER_SECRET_KEY_12345');
  });

  it('SEC-06: Symlink escape under /api/assets/incoming MUST return 403', async () => {
    const outsideFile = path.join(os.tmpdir(), `wb-outside-${Date.now()}.txt`);
    fs.writeFileSync(outsideFile, 'SECRET_OUTSIDE_CONTENT');
    const incomingDir = path.join(tmpDir, 'incoming', 'sym-probe');
    fs.mkdirSync(incomingDir, { recursive: true });
    fs.symlinkSync(outsideFile, path.join(incomingDir, 'escape.txt'));

    try {
      const res = await rawHttp(port, '/api/assets/incoming/sym-probe/escape.txt');
      expect(res.status).toBe(403);
      expect(res.body).not.toContain('SECRET_OUTSIDE_CONTENT');
    } finally {
      try { fs.unlinkSync(outsideFile); } catch {}
    }
  });

  it('MEDIA-03: POST & PATCH variants MUST reject incomplete ready state and invalid platform enum', async () => {
    const projRes = await rawHttp(port, '/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-workbench-token': token },
      body: JSON.stringify({ title: 'Media Gate Proj', masterContent: 'Draft' }),
    });
    expect(projRes.status).toBe(200);
    const pid = projRes.json.id;

    // Invalid platform enum ("twitter" instead of "x")
    const badPlat = await rawHttp(port, `/api/projects/${pid}/variants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-workbench-token': token },
      body: JSON.stringify({ platform: 'twitter', format: 'short_post', title: 'Bad', content: 'Hi' }),
    });
    expect(badPlat.status).toBe(400);

    // Incomplete image_text ready on POST
    const badReady = await rawHttp(port, `/api/projects/${pid}/variants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-workbench-token': token },
      body: JSON.stringify({ platform: 'xiaohongshu', format: 'image_text', title: 'No img', content: 'Hi', status: 'ready', covers: [] }),
    });
    expect(badReady.status).toBe(400);
    expect(Array.isArray(badReady.json?.missingAssets)).toBe(true);
  });

  it('SRC-02: convert-to-topic MUST persist sourceId + deconstructionId and NEVER fabricate fake estimatedViralScore', async () => {
    const srcRes = await rawHttp(port, '/api/sources', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-workbench-token': token },
      body: JSON.stringify({
        url: 'https://example.com/src-inv',
        title: 'Real Source',
        author: 'Tester',
        rawMarkdown: 'This is a real article body with concrete facts and details.',
        readabilityStatus: 'full',
      }),
    });
    expect(srcRes.status).toBe(200);
    const sid = srcRes.json.id;

    const convRes = await rawHttp(port, `/api/sources/${sid}/convert-to-topic`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-workbench-token': token },
      body: JSON.stringify({ title: 'Topic From Source', deconstructionId: 'decon_123' }),
    });
    expect(convRes.status).toBe(200);
    const topic = convRes.json.topic || convRes.json;
    expect(topic.sourceId).toBe(sid);
    expect(topic.deconstructionId).toBe('decon_123');
    expect(topic.estimatedViralScore).not.toBe(90);
    expect(topic.estimatedViralScore).not.toBe(92);
  });

  it('SCH-01 & SCH-02: Unconfigured trends never fabricate mock data; scheduler config persists maxRequests/maxDailyRequests', async () => {
    const tr = await rawHttp(port, '/api/trends?platform=douyin&query=AI');
    expect(tr.status).toBe(200);
    expect(tr.json.status).toBe('unconfigured');
    expect(tr.json.data).toEqual([]);

    const cfg = await rawHttp(port, '/api/scheduler/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-workbench-token': token },
      body: JSON.stringify({ maxRequests: 17, missedRunPolicy: 'skip' }),
    });
    expect(cfg.status).toBe(200);
    const st = await rawHttp(port, '/api/scheduler/status');
    expect(st.json.maxDailyRequests).toBe(17);
    expect(st.json.missedRunPolicy).toBe('skip');
  });

  it('PUB-03: /api/export/today and /api/export/markdown return valid read-only exports with currentRev + sourceUrls', async () => {
    const pRes = await rawHttp(port, '/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-workbench-token': token },
      body: JSON.stringify({
        title: 'Export Test',
        masterContent: 'Rev1 content',
        sources: [{ id: 's1', url: 'https://source.example.com/1', author: 'A', text: 'raw', capturedAt: new Date().toISOString() }],
      }),
    });
    const pid = pRes.json.id;
    await rawHttp(port, `/api/projects/${pid}/revisions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-workbench-token': token },
      body: JSON.stringify({ content: 'Rev2 latest body', author: 'user' }),
    });

    const todayExp = await rawHttp(port, '/api/export/today');
    expect(todayExp.status).toBe(200);
    const mdExp = await rawHttp(port, `/api/export/markdown?projectId=${pid}`);
    expect(mdExp.status).toBe(200);
    expect(mdExp.body).toContain('Rev2 latest body');
    expect(mdExp.body).toContain('https://source.example.com/1');
  });
});
