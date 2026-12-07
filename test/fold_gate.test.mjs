// test/fold_gate.test.mjs —— G2 机械核验接线：核得上放行、核不过退回改、空折叠不算合格。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { foldInstruction, verifyAnswer, verifyWithRepair, preGate, foldStats } from '../lib/fold-gate.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foldgate-'));
const file = 'demo.mjs';
fs.writeFileSync(path.join(dir, file), ['// 头注释', 'export const A = 1;', 'export function b() {', '  return A + 1;', '}', ''].join('\n'));

const good = 'b 返回 A+1 —— ' + file + ':4 `  return A + 1;`\n' + file + ':3 `export function b() {`';
const bad = 'b 返回 A+1 —— ' + file + ':4 `完全不一样的原文`';
const nofold = 'b 返回 A+1，具体在哪一行我也说不清。';

let pass = 0;
let fail = 0;
const t = (name, fn) => {
  try { fn(); console.log('  ok  ' + name); pass++; } catch (e) { console.log('  FAIL ' + name + ' :: ' + (e && e.message)); fail++; }
};
const ta = async (name, fn) => {
  try { await fn(); console.log('  ok  ' + name); pass++; } catch (e) { console.log('  FAIL ' + name + ' :: ' + (e && e.message)); fail++; }
};

t('提示词要求每条结论带 文件:行', () => {
  const s = foldInstruction({ singleFile: file });
  assert.ok(s.includes('文件:行'));
  assert.ok(s.includes(file), '单文件任务要直接点出文件名，否则子会话只写「第 N 行」机械层核不了');
});

t('引文落在所引那行 = 核得上', () => {
  const f = verifyAnswer(dir, good, { file });
  assert.equal(f.verdict, 'PASS');
  assert.equal(f.passed, 2);
  assert.equal(f.failed, 0);
});

t('引文对不上那行 = 核不过（不是「差不多」）', () => {
  const f = verifyAnswer(dir, bad, { file });
  assert.equal(f.verdict, 'REVISE');
  assert.ok(f.failed >= 1);
});

t('没给位置 = NOFOLD，且不许算通过', () => {
  const f = verifyAnswer(dir, nofold, { file });
  assert.equal(f.verdict, 'NOFOLD');
  assert.equal(f.passed, 0);
});

await ta('默认只核不重试：一次调用、attempts=1', async () => {
  let calls = 0;
  const r = await verifyWithRepair(dir, {
    ask: async () => { calls++; return { ok: true, addedText: bad }; },
    prompt: 'p', askOpts: {}, opts: { file, foldRetry: false }, text: bad,
  });
  assert.equal(calls, 0, '默认不许再调模型');
  assert.equal(r.attempts, 1);
  assert.equal(r.fold.verdict, 'REVISE');
});

await ta('--fold-retry：核不过带着「哪一行/为什么」退回改，改对就用新版', async () => {
  const seen = [];
  let calls = 0;
  const r = await verifyWithRepair(dir, {
    ask: async (p) => { calls++; seen.push(p); return { ok: true, addedText: calls === 1 ? good : good }; },
    prompt: '原始任务', askOpts: {}, opts: { file, foldRetry: true }, text: bad,
    onRetry: () => {},
  });
  assert.equal(calls, 1, '退回一次就够，不该再问第二遍');
  assert.equal(r.attempts, 2);
  assert.equal(r.fold.verdict, 'PASS');
  assert.ok(seen[0].includes('原始任务'));
  assert.ok(seen[0].includes(file), '退回提示要点名是哪条核不上');
});

await ta('退回改也改不好：最多 3 次就停，留核过最多的一版', async () => {
  let calls = 0;
  const r = await verifyWithRepair(dir, {
    ask: async () => { calls++; return { ok: true, addedText: '还是不给位置' }; },
    prompt: 'p', askOpts: {}, opts: { file, foldRetry: true }, text: bad,
  });
  assert.equal(calls, 2, '第一次 + 两次退回 = 最多 3 次尝试');
  assert.equal(r.attempts, 3);
  assert.notEqual(r.fold.verdict, 'PASS');
});

await ta('记账钩子把每次退回都交出去（成本账不能少一截）', async () => {
  const booked = [];
  await verifyWithRepair(dir, {
    ask: async () => ({ ok: true, addedText: '还是不给位置' }),
    prompt: 'p', askOpts: {}, opts: { file, foldRetry: true }, text: bad,
    onRetry: (rr, chars) => booked.push(chars),
  });
  assert.equal(booked.length, 2);
});

t('早停：机械失败率 ≥80% 不进语义审', () => {
  const kids = [
    { id: 'child-1', fold: verifyAnswer(dir, bad, { file }) },
    { id: 'child-2', fold: verifyAnswer(dir, bad, { file }) },
  ];
  const g = preGate(kids);
  assert.equal(g.earlyStop, true);
  assert.ok(g.why.includes('早停'));
});

t('早停不误伤全过的批次', () => {
  const kids = [{ id: 'child-1', fold: verifyAnswer(dir, good, { file }) }];
  assert.equal(preGate(kids).earlyStop, false);
});

t('foldStats：空折叠算没核过，不许当成 100%', () => {
  const s = foldStats([{ id: 'a', fold: verifyAnswer(dir, nofold, { file }) }]);
  assert.equal(s.rows, 0);
  assert.equal(s.rate, 0);
  assert.equal(s.noFold, 1);
  assert.equal(s.pass, false);
});

t('foldStats：全过才算放行，数字与子会话对上', () => {
  const s = foldStats([
    { id: 'a', fold: verifyAnswer(dir, good, { file }) },
    { id: 'b', fold: verifyAnswer(dir, good, { file }) },
  ]);
  assert.equal(s.children, 2);
  assert.equal(s.rows, 4);
  assert.equal(s.passed, 4);
  assert.equal(s.rate, 1);
  assert.equal(s.pass, true);
});

console.log('\n' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
