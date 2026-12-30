import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { channels, platformDraft } from '../../src/maitian.js';
import { bundleConfig, bundleDirectory, bundlePath, bundleVersion } from './redaction/bundle.js';
import { release } from './redaction/policy.js';
import { PrivacyError } from './redaction-gateway.js';
import { validateMaitianBundleObject } from './maitianBundle.js';
import { getMaitianAutoFillJob } from './maitianAutoFill.js';
import { exportingProject } from './maitianPrepare.js';

// Edit the machine-readable draft in a v1 bundle, including one with no
// corresponding project. Never accept paths, scheduling or media from the form.
export function saveMaitianCopy(input: any) {
  const { id, title, body, tags, bundleDir, version } = input || {};
  if (!channels.includes(id) || typeof bundleDir !== 'string' || !bundleDir || typeof title !== 'string' ||
      typeof body !== 'string' || !Array.isArray(tags) || tags.some(t => typeof t !== 'string')) {
    throw new PrivacyError('请检查所选平台和文案。', 400);
  }
  const dir = bundleDirectory(bundleDir);
  const file = bundlePath(dir, 'publish.json');
  const job = getMaitianAutoFillJob();
  const b = bundleConfig(dir);
  const check = () => {
    if ((job?.running && job.bundleDir === dir) || exportingProject(path.basename(dir)) ||
        !version || bundleVersion(dir) !== version) {
      throw new PrivacyError('工程包正在使用或已经更新，请保留你的修改并刷新后核对。', 409);
    }
  };
  check();
  const source = platformDraft(b, id);
  if(id==='gzh'&&source?.format==='illustrated-v1')
    throw new PrivacyError('图文需要重新校对正文、封面和配图，不能只替换文字。',409);
  if (!source || source.skip || (id === 'x' && ['article', 'article+quote'].includes(source.mode))) {
    throw new PrivacyError('这个平台没有可修改的普通文案。', 422);
  }
  const copy = release('bundle', { title: title.trim(), body: body.trim(),
    tags: [...new Set<string>(tags.map(t => t.trim().replace(/^#+/, '').trim()).filter(Boolean))] });
  const p = { ...source };
  if (id !== 'x') p[id === 'channels' ? 'shortTitle' : 'title'] = copy.title;
  if (id === 'x') p.text = copy.body;
  else if (id === 'bilibili' || id === 'youtube') Object.assign(p, { desc: copy.body, tags: copy.tags });
  else {
    p.body = copy.body;
    if (id !== 'gzh') p.topics = copy.tags;
  }
  if (id === 'gzh') {
    delete p.derivedFrom;
    if (b.platforms.gzh && !b.articleDraft) b.platforms.gzh = p;
    else b.articleDraft = p;
  } else b.platforms[id] = p;
  const result = validateMaitianBundleObject({ version: 1, platforms: { [id]: p }, covers: b.covers, requiredTags: b.requiredTags });
  if (!result.valid) throw new PrivacyError(result.errors[0], 422);
  const json = JSON.stringify(b, null, 2) + '\n';
  if (Buffer.byteLength(json) > 4 * 1024 * 1024) throw new PrivacyError('工程包文案太长，请缩减后保存。', 413);
  const stage = bundlePath(dir, '.copy-' + randomUUID());
  try {
    fs.writeFileSync(stage, json, { flag: 'wx', mode: 0o600 });
    check();
    fs.renameSync(stage, file);
    return { publishJson: b, updatedAt: bundleVersion(dir), validation: validateMaitianBundleObject(b) };
  } finally { fs.rmSync(stage, { force: true }); }
}
