// 红点回头：测判据，不测真闸门（真闸门由 gate 自己的测试负责，这里跑它只会让测试慢十倍）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redPointsOf, taskFromRed, formatRedloop, runRedloop, rulerTouched, MAX_ROUNDS, RULER_FILES, REDLOOP_CONTRACT } from '../lib/redloop.mjs';

const gate = (steps) => ({ ok: false, steps });

test('红点只取「红了且没被跳过」的步骤，key 不含耗时', () => {
  const g = gate([
    { name: 'closure', ok: true, ms: 12, detail: 'ok' },
    { name: 'syntax', ok: false, ms: 345, detail: '2 个文件语法错' },
    { name: 'e2e', ok: false, skip: true, ms: 0, detail: '没人定义过它' },
  ]);
  const red = redPointsOf(g);
  assert.equal(red.length, 1);
  assert.equal(red[0].step, 'syntax');
  assert.ok(!/345/.test(red[0].detail), '耗时不能进 detail：否则每轮 key 都变，永远判不出「没改善」');
  assert.equal(red[0].key.length, 12);
});

test('同一个红点两次算出来的 key 一致（这是「两轮没变」的唯一判据）', () => {
  const a = redPointsOf(gate([{ name: 'closure', ok: false, ms: 10, detail: '缺 lib/x.mjs' }]));
  const b = redPointsOf(gate([{ name: 'closure', ok: false, ms: 999, detail: '缺  lib/x.mjs ' }]));
  assert.equal(a[0].key, b[0].key);
});

test('任务书里必须写清「不许改什么」——否则它会把断言改成通过', () => {
  const t = taskFromRed([{ step: 'closure', detail: '缺 lib/x.mjs', key: 'k' }], { allowWrite: false });
  assert.ok(/不许改/.test(t));
  assert.ok(t.includes('test/'));
  for (const f of RULER_FILES) assert.ok(t.includes(f), '任务书要逐条点名尺子：' + f);
  assert.ok(/只出「该怎么改」/.test(t), '缺省不许它动手');
  const t2 = taskFromRed([{ step: 'closure', detail: 'x', key: 'k' }], { allowWrite: true });
  assert.ok(/可以改实现文件/.test(t2));
});

test('红点为空就没有任务书', () => {
  assert.equal(taskFromRed([]), null);
  assert.equal(taskFromRed(null), null);
});

test('缺省不派活：跑真闸门红了也只停在 advised-only，并且落账', () => {
  // 造一个一定红的仓：闭包里有个文件没进 git（用 tmp 仓太慢，直接用本仓 —— 它现在就有未跟踪文件）
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'redloop-'));
  fs.writeFileSync(path.join(cwd, 'atwo.mjs'), "import './lib/x.mjs';" + String.fromCharCode(10));
  fs.mkdirSync(path.join(cwd, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'lib', 'x.mjs'), 'export const x = 1;' + String.fromCharCode(10));
  const r = runRedloop({ cwd, rounds: 1, skipTests: true, record: false });
  assert.equal(r.contract, REDLOOP_CONTRACT);
  assert.equal(r.green, false);
  assert.equal(r.stopReason, 'advised-only');
  assert.ok(r.history[0].red.length >= 1);
  assert.ok(/--apply/.test(r.next));
});

test('落账写在 .atw/redloop/<stamp>.jsonl，一行一轮', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'redloop-rec-'));
  fs.writeFileSync(path.join(cwd, 'atwo.mjs'), "import './lib/x.mjs';" + String.fromCharCode(10));
  fs.mkdirSync(path.join(cwd, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'lib', 'x.mjs'), 'export const x = 1;' + String.fromCharCode(10));
  const r = runRedloop({ cwd, rounds: 1, skipTests: true });
  assert.ok(r.recorded && r.recorded.startsWith('.atw/redloop/'), '账要落盘：' + r.recorded);
  const rows = fs.readFileSync(path.join(cwd, r.recorded), 'utf8').split(String.fromCharCode(10)).filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(rows.length, r.history.length);
  assert.ok(rows[0].red.length >= 1);
});

test('formatRedloop 说清停在哪、为什么停', () => {
  const out = formatRedloop({ green: false, stopReason: 'no-progress', rounds: 2, maxRounds: 3, history: [{ round: 1, red: [{ step: 'closure', detail: '缺 x' }], result: 'dispatched' }, { round: 2, red: [{ step: 'closure', detail: '缺 x' }], result: 'no-progress' }], next: '换人换思路', recorded: '.atw/redloop/a.jsonl' });
  assert.ok(/no-progress/.test(out));
  assert.ok(/换人换思路/.test(out));
  assert.ok(/\[closure\]/.test(out));
});

test('轮数上限：默认 3，硬顶 9（无上限 = 无限烧钱自我说服）', () => {
  assert.equal(MAX_ROUNDS, 3);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'redloop-max-'));
  fs.writeFileSync(path.join(cwd, 'atwo.mjs'), "import './lib/x.mjs';" + String.fromCharCode(10));
  fs.mkdirSync(path.join(cwd, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'lib', 'x.mjs'), 'export const x = 1;' + String.fromCharCode(10));
  const r = runRedloop({ cwd, rounds: 99, skipTests: true, record: false });
  assert.equal(r.maxRounds, 9);
});

test('尺子清单里有闸门、断言、契约 —— 少了任何一个它都能自己给自己发合格证', () => {
  for (const f of ['lib/gate.mjs', 'assay/tests.mjs', 'vm/oracle-contract.json']) assert.ok(RULER_FILES.includes(f), f);
});
