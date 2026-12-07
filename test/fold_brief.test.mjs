// test/fold_brief.test.mjs —— G4：父审读折叠表（不读原文），并能完整退回旧行为。
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { briefChildren, briefOfChild, briefSummary, rowLine } from '../lib/fold-brief.mjs';
import { runFanout } from '../lib/fanout-run.mjs';

let pass = 0, fail = 0;
const t = (n, f) => { try { f(); pass++; console.log('  ✓ ' + n); } catch (e) { fail++; console.log('  ✗ ' + n + ' — ' + ((e && e.message) || e)); } };
const ta = async (n, f) => { try { await f(); pass++; console.log('  ✓ ' + n); } catch (e) { fail++; console.log('  ✗ ' + n + ' — ' + ((e && e.message) || e)); } };
const BT = String.fromCharCode(96);

// 形状照抄 foldOne 的返回：字段名是 items，不是 rows —— 读错字段不会报错，只会静默显示「没给位置」。
const kid = (id, items, extra = {}) => ({
  id, lane: 'deepseek', answer: '结论有点长的解释 ' + 'x'.repeat(200), evidence: '',
  fold: { child: id, items, total: items.length, passed: items.filter((r) => r.ok).length, failed: items.filter((r) => !r.ok).length, verdict: items.length ? (items.every((r) => r.ok) ? 'PASS' : 'REVISE') : 'NOFOLD' },
  ...extra,
});

console.log('rowLine');
t('核过写成「位置 ✓ 片段」', () => {
  assert.strictEqual(rowLine({ file: 'a.mjs', line: 3, excerpt: 'return 1;', ok: true }), 'a.mjs:3 ✓ 「return 1;」');
});
t('核不过必须带原因，excerpt-elsewhere 带真实行号', () => {
  const s = rowLine({ file: 'a.mjs', line: 30, excerpt: 'nope', ok: false, why: 'excerpt-elsewhere', at: 7 });
  assert.ok(s.includes('✗') && s.includes('excerpt-elsewhere@7'), s);
});

console.log('briefOfChild');
t('用 items 里的行，显示核过比例', () => {
  const s = briefOfChild(kid('child-1', [{ file: 'a.mjs', line: 3, excerpt: 'x', ok: true }, { file: 'a.mjs', line: 4, excerpt: 'y', ok: false, why: 'excerpt-missing' }]));
  assert.ok(s.includes('1/2 行核得上'), s);
  assert.ok(s.includes('a.mjs:3 ✓'), s);
  assert.ok(s.includes('a.mjs:4 ✗ excerpt-missing'), s);
});
t('没给位置写成「一行位置都没给」，不是「0/0」', () => {
  const s = briefOfChild(kid('child-2', []));
  assert.ok(s.includes('一行位置都没给'), s);
});
t('行太多时截断并说清还剩多少', () => {
  const items = Array.from({ length: 20 }, (_, i) => ({ file: 'a.mjs', line: i + 1, excerpt: 'e' + i, ok: true }));
  const s = briefOfChild(kid('child-3', items), { maxRows: 5 });
  assert.ok(s.includes('另有 15 行没列出'), s);
});

console.log('briefSummary');
t('汇总行能一眼读出整体核过率', () => {
  const b = briefSummary([kid('child-1', [{ file: 'a.mjs', line: 1, excerpt: 'x', ok: true }]), kid('child-2', [])]);
  assert.strictEqual(b.rows, 1);
  assert.strictEqual(b.noPos, 1);
  assert.ok(b.line.includes('1/1 行核得上'), b.line);
});

console.log('runFanout：表 vs 原文');
const PROBES = [{ lane: 'codebuddy', ready: true, parallel: 6, quality: 'high', roles: ['writer', 'review'] }];
const ISOLATE = { preGate: false, noPreGate: true, speculativeResend: false, voteRetry: false, fixRounds: 0 };
const RAW_TAG = '原始产物里的独特句子_zx9';
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-brief-'));
  fs.writeFileSync(path.join(dir, 'demo.mjs'), ['// 头', 'export const A = 1;', 'export function b() {', '  return A + 1;', '}', ''].join('\n'));
  return dir;
}
// RAW_TAG 故意埋在 220 字之后：折叠表只留结论首行，tail 不该跟着进去。
const answer = () => 'ANSWER:\n函数 b 返回常量 A 加一，实现只有一行，没有边界检查。' + 'x'.repeat(240) + RAW_TAG + '\nEVIDENCE:\ndemo.mjs:4 ' + BT + '  return A + 1;' + BT;

await ta('depthMax=2 → 父审收到的是折叠表，不是原始产物', async () => {
  const dir = fixture();
  let prompt = '';
  const r = await runFanout({
    cwd: dir, task: 't', parts: 1, lanes: ['codebuddy'], autoLanes: false, probes: PROBES,
    ask: async () => ({ ok: true, addedText: answer() }),
    reviewAsk: async (p) => { prompt = String(p); return { ok: true, addedText: JSON.stringify({ reviews: [{ id: 'child-1', verdict: 'PASS', why: 'ok' }] }) }; },
    reviewChunk: 0, depthMax: 2, ...ISOLATE,
  });
  assert.strictEqual(r.reviewFromFold, true);
  assert.ok(prompt.includes('可核:'), '父审提示里必须有折叠表的核过行');
  assert.ok(prompt.includes('demo.mjs:4 ✓'), '必须给位置与核对结果');
  assert.ok(!prompt.includes(RAW_TAG), '原始产物正文不该再进父审 —— 否则「只读表」是假的');
  assert.strictEqual(r.brief.rows, 1);
});

await ta('默认（depthMax=1）→ 一个字都不改，父审照样读原文', async () => {
  const dir = fixture();
  let prompt = '';
  const r = await runFanout({
    cwd: dir, task: 't', parts: 1, lanes: ['codebuddy'], autoLanes: false, probes: PROBES,
    ask: async () => ({ ok: true, addedText: answer() }),
    reviewAsk: async (p) => { prompt = String(p); return { ok: true, addedText: JSON.stringify({ reviews: [{ id: 'child-1', verdict: 'PASS', why: 'ok' }] }) }; },
    reviewChunk: 0, ...ISOLATE,
  });
  assert.strictEqual(r.reviewFromFold, false);
  assert.strictEqual(r.brief, null);
  assert.ok(prompt.includes(RAW_TAG), '旧路径必须还能看到原文');
  assert.ok(!prompt.includes('可核:'), '旧路径不许混进折叠表措辞');
});

await ta('reviewFromFold:false 在树形态下也能强制读原文（对照用）', async () => {
  const dir = fixture();
  let prompt = '';
  const r = await runFanout({
    cwd: dir, task: 't', parts: 1, lanes: ['codebuddy'], autoLanes: false, probes: PROBES,
    ask: async () => ({ ok: true, addedText: answer() }),
    reviewAsk: async (p) => { prompt = String(p); return { ok: true, addedText: JSON.stringify({ reviews: [{ id: 'child-1', verdict: 'PASS', why: 'ok' }] }) }; },
    reviewChunk: 0, depthMax: 3, reviewFromFold: false, ...ISOLATE,
  });
  assert.strictEqual(r.reviewFromFold, false);
  assert.ok(prompt.includes(RAW_TAG));
});

console.log('\n' + pass + ' 通过 / ' + fail + ' 失败');
if (fail) process.exit(1);
