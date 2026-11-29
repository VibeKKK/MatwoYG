// assay/assay.test.mjs —— 判据自己的测试。判据错会静默放行，比产物错更贵。
import assert from 'node:assert/strict';
import { toClaim, parseTriplet, assay, tally, V, novelty } from './index.mjs';

const t = [];
const test = (n, f) => t.push([n, f]);
const J = (arr) => arr.join(String.fromCharCode(10));

const GOOD = J([
  'ANSWER: 幂等就是重复执行后资源状态不变。',
  'EVIDENCE: lib/store.mjs:41 每次写都递增 rev。',
  'FALSIFY: 若第二次 200 但 rev 没变，说明被缓存吞了（可查 lib/store.mjs:52）。',
]);
const VAGUE = J([
  'ANSWER: 幂等是指重复执行结果相同。',
  'EVIDENCE: 来自常见定义。',
  'FALSIFY: 如果资源状态变了，就说明不是幂等的。',
]);

test('三标签切分：FALSIFY 不被吞进 EVIDENCE', () => {
  const p = parseTriplet(GOOD);
  assert.equal(p.falsify.includes('rev 没变'), true);
  assert.equal(p.evidence.includes('FALSIFY'), false);
  assert.equal(p.malformed, false);
});

test('落盘产物里的 --- raw --- 段必须截断', () => {
  const p = parseTriplet(J([GOOD, '', '--- raw ---', 'ANSWER: 原文备份 ANSWER: 幂等是指……']));
  assert.equal(p.falsify.includes('raw'), false);
});

test('有锚的反证判 PASS', () => {
  const r = assay(toClaim({ id: 'a', text: GOOD }));
  assert.equal(r.verdict, V.pass, JSON.stringify(r.fails));
});

test('把定义反过来说（无锚）判 REVISE —— 真跑里 8B 就是这样', () => {
  const r = assay(toClaim({ id: 'b', text: VAGUE }));
  assert.equal(r.verdict, V.revise);
  assert.match(r.fails[0].why, /没有任何可核的锚/);
});

test('空结论判 REVISE', () => {
  assert.equal(assay(toClaim({ id: 'c', text: 'ANSWER:' })).verdict, V.revise);
});

test('只有含糊词且过短判 REVISE', () => {
  assert.equal(assay(toClaim({ id: 'd', text: 'ANSWER: 可能吧' })).verdict, V.revise);
});

test('没给反证：warn（UNSURE）而不是 fail —— 老通道给不了', () => {
  // 2026-11-29 修存量红：原来 ANSWER 只有「结论是 X。」，去掉标点剩 4 字符，
  // 被 stubAnswer（门槛 8，2026-11-25 从 12 降下来）先判死 —— 用例本意测「缺 falsify」，
  // 却一直在测另一个判据。把 ANSWER 写足，让它只测本意。
  const r = assay(toClaim({ id: 'e', text: J(['ANSWER: 结论是 X，因为那一行真的这么写。', 'EVIDENCE: 读了 lib/x.mjs:9 看到的。']) }));
  assert.equal(r.verdict, V.unsure);
});

test('novelty：反证原样复述结论 → fresh=0 且 ratio=0', () => {
  const n = novelty('幂等是指资源状态不变', '幂等是指资源状态不变');
  assert.equal(n.fresh, 0);
  assert.equal(n.ratio, 0);
});

test('novelty：真换了说法（有虚词但无内容新词）不该判同义反复', () => {
  const n = novelty('如果资源状态改变则不是幂等', '幂等是指资源状态不变');
  assert.ok(n.ratio > 0.2, 'ratio=' + n.ratio);
});

test('brief 有硬预算：不超过 4 行', () => {
  const r = assay(toClaim({ id: 'f', text: GOOD }));
  assert.ok(r.brief.split(String.fromCharCode(10)).length <= 4);
});

test('tally：算得出「省了多少眼」', () => {
  const rs = [assay(toClaim({ id: 'x', text: GOOD })), assay(toClaim({ id: 'y', text: VAGUE }))];
  const s = tally(rs);
  assert.equal(s.total, 2);
  assert.equal(s.pass, 1);
  assert.equal(s.revise, 1);
  assert.equal(s.eyeSaved, 0.5);
});

test('解析不崩：null / 空 / 纯文本都给完整形状', () => {
  for (const x of [null, '', '一段没有标签的话']) {
    const c = toClaim({ id: 'z', text: x });
    assert.equal(typeof c.answer, 'string');
    assert.equal(typeof c.falsify, 'string');
  }
});

let bad = 0;
for (const [n, f] of t) {
  try { f(); console.log('  ok  ' + n); }
  catch (e) { bad++; console.log('  FAIL ' + n + ' → ' + String(e.message).slice(0, 200)); }
}
console.log(bad === 0 ? 'assay: ' + t.length + '/' + t.length + ' 全过' : 'assay: ' + bad + ' 条失败');
process.exit(bad === 0 ? 0 : 1);