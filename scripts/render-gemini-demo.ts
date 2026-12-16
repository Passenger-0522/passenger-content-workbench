import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import 'dotenv/config';
import { synthesizeGeminiSpeech } from '../server/services/geminiTts.js';
import { getFfmpegPath } from '../server/services/video.js';

const WORKSPACE_ROOT = path.resolve(import.meta.dirname, '..');
const FFMPEG = getFfmpegPath() || '/Users/liangxiaoling/Documents/Playground/bin/ffmpeg';
const FFPROBE = [
  '/Users/liangxiaoling/Documents/Playground/bin/ffprobe',
  '/opt/homebrew/bin/ffprobe',
  '/usr/local/bin/ffprobe'
].find(p => fs.existsSync(p)) || 'ffprobe';

const CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BUILD_DIR = path.join(WORKSPACE_ROOT, 'data', 'media', 'demo_build');
const FRAMES_DIR = path.join(BUILD_DIR, 'frames');
const AUDIO_DIR = path.join(BUILD_DIR, 'audio');
const OUTPUT_MP4 = path.join(WORKSPACE_ROOT, 'docs', '个人内容工作台实战演示-Gemini真人口播版.mp4');

const DEMO_VOICE = process.env.DEMO_VOICE || 'Puck';
const DEMO_STYLE =
  process.env.DEMO_STYLE ||
  '干脆利落、自然松弛的年轻技术博主口吻，中英术语发音纯正，语速明快不拿腔拿调';

const CDP_PORT = 9362;
const FPS = 15;

// 6-scene voiceover & subtitle script (strictly zero stage-directions inside text per Gemini 3.8 TTS spec)
const SCENES = [
  {
    id: 's0_intro',
    stepBadge: '总览 · 个人内容工作台 × 麦田分发',
    subtitle: '升级后的个人内容工作台：从 3 秒记灵感到 6 大平台自动填表，一分钟看懂全流程',
    voice: '这是升级后的个人内容工作台 <short pause> 从三秒记灵感到六大平台自动填表，带你一分钟跑通全流程'
  },
  {
    id: 's1_capture',
    stepBadge: 'STEP 1 / 4 · 3秒闪念与链接速记 (⌘J)',
    subtitle: '任意页面按 ⌘J 呼出闪念速记，粘贴好文链接或吐槽，自动识别链接并生成母稿项目',
    voice: '平时看到好文章或突发灵感，随时按快捷键呼出闪念速记 <short pause> 粘贴内容就能自动识别链接并生成母稿项目'
  },
  {
    id: 's2a_twitter_dirty',
    stepBadge: 'STEP 2 / 4 · 推特主战场 · 铁律实时拦截',
    subtitle: '切到推特主战场粘贴初稿，铁律守卫 0 毫秒标红句号、破折号、伪反转与 AI 套话',
    voice: '切到推特主战场，粘贴一段带有句号、破折号和说教反转的初稿 <short pause> 铁律守卫会立刻标红拦截'
  },
  {
    id: 's2b_twitter_clean',
    stepBadge: 'STEP 2 / 4 · 卧槽化净化 + 朱雀 AI 检测',
    subtitle: '点击「卧槽化净化」瞬间清零违禁项，朱雀检测 AI 概率直降至 5%，一键即可去 X 发推',
    voice: '点一下卧槽化净化，违禁词与句号瞬间清零 <short pause> 再点朱雀检测，AI 概率直降到百分之五，直接就能去发推'
  },
  {
    id: 's3_projects_gzh',
    stepBadge: 'STEP 3 / 4 · 项目工坊 · 公众号富文本与真人口播',
    subtitle: '进入项目工坊搜出母稿，一键切换公众号绿标富文本排版，还能直接调用 Gemini 3.8 配音',
    voice: '长文多发就进项目工坊，搜出母稿 <short pause> 切到微信公众号即可预览绿标富文本排版，还能一键生成真人口播'
  },
  {
    id: 's4_maitian',
    stepBadge: 'STEP 4 / 4 · 麦田 6 平台自动填表与涨粉监控',
    subtitle: '一键送入麦田多平台分发，编译 publish.json 拉起专用 Chrome 自动填表，每日回收真实数据',
    voice: '最后点送入麦田多平台填表，勾选六个平台编译工程包 <short pause> 拉起隔离浏览器自动填好表单，还能回收真实粉丝与播放数据'
  }
];

async function generateGeminiAudioSegments() {
  console.log(`🎙️ 正在调用 Gemini 3.8 Flash TTS (音色: ${DEMO_VOICE}) 生成 6 段真人口播音轨...`);
  const results = [];
  for (let i = 0; i < SCENES.length; i++) {
    const sc = SCENES[i];
    const rawWav = path.join(AUDIO_DIR, `${sc.id}_raw.wav`);
    const ttsRes = await synthesizeGeminiSpeech({
      text: sc.voice,
      voice: DEMO_VOICE,
      style: DEMO_STYLE,
      model: 'gemini-3.8-flash-tts',
      outputFilePath: rawWav
    });

    if (!ttsRes.success || !fs.existsSync(rawWav)) {
      throw new Error(ttsRes.error || `生成第 ${i + 1} 段语音失败`);
    }

    const paddedWav = path.join(AUDIO_DIR, `${sc.id}_padded.wav`);
    execFileSync(FFMPEG, [
      '-y',
      '-i', rawWav,
      '-af', 'apad=pad_dur=0.35',
      '-ar', '44100',
      '-ac', '2',
      paddedWav,
      '-loglevel', 'error'
    ]);

    const durStr = execFileSync(FFPROBE, [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      paddedWav
    ]).toString().trim();

    const duration = parseFloat(durStr);
    const frames = Math.max(15, Math.round(duration * FPS));
    const exactDur = (frames / FPS).toFixed(4);
    const syncedWav = path.join(AUDIO_DIR, `${sc.id}_synced.wav`);

    execFileSync(FFMPEG, [
      '-y',
      '-i', paddedWav,
      '-af', `apad=whole_dur=${exactDur}`,
      '-t', exactDur,
      '-ar', '44100',
      '-ac', '2',
      syncedWav,
      '-loglevel', 'error'
    ]);

    console.log(
      `  ✓ [${sc.id}] ${exactDur}s (${frames} 帧 | 通道: ${ttsRes.authMode === 'vertex_express' ? 'Vertex $100 额度' : ttsRes.authMode})`
    );
    results.push({ ...sc, duration: parseFloat(exactDur), frames, wavPath: syncedWav });
  }
  return results;
}

function httpGetJson(url: string): Promise<any> {
  return new Promise((resolve, reject) => {
    http.get(url, res => {
      let data = '';
      res.on('data', c => (data += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          reject(e);
        }
      });
    }).on('error', reject);
  });
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

class CdpSession {
  ws: WebSocket;
  seq = 1;
  pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

  constructor(wsUrl: string) {
    this.ws = new WebSocket(wsUrl);
  }
  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject as any, { once: true });
    });
    this.ws.addEventListener('message', (ev: any) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
  }
  send(method: string, params: Record<string, any> = {}): Promise<any> {
    const id = this.seq++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression: string): Promise<any> {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true
    });
    return res?.result?.value;
  }
  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

const HUD_INIT_JS = `
(() => {
  if (document.getElementById('__demo_hud_root')) return;
  const root = document.createElement('div');
  root.id = '__demo_hud_root';
  root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Noto Sans SC",sans-serif;overflow:hidden;';

  root.innerHTML = \`
    <div id="__demo_step_pill" style="position:absolute;top:18px;right:22px;padding:8px 16px;border-radius:999px;background:rgba(15,18,28,0.92);border:1px solid rgba(99,102,241,0.55);box-shadow:0 8px 24px rgba(0,0,0,0.55);color:#e2e8f0;font-size:13px;font-weight:700;letter-spacing:0.3px;display:flex;align-items:center;gap:8px;backdrop-filter:blur(10px);">
      <span style="width:8px;height:8px;border-radius:999px;background:#fbbf24;box-shadow:0 0 10px #fbbf24;display:inline-block;"></span>
      <span id="__demo_step_text"></span>
    </div>

    <div id="__demo_sub_wrap" style="position:absolute;left:50%;bottom:24px;transform:translateX(-50%);max-width:86%;padding:11px 24px;border-radius:16px;background:rgba(10,12,18,0.90);border:1px solid rgba(148,163,184,0.28);box-shadow:0 14px 36px rgba(0,0,0,0.72);color:#f8fafc;font-size:18px;font-weight:600;line-height:1.45;text-align:center;white-space:nowrap;backdrop-filter:blur(12px);">
      <span id="__demo_sub_text"></span>
    </div>

    <div id="__demo_cursor" style="position:absolute;left:800px;top:450px;width:28px;height:28px;transform:translate(-3px,-2px);filter:drop-shadow(0 4px 10px rgba(0,0,0,0.65));">
      <svg viewBox="0 0 28 28" width="28" height="28" fill="none">
        <path d="M4 3L12.5 24L15.8 15.8L24 12.5L4 3Z" fill="#f97316" stroke="#ffffff" stroke-width="2.2" stroke-linejoin="round"/>
      </svg>
    </div>

    <div id="__demo_ripple" style="position:absolute;left:800px;top:450px;width:48px;height:48px;margin-left:-24px;margin-top:-24px;border-radius:999px;border:3px solid #fbbf24;background:rgba(251,191,36,0.22);opacity:0;transform:scale(0.3);"></div>

    <div id="__demo_intro_card" style="position:absolute;inset:0;background:radial-gradient(circle at 50% 40%, rgba(30,27,75,0.88), rgba(9,11,17,0.94));display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;opacity:0;transition:none;">
      <div style="padding:6px 16px;border-radius:999px;background:rgba(245,158,11,0.16);border:1px solid rgba(245,158,11,0.45);color:#fbbf24;font-size:13px;font-weight:700;letter-spacing:1px;">GEMINI 3.8 NATIVE AUDIO · LIVE WALKTHROUGH</div>
      <div style="font-size:38px;font-weight:800;color:#ffffff;letter-spacing:-0.5px;text-align:center;">⚡ 个人内容工作台 × 麦田多平台分发</div>
      <div style="font-size:17px;color:#cbd5e1;max-width:680px;text-align:center;">3秒闪念入库 · 推特卧槽体铁律与朱雀 5% 检测 · Gemini 真人口播 · 6大平台自动填表</div>
    </div>
  \`;
  document.body.appendChild(root);

  window.__demoHud = {
    cx: 800,
    cy: 450,
    setBanner(step, sub) {
      document.getElementById('__demo_step_text').textContent = step || '';
      document.getElementById('__demo_sub_text').textContent = sub || '';
    },
    setCursor(x, y) {
      this.cx = x;
      this.cy = y;
      const c = document.getElementById('__demo_cursor');
      c.style.left = x + 'px';
      c.style.top = y + 'px';
    },
    setRipple(x, y, progress) {
      const r = document.getElementById('__demo_ripple');
      if (progress <= 0 || progress >= 1) {
        r.style.opacity = '0';
        return;
      }
      r.style.left = x + 'px';
      r.style.top = y + 'px';
      r.style.opacity = String(1 - progress);
      r.style.transform = 'scale(' + (0.35 + progress * 1.35) + ')';
    },
    setIntroOpacity(op) {
      const card = document.getElementById('__demo_intro_card');
      card.style.opacity = String(Math.max(0, Math.min(1, op)));
    }
  };
})();
`;

async function main() {
  fs.rmSync(FRAMES_DIR, { recursive: true, force: true });
  fs.rmSync(AUDIO_DIR, { recursive: true, force: true });
  fs.mkdirSync(FRAMES_DIR, { recursive: true });
  fs.mkdirSync(AUDIO_DIR, { recursive: true });

  const scenes = await generateGeminiAudioSegments();
  const profileDir = '/tmp/workbench-gemini-demo-chrome-' + Date.now();
  fs.mkdirSync(profileDir, { recursive: true });

  console.log('🎬 正在启动 1920x1080 高清浏览器录制实机画面...');
  const chromeProc = spawn(
    CHROME_BIN,
    [
      '--headless=new',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profileDir}`,
      '--window-size=1600,900',
      '--hide-scrollbars',
      '--no-first-run',
      '--no-default-browser-check',
      process.env.WORKBENCH_URL || 'http://localhost:5173/'
    ],
    { stdio: 'ignore' }
  );

  let cdp: CdpSession | null = null;
  let globalFrameIdx = 0;

  try {
    let targets: any = null;
    for (let i = 0; i < 30; i++) {
      await sleep(300);
      try {
        targets = await httpGetJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
        if (Array.isArray(targets) && targets.find(t => t.type === 'page')) break;
      } catch {}
    }
    const pageTarget = targets?.find((t: any) => t.type === 'page');
    if (!pageTarget) {
      throw new Error('无法连接本地工作台页面 (请确认 npm run dev 正在 http://localhost:5173 运行)');
    }
    cdp = new CdpSession(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1600,
      height: 900,
      deviceScaleFactor: 1.2,
      mobile: false
    });

    await sleep(1800);
    await cdp.eval(HUD_INIT_JS);

    let curX = 820;
    let curY = 460;

    async function snapFrame() {
      const shot = await cdp!.send('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 90
      });
      const frameFile = path.join(
        FRAMES_DIR,
        `frame_${String(globalFrameIdx++).padStart(5, '0')}.jpg`
      );
      fs.writeFileSync(frameFile, Buffer.from(shot.data, 'base64'));
    }

    async function holdFrames(count: number) {
      for (let i = 0; i < count; i++) {
        await snapFrame();
      }
    }

    const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

    async function moveCursorFrames(targetX: number, targetY: number, frameCount: number) {
      const startX = curX;
      const startY = curY;
      for (let i = 1; i <= frameCount; i++) {
        const p = easeInOut(i / frameCount);
        const nx = Math.round(startX + (targetX - startX) * p);
        const ny = Math.round(startY + (targetY - startY) * p);
        await cdp!.eval(`window.__demoHud.setCursor(${nx}, ${ny})`);
        await snapFrame();
      }
      curX = targetX;
      curY = targetY;
    }

    async function findCenterByText(selector: string, textIncludes: string) {
      return await cdp!.eval(`(() => {
        const els = [...document.querySelectorAll(${JSON.stringify(selector)})];
        const target = els.find(el => {
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 && (el.innerText || el.textContent || '').includes(${JSON.stringify(textIncludes)});
        });
        if (!target) return null;
        const r = target.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })()`);
    }

    async function findCenterBySelector(selector: string) {
      return await cdp!.eval(`(() => {
        const target = document.querySelector(${JSON.stringify(selector)});
        if (!target) return null;
        const r = target.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })()`);
    }

    async function moveAndClickText(
      selector: string,
      textIncludes: string,
      moveFrames = 10,
      rippleFrames = 6,
      waitMsAfterClick = 180
    ) {
      const pt = await findCenterByText(selector, textIncludes);
      if (pt) {
        await moveCursorFrames(pt.x, pt.y, moveFrames);
        await cdp!.eval(`(() => {
          const els = [...document.querySelectorAll(${JSON.stringify(selector)})];
          const target = els.find(el => {
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0 && (el.innerText || el.textContent || '').includes(${JSON.stringify(textIncludes)});
          });
          if (target) target.click();
        })()`);
        if (waitMsAfterClick > 0) await sleep(waitMsAfterClick);
        for (let i = 1; i <= rippleFrames; i++) {
          await cdp!.eval(`window.__demoHud.setRipple(${pt.x}, ${pt.y}, ${(i / rippleFrames).toFixed(2)})`);
          await snapFrame();
        }
        await cdp!.eval(`window.__demoHud.setRipple(0, 0, 0)`);
        return moveFrames + rippleFrames;
      }
      return 0;
    }

    async function typeIntoReactControl(selector: string, fullText: string, frameBudget: number, isTextarea = true) {
      const pt = await findCenterBySelector(selector);
      let used = 0;
      if (pt) {
        const moveCnt = Math.min(8, Math.floor(frameBudget * 0.25));
        await moveCursorFrames(pt.x, pt.y, moveCnt);
        used += moveCnt;
      }
      const typeFrames = Math.max(6, frameBudget - used);
      const protoName = isTextarea ? 'HTMLTextAreaElement' : 'HTMLInputElement';
      for (let i = 1; i <= typeFrames; i++) {
        const sliceLen = Math.max(1, Math.round((fullText.length * i) / typeFrames));
        const sub = fullText.slice(0, sliceLen);
        await cdp!.eval(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return;
          el.focus();
          const setter = Object.getOwnPropertyDescriptor(window.${protoName}.prototype, 'value').set;
          setter.call(el, ${JSON.stringify(sub)});
          el.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await snapFrame();
      }
      return used + typeFrames;
    }

    async function setBanner(scene: { stepBadge: string; subtitle: string }) {
      await cdp!.eval(
        `window.__demoHud && window.__demoHud.setBanner(${JSON.stringify(scene.stepBadge)}, ${JSON.stringify(scene.subtitle)})`
      );
    }

    // SCENE 0
    {
      const sc = scenes[0];
      await setBanner(sc);
      const introHold = Math.min(24, Math.floor(sc.frames * 0.35));
      const fadeFrames = 10;
      await cdp.eval(`window.__demoHud.setIntroOpacity(1)`);
      await holdFrames(introHold);
      for (let i = 1; i <= fadeFrames; i++) {
        await cdp.eval(`window.__demoHud.setIntroOpacity(${(1 - i / fadeFrames).toFixed(2)})`);
        await snapFrame();
      }
      const remain = sc.frames - introHold - fadeFrames;
      if (remain > 12) {
        await moveCursorFrames(540, 315, 12);
        await holdFrames(remain - 12);
      } else if (remain > 0) {
        await holdFrames(remain);
      }
    }

    // SCENE 1
    {
      const sc = scenes[1];
      await setBanner(sc);
      let used = 0;
      used += await moveAndClickText('button', '闪念灵感与链接速记', 10, 5, 150);
      const sampleIdea = '实测用 MCP 打通多平台自动分发闭环，效率直接翻倍 https://github.com/CzzzzzzJ/mdldm-maitian';
      const typeBudget = Math.min(36, Math.max(18, Math.floor((sc.frames - used) * 0.55)));
      used += await typeIntoReactControl('textarea[placeholder*="随手粘贴"]', sampleIdea, typeBudget, true);
      const pauseBeforeClose = Math.max(6, sc.frames - used - 12);
      await holdFrames(pauseBeforeClose);
      used += pauseBeforeClose;
      used += await moveAndClickText('button', '关闭', 7, 5, 120);
      if (sc.frames > used) await holdFrames(sc.frames - used);
    }

    // SCENE 2A
    {
      const sc = scenes[2];
      await setBanner(sc);
      let used = 0;
      used += await moveAndClickText('button', '推特主战场', 10, 5, 250);
      const dirtyTweet = '说白了，商业的本质从来不是技术多牛逼，而是算力成本跑赢补贴——这一点非常值得深思。\nhttps://github.com/example/mcp-agent';
      const typeBudget = Math.min(42, Math.max(20, Math.floor((sc.frames - used) * 0.6)));
      used += await typeIntoReactControl('textarea[placeholder*="默认首推"]', dirtyTweet, typeBudget, true);
      const pillPt = await findCenterByText('span', '铁律守卫');
      if (pillPt && sc.frames - used > 12) {
        await moveCursorFrames(pillPt.x + 120, pillPt.y, 10);
        used += 10;
      }
      if (sc.frames > used) await holdFrames(sc.frames - used);
    }

    // SCENE 2B
    {
      const sc = scenes[3];
      await setBanner(sc);
      let used = 0;
      used += await moveAndClickText('button', '卧槽化净化', 10, 6, 350);
      await holdFrames(12);
      used += 12;
      used += await moveAndClickText('button', '朱雀', 9, 6, 350);
      if (sc.frames > used) await holdFrames(sc.frames - used);
      await cdp.eval(`(() => {
        const el = document.querySelector('textarea[placeholder*="默认首推"]');
        if (el) {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
          setter.call(el, '');
          el.dispatchEvent(new Event('input', { bubbles: true }));
        }
      })()`);
    }

    // SCENE 3
    {
      const sc = scenes[4];
      await setBanner(sc);
      let used = 0;
      used += await moveAndClickText('button', '项目与多平台工坊', 10, 5, 250);
      used += await typeIntoReactControl('input[placeholder*="搜索项目标题"]', 'Helium10', 14, false);
      used += await moveAndClickText('h4', 'Helium10 MCP', 8, 5, 180);
      used += await moveAndClickText('button', '微信公众号', 10, 5, 180);
      used += await moveAndClickText('button', '公众号富文本预览', 9, 5, 200);
      if (sc.frames > used) await holdFrames(sc.frames - used);
    }

    // SCENE 4
    {
      const sc = scenes[5];
      await setBanner(sc);
      let used = 0;
      let clicked = await moveAndClickText('button', '送入麦田', 10, 5, 350);
      if (!clicked) {
        clicked = await moveAndClickText('button', '麦田多平台分发', 10, 5, 350);
      }
      used += clicked;
      await holdFrames(16);
      used += 16;

      const scrollFrames = Math.min(35, Math.max(15, Math.floor((sc.frames - used) * 0.45)));
      for (let i = 1; i <= scrollFrames; i++) {
        const y = Math.round(easeInOut(i / scrollFrames) * 560);
        await cdp.eval(`window.scrollTo(0, ${y})`);
        await snapFrame();
      }
      used += scrollFrames;

      if (sc.frames > used) {
        await holdFrames(sc.frames - used);
      }
    }

    console.log(`✅ 已采集 ${globalFrameIdx} 帧 1080P 画面，正在使用 FFmpeg 压制高保真音视频...`);

    const concatTxt = path.join(AUDIO_DIR, 'concat.txt');
    fs.writeFileSync(
      concatTxt,
      scenes.map(s => `file '${s.wavPath}'`).join('\n'),
      'utf8'
    );
    const fullAudioWav = path.join(AUDIO_DIR, 'full_voiceover.wav');
    execFileSync(FFMPEG, [
      '-y',
      '-f', 'concat',
      '-safe', '0',
      '-i', concatTxt,
      '-c', 'copy',
      fullAudioWav,
      '-loglevel', 'error'
    ]);

    fs.mkdirSync(path.dirname(OUTPUT_MP4), { recursive: true });
    execFileSync(FFMPEG, [
      '-y',
      '-framerate', String(FPS),
      '-i', path.join(FRAMES_DIR, 'frame_%05d.jpg'),
      '-i', fullAudioWav,
      '-c:v', 'libx264',
      '-preset', 'fast',
      '-crf', '20',
      '-r', '30',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-shortest',
      '-movflags', '+faststart',
      OUTPUT_MP4,
      '-loglevel', 'error'
    ]);

    const stat = fs.statSync(OUTPUT_MP4);
    const finalDur = execFileSync(FFPROBE, [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      OUTPUT_MP4
    ]).toString().trim();

    console.log(`🎉 Gemini 3.8 真人口播版教程成片已生成！`);
    console.log(`   时长: ${parseFloat(finalDur).toFixed(1)}s | 体积: ${(stat.size / 1024 / 1024).toFixed(2)} MB`);
    console.log(`   路径: ${OUTPUT_MP4}`);
  } finally {
    if (cdp) cdp.close();
    try {
      chromeProc.kill('SIGKILL');
    } catch {}
    fs.rmSync(profileDir, { recursive: true, force: true });
    fs.rmSync(FRAMES_DIR, { recursive: true, force: true });
  }
}

main().catch(err => {
  console.error('❌ 录制失败:', err?.message || err);
  process.exit(1);
});
