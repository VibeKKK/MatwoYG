import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import * as Q from '../lib/openq.mjs';
import * as IO from '../lib/openq-cli.mjs';

const ok = (extra = {}) => ({ q: '要不要把这一步改成机械判据', options: ['要', '不要'], fallback: '不要', why: '不改则每次都靠人记', ...extra });

// ── 校验：问题本身必须先过得去 ──
assert.equal(Q.validateAsk(ok()).ok, true);
assert.equal(Q.validateAsk({}).ok, false);
assert.match(Q.validateAsk({ q: '短', options: ['a', 'b'], fallback: 'a', why: 'x' }).reason, /至少/);
assert.match(Q.validateAsk(ok({ options: ['只有一个'] })).reason, /不是问题，是通知/);
assert.match(Q.validateAsk(ok({ options: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] })).reason, /选不动/);
assert.match(Q.validateAsk(ok({ options: ['同', '同'] })).reason, /选项重复/);
assert.match(Q.validateAsk(ok({ fallback: '' })).reason, /没有默认的问题等于把决定推回给人/);
assert.match(Q.validateAsk(ok({ fallback: '不在里面' })).reason, /默认值必须是一个真实存在的答案/);
assert.match(Q.validateAsk(ok({ why: '' })).reason, /说不出代价的问题不值得占用人的注意力/);

// ── id 递增 ──
assert.equal(Q.nextId([]), 'Q1');
assert.equal(Q.nextId([{ id: 'Q1' }, { id: 'Q7' }]), 'Q8');
assert.equal(Q.nextId([{ id: 'x' }, {}]), 'Q1');

// ── 状态机 ──
const ask = Q.askEvent(ok(), 'Q1', '2026-11-20T00:00:00.000Z');
let qs = Q.replay([ask]);
assert.equal(qs.get('Q1').status, Q.STATUS.open);
assert.equal(qs.get('Q1').decided, null);
qs = Q.replay([ask, Q.answerEvent('Q1', '要', { at: '2026-11-21T00:00:00.000Z' })]);
assert.equal(qs.get('Q1').status, Q.STATUS.answered);
assert.equal(qs.get('Q1').decided, '要');
assert.equal(qs.get('Q1').by, 'user');
qs = Q.replay([ask, Q.dropEvent('Q1', { at: '2026-11-21T00:00:00.000Z', reason: '不做了' })]);
assert.equal(qs.get('Q1').status, Q.STATUS.dropped);
assert.equal(qs.get('Q1').decided, null);
qs = Q.replay([ask, Q.settleEvent('Q1', { at: '2026-11-27T00:00:00.000Z' })]);
assert.equal(qs.get('Q1').status, Q.STATUS.settled);
assert.equal(qs.get('Q1').decided, '不要');
assert.equal(qs.get('Q1').by, 'auto');

// ── 超期结算：7 天是判据，不是习惯 ──
assert.equal(Q.settleExpired(Q.replay([ask]), { now: '2026-11-26T00:00:00.000Z' }).length, 0);
const late = Q.settleExpired(Q.replay([ask]), { now: '2026-11-28T00:00:00.000Z' });
assert.equal(late.length, 1);
assert.match(late[0].note, /超过 7 天没答/);
assert.equal(Q.settleExpired(Q.replay([ask, Q.answerEvent('Q1', '要')]), { now: '2027-01-01T00:00:00.000Z' }).length, 0, '答过的不会被结算');

// ── 人侧视图必须写出「不说话会怎样」 ──
const box = Q.formatInbox(Q.replay([ask]), { now: '2026-11-21T00:00:00.000Z' });
assert.match(box, /待你拍板 1 条/);
assert.match(box, /默认（你不说话就按这个办）：不要/);
assert.match(box, /atwo inbox answer Q1/);
assert.match(Q.formatInbox(new Map(), {}), /没有待你拍板的事/);
assert.equal(Q.formatAll(new Map()), '一条都没有。');

// ── IO 层：真读写 ──
const dir = (process.env.TEMP || process.env.TMPDIR || '/tmp').replace(/\\/g, '/') + '/atwo-tmp' + '/openq-test-' + Date.now();
fs.mkdirSync(dir, { recursive: true });
const a1 = IO.ask(dir, ok());
assert.equal(a1.id, 'Q1');
assert.ok(fs.existsSync(path.join(dir, 'memory', 'openq.jsonl')));
assert.equal(IO.ask(dir, ok({ q: '第二个问题也得排上队啊' })).id, 'Q2');
const bx = IO.inbox(dir);
assert.equal(bx.openCount, 2);
assert.match(bx.text, /Q1/);
assert.match(bx.text, /Q2/);
assert.equal(IO.answer(dir, 'Q1', '不在选项里').ok, false);
assert.equal(IO.answer(dir, 'Q9', '要').ok, false);
assert.equal(IO.answer(dir, 'Q1', '要').ok, true);
assert.equal(IO.answer(dir, 'Q1', '要').ok, false, '答过的不能再答');
assert.equal(IO.drop(dir, 'Q2', '测一下丢弃').ok, true);
assert.equal(IO.inbox(dir).openCount, 0);
assert.equal(IO.pending(dir).count, 0);
const p = IO.pending(IO.ask(dir, ok({ q: '还有一条等着人呢' })).ok ? dir : dir);
assert.equal(p.count, 1);
assert.match(p.brief[0], /默认 不要/);
fs.rmSync(dir, { recursive: true, force: true });

// ── 源码守卫：纯函数层不许碰盘/时间/随机 ──
const src = fs.readFileSync(new URL('../lib/openq.mjs', import.meta.url), 'utf8');
const body = src.split(String.fromCharCode(10)).filter((l) => !l.trim().startsWith('//')).join(String.fromCharCode(10));
assert.equal(/require\(|from 'fs'|from 'node:fs'/.test(body), false, 'openq.mjs 不许碰文件系统');
assert.equal(/Math\.random/.test(body), false, 'openq.mjs 不许随机');
assert.equal(/new Date\(/.test(body), false, 'openq.mjs 不许自己取时间（时间由调用方传）');


// ── 撤销（reopen）：AI 能撤自己，不能撤人答过的 ──
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openq-reopen-'));
  IO.ask(dir, ok({ q: '要不要把 buy 的价格调一下试试' }));
  const id = IO.readEvents(dir)[0].id;
  assert.match(IO.reopen(dir, id, { reason: 'x' }).reason, /还开着/, '开着的没有可撤的');
  assert.equal(IO.answer(dir, id, '要', { note: '先试' }).ok, true);
  const ai = IO.reopen(dir, id, { reason: '我反悔', by: 'ai' });
  assert.equal(ai.ok, false, 'AI 不许撤人答过的');
  assert.match(ai.reason, /--by human/);
  assert.equal(Q.replay(IO.readEvents(dir)).get(id).status, Q.STATUS.answered, '被拒时状态不动');
  const hu = IO.reopen(dir, id, { reason: '我说错了', by: 'human' });
  assert.equal(hu.ok, true);
  assert.equal(hu.prev, '要');
  const cur = Q.replay(IO.readEvents(dir)).get(id);
  assert.equal(cur.status, Q.STATUS.open, '撤回后回到待拍板');
  assert.equal(cur.prevDecided, '要', '历史留着');
  assert.equal(cur.reopenCount, 1);
  assert.equal(IO.readEvents(dir).length, 3, '不删事件，只追加');
  // 超期按 fallback 自动结的，AI 撤得动（那本来就不是人决定的）
  const s = Q.settleEvent(id, { at: '2026-11-30T00:00:00.000Z', note: '超期' }); // 签名是 settleEvent(id, o)，传成一个对象 id 就成了对象，replay 认不到
  IO.appendEvents(dir, [s]);
  assert.equal(IO.reopen(dir, id, { reason: '自动结的不算数' }).ok, true, 'AI 可撤 auto 结的');
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('openq 全部通过');
