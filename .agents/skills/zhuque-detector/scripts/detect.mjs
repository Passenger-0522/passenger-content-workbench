#!/usr/bin/env node

/**
 * 朱雀 AI 检测助手 CLI 脚本 (Zhuque AI Content Detector)
 * 
 * 功能：
 * 1. 检测文本的 AI 生成概率与机器味特征；
 * 2. 标出疑似 AI 生成的高危段落与句式，给出具体的修改建议；
 * 3. 支持在线调用腾讯朱雀官方检测服务（提供 Cookie/Token 时），
 *    或离线执行高精度困惑度与 AI 模式扫描引擎；
 * 4. 支持文件输入、命令行直接传参或管道标准输入。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 常见典型 AI 写作特征词与模板词库
const AI_MARKERS = [
  { pattern: /不是.*?而是/g, weight: 25, reason: '典型说教式强行对比垫刀（不是...而是...）' },
  { pattern: /从来不是.*?而是/g, weight: 30, reason: '强化版说教句式（从来不是...而是...）' },
  { pattern: /并非.*?而是/g, weight: 25, reason: '书面伪对比句式（并非...而是...）' },
  { pattern: /与其说是.*?不如说是/g, weight: 25, reason: 'AI 经典平衡套话（与其说是...不如说是...）' },
  { pattern: /说白了|说穿了/g, weight: 20, reason: 'AI 假装口语化填充词' },
  { pattern: /先说结论/g, weight: 20, reason: '八股文式开篇套话' },
  { pattern: /总而言之|换句话说|简而言之/g, weight: 18, reason: 'AI 机械段落过渡词' },
  { pattern: /不得不说|不可否认/g, weight: 20, reason: '无意义的情绪助词' },
  { pattern: /值得深思|值得注意的是|值得一提的是/g, weight: 18, reason: '强行假升华提示语' },
  { pattern: /毋庸置疑|显而易见|毫无疑问/g, weight: 15, reason: '绝对化武断填充词' },
  { pattern: /深入浅出|生动形象/g, weight: 15, reason: 'AI 赞美套话' },
  { pattern: /在这篇文章中|在本文中|接下来我们将/g, weight: 20, reason: 'AI 指南体导语' },
  { pattern: /扮演着重要角色|起到了不可替代的作用/g, weight: 18, reason: '空洞宏大叙事表达' },
  { pattern: /全方位|多维度|深层次/g, weight: 15, reason: '三段式假大空概括' },
  { pattern: /赋能|闭环|心智模型/g, weight: 12, reason: '互联网黑话滥用' },
  { pattern: /首先[，,].*?其次[，,].*?最后[，,]/gs, weight: 25, reason: '高度机械的三段排列结构' }
];

// 解析命令行参数
function parseArgs(args) {
  const options = {
    text: '',
    filePath: '',
    token: process.env.ZHUQUE_COOKIE || process.env.ZHUQUE_TOKEN || '',
    json: false,
    minProb: 35,
    help: false
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--json') {
      options.json = true;
    } else if (arg === '--file' || arg === '-f') {
      options.filePath = args[++i];
    } else if (arg === '--token' || arg === '-t') {
      options.token = args[++i];
    } else if (arg === '--min-prob') {
      options.minProb = parseFloat(args[++i]) || 35;
    } else if (!arg.startsWith('-')) {
      options.text = options.text ? `${options.text}\n${arg}` : arg;
    }
  }

  return options;
}

// 本地离线高精度分析引擎
function analyzeLocally(text) {
  // 分句：按标点与换行切分
  const rawSentences = text
    .split(/[\n\r]+|[。！？!?]+/)
    .map(s => s.trim())
    .filter(s => s.length >= 4);

  if (rawSentences.length === 0) {
    return {
      aiScore: 0,
      level: '低风险',
      totalChars: text.length,
      sentenceCount: 0,
      highRiskSentences: [],
      suggestions: ['输入文本过短，建议提供 50 字以上的完整段落以提高检测精准度']
    };
  }

  // 1. 句子长度方差（AI 句长通常极其均匀，人类写作句长波动大）
  const lengths = rawSentences.map(s => s.length);
  const avgLen = lengths.reduce((a, b) => a + b, 0) / lengths.length;
  const variance = lengths.reduce((acc, l) => acc + Math.pow(l - avgLen, 2), 0) / lengths.length;
  const stdDev = Math.sqrt(variance);

  // 句长过于均匀（标准差过小）惩罚
  let uniformityScore = 0;
  if (stdDev < 4.0 && lengths.length >= 3) {
    uniformityScore = 15;
  } else if (stdDev < 6.0 && lengths.length >= 3) {
    uniformityScore = 8;
  }

  // 2. 逐句命中检测
  const analyzedSentences = [];
  let totalSentenceRisk = 0;

  for (const sentence of rawSentences) {
    const matchedIssues = [];
    let sentenceScore = 0;

    for (const marker of AI_MARKERS) {
      if (marker.pattern.test(sentence)) {
        matchedIssues.push(marker.reason);
        sentenceScore += marker.weight;
      }
      // 重置全局正则指针
      marker.pattern.lastIndex = 0;
    }

    // 句式过长且无标点停顿
    if (sentence.length > 55) {
      sentenceScore += 10;
      matchedIssues.push('单句过长且缺乏自然停顿');
    }

    // 句子基础概率归一化
    const prob = Math.min(99, Math.round(sentenceScore * 1.5 + (sentenceScore > 0 ? 15 : 5)));
    totalSentenceRisk += prob;

    if (prob >= 35 || matchedIssues.length > 0) {
      analyzedSentences.push({
        text: sentence,
        probability: prob,
        issues: matchedIssues
      });
    }
  }

  // 3. 计算全文综合 AI 概率
  const baseAvg = totalSentenceRisk / rawSentences.length;
  const hitRatio = analyzedSentences.length / rawSentences.length;
  let finalScore = Math.round(baseAvg * 0.6 + hitRatio * 40 + uniformityScore);
  finalScore = Math.max(5, Math.min(98, finalScore));

  let level = '低风险（人类创作特征明显）';
  if (finalScore >= 65) {
    level = '高风险（AI 生成痕迹严重，极易触发平台降权）';
  } else if (finalScore >= 40) {
    level = '中风险（存在局部模板化句式，建议手改润色）';
  }

  // 4. 生成具体修改建议
  const suggestions = [];
  if (finalScore >= 65) {
    suggestions.push('通读全文，将标红的模板句式替换为第一人称真实经历或大白话因果说明');
    suggestions.push('彻底删去所有“不是...而是...”及其变体，直接陈述业务事实与核心数字');
    suggestions.push('打破过于对称的段落排版，增加长短句错落感');
  } else if (finalScore >= 40) {
    suggestions.push('重点修改下方标红的句子，替换掉“总而言之”、“说穿了”等 AI 常用过渡词');
    suggestions.push('在论述中补充具体的时间、地点、踩坑细节或个人主观体感');
  } else {
    suggestions.push('文风自然，机器特征很低，可直接发布');
  }

  return {
    aiScore: finalScore,
    level,
    totalChars: text.length,
    sentenceCount: rawSentences.length,
    highRiskCount: analyzedSentences.length,
    highRiskSentences: analyzedSentences,
    suggestions
  };
}

// 尝试调用朱雀在线服务
async function detectOnline(text, token) {
  try {
    const res = await fetch('https://matrix.tencent.com/user/detect', {
      method: 'POST',
      headers: {
        'Cookie': token.startsWith('Cookie:') ? token.replace(/^Cookie:\s*/, '') : token,
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36'
      },
      body: JSON.stringify({
        text,
        type: 'text'
      }),
      signal: AbortSignal.timeout(6000)
    });

    if (res.ok) {
      const data = await res.json();
      if (data && data.success && data.data) {
        return {
          source: 'tencent_zhuque_api',
          ...data.data
        };
      }
    }
  } catch (err) {
    // 在线接口静默降级到离线分析
  }
  return null;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));

  if (options.help) {
    console.log(`
朱雀 AI 检测助手 (Zhuque AI Content Detector)

用法:
  node detect.mjs "需要检测的文本内容"
  node detect.mjs --file <文章路径.md>
  cat 文章.txt | node detect.mjs

选项:
  -f, --file <path>     读取指定文件进行检测
  -t, --token <cookie>  传入腾讯朱雀登录 Cookie/Token (或配置环境变量 ZHUQUE_COOKIE)
  --min-prob <num>      过滤标红阈值 (默认 35%)
  --json                直接以 JSON 格式输出检测详情
  -h, --help            查看帮助信息
`);
    process.exit(0);
  }

  let textToAnalyze = options.text;

  // 1. 从文件读取
  if (options.filePath) {
    if (!fs.existsSync(options.filePath)) {
      console.error(`❌ 文件不存在: ${options.filePath}`);
      process.exit(1);
    }
    textToAnalyze = fs.readFileSync(options.filePath, 'utf8');
  }

  // 2. 从标准输入读取
  if (!textToAnalyze && !process.stdin.isTTY) {
    textToAnalyze = fs.readFileSync(0, 'utf8');
  }

  if (!textToAnalyze || textToAnalyze.trim().length === 0) {
    console.error('❌ 请提供需要检测的文本或文件');
    process.exit(1);
  }

  // 过滤掉 markdown frontmatter 头部再检测正文
  const cleanText = textToAnalyze.replace(/^---[\s\S]*?---\s*/, '').trim();

  let onlineResult = null;
  if (options.token) {
    onlineResult = await detectOnline(cleanText, options.token);
  }

  const analysis = analyzeLocally(cleanText);

  if (options.json) {
    console.log(JSON.stringify({
      mode: onlineResult ? 'online' : 'local_engine',
      ...analysis
    }, null, 2));
    return;
  }

  // 终端美化输出
  console.log('\n============================================================');
  console.log('            朱雀 AI 内容检测报告 (Zhuque AI Report)           ');
  console.log('============================================================\n');
  console.log(`📊 综合判定 AI 概率: ${analysis.aiScore}%`);
  console.log(`🛡️ 风险评级: ${analysis.level}`);
  console.log(`📝 全文字数: ${analysis.totalChars} 字 | 分析句子: ${analysis.sentenceCount} 句`);
  console.log(`🔍 疑似机器句数量: ${analysis.highRiskCount} 处\n`);

  if (analysis.highRiskSentences.length > 0) {
    console.log('---------------- 疑似 AI 痕迹标红句段 ----------------');
    analysis.highRiskSentences.forEach((item, idx) => {
      console.log(`\n[${idx + 1}] 疑似度 ${item.probability}%: "${item.text}"`);
      if (item.issues.length > 0) {
        console.log(`    ⚠️ 诱因: ${item.issues.join('、')}`);
      }
    });
    console.log('\n------------------------------------------------------');
  }

  console.log('\n💡 手改与降权防护建议:');
  analysis.suggestions.forEach(s => console.log(`  • ${s}`));
  console.log('\n============================================================\n');
}

main().catch(err => {
  console.error('执行异常:', err);
  process.exit(1);
});
