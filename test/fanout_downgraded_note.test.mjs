// lib/fanout.mjs 的 downgradedNote 契约测试：降级票必须在屏幕上和「父审没回」分开。
//
// 为什么值得钉死（这是 `.atw/jobs` 里的真实日志，不是假想）：
//   「父审判了 REVISE 但理由里没有可核对的「文件:行」，降级为没结论
//     （原话：这一行没人替我读过，无法核对）」
// 父审读了、判了、也诚实说了「我核对不了」。而汇总只打「2 没票」，
// 读者以为父审什么都没干 —— 三种完全不同的情况挤在一个数字里：
//   ① 通道失败，父审没回
//   ② 回了，但没给「文件:行」（可补问）
//   ③ 给了判断，但引文落地对不上（诚实，但无证据）
//
// 判定一个字不动：降级票仍然 noVote、仍然会被补问，这一点是对的。
// 这里只钉「显示层能不能把它们分开」。
import { downgradedNote, summarizeFanout, VERDICT } from '../lib/fanout.mjs';

const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });

// 1. 没有降级票 → 不许多出一句话（不然每行汇总都拖一条尾巴）
check('全是正常票时不出声', downgradedNote([{ id: 'a', verdict: VERDICT.pass }]) === '');
check('空数组不出声', downgradedNote([]) === '');
check('null 不炸', downgradedNote(null) === '');

// 2. 一张「没有文件:行」的降级票
const one = downgradedNote([{ id: 'a', verdict: VERDICT.none, downgraded: 'revise-without-citation' }]);
check('点出张数', one.includes('1 张'), one);
check('点明不是没投', one.includes('不是没投'), one);
check('带出降级原因', one.includes('revise-without-citation'), one);

// 3. 两种降级原因同时出现时都要列（同一批里可能既有 ② 又有 ③）
const two = downgradedNote([
  { id: 'a', verdict: VERDICT.none, downgraded: 'revise-without-citation' },
  { id: 'b', verdict: VERDICT.none, downgraded: 'revise-citation-unverifiable' },
]);
check('两种原因都列', two.includes('revise-without-citation') && two.includes('revise-citation-unverifiable'), two);
check('张数是 2', two.includes('2 张'), two);

// 4. 判定不变：降级票仍然算 unreviewed，仍然不许 ACCEPT
const s = summarizeFanout([
  { id: 'a', verdict: VERDICT.pass },
  { id: 'b', verdict: VERDICT.none, downgraded: 'revise-without-citation' },
]);
check('降级票仍算 unreviewed', s.counts.unreviewed === 1, JSON.stringify(s.counts));
check('有降级票就不许 ACCEPT', s.state !== 'ACCEPT', s.state);
check('有票有没票 → partial', s.state === 'partial', s.state);

// 5. 全批都降级 → state 仍是 unreviewed（不是「这批判过了」）
const all = summarizeFanout([
  { id: 'a', verdict: VERDICT.none, downgraded: 'revise-without-citation' },
  { id: 'b', verdict: VERDICT.none, downgraded: 'revise-citation-unverifiable' },
]);
check('全降级时 state 仍是 unreviewed', all.state === 'unreviewed', all.state);
check('全降级时 value 是 0', all.value === 0, all.value);

let pass = 0; let fail = 0;
for (const x of results) {
  if (x.ok) { pass++; console.log('  ✓ ' + x.name); }
  else { fail++; console.log('  ✗ ' + x.name + (x.detail ? '  → ' + x.detail : '')); }
}
console.log('\n通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail === 0 ? 0 : 1);
