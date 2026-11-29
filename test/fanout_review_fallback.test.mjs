// test/fanout_review_fallback.test.mjs —— 父审换人链的源码守卫（2026-11-28）。
// 真跑证据在 .atw/fanout/20261128-115842/FANOUT.md：--review-lane codex 起不来（os error 5）
// → 自动换到 codebuddy，2 张票、档位 verifiable，reviewWanted/reviewFallbacks 都留了痕。
// 这里守的是「换人链不会被后来的重构悄悄拆掉」：拆掉时行为退化成整批 unreviewed，很难在屏幕上发现。
import assert from 'node:assert';
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../lib/fanout-run.mjs', import.meta.url), 'utf8');
let pass = 0, fail = 0;
function ta(name, fn) { try { fn(); pass += 1; console.log('  ok  ' + name); } catch (e) { fail += 1; console.log('  FAIL ' + name + ' — ' + (e && e.message || e)); } }
console.log('fanout review fallback');

ta('父审是候选链而不是单通道（失败必须能换人）', () => {
  assert.ok(/const reviewCandidates = \(\) =>/.test(src), '没有 reviewCandidates()');
  assert.ok(/for \(const cand of reviewCandidates\(\)\)/.test(src), '没有按候选链循环');
});
ta('每条候选用自己的超时（不许拿上一条的超时去等另一家）', () => {
  assert.ok(/tmoCand/.test(src), '没有 tmoCand');
  assert.ok(/reviewTimeoutFor\(\{ lane: cand/.test(src), 'tmoCand 没按候选 lane 求值');
});
ta('换人必须留痕（from/to/why 进 reviewFallbacks）', () => {
  assert.ok(/reviewFallbacks\.push\(/.test(src), '换人不记账');
  assert.ok(/reviewFallbacks: reviewFallbacks\.slice\(\)/.test(src), 'result 里没有 reviewFallbacks');
  assert.ok(/reviewWanted = reviewLane/.test(src), '没记「本来想用谁」');
});
ta('显式 --review-lane 起不来时不直接抛（抛了换人链就永远走不到）', () => {
  assert.ok(!/if \(opts\.reviewLane\) throw e;/.test(src), '仍在显式通道失败时直接抛错');
  assert.ok(/reviewAsk = null;/.test(src), '起不来的通道没把 reviewAsk 置空交给链');
});
ta('链全失败时把「试过谁、为什么」写进 err', () => {
  assert.ok(/父审换人链全部失败/.test(src), '失败理由里没有试过的通道清单');
});

console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
