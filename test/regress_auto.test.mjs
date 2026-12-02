// test/regress_auto.test.mjs —— 判官生产线（挑活 → 实跑 → 记账）的回归闸
//
// 只验「机器自己会跑」，不验「它一定满分」：跑 1 条已知可成的靶子，
// 断言 JSON 契约、验成数、以及预判字段确实被算出来。
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '　' + extra : '')); }
};

let out = '';
let code = 0;
try {
  out = execFileSync(process.execPath, [path.join(ROOT, 'exp', 'regress', 'auto.mjs'), '--n', '1', '--json'], {
    cwd: ROOT, encoding: 'utf8', timeout: 300000, stdio: ['ignore', 'pipe', 'pipe'],
  });
} catch (e) {
  code = e.status || 1;
  out = String(e.stdout || '');
}

const jsonStart = out.indexOf('{');
let s = null;
try { s = JSON.parse(out.slice(jsonStart)); } catch { s = null; }

console.log('[判官生产线] 契约与读数');
ok('退出码 0（至少一条验成）', code === 0, 'code=' + code);
ok('返回 atwo-regress-auto/1 契约', !!s && s.contract === 'atwo-regress-auto/1', JSON.stringify(s && s.contract));
ok('确实跑了 1 条', !!s && s.ran === 1, JSON.stringify(s && s.ran));
ok('验成 1 条', !!s && s.verified === 1, JSON.stringify(s && s.verified));
ok('预判命中 1 条', !!s && s.predictHit === 1, JSON.stringify(s && s.predictHit));
ok('每行都有 sha/预判/实际/耗时', !!s && s.rows.length === 1 && !!s.rows[0].sha && !!s.rows[0].pred && !!s.rows[0].verdict && s.rows[0].ms > 0, JSON.stringify(s && s.rows && s.rows[0]));
ok('按预判质量排序：第一条预判不是 hard/skip', !!s && !['hard', 'skip'].includes(s.rows[0].pred), JSON.stringify(s && s.rows && s.rows[0] && s.rows[0].pred));

console.log('');
console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
