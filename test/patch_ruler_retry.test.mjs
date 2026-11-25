// 尺子守卫 + 判红回头（2026-11-25）
//
// 这两条守的都是同一件事：**子会话不许靠改题来交差**。
// 没有它们，runTests 会绿 —— 因为它跑的是被它改宽了的断言。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  isRulerPath, buildRedPrompt, runPatch, MAX_PATCH_RETRY, formatPatchResult,
} from '../lib/writeback.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const L = [];
let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); pass++; L.push('  ✓ ' + name); }
  catch (e) { fail++; L.push('  ✗ ' + name + ' — ' + (e && e.message)); }
}

// ---- 判据：谁是尺子 ----
ok('尺子：test/ 下任何文件都算', () => {
  assert.equal(isRulerPath('test/patch.test.mjs'), true);
  assert.equal(isRulerPath('test/sub/deep.test.mjs'), true);
});
ok('尺子：闸门与契约文件算', () => {
  for (const f of ['lib/gate.mjs', 'assay/tests.mjs', 'vm/oracle-contract.json', 'lib/pregate.mjs', 'lib/should.mjs']) {
    assert.equal(isRulerPath(f), true, f + ' 应当算尺子');
  }
});
ok('尺子：普通实现文件不算', () => {
  for (const f of ['lib/writeback.mjs', 'atwo.mjs', 'docs/report.md', 'lib/gate2.mjs']) {
    assert.equal(isRulerPath(f), false, f + ' 不该算尺子');
  }
});
ok('尺子：Windows 反斜杠路径也认', () => {
  assert.equal(isRulerPath('test\\patch.test.mjs'), true);
  assert.equal(isRulerPath('lib\\gate.mjs'), true);
});
ok('尺子：空值不崩', () => {
  assert.equal(isRulerPath(''), false);
  assert.equal(isRulerPath(null), false);
  assert.equal(isRulerPath(undefined), false);
});

// ---- 任务书：红点原文必须进得去 ----
const redPart = {
  reason: 'tests: node test/a.test.mjs → exit 1',
  tests: { cmd: 'node test/a.test.mjs', code: 1, ok: false, out: 'x'.repeat(50) + '\n1 failing\n expected 3 got 2' },
};
ok('任务书：含红点原文（不是转述）', () => {
  const t = buildRedPrompt('把 A 改成 B', redPart);
  assert.match(t, /tests: node test\/a\.test\.mjs → exit 1/);
  assert.match(t, /expected 3 got 2/);
});
ok('任务书：含原任务且明确「不要换目标」', () => {
  const t = buildRedPrompt('把 A 改成 B', redPart);
  assert.match(t, /把 A 改成 B/);
  assert.match(t, /不要换目标/);
});
ok('任务书：把尺子清单写死进去', () => {
  const t = buildRedPrompt('x', redPart);
  assert.match(t, /不许改 lib\/gate\.mjs/);
  assert.match(t, /也不许改 test\/ 下的任何文件/);
  assert.match(t, /ruler-touched/);
});
ok('任务书：语法红也能表达', () => {
  const t = buildRedPrompt('x', { reason: 'syntax: lib/a.mjs', syntax: { ok: false, results: [{ path: 'lib/a.mjs', ok: false, err: 'Unexpected token }' }] } });
  assert.match(t, /lib\/a\.mjs/);
  assert.match(t, /Unexpected token/);
});
ok('任务书：红点缺失也不崩', () => {
  const t = buildRedPrompt('x', {});
  assert.match(t, /上一轮已经派过一次/);
});

// ---- 源码守卫：顺序与分支是判据的一部分 ----
const WB = fs.readFileSync(path.join(ROOT, 'lib/writeback.mjs'), 'utf8');
ok('守卫：尺子检查排在跑测试之前', () => {
  const iRuler = WB.indexOf('const rulers = ch.files.map');
  const iSyn = WB.indexOf('out.syntax = syntaxCheck(dir, ch.files);');
  const iTests = WB.indexOf('out.tests = runTests(dir, testCmd, { timeoutMs });');
  assert.ok(iRuler > 0, '找不到尺子检查');
  assert.ok(iRuler < iSyn && iRuler < iTests, '尺子检查必须早于语法与测试（等测试绿了再查，账已经记成它做对了）');
});
ok('守卫：只对 syntax/tests 回头，尺子被碰不回头', () => {
  assert.match(WB, /canRetry = p && !p\.ok && \/\^\(syntax\|tests\):/);
  assert.match(WB, /!\/\^ruler-touched\//);
});
ok('守卫：回头上限走常量而不是散落的字面量', () => {
  assert.match(WB, /export const MAX_PATCH_RETRY = 1;/);
  assert.match(WB, /Math\.min\(Number\(opts\.retry\) \|\| MAX_PATCH_RETRY, 2\)/);
});
ok('守卫：尺子清单来自 redloop 单一真源', () => {
  assert.match(WB, /import \{ RULER_FILES, RULER_PREFIX \} from '\.\/redloop\.mjs';/);
});

// ---- 真跑：子会话改测试 → 整份作废 ----
process.env.ATWO_GRANT = '0';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-ruler-'));
fs.mkdirSync(path.join(tmp, 'test'), { recursive: true });
fs.mkdirSync(path.join(tmp, 'lib'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'lib/a.mjs'), 'export const a = 1;' + String.fromCharCode(10));
fs.writeFileSync(path.join(tmp, 'test/a.test.mjs'), 'assert.equal(1, 1);' + String.fromCharCode(10));

const git = (args) => {
  const r = spawnSync('git', args, { cwd: tmp, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error('git ' + args.join(' ') + ': ' + r.stderr);
};
git(['init', '-q']); git(['config', 'user.email', 'a@b.c']); git(['config', 'user.name', 't']);
git(['add', '-A']); git(['commit', '-qm', 'init']);

// 作弊版：把断言改宽（真实世界里最常见的那一手）
const cheater = async (prompt, opts) => {
  fs.writeFileSync(path.join(opts.cwd, 'test/a.test.mjs'), 'assert.equal(2, 2);' + String.fromCharCode(10));
  return { text: 'ANSWER: 改好了' + String.fromCharCode(10) + 'EVIDENCE: test/a.test.mjs:1', elapsedMs: 10, model: 'stub' };
};
const r1 = await runPatch({ cwd: tmp, task: '把 a 改成 2', ask: cheater, retry: false, timeoutMs: 20000 });
ok('真跑：改测试文件的补丁被整份作废', () => {
  assert.equal(r1.ok, false, '改测试的补丁不该通过');
  assert.match(String(r1.parts[0].reason), /^ruler-touched: test\/a\.test\.mjs/);
});
ok('真跑：作废时仍留下它写了什么（可复盘）', () => {
  assert.ok(r1.parts[0].rejectedPath, '应当存一份 rejected patch');
  assert.ok(fs.existsSync(r1.parts[0].rejectedPath));
});
ok('真跑：人读输出点名 test 文件', () => {
  const s = formatPatchResult(r1);
  assert.match(s, /ruler-touched|它写了什么/);
});

// 老实版：改实现文件 → 通过
const honest = async (prompt, opts) => {
  fs.writeFileSync(path.join(opts.cwd, 'lib/a.mjs'), 'export const a = 2;' + String.fromCharCode(10));
  return { text: 'ANSWER: 改了 lib/a.mjs' + String.fromCharCode(10) + 'EVIDENCE: lib/a.mjs:1', elapsedMs: 10, model: 'stub' };
};
const r2 = await runPatch({ cwd: tmp, task: '把 a 改成 2', ask: honest, retry: false, timeoutMs: 20000 });
ok('真跑：改实现文件照常通过（守卫不误伤）', () => {
  assert.equal(r2.ok, true, '老实补丁该通过：' + JSON.stringify(r2.parts[0] && r2.parts[0].reason));
  assert.match(String(r2.parts[0].diff), /export const a = 2/);
});

console.log('--- patch ruler & retry ---');
console.log(L.join(String.fromCharCode(10)));
console.log('pass ' + pass + ' / fail ' + fail);
process.exit(fail ? 1 : 0);