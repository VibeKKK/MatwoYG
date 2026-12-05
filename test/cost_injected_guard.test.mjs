import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

let n = 0; let bad = 0;
const t = async (name, fn) => { n += 1; try { await fn(); console.log('  ok ' + name); } catch (e) { bad += 1; console.log('  ✗ ' + name + ' —— ' + (e && e.message)); } };

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-cost-'));

await t('injected 默认不落账（宿主代跑，不是花钱的通道）', async () => {
  const C = await import('../lib/taskcost.mjs');
  const r = C.appendCost(TMP, { lane: 'injected', kind: 'fanout-review', taskId: 'x', tokensIn: 7000, tokensOut: 68 });
  assert.equal(r.skipped, true, '必须明确报 skipped，不能假装写成功');
  const file = path.join(TMP, 'memory', 'cost.jsonl');
  assert.equal(fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '', '', '账本里不该多出这一行');
});

await t('真通道照常落账（guard 不能误伤 production）', async () => {
  const C = await import('../lib/taskcost.mjs');
  const r = C.appendCost(TMP, { lane: 'codebuddy', kind: 'fanout-child', taskId: 'x', tokensIn: 7000, tokensOut: 68 });
  assert.equal(r.ok, true);
  assert.ok(!r.skipped);
  const rows = fs.readFileSync(path.join(TMP, 'memory', 'cost.jsonl'), 'utf8').split('\n').filter(Boolean);
  assert.equal(rows.length, 1);
});

await t('要记宿主成本时开 ATWO_INJECTED_COST=1 仍能落账', async () => {
  const C = await import('../lib/taskcost.mjs');
  process.env.ATWO_INJECTED_COST = '1';
  const r = C.appendCost(TMP, { lane: 'injected', kind: 'fanout-review', taskId: 'x', tokensIn: 10, tokensOut: 2 });
  delete process.env.ATWO_INJECTED_COST;
  assert.equal(r.ok, true);
  assert.ok(!r.skipped, '开了开关就该记 —— 否则宿主 token 永远不计成本');
});

await t('父审是 injected 的产物不能算 verifiable（自己判自己不是可核）', async () => {
  const I = await import('../lib/artifact-index.mjs');
  const selfJudged = { judged: true, counts: { PASS: 2, REVISE: 0 }, reviewLane: 'injected' };
  assert.equal(I.tierOf(selfJudged), 'prose-only', '自判产物没有可核引文，只能落 prose-only');
  const real = { judged: true, counts: { PASS: 2, REVISE: 0 }, reviewLane: 'qoder' };
  assert.equal(I.tierOf(real), 'verifiable', '真通道判过才算可核');
});

await t('幽灵账迁移后：账本里不再有 injected 行，原文件留在 .bak 与分析档', async () => {
  const ROOT = path.resolve(path.dirname(decodeURIComponent(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1')), '..');
  const rows = fs.readFileSync(path.join(ROOT, 'memory', 'cost.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(rows.filter((r) => r.lane === 'injected').length, 0, '账本里不许再有 injected 行');
  assert.ok(fs.existsSync(path.join(ROOT, 'memory', 'cost.injected-phantom.jsonl')), '移出去的行必须留档，不能销毁证据');
});

console.log('');
if (bad) { console.log('失败 ' + bad + ' / ' + n); process.exit(1); }
console.log('全过 ' + n + ' / ' + n);
