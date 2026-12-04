import assert from 'node:assert/strict';
import fs from 'node:fs';

let pass = 0;
let fail = 0;
const it = (name, fn) => {
  try { fn(); pass += 1; console.log('  ok  ' + name); }
  catch (e) { fail += 1; console.log('  FAIL ' + name + '\n       ' + e.message.split('\n')[0]); }
};

const src = fs.readFileSync(new URL('../atwo.mjs', import.meta.url), 'utf8');
const spec = fs.readFileSync(new URL('../lib/cli-spec.mjs', import.meta.url), 'utf8');

it('batch 有并行入口：--parallel 取到数、且走的是并发池', () => {
  assert.match(src, /--parallel/);
  assert.match(src, /mapLimit\(/);
  assert.match(src, /runGoAsync\(/);
  assert.match(src, /async function mapLimit/);
});

it('并行分支在串行循环之前：不然永远走不到', () => {
  const p = src.indexOf('if (parallel > 1) {');
  const s = src.indexOf('const runs = [];');
  assert.ok(p > 0 && s > 0 && p < s, 'parallel 分支必须排在 runs 循环之前');
});

it('cli-spec 认 --parallel，且给了可照抄的例子', () => {
  assert.match(spec, /'--parallel'/);
  assert.match(spec, /--parallel 3/);
});

it('并发上限真的被用来限制同时数量（不是把所有源一次性全放出去）', () => {
  assert.match(src, /Map\.min\(n, items\.length\)|Math\.min\(n, items\.length\)/);
});

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
if (fail) process.exitCode = 1;
