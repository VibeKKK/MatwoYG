// 异源父审体检 B：通道级异源做不到（trae 空手 / workbuddy 噪声），改测模型级异源。
import fs from 'node:fs';
import { parseReviewLoose } from '../lib/review-cli.mjs';
import { resolveAsk } from '../lib/lanes.mjs';

const TARGET = 'owta/lib/economy.mjs';
const text = fs.readFileSync(TARGET, 'utf8');
const lines = text.split(/\r?\n/);
const picks = [
  { id: 'A', line: 115, file: TARGET },
  { id: 'B', line: 87, file: TARGET },
];
const brief = picks.map((p) => '[' + p.id + '] ' + p.file + ':' + p.line + ' → ' + (lines[p.line - 1] || '(空行)')).join('\n');
const prompt = [
  '把下面两份材料当作「子会话的交付」审一遍，只找你确定的反例，不要夸奖。',
  '每条给 verdict：ACCEPT / REVISE。',
  '最后只回一个 JSON：{"votes":[{"id":"A","verdict":"ACCEPT|REVISE","note":"短评"}]}',
  '',
  '材料：',
  brief,
].join('\n');

const models = process.argv.slice(2);
for (const m of models) {
  const t0 = Date.now();
  let out = '', err = null;
  try {
    const ask = resolveAsk('codebuddy');
    const r = await ask(prompt, { cwd: process.cwd(), timeoutMs: 180000, model: m, tools: 'Read', maxTurns: 3 });
    out = typeof r === 'string' ? r : (r && (r.text || r.content)) || '';
  } catch (e) { err = String((e && e.message) || e).slice(0, 200); }
  const parsed = out ? parseReviewLoose(out, picks.map((p) => p.id)) : null;
  const votes = (parsed && (parsed.votes || parsed)) || null;
  console.log(JSON.stringify({ model: m, ms: Date.now() - t0, chars: out.length, err, shape: Array.isArray(votes) ? votes.map((v) => v && v.id + ':' + v.verdict) : null, head: out.replace(/\s+/g, ' ').slice(0, 140) }));
}