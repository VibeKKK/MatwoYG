import { test } from 'node:test';
import assert from 'node:assert';
import { TIERS, TIER_DEFAULT, tierOf, plan, callsOf, formatPlan, formatTiers, tierNames } from '../lib/budget.mjs';

test('默认档是最低档 —— 不写 --tier 时不会烧钱', () => {
  assert.equal(TIER_DEFAULT, 'thrifty');
  assert.deepEqual(tierNames(), ['thrifty', 'normal', 'wild']);
  assert.equal(tierOf(null).key, 'thrifty');
  assert.equal(tierOf('').key, 'thrifty');
});

test('拼错档名硬失败，不静默回退默认档', () => {
  assert.throws(() => tierOf('wildd'), /不认识的档位/);
});

test('调用次数 = 人口 × 轮次', () => {
  assert.equal(callsOf({ agents: 4, rounds: 6 }), 24);
  assert.equal(callsOf({ agents: 0, rounds: 9 }), 0);
});

test('省档拦人口：200 人直接不让跑，并给出两个改法', () => {
  const p = plan({ tier: 'thrifty', agents: 200, rounds: 5 });
  assert.equal(p.ok, false);
  assert.match(p.reason, /人口上限/);
  assert.match(p.reason, /--tier normal/);
});

test('省档拦轮次与调用上限', () => {
  assert.equal(plan({ tier: 'thrifty', agents: 2, rounds: 50 }).ok, false);
  const p = plan({ tier: 'thrifty', agents: 4, rounds: 8 });
  assert.equal(p.ok, true, '4×8=32 在 40 以内');
});

test('满档不设上限：最高效率和并发', () => {
  const p = plan({ tier: 'wild', agents: 200, rounds: 50 });
  assert.equal(p.ok, true);
  assert.equal(p.cap, Infinity);
  assert.equal(p.applied.concurrency, 200);
  assert.equal(p.applied.procs, 10);
});

test('没显式给并发/进程/胃时取档位默认', () => {
  const t = plan({ tier: 'thrifty', agents: 2, rounds: 2 });
  assert.equal(t.applied.concurrency, TIERS.thrifty.concurrency);
  assert.equal(t.applied.procs, TIERS.thrifty.procs);
  assert.equal(t.applied.belly, 3000);
  const n = plan({ tier: 'normal', agents: 2, rounds: 2 });
  assert.equal(n.applied.concurrency, 20);
  assert.equal(n.applied.procs, 4);
});

test('显式并发超档被拒；显式胃保留自己的值', () => {
  const p = plan({ tier: 'thrifty', agents: 2, rounds: 2, concurrency: 50 });
  assert.equal(p.ok, false);
  assert.match(p.reason, /并发上限/);
  const q = plan({ tier: 'thrifty', agents: 2, rounds: 2, belly: 0 });
  assert.equal(q.ok, true);
  assert.equal(q.applied.belly, 0, '显式关掉胃要照办');
});

test('人读输出带档位名与上限；整表带三档和默认提示', () => {
  const p = plan({ tier: 'thrifty', agents: 4, rounds: 6 });
  const s = formatPlan(p);
  assert.match(s, /省/);
  assert.match(s, /24 次调用/);
  assert.match(s, /上限 40/);
  const all = formatTiers();
  assert.match(all, /thrifty/);
  assert.match(all, /normal/);
  assert.match(all, /wild/);
  assert.match(all, /OWTA_TIER/);
  const bad = formatPlan(plan({ tier: 'thrifty', agents: 99, rounds: 9 }));
  assert.match(bad, /不让跑/);
});
