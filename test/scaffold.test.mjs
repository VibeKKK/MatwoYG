import assert from 'node:assert/strict';
import { scaffoldOf } from '../lib/projectmem.mjs';

let pass = 0, fail = 0;
function ok(name, fn) { try { fn(); pass++; console.log('  ok ' + pass + ' · ' + name); } catch (e) { fail++; console.log('  ✗ ' + name + '\n    ' + e.message); } }

console.log('[scaffold] 从契约生成空壳');
ok('按 exports 逐个生成占位函数', () => {
  const s = scaffoldOf({ path: 'exp/x/y.mjs', exports: ['alpha', 'beta'] });
  assert.match(s, /export function alpha\(\)/);
  assert.match(s, /export function beta\(\)/);
});
ok('占位函数一调用就抛「未实现」，不许静默返回 undefined', () => {
  const s = scaffoldOf({ path: 'exp/x/y.mjs', exports: ['alpha'] });
  assert.match(s, /throw new Error\('未实现：alpha/);
});
ok('写清契约来源，避免实现者自创接口', () => {
  const s = scaffoldOf({ path: 'exp/x/y.mjs', exports: ['alpha'] });
  assert.match(s, /memory\/project\.json/);
  assert.match(s, /判官优先/);
});
ok('账本没登记 exports 时不瞎猜接口', () => {
  const s = scaffoldOf({ path: 'exp/x/y.mjs', exports: [] });
  assert.match(s, /没有登记 exports/);
  assert.doesNotMatch(s, /export function/);
});
ok('生成物本身是可解析的合法模块（靠正负括号平衡近似校验）', () => {
  const s = scaffoldOf({ path: 'exp/x/y.mjs', exports: ['a', 'b'] });
  assert.equal((s.match(/\{/g) || []).length, (s.match(/\}/g) || []).length);
});

console.log('scaffold ' + (fail ? '有失败' : '全部通过') + '（' + (pass + fail) + ' 组）');
if (fail) process.exitCode = 1;
