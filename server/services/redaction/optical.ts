import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { PrivacyError, safePayload, type Counts } from '../redaction-gateway.js';
import { readRules } from './rules.js';

const unavailable = () => new PrivacyError('本机封面识别不可用，已停止图片输出。请检查图像和 macOS 命令行工具。', 503, 'REDACTION_IMAGE_UNAVAILABLE');
const inspected = new Set<string>();
let binary: string | undefined;

// Compile once per process into a private, random directory, never in the
// project or in data/. An isolated module runs under the service's user.
function nativeReader() {
  if (binary) return binary;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-vision-'));
  const output = path.join(dir, 'inspect-cover');
  const clean = () => { try { fs.rmSync(dir, { force: true, recursive: true }); } catch {} };
  try {
    const source = fileURLToPath(new URL('./inspect-cover.m', import.meta.url));
    execFileSync('/usr/bin/clang', ['-fno-modules', '-fobjc-arc', source, '-framework', 'Foundation',
      '-framework', 'Vision', '-o', output], { stdio: 'pipe', timeout: 20000 });
    process.once('exit', clean);
    return binary = output;
  } catch { clean(); throw unavailable(); }
}

export function visualRisks(lines: string[], codes: number): Counts {
  // A recognized QR may be an opaque bearer credential. Do not resolve it,
  // forward it to a URL scanner, or offer a text-only override for its pixels.
  if (codes) return { credential: codes };
  // In a screenshot the OCR engine sometimes reads zero as capital O. Only
  // fold this ambiguity for a complete ID with digits, never in ordinary text.
  const text = lines.join('\n').normalize('NFKC')
    .replace(/(?<![a-z0-9])b[ \t_-]*[o〇]((?:[ \t_-]*[a-z0-9]){8})(?![a-z0-9])/gi,
      (whole, rest) => /\d/.test(rest) ? 'B0' + rest : whole);
  return safePayload(text).counts;
}

export function inspectRaster(bytes: Buffer): Counts {
  if (!bytes.length || bytes.length > 64 * 1024 * 1024) throw unavailable();
  if (process.platform !== 'darwin') return {};
  // Cache only successful decisions, keyed by both bytes and dictionary. Never
  // retain the recognized strings or use image paths as proof of clearance.
  const hash = createHash('sha256').update(JSON.stringify(readRules())).update(bytes).digest('hex');
  if (inspected.has(hash)) return {};
  let result: { lines: string[]; codes: number };
  try {
    const data = execFileSync(nativeReader(), [], {
      input: bytes, stdio: 'pipe', maxBuffer: 4 * 1024 * 1024, timeout: 15000,
    });
    result = JSON.parse(data.toString('utf8'));
    if (!Array.isArray(result?.lines) || result.lines.some(line => typeof line !== 'string') ||
        !Number.isSafeInteger(result.codes) || result.codes < 0) throw unavailable();
  } catch { throw unavailable(); }
  const counts = visualRisks(result.lines, result.codes);
  if (!Object.keys(counts).length) {
    if (inspected.size >= 64) inspected.delete(inspected.values().next().value!);
    inspected.add(hash);
  }
  return counts;
}
