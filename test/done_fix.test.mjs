// done --fix 的回头链（2026-11-25）
//
// 两个判据：
// 1) firstGate 真的省掉一次闸门 —— done 判红那一刻闸门已经跑过了（全量测试一轮 500s），
//    再跑一遍只是把同一个红点重新算出来。
// 2) --fix 不许变成「跳过验收」的后门：仍红就必须照旧拒绝结项。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runRedloop } from '../lib/redloop.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const L = [];
let pass = 0, fail = 0;
function ok(n, fn) {
  try { fn(); pass++; L.push('  ✓ ' + n); } catch (e) { fail++; L.push('  ✗ ' + n + ' — ' + (e && e.message)); }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-fix-'));
const redGate = { ok: false, elapsedMs: 111111, steps: [
  { name: 'syntax', ok: false, detail: 'lib/a.mjs 语法错' },
  { name: 'closure', ok: true, detail: 'ok' },
  { name: 'e2e', ok: false, skip: true, detail: '没人定义' },
] };

// ---- firstGate：第 1 轮直接用现成结果 ----
let calls = 0;
let sawTask = '';
const r1 = runRedloop({
  cwd: tmp, rounds: 1, skipTests: true, firstGate: redGate, record: false,
  dispatch: (task) => { calls++; sawTask = task; return { ok: true, note: 'stub' }; },
});
ok('firstGate：第 1 轮不重跑闸门（用的是传进来的那份）', () => {
  assert.equal(r1.history[0].gate.ms, 111111);
});
ok('firstGate：红点只取真正红的（skip 的不算红）', () => {
  assert.equal(r1.history[0].red.length, 1);
  assert.equal(r1.history[0].red[0].step, 'syntax');
});
ok('firstGate：派活拿到的是红点原文 + 原任务约束', () => {
  assert.equal(calls, 1);
  assert.match(sawTask, /lib\/a\.mjs 语法错/);
  assert.match(sawTask, /不许改/);
});
ok('firstGate：只认第 1 轮（第 2 轮必须真跑，不能用旧账复诊）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'lib/redloop.mjs'), 'utf8');
  assert.match(src, /const gateBefore = \(round === 1 && firstGate\) \? firstGate : runGate\(gateOpts\);/);
});

// ---- 无 dispatch：只出任务书，绝不自己动手 ----
const r2 = runRedloop({ cwd: tmp, rounds: 1, skipTests: true, firstGate: redGate, record: false });
ok('缺省不派活：只出任务书', () => {
  assert.equal(r2.stopReason, 'advised-only');
  assert.equal(r2.green, false);
});

// ---- done 接线：源码守卫 ----
const ATWO = fs.readFileSync(path.join(ROOT, 'atwo.mjs'), 'utf8').replace(/\r\n/g, '\n');
ok('done：--fix 分支在判红之后，不在判绿路径上', () => {
  const iFail = ATWO.indexOf('if (!g.ok) {');
  const iFix = ATWO.indexOf("if (args.includes('--fix'))");
  const iDie = ATWO.indexOf('闸门没全过，不许结', iFail);
  assert.ok(iFail > 0 && iFix > iFail, '--fix 必须挂在判红分支里');
  assert.ok(iDie > iFix, '--fix 跑完仍红时那条 die 必须还在');
});
ok('done：--fix 用的是现成闸门结果（firstGate），不是重跑', () => {
  assert.match(ATWO, /firstGate: g/);
});
ok('done：回头仍红就拒绝结项（--fix 不是后门）', () => {
  assert.match(ATWO, /if \(!rr\.green\) \{[\s\S]{0,200}EXIT\.accept/);
});
ok('done：规格里登记了 --fix 与 --lane（strict 会拦未登记参数）', () => {
  const spec = fs.readFileSync(path.join(ROOT, 'lib/cli-spec.mjs'), 'utf8');
  const i = spec.indexOf('  done: {');
  const blk = spec.slice(i, i + 600);
  assert.match(blk, /'--fix'/);
  assert.match(blk, /'--lane'/);
});

console.log(L.join(String.fromCharCode(10)));
console.log('pass ' + pass + ' / fail ' + fail);
process.exit(fail ? 1 : 0);