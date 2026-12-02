// test/reputation_window.test.mjs —— 缺口④：信誉账本不许永久拉黑（2026-12-02）。
//
// 事故：`[reputation] codebuddy 连续 3 次被判重做 → 3 路削到 1 路`。
// 账本原本看全历史 streak，一条通道一旦在某个坏窗口连挂三次，就再也抬不起头 ——
// 而它可能只是当天模型服务抖动。长期项目需要的是"最近是否可靠"，不是"永远记账"。
import { tailStreak, penalizedLanes, PENALTY_STREAK } from '../lib/reputation.mjs';

let pass = 0; let fail = 0;
const ok = (n, c, d) => { if (c) { pass += 1; console.log('  ✓ ' + n); } else { fail += 1; console.log('  ✗ ' + n + (d ? '　' + d : '')); } };

const now = Date.now();
const ago = (h) => new Date(now - h * 3600 * 1000).toISOString();
const row = (lane, verdict, hoursAgo) => ({ lane, verdict, at: ago(hoursAgo) });

console.log('[窗口] 只有最近 72 小时的票才算连败');
{
  const old = [row('c', 'REVISE', 200), row('c', 'REVISE', 190), row('c', 'REVISE', 180)];
  const fresh = [row('c', 'REVISE', 2), row('c', 'REVISE', 1), row('c', 'REVISE', 0.5)];
  ok('三周前的三连败 → streak 归零', tailStreak(old, 'c') === 0, String(tailStreak(old, 'c')));
  ok('近三小时三连败 → streak = 3', tailStreak(fresh, 'c') === 3, String(tailStreak(fresh, 'c')));
  ok('旧账不拉黑', penalizedLanes(old).has('c') === false, JSON.stringify([...penalizedLanes(old)]));
  ok('新账拉黑', penalizedLanes(fresh).has('c') === true);
}

console.log('[复位] 一次 PASS 就解除连败（同窗口内）');
{
  const rows = [row('c', 'REVISE', 5), row('c', 'REVISE', 4), row('c', 'REVISE', 3), row('c', 'PASS', 1)];
  ok('REVISE×3 后 PASS → streak = 0', tailStreak(rows, 'c') === 0, String(tailStreak(rows, 'c')));
  ok('不再拉黑', penalizedLanes(rows).has('c') === false);
  const rows2 = [row('c', 'PASS', 9), row('c', 'REVISE', 3), row('c', 'REVISE', 2), row('c', 'REVISE', 1)];
  ok('PASS 之后又三连败 → 重新拉黑', penalizedLanes(rows2).has('c') === true);
}

console.log('[兼容] windowHours=0 保留旧行为（全历史）');
{
  const old = [row('c', 'REVISE', 500), row('c', 'REVISE', 400), row('c', 'REVISE', 300)];
  ok('windowHours=0 → 仍旧拉黑', penalizedLanes(old, PENALTY_STREAK, { windowHours: 0 }).has('c') === true);
  ok('windowHours=24 → 旧账不算', penalizedLanes(old, PENALTY_STREAK, { windowHours: 24 }).has('c') === false);
}

console.log('[健壮] 时间戳坏掉不当作过期');
{
  const bad = [{ lane: 'c', verdict: 'REVISE', at: 'not-a-date' }, { lane: 'c', verdict: 'REVISE', at: 'x' }, { lane: 'c', verdict: 'REVISE', at: '' }];
  ok('坏时间戳仍计入连败（不许悄悄解除惩罚）', tailStreak(bad, 'c') === 3, String(tailStreak(bad, 'c')));
}

console.log('[多通道] 互不牵连');
{
  const rows = [row('a', 'REVISE', 1), row('a', 'REVISE', 1), row('a', 'REVISE', 1), row('b', 'PASS', 1)];
  const s = penalizedLanes(rows);
  ok('只拉黑 a，不动 b', s.has('a') && !s.has('b'), JSON.stringify([...s]));
}

console.log('');
console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
