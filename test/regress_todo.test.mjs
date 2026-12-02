// test/regress_todo.test.mjs —— 「该给哪些 commit 写测试」清单的回归闸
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
try {
  out = execFileSync(process.execPath, [path.join(ROOT, 'exp', 'regress', 'todo.mjs'), '--limit', '40', '--json'], {
    cwd: ROOT, encoding: 'utf8', timeout: 300000, stdio: ['ignore', 'pipe', 'pipe'],
  });
} catch (e) {
  out = String(e.stdout || '');
}

let s = null;
try { s = JSON.parse(out.slice(out.indexOf('{'))); } catch { s = null; }

console.log('[判官待办] 契约与过滤');
ok('返回 atwo-regress-todo/1 契约', !!s && s.contract === 'atwo-regress-todo/1', JSON.stringify(s && s.contract));
ok('扫到了历史 commit', !!s && s.scanned > 0, JSON.stringify(s && s.scanned));
ok('todo 是数组', !!s && Array.isArray(s.rows), JSON.stringify(s && typeof s.rows));
ok('每条都有全长 sha', !!s && s.rows.every((r) => /^[0-9a-f]{40}$/.test(r.sha)), '');
ok('每条只判 good 或 ok（hard/skip 不该进待办）', !!s && s.rows.every((r) => ['good', 'ok'].includes(r.grade)), '');
ok('每条都带理由', !!s && s.rows.every((r) => typeof r.reason === 'string' && r.reason.length > 0), '');
ok('todo 条数与 rows 长度一致', !!s && s.todo === s.rows.length, JSON.stringify(s && [s.todo, s.rows && s.rows.length]));

// 已有候选测试的 commit 不该出现在待办里（短 sha 前缀也要认出来）
const knownSrc = execFileSync(process.execPath, ['-e', "process.stdout.write(require('fs').readFileSync('exp/regress/auto.mjs','utf8'))"], { cwd: ROOT, encoding: 'utf8' });
const known = [...knownSrc.matchAll(/\['([0-9a-f]{7,40})'/g)].map((m) => m[1]);
const leaked = (s && s.rows ? s.rows : []).filter((r) => known.some((k) => r.sha.startsWith(k)));
ok('已有候选测试的不进待办（按前缀认）', leaked.length === 0, leaked.map((r) => r.sha.slice(0, 8)).join(','));

console.log('');
console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
