// test/real_batch.test.mjs —— 量真产物的仪器，先量它自己。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { segmentsOf, claimOf, lineRefs, auditBatch, formatRealBatch } from '../lib/real-batch.mjs';

let n = 0; let bad = 0;
const t = (name, fn) => {
  n += 1;
  try { fn(); console.log('  ok ' + name); }
  catch (e) { bad += 1; console.log('  FAIL ' + name + ' —— ' + (e && e.message)); }
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'realbatch-'));
fs.writeFileSync(path.join(tmp, 'real.mjs'), ['a', 'b', 'c', 'd'].join(String.fromCharCode(10)), 'utf8');
fs.mkdirSync(path.join(tmp, 'batch'));

const child = (id, body) => fs.writeFileSync(path.join(tmp, 'batch', 'child-' + id + '.md'), body, 'utf8');

t('四段切得开，--- raw --- 之后的原文不算进 claim', () => {
  const seg = segmentsOf('ANSWER:' + String.fromCharCode(10) + '我读了 real.mjs' + String.fromCharCode(10) + 'EVIDENCE:' + String.fromCharCode(10) + '(空)' + String.fromCharCode(10) + '--- raw ---' + String.fromCharCode(10) + '这里全是原文，不该进 claim');
  assert.equal(seg.answer.includes('real.mjs'), true);
  assert.ok(!seg.answer.includes('原文'), 'raw 段必须被切掉');
  assert.equal(seg.evidence, '(空)');
});

t('缺段不抛：只有 ANSWER 的产物也能量', () => {
  const seg = segmentsOf('ANSWER:' + String.fromCharCode(10) + '一句话');
  assert.equal(seg.answer, '一句话');
  assert.equal(seg.why, '');
});

t('claim 只取 ANSWER 与 WHY，EVIDENCE 与 FALSIFY 不给自己作证', () => {
  const claim = claimOf({ answer: 'A', evidence: 'E', falsify: 'F', why: 'W' });
  assert.ok(claim.includes('A') && claim.includes('W'));
  assert.ok(!claim.includes('E') && !claim.includes('F'), '证据与反证不能算进自述');
});

t('空批次给得出理由，不返回假通过', () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-empty-'));
  const r = auditBatch(empty, { root: tmp });
  assert.equal(r.ok, false);
  assert.ok(/child/.test(r.reason));
});

t('行号超界是硬证据：文件在、行号被编出来', () => {
  child(1, ['ANSWER:', '我读了 real.mjs:2，第 2 行确实是 b', '', 'EVIDENCE:', '(空)'].join(String.fromCharCode(10)));
  const good = auditBatch(path.join(tmp, 'batch'), { root: tmp });
  assert.equal(good.ok, true);
  assert.equal(good.parts[0].phantomLine.length, 0);

  child(2, ['ANSWER:', '我读了 real.mjs:99', '', 'EVIDENCE:', '(空)'].join(String.fromCharCode(10)));
  const r = auditBatch(path.join(tmp, 'batch'), { root: tmp });
  const p2 = r.parts.find((x) => x.id === 'child-2');
  assert.equal(p2.phantomLine.length, 1, '行号 99 超出 4 行，必须被抓到');
  assert.equal(p2.inconsistent, 1, '行号超界要折算成不一致，不能只当提示');
});

t('盘上查不到的引用只报「查不到」，不判成编造', () => {
  child(3, ['ANSWER:', '任务给的输入是 prd.md', '', 'WHY:', '因为它就在任务里'].join(String.fromCharCode(10)));
  const r = auditBatch(path.join(tmp, 'batch'), { root: tmp });
  const p3 = r.parts.find((x) => x.id === 'child-3');
  assert.deepEqual(p3.missing, ['prd.md'], '查不到的引用要留痕');
  assert.equal(p3.inconsistent, 0, '查不到 ≠ 撒谎（任务输入文件跑完就被清掉）');
});

t('零引用的那一路：missing 是 null 不是 []（判不了就说判不了）', () => {
  child(4, ['ANSWER:', '这次没有任何路径', '', 'WHY:', '只是感想'].join(String.fromCharCode(10)));
  const r = auditBatch(path.join(tmp, 'batch'), { root: tmp });
  const p4 = r.parts.find((x) => x.id === 'child-4');
  assert.equal(p4.missing, null);
  assert.equal(p4.checked, 0);
});

t('合计口径：分母只算核得动的，一致率不给假 0', () => {
  const r = auditBatch(path.join(tmp, 'batch'), { root: tmp });
  assert.equal(r.totals.parts, 4);
  assert.ok(r.totals.checked >= 0);
  if (r.totals.checked === 0) assert.equal(r.totals.ratio, null, '一条都没核成时一致率必须是 null');
  else assert.equal(typeof r.totals.ratio, 'number');
});

t('lineRefs 抓得出 path:line，且不把绝对路径算进来', () => {
  const got = lineRefs('看 lib/a.mjs:12 与 /abs/b.mjs:3');
  assert.equal(got.length, 2);
  assert.equal(got[0].path, 'lib/a.mjs');
  assert.equal(got[0].line, 12);
});

t('formatRealBatch 说人话：合计行在最后，编造要能点出路径', () => {
  const r = auditBatch(path.join(tmp, 'batch'), { root: tmp });
  const s = formatRealBatch(r);
  assert.ok(/真批次读数/.test(s));
  assert.ok(/合计/.test(s.split(String.fromCharCode(10)).pop()));
});

t('源码守卫：判定只在一处 —— 本文件不许自己造 value/verdict', () => {
  const src = fs.readFileSync(new URL('../lib/real-batch.mjs', import.meta.url), 'utf8');
  assert.ok(/from '.\/consistency.mjs'/.test(src), '必须复用 lib/consistency.mjs 的 check');
  assert.ok(!/verdict:\s*'/.test(src), '不许自己拼 verdict 字符串');
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log('');
console.log((bad ? '✗ ' : '✓ ') + 'real_batch：' + (n - bad) + '/' + n + ' 通过');
process.exit(bad ? 1 : 0);