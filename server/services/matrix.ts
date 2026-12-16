import { db, MatrixPack, PersonaProfile } from '../db.js';
import { callGemini } from './gemini.js';

function extractJson<T>(rawText: string, fallback: T): T {
  try {
    const clean = rawText.trim().replace(/^```[a-z]*\s*\n?/i, '').replace(/\n?```$/i, '').trim();
    return JSON.parse(clean) as T;
  } catch (e) {
    console.error('Failed to parse JSON for MatrixPack:', e, 'Raw content preview:', rawText.slice(0, 300));
    return fallback;
  }
}

const MATRIX_SYSTEM_PROMPT = `你是全媒体矩阵操盘手，将母本文案一鱼多吃适配为 5 大平台定制物料：
1. wechatArticle(微信公众号, article): 深度长图文 + 3备选标题 + 1头图(2.35:1)
2. wechatChannels(微信视频号, video): 30字内标题 + 口播文案 + 2封面(6:7竖版封面 + 2.35:1转发卡片)
3. douyin(抖音, video): 反差标题 + 60秒口播 + secondaryContent图文配文 + 1封面(9:16) + 4张轮播卡片(cards)
4. xiaohongshu(小红书, image_text): Emoji标题 + 呼吸感图文 + secondaryContent视频简介 + 1封面(3:4) + 5张轮播卡片(cards)
5. twitter(推特 / X, pure_text): 纯文字(covers:[])，content为<280字符单推，secondaryContent为4-5条🧵长Thread
去AI味：严禁“不是…而是…”翻案腔、顿号密排、揭晓式破折号、“说白了/先说结论”和翻译腔。严格输出合法 JSON。`;

const buildMatrixPrompt = (title: string, content: string, persona: PersonaProfile) =>
  `【母本标题】：${title}\n【母本内容】：\n${content}\n【口吻】：${persona.toneStyle}｜常用词：${persona.vocabularyTraits.join('、')}\n` +
  `输出合法 JSON（键：wechatArticle, wechatChannels, douyin, xiaohongshu, twitter），每项含：platform, platformName, primaryFormat, title, candidateTitles, content, secondaryContent(抖音/小红书/推特), tags, covers([{id,name,ratio,headline,subheadline,visualPrompt,layoutNotes}], twitter为空数组), cards(抖音4张/小红书5张：{pageIndex,pageType,title,bulletPoints,visualPrompt}), platformTips。`;

/** Generate full-platform matrix adaptation pack (SEC-08: only calls model API when ENABLE_MODEL_API === 'true'). */
export async function generateMatrixPack(
  sourceTitle: string, sourceContent: string, customPersona?: PersonaProfile
): Promise<MatrixPack> {
  const persona = customPersona || db.getPersona();
  const id = `matrix-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const now = new Date().toISOString();

  if (process.env.ENABLE_MODEL_API === 'true') {
    try {
      const parsed = extractJson<any>(await callGemini(buildMatrixPrompt(sourceTitle, sourceContent, persona), MATRIX_SYSTEM_PROMPT, 0.6), null);
      if (parsed?.wechatArticle && parsed?.xiaohongshu && parsed?.douyin) {
        const pack: MatrixPack = {
          id, sourceTitle, sourceContent, createdAt: now, updatedAt: now,
          platforms: {
            wechatArticle: parsed.wechatArticle, wechatChannels: parsed.wechatChannels,
            douyin: parsed.douyin, xiaohongshu: parsed.xiaohongshu, twitter: parsed.twitter,
          },
        };
        db.saveMatrixPack(pack);
        return pack;
      }
    } catch (err) {
      console.error('Gemini matrix adaptation failed, generating high-quality structured fallback:', err);
    }
  }

  const fallbackPack = createFallbackMatrixPack(id, sourceTitle, sourceContent, now);
  db.saveMatrixPack(fallbackPack);
  return fallbackPack;
}

const makeCover = (
  id: string, name: string, ratio: string, headline: string, subheadline: string, visualPrompt: string, layoutNotes: string
) => ({ id, name, ratio, headline, subheadline, visualPrompt, layoutNotes });

const makeCards = (specs: Array<[string, string, string[], string]>) =>
  specs.map(([pageType, title, bulletPoints, visualPrompt], i) => ({ pageIndex: i + 1, pageType, title, bulletPoints, visualPrompt }));

function createFallbackMatrixPack(id: string, title: string, content: string, now: string): MatrixPack {
  const clean = title.replace(/^[【[].*?[\]】]/, '').trim();
  const snippet = content.slice(0, 180).replace(/\n+/g, ' ');

  return {
    id, sourceTitle: title, sourceContent: content, createdAt: now, updatedAt: now,
    platforms: {
      wechatArticle: {
        platform: 'wechatArticle', platformName: '微信公众号', primaryFormat: 'article',
        title: `深度拆解：为什么聪明人都在关注“${clean}”？`,
        candidateTitles: [`为什么聪明人都在关注“${clean}”？`, `关于“${clean}”，这是我看过最透彻的一篇分析`, `踩过无数坑后，我总结出关于${clean}的底层逻辑`],
        content: `很多人常问：为什么同样的赛道，别人做就能拿到结果，自己做却处处碰壁？今天聊真枪实弹的实操复盘。\n\n---\n\n## 颠覆认知：被忽视的核心杠杆\n\n${snippet}\n\n真正的高手先找准痛点，再搭建自动化与标准化闭环。\n\n---\n\n## 落地实操：三个关键动作\n\n1. **锚定真实需求**：直面最具确定性的核心触点；\n2. **搭建流水线**：用工具让重复动作自动化；\n3. **高频稳定交付**：每天扎实完成固定指标。\n\n> **互动探讨**：关于${clean}，你目前最头疼的卡点是什么？欢迎留言交流。`,
        tags: ['深度思考', '个人成长', '商业本质', '超级个体'],
        covers: [makeCover('cover-wechat-1', '微信公众号头图封面 (2.35:1)', '2.35:1', `关于${clean}的底层真相`, '深度长文复盘 · 建议收藏', `Editorial graphic banner for WeChat article, subject "${clean}", clean modern art, high contrast typography --ar 16:9`, '标准公众号头图比例（2.35:1），右侧主视觉概念图，左侧留白放醒目大字标题')],
        platformTips: '公众号建议早间 8:30 或晚间 21:00 发送；小标题下方搭配金句引用块提升完读率。',
      },
      wechatChannels: {
        platform: 'wechatChannels', platformName: '微信视频号', primaryFormat: 'video',
        title: `说句大实话：如果你还在搞不懂“${clean}”，成本太高了！`,
        candidateTitles: [`说句大实话：关于${clean}，很多人都理解反了`, `3分钟讲透${clean}的底层逻辑，越早看明白越少走弯路`],
        content: `【前3秒Hook】很多人以为做好“${clean}”靠天赋，其实90%的人连底层逻辑都没摸清。\n\n【核心展开】想拿到正向反馈只做三件事：第一算清投入产出比；第二把重复环节做成标准SOP；第三保持持续交付。\n\n【结尾转化】关注我，带你看透商业与效率真相，觉得有用记得点赞转发！`,
        tags: ['视频号热门', '商业认知', '大白话干货', '超级个体'],
        covers: [
          makeCover('cover-channels-1', '视频号原本视频封面 (6:7 / 9:16)', '6:7', `看懂${clean}`, '少走三年弯路', 'Vertical video thumbnail, high contrast bold typography, confident creator portrait, cinematic lighting --ar 9:16', '竖版 6:7 / 9:16，核心大字置顶居中，人物视线聚焦镜头'),
          makeCover('cover-channels-2', '视频号朋友圈/社群转发卡片 (2.35:1)', '2.35:1', '同行绝不会告诉你的内幕真相', `关于${clean}深度解析`, 'Minimalist social share card banner, curiosity-driven editorial design, WeChat moments card style --ar 16:9', '横版 2.35:1，专为微信聊天卡片和朋友圈缩略图设计，文字放大反差高'),
        ],
        platformTips: '视频号依赖熟人点赞与群转发；转发封面（2.35:1）直接决定朋友圈卡片点击率。',
      },
      douyin: {
        platform: 'douyin', platformName: '抖音', primaryFormat: 'video',
        title: `为什么绝大多数人在“${clean}”上全是无效内耗？揭秘高手做法 #干货分享`,
        candidateTitles: [`为什么聪明人都不碰传统做法？揭秘${clean}新打法`, `建议反复看三遍！${clean}保姆级实操指南`],
        content: `【镜头1：快切近景】“停一下！如果你还在用老办法做${clean}，正在交巨额隐形成本！”\n【镜头2：白板特写】“高手只用三步法：①砍掉80%冗余动作；②搭建自动化工具箱；③每日稳定交付。”\n【镜头3：面对镜头】“按清单跑一周看效果，评论区扣【干货】领完整SOP！”`,
        secondaryContent: `刷到就是赚到！今天把【${clean}】的底层玩法彻底扒透，看完建议立刻截图保存！`,
        tags: ['抖音精选', '创业干货', '认知破局', '效率提升'],
        covers: [makeCover('cover-douyin-1', '抖音竖版视频封面 (9:16)', '9:16', `${clean}真相大拆解`, '高手绝不外传的3条捷径', 'Douyin dynamic vertical cover, high saturated contrast, giant bold typography, ultra sharp --ar 9:16', '竖版 9:16，中央居中超大粗体字，避开底部点赞评论遮挡区')],
        cards: makeCards([
          ['cover', `Card 1：关于${clean}的大实话`, ['普通人为什么做不成？', '高手的核心秘密是什么？'], 'High contrast hook cover'],
          ['pain_point', 'Card 2：90%的人都陷入这3大误区', ['盲目跟风', '完美主义拖延', '没有复盘习惯'], 'Pain points comparison card'],
          ['core_steps', 'Card 3：可落地的3步破解法', ['锁定最小可行闭环', '善用生产力工具', '死磕稳定交付输出'], 'Step-by-step SOP checklist'],
          ['summary_cta', 'Card 4：核心总结与互动', ['行动永远大于空想', '评论区扣【工作流】领资料'], 'Engagement card'],
        ]),
        platformTips: '抖音前3秒跳出率极敏感，开头必须抛出反差痛点；建议视频与图文双发。',
      },
      xiaohongshu: {
        platform: 'xiaohongshu', platformName: '小红书', primaryFormat: 'image_text',
        title: `家人们！关于${clean}，劝你千万别盲目乱搞😭（纯干货避坑）`,
        candidateTitles: [`花3个月踩坑总结出来的${clean}实操手册💡建议收藏！`, `被问爆的${clean}全流程🔥小白也能照着抄作业`],
        content: `最近很多人问【${clean}】怎么落地，整理了一份大白话复盘，建议先🌟收藏再看～\n\n💡 核心认知：先完成，再迭代，抓准方向比盲目努力重要得多\n\n🔥 实操3步清单：\n1️⃣ 拆解痛点为每日小任务\n2️⃣ 搭建AI与自动化工具流\n3️⃣ 每日复盘数据持续优化\n\n✨ 避坑提示：别花冤枉钱买割韭菜课，跑通最小闭环最实在\n\n大家在做${clean}时最大难题是什么？评论区聊聊～👇`,
        secondaryContent: '小红书短视频口播要点：语调温和真诚，像朋友分享私藏经验，多展示实操细节。',
        tags: ['小红书干货', '高效生活', '搞钱搞事业', '个人成长', '自媒体运营'],
        covers: [makeCover('cover-xhs-1', '小红书高清封面 (3:4)', '3:4', `${clean}超全避坑指南`, '小白3分钟抄作业 · 亲测有效', 'Xiaohongshu aesthetic lifestyle cover, 3:4 aspect ratio, pastel cream aesthetic, bold clean typography --ar 3:4', '竖版 3:4，顶部醒目大字配精致贴纸，中央展示真实案例')],
        cards: makeCards([
          ['cover', 'Card 1: 封面', [`${clean}保姆级复盘`, '手把手跑通闭环', '建议收藏备用'], 'Aesthetic cover card'],
          ['pain_point', 'Card 2: 常见踩坑现状', ['花时间却没结果？', '不知第一步从哪开始？', '方向走偏白费精力'], 'Comparison card layout'],
          ['core_steps', 'Card 3: 抄作业清单步骤', ['明确核心触点', '选择顺手生产力工具', '建立每日执行打卡'], 'Checklist card layout'],
          ['takeaway', 'Card 4: 高效秘诀', ['用AI批量跑骨架', '人工注入经历与口吻', '持续追踪受众反馈'], 'Pro tips card'],
          ['summary_cta', 'Card 5: 总结与互动', ['先完成再完美', '评论区留言疑问下期深扒'], 'Closing interaction card'],
        ]),
        platformTips: '小红书封面（3:4）决定打开率，前3张干货密度决定收藏率，文末抛出提问拉互动。',
      },
      twitter: {
        platform: 'twitter', platformName: '推特 / X', primaryFormat: 'pure_text',
        title: `关于 ${clean} 的核心认知：工具只是杠杆，稳定交付才是确定性`,
        candidateTitles: [`90%的人在 ${clean} 上都在做无用功`, `超级个体如何把 ${clean} 做成长期资产`],
        content: `很多人做 ${clean} 拿不到结果，核心卡在低水平勤奋\n\n高手只抓三点：聚焦真实痛点、用自动化工作流压缩体力劳动、日更稳定交付让复利跑起来`,
        secondaryContent: `🧵 深度拆解 ${clean}：\n\n1/5 实测复盘半年，把 4 个底层逻辑讲透，建议 Bookmark 👇\n\n2/5 【误区】把动作当结果，内容缺乏信息增量，读者要的是可抄作业的实战结论\n\n3/5 【解法】工业化流水线：抓真实痛点 + AI 搭骨架 + 注入独家实测经验\n\n4/5 【壁垒】每天交付 70 分作品的复利远大于一年憋一篇神作，完成大于完美\n\n5/5 时代奖励把流程标准化并持续交付的人，觉得有启发欢迎转推关注`,
        tags: ['AI', 'Productivity', 'BuildInPublic', 'Solopreneur'],
        covers: [],
        platformTips: '推特纯文字发布最佳，短推重金句观点，长Thread重结构拆解，末推引导转推与收藏。',
      },
    },
  };
}
