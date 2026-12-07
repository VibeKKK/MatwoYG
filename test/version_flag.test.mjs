// 版本号：一个 CLI 答不出自己装的是哪一版，就没法在 issue 里对话。
// 2026-12-07 之前 `mg --version` 走到「不认识的动词」，退 2。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(decodeURIComponent(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1')), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const run = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'atwo.mjs'), ...args], { cwd: ROOT, encoding: 'utf8', timeout: 30000 });

test('--version / -v / version 三种写法都答同一个版本号', () => {
  for (const flag of ['--version', '-v', 'version']) {
    const r = run(flag);
    assert.equal(r.status, 0, flag + ' 应退 0，实际 ' + r.status + '：' + (r.stdout || r.stderr));
    assert.match(r.stdout, new RegExp(pkg.version.replace(/\./g, '\\.')), flag + ' 输出里应有版本号 ' + pkg.version);
    assert.doesNotMatch(r.stdout, /不认识的动词/, flag + ' 不该落到未知动词分支');
  }
});

test('--version --json 给机器读的结构', () => {
  const r = run('--version', '--json');
  assert.equal(r.status, 0);
  const j = JSON.parse(r.stdout);
  assert.equal(j.data.version, pkg.version);
  assert.equal(j.ok, true);
});
