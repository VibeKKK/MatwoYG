import fs from 'node:fs';
import assert from 'node:assert';

let n = 0; let bad = 0;
const t = async (name, fn) => { n += 1; try { await fn(); console.log('  ok ' + name); } catch (e) { bad += 1; console.log('  ✗ ' + name + ' —— ' + (e && e.message)); } };

const ROOT = new URL('..', import.meta.url);
const SRC = fs.readFileSync(new URL('lib/lane-selftest.mjs', ROOT), 'utf8');
const CLIFAN = fs.readFileSync(new URL('lib/fanout-cli.mjs', ROOT), 'utf8');

await t('探测器两套返回形状都能认（{ok} 与 {available}）—— 读错会把可用判成不可用', async () => {
  const m = await import('../lib/lane-selftest.mjs');
  assert.equal(m.probeOk({ ok: true }), true);
  assert.equal(m.probeOk({ available: true }), true, 'probeDeepSeek 这类返回的是 available，不是 ok');
  assert.equal(m.probeOk({ ok: false, available: true }), false, '两个都在时以 ok 为准');
  assert.equal(m.probeOk(null), false);
  assert.equal(m.probeOk({}), false, '什么都没有就是不可用，不许乐观');
  assert.equal(m.probeWhy({ available: false, reason: '没有 key' }), '没有 key', '理由要原样带出来');
});

await t('unknown 通道：判没配好，且给出修法文案而不是空字符串', async () => {
  const m = await import('../lib/lane-selftest.mjs');
  const r = await m.selftestLane('definitely-not-a-lane', { refresh: true });
  assert.equal(r.ok, false);
  assert.ok(Array.isArray(r.checks) && r.checks.length >= 1, '必须有一条明确判据');
  assert.equal(typeof r.fix, 'string');
  assert.ok(r.fix.length > 4, 'fix 是给人看的修法，不能敷衍成空');
});

await t('gateLanes：摘掉的要带 why 与 fix，通过的留下；allowUnverified 直通', async () => {
  const m = await import('../lib/lane-selftest.mjs');
  const g = await m.gateLanes(['definitely-not-a-lane', 'deepseek'], { refresh: true });
  // 2026-12-07 修：原来断言「deepseek 必须在 ready」——这条依赖本机有没有配 key，
  // CI 上没 key 就红、有 key 就绿，是环境依赖不是行为（Linux CI 上现形）。
  // 改成不许无声消失：留下或被摘掉都行，被摘掉必须带理由。
  assert.ok(g.ready.includes('deepseek') || g.dropped.some((x) => x.lane === 'deepseek' && x.why),
    'deepseek 要么留下，要么被摘掉并写明理由 —— 不许沉默消失');
  const d = g.dropped.find((x) => x.lane === 'definitely-not-a-lane');
  assert.ok(d, '没配好的必须被摘掉');
  assert.ok(d.why && d.why.length > 2, '摘掉必须说明为什么');
  const bypass = await m.gateLanes(['definitely-not-a-lane'], { allowUnverified: true, refresh: true });
  assert.deepEqual(bypass.dropped, [], '允许未验证时不许再拦');
  assert.ok(bypass.ready.includes('definitely-not-a-lane'));
});

await t('formatSelftest：通过的画 ✓、不通过的画 ✗ 并把修法印出来', async () => {
  const m = await import('../lib/lane-selftest.mjs');
  const txt = m.formatSelftest({ ok: false, results: [
    { lane: 'a', ok: true, checks: [{ name: 'x', ok: true, detail: '在听' }], fix: null },
    { lane: 'b', ok: false, checks: [{ name: 'CDP 9999', ok: false, detail: '连不上' }], fix: '把客户端开起来' },
  ] });
  assert.ok(txt.includes('✓') && txt.includes('✗'));
  assert.ok(txt.includes('把客户端开起来'), '修法必须出现在人读的那一行');
  assert.ok(txt.includes('2 条通道') || txt.includes('没配好'), '不通过时要有汇总，不能只列明细');
});

await t('源码守卫：fanout 派活前必须过闸门，且闸门在 runFanout 之前', async () => {
  assert.ok(SRC.includes('export async function gateLanes'), 'gateLanes 必须导出给 fanout 用');
  const gi = CLIFAN.indexOf('gateLanes(');
  const ri = CLIFAN.indexOf('res = await runFanout({');
  assert.ok(gi > 0, 'fanout-cli 必须真的调用闸门');
  assert.ok(ri > gi, '闸门必须在派活之前，不能派完再判');
  assert.ok(CLIFAN.includes("'--allow-unverified'") || CLIFAN.includes('--allow-unverified'), '要留一条显式旁路，否则界面改版会让人一条路都派不出去');
  assert.ok(CLIFAN.includes('EXIT.precondition'), '编队全灭时要明确失败退出，不能静默降级成 0 路');
});

await t('源码守卫：doubao 的自测判据是工作模式，不是端口通就算过', async () => {
  assert.ok(SRC.includes("新工作任务"), '豆包判据必须看是否在「工作」模式（对话模式下工具被禁用）');
  assert.ok(SRC.includes('mode:'), 'GUI 判据表里要有 mode 这一档');
});

console.log('');
if (bad) { console.log('失败 ' + bad + ' / ' + n); process.exit(1); }
console.log('全过 ' + n + ' / ' + n);
