// test/pregate_attribution.test.mjs —— 谁判的必须写对：机械闸门的票不许被伪装成父审的票。
// 2026-11-25 实测事故：三路 GUI 通道交出「1. 1 / 2. 2 / 3. 3」+「<ledger/history.log>第 123 行」，
// 机械闸门当场判死（判得对），但屏幕上写的是「父审判了 REVISE 但理由里没有可核对的文件:行，
// 降级为没结论」——归因错了：① 父审那轮根本没被调用（审查 0.0s）② 判死被降级成「没结论」，
// 硬判断被洗成软判断。归因错误比判错更难查：判错能复跑，归因错了会让下次去修错的地方。
import assert from 'node:assert';
import fs from 'node:fs';
import { runFanout } from '../lib/fanout-run.mjs';

const PROBES = [{ lane: 'codebuddy', ready: true, parallel: 6, quality: 'high', roles: ['writer', 'review'] }];
const stub = async () => ({ ok: true, addedText: 'ANSWER:' + String.fromCharCode(10) + '1. 1' + String.fromCharCode(10) + '2. 2' + String.fromCharCode(10) + '3. 3' + String.fromCharCode(10) + 'EVIDENCE:' + String.fromCharCode(10) + '<ledger/history.log>第 123 行' });
const parentSaysPass = async () => ({ ok: true, addedText: JSON.stringify({ reviews: [{ id: 'child-1', verdict: 'PASS', why: 'w' }, { id: 'child-2', verdict: 'PASS', why: 'w' }] }) });

let pass = 0, fail = 0;
async function ta(name, fn) { try { await fn(); pass += 1; console.log('  ✓ ' + name); } catch (e) { fail += 1; console.log('  ✗ ' + name + ' — ' + (e && e.message || e)); } }
console.log('pregate attribution');

await ta('机械闸门判死 → verdict 是 REVISE，不降级成没结论', async () => {
  const r = await runFanout({ task: 't', parts: 2, lanes: ['codebuddy'], autoLanes: false, probes: PROBES, ask: stub, reviewAsk: parentSaysPass, reviewChunk: 0 });
  const v = r.reviews.map((x) => x.verdict);
  assert.ok(v.every((x) => String(x).toUpperCase() === 'REVISE'), '机械判死被降级了：' + JSON.stringify(v));
});
await ta('机械判死的理由里不许出现「父审判了」', async () => {
  const r = await runFanout({ task: 't', parts: 2, lanes: ['codebuddy'], autoLanes: false, probes: PROBES, ask: stub, reviewAsk: parentSaysPass, reviewChunk: 0 });
  for (const x of r.reviews) assert.ok(!/父审判了/.test(String(x.reason || '')), '把机械的票写成父审的：' + x.reason);
});
await ta('机械票的 blockedBy 属于机械层（pregate/assay），不许写成 parent', async () => {
  const r = await runFanout({ task: 't', parts: 2, lanes: ['codebuddy'], autoLanes: false, probes: PROBES, ask: stub, reviewAsk: parentSaysPass, reviewChunk: 0 });
  // 机械层其实是两道：pregate（缺「文件:行」这类形式问题）与 assay（反证区判据）。
  // 断言不该钉死是哪一道 —— 钉死会让判据加一层就误红；要钉的是「不许冒充 parent」。
  const by = r.reviews.map((x) => String(x.blockedBy || ''));
  assert.ok(by.every((b) => b === 'pregate' || b === 'assay'), '机械票的来源写错了：' + JSON.stringify(by));
  assert.ok(!by.includes('parent'), '机械的票不许写成父审挡的');
});
await ta('源码守卫：requireCitation 只包父审票', async () => {
  const src = fs.readFileSync(new URL('../lib/fanout-run.mjs', import.meta.url), 'utf8');
  assert.ok(/\[\.\.\.mech, \.\.\.partsReviews\.map\(requireCitation\)\]/.test(src), '机械票又进了 requireCitation');
});

await ta('--no-pregate 只关机械闸门，不关 assay（省钱的开关不许顺手关掉最便宜的保险）', async () => {
  // 2026-11-25 修的 bug：gateOne 第一行是 `if (opts.noPreGate) return { review: null };`，
  // 于是「想省 14-20s 的判官调用」把 3ms 的反证判据一起关掉了，屏幕上完全看不出来。
  const r = await runFanout({ task: 't', parts: 2, lanes: ['codebuddy'], autoLanes: false, probes: PROBES, ask: stub, reviewAsk: parentSaysPass, reviewChunk: 0, noPreGate: true });
  const by = r.reviews.map((x) => String(x.blockedBy || ''));
  assert.ok(by.includes('assay'), '--no-pregate 把 assay 也关了：' + JSON.stringify(by));
  assert.ok(!by.includes('pregate'), '--no-pregate 之后机械闸门不该还在跑：' + JSON.stringify(by));
  for (const x of r.reviews.filter((y) => y.blockedBy === 'assay')) {
    assert.ok(/反证区判死/.test(String(x.reason || '')), 'assay 判死的理由要说清是反证区：' + x.reason);
  }
});
console.log(String.fromCharCode(10) + pass + ' 通过 / ' + fail + ' 失败');
process.exitCode = fail ? 1 : 0;