#!/usr/bin/env node
'use strict';

// undici 错误层次的判官：跑作者自己写的 test/errors.js（16 组 scenario × 3 条 + 1 条特例 = 49 条）。
//
// 用法：node judge.cjs <artifact.cjs>
//   候选是 CJS 文件，导出十六个错误类（module.exports = { UndiciError, ... }）。
//   本仓 package.json 是 type:module，所以候选与判官都必须用 .cjs 后缀 ——
//   .js 会被当 ESM，module.exports 直接失效、require 回来是空对象（踩过一次，误判成「实现没导出」）。

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
// 判官自己 spawn `node --test` 时必须先清掉这个变量：我们的回归闸本身就是 node --test，
// 它会把 NODE_TEST_CONTEXT 传给子进程，子进程再跑 --test 就「跳过一切并退 0」，
// 判官于是恒报「没读到汇总行」——同一坑第五次，这次一次性在全部判官里堵掉。
delete process.env.NODE_TEST_CONTEXT
if (typeof process.env.NODE_OPTIONS === 'string') {
  process.env.NODE_OPTIONS = process.env.NODE_OPTIONS.replace(/--testS*/g, '').trim()
}


const HERE = __dirname;
const UPSTREAM = path.join(HERE, 'upstream');
const NM = path.resolve(HERE, '..', '..', '..', '_external', 'undici', 'node_modules');
const TEST_REL = path.join('test', 'errors.js');
const ART_REL = path.join('lib', 'core', 'errors.cjs');

const num = (out, label) => {
  const m = out.match(new RegExp('^(?:#|\\u2139)\\s*' + label + '\\s+(\\d+)$', 'm'));
  return m ? Number(m[1]) : null;
};

function judge(artifact) {
  if (!artifact || !fs.existsSync(artifact)) {
    return { ok: false, passed: 0, total: 49, fail: ['候选文件不存在'] };
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'errors-judge-'));
  try {
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'candidate', version: '1.0.0' }), 'utf8');
    fs.mkdirSync(path.join(tmp, 'lib', 'core'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'test'), { recursive: true });
    fs.copyFileSync(artifact, path.join(tmp, ART_REL));
    // 上游测试 require('../lib/core/errors')（无扩展名）—— 让无扩展名解析落到 .cjs 上。
    fs.writeFileSync(path.join(tmp, 'lib', 'core', 'errors.js'), "module.exports = require('./errors.cjs')\n", 'utf8');
    fs.copyFileSync(path.join(UPSTREAM, TEST_REL), path.join(tmp, TEST_REL));
    if (fs.existsSync(NM)) fs.symlinkSync(NM, path.join(tmp, 'node_modules'), 'junction');

    const r = spawnSync(process.execPath, ['--test', TEST_REL], { cwd: tmp, encoding: 'utf8', timeout: 180000 });
    const out = String(r.stdout || '') + String(r.stderr || '');
    const pass = num(out, 'pass');
    const fail = num(out, 'fail');
    if (pass === null || fail === null) {
      return { ok: false, passed: 0, total: 49, fail: ['判官没读到测试汇总行（环境问题，不是候选错）'], raw: out.slice(-400) };
    }
    const names = [
      ...out.matchAll(/^not ok \d+ - (.+)$/gm),
      ...out.matchAll(/^\u2716 (.+?) \(\d/gm)
    ].map((m) => m[1].trim());
    return { ok: fail === 0 && pass >= 49, passed: pass, total: pass + fail, fail: names.slice(0, 10) };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// --drive 追加 15 条深度断言（UND_ERR 标记位 / name 偏差 / options 解构 / cause 透传 / 空串回落）
function driveExtra (candFile) {
  const r = spawnSync(process.execPath, [path.join(HERE, 'drive.cjs'), path.resolve(candFile)], { encoding: 'utf8', timeout: 180000 });
  const out = String(r.stdout || '') + String(r.stderr || '');
  const m = out.match('([0-9]+) 通过 / ([0-9]+) 失败');
  if (!m) return { passed: 0, failed: 15, names: ['深度驱动没跑起来：' + out.slice(0, 120)] };
  const names = out.split(String.fromCharCode(10)).filter((l) => l.includes('FAIL')).map((l) => l.trim().slice(0, 120));
  return { passed: Number(m[1]), failed: Number(m[2]), names };
}

module.exports = { judge };

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  const res = judge(process.argv[2]);
  if (!process.argv.includes('--no-drive') && process.argv[2]) {
    const d = driveExtra(process.argv[2]);
    res.passed += d.passed;
    res.total += d.passed + d.failed;
    res.fail = (res.fail || []).concat(d.names);
    res.ok = res.ok && d.failed === 0;
  }
  process.stdout.write(JSON.stringify(res) + '\n');
  process.exit(res.ok ? 0 : 4);
}
