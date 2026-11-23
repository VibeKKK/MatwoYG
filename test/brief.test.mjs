import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as B from '../lib/brief.mjs';

const text = (b) => b.lines.join(String.fromCharCode(10));
const todoOf = (b) => b.lines.filter((l) => l.startsWith('  · ')).map((l) => l.slice(4));

// 抬头必须是本地时间（toISOString 会差 8 小时，第一版就印错过）
const empty = B.buildBrief({});
const now = new Date();
const pad = (v) => String(v).padStart(2, '0');
const want = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) + ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes());
assert.equal(B.formatBrief(empty).split(String.fromCharCode(10))[0], 'atwo 简报 · ' + want);

// 全空：不催任何事，但要明说空在哪
assert.match(text(empty), /证词链是空的/);
// 空输入不是「没事」：授权没签 + 你还没立真值，这两件对任何新 clone 都成立 —— 默认保守，不说就等于默认放行。
assert.equal(todoOf(empty).length, 2, '默认两件：签授权 + 立真值');
assert.match(todoOf(empty)[0], /授权书还没签/);
assert.match(todoOf(empty)[1], /还没有人立真值/);
// 全都签了、立了、也没别的债 → 这时才该说没事
const clean = B.buildBrief({ grant: { signed: true }, truth: { chainCount: 1, truths: 1, byWho: { human: 1 } } });
assert.match(text(clean), /没有要你出手的事/);
assert.equal(todoOf(clean).length, 0);

// 拍板：不到一天印小时，不能印 0.07583752314814815 天
const q = B.buildBrief({ openq: { open: 6, oldestDays: 0.08 } });
assert.match(text(q), /拍板 6 条（最早等 2 小时）/);
assert.match(text(B.buildBrief({ openq: { open: 2, oldestDays: 3.4 } })), /最早等 3 天/);

// 真值：链空就明说空；有外部证据就报来源分布
const hasChain = B.buildBrief({ truth: { chainCount: 4, truths: 2, byWho: { human: 2, external: 2 } } });
assert.match(text(hasChain), /2 条立标 · 链 4 条（human 2 · external 2）/);
assert.equal(todoOf(hasChain).some((x) => /真值/.test(x)), false, '有外部真值就不该再催');

// 授权：没签要报（边界没生效），签了不提
assert.equal(todoOf(B.buildBrief({ grant: { signed: false } })).some((x) => /授权/.test(x)), true);
assert.equal(todoOf(B.buildBrief({ grant: { signed: true } })).some((x) => /授权/.test(x)), false);

// 成本：花了钱要说，真测比例带出来
assert.match(text(B.buildBrief({ cost: { usd: 0.8659, calls: 234, measuredShare: 0.06 } })), /\$0\.8659 \/ 234 次调用 · token 真测 6%/);

// 每条待办都必须带下一步命令 —— 没有命令的提醒等于把活推回给人
const all = B.buildBrief({ openq: { open: 1, oldestDays: 2 }, grant: { signed: false }, git: { dirty: 3 } });
assert.equal(todoOf(all).length, 4, '拍板 + 授权 + 真值 + 未提交');
for (const x of todoOf(all)) assert.match(x, /→\s*(atwo|git) /, '待办必须带下一步命令：' + x);

// counts 是给下游算账用的，不是给人读的
assert.equal(empty.counts.open, 0);
assert.equal(all.counts.dirty, 3);
assert.equal(all.counts.chain, 0);

// 源码守卫：纯函数层不许碰盘/起进程/取随机
const src = fs.readFileSync(new URL('../lib/brief.mjs', import.meta.url), 'utf8');
const body = src.split(String.fromCharCode(10)).filter((l) => !l.trim().startsWith('//')).join(String.fromCharCode(10));
assert.equal(/from 'node:fs'|from 'node:child_process'/.test(body), false, 'brief.mjs 纯函数层不许碰盘');
assert.equal(/Math\.random/.test(body), false);

console.log('brief 全部通过');
