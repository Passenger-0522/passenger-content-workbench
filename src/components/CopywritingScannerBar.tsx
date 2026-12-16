import React, { useState, useMemo } from 'react';
import { ShieldCheck, ShieldAlert, Wand2, Sparkles, CheckCircle2, AlertTriangle, ChevronDown, ChevronUp, Flame } from 'lucide-react';
import { api } from '../api';
import { CopywritingCheckReport } from '../types';
import { useToast } from './ToastProvider';

const BLACKLIST = ['说白了', '说穿了', '先说结论', '总而言之', '换句话说', '不得不说', '不可否认', '值得深思'];
const CONTRAST_RE = /(?:从来不是|绝非|并非|不是)[^，,。！!？?\n]{1,60}[，,\s]*(?:而是|却是)|与其说是?[^，,。！!？?\n]{1,60}[，,\s]*不如说是?/;
const DOMESTIC = new Set(['xiaohongshu', 'xhs', 'douyin', 'channels']);
const LEAD_RE = /https?:\/\/|www\.|\.(?:com|cn|club|net|org|io|ai|me|cc|top|xyz)\b|(?:微信|vx|v信|wx)\s*[:：号]?\s*[A-Za-z][-_A-Za-z0-9]{4,}|(?:微信号|vx号|wx号)\s*[:：]?\s*[-_A-Za-z0-9]{5,}|加微|知识站|课程站|文档库|飞书|去主页|主页.{0,8}(?:搜|看|找)|评论区.{0,8}(?:链接|领|拿)|评论区领|点链接|戳链接/i;
const OVERSEAS_RE = /Claude|Codex|ChatGPT|GPT-?\d|Gemini|Anthropic|OpenAI|DeepSeek/gi;
const WIDE_RE = /[\u1100-\u11ff\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]|\p{Extended_Pictographic}/u;

const PILL_TONES = {
  ok: 'bg-surface text-success border-subtle',
  err: 'bg-danger/10 text-danger border-subtle font-semibold',
  warn: 'bg-warning/10 text-warning border-subtle',
  muted: 'bg-surface text-muted border-subtle',
};

const Pill: React.FC<{ tone: keyof typeof PILL_TONES; title?: string; children: React.ReactNode }> = ({ tone, title, children }) => (
  <span title={title} className={`px-1.5 py-0.5 rounded text-[11px] tabular-nums border ${PILL_TONES[tone]}`}>{children}</span>
);

function xWeight(text: string): number {
  let w = 0;
  for (const ch of text.replace(/https?:\/\/\S+/g, () => { w += 23; return ''; })) w += WIDE_RE.test(ch) ? 2 : 1;
  return w;
}

interface CopywritingScannerBarProps {
  content: string;
  onChangeContent: (cleaned: string) => void;
  platform?: string;
  format?: string;
  compact?: boolean;
}

export const CopywritingScannerBar: React.FC<CopywritingScannerBarProps> = ({
  content, onChangeContent, platform = 'x', format = 'short_post', compact = false,
}) => {
  const { showToast } = useToast();
  const [cleaning, setCleaning] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [report, setReport] = useState<CopywritingCheckReport | null>(null);
  const [open, setOpen] = useState(false);

  const isDomestic = DOMESTIC.has(platform);
  const isShortX = platform === 'x' && (format === 'short_post' || format === 'quote');

  const stats = useMemo(() => {
    const t = (content || '').trim();
    const periods = (t.match(/。/g) || []).length;
    const dashes = (t.match(/——|—/g) || []).length;
    const contrast = CONTRAST_RE.test(t);
    const badWords = BLACKLIST.filter(w => t.includes(w));
    const leadOrLink = isDomestic && t.length > 0 && LEAD_RE.test(t);
    const overseas = isDomestic && t.length > 0 ? Array.from(new Set(t.match(OVERSEAS_RE) || [])) : [];
    const lines = t.split(/\r?\n/).map(l => l.trim()).filter(l => l && !/^(?:https?:\/\/|[a-z0-9-]+\.[a-z]{2,}\/)/i.test(l) && !l.startsWith('#'));
    const shortLines = lines.filter(l => l.length < 26).length;
    const fragmented = lines.length >= 4 && shortLines >= 3 && shortLines / lines.length >= 0.6;
    const critical = +Boolean(periods) + +Boolean(dashes) + +contrast + +Boolean(badWords.length) + +leadOrLink + +Boolean(overseas.length);
    return {
      chars: t.length, xw: platform === 'x' ? xWeight(t) : 0, periods, dashes, contrast, badWords,
      leadOrLink, overseas, paras: t ? t.split(/\n\s*\n/).filter(p => p.trim()).length : 0, fragmented, critical,
    };
  }, [content, platform, isDomestic]);

  const handleClean = async (wocaoLead = false) => {
    if (!content.trim()) return showToast('请先输入需要净化的文案', 'warning');
    setCleaning(true);
    try {
      const res = await api.cleanCopywriting(content, { platform, format, mergeFragmentedLines: true, wocaoLead });
      onChangeContent(res.cleaned);
      setReport(res.report);
      showToast(res.fixedItems.length ? `铁律净化完成：${res.fixedItems.join(' · ')}` : '当前文案已 100% 符合专属铁律，无需改动', res.fixedItems.length ? 'success' : 'info');
    } catch (err: any) { showToast(err.message || '铁律净化失败', 'error'); }
    finally { setCleaning(false); }
  };

  const handleDetect = async () => {
    if (!content.trim()) return showToast('请先输入需要检测的文案', 'warning');
    setDetecting(true);
    try {
      const res = await api.checkCopywriting(content, { platform, format, checkOnline: true });
      setReport(res.report);
      setOpen(true);
    } catch (err: any) { showToast(err.message || '朱雀检测执行失败', 'error'); }
    finally { setDetecting(false); }
  };

  const scoreCls = !report ? '' : report.aiScore < 35 && report.passedBlacklist
    ? 'bg-success/10 text-success border-subtle'
    : report.aiScore < 60 && report.passedBlacklist
    ? 'bg-warning/10 text-warning border-subtle'
    : 'bg-danger/10 text-danger border-subtle';

  return (
    <div className="rounded-xl border border-subtle bg-surface-subtle p-2.5 space-y-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-secondary mr-0.5">
            {stats.critical === 0 ? <ShieldCheck className="w-3.5 h-3.5 text-success" /> : <ShieldAlert className="w-3.5 h-3.5 text-danger" />}铁律守卫
          </span>
          <Pill tone={stats.periods === 0 ? 'ok' : 'err'}>{stats.periods === 0 ? '✓ 零句号' : `✗ 句号×${stats.periods}`}</Pill>
          <Pill tone={stats.dashes === 0 ? 'ok' : 'err'}>{stats.dashes === 0 ? '✓ 零破折号' : `✗ 破折号×${stats.dashes}`}</Pill>
          <Pill tone={!stats.contrast ? 'ok' : 'err'}>{!stats.contrast ? '✓ 无伪反转' : '✗ 禁“不是…而是…”'}</Pill>
          {stats.badWords.length > 0 && <Pill tone="err">✗ 拉黑词：{stats.badWords.join('/')}</Pill>}
          {isDomestic && stats.leadOrLink && <Pill tone="err" title="国内平台严禁外链、微信号及硬引流话术">✗ 含引流/外链</Pill>}
          {isDomestic && stats.overseas.length > 0 && <Pill tone="err" title="建议替换为 Agent、CC、AI 等代称">✗ 禁海外模型词: {stats.overseas.join('/')}</Pill>}
          {isDomestic && !stats.leadOrLink && !stats.overseas.length && <Pill tone="ok">✓ 过审防限流</Pill>}
          {stats.fragmented && <Pill tone="warn">疑似碎行（建议2~3饱满段）</Pill>}
          {stats.chars > 0 && (
            <Pill tone={isShortX && stats.xw > 280 ? 'warn' : 'muted'}>
              {platform === 'x' ? `X权重 ${stats.xw}${isShortX ? '/280' : ''} · ${stats.chars}字` : `${stats.chars}字`} · {stats.paras}段
            </Pill>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {platform === 'x' && !compact && (
            <button type="button" onClick={() => handleClean(true)} disabled={cleaning || !content.trim()} className="px-2 py-1 rounded-lg bg-surface hover:bg-surface-hover text-secondary border border-subtle text-[11px] font-medium flex items-center gap-1 disabled:opacity-40">
              <Flame className="w-3 h-3 text-secondary" />卧槽化净化
            </button>
          )}
          <button type="button" onClick={() => handleClean(false)} disabled={cleaning || !content.trim()} className="px-2.5 py-1 btn-primary text-[11px] disabled:opacity-40">
            <Wand2 className="w-3 h-3" />{cleaning ? '净化中...' : '一键铁律净化'}
          </button>
          <button type="button" onClick={handleDetect} disabled={detecting || !content.trim()} className="px-2.5 py-1 rounded-lg bg-surface-subtle hover:bg-surface-hover text-accent border border-subtle text-[11px] font-medium flex items-center gap-1 disabled:opacity-40">
            <Sparkles className="w-3 h-3 text-accent" />
            {detecting ? '扫描中...' : report ? `朱雀 ${report.aiScore}%` : '朱雀AI检测'}
            {report && (open ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />)}
          </button>
        </div>
      </div>

      {report && open && (
        <div className="pt-2 border-t border-subtle space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className={`px-2 py-0.5 rounded tabular-nums font-bold text-[11px] border ${scoreCls}`}>AI 概率 {report.aiScore}% · 合规分 {report.complianceScore}</span>
              <span className="text-[11px] text-secondary">{report.riskLabel}</span>
            </div>
            <button type="button" onClick={() => setOpen(false)} className="text-[11px] text-muted hover:text-secondary">收起报告</button>
          </div>
          {report.highRiskSentences.length > 0 && (
            <div className="space-y-1">
              <div className="text-[11px] font-semibold text-danger">标红疑似机器句（手改以下 {report.highRiskSentences.length} 句即可大幅降权防限流）：</div>
              {report.highRiskSentences.map((s, idx) => (
                <div key={idx} className="p-2 rounded-lg bg-danger/10 border border-subtle text-[11px]">
                  <div className="text-danger font-medium"><span className="tabular-nums text-danger mr-1.5">[{s.probability}%]</span>{s.text}</div>
                  {s.issues.length > 0 && <div className="text-[11px] text-secondary">诱因：{s.issues.join('；')}</div>}
                </div>
              ))}
            </div>
          )}
          {report.suggestions.length > 0 && (
            <div className="flex flex-col gap-1 text-[11px] text-muted bg-surface-subtle p-2 rounded-lg border border-subtle">
              {report.suggestions.map((sug, i) => (
                <div key={i} className="flex items-start gap-1.5">
                  {report.passedBlacklist && report.aiScore < 35
                    ? <CheckCircle2 className="w-3.5 h-3.5 text-success shrink-0 mt-0.5" />
                    : <AlertTriangle className="w-3.5 h-3.5 text-warning shrink-0 mt-0.5" />}
                  <span>{sug}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
