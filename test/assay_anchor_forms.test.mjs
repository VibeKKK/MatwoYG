// test/assay_anchor_forms.test.mjs —— 引用的三种写法都得算数。
// 2026-11-29 实测事故：prompt 的内联分支说「只有一个文件时不写文件名也算数（写「第 16 行」）」，
// assay 的 FILE_LINE_RE 却只认 path:N → deepseek 老实写「lib/cite-check.mjs 第 67 行」被判死。
// 注意闸门有两层，口径必须一起看：
//   lib/pregate.mjs 的 FILE_LINE 已经宽（路径+12 个非字母数字+数字），LINE_WORD 连「第 N 行」都认；
//   assay/tests.mjs 的 fileAnchor 才是窄的那个 —— 这个文件锁的就是它。
import assert from 'node:assert';
import { runFanout } from '../lib/fanout-run.mjs';

const NL = String.fromCharCode(10);
const evLine = 'EVIDENCE:' + NL + '读了 lib/fanout-run.mjs，第 3 行是 import 区。';
const evBare = 'EVIDENCE:' + NL + '第 3 行是 import 区，我照左列念的。';
const fColon = 'FALSIFY:' + NL + '如果 lib/fanout-run.mjs:1 那行不是 import 而是别的，上面这句就错了。';
const fSpaced = 'FALSIFY:' + NL + '我赌的是 lib/fanout-run.mjs 第 89 行其实是 console.log，不是别的。';
const fBare = 'FALSIFY:' + NL + '我赌的是第 12 行其实是导出语句，如果不是，那我就错了。';
const fHollow = 'FALSIFY:' + NL + '如果我的理解有偏差，那可能不太对。';
const childOf = (evidence, falsify) => async () => ({
  ok: true,
  addedText: ['ANSWER: 这个模块负责把引文落到真实行上。', evidence, falsify].join(NL),
});
const countReview = () => {
  const c = { n: 0 };
  c.ask = async () => { c.n += 1; return { ok: true, addedText: JSON.stringify({ reviews: [{ id: 'child-1', verdict: 'PASS', why: 'lib/fanout-run.mjs:1 核对过' }, { id: 'child-2', verdict: 'PASS', why: 'lib/fanout-run.mjs:1 核对过' }] }) }; };
  return c;
};
const whyOf = (r) => r.reviews.map((x) => String(x.reason || '')).join(' | ');
const killed = (r) => /反证区判死/.test(whyOf(r));
let pass = 0, fail = 0;
async function ta(name, fn) { try { await fn(); pass += 1; console.log('  ok  ' + name); } catch (e) { fail += 1; console.log('  FAIL ' + name + ' — ' + (e && e.message || e)); } }
console.log('assay anchor forms');

await ta('path:N 照旧放行（不许改坏原有形状）', async () => {
  const c = countReview();
  const r = await runFanout({ task: 't', parts: 2, ask: childOf(evLine, fColon), reviewAsk: c.ask, reviewChunk: 0 });
  assert.ok(c.n > 0, '有锚却被拦：' + whyOf(r).slice(0, 160));
  assert.ok(!killed(r));
});

await ta('「path 第 N 行」（空格分隔、无冒号）也算锚 —— deepseek 那次被误杀的就是这个写法', async () => {
  const c = countReview();
  const r = await runFanout({ task: 't', parts: 2, ask: childOf(evLine, fSpaced), reviewAsk: c.ask, reviewChunk: 0 });
  assert.ok(c.n > 0, '「path 第 N 行」被拦掉了，规则允诺的写法仍被判死：' + whyOf(r).slice(0, 200));
  assert.ok(!killed(r));
});

await ta('内联单一文件时，纯「第 N 行」也算（prompt 明写「不写文件名也算数」）', async () => {
  const c = countReview();
  const r = await runFanout({ task: 't', parts: 2, inlineFiles: ['lib/cite-check.mjs'], ask: childOf(evBare, fBare), reviewAsk: c.ask, reviewChunk: 0 });
  assert.ok(c.n > 0, '内联单一文件下纯「第 N 行」被拦 —— 与 prompt 允诺相反：' + whyOf(r).slice(0, 200));
});

await ta('没有内联清单时，纯「第 N 行」不算锚（指向不明，不许放宽）', async () => {
  const c = countReview();
  const r = await runFanout({ task: 't', parts: 2, ask: childOf(evBare, fBare), reviewAsk: c.ask, reviewChunk: 0 });
  assert.strictEqual(c.n, 0, '没有清单也放行 = 判据失效');
  assert.ok(killed(r), whyOf(r).slice(0, 160));
});

await ta('空洞反证照旧判死', async () => {
  const c = countReview();
  const r = await runFanout({ task: 't', parts: 2, ask: childOf(evLine, fHollow), reviewAsk: c.ask, reviewChunk: 0 });
  assert.strictEqual(c.n, 0);
  assert.ok(killed(r));
});

console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 4 : 0);
