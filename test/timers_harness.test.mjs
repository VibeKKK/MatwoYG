// test/timers_harness.test.mjs —— 5k 行实验的夹具必须自己可信（2026-12-02）。
// 判据：空壳必须拿 0 分。如果空壳能拿分，说明这套尺子可以白拿，整个实验无效。
import { execFileSync } from 'node:child_process';
import path from 'node:path';

let pass = 0; let fail = 0;
const ok = (n, c, d) => { if (c) { pass += 1; console.log('  ✓ ' + n); } else { fail += 1; console.log('  ✗ ' + n + (d ? '　' + d : '')); } };

const harness = path.resolve(process.cwd(), 'exp', 'timers', 'harness.mjs');
const run = (args) => {
  try {
    return JSON.parse(execFileSync(process.execPath, [harness, ...args, '--json'], { encoding: 'utf8', timeout: 240000 }));
  } catch (e) {
    // 退出码非 0 时 stdout 仍带 JSON（空壳会 exit 4）
    try { return JSON.parse(String(e.stdout || '')); } catch { return null; }
  }
};

console.log('[夹具] 空壳不许拿分');
{
  const r = run(['--stub']);
  ok('空壳跑得出结果', !!r && r.contract === 'atwo-timers-harness/1', JSON.stringify(r));
  ok('空壳通过数 = 0（尺子不可白拿）', r && r.pass === 0, r && ('pass=' + r.pass));
  ok('总数 = 14（undici 自带条数）', r && r.total === 14, r && ('total=' + r.total));
}

console.log('[夹具] 参考实现必须满分（否则尺子本身坏了）');
{
  const r = run([]);
  ok('参考实现 14/14', r && r.pass === 14 && r.total === 14, JSON.stringify(r && { pass: r.pass, total: r.total }));
  ok('全绿时 ok=true', !!r && r.ok === true);
}

console.log('[复刻] 我们自己的实现必须满分（回归闸）');
{
  const impl = path.resolve(process.cwd(), 'exp', 'timers', 'timers.mjs');
  const r = run(['--impl', impl]);
  ok('exp/timers/timers.mjs 14/14', r && r.pass === 14, r && JSON.stringify({ pass: r.pass, failed: r.failed }));
}

console.log('');
console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
