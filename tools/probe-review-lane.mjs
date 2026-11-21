// 异源父审通道体检：同一个问题问两条 GUI 通道，看票能不能解析、引文是不是真的在文件里。
import fs from 'node:fs';
import path from 'node:path';
import { parseReviewLoose } from '../lib/review-cli.mjs';
import { resolveAsk } from '../lib/lanes.mjs';

const TARGET = 'owta/lib/economy.mjs';
const text = fs.readFileSync(TARGET, 'utf8');
const lines = text.split(/\r?\n/);
// 挑三条真实存在的行号，构成一份「可判」的小批次
const picks = [
  { id: 'A', line: 115, file: TARGET },
  { id: 'B', line: 87, file: TARGET },
];
const brief = picks.map((p) => '[' + p.id + '] ' + p.file + ':' + p.line + ' → ' + (lines[p.line - 1] || '(空行)')).join('\n');
const prompt = [
  '把下面两份材料当作「子会话的交付」审一遍，只找你确定的反例，不要夸奖。',
  '每条都给 verdict：ACCEPT / REVISE，并抄一行你实际看到的原文（必须逐字，来自上面的行号）。',
  '最后必须只回一个 JSON：{"votes":[{"id":"A","verdict":"ACCEPT|REVISE","quote":"...","note":"..."}]}',
  '',
  '材料：',
  brief,
].join('\n');

const lanes = process.argv.slice(2);
for (const lane of lanes) {
  const t0 = Date.now();
  let out = '', err = null;
  try {
    const ask = resolveAsk(lane);
    const r = await ask(prompt, { cwd: process.cwd(), timeoutMs: 240000, model: undefined, tools: 'Read', maxTurns: 4 });
    out = typeof r === 'string' ? r : (r && (r.text || r.content)) || '';
  } catch (e) { err = String((e && e.message) || e).slice(0, 240); }
  const ms = Date.now() - t0;
  const parsed = out ? parseReviewLoose(out, picks.map((p) => p.id)) : null;
  const votes = (parsed && (parsed.votes || parsed)) || null;
  const shape = Array.isArray(votes) ? votes.map((v) => v && v.id + ':' + v.verdict) : null;
  // 引文核对：quote 必须真出现在文件里（这是 GUI 通道的核心短板）
  let quoteOk = null;
  if (Array.isArray(votes)) {
    quoteOk = votes.map((v) => {
      const q = v && v.quote ? String(v.quote).trim() : '';
      if (!q) return 'empty';
      return text.includes(q) ? 'exact' : 'not-found';
    });
  }
  console.log(JSON.stringify({ lane, ms, ok: !err, err, chars: out.length, shape, quoteOk, rawHead: out.slice(0, 160) }));
}