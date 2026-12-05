// test/vote_retry_kinds.test.mjs —— 补票要看得见「三种缺票」（2026-11-29）。
// 起因：G3e 判据（补票真的补到过）一直是 0，查下去发现缺票有三种，而补票只认得第一种：
//   ① 父审漏答       —— parseReview 造占位票（noVote: true）→ 能补；
//   ② 分片调用失败   —— 造票时不写 noVote → 被算成「真票」→ 永远不补（最该补的那种）；
//   ③ 票被降级       —— revise 但理由没有可核对的「文件:行」→ 同样被算成真票 → 不补。
// 另一个真洞：补回来的票用 String(text).includes(id) 认领，而 8B 写的是「子会话 #1」——
// 归一化认得出、字面 includes 认不出，于是补到的票被全扔（实测 asked:4 got:0，
// 同目录 REVIEW-RAW.md 里躺着 4 条合法 JSON 票）。这里把四件事都钉住。
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { parseReview, countIdHits } from '../lib/fanout.mjs';
import { runFanout } from '../lib/fanout-run.mjs';

const NL = String.fromCharCode(10);
const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'lib', 'fanout-run.mjs'), 'utf8');
// 引用必须能落地才算票：统一用仓库里真存在的一行，避免测试自己造出「不可核对」的降级票。
const CITE = 'lib/fanout.mjs:1';

const child = async () => ({
  ok: true,
  addedText: ['ANSWER: 这个文件负责把父审结果解析成票。', 'EVIDENCE:' + NL + CITE + ' 可以核对',
    'FALSIFY:' + NL + '如果 ' + CITE + ' 不是文件头注释，上面这句就是错的'].join(NL),
});

let pass = 0, fail = 0;
async function ta(name, fn) { try { await fn(); pass += 1; console.log('  ok  ' + name); } catch (e) { fail += 1; console.log('  FAIL ' + name + ' — ' + (e && e.message || e)); } }
console.log('vote retry kinds');

await ta('「子会话 #1」这种写法也算点了名（归一化后一对一）', async () => {
  const ids = ['child-1', 'child-2', 'child-3'];
  const hits = countIdHits(JSON.stringify([{ id: '子会话 #1', verdict: 'PASS', reason: 'x' }, { id: '子会话 #3', verdict: 'REVISE', reason: 'y' }]), ids);
  assert.strictEqual(hits.get('child-1'), 1, '#1 没认出来：' + JSON.stringify([...hits]));
  assert.strictEqual(hits.get('child-3'), 1, '#3 没认出来：' + JSON.stringify([...hits]));
  assert.strictEqual(hits.get('child-2'), 0, '#2 没被点名却算成了 1');
});

await ta('两条票撞同一个 id → 计 2，补票时一律不收（错认比漏票更坏）', async () => {
  const ids = ['child-1', 'child-2'];
  const hits = countIdHits(JSON.stringify([{ id: 'child-1', verdict: 'PASS', reason: 'a' }, { id: '子会话 #1', verdict: 'REVISE', reason: 'b' }]), ids);
  assert.strictEqual(hits.get('child-1'), 2, '撞车没被计成 2：' + JSON.stringify([...hits]));
});

await ta('parseReview 的行兜底也认「子会话 #1」', async () => {
  const rv = parseReview('子会话 #1: PASS 没问题' + NL + '子会话 #2: REVISE 重做', ['child-1', 'child-2']);
  assert.strictEqual(rv[0].verdict, 'PASS', '行兜底没认出 #1：' + JSON.stringify(rv.map((x) => [x.id, x.verdict])));
  assert.strictEqual(rv[1].verdict, 'REVISE', '行兜底没认出 #2：' + JSON.stringify(rv.map((x) => [x.id, x.verdict])));
});

await ta('源码守卫：分片失败的票必须标 noVote，否则补票永远看不见它', async () => {
  const m = SRC.match(/for \(const c of o\.slice\) partsReviews\.push\(\{[^}]*\}\);/);
  assert.ok(m, '找不到分片失败造票那一行（代码挪了？）');
  assert.ok(/noVote: true/.test(m[0]), '分片失败的票没标 noVote：' + m[0]);
});

// 2026-12-05 `fe4a1d4`（kkk）把「没给文件:行的 REVISE 降级成没结论」整条去掉了：
// 降级分支从 2 个变 0 个，守卫没跟上。现在守的是**新契约**——
// 不再有 downgraded 分支，而且 REVISE 缺引文时票必须原样保留（不许悄悄变成 none）。
await ta('源码守卫：REVISE 缺引文不再被降级（fe4a1d4 之后的契约）', async () => {
  const downgrades = SRC.match(/downgraded: 'revise-(?:without-citation|citation-unverifiable)'/g) || [];
  assert.strictEqual(downgrades.length, 0, '又出现降级分支了（谁把 fe4a1d4 撤了？）：' + downgrades.length);
  // 反向断言：源码里不能有「把 REVISE 改成 none」的那种静默改写
  const silentNone = SRC.match(/verdict:\s*VERDICT\.none[^\n]*revise/gi) || [];
  assert.strictEqual(silentNone.length, 0, 'REVISE 又被静默改写成 none 了：' + JSON.stringify(silentNone));
});

await ta('真跑：父审第一次漏一条并写「子会话 #N」，补问后票要真收进来', async () => {
  let n = 0;
  const reviewAsk = async () => {
    n += 1;
    if (n === 1) return { ok: true, addedText: JSON.stringify([{ id: 'child-1', verdict: 'PASS', reason: CITE + ' 核对过' }]) };
    // 补问这一轮故意用 8B 的写法：「子会话 #2」而不是 child-2
    return { ok: true, addedText: JSON.stringify([{ id: '子会话 #2', verdict: 'PASS', reason: CITE + ' 核对过' }]) };
  };
  const r = await runFanout({ task: 't', parts: 2, ask: child, reviewAsk, reviewChunk: 0 });
  assert.strictEqual(n, 2, '父审调用次数是 ' + n + '，补问没发生');
  assert.ok(r.voteRetry && r.voteRetry.got === 1, '补回来的票没被认领：' + JSON.stringify(r.voteRetry));
  assert.strictEqual(r.summary.counts.PASS, 2, '汇总没拿到两张票：' + JSON.stringify(r.summary.counts));
  assert.strictEqual(r.summary.counts.unreviewed, 0, '还有没结论的：' + JSON.stringify(r.summary.counts));
});

await ta('真跑：补问多条时序号仍按全部子会话排（child-5 说「子会话 #5」也要对上）', async () => {
  // 这是 2026-11-29 修掉的真 bug：补问只把 missing 的 id 传给 parseReview/countIdHits，
  // 而「子会话 #N」的 N 是按全部子会话编的 —— ids 只有 2 条时，#5 直接归不出来，补到的票又被扔。
  let n = 0;
  const ok = (id) => ({ id, verdict: 'PASS', reason: CITE + ' 核对过' });
  const reviewAsk = async () => {
    n += 1;
    if (n === 1) return { ok: true, addedText: JSON.stringify([ok('child-1'), ok('child-2'), ok('child-3'), ok('child-4')]) };
    return { ok: true, addedText: JSON.stringify([{ ...ok('x'), id: '子会话 #5' }, { ...ok('x'), id: '子会话 #6' }]) };
  };
  const r = await runFanout({ task: 't', parts: 6, ask: child, reviewAsk, reviewChunk: 0 });
  assert.strictEqual(r.voteRetry.asked, 2, '该补 2 条，实际 ' + r.voteRetry.asked);
  assert.strictEqual(r.voteRetry.got, 2, '带序号的补票没被认领：' + JSON.stringify(r.voteRetry));
  assert.strictEqual(r.summary.counts.PASS, 6, '汇总没拿到 6 张票：' + JSON.stringify(r.summary.counts));
  assert.strictEqual(r.summary.counts.unreviewed, 0, '还有没结论的：' + JSON.stringify(r.summary.counts));
});

console.log('');
console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
