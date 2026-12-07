// test/judge_tree.test.mjs —— G3：置信门控 / 早停 / 树形账。
// 早停的验收点只有一条：机械层说「这批货连位置都对不上」时，父审一次都不许被调用。
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { confidenceGate, earlyStopOf, treeMeta, CONF } from '../lib/judge-tree.mjs';
import { runFanout } from '../lib/fanout-run.mjs';

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass += 1; console.log('  ✓ ' + name); } catch (e) { fail += 1; console.log('  ✗ ' + name + ' — ' + ((e && e.message) || e)); } };
const ta = async (name, fn) => { try { await fn(); pass += 1; console.log('  ✓ ' + name); } catch (e) { fail += 1; console.log('  ✗ ' + name + ' — ' + ((e && e.message) || e)); } };

console.log('confidenceGate');
t('≥90% → 允许加深', () => {
  assert.strictEqual(confidenceGate(0.95).action, 'deepen');
  assert.strictEqual(confidenceGate(CONF.deepen).action, 'deepen', '边界值算加深，不算「差一点」');
});
t('60–90% → 原地补一轮，不加深', () => {
  assert.strictEqual(confidenceGate(0.75).action, 'retry');
  assert.ok(confidenceGate(0.75).why.includes('不加深'));
});
t('<60% → 交人工，不许自动出结论', () => {
  assert.strictEqual(confidenceGate(0.3).action, 'human');
  assert.ok(confidenceGate(0.3).why.includes('人工'));
});
t('null（一条可核行都没有）按 0 处理 —— 空不是满分', () => {
  assert.strictEqual(confidenceGate(null).action, 'human');
  assert.strictEqual(confidenceGate(null).rate, 0);
});

console.log('earlyStopOf');
const foldOf = (total, failed) => ({ verdict: failed ? 'REVISE' : 'PASS', total, failed, passed: total - failed });
t('全过 → 不停', () => {
  const r = earlyStopOf([{ id: 'a', fold: foldOf(3, 0) }, { id: 'b', fold: foldOf(2, 0) }]);
  assert.strictEqual(r.stop, false);
});
t('失败率 80% → 停（默认线）', () => {
  const r = earlyStopOf([{ id: 'a', fold: foldOf(5, 4) }, { id: 'b', fold: foldOf(5, 4) }]);
  assert.strictEqual(r.stop, true);
  assert.strictEqual(r.failRate, 0.8);
});
t('全员没交位置（NOFOLD）→ 停，理由说清楚是「没给位置」而不是「失败率 0」', () => {
  const r = earlyStopOf([{ id: 'a', fold: { verdict: 'NOFOLD', total: 0, failed: 0 } }, { id: 'b', fold: null }]);
  assert.strictEqual(r.stop, true);
  assert.ok(r.why.includes('可核对位置'));
});
t('一个子会话都没有 → 停', () => {
  assert.strictEqual(earlyStopOf([]).stop, true);
});

console.log('treeMeta');
t('depth/depthMax 决定还能不能加深', () => {
  assert.strictEqual(treeMeta({ depth: 0, depthMax: 2 }).canDeepen, true);
  assert.strictEqual(treeMeta({ depth: 2, depthMax: 2 }).canDeepen, false, '到顶就不许再往下长');
  assert.strictEqual(treeMeta({}).canDeepen, true, '默认 depthMax=1：第 0 层还能长到第 1 层（再往下一层才到顶）');
  assert.strictEqual(treeMeta({ depth: 1 }).canDeepen, false, '默认到第 1 层就到顶 —— 不声明 depthMax 就退回单层行为');
});
t('lineage 带上父任务，且不重复追加', () => {
  const a = treeMeta({ parentTaskId: 'P1', lineage: ['P0', 'P1'] });
  assert.deepStrictEqual(a.lineage, ['P0', 'P1']);
  const b = treeMeta({ parentTaskId: 'P1' });
  assert.deepStrictEqual(b.lineage, ['P1']);
});
t('budget 记子会话数 + 退回次数 + 一次父审', () => {
  const m = treeMeta({ children: 3, retries: 2 });
  assert.deepStrictEqual(m.budget, { children: 3, calls: 6, retries: 2 });
});

console.log('runFanout 早停接线');
const BT = String.fromCharCode(96);
const PROBES = [{ lane: 'codebuddy', ready: true, parallel: 6, quality: 'high', roles: ['writer', 'review'] }];
const ISOLATE = { preGate: false, noPreGate: true, speculativeResend: false };

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-tree-'));
  fs.writeFileSync(path.join(dir, 'demo.mjs'), ['// 头', 'export const A = 1;', 'export function b() {', '  return A + 1;', '}', ''].join('\n'));
  return dir;
}

await ta('多数子会话核不过 → 早停，父审一次都没被调用', async () => {
  const dir = fixture();
  // 答案必须写成一句真结论：assay 的反证区会把五个字以内的回答判成「只交了序号/标点」，
  // 那样走的是 mech 票，父审根本轮不到调用 —— 早停就测不出来了。
  const bad = 'ANSWER:\n函数 b 直接把常量 A 加一之后返回，没有做任何边界检查。\nEVIDENCE:\ndemo.mjs:99 ' + BT + '这行根本不存在' + BT;
  const ask = async () => ({ ok: true, addedText: bad });
  let reviewCalls = 0;
  const reviewAsk = async () => { reviewCalls += 1; return { ok: true, addedText: JSON.stringify({ reviews: [] }) }; };
  const r = await runFanout({ cwd: dir, task: 't', parts: 4, lanes: ['codebuddy'], autoLanes: false, probes: PROBES, ask, reviewAsk, reviewChunk: 1, ...ISOLATE });
  assert.strictEqual(reviewCalls, 0, '机械层已经判死的批次不该再花父审的钱，实得 ' + reviewCalls + ' 次');
  assert.ok(r.earlyStop && r.earlyStop.stop, '结果里必须留早停事实');
  assert.strictEqual(String(r.summary.state), 'unreviewed', '没送审就该是 unreviewed，不许写成有结论');
  assert.strictEqual(r.voteRetry.asked, 0, '早停之后不许再去补票（那是把省下的钱花回去）');
  assert.ok(r.reviews.every((rv) => rv.noVote === true));
  assert.ok(String(r.reviews[0].reason).includes('早停'), '理由要写清是谁拦的：' + r.reviews[0].reason);
});

await ta('全过 → 不早停，父审照常被调用', async () => {
  const dir = fixture();
  const good = 'ANSWER:\n函数 b 返回常量 A 加一的结果，实现只有一行，没有边界检查。\nEVIDENCE:\ndemo.mjs:4 ' + BT + '  return A + 1;' + BT;
  const ask = async () => ({ ok: true, addedText: good });
  let reviewCalls = 0;
  const reviewAsk = async () => { reviewCalls += 1; return { ok: true, addedText: JSON.stringify({ reviews: [{ id: 'child-1', verdict: 'PASS', why: 'ok' }, { id: 'child-2', verdict: 'PASS', why: 'ok' }] }) }; };
  const r = await runFanout({ cwd: dir, task: 't', parts: 2, lanes: ['codebuddy'], autoLanes: false, probes: PROBES, ask, reviewAsk, reviewChunk: 0, ...ISOLATE });
  assert.ok(reviewCalls > 0, '一切都核得上时不许省掉父审');
  assert.strictEqual(r.earlyStop, null);
  assert.strictEqual(r.fold.pass, true);
  assert.strictEqual(r.tree.depth, 0);
  assert.strictEqual(r.tree.depthMax, 1, '不声明就是旧行为：只有一层');
});

await ta('树形账进结果：depth/parent/lineage/budget 都能读回来', async () => {
  const dir = fixture();
  const good = 'ANSWER:\n常量 A 的取值是一，导出位置在文件第二行。\nEVIDENCE:\ndemo.mjs:2 ' + BT + 'export const A = 1;' + BT;
  const ask = async () => ({ ok: true, addedText: good });
  const reviewAsk = async () => ({ ok: true, addedText: JSON.stringify({ reviews: [{ id: 'child-1', verdict: 'PASS', why: 'ok' }] }) });
  const r = await runFanout({ cwd: dir, task: 't', parts: 1, lanes: ['codebuddy'], autoLanes: false, probes: PROBES, ask, reviewAsk, reviewChunk: 0, depth: 1, depthMax: 2, parentTaskId: 'P9', ...ISOLATE });
  assert.strictEqual(r.tree.depth, 1);
  assert.strictEqual(r.tree.canDeepen, true);
  assert.deepStrictEqual(r.tree.lineage, ['P9']);
  assert.strictEqual(r.gate.action, 'deepen', '核过率 100% 就该允许加深');
});

console.log('\n' + pass + ' 通过 / ' + fail + ' 失败');
if (fail) process.exit(1);
