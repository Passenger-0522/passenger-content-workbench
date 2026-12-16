import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { GoogleGenAI } from '@google/genai';
import { db } from '../db.js';

export type GeminiVoiceName =
  | 'Puck' | 'Zephyr' | 'Kore' | 'Aoede' | 'Charon' | 'Fenrir' | 'Leda' | 'Orus' | 'Laomedeia' | string;

export interface SynthesizeTtsOptions {
  text: string;
  voice?: GeminiVoiceName;
  style?: string;
  model?: 'gemini-3.8-flash-tts' | 'gemini-3.8-flash-lite-tts';
  apiKeyOverride?: string;
  outputFilePath?: string;
}

export interface SynthesizeTtsResult {
  success: boolean;
  audioPath?: string;
  audioUrl?: string;
  durationSec?: number;
  voice?: string;
  modelUsed?: string;
  authMode?: 'vertex_express' | 'ai_studio' | 'cli_keyring';
  error?: string;
}

const DEFAULT_STYLE = '干脆利落、自然松弛的年轻技术博主口吻，中英术语发音纯正，不拿腔拿调';
const FFPROBE_BINS = ['/Users/liangxiaoling/Documents/Playground/bin/ffprobe', '/opt/homebrew/bin/ffprobe', '/usr/local/bin/ffprobe'];

function toWavBuffer(rawBuf: Buffer, mimeType = ''): Buffer {
  if (rawBuf.length >= 12 && rawBuf.subarray(0, 4).toString('ascii') === 'RIFF' && rawBuf.subarray(8, 12).toString('ascii') === 'WAVE') {
    return rawBuf;
  }
  const sampleRate = parseInt(mimeType.match(/rate=(\d+)/i)?.[1] || '24000', 10);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + rawBuf.length, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sampleRate, 24); h.writeUInt32LE(sampleRate * 2, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(rawBuf.length, 40);
  return Buffer.concat([h, rawBuf]);
}

function probeAudioDuration(wavPath: string): number | undefined {
  const probeBin = FFPROBE_BINS.find(p => fs.existsSync(p));
  if (probeBin) {
    try {
      const d = parseFloat(execFileSync(probeBin, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', wavPath]).toString().trim());
      if (!Number.isNaN(d)) return Number(d.toFixed(2));
    } catch {}
  }
  try {
    const sz = fs.statSync(wavPath).size;
    if (sz > 44) return Number(((sz - 44) / 48000).toFixed(2));
  } catch {}
  return undefined;
}

const okResult = (
  audioPath: string, voice: string, modelUsed: string, authMode: SynthesizeTtsResult['authMode']
): SynthesizeTtsResult => ({
  success: true, audioPath, audioUrl: `/api/assets/synthesized/${path.basename(audioPath)}`,
  durationSec: probeAudioDuration(audioPath), voice, modelUsed, authMode,
});

/** Synthesize speech with Gemini 3.8 Flash TTS (Vertex Express `AQ...`, AI Studio `AIza...`, or local CLI keyring). */
export async function synthesizeGeminiSpeech(options: SynthesizeTtsOptions): Promise<SynthesizeTtsResult> {
  const cleanText = (options.text || '').trim();
  if (!cleanText) return { success: false, error: '配音台词不能为空' };

  const apiKey = (options.apiKeyOverride || db.getSettings().geminiApiKey || process.env.GEMINI_API_KEY || '').trim();
  const voice = options.voice || 'Puck';
  const style = (options.style || DEFAULT_STYLE).trim();
  const preferredModel = options.model || 'gemini-3.8-flash-tts';

  const synthDir = path.join(db.getDataDir(), 'media', 'synthesized');
  fs.mkdirSync(synthDir, { recursive: true });
  const targetPath = options.outputFilePath || path.join(synthDir, `tts_${Date.now()}_${voice.toLowerCase()}.wav`);

  if (!apiKey) {
    const cliBin = path.join(process.env.HOME || '', '.local/bin/gemini-api');
    if (fs.existsSync(cliBin)) {
      try {
        execFileSync(cliBin, ['tts', cleanText, '--voice', voice, '--out', targetPath], { stdio: 'pipe', timeout: 45000 });
        if (fs.existsSync(targetPath)) return okResult(targetPath, voice, 'gemini-3.8-flash-tts', 'cli_keyring');
      } catch (e: any) {
        if ((e?.stderr?.toString() || e?.stdout?.toString() || '').includes('ACCESS_TOKEN_TYPE_UNSUPPORTED')) {
          return { success: false, error: '检测到您在 gemini-api CLI 中配置的是 Google Cloud Vertex Express 密钥 (AQ... 开头)，CLI 仅支持 AI Studio 密钥。请点击工作台左下角「⚙️ 设置」，将该 AQ... 密钥粘贴到「Gemini API Key」保存，工作台后端已原生支持直接调用 Vertex Express 抵扣您的 $100 额度！' };
        }
      }
    }
    return { success: false, error: '尚未在工作台中配置 Gemini API Key。请点击左下角「⚙️ 设置」填入您的 AQ... (Google Cloud $100 赠金密钥) 或 AIza... (AI Studio 密钥)。' };
  }

  try {
    if (apiKey.startsWith('AQ') || !apiKey.startsWith('AIza')) {
      const ai = new GoogleGenAI({ vertexai: true, apiKey });
      let lastErr: any = null;
      for (const mdl of new Set([preferredModel, 'gemini-3.8-flash-lite-tts'])) {
        for (const withMeta of [true, false]) {
          try {
            const resp = await ai.models.generateContent({
              model: mdl,
              contents: [{ role: 'user', parts: [{ text: cleanText, ...(withMeta && style ? ({ speechMetadata: { style } } as any) : {}) } as any] }],
              config: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
            });
            const part = resp?.candidates?.[0]?.content?.parts?.find((p: any) => p?.inlineData?.data);
            if (part?.inlineData?.data) {
              fs.writeFileSync(targetPath, toWavBuffer(Buffer.from(part.inlineData.data, 'base64'), part.inlineData.mimeType || ''));
              return okResult(targetPath, voice, mdl, 'vertex_express');
            }
          } catch (err: any) {
            lastErr = err;
            if (!/speechMetadata|speech_metadata|Unknown name/.test(String(err?.message || ''))) break;
          }
        }
      }
      throw lastErr || new Error('Vertex AI Express Mode 未返回音频数据');
    }

    const ai = new GoogleGenAI({ apiKey });
    const interaction: any = await ai.interactions.create({
      model: preferredModel,
      input: [{ type: 'user_input', content: [{ type: 'text', text: cleanText, annotations: style ? [{ type: 'speech_metadata', style }] : undefined } as any] }],
      response_format: { type: 'audio' } as any,
      generation_config: { speech_config: [{ voice }] } as any,
      store: false,
    });
    const stepAudio = interaction?.steps?.filter((s: any) => s?.type === 'model_output')
      ?.flatMap((s: any) => s?.content || [])?.filter((c: any) => c?.type === 'audio' && c?.data)?.pop();
    const audioBlock = interaction?.output_audio?.data ? interaction.output_audio : stepAudio;
    if (!audioBlock?.data) throw new Error('Gemini 3.8 TTS 未返回音频数据');

    fs.writeFileSync(targetPath, toWavBuffer(Buffer.from(audioBlock.data, 'base64'), audioBlock.mime_type || 'audio/wav'));
    return okResult(targetPath, voice, preferredModel, 'ai_studio');
  } catch (err: any) {
    return { success: false, error: `Gemini 语音合成失败: ${err?.message || String(err)}` };
  }
}
