// test/stability.test.mjs —— G0 工具的自检。不调通道：只测纯函数与账本形状。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SAMPLES, buildPrompt, excerpt, parseVerdict, summarize, gateOf, format, appendLedger, CONTRACT, LEDGER_REL } from '../tools/stability.mjs';

let pass = 0;
let fail = 0;
const t = (name, fn) => { try { fn(); console.log('  ✓ ' + name); pass++; } catch (e) { console.log('  ✗ ' + name + ' —— ' + (e && e.message)); fail++; } };
const eq = (a, b, msg) => { const A = JSON.stringify(a); const B = JSON.stringify(b); if (A !== B) throw new Error((msg || '不相等') + '：' + A + ' ≠ ' + B); };

const cwd = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

console.log('parseVerdict');
t('why 里带小括号 {} 时不截断', () => {
  const bad = '{"verdict":"SUPPORT","cite":"lib/cite-check.mjs:31","why":"原文第31行确为 export function checkCite(cwd, text, cache, extra = {}) {"}';
  const p = parseVerdict(bad);
  eq(p.verdict, 'SUPPORT');
  if (!p.why.includes('extra = {}')) throw new Error('why 被截断：' + p.why);
});
t('前后有散文也能抠出裁决', () => {
  eq(parseVerdict('前言\n{"verdict":"REJECT","cite":"a.mjs:9","why":"原文是 continue;"}\n后记').verdict, 'REJECT');
});
t('完全没 JSON 时退回裸判定词 + 引文', () => {
  const p = parseVerdict('我觉得 SUPPORT，因为 lib/x.mjs:12 写着');
  eq(p.verdict, 'SUPPORT');
  eq(p.cite, 'lib/x.mjs:12');
});
t('没有判定词就返回 null，不猜', () => {
  eq(parseVerdict('这段代码看起来没问题'), null);
});
t('JSON 里的 verdict 不在三态里不算', () => {
  eq(parseVerdict('{"verdict":"OK","why":"好"}'), null);
});

console.log('excerpt / buildPrompt');
t('真实样本能取到窗口且行号是真的', () => {
  const s = SAMPLES[0];
  const ex = excerpt(cwd, s);
  if (!ex.ok) throw new Error('取不到：' + ex.why);
  const hit = ex.lines.find((l) => l.n === s.line);
  if (!hit) throw new Error('窗口里没有引用行');
  if (!hit.text.includes('checkCite')) throw new Error('引用行内容不对：' + hit.text);
});
t('行号超出文件长度时报 line-out-of-range', () => {
  const ex = excerpt(cwd, { file: 'lib/cite-check.mjs', line: 99999 });
  eq(ex.ok, false);
  eq(ex.why, 'line-out-of-range');
});
t('文件不存在时报 file-missing', () => {
  eq(excerpt(cwd, { file: 'lib/不存在.mjs', line: 1 }).why, 'file-missing');
});
t('prompt 里有声称与真实行号，但不泄露真值', () => {
  const s = SAMPLES[0];
  const p = buildPrompt(cwd, s);
  if (!p.includes(s.claim)) throw new Error('没有 claim');
  if (!p.includes(String(s.line) + ' |')) throw new Error('没有带行号的原文行');
  if (/\bSUPPORT\b[\s\S]*真值/.test(p)) throw new Error('prompt 里出现真值提示');
  if (p.includes('truth')) throw new Error('prompt 泄露 truth 字段');
});

console.log('summarize / gateOf');
const mk = (verdictsPerSample) => ({ rows: verdictsPerSample.map((v, i) => ({ id: i + 1, verdict: v })) });
t('三遍全同才算 stable；有一遍无票就不算', () => {
  const samples = [{ id: 1, truth: 'SUPPORT' }, { id: 2, truth: 'REJECT' }];
  const sum = summarize([mk(['SUPPORT', 'REJECT']), mk(['SUPPORT', 'REJECT']), mk(['SUPPORT', null])], samples);
  eq(sum.stableCount, 1);
  eq(sum.answeredCount, 1);
  eq(sum.stableRate, 0.5);
  eq(sum.flips.length, 1);
  eq(sum.flips[0].id, 2);
});
t('稳定但判错，truthOk 必须是 false', () => {
  const samples = [{ id: 1, truth: 'REJECT' }];
  const sum = summarize([mk(['SUPPORT']), mk(['SUPPORT']), mk(['SUPPORT'])], samples);
  eq(sum.stableCount, 1);
  eq(sum.truthCount, 0);
});
t('三档门控', () => {
  eq(gateOf({ stableRate: 0.95 }).level, 'ok');
  eq(gateOf({ stableRate: 0.75 }).level, 'warn');
  eq(gateOf({ stableRate: 0.4 }).level, 'stop');
  eq(gateOf({ stableRate: 0.6 }).level, 'warn');
  eq(gateOf({ stableRate: 0.9 }).level, 'ok');
});

console.log('appendLedger / format');
t('记账追加一行且带 contract', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stab-'));
  const sum = summarize([mk(['SUPPORT']), mk(['SUPPORT'])], [{ id: 1, truth: 'SUPPORT' }]);
  const p = appendLedger(dir, { contract: CONTRACT, at: 'now', runs: 2, ...sum });
  if (!fs.existsSync(path.join(dir, LEDGER_REL))) throw new Error('账本没建在 ' + p);
  const rows = fs.readFileSync(p, 'utf8').trim().split('\n').map(JSON.parse);
  eq(rows.length, 1);
  eq(rows[0].contract, CONTRACT);
  fs.rmSync(dir, { recursive: true, force: true });
});
t('format 里同时出现稳定率与结论', () => {
  const sum = summarize([mk(['SUPPORT'])], [{ id: 1, truth: 'SUPPORT' }]);
  const s = format(sum, { lane: 'x', wallMs: 1000 });
  if (!s.includes('100.0%')) throw new Error('没打印稳定率');
  if (!s.includes('结论')) throw new Error('没打印结论');
});
t('样本自带 truth 且只允许三态里的两种', () => {
  eq(SAMPLES.length, 16);
  for (const s of SAMPLES) if (!['SUPPORT', 'REJECT'].includes(s.truth)) throw new Error('#' + s.id + ' truth 非法：' + s.truth);
});

console.log('\n' + pass + ' 通过 / ' + fail + ' 失败');
if (fail) process.exit(1);
