import fs from 'fs';
import path from 'path';
import { callGemini } from './gemini.js';
import { db, PersonaProfile } from '../db.js';
import { autoCleanCopywriting } from './copywritingGuard.js';

const cwd = process.cwd();
const RULE_PATHS = [
  path.resolve(cwd, '.agents/rules/copywriting-tone-blacklist.md'),
  path.resolve(cwd, '.agents/skills/humanizer-zh/SKILL.md'),
  path.resolve(cwd, '.agents/skills/lieflat-less-ai-tone/SKILL.md'),
];
const VOICE_PROFILE_PATH = path.resolve(cwd, 'persona/voice_profile.md');

export function getSkillDocument(): string {
  return RULE_PATHS.filter(p => fs.existsSync(p)).map(p => fs.readFileSync(p, 'utf-8')).join('\n\n---\n\n');
}

export function getVoiceProfileDocument(): string {
  try {
    return fs.existsSync(VOICE_PROFILE_PATH) ? fs.readFileSync(VOICE_PROFILE_PATH, 'utf-8') : '';
  } catch {
    return '';
  }
}

export interface CleanReport {
  rulesChecked: number;
  originalWordCount: number;
  newWordCount: number;
  appliedTone: string;
  fixedItems?: string[];
  engine?: 'deterministic_guard' | 'llm_humanizer_plus_guard';
}

export async function cleanWithLessAiTone(
  content: string,
  customPersona?: PersonaProfile
): Promise<{ polished: string; report: CleanReport }> {
  if (!content?.trim()) {
    return {
      polished: '',
      report: { rulesChecked: 14, originalWordCount: 0, newWordCount: 0, appliedTone: '无内容', fixedItems: [], engine: 'deterministic_guard' },
    };
  }

  const persona = customPersona || db.getPersona();
  const fallback = (suffix: string) => {
    const { cleaned, fixedItems } = autoCleanCopywriting(content, { mergeFragmentedLines: true });
    return {
      polished: cleaned,
      report: { rulesChecked: 14, originalWordCount: content.length, newWordCount: cleaned.length, appliedTone: `${persona.toneStyle}（${suffix}）`, fixedItems, engine: 'deterministic_guard' as const },
    };
  };

  if (process.env.ENABLE_MODEL_API !== 'true') return fallback('本地铁律净化');

  const systemPrompt = `你是中文去AI味编辑，严格遵守最高铁律：
1. 严禁“不是…而是…”及变体（从来不是/绝非/并非/与其说…不如说…），直接大白话陈述核心事实
2. 正文绝对零中文句号「。」、绝对零破折号「——」「—」
3. 严禁滥用感叹号；杜绝诗歌式碎行，保持 2~3 个自然连贯段落
4. 永久拉黑：说白了/说穿了/先说结论/总而言之/换句话说/不得不说/不可否认/值得深思
5. 信息守恒：保留原文全部事实与数据，直接输出改写正文，不加前言解释`;

  const voiceDoc = getVoiceProfileDocument();
  const userPrompt = `${voiceDoc ? `【创作者专属风格指南】：\n${voiceDoc}\n\n` : ''}【创作者人设基调】：${persona.toneStyle}\n【待净化文案】：\n${content}\n\n请直接输出净化后全文：`;

  try {
    const rawPolished = await callGemini(userPrompt, systemPrompt, 0.3);
    const { cleaned, fixedItems } = autoCleanCopywriting(rawPolished.trim(), { mergeFragmentedLines: false });
    return {
      polished: cleaned,
      report: { rulesChecked: 14, originalWordCount: content.length, newWordCount: cleaned.length, appliedTone: persona.toneStyle, fixedItems, engine: 'llm_humanizer_plus_guard' },
    };
  } catch {
    return fallback('本地铁律兜底');
  }
}
