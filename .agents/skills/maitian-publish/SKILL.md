---
name: maitian-publish
description: 个人内容工作台 × 麦田多平台分发流程：把工作台项目或一条剪好的成片整理成各平台（B站/小红书/抖音/视频号/YouTube/X/Instagram）的发布素材（发布素材.md）与标准发布工程包（publish.json + 3:4/4:3/16:9 封面 + faststart 成片.mp4），配合本工作台内置的「麦田发布助手」Chrome 扩展与专用 Chrome 进行多平台填表、防限流校验、取链接与采数据。触发词：发布素材、整理发布、成片发平台、多平台分发、麦田发布、publish.json。
---

# 麦田 · 多平台发布工程与填表工作流（个人内容工作台定制版）

> 本 Skill 将 [mdldm-maitian](https://github.com/CzzzzzzJ/mdldm-maitian) 与本工作台本地安装的 `extensions/maitian-publisher/`（麦田发布助手 Chrome 扩展）深度整合。
> **最高优先级前置铁律**：撰写或改写任何平台文案前，**必须 100% 遵守 `.agents/rules/copywriting-tone-blacklist.md`**：
> 1. **严禁 `不是…而是…` 及其一切变体**（`从来不是…而是…`、`绝非…而是…`、`并非…而是…`、`与其说是…不如说是…`），大白话直奔核心机制，不搞强行对比垫刀。
> 2. **正文绝对零句号、零破折号**：产出的自媒体文案正文中严禁出现中文句号 `。` 与破折号 `——` / `—`，短句之间用逗号 `，` 或自然空格停顿，平实结尾直接留白不加标点，严禁滥用感叹号 `！` 替代句号，严禁诗歌式碎行断行。
> 3. **永久拉黑 AI 套路词**：严禁出现 `说白了`、`说穿了`、`先说结论`、`总而言之`、`换句话说`、`不得不说`、`不可否认`、`值得深思`。

---

## 一、三方协同分工

| 模块 | 路径 / 入口 | 职责 |
|---|---|---|
| **本 Skill（AI 助手）** | `.agents/skills/maitian-publish/SKILL.md` | 核对母稿/成片、按专属铁律与平台防限流规则生成各平台文案、确认三套比例封面、编译 `publish.json` + `发布素材.md` 并执行校验 |
| **工作台麦田引擎** | `server/services/maitianBundle.ts` & `MaitianStudio` | 将工作台 `ContentProject` 一键导出到 `data/maitian-bundles/<projectId>/`，启动独立 Profile 专用 Chrome（`127.0.0.1:9333`），采集粉丝与单篇播放互动数据 |
| **麦田发布助手（Chrome 插件）** | `extensions/maitian-publisher/` | 在专用 Chrome 侧边栏读取 `data/maitian-bundles` 下的 `publish.json`（或 Obsidian 笔记库 `/Applications/个人数据库`），自动打开上传页填标题、正文、话题、封面与定时；**国内平台严格只填表不自动点发布，最后一下永远由用户亲自检查并点击** |

---

## 二、标准全链路流程（按序执行，不跳步）

```
① 核对母稿/成片 → ② 撰写各平台防限流文案（遵守文案黑名单铁律） → ③ 确认 3:4 / 4:3 / 16:9 封面
→ ④ 导出工程包 data/maitian-bundles/<projectId>/（publish.json + 发布素材.md + faststart 成片.mp4）
→ ⑤ 校验字数/引流词/海外模型词/X权重 → ⑥ 专用 Chrome 拉起上传页填表 → ⑦ 人工检查原创并点发布 → ⑧ 回填链接计入工作台 KPI 并采数据
```

### ① 核对母稿与成片
- 检查工作台项目母稿（`masterDraft`）或视频成片（路径、时长、分辨率）。若有口播转写稿，以成片实际画面为准修正专有名词与错别字。
- 图文/长文项目若暂无视频，同样可导出 `publish.json` 与 `发布素材.md` 用于文案存档、校验及 X 长文带图灌入。

### ② 撰写 `发布素材.md` 与各平台防限流规范

标准 `发布素材.md` 结构（兼容麦田 `make-publish` 与工作台 `exportProjectToMaitianBundle`）：

```markdown
# 系列名 · 第 N 期｜本期标题

> 序号：N
> 定时发布：2026-11-20 18:00
> 成品视频：成片.mp4

## 三、B站
**标题：**
（1–80 字）
**简介：**
（0–2000 字，可放带 utm 参数的转化页链接与章节时间轴）
**标签：**
#账号名 #标签2 #标签3（最多 10 个，单个 ≤20 字）

## 四、小红书
**标题：**
（1–20 字）
**正文：**
（1–1000 字，跟朋友聊真实踩坑与干货，遵守零句号零破折号铁律，少用清单体）
#账号名 #话题2 #话题3

## 五、抖音
**标题：**
（1–30 字）
**正文：**
（0–1000 字）
#账号名 #话题2（话题最多 5 个，多出来的不会变成话题）

## 六、视频号
**短标题：**
（6–16 字，注意最少 6 字）
**描述：**
（0–1000 字）
#账号名 #话题2

## 七、YouTube
**标题：**
（1–100 字，严禁出现尖括号 < 或 >）
**简介：**
（0–5000 字，严禁出现 < 或 >，可放链接）
**标签：**
账号名, 标签2, 标签3（总长 ≤500 字符）

## 八、X
（纯正推文，中文/全角/Emoji 按 2 权重计，URL 一律按 23 权重计，黄金上限 ≤280 权重；保持 2~3 个紧凑自然段落，零句号零破折号，严禁不是…而是…）

## 九、Instagram
（可选，≤2200 字，话题标签 ≤30 个放末尾；配文链接不可点击，提示看主页简介）
```

#### 国内短视频平台（小红书 / 抖音 / 视频号）防限流硬性校验红线：
1. **严禁外链**：不得出现 `http://`、`https://`、`www.` 或 `.com/.cn/.club/.net` 域名（链接只放 B站、YouTube、X，且建议附带 `utm_source=<平台>&utm_medium=video&utm_campaign=<主题>-<序号>`）。
2. **严禁微信号与硬引流话术**：不得出现微信号（`微信/vx/v信/wx + 账号`、`加微`）及硬引流词（`知识站`、`课程站`、`文档库`、`飞书`、`主页搜/看/找`、`评论区链接/领/拿`、`点链接`、`戳链接`）；最多温和写 `整理成文档了，私信我`。
3. **严禁直接透出海外模型与厂商名**：国内三大短视频平台正文中严禁直接写 `Claude`、`Codex`、`ChatGPT`、`GPT-4/GPT-5`、`Gemini`、`Anthropic`、`OpenAI`、`DeepSeek`（极易触发机器审核限流或下架），统一替换为 `AI`、`Agent`、`大模型`、`编程助手` 等代称（`Grok Bot` 作为特定系列名除外，单独 `Grok` 仍会触发提醒）。

### ③ 确认三套比例封面（门禁）
- 封面主标题必须足够醒目（手机信息流缩略图一眼能看清）：
  - **竖版 `3:4`**（`封面/cover-3x4.png`）：用于小红书、抖音主页、视频号个人页
  - **横版 `4:3`**（`封面/cover-4x3.png`）：用于 B站、抖音横屏、视频号转发卡片
  - **宽屏 `16:9`**（`封面/cover-16x9.jpg`）：用于 YouTube / X 视频封面；若已有 `4:3` 或 `3:4` 但缺 `16:9`，可由 FFmpeg 自动生成高斯模糊暗化背景补边图：
    ```bash
    ffmpeg -v error -y -i 封面/cover-4x3.png -filter_complex "[0]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,boxblur=40:2,eq=brightness=-0.06[bg];[0]scale=-2:1080[fg];[bg][fg]overlay=(W-w)/2:0" -q:v 3 封面/cover-16x9.jpg
    ```

### ④ 编译发布工程包与成片 Faststart 规范
本工作台导出的标准工程目录位于 `data/maitian-bundles/<projectId>/`：

```text
data/maitian-bundles/<projectId>/
  publish.json          # 麦田 v1 标准工程清单（version: 1）
  发布素材.md           # 人类可读的多平台文案备份
  成片.mp4              # 若项目绑定了视频，自动封装为 faststart
  封面/
    cover-3x4.png       # 竖版 3:4
    cover-4x3.png       # 横版 4:3
    cover-16x9.jpg      # 宽屏 16:9
```

- **成片必须 Faststart（`-movflags +faststart`）**：MP4 的 `moov` 原子必须在 `mdat` 之前，否则小红书上传会报「无视频流信息」、抖音可能不出表单。可用以下命令无损重封装：
  ```bash
  ffmpeg -v error -y -i input.mp4 -c copy -movflags +faststart 成片.mp4
  ```
- **定时发布窗口约束**：若设置 `schedule`（格式 `YYYY-MM-DDTHH:mm:ss+08:00`），需晚于当前时间 **2 小时以上**且在 **14 天以内**。

### ⑤ 工作台接口与侧边栏填表操作
1. **一键编译与校验**：
   - 在工作台「🌾 麦田多平台分发」页面点击「编译生成麦田工程包」（或调用 `POST /api/maitian/bundles/export`），检查返回的 `validation.errors` 与 `validation.warnings`，有 ❌ 先修文案再重导。
2. **专用 Chrome 填表**：
   - 点击「启动专用 Chrome」（独立 Profile：`data/maitian-chrome-profile`，自动挂载 `extensions/maitian-publisher` 扩展，绝不触碰日常主力 Chrome 配置）。
   - 在「麦田发布助手」侧边栏「视频分发」页签选择 `data/maitian-bundles` 目录，或使用工作台「打开所选平台上传页」配合侧边栏一键填表。
   - 若发 **X 长文（Articles）**：打开 `https://x.com/compose/articles`，在侧边栏「X 长文」页签选择 Obsidian 库（`/Applications/个人数据库`）或工作台 `posts/` 目录，一键将 Markdown 正文与本地配图灌入编辑器。
3. **人工核验与点发布（安全红线）**：
   - 国内平台（B站、小红书、抖音、视频号）填好后停在上传页，**由你本人勾选「声明原创 / 原创声明」、核对定时时间后亲手点击发布按钮**。
   - 发布成功后，将公开链接回填至工作台确认发布（计入每日平台 KPI），并可随时在麦田监控面板采集最新粉丝数与单篇播放/点赞/评论/收藏/转发数据。

---

## 三、安全与风控底线
- **隔离运行**：仅使用 `127.0.0.1:9333` Loopback CDP 与独立 `maitian-chrome-profile` 目录，不读取个人主力浏览器 Cookie 或密码库。
- **不碰反爬与验证码**：遇到未登录或平台扫码页，停留在页面由用户本人扫码完成登录，绝不尝试绕过验证。
- **零互动自动化、零自动盲发**：不做自动评论/点赞/私信/关注；同一条视频每个平台只传一次；国内四家平台最终「发布」永远由人工点击确认。
