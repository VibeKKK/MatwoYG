'use strict';
// 判官：undici 作者自己写的 test/mock-utils.js（37 条）。
// 沙箱里放三样：上游测试原文、我们的 mock-utils、我们的 mock-errors；
// 另加一个 index.js 只导出 globalThis.Headers —— 测试里 `require('../index')` 只为了拿 Headers，
// Node 自带的 Headers 就是 undici 的实现，不构成替候选挡刀。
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mockutils-judge-'));
  try {
    fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'lib', 'mock'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'sandbox', version: '1.0.0' }));
    fs.copyFileSync(path.join(MINE, 'upstream', 'test', 'mock-utils.js'), path.join(dir, 'test', 'mock-utils.js'));
    fs.writeFileSync(path.join(dir, 'index.js'), "'use strict';\nmodule.exports = { Headers: globalThis.Headers };\n");
    const impl = path.join(implDir, 'mock-utils.cjs');
    const errs = path.join(implDir, 'mock-errors.cjs');
    if (!fs.existsSync(impl) || !fs.existsSync(errs)) return { error: 'missing', detail: '候选缺 mock-utils.cjs 或 mock-errors.cjs' };
    fs.copyFileSync(impl, path.join(dir, 'lib', 'mock', 'mock-utils.js'));
    fs.copyFileSync(errs, path.join(dir, 'lib', 'mock', 'mock-errors.cjs'));
    // 测试用无扩展名 require('../lib/mock/mock-errors')，所以再加一个转发文件，
    // 让「候选怎么引」和「测试怎么引」落到同一个类上。
    const forward = ['// 转发：测试用无扩展名 require，候选里用的是 .cjs', "'use strict';", "module.exports = require('./mock-errors.cjs');", ''].join('\n');
    fs.writeFileSync(path.join(dir, 'lib', 'mock', 'mock-errors.js'), forward);
    const r = spawnSync(process.execPath, ['--test', 'test/mock-utils.js'], { cwd: dir, encoding: 'utf8', timeout: 120000 });
    const out = (r.stdout || '') + (r.stderr || '');
    const m = out.match(/^[#ℹ]\s*pass\s+(\d+)/m);
    const f = out.match(/^[#ℹ]\s*fail\s+(\d+)/m);
    if (!m) return { error: 'unparsable', detail: out.split('\n').filter((l) => /not ok|Error|✖/.test(l)).slice(0, 8).join('\n') };
    const passed = Number(m[1]);
    const failed = f ? Number(f[1]) : 0;
    const fail = out.split('\n').filter((l) => /^\s*(?:not ok |✖ )/.test(l)).map((l) => l.replace(/^\s*(?:not ok \d+ - |✖ )/, '').replace(/ \(\d.*$/, '').trim()).slice(0, 8);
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
