'use strict';
// 判官：undici 作者自己写的 test/readable.js（18 条）。
// 只做三件事：搭沙箱、放候选、跑测试并读汇总。不替候选补桩、不吞错误。
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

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
console.log(JSON.stringify(res));
process.exit(res.passed === res.total && res.total > 0 ? 0 : 4);
