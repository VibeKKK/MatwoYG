// 判官两条纪律的回归闸：格式一致 + 错误消息原文出现。
// 第二条测试是「真接入」：塞一个只差大小写的假候选，闸必须红（exit 4）。
import test from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

const ROOT = process.cwd();
const LINT = path.join(ROOT, 'exp/judge-lint.mjs');

test('判官纪律：真候选全过', () => {
  const r = spawnSync(process.execPath, [LINT], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, (r.stdout || '') + (r.stderr || ''));
  assert.match(r.stdout, /全部通过/);
});

test('判官纪律：只差大小写的错误消息必须被抓', () => {
  const mine = path.join(ROOT, '.probe/lintmine');
  fs.mkdirSync(path.join(mine, 'upstream/lib'), { recursive: true });
  fs.writeFileSync(path.join(mine, 'upstream/lib/thing.js'),
    "'use strict';\nconst { InvalidArgumentError } = require('./errors');\nfunction check (x) { if (typeof x !== 'string') throw new InvalidArgumentError('the name must be a string'); }\nmodule.exports = { check };\n", 'utf8');
  fs.writeFileSync(path.join(mine, 'cand.js'),
    "'use strict';\nconst { InvalidArgumentError } = require('./errors');\nfunction check (x) { if (typeof x !== 'string') throw new InvalidArgumentError('The name must be a string'); }\nmodule.exports = { check };\n", 'utf8');
  // 用 | 分隔：MSYS 会把 a:b 里的冒号当路径分隔符改写掉
  const arg = '.probe/lintmine|.probe/lintmine/cand.js';
  const r = spawnSync(process.execPath, [LINT, '--pairs', arg], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 4, '应当以 4 退出：' + (r.stdout || ''));
  assert.match(r.stdout, /message.*the name must be a string/i);
});
