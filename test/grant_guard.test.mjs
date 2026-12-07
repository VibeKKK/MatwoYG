import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as GD from '../lib/grant-guard.mjs';
import * as IO from '../lib/grants-cli.mjs';

const dir = (process.env.TEMP || process.env.TMPDIR || '/tmp').replace(/\\/g, '/') + '/atwo-tmp' + '/guard-test-' + Date.now();
fs.mkdirSync(dir, { recursive: true });
const clean = () => fs.rmSync(dir, { recursive: true, force: true });

// ── 没签授权书：放行，但必须说清「边界没有生效」 ──
const a = GD.guard(dir, { verb: 'fanout', lane: 'codebuddy', parts: 12 });
assert.equal(a.ok, true, '没签就不该拦 —— 否则第一批人会被自己的安全机制关在门外');
assert.equal(a.unsigned, true);
assert.match(a.note, /还没签授权书/);
assert.match(a.note, /atwo grant set/);

IO.set(dir, 'ollama', { partsMax: 2 }, { by: 'human' });

// ── 签过之后：严格 ──
assert.equal(GD.guard(dir, { verb: 'fanout', lane: 'ollama', parts: 2 }).verdict, 'allow');
const over = GD.guard(dir, { verb: 'fanout', lane: 'ollama', parts: 9 });
assert.equal(over.ok, false);
assert.equal(over.verdict, 'ask');
assert.match(over.reason, /授权只到 2 路/);
assert.match(over.askCmd, /^atwo ask "/, '拦下时必须交出一条能直接粘贴的问题');
assert.match(over.askCmd, /--fallback/);
assert.equal(over.lane, 'ollama', '提示里的 lane 必须是真被拦的那个，不能兜底成别的');

// ── 写工作树：默认禁止（改代码该有人点头） ──
const w = GD.guard(dir, { verb: 'patch', lane: 'ollama', parts: 1, write: true });
assert.equal(w.ok, false);
assert.match(w.reason, /没有写权限/);

// ── 未授权通道：换通道，不是拒绝 ──
const lane = GD.guard(dir, { verb: 'fanout', lane: 'trae', parts: 1 });
assert.equal(lane.verdict, 'ask');
assert.match(lane.reason, /不在授权名单/);

// ── 多通道取最严：一个通道不合就等于不合 ──
const multi = GD.guard(dir, { verb: 'fanout', lane: 'ollama,trae', parts: 1 });
assert.equal(multi.ok, false, '混派时只要有一条通道没授权就得停');
assert.match(multi.reason, /trae/);

// ── 成本从同一本账读（不另开一本） ──
fs.mkdirSync(path.join(dir, 'memory'), { recursive: true });
fs.writeFileSync(path.join(dir, 'memory', 'cost.jsonl'),
  JSON.stringify({ startedAt: '2026-11-23T10:00:00.000Z', usd: 0.4 }) + String.fromCharCode(10) +
  JSON.stringify({ startedAt: '2026-11-23T11:00:00.000Z', usd: 0.5 }) + String.fromCharCode(10), 'utf8');
const cost = GD.guard(dir, { verb: 'fanout', lane: 'ollama', parts: 1 }, { now: '2026-11-23T12:00:00.000Z' });
assert.ok(Math.abs(cost.spent - 0.9) < 1e-9, '今日已花应算出 0.9，实际 ' + cost.spent);
// 2026-12-03：ollama 是 free 通道 —— 钱的闸门不管它（$0 调用被拦是 lib/grants.mjs:38 记过的 bug）。
// 「超上限要拦」由 test/grants.test.mjs 用付费通道验。
const costOver = GD.guard(dir, { verb: 'fanout', lane: 'ollama', parts: 1, estimateUsd: 0.5 }, { now: '2026-11-23T12:00:00.000Z' });
assert.equal(costOver.ok, true, '免费通道不被钱的闸门拦');

// ── 全局开关 ──
process.env.ATWO_GRANT = '0';
const off = GD.guard(dir, { verb: 'fanout', lane: 'trae', parts: 99 });
assert.equal(off.ok, true);
assert.equal(off.skipped, 'ATWO_GRANT=0');
delete process.env.ATWO_GRANT;

// ── 人读视图 ──
assert.match(GD.formatGuard(a), /⚠/);
assert.match(GD.formatGuard(over), /停下/);
assert.match(GD.formatGuard(over), /没有派活、也没有写盘/);
assert.equal(GD.formatGuard({ ok: true, verdict: 'allow' }), '', '放行时不该刷屏');

// ── 源码守卫：真接线（这是「不是摆设」的机械证据） ──
const fanSrc = fs.readFileSync(new URL('../lib/fanout-cli.mjs', import.meta.url), 'utf8');
const patSrc = fs.readFileSync(new URL('../lib/writeback.mjs', import.meta.url), 'utf8');
assert.match(fanSrc, /GUARD\.guard\(HERE/, 'fanout 必须在派活前问一句');
assert.match(fanSrc, /if \(!gd\.ok\)/, 'fanout 必须真的停手，不能只打印');
assert.match(patSrc, /GUARD\.guard\(cwd/, 'patch 必须在写工作树前问一句');
assert.match(patSrc, /if \(!gd\.ok\)/, 'patch 必须真的停手');

clean();
console.log('grant-guard 全部通过');
