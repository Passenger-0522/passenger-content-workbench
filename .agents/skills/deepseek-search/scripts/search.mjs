#!/usr/bin/env node

/**
 * DeepSeek Search API CLI
 * 官方接口: POST https://api.deepseek.com/v1/tools/search
 * 费用: 5元/1000次成功调用 (约0.005元/次，即半分钱)
 */

import fs from 'node:fs';
import path from 'node:path';

function getApiKey(args) {
  // 1. 命令行参数 --key <key>
  const keyIdx = args.indexOf('--key');
  if (keyIdx !== -1 && args[keyIdx + 1]) {
    return args[keyIdx + 1];
  }
  // 2. 环境变量
  if (process.env.DEEPSEEK_API_KEY) {
    return process.env.DEEPSEEK_API_KEY;
  }
  // 3. 常见 .env 文件探测
  const envPaths = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.env.HOME || '', '.env'),
    path.resolve(process.env.HOME || '', '.deepseek_key')
  ];
  for (const envPath of envPaths) {
    if (fs.existsSync(envPath)) {
      try {
        const content = fs.readFileSync(envPath, 'utf8');
        const match = content.match(/DEEPSEEK_API_KEY\s*=\s*["']?([^"'\r\n]+)["']?/);
        if (match && match[1]) {
          return match[1].trim();
        }
      } catch (_) {}
    }
  }
  return null;
}

function printUsage() {
  console.log(`
DeepSeek Search API 调用工具 (半分钱一次)

用法:
  node search.mjs "<搜索词>" [选项]

选项:
  --count <数字>      返回条数 (1-50, 默认 10)
  --content           是否包含完整正文内容 (默认 false)
  --key <API_KEY>     显式传入 DeepSeek API Key (优先于环境变量)
  --json              输出原始 JSON 格式
  -h, --help          查看帮助说明

示例:
  node search.mjs "小红书 自媒体 爆款公式" --count 5
  node search.mjs "site:zhihu.com AI Agent 商业化" --content
`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('-h') || args.includes('--help')) {
    printUsage();
    process.exit(0);
  }

  // 提取 query（第一个非 option 的参数）
  let query = '';
  let count = 10;
  let needContent = false;
  let outputJson = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--count' && args[i + 1]) {
      count = Math.max(1, Math.min(50, parseInt(args[i + 1], 10) || 10));
      i++;
    } else if (arg === '--content') {
      needContent = true;
    } else if (arg === '--json') {
      outputJson = true;
    } else if (arg === '--key' && args[i + 1]) {
      i++;
    } else if (!arg.startsWith('-') && !query) {
      query = arg;
    }
  }

  if (!query) {
    console.error('❌ 错误: 请提供搜索关键词');
    printUsage();
    process.exit(1);
  }

  const apiKey = getApiKey(args);
  if (!apiKey) {
    console.error('❌ 错误: 未找到 DEEPSEEK_API_KEY。请设置环境变量 export DEEPSEEK_API_KEY="sk-..." 或使用 --key 参数');
    process.exit(1);
  }

  try {
    const res = await fetch('https://api.deepseek.com/v1/tools/search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        query: query.slice(0, 128),
        count,
        need_content: needContent
      })
    });

    if (!res.ok) {
      const errText = await res.text();
      console.error(`❌ 请求失败 (HTTP ${res.status}): ${errText}`);
      process.exit(1);
    }

    const data = await res.json();

    if (outputJson) {
      console.log(JSON.stringify(data, null, 2));
      return;
    }

    const results = data.results || [];
    if (results.length === 0) {
      console.log(`未找到与 "${query}" 相关的结果`);
      return;
    }

    console.log(`\n🔍 DeepSeek 搜索结果 [${query}] (共 ${results.length} 条):\n`);
    results.forEach((item, idx) => {
      const score = item.rerank_score ? `[重排分: ${item.rerank_score.toFixed(2)}]` : '';
      const site = item.site_name ? `(${item.site_name})` : '';
      console.log(`### ${idx + 1}. ${item.title} ${site} ${score}`);
      console.log(`🔗 链接: ${item.url}`);
      if (item.snippet) {
        console.log(`📝 摘要: ${item.snippet}`);
      }
      if (item.summary && item.summary !== item.snippet) {
        console.log(`📖 深度总结: ${item.summary}`);
      }
      if (item.content) {
        console.log(`\n📄 正文节选:\n${item.content.slice(0, 500)}...\n`);
      }
      console.log('---');
    });

  } catch (err) {
    console.error('❌ 网络或执行异常:', err.message);
    process.exit(1);
  }
}

main();
