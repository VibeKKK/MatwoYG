import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as G from '../lib/grants.mjs';
import * as IO from '../lib/grants-cli.mjs';

const g = G.defaultGrants();

// ── 默认授权是保守的 ──
assert.equal(g.defaults.allowWrite, false);
assert.equal(g.defaults.allowRun, false);
assert.equal(g.defaults.lanes.includes('codebuddy'), false);
assert.equal(G.usingDefaults(g), false, '有 defaults 就不算 usingDefaults');
assert.equal(G.usingDefaults(null), true);

// ── 三态：授权内 ──
assert.equal(G.resolve({ verb: 'fanout', lane: 'ollama', parts: 2 }, g).verdict, G.VERDICT.allow);

// ── 三态：超路数 ──
const over = G.resolve({ verb: 'fanout', lane: 'ollama', parts: 12 }, g);
assert.equal(over.verdict, G.VERDICT.ask);
assert.match(over.reason, /授权只到 4 路/);

// ── 三态：通道不在名单 → 问，不是拒（拒绝会让人绕路） ──
const laneMiss = G.resolve({ verb: 'fanout', lane: 'trae' }, g);
assert.equal(laneMiss.verdict, G.VERDICT.ask);
assert.match(laneMiss.reason, /不在授权名单/);

// ── 三态：写 / 跑 ──
assert.match(G.resolve({ verb: 'patch', lane: 'ollama', write: true }, g).reason, /没有写权限/);
assert.match(G.resolve({ verb: 'fanout', lane: 'ollama', run: true }, g).reason, /没有执行权限/);

// ── 三态：成本 ──
// 2026-12-03：钱的闸门只管花钱的通道 —— ollama 是 free，/usr/bin/bash 调用不该被拦（lib/grants.mjs:38 的实测记录）。
// 所以「超上限」必须拿付费通道验，否则测的是已经有意改掉的行为。
const gPaid = JSON.parse(JSON.stringify(g));
gPaid.defaults.lanes = ['deepseek'];
const cost = G.resolve({ verb: 'fanout', lane: 'deepseek', costToday: 0.9, estimateUsd: 0.3 }, gPaid);
assert.equal(cost.verdict, G.VERDICT.ask);
assert.match(cost.reason, /超过上限/);

// ── 人垄断：AI 一律 deny，人也一样受这条约束（这是定义，不是权限级别） ──
assert.equal(G.resolve({ verb: 'grant set', lane: 'ollama', by: 'ai' }, g).verdict, G.VERDICT.deny);
assert.match(G.resolve({ verb: 'grant set', lane: 'ollama', by: 'ai' }, g).reason, /人的事/);
assert.equal(G.resolve({ verb: 'ground define', lane: 'ollama', by: 'ai' }, g).verdict, G.VERDICT.deny);

// ── 通道级覆盖自动进名单（不需要再写一遍 lanes） ──
const g2 = G.defaultGrants();
g2.grants.codebuddy = { partsMax: 8, allowWrite: true };
assert.equal(G.resolve({ verb: 'fanout', lane: 'codebuddy', parts: 8, write: true }, g2).verdict, G.VERDICT.allow);
assert.equal(G.resolve({ verb: 'fanout', lane: 'codebuddy', parts: 9 }, g2).verdict, G.VERDICT.ask);
assert.equal(G.resolve({ verb: 'fanout', lane: 'trae' }, g2).verdict, G.VERDICT.ask, '未覆盖的通道仍要问');

// ── 超限生成的问题必须自带默认，且默认在选项里 ──
const askIn = G.toAskInput({ verb: 'fanout', lane: 'codebuddy', parts: 12 }, over);
assert.ok(askIn.options.includes(askIn.fallback), 'fallback 必须是选项之一');
assert.match(askIn.why, /授权只到/);
assert.match(askIn.q, /12 路/);

// ── 人读视图必须写清「这是默认、没人签过」 ──
assert.match(G.formatGrants(null), /还没人签过|默认授权/);
assert.match(G.formatGrants(g), /人垄断/);
assert.match(G.formatGrants(g2), /codebuddy：8 路/);

// ── IO：没有授权书时明说未签 ──
const dir = (process.env.TEMP || process.env.TMPDIR || '/tmp').replace(/\\/g, '/') + '/atwo-tmp' + '/grant-test-' + Date.now();
fs.mkdirSync(dir, { recursive: true });
const r0 = IO.readGrants(dir);
assert.equal(r0.signed, false);
assert.equal(r0.grants, null);

// ── IO：AI 不能给自己发授权 ──
const no = IO.set(dir, 'codebuddy', { partsMax: 99 }, { by: 'ai' });
assert.equal(no.ok, false);
assert.match(no.reason, /人的事/);
assert.equal(fs.existsSync(IO.grantsPath(dir)), false, '被拒不写盘');

// ── IO：人授权 → 版本递增 → 生效 ──
const y = IO.set(dir, 'codebuddy', { partsMax: 8, allowWrite: true }, { by: 'human' });
assert.equal(y.ok, true);
assert.equal(y.version, 2);
const r1 = IO.readGrants(dir);
assert.equal(r1.signed, true);
assert.equal(r1.grants.grants.codebuddy.partsMax, 8);
assert.equal(IO.check(dir, { verb: 'fanout', lane: 'codebuddy', parts: 8, write: true }).verdict, G.VERDICT.allow);

// ── IO：今日成本从同一本账算，不另开一本 ──
const now = '2026-11-23T12:00:00.000Z';
fs.mkdirSync(path.join(dir, 'memory'), { recursive: true });
fs.writeFileSync(path.join(dir, 'memory', 'cost.jsonl'), [
  JSON.stringify({ startedAt: '2026-11-23T11:00:00.000Z', usd: 0.25 }),
  JSON.stringify({ startedAt: '2026-11-23T11:30:00.000Z', usd: 0.50 }),
  JSON.stringify({ startedAt: '2026-11-20T11:00:00.000Z', usd: 9.99 }),
].join(String.fromCharCode(10)) + String.fromCharCode(10), 'utf8');
const sp = IO.spentToday(dir, now);
assert.ok(Math.abs(sp.usd - 0.75) < 1e-9, '只算今天（+8 时区），实际 ' + sp.usd);
assert.equal(sp.calls, 2);
const chk = IO.check(dir, { verb: 'fanout', lane: 'ollama', parts: 2, estimateUsd: 0.5 }, { now });
// ollama 是 free 通道：钱的闸门不管它（lib/grants.mjs:38 实测「$0 调用也被拦」是 bug）。
// 「超上限要拦」由上面用付费通道那条断言覆盖。
assert.equal(chk.verdict, G.VERDICT.allow, '免费通道不设钱的闸门');
assert.match(String(chk.reason), /不花钱|不管/, String(chk.reason));
fs.rmSync(dir, { recursive: true, force: true });

// ── 源码守卫：纯函数层不许碰盘/时间/随机 ──
const src = fs.readFileSync(new URL('../lib/grants.mjs', import.meta.url), 'utf8');
const body = src.split(String.fromCharCode(10)).filter((l) => !l.trim().startsWith('//')).join(String.fromCharCode(10));
assert.equal(/from 'fs'|from 'node:fs'|require\(/.test(body), false, 'grants.mjs 不许碰文件系统');
assert.equal(/Math\.random/.test(body), false, 'grants.mjs 不许随机');
assert.equal(/new Date\(/.test(body), false, 'grants.mjs 不许自己取时间');

console.log('grants 全部通过');
