// matwoyg/test/adapter.test.mjs —— 适配层的测试。
// 这里验的不是「引擎对不对」，是「接得对不对」：认没认出来、收没收全、缺的有没有说出来。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { engines, sniff, atwoAdapter, owtaAdapter, unify, ENGINE_CONTRACT, VIEW_CONTRACT } from '../lib/adapter.mjs';

const N = String.fromCharCode(10);

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix + '-'));
}

/** 造一个 atwo fanout 批次目录。 */
function makeAtwo(opts = {}) {
  const d = tmp('mw-atwo');
  if (opts.children !== false) {
    fs.writeFileSync(path.join(d, 'child-1.md'), 'ANSWER: 一' + N + 'EVIDENCE: lib/x.mjs:1');
    fs.writeFileSync(path.join(d, 'child-2.md'), 'ANSWER: 二' + N + 'EVIDENCE: lib/y.mjs:2');
  }
  if (opts.merged !== false) fs.writeFileSync(path.join(d, 'MERGED.md'), '# 父审结论' + N + '两份都收了');
  if (opts.snap !== false) {
    fs.writeFileSync(path.join(d, 'SNAPSHOT.json'), JSON.stringify({
      contract: 'atwo-snapshot/1', takenAt: '2026-11-24T00:00:00Z', cwd: '/x',
      repo: { head: 'abcdef1234567890', dirty: 3, dirtyHash: 'hh' },
      files: [{ path: 'lib/x.mjs', sha256: 's', bytes: 1, snap: 'snap/lib__x.mjs' }],
    }));
  }
  return d;
}

/** 造一个 owta 世界（给了 seed 就落盘）。 */
function makeOwta(opts = {}) {
  const root = tmp('mw-owta');
  const o = path.join(root, 'o');
  fs.mkdirSync(path.join(o, 'ledger'), { recursive: true });
  fs.mkdirSync(path.join(o, 'agents'), { recursive: true });
  fs.mkdirSync(path.join(o, 'board'), { recursive: true });
  fs.writeFileSync(path.join(o, 'agents', 'ag0'), '{}');
  fs.writeFileSync(path.join(o, 'board', 'a'), 'hello');
  const rows = opts.rows || [
    { ts: 1, round: 0, by: 'ag0', action: 'write', path: 'board/a', bytes: 5, why: '先占一块' },
    { ts: 2, round: 0, by: 'ag1', action: 'claim', path: 'board/a' },
    { ts: 3, round: 1, by: 'ag0', action: 'read', path: 'board/a' },
  ];
  let body = rows.map((r) => JSON.stringify(r)).join(N) + N;
  if (opts.badLine) body += '{ 这不是 json' + N;
  fs.writeFileSync(path.join(o, 'ledger', 'history.log'), body);
  if (opts.seed) {
    fs.mkdirSync(path.join(o, '.swarm'), { recursive: true });
    fs.writeFileSync(path.join(o, '.swarm', 'seed'), String(opts.seed));
  }
  return root;
}

test('sniff 只按结构认，认不出就 null', () => {
  assert.equal(sniff(makeAtwo()), 'atwo');
  assert.equal(sniff(makeOwta()), 'owta');
  assert.equal(sniff(tmp('mw-empty')), null);
});

test('atwo ingest：收到单元、judged 必须是 false、机读缺口必须说出来', () => {
  const r = atwoAdapter().ingest(makeAtwo());
  assert.equal(r.contract, ENGINE_CONTRACT);
  assert.equal(r.engine, 'atwo');
  assert.equal(r.units.length, 2);
  assert.equal(r.judged, false, 'atwo 的裁定不在磁盘上，不许假装有');
  assert.ok(r.units.every((u) => u.outcome === 'unknown'));
  assert.ok(r.gaps.some((g) => g.includes('机读裁定只在')), '必须报出「没落盘」这件事');
  assert.equal(r.reproducible.ok, true);
  assert.ok(r.reproducible.how.includes('abcdef12'));
});

test('atwo ingest：缺 MERGED.md → 不能用，且缺口点名', () => {
  const r = atwoAdapter().ingest(makeAtwo({ merged: false }));
  assert.equal(r.ok, false);
  assert.ok(r.gaps.some((g) => g.includes('没有 MERGED.md')));
});

test('atwo ingest：缺 SNAPSHOT.json → 可复现为假（行号会漂）', () => {
  const r = atwoAdapter().ingest(makeAtwo({ snap: false }));
  assert.equal(r.reproducible.ok, false);
  assert.ok(r.gaps.some((g) => g.includes('SNAPSHOT.json')));
});

test('atwo ingest：目录不存在不崩，返回 ok=false', () => {
  const r = atwoAdapter().ingest(path.join(tmp('mw-no'), 'nope'));
  assert.equal(r.ok, false);
  assert.deepEqual(r.gaps, ['目录不存在']);
});

test('owta ingest：分布按 action 计数、units 是行为不是对错', () => {
  const r = owtaAdapter().ingest(makeOwta());
  assert.equal(r.engine, 'owta');
  assert.equal(r.ok, true);
  assert.equal(r.n, 3);
  assert.deepEqual(r.distribution.byAction, { write: 1, claim: 1, read: 1 });
  assert.equal(r.distribution.rounds, 2);
  assert.ok(r.units.every((u) => u.outcome === 'observed'), '行为没有对错');
  assert.equal(r.judged, false);
});

test('owta ingest：没 seed 就说不可重算，有 seed 才说能', () => {
  const no = owtaAdapter().ingest(makeOwta());
  assert.equal(no.reproducible.ok, false);
  assert.ok(no.gaps.some((g) => g.includes('没有记录 seed')));
  const yes = owtaAdapter().ingest(makeOwta({ seed: 20261124 }));
  assert.equal(yes.reproducible.ok, true);
  assert.ok(yes.reproducible.how.includes('20261124'));
});

test('owta ingest：坏行只记数，不假装读全', () => {
  const r = owtaAdapter().ingest(makeOwta({ badLine: true }));
  assert.equal(r.ok, true, '有一行坏不该让整份账本作废');
  assert.ok(r.gaps.some((g) => g.includes('1 行') && g.includes('解析失败')));
});

test('owta ingest：没有 history.log → 世界没跑过', () => {
  const root = tmp('mw-owta-empty');
  fs.mkdirSync(path.join(root, 'o'), { recursive: true });
  const r = owtaAdapter().ingest(root);
  assert.equal(r.ok, false);
  assert.ok(r.gaps.some((g) => g.includes('history.log')));
});

test('unify：并排六维、缺口带引擎名、绝不合成总分', () => {
  const v = unify([atwoAdapter().ingest(makeAtwo()), owtaAdapter().ingest(makeOwta())]);
  assert.equal(v.contract, VIEW_CONTRACT);
  assert.equal(v.axes.length, 6);
  assert.ok(v.gaps.some((g) => g.startsWith('atwo：')));
  assert.ok(v.gaps.some((g) => g.startsWith('owta：')));
  assert.ok(v.note.includes('没有合成结论'));
  const flat = JSON.stringify(v);
  for (const banned of ['"score"', '"total"', '"verdict"', '"overall"']) {
    assert.ok(!flat.includes(banned), '归一结果里不许出现 ' + banned + ' —— 合成即等于替引擎下结论');
  }
});

test('unify：只有一边时，产物读数列显式 —，引擎固有属性照常显示', () => {
  const v = unify([owtaAdapter().ingest(makeOwta())]);
  assert.equal(v.engines.length, 1);
  const product = v.axes.filter((a) => a.kind === 'product');
  const engine = v.axes.filter((a) => a.kind === 'engine');
  assert.equal(product.length, 5);
  assert.ok(product.every((a) => a.atwo === '—'), '没有 atwo 产物就该显 — 而不是 0 或空');
  assert.ok(engine.every((a) => typeof a.atwo === 'string' && a.atwo.length > 0), '引擎是什么不依赖产物在不在');
});

test('engines()：名字大小写不敏感，未知返回 null', () => {
  const e = engines();
  assert.deepEqual(e.names().sort(), ['atwo', 'owta']);
  assert.equal(e.get('ATWO').name, 'atwo');
  assert.equal(e.get('nope'), null);
});

test('源码守卫：适配层自己不许出现判定词（它只接不判）', () => {
  const src = fs.readFileSync(new URL('../lib/adapter.mjs', import.meta.url), 'utf8');
  for (const banned of ['判定通过', 'verdict:', 'approved', 'rejected:']) {
    assert.ok(!src.includes(banned), 'adapter 里出现 ' + banned + ' 意味着它在替引擎下结论');
  }
});