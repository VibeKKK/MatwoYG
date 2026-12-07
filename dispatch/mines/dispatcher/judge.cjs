#!/usr/bin/env node
// 判官：用 undici 自带的 test/dispatcher.js（49 条）评一个 Dispatcher 实现。
//
// 做法：把真仓 _external/undici/lib 整棵复制进沙箱（不漏任何相对依赖），
// 然后把候选覆盖到 lib/dispatcher/dispatcher.js；node_modules 用 junction。
//
// 用法：node judge.cjs <candidate.js> [--raw]
//       node judge.cjs --ref          （跑上游原版，做对拍）
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
// 判官自己 spawn `node --test` 时必须先清掉这个变量：我们的回归闸本身就是 node --test，
// 它会把 NODE_TEST_CONTEXT 传给子进程，子进程再跑 --test 就「跳过一切并退 0」，
// 判官于是恒报「没读到汇总行」——同一坑第五次，这次一次性在全部判官里堵掉。
delete process.env.NODE_TEST_CONTEXT
if (typeof process.env.NODE_OPTIONS === 'string') {
  process.env.NODE_OPTIONS = process.env.NODE_OPTIONS.replace(/--testS*/g, '').trim()
}


const HERE = __dirname;
const UNDICI = path.resolve(HERE, '..', '..', '..', '_external', 'undici');

function buildSandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'judge-dispatcher-'));
  const lib = path.join(dir, 'lib');
  fs.cpSync(path.join(UNDICI, 'lib'), lib, { recursive: true });
  fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
  fs.copyFileSync(path.join(HERE, 'upstream', 'test', 'dispatcher.js'),
    path.join(dir, 'test', 'dispatcher.js'));
  try {
    fs.symlinkSync(path.join(UNDICI, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
  }
  return { dir, lib };
}

// --drive 追加 14 条 compose 语义断言（中间件顺序 / origin 透传 / kOriginless / 补 origin / cache 顺序）
function driveExtra (candFile) {
  const cp2 = require('node:child_process');
  const r = cp2.spawnSync(process.execPath, [path.join(HERE, 'drive.cjs'), path.resolve(candFile)], { encoding: 'utf8', timeout: 240000 });
  const out = String(r.stdout || '');
  const m = out.match(new RegExp('([0-9]+) 通过 / ([0-9]+) 失败'));
  if (!m) return { passed: 0, failed: 14, names: ['深度驱动没跑起来：' + String(r.stderr || out).slice(0, 120)] };
  const lines = out.split(String.fromCharCode(10)).map((l) => l.split(String.fromCharCode(13)).join(''));
  return { passed: Number(m[1]), failed: Number(m[2]), names: lines.filter((l) => l.trim().startsWith('FAIL')).map((l) => l.trim().slice(0, 100)) };
}

function run(candidate) {
  const { dir, lib } = buildSandbox();
  let deployed = '上游原版';
  if (candidate) {
    fs.copyFileSync(path.resolve(candidate), path.join(lib, 'dispatcher', 'dispatcher.js'));
    deployed = candidate;
  }
  const r = spawnSync(process.execPath, ['--test', 'test/dispatcher.js'], {
    cwd: dir, encoding: 'utf8', timeout: 240000,
  });
  const out = (r.stdout || '') + (r.stderr || '');
  const pass = Number((out.match(/pass ([0-9]+)/) || [])[1] || 0);
  const fail = Number((out.match(/fail ([0-9]+)/) || [])[1] || 0);
  const failed = [...out.matchAll(/✖\s+(.+?)\s+\(/g)].map((m) => m[1].trim()).slice(0, 20);
  fs.rmSync(dir, { recursive: true, force: true });
  return { deployed, passed: pass, total: pass + fail, fail, failed };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const raw = args.includes('--raw');
  const cand = args.includes('--ref') ? null : args.find((a) => !a.startsWith('--'));
  const r = run(cand);
  if (raw) console.log(JSON.stringify(r));
  if (!args.includes('--no-drive')) {
    const d = driveExtra(cand || path.join(UNDICI, 'lib', 'dispatcher', 'dispatcher.js'));
    r.passed += d.passed;
    r.total += d.passed + d.failed;
    r.fail += d.failed;
    r.failed.push(...d.names);
  }
  console.log(JSON.stringify(raw ? r : { passed: r.passed, total: r.total, fail: r.fail, failed: r.failed }));
  process.exit(r.fail === 0 ? 0 : 4);
}

module.exports = { run };
