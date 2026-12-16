---
name: zhuque-detector
description: 腾讯朱雀 AI 内容检测与去机器味工作流 Skill。检测公众号、视频号、短推文案的 AI 生成概率与困惑度特征，标红高危模板句式并给出针对性手改建议，构建“AI初稿/润色 -> 朱雀标红检测 -> 手工定向精修”的防降权自媒体创作闭环。
allowed-tools:
  - RunCommand
  - ReadFile
metadata:
  trigger: 发帖前需要检测自媒体文案AI痕迹、防平台降权或进行手改精修时
  provider: 腾讯朱雀实验室 (Tencent Zhuque Lab)
  endpoint: https://matrix.tencent.com/ai-detect/
  quota: 官网每日登录享 20 次免费文本检测，外加每月 50 万 Token 额度
---

# 朱雀 AI 检测与防降权工作流 Skill (Zhuque AI Content Detector)

本技能基于腾讯朱雀实验室（Tencent Zhuque Lab）大模型内容安全检测标准与中文 AIGC 统计特征模型，为自媒体创作者提供文案 AI 生成痕迹扫描、高危句式标红与针对性手工润色建议。

## 适用场景与核心痛点

1. **中文自媒体防平台降权**：微信公众号、视频号、小红书等平台对纯 AI 批量生成的低质水文加大了限流、折叠甚至封号力度。
2. **AI 润色后的质量关卡**：大模型（GPT-4、Claude、DeepSeek）写完或润色完的内容往往带有极其明显的“机器腔”（如“不是...而是...”、“总而言之”、“说穿了”等套路模板与极度平稳的低困惑度句长）。
3. **精准手工替代方案**：通过朱雀检测将机器特征最重的 10%~20% 语句标红，创作者仅需手工改写这些关键句，就能以最低的人工成本实现 100% 原创真人体感。

## 核心工作流闭环

```
[步骤 1: AI 创作/润色]
       │
       ▼ (生成初稿)
[步骤 2: 朱雀 AI 检测 Skill] ──▶ 扫描困惑度、句长分布、AI 黑名单特征
       │
       ▼ (输出标红报告与 AI 概率)
[步骤 3: 创作者定向手改] ──▶ 仅针对标红的机器句进行大白话替换与真人经历填充
       │
       ▼ (复检合格 < 15%)
[步骤 4: 全平台分发] ──▶ 微信公众号 / 视频号 / X / 小红书 安全发布
```

## 命令行工具与使用说明

本技能内置了检测脚本，支持命令行直接传参、文件输入与标准输入管道：

### 1. 快速单句或段落检测

```bash
# 直接检测文本
node .agents/skills/zhuque-detector/scripts/detect.mjs "需要检测的文案内容"

# 管道传入检测
echo "今天测试了一版新文案，实测效果很棒" | node .agents/skills/zhuque-detector/scripts/detect.mjs
```

### 2. 草稿文件全文检测

```bash
# 检测指定的 Markdown 草稿文件
node .agents/skills/zhuque-detector/scripts/detect.mjs --file posts/2026-10-30/00-母稿.md

# 调整标红灵敏度阈值 (默认 35%)
node .agents/skills/zhuque-detector/scripts/detect.mjs --file draft.md --min-prob 25
```

### 3. 程序化集成与 JSON 输出

```bash
# 输出结构化 JSON 数据，方便流水线后续处理
node .agents/skills/zhuque-detector/scripts/detect.mjs --file draft.md --json
```

### 4. 接入朱雀官方在线接口

腾讯朱雀官方检测平台（`https://matrix.tencent.com/ai-detect/`）登录后每天提供 20 次免费文本检测额度。

如需接入在线服务：
- 在环境变量或 `.env` 中配置 `ZHUQUE_COOKIE="你的朱雀登录Cookie"`
- 或通过命令行参数传入：
  ```bash
  node .agents/skills/zhuque-detector/scripts/detect.mjs --file draft.md --token "pgv_pvi=...; token=..."
  ```
- 脚本在未配置 Cookie 或网络不可达时会自动降级为本地高精度离线检测引擎，保证工作流永不阻塞。

## 检测返回报告字段解读

- **综合判定 AI 概率**：0%~100%，建议控制在 25% 以下发布。
- **风险评级**：
  - 低风险（< 35%）：人类创作特征明显，可直接发布；
  - 中风险（35%~60%）：存在局部模板句式，建议针对标红处微调；
  - 高风险（> 60%）：严重机器特征，极易被平台算法拦截降权。
- **标红句段与诱因**：逐条列出命中 AI 黑名单的句子（如“说教式对比”、“过渡套话”、“句长过度均匀”等）并提供改写方向。
