import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inlineFiles, buildChildPrompt } from '../lib/fanout.mjs';
import { collectRefs } from '../lib/pregate.mjs';
import { assay, toClaim, V } from '../assay/index.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-inline-'));
const write = (dir, rel, body) => {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body, 'utf8');
  return p;
};

test('inlineFiles 读出原文与真实行号', () => {
  const d = tmp();
  write(d, 'a.mjs', 'const X = 3;' + String.fromCharCode(10) + 'const Y = 4;' + String.fromCharCode(10));
  const pack = inlineFiles(['a.mjs'], { cwd: d });
  assert.equal(pack.files.length, 1);
  assert.equal(pack.files[0].path, 'a.mjs');
  assert.equal(pack.files[0].text.includes('const X = 3;'), true);
  assert.equal(pack.truncated, 0);
});

test('读不到的文件进 truncated，不抛错', () => {
  const d = tmp();
  const pack = inlineFiles(['没有这个文件.mjs'], { cwd: d });
  assert.equal(pack.files.length, 0);
  assert.equal(pack.truncated, 1);
});

test('超限文件进 truncated 并截断', () => {
  const d = tmp();
  write(d, 'big.mjs', 'x'.repeat(5000));
  const pack = inlineFiles(['big.mjs'], { cwd: d, cap: 100 });
  assert.equal(pack.files.length, 0);
  assert.equal(pack.truncated, 1);
});

test('提示词里带真实行号的左列', () => {
  const d = tmp();
  write(d, 'a.mjs', 'const X = 3;' + String.fromCharCode(10) + 'const Y = 4;' + String.fromCharCode(10));
  const pack = inlineFiles(['a.mjs'], { cwd: d });
  const p = buildChildPrompt('任务', 0, 1, undefined, pack.files);
  assert.equal(/^\s+1 \| const X = 3;$/m.test(p), true);
  assert.equal(p.includes('const X = 3;'), true);
  // 不许再出现可被 8B 原样照抄的占位符「路径:行号」
  assert.equal(p.includes('路径:行号'), false);
});

test('单一内联文件时 collectRefs 认「第 N 行」', () => {
  const d = tmp();
  write(d, 'a.mjs', ['l1', 'l2', 'l3', 'l4'].join(String.fromCharCode(10)));
  const got = collectRefs([{ id: 'c1', evidence: '第 3 行就是这么写的', answer: '' }], { cwd: d, singleFile: 'a.mjs' });
  assert.equal(got.files, 1);
  assert.equal(got.text.includes('3: l3'), true);
});

test('没给 singleFile 时「第 N 行」取不到东西（不猜文件）', () => {
  const d = tmp();
  write(d, 'a.mjs', ['l1', 'l2'].join(String.fromCharCode(10)));
  const got = collectRefs([{ id: 'c1', evidence: '第 2 行', answer: '' }], { cwd: d });
  assert.equal(got.files, 0);
});

test('照抄提示词残片判死（路径:行号 / --inline-files）', () => {
  const claim = (t) => toClaim({ id: 'c', source: 'ollama', text: t, answer: t, evidence: t, falsify: '第 16 行其实是别的' });
  const r1 = assay(claim('EVIDENCE: 路径:行号 16'), { wantFileAnchor: true });
  assert.equal(r1.verdict, V.revise);
  const r2 = assay(claim('EVIDENCE: --inline-files lib/a.mjs 16'), { wantFileAnchor: true });
  assert.equal(r2.verdict, V.revise);
});

test('源码守卫：单一内联文件的行号判据真的接在四处', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const fr = fs.readFileSync(path.join(root, 'lib/fanout-run.mjs'), 'utf8');
  assert.equal(fr.includes('singleInline'), true);
  assert.equal(/collectRefs\(slice, \{ cwd, singleFile: singleInline/.test(fr), true);
  const pg = fs.readFileSync(path.join(root, 'lib/pregate.mjs'), 'utf8');
  assert.equal(pg.includes('singleFile = null'), true);
  const as = fs.readFileSync(path.join(root, 'assay/tests.mjs'), 'utf8');
  assert.equal(as.includes('路径:行号'), true);
});
