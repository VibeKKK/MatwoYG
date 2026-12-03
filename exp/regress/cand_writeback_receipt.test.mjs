// 判官候选：55a80a3f「回执不再自相矛盾」。
// 修复前 formatPatchResult 只看 r.apply 有没有，从不看 ok，且「合：git apply」无条件打印；
// 修复后：已合入时括号里说「已合入工作区，未提交」，也不再教人再合一次。
// 这条 commit 没有新增导出 —— 它改的是已导出函数 formatPatchResult 的体内，
// 所以判官直接 import 那个既有导出即可，不需要先造接缝。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatPatchResult } from '../../lib/writeback.mjs';

const base = (extra = {}) => ({
  elapsedMs: 49200,
  patchPaths: ['memory/patch/a.patch'],
  parts: [{ index: 1, ok: true, patchPath: 'memory/patch/a.patch', changed: [{ path: 'lib/x.mjs' }], tests: { skipped: true } }],
  ...extra,
});

test('已合入：括号里说已合入，不再说「主仓库未改动」', () => {
  const out = formatPatchResult(base({ apply: { ok: true } }));
  assert.match(out, /已合入工作区，未提交/);
  assert.doesNotMatch(out, /主仓库未改动/);
});

test('未合入：括号里说主仓库未改动', () => {
  const out = formatPatchResult(base());
  assert.match(out, /主仓库未改动/);
  assert.doesNotMatch(out, /已合入工作区/);
});

test('合并失败不算已合入（apply.ok === false）', () => {
  const out = formatPatchResult(base({ apply: { ok: false, reason: 'conflict' } }));
  assert.match(out, /主仓库未改动/);
});

test('已合入时不再提示「合：git apply」', () => {
  const applied = formatPatchResult(base({ apply: { ok: true } }));
  const notApplied = formatPatchResult(base());
  assert.doesNotMatch(applied, /合：git apply/);
  assert.match(notApplied, /合：git apply/);
});

test('同一份输入不许自相矛盾：括号与 apply 结论必须一致', () => {
  for (const ok of [true, false, undefined]) {
    const out = formatPatchResult(base(ok === undefined ? {} : { apply: { ok } }));
    const saysApplied = /已合入工作区/.test(out);
    const saysUntouched = /主仓库未改动/.test(out);
    assert.equal(saysApplied && saysUntouched, false, `ok=${ok} 时两句话同时出现：\n${out}`);
  }
});
