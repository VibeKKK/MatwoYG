import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seal, verify, formatVerify, CHAIN_CONTRACT, CHAIN_FILE } from '../lib/evidence-chain.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'chain-'));
const mk = (dir) => {
  fs.writeFileSync(path.join(dir, 'FANOUT.md'), '# fanout\n结论：2/2 过\n');
  fs.writeFileSync(path.join(dir, 'VERDICT.json'), JSON.stringify({ verdict: 'PASS', checks: 4 }) + '\n');
  fs.writeFileSync(path.join(dir, 'SNAPSHOT.json'), JSON.stringify({ taskId: 'x' }) + '\n');
};

test('盖章后校验通过，头是链摘要', () => {
  const d = tmp(); mk(d);
  const s = seal(d);
  assert.equal(s.ok, true);
  const doc = JSON.parse(fs.readFileSync(path.join(d, CHAIN_FILE), 'utf8'));
  assert.equal(doc.contract, CHAIN_CONTRACT);
  assert.equal(doc.entries.length, 3);
  assert.equal(doc.entries[0].name, 'VERDICT.json'); // 固定顺序：结论在前
  assert.equal(doc.head, s.head);
  const v = verify(d);
  assert.equal(v.ok, true);
  assert.equal(v.broken.length, 0);
  assert.match(formatVerify(v), /过 · 3 个产物字节未变/);
});

test('改一个字节就断，并指出是哪个文件', () => {
  const d = tmp(); mk(d); seal(d);
  fs.appendFileSync(path.join(d, 'FANOUT.md'), '补一句\n');
  const v = verify(d);
  assert.equal(v.ok, false);
  assert.equal(v.broken[0].name, 'FANOUT.md');
  assert.match(v.broken[0].why, /字节变了/);
  assert.match(formatVerify(v), /不过 —— FANOUT\.md/);
});

test('删掉文件 = 文件没了，不是过', () => {
  const d = tmp(); mk(d); seal(d);
  fs.unlinkSync(path.join(d, 'VERDICT.json'));
  const v = verify(d);
  assert.equal(v.ok, false);
  assert.equal(v.broken[0].why, '文件没了');
});

test('没盖章 = 判不了，不许当结论', () => {
  const d = tmp(); mk(d);
  const v = verify(d);
  assert.equal(v.ok, false);
  assert.equal(v.sealed, false);
  assert.match(formatVerify(v), /判不了/);
});

test('盖过章后再加产物：链仍过，但报出没进链的文件', () => {
  const d = tmp(); mk(d); seal(d);
  fs.writeFileSync(path.join(d, 'notes.md'), '盖完章又写了一段\n');
  const v = verify(d);
  assert.equal(v.ok, true);
  assert.deepEqual(v.extra, ['notes.md']);
  assert.match(formatVerify(v), /又有 1 个产物没在链里|另有 1 个产物没在链里/);
});

test('已盖章且完好时重盖 = 不动；链断了重盖要 --force', () => {
  const d = tmp(); mk(d);
  const first = seal(d);
  const again = seal(d);
  assert.equal(again.already, true);
  assert.equal(again.head, first.head);
  fs.appendFileSync(path.join(d, 'FANOUT.md'), '被改了\n');
  assert.throws(() => seal(d), /已有链但校验不过/);
  const forced = seal(d, { force: true });
  assert.equal(forced.already, false);
  assert.equal(verify(d).ok, true);
});