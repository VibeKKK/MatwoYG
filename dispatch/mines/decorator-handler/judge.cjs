#!/usr/bin/env node
'use strict';

// DecoratorHandler 的判官：跑 undici 作者自己写的 test/decorator-handler.js（30 条）。
//
// 用法：node judge.mjs <artifactFile>
//   候选是一个 CJS 文件，导出类（module.exports = class）。
//
// 沙箱形状按上游要求摆：候选落 lib/handler/decorator-handler.js、测试落 test/decorator-handler.js，
// node_modules 用 junction 指到 _external/undici/node_modules（测试要 @matteo.collina/tspl）。
// 本机没有 npm，所以只能借上游已装好的依赖 —— 这一条写在这里，免得后来人以为能 npm i。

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
const TEST_REL = path.join('test', 'decorator-handler.js');
const ART_REL = path.join('lib', 'handler', 'decorator-handler.js');

function judge(artifact) {
  if (!artifact || !fs.existsSync(artifact)) {
    return { ok: false, passed: 0, total: 30, fail: ['候选文件不存在'] };
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'decorator-judge-'));
  try {
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'candidate', version: '1.0.0' }), 'utf8');
    fs.mkdirSync(path.join(tmp, 'lib', 'handler'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'test'), { recursive: true });
    fs.copyFileSync(artifact, path.join(tmp, ART_REL));
    fs.copyFileSync(path.join(UPSTREAM, TEST_REL), path.join(tmp, TEST_REL));
    if (fs.existsSync(NM)) fs.symlinkSync(NM, path.join(tmp, 'node_modules'), 'junction');

    const r = spawnSync(process.execPath, ['--test', TEST_REL], { cwd: tmp, encoding: 'utf8', timeout: 180000 });
    const out = String(r.stdout || '') + String(r.stderr || '');
    const num = (label) => {
      const m = out.match(new RegExp('^(?:#|\\u2139)\\s*' + label + '\\s+(\\d+)$', 'm'));
      return m ? Number(m[1]) : null;
    };
    const pass = num('pass');
    const fail = num('fail');
    if (pass === null || fail === null) {
      return { ok: false, passed: 0, total: 30, fail: ['判官没读到测试汇总行（环境问题，不是候选错）'], raw: out.slice(-400) };
    }
    // 默认 reporter 打 `✖ 名字 (12.3ms)`，TAP 打 `not ok 1 - 名字` —— 两种都认，
    // 否则失败名永远是空的（只剩下一个数字 29/30，得靠人猜哪条错）。
    const names = [
      ...out.matchAll(/^not ok \d+ - (.+)$/gm),
      ...out.matchAll(/^\u2716 (.+?) \(\d/gm)
    ].map((m) => m[1].trim());
    return { ok: fail === 0 && pass >= 30, passed: pass, total: pass + fail, fail: names.slice(0, 10) };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { judge };

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  const res = judge(process.argv[2]);
  process.stdout.write(JSON.stringify(res) + '\n');
  process.exit(res.ok ? 0 : 4);
}
