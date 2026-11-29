// test/fanout_vote_retry.test.mjs —— 父审漏票要补问一次（2026-11-28）。
// 起因：ollama 当父审时 2 份产物只回 1 条 JSON，另一条在产物里长得像「没结论」，
// 而真相是「问过了它忘了答」。补问只做一次：再漏就是模型不守契约，如实记进 summary.voteRetry。
import assert from 'node:assert';
import { runFanout } from '../lib/fanout-run.mjs';

const NL = String.fromCharCode(10);
const child = async () => ({
  ok: true,
  addedText: ['ANSWER: 这个文件负责验收。', 'EVIDENCE:' + NL + 'lib/fanout-run.mjs:1 可以核对',
    'FALSIFY:' + NL + '如果 lib/fanout-run.mjs:1 不是 import 区，上面这句就是错的'].join(NL),
});

let pass = 0, fail = 0;
async function ta(name, fn) { try { await fn(); pass += 1; console.log('  ok  ' + name); } catch (e) { fail += 1; console.log('  FAIL ' + name + ' — ' + (e && e.message || e)); } }
console.log('fanout vote retry');

await ta('父审只给一条票 → 补问一次，两条都拿到结论', async () => {
  let n = 0;
  const reviewAsk = async () => {
    n += 1;
    if (n === 1) return { ok: true, addedText: JSON.stringify([{ id: 'child-1', verdict: 'PASS', reason: 'lib/fanout-run.mjs:1 核对过' }]) };
    return { ok: true, addedText: JSON.stringify([{ id: 'child-2', verdict: 'PASS', reason: 'lib/fanout-run.mjs:1 核对过' }]) };
  };
  const r = await runFanout({ task: 't', parts: 2, ask: child, reviewAsk, reviewChunk: 0 });
  assert.strictEqual(n, 2, '父审调用次数是 ' + n + '，补问没发生或多问了一轮');
  assert.strictEqual(r.summary.counts.PASS, 2, '汇总没拿到两张票：' + JSON.stringify(r.summary.counts));
  assert.ok(r.voteRetry && r.voteRetry.got === 1, 'voteRetry 没记补到几张：' + JSON.stringify(r.voteRetry));
});

await ta('补问仍然漏 → 只补一次，如实记 voteRetry（不许无限再问）', async () => {
  let n = 0;
  const reviewAsk = async () => {
    n += 1;
    return { ok: true, addedText: JSON.stringify([{ id: 'child-1', verdict: 'PASS', reason: 'lib/fanout-run.mjs:1 核对过' }]) };
  };
  const r = await runFanout({ task: 't', parts: 2, ask: child, reviewAsk, reviewChunk: 0 });
  assert.strictEqual(n, 2, '补问轮数不对：' + n);
  assert.strictEqual(r.summary.counts.PASS, 1);
  assert.ok(r.voteRetry && r.voteRetry.got === 0, '没补到票也要留痕：' + JSON.stringify(r.voteRetry));
  const nv = r.reviews.find((x) => x.id === 'child-2');
  assert.ok(nv && nv.noVote === true, '漏票那条必须自报 noVote，不能被当成「审过了判不出」');
});

await ta('voteRetry:false → 一次都不多问（省钱开关真的关掉）', async () => {
  let n = 0;
  const reviewAsk = async () => { n += 1; return { ok: true, addedText: JSON.stringify([{ id: 'child-1', verdict: 'PASS', reason: 'lib/fanout-run.mjs:1 核对过' }]) }; };
  await runFanout({ task: 't', parts: 2, ask: child, reviewAsk, reviewChunk: 0, voteRetry: false });
  assert.strictEqual(n, 1, '关了开关还多问了：' + n);
});

console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
