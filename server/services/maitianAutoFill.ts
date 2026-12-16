import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { spawn, type ChildProcess } from 'child_process';
import { getDataDir } from '../db.js';
import {
  CREATOR_PLATFORM_ORDER,
  launchMaitianChrome,
  normalizeCdpPort,
  normalizeCreatorPlatformId,
  activateCdpTab,
  type CreatorPlatformId,
} from './maitianRunner.js';

export interface AutoFillLogEntry {
  kind: 'ok' | 'info' | 'err';
  msg: string;
  ts: number;
}

export interface AutoFillPlatformState {
  id: string;
  name: string;
  status: string;
  logs: AutoFillLogEntry[];
  tabId: string | null;
}

export interface AutoFillJobSnapshot {
  jobId: string;
  bundleDir: string;
  name: string;
  cdpPort: number;
  running: boolean;
  startedAt: string;
  finishedAt?: string;
  error?: string;
  states: AutoFillPlatformState[];
}

const PLATFORM_NAMES: Record<CreatorPlatformId, string> = {
  bilibili: 'B站',
  xhs: '小红书',
  douyin: '抖音',
  channels: '视频号',
  youtube: 'YouTube',
  x: 'X',
};

let activeChild: ChildProcess | null = null;
let currentJob: {
  jobId: string;
  bundleDir: string;
  name: string;
  cdpPort: number;
  running: boolean;
  startedAt: string;
  finishedAt?: string;
  error?: string;
  statesMap: Map<string, AutoFillPlatformState>;
} | null = null;

function resolveNodeBin(): string {
  for (const cand of [process.execPath, '/usr/local/bin/node', '/opt/homebrew/bin/node', 'node']) {
    if (cand && (cand === 'node' || fs.existsSync(cand))) {
      // Avoid spawning tsx binary directly if process.execPath is node we're good
      if (path.basename(cand).startsWith('node')) return cand;
    }
  }
  return 'node';
}

function resolveBundleDirSafe(bundleDirOrId: string): string {
  const bundlesRoot = path.resolve(getDataDir(), 'maitian-bundles');
  let resolvedDir = path.resolve(bundleDirOrId);
  if (!fs.existsSync(path.join(resolvedDir, 'publish.json')) && !bundleDirOrId.includes(path.sep) && !bundleDirOrId.includes('..')) {
    const candidate = path.resolve(bundlesRoot, path.basename(bundleDirOrId));
    if (fs.existsSync(path.join(candidate, 'publish.json'))) resolvedDir = candidate;
  }
  if (!fs.existsSync(path.join(resolvedDir, 'publish.json'))) {
    throw new Error(`未找到发布工程配置：${path.join(resolvedDir, 'publish.json')}`);
  }
  return resolvedDir;
}

export function getMaitianAutoFillJob(): AutoFillJobSnapshot | null {
  if (!currentJob) return null;
  const ordered: AutoFillPlatformState[] = [];
  for (const id of CREATOR_PLATFORM_ORDER) {
    const st = currentJob.statesMap.get(id);
    if (st) ordered.push(st);
  }
  for (const [id, st] of currentJob.statesMap.entries()) {
    if (!CREATOR_PLATFORM_ORDER.includes(id as CreatorPlatformId)) ordered.push(st);
  }
  return {
    jobId: currentJob.jobId,
    bundleDir: currentJob.bundleDir,
    name: currentJob.name,
    cdpPort: currentJob.cdpPort,
    running: currentJob.running,
    startedAt: currentJob.startedAt,
    finishedAt: currentJob.finishedAt,
    error: currentJob.error,
    states: ordered,
  };
}

export function stopMaitianAutoFill(): { stopped: boolean; job: AutoFillJobSnapshot | null } {
  if (activeChild && !activeChild.killed) {
    try { activeChild.kill('SIGTERM'); } catch {}
  }
  if (currentJob && currentJob.running) {
    currentJob.running = false;
    currentJob.finishedAt = new Date().toISOString();
    for (const st of currentJob.statesMap.values()) {
      if (['等待', '检查登录', '填写中', '上传中', '补封面中'].includes(st.status)) {
        st.status = '已停止';
      }
    }
  }
  return { stopped: true, job: getMaitianAutoFillJob() };
}

export async function focusMaitianAutoFillTab(tabId: string, cdpPort?: number): Promise<boolean> {
  const port = normalizeCdpPort(cdpPort ?? currentJob?.cdpPort);
  return activateCdpTab(port, tabId);
}

export async function startMaitianAutoFill(options: {
  bundleDir: string;
  platforms?: string[];
  cdpPort?: number;
  mergeRetry?: boolean;
}): Promise<AutoFillJobSnapshot> {
  if (currentJob?.running && activeChild && !activeChild.killed) {
    throw new Error('当前已有一轮自动填表正在执行，请等待完成或先点击停止');
  }

  const port = normalizeCdpPort(options.cdpPort);
  const resolvedDir = resolveBundleDirSafe(options.bundleDir);
  const publishJson = JSON.parse(fs.readFileSync(path.join(resolvedDir, 'publish.json'), 'utf-8'));

  const bundlePlatformIds = Object.keys(publishJson?.platforms || {})
    .map(normalizeCreatorPlatformId)
    .filter((id): id is CreatorPlatformId => Boolean(id && !publishJson.platforms[id]?.skip));

  const targetPlatforms = Array.isArray(options.platforms) && options.platforms.length > 0
    ? [...new Set(options.platforms.map(normalizeCreatorPlatformId).filter((id): id is CreatorPlatformId => Boolean(id && bundlePlatformIds.includes(id))))]
    : bundlePlatformIds;

  if (targetPlatforms.length === 0) {
    throw new Error('publish.json 中没有可自动填表的目标平台');
  }

  // Ensure dedicated Chrome is launched and CDP is ready
  const launchRes = await launchMaitianChrome({ cdpPort: port, openLoginTabs: false });
  if (!launchRes.cdpRunning) {
    throw new Error('麦田专用 Chrome 未能就绪（CDP 端口未响应），请检查 Chrome 是否安装正常');
  }

  const reuseExistingMap = Boolean(options.mergeRetry && currentJob && currentJob.bundleDir === resolvedDir);
  const statesMap = reuseExistingMap ? new Map(currentJob!.statesMap) : new Map<string, AutoFillPlatformState>();
  for (const id of targetPlatforms) {
    statesMap.set(id, {
      id,
      name: PLATFORM_NAMES[id] || id,
      status: '准备中',
      logs: [{ kind: 'info', msg: '正在并发拉起上传页并检测登录态...', ts: Date.now() }],
      tabId: null,
    });
  }

  const jobId = `af_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  currentJob = {
    jobId,
    bundleDir: resolvedDir,
    name: publishJson.name || path.basename(resolvedDir),
    cdpPort: port,
    running: true,
    startedAt: new Date().toISOString(),
    statesMap,
  };

  const nodeBin = resolveNodeBin();
  const loaderUrl = pathToFileURL(path.resolve(process.cwd(), 'extensions/maitian-publisher/tools/adapter-loader.mjs')).href;
  const workerPath = path.resolve(process.cwd(), 'server/services/maitianAutoFillWorker.mjs');

  const child = spawn(
    nodeBin,
    ['--import', loaderUrl, workerPath, resolvedDir, JSON.stringify(targetPlatforms)],
    {
      cwd: process.cwd(),
      env: { ...process.env, CDP_PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  activeChild = child;

  let stdoutBuf = '';
  let stderrBuf = '';

  child.stdout?.on('data', (chunk: Buffer) => {
    stdoutBuf += chunk.toString('utf-8');
    const lines = stdoutBuf.split('\n');
    stdoutBuf = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const msg = JSON.parse(trimmed);
        if (msg.type === 'state' && msg.state?.id && currentJob?.jobId === jobId) {
          currentJob.statesMap.set(msg.state.id, msg.state);
        } else if (msg.type === 'fatal' && currentJob?.jobId === jobId) {
          currentJob.error = msg.error || '自动填表异常终止';
        }
      } catch {}
    }
  });

  child.stderr?.on('data', (chunk: Buffer) => {
    stderrBuf = (stderrBuf + chunk.toString('utf-8')).slice(-2000);
  });

  child.on('exit', (code) => {
    if (activeChild === child) activeChild = null;
    if (currentJob && currentJob.jobId === jobId) {
      currentJob.running = false;
      currentJob.finishedAt = new Date().toISOString();
      if (code !== 0 && !currentJob.error && stderrBuf.trim()) {
        currentJob.error = stderrBuf.trim().split('\n').slice(-2).join(' | ');
      }
      for (const st of currentJob.statesMap.values()) {
        if (['准备中', '等待', '检查登录', '填写中', '上传中', '补封面中'].includes(st.status)) {
          st.status = code === 0 ? '待你发布' : '异常';
        }
      }
    }
  });

  child.on('error', (err) => {
    if (activeChild === child) activeChild = null;
    if (currentJob && currentJob.jobId === jobId) {
      currentJob.running = false;
      currentJob.finishedAt = new Date().toISOString();
      currentJob.error = err.message;
    }
  });

  return getMaitianAutoFillJob()!;
}
