import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Check, ChevronDown, FileDown, Loader2, Plus, ScanLine, ShieldCheck, ShieldAlert, Trash2, BookOpen } from 'lucide-react';
import type { RedactionHit, RedactionReport } from '../../server/services/redaction-gateway';
import type { Group } from '../../server/services/redaction/rules';
import { api, downloadExport, type RuleSummary } from '../api';
import { useToast } from './ToastProvider';

type Field = { label: string; value: string };
interface Props {
  fields: Field[];
  onApply: (values: string[]) => void;
}

function DiffLine({ text, hits, after }: { text: string; hits: RedactionHit[]; after: boolean }) {
  const nodes: React.ReactNode[] = [];
  let cursor = 0, delta = 0;
  for (const hit of hits) {
    const start = hit.column - 1 + delta;
    const fragment = after ? hit.replacement : hit.original;
    nodes.push(text.slice(cursor, start), (
      <mark key={hit.start} className={after ? 'text-success bg-success/15 rounded-sm' : 'text-danger bg-danger/15 rounded-sm'}>
        {fragment}
      </mark>
    ));
    cursor = start + fragment.length;
    delta += fragment.length - (hit.end - hit.start);
  }
  return <div className="min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{nodes}{text.slice(cursor)}</div>;
}

function Dictionary({ summary, onUpdate }: { summary: RuleSummary; onUpdate: (next: RuleSummary) => void }) {
  const [group, setGroup] = useState<Group>('terms');
  const [word, setWord] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const edit = async (action: 'add' | 'remove', index?: number) => {
    setSaving(true); setError('');
    try {
      onUpdate(await api.editRedactionRules({ action, version: summary.version, group, index, word: action === 'add' ? word.trim() : undefined }));
      setWord('');
    } catch (e: any) {
      setError(e.message);
      onUpdate(await api.redactionRules().catch(() => summary));
    } finally { setSaving(false); }
  };
  const entries = summary.entries.filter(e => e.group === group);
  return (
    <div className="border-t border-subtle pt-3 space-y-2">
      <div className="text-secondary">仅写入本机词典。姓名统一替换为 xiaop，其他词按类别编号。</div>
      <div className="flex flex-wrap gap-2">
        <select aria-label="敏感词分类" value={group} onChange={e => { setGroup(e.target.value as Group); setError(''); }}
          className="min-w-0 rounded-lg border border-strong bg-surface text-primary py-1.5 px-2">
          {(Object.keys(summary.groups) as Group[]).map(k =>
            <option key={k} value={k}>{summary.labels[summary.groups[k]]} · {summary.entries.filter(e => e.group === k).length}</option>)}
        </select>
        <input type="password" aria-label="新增本地敏感词" autoComplete="off" value={word} maxLength={96}
          onChange={e => setWord(e.target.value)} placeholder="输入完整词语"
          className="min-w-24 flex-1 rounded-lg border border-strong bg-surface text-primary px-2.5 py-1.5" />
        <button type="button" className="btn-secondary px-2.5 py-1.5 disabled:opacity-50" disabled={saving || word.trim().length < 2}
          onClick={() => edit('add')}><Plus className="w-3.5 h-3.5" />添加</button>
      </div>
      {entries.length > 0 && <div className="flex flex-wrap gap-1.5 max-h-32 overflow-auto">
        {entries.map(e => <button type="button" key={e.index} disabled={saving} onClick={() => edit('remove', e.index)}
          aria-label={'移除本地词条 ' + (e.index + 1)} className="flex items-center gap-2 text-secondary hover:text-danger rounded-lg border border-subtle px-2 py-1">
          <span>#{e.index + 1} {e.hint} · {e.length} 字符</span><Trash2 className="w-3 h-3" />
        </button>)}
      </div>}
      {error && <div role="alert" className="text-danger">{error}</div>}
    </div>
  );
}

export function RedactionGuardPanel({ fields, onApply }: Props) {
  const { showToast } = useToast();
  const [rules, setRules] = useState<RuleSummary>();
  const [open, setOpen] = useState(false);
  const [dictionary, setDictionary] = useState(false);
  const [result, setResult] = useState<{ id: string; report: RedactionReport }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [limit, setLimit] = useState(20);
  const seq = useRef(0);
  const scheduled = useRef<number | undefined>(undefined);
  const values = fields.map(f => f.value);
  const input = values.join('\n\n');
  const id = JSON.stringify([values, rules?.version]);
  const latest = useRef(id);
  latest.current = id;
  const report = result?.id === id ? result.report : undefined;
  const byLine = useMemo(() => {
    const map = new Map<number, RedactionHit[]>();
    for (const hit of report?.hits || []) {
      if (!map.has(hit.line)) map.set(hit.line, []);
      map.get(hit.line)!.push(hit);
    }
    return map;
  }, [report]);
  let line = 1;
  const ranges = fields.map(({ label, value }) => {
    const start = line;
    const length = value.split(/\r\n|\r|\n/).length;
    line += length + 1;
    return { label, start, length };
  });
  const scan = async (apply = false) => {
    window.clearTimeout(scheduled.current);
    const revision = ++seq.current;
    setBusy(true); setError('');
    try {
      const next = await (apply ? api.anonymize(input) : api.scanRedaction(input));
      if (revision !== seq.current || latest.current !== id) return;
      if (!rules) setRules(await api.redactionRules());
      if (revision !== seq.current || latest.current !== id) return;
      setResult({ id, report: next });
      setLimit(20);
      if (apply) {
        if (report?.redactedText !== next.redactedText) {
          setError('词典或内容已变动，请重新核对差异后应用。');
          return;
        }
        // Split by preserved newline counts, never by a magic string that could
        // be part of an untrusted draft. Applying only edits the open form.
        let first = 0;
        const lines = next.redactedText.split('\n');
        const updated = values.map(value => {
          const size = value.split('\n').length;
          const clean = lines.slice(first, first + size).join('\n');
          first += size + 1;
          return clean;
        });
        if (first !== lines.length + 1) throw new Error('行结构变化，已停止应用。');
        onApply(updated);
        showToast('已应用匿名文本，原稿未被覆盖。保存前可继续编辑。', 'success');
      }
    } catch (e: any) {
      if (revision === seq.current) { setResult(undefined); setError(e.message || '本地体检失败。'); }
    } finally { if (revision === seq.current) setBusy(false); }
  };
  useEffect(() => {
    let active = true;
    api.redactionRules().then(r => { if (active) setRules(r); }).catch(() => { if (active) setError('本地词典暂不可用，请重试。'); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    setBusy(false); setError(''); setResult(undefined);
    scheduled.current = input.trim() ? window.setTimeout(() => scan(), 550) : undefined;
    return () => { window.clearTimeout(scheduled.current); seq.current++; };
  }, [id]);

  const level = report?.level;
  const tone = level === 'PASS' ? 'text-success bg-success/10' : level === 'BLOCK' ? 'text-danger bg-danger/10' : 'text-warning bg-warning/10';
  return (
    <section aria-label="脱敏复核" className="min-w-0 rounded-xl border border-subtle bg-surface-subtle text-xs p-3 space-y-2.5">
      <div className="flex flex-wrap gap-2 items-center">
        <div className="flex items-center gap-1.5 font-semibold text-primary">
          {level === 'BLOCK' ? <ShieldAlert className="w-4 h-4 text-danger" /> : <ShieldCheck className="w-4 h-4 text-secondary" />}
          脱敏复核
        </div>
        <span role="status" className={'inline-flex items-center gap-1 font-semibold tabular-nums px-2 py-1 rounded-lg ' + (level ? tone : 'text-muted')}>
          {busy ? <><Loader2 className="w-3 h-3 animate-spin" />检查中</> : level ? level + (report?.hits.length ? ' · ' + report.hits.length + ' 处' : ' · 未命中') : '待检查'}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <button type="button" aria-expanded={dictionary} onClick={() => setDictionary(!dictionary)} className="flex items-center gap-1 text-secondary hover:text-accent px-1.5 py-1.5">
            <BookOpen className="w-3.5 h-3.5" />本地词典
          </button>
          <button type="button" disabled={busy || !input.trim()} onClick={() => { setOpen(true); scan(); }} className="btn-secondary px-2 py-1.5 disabled:opacity-50">
            <ScanLine className="w-3.5 h-3.5" />体检
          </button>
          {Boolean(report?.hits.length) && <button type="button" disabled={busy} onClick={() => scan(true)} className="btn-primary px-2.5 py-1.5 disabled:opacity-50">
            <Check className="w-3.5 h-3.5" />应用匿名文本
          </button>}
        </div>
      </div>
      {error && <div role="alert" className="text-danger">{error}</div>}
      {dictionary && rules && <Dictionary summary={rules} onUpdate={setRules} />}
      {Boolean(report?.hits.length) && <>
        <div className="flex flex-wrap gap-1.5 items-center">
          {Object.entries(report!.counts).map(([k, n]) => <span key={k} className="text-secondary border border-subtle bg-surface rounded-md px-2 py-1">{rules?.labels[k] || k} × {n}</span>)}
          <button type="button" className="ml-auto flex items-center gap-1 py-1 text-accent" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? '收起差异' : '查看差异'}<ChevronDown className={'w-3.5 h-3.5 ' + (open ? 'rotate-180' : '')} />
          </button>
        </div>
        {open && <div className="max-h-80 overflow-auto space-y-2 pr-1">
          <div className="text-muted leading-relaxed">对照原文与匿名稿。访问凭据在原文侧隐藏，图片和音视频内容需另行核对。</div>
          {report!.diff.slice(0, limit).map(row => {
            const field = ranges.find(f => row.line >= f.start && row.line < f.start + f.length);
            const hits = byLine.get(row.line) || [];
            return <div key={row.line} className="rounded-lg border border-subtle bg-surface overflow-hidden">
              <div className="flex flex-wrap items-center gap-2 border-b border-subtle px-2.5 py-1.5 font-medium text-muted">
                {field?.label} · 第 {row.line - (field?.start || 1) + 1} 行
                <span className="text-secondary">{Array.from(new Set(hits.map(h => rules?.labels[h.category] || h.category))).join('、')}</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_16px_minmax(0,1fr)] gap-2 p-2.5 leading-5 text-primary">
                <DiffLine text={row.before} hits={hits} after={false} />
                <ArrowRight className="w-3.5 h-4 text-muted rotate-90 md:rotate-0" />
                <DiffLine text={row.after} hits={hits} after />
              </div>
            </div>;
          })}
          {report!.diff.length > limit && <button type="button" onClick={() => setLimit(n => n + 20)} className="text-accent py-1">再显示 20 行</button>}
        </div>}
      </>}
    </section>
  );
}

export function GuardedDownload({ url, filename, children, className }: { url: string; filename: string; children: React.ReactNode; className: string }) {
  const { showToast } = useToast();
  const [blockedUrl, setBlocked] = useState('');
  const [busy, setBusy] = useState(false);
  const confirmed = blockedUrl === url;
  const run = async () => {
    setBusy(true);
    try { await downloadExport(url, filename, confirmed); setBlocked(''); }
    catch (e: any) {
      if (e.code === 'REDACTION_BLOCKED') setBlocked(url);
      showToast(e.message, 'warning');
    } finally { setBusy(false); }
  };
  return <button type="button" className={className} disabled={busy} onClick={run}>
    {confirmed ? <><FileDown className="w-3.5 h-3.5" /><span>确认留痕并下载匿名副本</span></> : children}
  </button>;
}
