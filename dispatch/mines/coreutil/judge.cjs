'use strict';
// 判官：undici 作者自己写的 test/util.js（19 条）。沙箱放：上游测试原文 + 我们的 util。
// 测试只依赖 lib/core/errors 与 lib/core/util —— 前者用仓库自己的实现（原始字节，不改），后者是候选。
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

function run (implFile) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coreutil-judge-'));
  const UP = path.join(MINE, 'upstream');
  const REAL = path.resolve(MINE, '../../..', '_external', 'undici');
  try {
    fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'lib', 'core'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'sandbox', version: '1.0.0' }));
    fs.copyFileSync(path.join(UP, 'test', 'util.js'), path.join(dir, 'test', 'util.js'));
    // 上游 lib 除 core/util.js 外整棵接进来：junction 目录 + 复制 core 里的文件。
    for (const e of fs.readdirSync(path.join(REAL, 'lib'))) {
      if (e === 'core') continue;
      const src = path.join(REAL, 'lib', e);
      const dst = path.join(dir, 'lib', e);
      if (fs.statSync(src).isDirectory()) fs.symlinkSync(src, dst, 'junction'); else fs.copyFileSync(src, dst);
    }
    for (const e of fs.readdirSync(path.join(UP, 'lib', 'core'))) {
      if (e === 'util.js') continue;
      fs.copyFileSync(path.join(UP, 'lib', 'core', e), path.join(dir, 'lib', 'core', e));
    }
    if (!fs.existsSync(implFile)) return { error: 'missing', detail: '候选文件不存在：' + implFile };
    fs.copyFileSync(implFile, path.join(dir, 'lib', 'core', 'util.js'));
    const r = spawnSync(process.execPath, ['--test', 'test/util.js'], { cwd: dir, encoding: 'utf8', timeout: 120000 });
    const out = (r.stdout || '') + (r.stderr || '');
    const pass = Number((out.match(/pass ([0-9]+)/) || [])[1] || 0);
    const fail = Number((out.match(/fail ([0-9]+)/) || [])[1] || 0);
    return { tests: pass + fail, passed: pass, failed: fail, failNames: out.split(String.fromCharCode(10006)).slice(1, 21).map((x) => x.split(String.fromCharCode(10))[0].trim()) };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
if (require.main === module) {
  const target = process.argv[2];
  const r = run(target);
  console.log(JSON.stringify(r));
  if (r.error) process.exit(5);
  process.exit(r.failed ? 1 : 0);
}
module.exports = { run };
