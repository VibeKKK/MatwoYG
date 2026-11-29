// test/assay_wire.test.mjs —— assay 接进 fanout 父审前，必须真能省掉父审那一次调用。
// 这个文件只验一件事：反证区判死的产物到底有没有被拦在父审之外。
// 判据接上去却仍每份都送父审 = 白接（和 done 闸门「accept 永远 skip」同一类事故）。
import assert from 'node:assert';
import fs from 'node:fs';
import { runFanout } from '../lib/fanout-run.mjs';

const NL = String.fromCharCode(10);
const goodEvidence = 'EVIDENCE:' + NL + 'lib/fanout-run.mjs:1 import 区在这里，可以核。';
const anchoredFalsify = 'FALSIFY:' + NL + '如果 lib/fanout-run.mjs:1 那行不是 import 而是别的，上面这句就是错的；我数的第 89 个字符如果算错空格，位置会整体偏 1。';
const hollowFalsify = 'FALSIFY:' + NL + '如果我的理解有偏差，那可能不太对。';

const childOf = (falsify) => async () => ({
  ok: true,
  addedText: ['ANSWER: 这道题问的是并发下的竞态。', goodEvidence, falsify].join(NL),
});
const countReview = () => {
  const c = { n: 0 };
  c.ask = async () => { c.n += 1; return { ok: true, addedText: JSON.stringify({ reviews: [{ id: 'child-1', verdict: 'PASS', why: 'lib/fanout-run.mjs:1 核对过' }, { id: 'child-2', verdict: 'PASS', why: 'lib/fanout-run.mjs:1 核对过' }] }) }; };
  return c;
};

let pass = 0, fail = 0;
async function ta(name, fn) { try { await fn(); pass += 1; console.log('  ok  ' + name); } catch (e) { fail += 1; console.log('  FAIL ' + name + ' — ' + (e && e.message || e)); } }
console.log('assay wire');

await ta('反证无锚 → 判死且不送父审（父审调用 0 次）', async () => {
  const c = countReview();
  const r = await runFanout({ task: 't', parts: 2, ask: childOf(hollowFalsify), reviewAsk: c.ask, reviewChunk: 0 });
  assert.strictEqual(c.n, 0, '父审被调用了 ' + c.n + ' 次，说明 assay 没拦住');
  const why = r.reviews.map((x) => String(x.reason || '')).join(' | ');
  assert.ok(/反证区判死/.test(why), '理由里没有判死标记：' + why.slice(0, 200));
});

await ta('反证有锚 → 照旧送父审（不许把好产物也拦掉）', async () => {
  const c = countReview();
  const r = await runFanout({ task: 't', parts: 2, ask: childOf(anchoredFalsify), reviewAsk: c.ask, reviewChunk: 0 });
  assert.ok(c.n > 0, '有锚的产物被拦掉了，父审没被调用');
  const why = r.reviews.map((x) => String(x.reason || '')).join(' | ');
  assert.ok(!/反证区判死/.test(why));
});

await ta('根本没给反证（老通道）→ 只算 warn，照旧送父审', async () => {
  const c = countReview();
  const ask = async () => ({ ok: true, addedText: ['ANSWER: 竞态指多线程交叉执行导致结果不确定。', goodEvidence].join(NL) });
  await runFanout({ task: 't', parts: 2, ask, reviewAsk: c.ask, reviewChunk: 0 });
  assert.ok(c.n > 0, '没给反证就被拦掉了 —— 老通道全灭');
});

await ta('判死的票必须自报是谁拦的（blockedBy: assay）', async () => {
  const c = countReview();
  const r = await runFanout({ task: 't', parts: 2, ask: childOf(hollowFalsify), reviewAsk: c.ask, reviewChunk: 0 });
  const bs = r.reviews.map((x) => x.blockedBy);
  assert.ok(bs.length && bs.every((b) => b === 'assay'), '判死的票没自报来源：' + JSON.stringify(bs));
});

await ta('父审判死标 parent、assay 拦的标 assay —— 两者不能混成一句「顶住」', async () => {
  const reviewAsk = async () => ({ ok: true, addedText: JSON.stringify({ reviews: [
    { id: 'child-1', verdict: 'REVISE', reason: 'lib/fanout-run.mjs:1 这一行不是 import 区' },
    { id: 'child-2', verdict: 'PASS', why: 'lib/fanout-run.mjs:1 核对过' },
  ] }) });
  const r = await runFanout({ task: 't', parts: 2, ask: childOf(anchoredFalsify), reviewAsk, reviewChunk: 0 });
  const byId = {};
  for (const rv of r.reviews) byId[rv.id] = rv;
  assert.strictEqual(byId['child-1'].blockedBy, 'parent', '父审判死没标 parent：' + JSON.stringify(byId['child-1']));
  assert.ok(!byId['child-2'].blockedBy, 'PASS 的票不该有 blockedBy：' + JSON.stringify(byId['child-2']));
});
await ta('源码守卫：父审前必须先过 assay，且只认 REVISE 才拦', () => {
  const src = fs.readFileSync(new URL('../lib/fanout-run.mjs', import.meta.url), 'utf8');
  assert.ok(/import \* as ASSAY from '\.\.\/assay\/index\.mjs'/.test(src), '没有 import assay');
  assert.ok(/ASSAY\.V\.revise/.test(src), '没有按 REVISE 判定');
  assert.ok(/assayChild\(child\)/.test(src), 'gateOne 没有调用 assayChild');
});

console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exitCode = fail ? 1 : 0;