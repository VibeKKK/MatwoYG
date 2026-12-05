// lib/fanout.mjs 的 downgradedNote 契约测试：弱证据必须在屏幕上说出来。
//
// 2026-12-06 改：REVISE 不再降级成「没结论」，改成 weak（弱证据，照常算重做）。
// 起因：.atw/jobs 里 22 次 fanout 失败有 5 次（23%）栽在「父审说了话但没给文件:行」。
// AutoGen / CrewAI 的 manager 收到 feedback 就直接重派，从不要求 feedback 有格式。
// 格式是给「落地核对」用的，不该是投票的前提。
import { downgradedNote, summarizeFanout, VERDICT } from '../lib/fanout.mjs';

const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });

// 1. 没有弱证据票 → 不许多出一句话（不然每行汇总都拖一条尾巴）
check('全是正常票时不出声', downgradedNote([{ id: 'a', verdict: VERDICT.pass }]) === '');
check('空数组不出声', downgradedNote([]) === '');
check('null 不炸', downgradedNote(null) === '');

// 2. 一张没有「文件:行」的弱证据票
const one = downgradedNote([{ id: 'a', verdict: VERDICT.revise, weak: true, weakWhy: 'revise-without-citation' }]);
check('点出张数', one.includes('1 张'), one);
check('说明是弱证据', one.includes('弱证据'), one);
check('带出原因', one.includes('revise-without-citation'), one);

// 3. 两种弱证据原因同时出现时都要列
const two = downgradedNote([
  { id: 'a', verdict: VERDICT.revise, weak: true, weakWhy: 'revise-without-citation' },
  { id: 'b', verdict: VERDICT.revise, weak: true, weakWhy: 'revise-citation-unverifiable' },
]);
check('两种原因都列', two.includes('revise-without-citation') && two.includes('revise-citation-unverifiable'), two);
check('张数是 2', two.includes('2 张'), two);

// 4. 兼容老字段 downgraded（旧账本复盘时仍认）
const legacy = downgradedNote([{ id: 'a', verdict: VERDICT.none, downgraded: 'revise-without-citation' }]);
check('老字段 downgraded 仍认', legacy.includes('1 张'), legacy);

// 5. 判定：弱证据的 REVISE 仍然算 REVISE（触发重做），不再算 unreviewed
const s = summarizeFanout([
  { id: 'a', verdict: VERDICT.pass },
  { id: 'b', verdict: VERDICT.revise, weak: true },
]);
check('弱证据仍算 REVISE', s.counts.REVISE === 1, JSON.stringify(s.counts));
check('弱证据不算 unreviewed', s.counts.unreviewed === 0, JSON.stringify(s.counts));
check('有 REVISE 就 state 是 REVISE', s.state === 'REVISE', s.state);

let pass = 0; let fail = 0;
for (const x of results) {
  if (x.ok) { pass++; console.log('  ✓ ' + x.name); }
  else { fail++; console.log('  ✗ ' + x.name + (x.detail ? '  → ' + x.detail : '')); }
}
console.log('\n通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail === 0 ? 0 : 1);
