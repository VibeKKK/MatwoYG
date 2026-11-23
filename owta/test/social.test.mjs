// 五个新模块的断言：判定契约 / 凭证 / 世界体检 / 成本账 / 定向对话 + 记忆流。
// 这一批是 2026-11-19 夜里 fanout 六路写出来的，写完没人验 —— 这里把它们钉住。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as JC from '../lib/judge-contract.mjs';
import * as AT from '../lib/attest.mjs';
import * as DW from '../lib/doctor-world.mjs';
import * as CO from '../lib/cost.mjs';
import * as TALK from '../lib/talk.mjs';
import * as MEM from '../lib/memory.mjs';
import { ensureAgent } from '../lib/world.mjs';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'owta-x-'));
}

test('契约文件不存在时 loadContract 直接抛错 —— 契约读不到就是致命，不许静默给默认值', () => {
  const d = tmp();
  assert.throws(() => JC.loadContract(d), /judge-contract\.json/);
});

test('契约缺字段被判无效，报错里点名缺哪个', () => {
  assert.throws(() => JC.validateContract({ version: 1, cases: 3 }), /baseline|judgeFile/);
});

test('好的契约有稳定的摘要 —— 同一份契约两次算出同一个指纹', () => {
  // baseline 必须是 0..1 的比例 —— 曾经有题写成「通过用例数」，尺子当场失准。
  const c = { version: 1, judgeFile: 'j.mjs', cases: 3, baseline: 1, tolerance: 0, expected: [['0', '0'], ['1', '1'], ['2', '1']] };
  assert.equal(JC.validateContract(c), true);
  assert.equal(JC.contractDigest(c), JC.contractDigest(JSON.parse(JSON.stringify(c))));
  assert.notEqual(JC.contractDigest(c), JC.contractDigest({ ...c, cases: 4 }));
});

test('凭证记下来之后能查回，文件被改动就失效', () => {
  const d = tmp();
  const f = path.join(d, 'a.mjs');
  fs.writeFileSync(f, 'export const a = 1;');
  AT.recordAttest(d, { productFile: f, judgeFile: f, score: 1, meta: { by: 'test' } });
  const before = AT.checkAttest(d);
  assert.equal(before.stale.length, 0);
  fs.writeFileSync(f, 'export const a = 2;');
  const after = AT.checkAttest(d);
  assert.ok(after.stale.length >= 1, '改了文件，旧结论必须失效');
});

test('空世界体检是跳过不是失败 —— 还没有不等于坏了', () => {
  const d = tmp();
  const r = DW.doctorWorld(d);
  assert.equal(r.ok, true);
});

test('成本账记两次能加出总数，且按通道分开算', () => {
  const d = tmp();
  CO.recordCost(d, { gen: 0, agent: 'a', lane: 'ollama', ms: 100, tokens: 10 });
  CO.recordCost(d, { gen: 0, agent: 'a', lane: 'ollama', ms: 200, tokens: 20 });
  const s = CO.costSummary(d);
  assert.equal(s.calls, 2);
  assert.ok(s.ms >= 300);
  assert.ok(JSON.stringify(s).includes('ollama'));
});

test('定向说话：收件人看得见，第三人看不见 —— 广播不是社会，有秘密才有结盟', () => {
  const d = tmp();
  TALK.send(d, 'a', 'b', '只给你看');
  const ib = TALK.inbox(d, 'b', {});
  const ic = TALK.inbox(d, 'c', {});
  assert.equal(ib.length, 1);
  assert.equal(ib[0].text, '只给你看');
  assert.equal(ic.length, 0);
});

test('广播发给所有已经存在的人 —— 世界不认识的人收不到', () => {
  const d = tmp();
  ensureAgent(d, 'x');
  ensureAgent(d, 'y');
  // broadcast 直接返回发出条数（不是 {sent}）—— 收件人名单只含世界已经认识的人。
  const n = TALK.broadcast(d, 'a', '所有人听');
  assert.ok(n >= 2, '广播应覆盖已存在的个体');
  assert.equal(TALK.inbox(d, 'x', {}).length, 1);
  assert.equal(TALK.inbox(d, 'y', {}).length, 1);
});

test('记忆按相关性取：问地在哪，先想起地说地的那条', () => {
  const d = tmp();
  MEM.remember(d, 'a', { text: '那块地归我，别碰', importance: 0.9 });
  MEM.remember(d, 'a', { text: '今天的题是加法', importance: 0.2 });
  const r = MEM.recall(d, 'a', { limit: 1, now: '那块地' });
  assert.equal(r.length, 1);
  assert.ok(r[0].text.includes('地'));
});

test('记忆是私人的：别人问自己的记忆，拿不到我的', () => {
  const d = tmp();
  MEM.remember(d, 'a', { text: '只有我知道', importance: 0.5 });
  assert.equal(MEM.recall(d, 'b', { limit: 5 }).length, 0);
});
