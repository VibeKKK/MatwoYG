'use strict';
// 判官：跑 undici 自带的 test/socks5-utils.js（10 条）。
// 纪律：候选必须是 CJS（上游是 CJS），错误消息必须与上游源码原文一致。
// 沙箱：只放 lib/core/{socks5-utils,errors}.js 与 test/socks5-utils.js，node_modules 用 junction 到上游。
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const HERE = __dirname;
const UP = path.join(HERE, 'upstream');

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
    if (mode === 'json') console.log(JSON.stringify({ passed: r.pass, total: r.total, fail: r.failedNames }));
    else console.log(r.raw);
    process.exit(r.fail === 0 && r.pass > 0 ? 0 : 4);
  }
  const r = run(path.resolve(cand));
  console.log(JSON.stringify({ passed: r.pass, total: r.total, fail: r.failedNames }));
  process.exit(r.fail === 0 && r.pass >= 10 ? 0 : 4);
}

main();
