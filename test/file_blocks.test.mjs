// test/file_blocks.test.mjs —— 从回答文本里捞带路径的代码块，再安全落盘。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyFileBlocks, extractFileBlocks } from '../lib/file-blocks.mjs';

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass += 1; console.log('  ✓ ' + name); }
  catch (e) { fail += 1; console.log('  ✗ ' + name + ' — ' + (e && e.message || e)); }
}

function withTmp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbtest-'));
  try { return fn(dir); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

console.log('file-blocks');

t('extract：一个正常 file 块 → 一条、路径对、内容是内部原文', () => {
  const text = '说明\n```file:lib/foo.mjs\nconst a = 1;\n```\n后面';
  const { files, rejected } = extractFileBlocks(text);
  assert.equal(files.length, 1);
  assert.equal(files[0].path, 'lib/foo.mjs');
  assert.equal(files[0].content, 'const a = 1;');
  assert.equal(rejected.length, 0);
});

t('extract：普通代码块 → files 空，rejected 记「没有路径标记」', () => {
  const { files, rejected } = extractFileBlocks('```js\nconst a = 1;\n```');
  assert.equal(files.length, 0);
  assert.equal(rejected.length, 1);
  assert.ok(rejected[0].reason.includes('没有路径标记'), rejected[0].reason);
});

t('extract：空文本 → 两边都空', () => {
  const { files, rejected } = extractFileBlocks('');
  assert.equal(files.length, 0);
  assert.equal(rejected.length, 0);
});

t('extract：../ 跳出仓库 → rejected 含「..」', () => {
  const { files, rejected } = extractFileBlocks('```file:../x.mjs\nx\n```');
  assert.equal(files.length, 0);
  assert.equal(rejected.length, 1);
  assert.ok(rejected[0].reason.includes('..'), rejected[0].reason);
});

t('extract：绝对路径 → rejected 含「绝对路径」', () => {
  const { files, rejected } = extractFileBlocks('```file:/etc/passwd\nx\n```');
  assert.equal(files.length, 0);
  assert.equal(rejected.length, 1);
  assert.ok(rejected[0].reason.includes('绝对路径'), rejected[0].reason);
});

t('extract：盘符冒号 → rejected 含「冒号」', () => {
  const { files, rejected } = extractFileBlocks('```file:C:/x.mjs\nx\n```');
  assert.equal(files.length, 0);
  assert.equal(rejected.length, 1);
  assert.ok(rejected[0].reason.includes('冒号'), rejected[0].reason);
});

t('extract：file: 后面为空 → rejected 含「路径为空」', () => {
  const { files, rejected } = extractFileBlocks('```file:\nx\n```');
  assert.equal(files.length, 0);
  assert.equal(rejected.length, 1);
  assert.ok(rejected[0].reason.includes('路径为空'), rejected[0].reason);
});

t('extract：同路径两份 → 取第二份，第一份 reason 含「最后一份」', () => {
  const text = [
    '```file:lib/dup.mjs', 'first', '```',
    '```file:lib/dup.mjs', 'second', '```',
  ].join('\n');
  const { files, rejected } = extractFileBlocks(text);
  assert.equal(files.length, 1);
  assert.equal(files[0].content, 'second');
  assert.equal(rejected.length, 1);
  assert.ok(rejected[0].reason.includes('最后一份'), rejected[0].reason);
});

t('extract：两个不同路径 → 两条', () => {
  const text = [
    '```file:a.mjs', 'A', '```',
    '```file:b.mjs', 'B', '```',
  ].join('\n');
  const { files } = extractFileBlocks(text);
  assert.equal(files.length, 2);
  assert.equal(files[0].path, 'a.mjs');
  assert.equal(files[1].path, 'b.mjs');
});

t('extract：缩进 / 空行 / 其它符号原样保留', () => {
  const body = 'export function x(a) {\n  if (a) {\n\n    return $`${a} -> #tag`;\n  }\n}\n\t// tail 中文 ✓';
  const { files } = extractFileBlocks('```file:lib/keep.txt\n' + body + '\n```');
  assert.equal(files.length, 1);
  assert.equal(files[0].content, body);
});

t('apply：写一个文件 → 磁盘一致、written 一条、failed 空', () => {
  withTmp((dir) => {
    const content = 'const a = 1;\n';
    const { written, failed } = applyFileBlocks(dir, [{ path: 'a.mjs', content }]);
    assert.equal(fs.readFileSync(path.join(dir, 'a.mjs'), 'utf8'), content);
    assert.equal(written.length, 1);
    assert.equal(written[0], 'a.mjs');
    assert.equal(failed.length, 0);
  });
});

t('apply：父目录不存在 → 自动建', () => {
  withTmp((dir) => {
    const { written, failed } = applyFileBlocks(dir, [{ path: 'sub/dir/a.mjs', content: 'x' }]);
    assert.equal(failed.length, 0);
    assert.equal(written.length, 1);
    assert.equal(fs.readFileSync(path.join(dir, 'sub/dir/a.mjs'), 'utf8'), 'x');
  });
});

t('apply：../evil.mjs → failed 一条，目录外没有落盘', () => {
  withTmp((dir) => {
    const outside = path.join(path.dirname(dir), 'evil.mjs');
    assert.equal(fs.existsSync(outside), false);
    const { written, failed } = applyFileBlocks(dir, [{ path: '../evil.mjs', content: 'x' }]);
    assert.equal(written.length, 0);
    assert.equal(failed.length, 1);
    assert.equal(failed[0].path, '../evil.mjs');
    assert.equal(fs.existsSync(outside), false);
  });
});

t('apply：空 files → 两边都空，不抛错', () => {
  withTmp((dir) => {
    const { written, failed } = applyFileBlocks(dir, []);
    assert.equal(written.length, 0);
    assert.equal(failed.length, 0);
  });
});

console.log('\n' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
