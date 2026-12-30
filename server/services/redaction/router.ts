import { Router, type Request } from 'express';
import { createRedactor, editRules, PrivacyError, rulesSummary } from '../redaction-gateway.js';
import { release, reviewReport } from './policy.js';

export const auditConfirmed = (req: Request) => (req.method !== 'GET' && req.method !== 'HEAD' && req.body?.redactionConfirmed === true) || req.get('x-redaction-confirm') === 'anonymize';
const maxLength = 1024 * 1024;
export function redactionRouter() {
  const router = Router();
  router.post(['/scan', '/anonymize'], (req, res) => {
    const text = req.body?.text ?? req.body?.content;
    if (typeof text !== 'string') throw new PrivacyError('text 必须是字符串。');
    if (text.length > maxLength) throw new PrivacyError('单次复核上限为 1,048,576 个字符。', 413);
    const redactor = createRedactor();
    const report = redactor.scan(text);
    const verified = report.level === 'PASS' || redactor.scan(report.redactedText).level === 'PASS';
    if (!verified) throw new PrivacyError('复扫仍有风险，已停止返回结果，请检查原文或词典。', 422, 'REDACTION_RESIDUAL');
    res.json({ success: true, ...reviewReport(report) });
  });
  router.get('/rules', (_req, res) => res.json(rulesSummary()));
  router.put('/rules', (req, res) => res.json(editRules(req.body)));
  router.post('/release', (req, res) => {
    const { texts, channel } = req.body || {};
    if (!['clipboard', 'share', 'download'].includes(channel) || !Array.isArray(texts) || !texts.length ||
        texts.length > 100 || texts.some(s => typeof s !== 'string')) throw new PrivacyError('需要指定输出场景和文本列表。');
    if (texts.reduce((n, s) => n + s.length, 0) > maxLength) throw new PrivacyError('输出内容过长。', 413);
    res.json({ success: true, texts: release(channel, texts, auditConfirmed(req)) });
  });
  return router;
}
