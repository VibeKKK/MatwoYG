#!/usr/bin/env node
'use strict';

// nanoid 核心的判官：跑 nanoid 作者自己写的 test/index.test.js（34 条）与
// test/non-secure.test.js（9 条），共 43 条 —— 作者的测试，不是我们的。
//
// 用法：node judge.mjs <artifactDir>
//   候选必须提供与上游同名同形状的四个文件：
//     index.js / index.browser.js / url-alphabet/index.js / non-secure/index.js
//   缺一个就按「文件缺失」记失败（不猜、不补桩）。
//
// 为什么不用 npm 安装上游测试依赖：上游这两个测试只用 node:assert + node:test，
// 零依赖，所以沙箱只要 package.json{type:module} 就能跑。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UPSTREAM = path.join(HERE, 'upstream');
const NEED = ['index.js', 'index.browser.js', 'url-alphabet/index.js', 'non-secure/index.js'];
const TESTS = ['test/index.test.js', 'test/non-secure.test.js'];

function copyFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

export function judge(dir) {
  if (!dir || !fs.existsSync(dir)) {
    return { ok: false, passed: 0, total: 43, fail: ['候选目录不存在'], missing: NEED };
  }
  const missing = NEED.filter((rel) => !fs.existsSync(path.join(dir, rel)));
  if (missing.length) {
    return { ok: false, passed: 0, total: 43, fail: [], missing, note: '缺文件：' + missing.join(', ') };
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nanoid-judge-'));
  try {
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'candidate', type: 'module' }), 'utf8');
    for (const rel of NEED) copyFile(path.join(dir, rel), path.join(tmp, rel));
    for (const rel of TESTS) copyFile(path.join(UPSTREAM, rel), path.join(tmp, rel));

    const r = spawnSync(process.execPath, ['--test', ...TESTS], { cwd: tmp, encoding: 'utf8', timeout: 240000 });
    const out = String(r.stdout || '') + String(r.stderr || '');
    // node --test 的默认 reporter 打 `ℹ pass 34`，TAP reporter 打 `# pass 34` —— 两种都要认，
    // 否则判官恒返 0 而看起来像「实现全错」（第一次就踩了：参考实现也被判 0/43）。
    const num = (label) => {
      const m = out.match(new RegExp('^(?:#|\\u2139)\\s*' + label + '\\s+(\\d+)$', 'm'));
      return m ? Number(m[1]) : null;
    };
    const pass = num('pass');
    const fail = num('fail');
    if (pass === null || fail === null) {
      return { ok: false, passed: 0, total: 43, fail: ['判官没读到测试汇总行（环境问题，不是候选错）'], raw: out.slice(-400) };
    }
    const names = [...out.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
    const total = pass + fail || 43;
    return { ok: fail === 0 && pass >= 43, passed: pass, total, fail: names.slice(0, 12) };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const target = process.argv[2];
  const res = judge(target);
  process.stdout.write(JSON.stringify(res) + '\n');
  process.exit(res.ok ? 0 : 4);
}
