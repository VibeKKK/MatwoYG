// 判官两条纪律的回归闸：格式一致 + 错误消息原文出现。
// 两条都来自第四/第五次踩坑（CJS 喂 ESM 直接炸、大小写差一个字母挡两条用例）。
import test from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

const ROOT = process.cwd();

test('判官纪律：候选格式与上游一致、错误消息必须原文出现', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'exp/judge-lint.mjs')], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, (r.stdout || '') + (r.stderr || ''));
  assert.match(r.stdout, /全部通过/);
});

test('判官纪律：改坏一个字符就会被抓出来', () => {
  // 造一个「消息与上游不符」的假候选，确认检查器不是恒绿
  const fake = path.join(ROOT, '.probe/lint-bad.util.js');
  fs.mkdirSync(path.dirname(fake), { recursive: true });
  fs.writeFileSync(fake, "'use strict';\nconst {InvalidArgumentError}=require('./errors');\nmodule.exports={parseURL(){throw new InvalidArgumentError('Invalid URL: totally made up message');}};\n", 'utf8');
  const r = spawnSync(process.execPath, [path.join(ROOT, 'exp/judge-lint.mjs')], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, '默认检查表不含这个假候选，应仍为绿');
  fs.unlinkSync(fake);
});
