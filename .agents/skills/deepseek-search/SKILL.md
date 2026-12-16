---
name: deepseek-search
description: 使用 DeepSeek 官方 Search 与 Fetch API 进行国内中文网页、自媒体与新闻的高精度检索和正文抓取。按次计费（单次成功仅约半分钱/0.005元），适合弥补海外检索工具（Grok/Perplexity等）对国内中文内容收录不足的短板。
allowed-tools:
  - RunCommand
  - ReadFile
metadata:
  trigger: 需要检索国内中文互联网、微信公众号、知乎、中文自媒体或抓取中文网页正文时
  provider: DeepSeek
  endpoint: https://api.deepseek.com/v1/tools/search
  cost: 5元/1000次成功请求（约0.005元/次）
---

# DeepSeek Search & Fetch Skill

本技能通过 DeepSeek 官方自研搜索引擎 API，为智能体提供针对国内中文互联网生态的高精度检索与网页正文 Markdown 提取能力。

## 适用场景

1. **国内中文内容与社媒调研**：当 Grok、Perplexity、Muse 等工具擅长海外（X、Reddit、Instagram）但国内平台（微信文章、知乎、国内媒体资讯）收录困难时，调用 DeepSeek Search 进行高覆盖检索
2. **极低成本批量调研**：每次成功检索仅约 0.005 元人民币（半分钱），失败或无结果不扣费，极适合自媒体选题、行业监测和深度 RAG
3. **网页正文提取**：通过 Fetch API 将任意目标网页直接转换为结构化 Markdown

## 依赖配置

- **API Key**：从 DeepSeek 开放平台（platform.deepseek.com）获取 API Key
- **配置方式**（满足任意一种即可）：
  - 环境变量：`export DEEPSEEK_API_KEY="sk-..."`
  - 根目录 `.env` 或 `~/.env` 文件写入 `DEEPSEEK_API_KEY=sk-...`
  - 命令行参数：`--key "sk-..."`

## 命令行工具与使用说明

本技能内置了两个 Node.js 脚本，直接通过命令行调用：

### 1. 网页与资讯搜索 (`search.mjs`)

```bash
# 基础搜索 (默认返回 10 条高相关度结果)
node .agents/skills/deepseek-search/scripts/search.mjs "小红书爆款文案机制"

# 指定返回条数与获取完整正文
node .agents/skills/deepseek-search/scripts/search.mjs "DeepSeek 官方搜索 API" --count 5 --content

# 精准站点搜索
node .agents/skills/deepseek-search/scripts/search.mjs "site:zhihu.com AI Agent 商业化" --count 8

# 输出原始 JSON 数据供程序解析
node .agents/skills/deepseek-search/scripts/search.mjs "跨境电商 亚马逊新政" --json
```

**返回字段说明**：
- `rerank_score`：语义重排得分（1.5 分以上为高质量结果）
- `title`：文章标题
- `url`：来源链接
- `snippet`：100~200 字精简摘要
- `summary`：600~800 字深度总结，适合喂给大模型
- `content`：当开启 `--content` 时的正文节选

### 2. 网页正文抓取 (`fetch.mjs`)

输入任意网页 URL，由 DeepSeek 服务器解析并返回纯净的 Markdown 正文：

```bash
node .agents/skills/deepseek-search/scripts/fetch.mjs "https://mp.weixin.qq.com/s/xxxx"
```

## 计费与约束规范

- **价格**：5 元 / 1000 次成功请求，单次约 0.005 元（半分钱）
- **计费原则**：只有 HTTP 200 且返回非空有效数据时计费，超时、报错或 0 条匹配不计费
- **字数限制**：搜索词 `query` 最大 128 字符，单次请求 `count` 支持 1~50 条
