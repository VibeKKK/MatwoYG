'use strict';
// 判官：undici 作者自己写的 test/snapshot-recorder.js（15 条）。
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

function run (implDir) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snap-judge-'));
  try {
    fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'lib', 'mock'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'sandbox', version: '1.0.0' }));
    fs.copyFileSync(path.join(MINE, 'upstream', 'test', 'snapshot-recorder.js'), path.join(dir, 'test', 'snapshot-recorder.js'));
    const src = path.join(implDir, 'recorder.cjs');
    if (!fs.existsSync(src)) return { error: 'missing', detail: '候选缺 recorder.cjs' };
    fs.copyFileSync(src, path.join(dir, 'lib', 'mock', 'snapshot-recorder.js'));
    const r = spawnSync(process.execPath, ['--test', 'test/snapshot-recorder.js'], { cwd: dir, encoding: 'utf8', timeout: 120000 });
    const out = (r.stdout || '') + (r.stderr || '');
    const m = out.match(/^[#ℹ]\s*pass\s+(\d+)/m);
    const f = out.match(/^[#ℹ]\s*fail\s+(\d+)/m);
    if (!m) return { error: 'unparsable', detail: out.split('\n').filter((l) => /not ok|Error|✖/.test(l)).slice(0, 8).join('\n') };
    const passed = Number(m[1]);
    const failed = f ? Number(f[1]) : 0;
    const fail = out.split('\n').filter((l) => /^\s*not ok /.test(l)).map((l) => l.replace(/^\s*not ok \d+ - /, '').trim()).slice(0, 8);
    return { passed, total: passed + failed, fail };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const target = process.argv[2] || path.join(MINE, 'stub');
const res = run(path.resolve(target));
if (res.error) { console.log(JSON.stringify({ passed: 0, total: 0, fail: [], error: res.error, detail: res.detail })); process.exit(5); }
console.log(JSON.stringify(res));
process.exit(res.passed === res.total && res.total > 0 ? 0 : 1);
