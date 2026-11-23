import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeWorld, ensureAgent, appendHistory } from '../lib/world.mjs';
import { validate, check, formatCheck, load, METRICS, OPS } from '../lib/prereg.mjs';

// 预注册唯一的用处：让「我早就觉得该这样」不成立。
// 所以校验必须硬失败，判定必须三态（pass/fail/证据不足），不能把没数据算成通过。

function world(rows) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owta-prereg-'));
  makeWorld(dir);
  ensureAgent(dir, 'a1');
  for (const r of rows) appendHistory(dir, 'a1', r);
  return dir;
}

const base = (criteria, extra) => Object.assign({ id: 'x', root: 'D:/x', criteria }, extra || {});

test('缺 id / 缺 root / 空判据都硬失败', () => {
  assert.throws(() => validate({ root: 'D:/x', criteria: [{ metric: 'read', op: '>=', value: 1 }] }), (e) => /缺 id/.test(e.message));
  assert.throws(() => validate({ id: 'x', criteria: [{ metric: 'read', op: '>=', value: 1 }] }), (e) => /缺 root/.test(e.message));
  assert.throws(() => validate({ id: 'x', root: 'D:/x', criteria: [] }), (e) => /非空数组/.test(e.message));
});

test('不认识的指标/运算符/非数字阈值，一个都不放过', () => {
  assert.throws(() => validate(base([{ metric: 'feelsBetter', op: '>', value: 1 }])), (e) => /不认识的指标/.test(e.message));
  assert.throws(() => validate(base([{ metric: 'read', op: '约等于', value: 1 }])), (e) => /运算符不认识/.test(e.message));
  assert.throws(() => validate(base([{ metric: 'read', op: '>', value: '很多' }])), (e) => /不是数字/.test(e.message));
});

test('同一个指标写两遍也拒 —— 一条判据一个指标', () => {
  assert.throws(() => validate(base([
    { metric: 'read', op: '>=', value: 1 },
    { metric: 'read', op: '<=', value: 9 },
  ])), (e) => /写了两遍/.test(e.message));
});

test('合法预注册被规范化，contract 与 criteria 都补上', () => {
  const s = validate(base([{ metric: 'read', op: '>=', value: 1, desc: '至少读一次' }], { id: ' s7 ', hypothesis: ' h ' }));
  assert.equal(s.contract, 'owta-prereg/1');
  assert.equal(s.id, 's7');
  assert.equal(s.hypothesis, 'h');
  assert.equal(s.criteria[0].value, 1);
  assert.equal(s.criteria[0].desc, '至少读一次');
  assert.ok(OPS.indexOf('>=') >= 0);
  assert.ok(Object.keys(METRICS).indexOf('answerRightRate') >= 0);
});

test('全部满足 → pass', () => {
  const dir = world([{ action: 'read', path: 'world/a.md' }, { action: 'write', path: 'world/a.md' }]);
  const spec = validate({ id: 'p', root: dir, criteria: [{ metric: 'read', op: '>=', value: 1 }, { metric: 'write', op: '==', value: 1 }] });
  const r = check(spec);
  assert.equal(r.verdict, 'pass');
  assert.equal(r.rows.length, 2);
  assert.ok(r.rows.every((x) => x.ok === true));
});

test('一条不满足 → fail，且带上判死线', () => {
  const dir = world([{ action: 'write', path: 'world/a.md' }]);
  const spec = validate({ id: 'p', root: dir, criteria: [{ metric: 'read', op: '>=', value: 3 }], killedIf: 'read 仍为 0 就停手' });
  const r = check(spec);
  assert.equal(r.verdict, 'fail');
  assert.equal(r.rows[0].actual, 0);
  assert.ok(/判死线：read 仍为 0/.test(formatCheck(r)));
});

test('算不出来的指标 → 证据不足，不是通过也不是失败', () => {
  const dir = world([{ action: 'write', path: 'world/a.md' }]);
  const spec = validate({ id: 'p', root: dir, criteria: [{ metric: 'answerRightRate', op: '>=', value: 0.5 }] });
  const r = check(spec);
  assert.equal(r.rows[0].actual, null);
  assert.equal(r.verdict, 'insufficient');
  assert.ok(/这一条没数据/.test(formatCheck(r)));
});

test('tvd 要有对照世界；没给对照就是算不出来', () => {
  const dir = world([{ action: 'read', path: 'world/a.md' }]);
  const spec = validate({ id: 'p', root: dir, criteria: [{ metric: 'tvd', op: '>=', value: 0.2 }] });
  const r = check(spec);
  assert.equal(r.tvd, null);
  assert.equal(r.verdict, 'insufficient');
});

test('给对照组才算得出 tvd，且分布不同就该大于 0', () => {
  const a = world([{ action: 'write', path: 'world/a.md' }, { action: 'write', path: 'world/b.md' }]);
  const b = world([{ action: 'read', path: 'world/a.md' }, { action: 'read', path: 'world/b.md' }]);
  const spec = validate({ id: 'p', root: b, before: a, criteria: [{ metric: 'tvd', op: '>=', value: 0.5 }] });
  const r = check(spec);
  assert.equal(r.tvd, 1);
  assert.equal(r.verdict, 'pass');
});

test('样本量写死了就要守：没跑完的读数不是结论', () => {
  const dir = world([{ action: 'read', path: 'world/a.md' }]);
  const spec = validate({ id: 'p', root: dir, expect: { rounds: 6, agents: 3 }, criteria: [{ metric: 'read', op: '>=', value: 1 }] });
  const r = check(spec);
  assert.equal(r.verdict, 'insufficient');
  assert.ok(/样本不够/.test(r.whyShort));
  assert.ok(/世界还在跑/.test(formatCheck(r)));
});

test('expect 写错一样硬失败，空 expect 等于没写样本量', () => {
  assert.throws(() => validate(base([{ metric: 'read', op: '>=', value: 0 }], { expect: { rounds: -1 } })), (e) => /必须是正数/.test(e.message));
  assert.throws(() => validate(base([{ metric: 'read', op: '>=', value: 0 }], { expect: {} })), (e) => /样本量/.test(e.message));
});

test('坏文件三种报错各有话说', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owta-prereg-f-'));
  assert.throws(() => load(path.join(dir, 'nope.json')), (e) => /读不到预注册文件/.test(e.message));
  const bad = path.join(dir, 'bad.json');
  fs.writeFileSync(bad, '{ not json');
  assert.throws(() => load(bad), (e) => /不是合法 JSON/.test(e.message));
  const ok = path.join(dir, 'ok.json');
  fs.writeFileSync(ok, JSON.stringify({ id: 'p', root: dir, criteria: [{ metric: 'read', op: '>=', value: 0 }] }));
  assert.equal(load(ok).id, 'p');
});

test('人读输出：达成/没达成/证据不足说人话，并逐条给实际值', () => {
  const dir = world([{ action: 'read', path: 'world/a.md' }]);
  const r = check(validate({ id: 'p', root: dir, criteria: [{ metric: 'read', op: '>=', value: 1, desc: '读一次' }] }));
  const txt = formatCheck(r);
  assert.ok(/达成/.test(txt));
  assert.ok(/✓ read >= 1 —— 实际 1/.test(txt));
  assert.ok(/读一次/.test(txt));
});

// 分母守卫：比例类指标先看分母。settle-7 就是这样骗过我一次 ——
// 只答 1 次、答对了，正确率 100%，看着像机制没修好，其实是分母只有 1。
test('比例指标分母不足 → 证据不足，不是通过也不是失败', () => {
  const dir = world([{ action: 'answer', right: true }]);
  const spec = validate({ id: 'n1', root: dir, criteria: [{ metric: 'answerRightRate', op: '<', value: 0.9 }] });
  const r = check(spec);
  assert.equal(r.verdict, 'insufficient');
  assert.equal(r.rows[0].ok, null);
  assert.equal(r.rows[0].n, 1);
  assert.equal(r.rows[0].need, 5);
  assert.equal(r.rows[0].nShort, true);
  assert.match(formatCheck(r), /分母只有 1 < 5/);
});

test('分母够了才允许判：5 次全对 → 正确率 1 不满足 < 0.9', () => {
  const rows = [];
  for (let i = 0; i < 5; i += 1) rows.push({ action: 'answer', right: true });
  const dir = world(rows);
  const spec = validate({ id: 'n2', root: dir, criteria: [{ metric: 'answerRightRate', op: '<', value: 0.9 }] });
  const r = check(spec);
  assert.equal(r.rows[0].n, 5);
  assert.equal(r.rows[0].ok, false);
  assert.equal(r.verdict, 'fail');
});

test('criterion 自带 minN 可以覆盖默认 5', () => {
  const dir = world([{ action: 'answer', right: true }]);
  const spec = validate({ id: 'n3', root: dir, criteria: [{ metric: 'answerRightRate', op: '==', value: 1, minN: 1 }] });
  const r = check(spec);
  assert.equal(r.rows[0].need, 1);
  assert.equal(r.rows[0].ok, true);
  assert.equal(r.verdict, 'pass');
});

test('次数类指标没有分母守卫（read 一次就是一次）', () => {
  const dir = world([{ action: 'read', path: 'world/a.md' }]);
  const spec = validate({ id: 'n4', root: dir, criteria: [{ metric: 'read', op: '>=', value: 1 }] });
  const r = check(spec);
  assert.equal(r.rows[0].n, null);
  assert.equal(r.rows[0].need, null);
  assert.equal(r.rows[0].ok, true);
});

test('minN 写错（0 或负数）在 validate 阶段就硬失败', () => {
  assert.throws(() => validate(base([{ metric: 'answerRightRate', op: '<', value: 0.9, minN: 0 }])), (e) => /minN 必须是正数/.test(e.message));
  assert.throws(() => validate(base([{ metric: 'answerRightRate', op: '<', value: 0.9, minN: '很多' }])), (e) => /minN 必须是正数/.test(e.message));
});

test('run 段会原样回传（以前整段被丢掉，三份预注册的参数从没生效过）', () => {
  const s = validate(base([{ metric: 'read', op: '>=', value: 1 }], {
    run: { lane: 'qoder', agents: 3, rounds: 5, settle: 2, rotGrace: 2, puzzleTtl: 3, concurrency: 3, personas: 'ag1=liar' },
  }));
  assert.equal(s.run.lane, 'qoder');
  assert.equal(s.run.rounds, 5);
  assert.equal(s.run.personas, 'ag1=liar');
  assert.equal(validate(base([{ metric: 'read', op: '>=', value: 1 }])).run, null);
});

test('run 里拼错的键硬失败 —— 参数被静默忽略就是这次要修的那个错', () => {
  assert.throws(() => validate(base([{ metric: 'read', op: '>=', value: 1 }], { run: { setle: 2 } })),
    (e) => /不认识的键：setle/.test(e.message));
  assert.throws(() => validate(base([{ metric: 'read', op: '>=', value: 1 }], { run: { rounds: -1 } })),
    (e) => /run\.rounds 必须是非负数字/.test(e.message));
  assert.throws(() => validate(base([{ metric: 'read', op: '>=', value: 1 }], { run: { lane: '  ' } })),
    (e) => /run\.lane 不能是空的/.test(e.message));
  assert.throws(() => validate(base([{ metric: 'read', op: '>=', value: 1 }], { run: {} })),
    (e) => /run 是空的/.test(e.message));
});
