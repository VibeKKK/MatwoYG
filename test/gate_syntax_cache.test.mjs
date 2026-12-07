import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runGate } from '../lib/gate.mjs';

// 为什么要这些断言：2026-12-07 给 syntax 步加了**跨进程**缓存（.atw/syntax-cache.json）。
// 缓存是最容易把闸门变成摆设的东西 —— key 写漏一个维度、或者把失败结果当成通过，
// 屏幕上依然写「248 个文件语法通过」，而一个都没验。这一组只钉四件事：
//   ① 第一次跑是真检查的（不许一上来就命中）
//   ② 第二次跑命中缓存，而且**必须说出来**（不许把「上次验过」说成「验了 248 个」）
//   ③ 文件一改缓存就失效（key 带 mtime + size）
//   ④ 语法错进不了缓存的白名单（缓存不得把红洗成绿）
//
// 关于「红」怎么造：syntax 步里，仓库外的文件（rel 以 .. 开头）一律判红，
// 仓库内未跟踪的才只算半成品警告。所以坏文件放另一个临时目录、用绝对路径喂进去，
// 这样才是真的判红路径，而不是只测到 warn。

const STEPS = ['closure', 'truth-authority', 'syntax', 'exports', 'contract', 'vm-smoke',
  'tests', 'pollution', 'accept', 'e2e', 'delivery-proof', 'uncommitted'];
const stub = () => Object.fromEntries(
  STEPS.filter((n) => n !== 'syntax').map((n) => [n, () => ({ ok: true, detail: '桩:' + n })])
);

let pass = 0, fail = 0;
const it = (name, fn) => {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' — ' + (e && e.message)); }
};

const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-sc-cwd-'));
const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-sc-out-'));
const good1 = path.join(cwd, 'good1.mjs');
const good2 = path.join(cwd, 'good2.mjs');
const outside = path.join(elsewhere, 'outside.mjs');
fs.writeFileSync(good1, 'export const a = 1;\n');
fs.writeFileSync(good2, 'export const b = 2;\n');
fs.writeFileSync(outside, 'export const c = 3;\n');

const gate = (files) => runGate({ cwd, files, impl: stub() });
const syn = (r) => r.steps.find((s) => s.name === 'syntax');

it('第一次：没有缓存，两个都真检查', () => {
  const s = syn(gate([good1, good2]));
  assert.equal(s.ok, true, 'syntax 应通过，实际：' + s.detail);
  assert.ok(!/命中缓存/.test(s.detail), '首次不该说命中缓存，实际：' + s.detail);
});

it('第二次：两个都命中缓存，而且说出来了', () => {
  const s = syn(gate([good1, good2]));
  assert.equal(s.ok, true, 'syntax 应通过');
  assert.ok(/命中缓存未变/.test(s.detail), '第二次该报缓存命中，实际：' + s.detail);
  assert.ok(/0 个本次检查/.test(s.detail), '两个文件都不该重算，实际：' + s.detail);
});

it('改一个文件：只有它重算，另一个仍命中', () => {
  fs.writeFileSync(good1, 'export const a = 11;\n');
  const s = syn(gate([good1, good2]));
  assert.equal(s.ok, true, 'syntax 应通过');
  assert.ok(/1 个本次检查/.test(s.detail), '应只有 1 个重算，实际：' + s.detail);
  assert.ok(/1 个命中缓存未变/.test(s.detail), '应还有 1 个命中，实际：' + s.detail);
});

it('仓库外的文件语法错：判红，且点名（不是 warn）', () => {
  fs.writeFileSync(outside, 'export const c = ;\n');
  const s = syn(gate([good1, outside]));
  assert.equal(s.ok, false, '仓库外的坏文件必须判红，实际：' + s.detail);
  assert.ok(/outside\.mjs/.test(s.detail), '红的原因要点名文件，实际：' + s.detail);
});

it('再跑一次（坏文件已进缓存）：必须仍然红', () => {
  const s = syn(gate([good1, outside]));
  assert.equal(s.ok, false, '缓存不得把红洗成绿，实际：' + s.detail);
});

it('修好之后回到绿', () => {
  fs.writeFileSync(outside, 'export const c = 33;\n');
  const s = syn(gate([good1, outside]));
  assert.equal(s.ok, true, '修好后应通过，实际：' + s.detail);
});

it('缓存文件是坏的 JSON：当空缓存，不崩也不假绿', () => {
  fs.writeFileSync(path.join(cwd, '.atw', 'syntax-cache.json'), '{ 这不是 JSON');
  const s = syn(gate([good1, outside]));
  assert.equal(s.ok, true, '坏缓存不该让闸门崩，实际：' + s.detail);
});

fs.rmSync(cwd, { recursive: true, force: true });
fs.rmSync(elsewhere, { recursive: true, force: true });

console.log(`\n语法缓存 ${pass} 通过 / ${fail} 失败`);
if (fail) process.exitCode = 1;
