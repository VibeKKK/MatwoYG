'use strict';
// 判官：跑 undici 自带的 test/socks5-utils.js（10 条）。
// 纪律：候选必须是 CJS（上游是 CJS），错误消息必须与上游源码原文一致。
// 沙箱：只放 lib/core/{socks5-utils,errors}.js 与 test/socks5-utils.js，node_modules 用 junction 到上游。
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
// 判官自己 spawn `node --test` 时必须先清掉这个变量：我们的回归闸本身就是 node --test，
// 它会把 NODE_TEST_CONTEXT 传给子进程，子进程再跑 --test 就「跳过一切并退 0」，
// 判官于是恒报「没读到汇总行」——同一坑第五次，这次一次性在全部判官里堵掉。
delete process.env.NODE_TEST_CONTEXT
if (typeof process.env.NODE_OPTIONS === 'string') {
  process.env.NODE_OPTIONS = process.env.NODE_OPTIONS.replace(/--testS*/g, '').trim()
}


const HERE = __dirname;
const UP = path.join(HERE, 'upstream');

// --drive 追加 13 条纯函数深度断言（内嵌 IPv4 / 长度前缀 / 未知类型 / 错误码文案）
function driveExtra (candFile, oursOnly) {
  const cp = require('node:child_process');
  const r = cp.spawnSync(process.execPath, [path.join(HERE, 'drive.cjs'), candFile], { encoding: 'utf8', timeout: 180000, env: { ...process.env, SOCKS5_OURS_ONLY: oursOnly ? '1' : '0' } });
  const out = String(r.stdout || '');
  const m = out.match(new RegExp('([0-9]+) 通过 / ([0-9]+) 失败'));
  if (!m) return { pass: 0, fail: 13, names: ['深度驱动没跑起来：' + String(r.stderr || out).slice(0, 110)] };
  const lines = out.split(String.fromCharCode(10)).map((l) => l.split(String.fromCharCode(13)).join(''));
  return { pass: Number(m[1]), fail: Number(m[2]), names: lines.filter((l) => l.trim().startsWith('FAIL')).map((l) => l.trim().slice(0, 100)) };
}

function run (candFile) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'judge-socks5-'));
  const libCore = path.join(tmp, 'lib', 'core');
  fs.mkdirSync(libCore, { recursive: true });
  fs.mkdirSync(path.join(tmp, 'test'), { recursive: true });
  fs.copyFileSync(path.join(UP, 'lib/core/errors.js'), path.join(libCore, 'errors.js'));
  fs.copyFileSync(path.join(UP, 'test/socks5-utils.js'), path.join(tmp, 'test/socks5-utils.js'));
  fs.mkdirSync(path.join(tmp, 'lib', 'mock'), { recursive: true });
  fs.copyFileSync(path.join(UP, 'test/socks5-utils.js'), path.join(tmp, 'test/socks5-utils.js'));

  if (candFile) {
    fs.copyFileSync(candFile, path.join(libCore, 'socks5-utils.js'));
  } else {
    fs.writeFileSync(path.join(libCore, 'socks5-utils.js'), "'use strict';\nmodule.exports = {};\n");
  }

  const realNm = path.resolve(HERE, '..', '..', '..', '_external', 'undici', 'node_modules');
  try {
    fs.symlinkSync(realNm, path.join(tmp, 'node_modules'), 'junction');
  } catch (e) {
    if (process.env.DBG) console.error('junction: ' + e.message);
  }
  const r = spawnSync(process.execPath, ['--test', 'test/socks5-utils.js'], { cwd: tmp, encoding: 'utf8', env: { ...process.env, NODE_PATH: path.join(UP, 'node_modules') } });
  const out = (r.stdout || '') + (r.stderr || '');
  const pass = Number((out.match(/pass ([0-9]+)/) || [])[1] || 0);
  const fail = Number((out.match(/fail ([0-9]+)/) || [])[1] || 0);
  const failedNames = [...out.matchAll(/✖ ([^\n]+)/g)].map((m) => m[1].trim()).slice(0, 8);
  if (r.stdout || false) { /* keep */ }
  return { pass, fail, total: pass + fail, failedNames, raw: out };
}

function main () {
  const cand = process.argv[2];
  const mode = process.argv[3] || 'json';
  if (!cand || cand === '--ref') {
    const r = run(path.join(UP, 'lib/core/socks5-utils.js'));
    let rp = r.pass; let rf = r.fail; const rn = r.failedNames.slice();
    if (!process.argv.includes('--no-drive')) { const d = driveExtra(path.join(UP, 'lib/core/socks5-utils.js')); rp += d.pass; rf += d.fail; rn.push(...d.names) }
    if (mode === 'json') console.log(JSON.stringify({ passed: rp, total: rp + rf, fail: rn }));
    else console.log(r.raw);
    process.exit(r.fail === 0 && r.pass > 0 ? 0 : 4);
  }
  const r = run(path.resolve(cand));
  let pass = r.pass; let fail = r.fail; const names = r.failedNames.slice();
    const candAbs = path.resolve(cand);
    const candIsUpstream = candAbs.split(/[\\/]/).includes('_external');
    const d = driveExtra(candAbs, !candIsUpstream); pass += d.pass; fail += d.fail; names.push(...d.names)
  console.log(JSON.stringify({ passed: pass, total: pass + fail, fail: names }));
  process.exit(fail === 0 && pass >= 24 ? 0 : 1)
}

main();
