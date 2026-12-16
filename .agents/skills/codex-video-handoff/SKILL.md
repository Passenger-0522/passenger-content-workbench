---
name: codex-video-handoff
description: 接管 Codex（或任意外部工具）生成的成片视频，直接看片理解画面与节奏，用 Nano Banana 重做 3:4 / 4:3 / 16:9 高质感封面，按 copywriting-tone-blacklist + write-like-me + maitian-publish 铁律撰写全平台防限流文案，编译校验标准麦田工程包，并拉起专用 Chrome（9333）一键填表待发布。触发词：接管分发、接管视频分发、Codex视频分发、根据视频做封面和文案、接管刚做的视频。
---

# Codex 成片 → Antigravity 封面 + 文案 + 麦田分发接管流程

> **核心分工原则**：Codex 只负责把视频本身做好（渲染成片 + 留一份 `制作说明.md` 或原图素材），**绝不让 Codex 写发布文案、拼凑封面或直接填表**。成片一出，由 Antigravity 全权接管后续包装与多平台分发。

---

## 一、接管输入定位（自动找片，零手工搬运）

1. **若用户给了路径或项目名**（如「接管九江分发」或直接贴 `.mp4` 路径）：直接定位对应文件或目录。
2. **若用户只说「接管刚做的视频分发」**：扫描 `/Users/liangxiaoling/Documents/Playground/output/` 下最新修改的项目目录，优先取母版 `.mp4`（排除 `分享版`/`silent`/`preview`），同时检查同目录下的：
   - `制作说明.md` / `README.md`（核对事实、地名、技术细节、是否含实拍素材）
   - `art/` 或分镜图（作为高分辨率封面底图参考）
   - 若存在旧的 `delivery/publish.json`，仅参考视频路径与基础元信息，**废弃旧文案与旧拼接封面**。

---

## 二、直接看片与视觉抽帧（严禁盲写文案）

1. **原生看片**：直接用 `read_file` 读取成片 `.mp4`，完整观看画面结构、转场手法（如弧线同构、卡点节奏、视觉高潮）、文字字幕与音频氛围。
2. **获取封面参考底图**：
   - 优先从项目 `art/` 中选取无裁切、最高清的视觉高潮帧（如片尾主视觉或最具记忆点的单镜）。
   - 若无现成原图，用 FFmpeg 从成片黄金帧精准抽帧：
     ```bash
     /Users/liangxiaoling/Documents/Playground/bin/ffmpeg -v error -y -ss <高光秒数> -i <成片.mp4> -vframes 1 -q:v 2 hero_frame.png
     ```

---

## 三、Nano Banana 原生重做三套比例封面（严禁暴力裁剪 / 硬拼图）

调用 `image-generator` 子智能体，**以高光底图为参考，针对三个画幅分别做原生构图重排**（绝不用脚本硬切 16:9 导致地标被砍半，也绝不把两张无关截图硬拼出割裂缝）：

1. **`3:4` 竖版海报**（小红书、抖音主页、视频号个人页）：原生立轴式全出血海报构图，主标题醒目、地标完整、底部留呼吸感。
2. **`4:3` 横版主图**（B站、抖音横屏、视频号转发卡片）：原生 4:3 均衡构图，所有主体完整入框不贴边不裁切，手机缩略图一眼看清大字。
3. **`16:9` 宽屏主图**（YouTube、X、高清留档）：电影级高对比光影与锐利排字。

**强制视觉验收门禁**：生成后必须逐张调用 `read_file` 肉眼核验：
- 汉字零错字、零笔画黏连、无多余乱码；
- 核心主体/建筑/人物零裁切；
- 最终统一导出为标准尺寸：`cover-3x4.png`（1200×1600）、`cover-4x3.png`（1600×1200）、`cover-16x9.jpg`（1920×1080）。

---

## 四、全平台防限流文案撰写（100% 遵守铁律）

同时严格执行 `.agents/rules/copywriting-tone-blacklist.md`、`.agents/skills/write-like-me/rules.json` 与 `.agents/skills/maitian-publish/SKILL.md`：

1. **零容忍黑名单**：正文绝对零中文句号 `。`、零破折号 `——`/`—`、严禁 `不是…而是…` 及其变体、禁用 `说白了/先说结论/总而言之/不得不说/赋能/底层逻辑` 等 AI 腔、严禁机器人式互动结尾（如「你认出了几个？欢迎评论区留言」）、杜绝诗歌式一句一换行。
2. **基于看片提炼真钩子**：写清楚这条视频真正的视觉巧思或硬核做法（而不是旅游局/说明书式流水账），保持 2~3 个自然连贯段落。
3. **国内三端防限流红线（小红书/抖音/视频号）**：严禁外链、严禁微信号与硬引流词、严禁出现海外模型/厂商名（`Claude/Codex/GPT/Gemini/OpenAI/Anthropic/DeepSeek` 统一改写为 `AI/Agent/代码/程序`）；实拍与 AI 素材说明如实克制写明。
4. **字数硬门禁**：小红书标题 ≤20 字、抖音标题 ≤30 字、视频号短标题 6–16 字、X 推文权重 ≤280。

---

## 五、封装工程包、校验与专用 Chrome 填表

1. **成片 Faststart 检查**：确保 `成片.mp4` 为 faststart（若非 faststart，用 `ffmpeg -c copy -movflags +faststart` 无损重封装）。
2. **双份同步落盘**：写入 `data/maitian-bundles/<projectId>/`（同步更新原项目 `delivery/` 如有），包含 `publish.json`、`发布素材.md`、`成片.mp4`、`封面/cover-{3x4.png,4x3.png,16x9.jpg}`。
3. **强制校验**：运行 `node extensions/maitian-publisher/tools/validate.mjs <bundleDir>`，必须出现 `✅ 校验通过`。
4. **填表不发布**：确认专用 Chrome（`127.0.0.1:9333`）已启动后，运行：
   ```bash
   CDP_PORT=9333 node --import ./extensions/maitian-publisher/tools/adapter-loader.mjs ./server/services/maitianAutoFillWorker.mjs "<bundleDir>" '["bilibili","xhs","douyin","channels"]'
   ```
   - 如有旧草稿页，先关闭旧页再重填，避免重复草稿；
   - **安全红线**：永远只填表与补封面，**绝不自动点击发布按钮**，最后由用户检查原创声明与封面后亲手发布。
