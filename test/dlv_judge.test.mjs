// 回归闸：dlv 尺子必须分得开「参考实现 / 空壳 / 我们」。
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JUDGE = 'dispatch/mines/dlv/judge.cjs';
let fail = 0;
function ok (name, cond, extra) {
  if (cond) console.log('  \u2713 ' + name);
  else { fail++; console.log('  \u2717 ' + name + (extra ? '  ' + extra : '')); }
}
function score (file) {
  const r = spawnSync(process.execPath, [JUDGE, file], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
  const line = (r.stdout || '').split(String.fromCharCode(10)).filter(Boolean).pop() || '{}';
  try { return JSON.parse(line); } catch { return {}; }
}

const ref = score('_external/dlv/index.js');
const stub = score('dispatch/mines/dlv/stub/dlv.cjs');
const ours = score('exp/dlv/dlv.cjs');

// 4 条形状（上游 test.js）+ 12 条驱动（drive.cjs，2026-12-07 起默认开）= 16
ok('参考实现满分', ref.passed === ref.tests && ref.tests === 16, JSON.stringify(ref));
ok('空壳拿不到满分（尺子有梯度）', typeof stub.passed === 'number' && stub.passed < stub.tests, JSON.stringify(stub));
ok('我们的实现满分', ours.passed === ours.tests && ours.tests === 16, JSON.stringify(ours));

console.log(fail ? '  ' + fail + ' 项失败' : '  dlv 判官：参考 16/16 · 空壳 ' + stub.passed + '/16 · 我们 16/16');
process.exit(fail ? 1 : 0);
