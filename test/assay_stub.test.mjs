// assay 第五、六类假产出的判据：只交序号 / 引用抄成尖括号模板。
// 2026-11-25 真跑证据：三路 GUI 通道（trae/workbuddy/ollama）在 canRead=false 时交回
// 「<ledger/history.log>第 123 行」+「1. 1 / 2. 2 / 3. 3」，旧判据一条都没拦住。
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { runTests, TESTS } from '../assay/tests.mjs';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ✓ ' + name); } catch (e) { fail++; console.log('  ✗ ' + name + ' — ' + e.message); } };
const names = (c, ctx) => runTests(c, ctx || {}).map((x) => x.name);

t('只交序号 → stubAnswer 判死', () => {
  assert.ok(names({ answer: '1. 1' + String.fromCharCode(10) + '2. 2' + String.fromCharCode(10) + '3. 3' }).includes('stubAnswer'));
});
t('序号后面有实质内容 → 不判', () => {
  const a = '1. 一人一地，写满 2400 字节就 rotted' + String.fromCharCode(10) + '2. 读产物给作者进 1 点 credits';
  assert.ok(!names({ answer: a }).includes('stubAnswer'));
});
t('空答复归 empty，不抢 stubAnswer 的红点', () => {
  const n = names({ answer: '' });
  assert.ok(n.includes('empty') && !n.includes('stubAnswer'));
});
t('尖括号包文件路径 → placeholderRef 判死', () => {
  assert.ok(names({ answer: '写了三处', evidence: '<ledger/history.log>第 123 行' }).includes('placeholderRef'));
});
t('markdown 自动链接与 HTML 标签不误伤', () => {
  assert.ok(!names({ answer: '见 <https://example.com/x.md> 与 <div> 标签' }).includes('placeholderRef'));
});
t('裸路径（无尖括号）不判 —— 那是正常引用形状', () => {
  assert.ok(!names({ answer: 'lib/adapter.mjs:132 的 ingest 只读账本' }).includes('placeholderRef'));
});
t('两条判据都是 fail 级（warn 会放行）', () => {
  const m = Object.fromEntries(TESTS.map((x) => [x.name, x.level]));
  assert.equal(m.placeholderRef, 'fail');
  assert.equal(m.stubAnswer, 'fail');
});
t('真产物回归：child-2（旧判据放行的那份）现在必被判死', () => {
  const f = path.join(HERE, '..', '.atw', 'fanout', '20261125-014038', 'child-2.md');
  if (!fs.existsSync(f)) return; // 产物目录是运行时数据，不在干净检出里
  const raw = fs.readFileSync(f, 'utf8');
  const a = (raw.match(/ANSWER:\s*([\s\S]*?)\n\s*EVIDENCE:/) || [])[1] || '';
  const n = names({ answer: a, evidence: raw });
  assert.ok(n.includes('placeholderRef'), '应判 placeholderRef，实际 ' + JSON.stringify(n));
});

console.log(String.fromCharCode(10) + 'assay_stub: ' + pass + ' 过 / ' + fail + ' 红');
if (fail) process.exit(1);