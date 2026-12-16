#!/usr/bin/env node

/**
 * DeepSeek Fetch API CLI
 * 官方接口: POST https://api.deepseek.com/v1/tools/fetch
 * 作用: 抓取指定网页并返回干净的 Markdown 格式文本
 * 费用: 5元/1000次成功调用 (约0.005元/次)
 */

import fs from 'node:fs';
import path from 'node:path';

function getApiKey(args) {
  const keyIdx = args.indexOf('--key');
  if (keyIdx !== -1 && args[keyIdx + 1]) {
    return args[keyIdx + 1];
  }
  if (process.env.DEEPSEEK_API_KEY) {
    return process.env.DEEPSEEK_API_KEY;
  }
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
DeepSeek Fetch 网页抓取工具 (Markdown 转换)

用法:
  node fetch.mjs <网页链接URL> [选项]

选项:
  --key <API_KEY>     显式传入 DeepSeek API Key (优先于环境变量)
  --json              输出原始 JSON 格式
  -h, --help          查看帮助说明

示例:
  node fetch.mjs "https://mp.weixin.qq.com/s/xxxx"
`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('-h') || args.includes('--help')) {
    printUsage();
    process.exit(0);
  }

  let url = '';
  let outputJson = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--json') {
      outputJson = true;
    } else if (arg === '--key' && args[i + 1]) {
      i++;
    } else if (!arg.startsWith('-') && !url) {
      url = arg;
    }
  }

  if (!url) {
    console.error('❌ 错误: 请提供网页 URL');
    printUsage();
    process.exit(1);
  }

  const apiKey = getApiKey(args);
  if (!apiKey) {
    console.error('❌ 错误: 未找到 DEEPSEEK_API_KEY。请设置环境变量 export DEEPSEEK_API_KEY="sk-..." 或使用 --key 参数');
    process.exit(1);
  }

  try {
    const res = await fetch('https://api.deepseek.com/v1/tools/fetch', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify({ url })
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

    console.log(`\n# ${data.title || '无标题'}\n`);
    console.log(`> 来源: ${url}\n`);
    console.log(data.content || '未获取到正文');

  } catch (err) {
    console.error('❌ 网络或执行异常:', err.message);
    process.exit(1);
  }
}

main();
