// 计量口径（#5）与三本账对账（#6）的判据。纯函数，不读真账本。
import { usageOf, isUsableMeasure } from '../lib/taskcost.mjs';
import { reconcile, formatReconcile, keysOf, RECONCILE_CONTRACT } from '../lib/reconcile.mjs';

let pass = 0;
let fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('  ✓ ' + name); return; }
  fail += 1;
  console.log('  ✗ ' + name + (detail ? '　' + detail : ''));
};

console.log('[#5] 只有真读数才算 measured；GUI 通道没读数就记 unknown，不估');
ok('有 usage → measured', usageOf({ ok: true, usage: { in: 100, out: 20 }, addedText: 'x' }).source === 'measured');
ok('ollama 无 usage → estimated（它会报 model，估算有意义）', usageOf({ ok: true, addedText: 'hello world' }, { lane: 'ollama', promptChars: 50 }).source === 'estimated');
for (const lane of ['trae', 'workbuddy', 'doubao']) {
  const r = usageOf({ ok: true, addedText: 'hello world' }, { lane, promptChars: 50 });
  ok(lane + ' 无 usage → unknown', r.source === 'unknown', JSON.stringify(r));
  ok(lane + ' 不产生 token 数字', r.tokensIn === 0 && r.tokensOut === 0);
}
ok('GUI 通道真报了 usage 仍算 measured', usageOf({ ok: true, usage: { in: 5, out: 6 } }, { lane: 'trae' }).source === 'measured');

console.log('[#5] isUsableMeasure：真读数 + 有交付');
ok('老账行（无 produced 字段）只要有 tokens 就算可用', isUsableMeasure({ source: 'measured', tokensIn: 10, tokensOut: 0 }) === true);
ok('produced=false 不算（回来了但产物没过闸）', isUsableMeasure({ source: 'measured', tokensIn: 10, tokensOut: 5, produced: false }) === false);
ok('produced=true 且有 token 算', isUsableMeasure({ source: 'measured', tokensIn: 10, tokensOut: 5, produced: true }) === true);
ok('estimated 不算', isUsableMeasure({ source: 'estimated', tokensIn: 10, tokensOut: 5 }) === false);
ok('全零 token 不算', isUsableMeasure({ source: 'measured', tokensIn: 0, tokensOut: 0 }) === false);
ok('null 不算', isUsableMeasure(null) === false);

console.log('[#6] 对账：键对得上就判 ok');
const cost1 = [{ id: 'c1', taskId: 'T1' }, { id: 'c2', taskId: 'T2' }];
const log1 = [{ id: 'l1', taskId: 'T1', ok: true }, { id: 'l2', taskId: 'T2', ok: true }];
const r1 = reconcile({ cost: cost1, log: log1 });
ok('契约名', r1.contract === RECONCILE_CONTRACT);
ok('verdict=ok', r1.verdict === 'ok', JSON.stringify(r1.checks.byTask));
ok('共用 2 个 taskId', r1.checks.byTask.shared === 2);
ok('没有未计价失败', r1.uncountedFailures.total === 0);

console.log('[#6] 对账：对不上就逐条指出来');
const cost2 = [{ id: 'c1', taskId: 'T1' }, { id: 'c2', taskId: 'T2' }, { id: 'c3', taskId: 'T3' }];
const log2 = [{ id: 'l1', taskId: 'T1', ok: true }, { id: 'l9', taskId: 'T9', ok: true }];
const r2 = reconcile({ cost: cost2, log: log2, sample: 5 });
ok('verdict=mismatch', r2.verdict === 'mismatch');
ok('只在 cost 里 2 个（T2/T3）', r2.checks.byTask.onlyATotal === 2);
ok('只在 log 里 1 个（T9）', r2.checks.byTask.onlyBTotal === 1);
ok('样本带上具体键', r2.checks.byTask.onlyA.includes('T2'));

console.log('[#6] 对账：失败没被计价要点名');
const log3 = [
  { id: 'l1', taskId: 'T1', ok: false, agent: 'codebuddy', kind: 'ask', time: 't1' },
  { id: 'l2', taskId: 'T1', ok: true, agent: 'codebuddy', kind: 'ask', time: 't2' },
  { id: 'l3', ok: false, agent: 'trae', kind: 'ask', time: 't3' },
  { id: 'l4', taskId: 'T7', ok: false, agent: 'codebuddy', kind: 'ask', time: 't4' },
];
const r3 = reconcile({ cost: [{ id: 'c1', taskId: 'T1' }], log: log3, sample: 9 });
// l1 的 T1 在成本账里有行 → 它是被计价过的失败，不算未计价；
// l3（没 taskId）与 l4（T7 成本账里没有）才是。
ok('两次失败没有成本行（无 taskId + 键不在成本账里）', r3.uncountedFailures.total === 2, JSON.stringify(r3.uncountedFailures));
ok('同 taskId 已计价的失败不重复列', !r3.uncountedFailures.sample.some((u) => u.taskId === 'T1'));
ok('没有 taskId 的失败也列出来', r3.uncountedFailures.sample.some((u) => !u.taskId));

console.log('[#6] 对账：历史行没有 taskId 要如实说');
const r4 = reconcile({ cost: [{ id: 'c1' }], log: [{ id: 'l1', ok: true }] });
ok('cost.noTaskId 计数', r4.stats.cost.noTaskId === 1);
ok('log.noTaskId 计数', r4.stats.log.noTaskId === 1);
const text4 = formatReconcile(r4);
ok('日报里说明历史行没 taskId', text4.includes('天生没有 taskId'), text4);
ok('日报不出现 undefined', !text4.includes('undefined'), text4.split('\n').find((l) => l.includes('undefined')));

console.log('[#6] keysOf 兜住不同的字段名');
ok('cost 用 id 当 laneCallId', keysOf({ id: 'x', taskId: 'T' }, 'cost').laneCallId === 'x');
ok('log 用 callId 兜底', keysOf({ callId: 'y' }, 'log').laneCallId === 'y');
ok('batchId 当 runId', keysOf({ batchId: 'B' }, 'cost').runId === 'B');
ok('jobId 当 taskId', keysOf({ jobId: 'J' }, 'cost').taskId === 'J');
ok('空行返回空键', keysOf(null, 'cost').taskId === '');

console.log('[#6] formatReconcile：结论与口径都要写清');
const t2 = formatReconcile(r2);
ok('带契约名', t2.includes(RECONCILE_CONTRACT));
ok('给出 mismatch 结论', t2.includes('存在对不上的键'));
ok('写清「不是错误，是口径差异」', t2.includes('口径差异'));
ok('ok 时也给结论', formatReconcile(r1).includes('三本账键对得上'));

console.log('');
console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail === 0 ? 0 : 1);
