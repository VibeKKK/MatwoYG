'use strict';
// 判官：undici 作者自己写的 test/readable.js（18 条）。
// 只做三件事：搭沙箱、放候选、跑测试并读汇总。不替候选补桩、不吞错误。
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
// 判官自己 spawn `node --test` 时必须先清掉这个变量：我们的回归闸本身就是 node --test，
// 它会把 NODE_TEST_CONTEXT 传给子进程，子进程再跑 --test 就「跳过一切并退 0」，
// 判官于是恒报「没读到汇总行」——同一坑第五次，这次一次性在全部判官里堵掉。
delete process.env.NODE_TEST_CONTEXT
if (typeof process.env.NODE_OPTIONS === 'string') {
  process.env.NODE_OPTIONS = process.env.NODE_OPTIONS.replace(/--testS*/g, '').trim()
}


const MINE = __dirname;
const UNDICI = path.resolve(MINE, '../../../_external/undici');

function run (implDir) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'readable-judge-'));
  try {
    fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'lib', 'api'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'sandbox', version: '1.0.0' }));
    fs.copyFileSync(path.join(MINE, 'upstream', 'test', 'readable.js'), path.join(dir, 'test', 'readable.js'));
    try {
      fs.symlinkSync(path.join(UNDICI, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
    } catch (e) { /* 已经有就跳过 */ }
    const target = path.join(dir, 'lib', 'api', 'readable.js');
    const src = path.join(implDir, 'readable.cjs');
    if (!fs.existsSync(src)) return { error: 'missing', detail: '候选缺 readable.cjs' };
    fs.copyFileSync(src, target);
    const r = spawnSync(process.execPath, ['--test', 'test/readable.js'], {
      cwd: dir, encoding: 'utf8', timeout: 60000,
    });
    const out = (r.stdout || '') + (r.stderr || '');
    const m = out.match(/^[#ℹ]\s*pass\s+(\d+)/m);
    const f = out.match(/^[#ℹ]\s*fail\s+(\d+)/m);
    if (!m) return { error: 'unparsable', detail: out.split('\n').filter(l => /not ok|Error|✖/.test(l)).slice(0, 6).join('\n') };
    const passed = Number(m[1]);
    const failed = f ? Number(f[1]) : 0;
    const fail = out.split('\n').filter(l => /^\s*not ok /.test(l)).map(l => l.replace(/^\s*not ok \d+ - /, '').trim()).slice(0, 6);
    return { passed, total: passed + failed, fail };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const target = process.argv[2] || path.join(MINE, 'stub');
const res = run(path.resolve(target));
if (res.error) {
  console.log(JSON.stringify({ passed: 0, total: 0, fail: [], error: res.error, detail: res.detail }));
  process.exit(5);
}

// 深度驱动默认开（2026-12-07）：drive.cjs 那 5 条钉的是上游 18 条看不见的生命周期分叉。
// 变异审计当时的存活 read.cjs:bool-flip@L31（_endedByEnd 置 true 改成 false）正是靠它才被杀。
const DRIVE_CASES = 5
const withDrive = !process.argv.includes('--no-drive') && fs.existsSync(path.join(MINE, 'drive.cjs'))
if (withDrive) {
  const dr = spawnSync(process.execPath, [path.join(MINE, 'drive.cjs'), path.resolve(target)], { encoding: 'utf8', timeout: 120000, cwd: MINE })
  const dout = String(dr.stdout || '')
  const dm = dout.match(/(\d+) 通过 \/ (\d+) 失败/)
  const dPass = dm ? Number(dm[1]) : 0
  const dFail = dm ? Number(dm[2]) : DRIVE_CASES
  // 驱动中途抛异常会少报条数：分母按 DRIVE_CASES 补齐，否则空壳反而「分母小、比例高」
  const dTotal = Math.max(dPass + dFail, DRIVE_CASES)
  const dNames = dout.split(String.fromCharCode(10)).filter((l) => l.startsWith('FAIL')).map((l) => l.trim().slice(0, 90))
  res.passed += dPass
  res.total += dTotal
  res.fail = (res.fail || []).concat(dNames).slice(0, 12)
  res.detail = { ...(res.detail || {}), drive: dPass, driveFail: dTotal - dPass }
  console.log(JSON.stringify(res))
  process.exit(res.passed === res.total && res.total > 0 ? 0 : 1)
}
console.log(JSON.stringify(res));
process.exit(res.passed === res.total && res.total > 0 ? 0 : 1);
