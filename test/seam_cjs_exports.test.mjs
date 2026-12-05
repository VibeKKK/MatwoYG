import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { cjsExportsOf, exportsOf } from '../quarry/lib/seam.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

// 2026-12-05 的事故：undici 的 `lib/web/cache/cachestorage.js` 写
// `module.exports = { CacheStorage }`，解析出 0 个导出 →
// carve 报「这个单元没有导出，切不出题」，整条 CJS 支线看着像不支持。
test('单元素对象导出抓得到（末尾没有逗号也不能漏）', () => {
  assert.deepEqual(cjsExportsOf('module.exports = {\n  CacheStorage\n}\n'), ['CacheStorage']);
});

test('多元素对象导出抓得到，且顺序就是书写顺序', () => {
  assert.deepEqual(cjsExportsOf('module.exports = {\n  A,\n  B,\n  D\n}\n'), ['A', 'B', 'D']);
});

test('`{ B: c }` 只导出 B —— 值里的标识符不是对外名字', () => {
  assert.deepEqual(cjsExportsOf('module.exports = {\n  A,\n  B: c,\n  D\n}\n'), ['A', 'B', 'D']);
});

test('`{ x: require("./y") }` 不把 require 造进种子', () => {
  assert.deepEqual(cjsExportsOf('module.exports = { x: require("./y") }'), ['x']);
});

test('class / function / 单标识符三种老形态没被改坏', () => {
  assert.deepEqual(cjsExportsOf('module.exports = class Foo {}'), ['Foo']);
  assert.deepEqual(cjsExportsOf('module.exports = function bar () {}'), ['bar']);
  assert.deepEqual(cjsExportsOf('const baz = 1\nmodule.exports = baz\n'), ['baz']);
});

test('ESM 解析器没被牵连', () => {
  assert.deepEqual(exportsOf('export function a () {}\nexport const b = 1\n'), ['a', 'b']);
});

// 真语料再看一眼：这三个文件是整条 CJS 支线的全部弹药
test('undici 的三个 CJS 单元都能解析出导出（否则 carve 全废）', () => {
  const cases = [
    ['_external/undici/lib/cache/memory-cache-store.js', 'MemoryCacheStore'],
    ['_external/undici/lib/cache/sqlite-cache-store.js', 'SqliteCacheStore'],
    ['_external/undici/lib/web/cache/cachestorage.js', 'CacheStorage'],
  ];
  for (const [rel, expectName] of cases) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) continue; // 外部仓不在时跳过，不当失败
    const names = cjsExportsOf(fs.readFileSync(abs, 'utf8'));
    assert.ok(names.includes(expectName), `${rel} 应该导出 ${expectName}，实得 ${JSON.stringify(names)}`);
  }
});
