import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { findAtwo, parseCheckText, factoryCheck, factoryAll, formatFactory } from '../lib/factory.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OWTA = path.dirname(HERE);

test('找得到 atwo：从 owta 目录往上走', () => {
  const p = findAtwo(OWTA);
  assert.ok(p && p.endsWith('atwo.mjs'), '这台机器上 atwo.mjs 应该在仓库根，实际：' + p);
});

test('找不到 atwo 时返回 null，不抛错', () => {
  assert.equal(findAtwo(os.tmpdir()), null);
});

test('抠三层：正常输出', () => {
  const r = parseCheckText(['产物  x.mjs', '形状    过', '语法    过', '判定  通过'].join(String.fromCharCode(10)));
  assert.deepEqual(r, { shape: '过', syntax: '过', verdict: '通过' });
});

test('抠不到就是 null —— 不猜', () => {
  const r = parseCheckText('完全不认识的输出');
  assert.deepEqual(r, { shape: null, syntax: null, verdict: null });
});

test('没有 atwo 的机器：skipped，不当成通过也不当成不通过', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'owta-fact-'));
  fs.writeFileSync(path.join(tmp, 'x.mjs'), 'export const a = 1;' + String.fromCharCode(10));
  const r = factoryCheck(tmp, 'x.mjs');
  assert.equal(r.skipped, true);
  assert.equal(r.ok, false);
  assert.match(r.why, /没有 atwo/);
});

test('产物不存在：skipped 并说清哪个文件', () => {
  const r = factoryCheck(OWTA, '.arena/绝不存在.mjs');
  assert.equal(r.skipped, true);
  assert.match(r.why, /不存在/);
});

test('好文件出厂检验过（真调 atwo check --json）', () => {
  const r = factoryCheck(OWTA, 'lib/metrics.mjs');
  assert.equal(r.skipped, false, '这台机器上应该能真跑，实际跳过原因：' + r.why);
  assert.equal(r.ok, true, 'metrics.mjs 应该过，实际：' + r.why);
  // 2026-11-30 改：出厂检验读的是 matwoyg-check JSON 契约，不是人类文案。
  // 原来这里断言 layers.shape / layers.syntax（三层文本的标签），而 atwo check 的输出
  // 早就变成「✓ 文件 · 过」一行 —— 于是每一件产物都拿 why「退出码 0 但没读到三层结论」，
  // 实测 4 件送检 0 件通过，连 `return n * (n + 1) / 2` 这种标准答案都被判死。
  assert.equal(r.layers.contract, 'matwoyg-check/1');
  assert.equal(r.layers.verdict, '过');
  assert.equal(r.layers.gaps, 0);
});

test('坏文件判不过：语法错必须拦住', () => {
  const bad = path.join(OWTA, '.arena', 'factory-bad.mjs');
  fs.mkdirSync(path.dirname(bad), { recursive: true });
  fs.writeFileSync(bad, 'export function f( {' + String.fromCharCode(10), 'utf8');
  const r = factoryCheck(OWTA, '.arena/factory-bad.mjs');
  assert.equal(r.ok, false, '语法错的文件不该被放行');
  assert.equal(r.skipped, false);
  try { fs.unlinkSync(bad); } catch { /* 清理失败不影响结论 */ }
});

test('批量：任何一件不过整体就不过', () => {
  const r = factoryAll(OWTA, ['lib/metrics.mjs', '.arena/绝不存在.mjs']);
  assert.equal(r.total, 2);
  assert.equal(r.ok, false);
  assert.equal(r.skipped, false);
});

test('人话：三种形状都不吞信息', () => {
  assert.match(formatFactory({ skipped: true, why: '没有 atwo' }), /没做/);
  assert.match(formatFactory({ ok: true, layers: { shape: '过', syntax: '过', verdict: '通过' }, ms: 12 }), /过/);
  assert.match(formatFactory({ ok: false, why: '形状 不过' }), /不过/);
});
