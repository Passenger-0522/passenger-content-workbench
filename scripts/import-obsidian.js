#!/usr/bin/env node

/**
 * scripts/import-obsidian.js
 * 
 * 100% 本地离线导入工具：从用户的 Obsidian Vault (/Applications/个人数据库) 导入文章到内容工作台
 * 不依赖任何外网 AI API，绝不会产生“地区不允许”或网络代理问题！
 * 
 * 用法:
 *   node scripts/import-obsidian.js "文章标题或路径"
 *   npm run import:obsidian "文章标题或路径"
 */

import fs from 'fs';
import path from 'path';
import http from 'http';

const VAULT_DIR = '/Applications/个人数据库';
const WORKBENCH_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

// 递归查找匹配的文件
function findMarkdownFiles(dir, query) {
  let results = [];
  try {
    const list = fs.readdirSync(dir, { withFileTypes: true });
    for (const item of list) {
      if (item.name.startsWith('.') || item.name === 'node_modules') continue;
      const fullPath = path.join(dir, item.name);
      if (item.isDirectory()) {
        results = results.concat(findMarkdownFiles(fullPath, query));
      } else if (item.isFile() && item.name.endsWith('.md')) {
        const lowerName = item.name.toLowerCase();
        const lowerQuery = query.toLowerCase();
        if (lowerName.includes(lowerQuery) || fullPath.toLowerCase().includes(lowerQuery)) {
          results.push(fullPath);
        }
      }
    }
  } catch (e) {
    // ignore access errors
  }
  return results;
}

// 解析 Frontmatter
function parseFrontmatter(content) {
  let title = '';
  let body = content;
  let tags = [];

  const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (fmMatch) {
    const rawFm = fmMatch[1];
    body = fmMatch[2].trim();

    const titleMatch = rawFm.match(/title:\s*["']?(.*?)["']?$/m);
    if (titleMatch) title = titleMatch[1].trim();

    const tagsMatch = rawFm.match(/tags:\s*\[?(.*?)\]?$/m);
    if (tagsMatch) {
      tags = tagsMatch[1].split(',').map(t => t.replace(/["'\[\]]/g, '').trim()).filter(Boolean);
    }
  }

  // 如果 Frontmatter 里没有 title，从正文一级标题提取
  if (!title) {
    const h1Match = body.match(/^#\s+(.+)$/m);
    if (h1Match) {
      title = h1Match[1].trim();
    }
  }

  return { title, body, tags };
}

async function main() {
  const query = process.argv.slice(2).join(' ').trim();
  if (!query) {
    console.log('❌ 请提供要导入的 Obsidian 文件名或关键词');
    console.log('示例: node scripts/import-obsidian.js "我给自己家做FDE"');
    process.exit(1);
  }

  if (!fs.existsSync(VAULT_DIR)) {
    console.error(`❌ 未找到 Obsidian 数据库目录: ${VAULT_DIR}`);
    process.exit(1);
  }

  // 1. 查找文件
  let targetFile = null;
  if (fs.existsSync(query) && fs.statSync(query).isFile()) {
    targetFile = path.resolve(query);
  } else {
    const matches = findMarkdownFiles(VAULT_DIR, query);
    if (matches.length === 0) {
      console.error(`❌ 在 Obsidian (${VAULT_DIR}) 中未找到匹配 "${query}" 的 Markdown 文章`);
      process.exit(1);
    }
    if (matches.length > 1) {
      console.log(`🔍 找到 ${matches.length} 个匹配文件，默认选择最接近的一篇:`);
      matches.forEach((m, idx) => console.log(`   ${idx + 1}. ${path.relative(VAULT_DIR, m)}`));
    }
    targetFile = matches[0];
  }

  console.log(`\n📄 正在读取: ${targetFile}`);
  const rawContent = fs.readFileSync(targetFile, 'utf8');
  const { title: parsedTitle, body, tags } = parseFrontmatter(rawContent);
  const finalTitle = parsedTitle || path.basename(targetFile, '.md');

  console.log(`📌 提炼标题: ${finalTitle}`);
  console.log(`📝 正文字数: ${body.length} 字`);

  // 2. 获取本地鉴权 Token 并导入到工作台
  const port = process.env.PORT || 3001;

  async function getLocalToken() {
    return new Promise((resolve) => {
      const tokenReq = http.request({
        hostname: '127.0.0.1',
        port: port,
        path: '/api/auth/token',
        method: 'GET',
        timeout: 1500
      }, (res) => {
        let raw = '';
        res.on('data', chunk => raw += chunk);
        res.on('end', () => {
          try {
            const j = JSON.parse(raw);
            resolve(j.token || '');
          } catch (_) {
            resolve('');
          }
        });
      });
      tokenReq.on('error', () => resolve(''));
      tokenReq.end();
    });
  }

  const token = await getLocalToken();

  const postData = JSON.stringify({
    rawInput: body,
    title: finalTitle,
    sourceUrl: `obsidian://${path.relative(VAULT_DIR, targetFile)}`,
    platform: 'custom'
  });

  const options = {
    hostname: '127.0.0.1',
    port: port,
    path: '/api/capture',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(postData),
      'Origin': `http://127.0.0.1:${port}`,
      'x-workbench-token': token
    },
    timeout: 3000
  };

  const req = http.request(options, (res) => {
    let data = '';
    res.on('data', (chunk) => { data += chunk; });
    res.on('end', () => {
      try {
        const json = JSON.parse(data);
        if (json.success) {
          console.log('\n✅ 成功导入工作台！');
          console.log(`   项目 ID: ${json.project.id}`);
          console.log(`   选题 ID: ${json.topic.id}`);
          console.log(`   回执状态: ${json.receipt?.status}`);
          console.log(`\n🎉 现在可以在浏览器打开 http://localhost:5173 查看与改写！`);
        } else {
          console.error('❌ 导入接口返回异常:', data);
        }
      } catch (e) {
        console.error('❌ 解析响应失败:', data);
      }
    });
  });

  req.on('error', (e) => {
    // 服务未启动时的离线降级
    console.log('⚠️ 工作台后端服务未在线，自动写入离线就绪包...');
    const importId = `cap_obsidian_${Date.now()}`;
    const incomingDir = path.join(WORKBENCH_ROOT, 'data', 'incoming', importId);
    fs.mkdirSync(path.join(incomingDir, 'copy'), { recursive: true });

    fs.writeFileSync(path.join(incomingDir, 'copy', 'master.md'), body, 'utf8');
    fs.writeFileSync(path.join(incomingDir, 'sources.md'), `# 来源: Obsidian 笔记\n- 原始文件: ${targetFile}\n- 标题: ${finalTitle}\n\n${body}`, 'utf8');

    const manifest = {
      schemaVersion: '1.2',
      operation: 'capture',
      importId: importId,
      executionParty: 'obsidian_import',
      title: finalTitle,
      sourceUrl: `obsidian://${path.relative(VAULT_DIR, targetFile)}`,
      platform: 'custom',
      rawInput: body,
      files: { copy: 'copy/master.md' },
      reviewNotes: '从本地 Obsidian 导入文章'
    };
    fs.writeFileSync(path.join(incomingDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
    fs.writeFileSync(path.join(incomingDir, 'READY'), 'READY', 'utf8');

    console.log(`📦 已写入离线待导入包: ${incomingDir}`);
    console.log('回执状态: 待导入 (工作台启动后将自动扫入并生成选题与项目)');
  });

  req.write(postData);
  req.end();
}

main().catch(console.error);
