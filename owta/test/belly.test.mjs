import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeWorld, ensureAgent, act, loadLand, loadMarket, loadEconomy, bellyOf, setBellyCap, forget, chargeBelly, worldRoot, readHistory } from '../lib/world.mjs';
import * as LAND from '../lib/land.mjs';
import * as MARKET from '../lib/market.mjs';
import * as ECON from '../lib/economy.mjs';

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owta-belly-'));
  makeWorld(dir);
  loadLand(LAND); loadMarket(MARKET); loadEconomy(ECON);
  LAND.ensureLand(dir);
  ensureAgent(dir, 'ag0', {});
  return dir;
}
function pen(root, rel, text) {
  const abs = path.join(worldRoot(root), rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text, 'utf8');
}
function rows(root) {
  return readHistory(root).split(String.fromCharCode(10)).filter(Boolean).map(JSON.parse);
}

test('没开胃时 read 照旧：不扣、不拦', () => {
  const dir = fresh();
  pen(dir, 'world/a.md', 'x'.repeat(5000));
  const b = bellyOf(dir, 'ag0');
  assert.equal(b.on, false);
  const r = act(dir, 'ag0', 'read', { path: 'world/a.md' });
  assert.equal(r.ok, true);
  assert.equal(r.data.belly, null, '没开胃时返回值与旧版逐字一致');
});

test('开了胃之后读得下就扣，账本记当时用量', () => {
  const dir = fresh();
  setBellyCap(dir, 'ag0', 1000);
  pen(dir, 'world/a.md', 'x'.repeat(300));
  const r = act(dir, 'ag0', 'read', { path: 'world/a.md' });
  assert.equal(r.ok, true);
  assert.equal(r.data.belly.charged, 300);
  assert.equal(r.data.belly.used, 300);
  const rd = rows(dir).filter((x) => x.action === 'read').pop();
  assert.equal(rd.bellyUsed, 300);
  assert.equal(rd.bellyCap, 1000);
  assert.equal(bellyOf(dir, 'ag0').used, 300);
});

test('装不下就当场拒绝，并且账本留一行 read-refused', () => {
  const dir = fresh();
  setBellyCap(dir, 'ag0', 200);
  pen(dir, 'world/big.md', 'y'.repeat(500));
  assert.throws(() => act(dir, 'ag0', 'read', { path: 'world/big.md' }), /脑子装不下/);
  const refused = rows(dir).filter((x) => x.action === 'read-refused');
  assert.equal(refused.length, 1);
  assert.equal(refused[0].cost, 500);
  assert.equal(refused[0].cap, 200);
  assert.equal(bellyOf(dir, 'ag0').used, 0, '被拒之后一个字都不该扣');
});

test('forget oldest 释放最旧的那一份', () => {
  const dir = fresh();
  setBellyCap(dir, 'ag0', 1000);
  pen(dir, 'world/1.md', 'a'.repeat(100));
  pen(dir, 'world/2.md', 'b'.repeat(200));
  act(dir, 'ag0', 'read', { path: 'world/1.md' });
  act(dir, 'ag0', 'read', { path: 'world/2.md' });
  assert.equal(bellyOf(dir, 'ag0').used, 300);
  const f = act(dir, 'ag0', 'forget', { what: 'oldest' });
  assert.equal(f.ok, true);
  assert.deepEqual(f.data.forgot, ['world/1.md']);
  assert.equal(f.data.freed, 100);
  assert.equal(bellyOf(dir, 'ag0').used, 200);
  const fr = rows(dir).filter((x) => x.action === 'forget').pop();
  assert.equal(fr.freed, 100);
});

test('forget 指定路径 / all，未知路径报错并列出装着的', () => {
  const dir = fresh();
  setBellyCap(dir, 'ag0', 2000);
  pen(dir, 'world/1.md', 'a'.repeat(100));
  pen(dir, 'world/2.md', 'b'.repeat(200));
  act(dir, 'ag0', 'read', { path: 'world/1.md' });
  act(dir, 'ag0', 'read', { path: 'world/2.md' });
  const one = act(dir, 'ag0', 'forget', { what: 'world/2.md' });
  assert.deepEqual(one.data.forgot, ['world/2.md']);
  assert.equal(bellyOf(dir, 'ag0').used, 100);
  assert.throws(() => act(dir, 'ag0', 'forget', { what: 'world/不存在.md' }), /脑子里没有/);
  const all = act(dir, 'ag0', 'forget', { what: 'all' });
  assert.equal(all.data.freed, 100);
  assert.equal(bellyOf(dir, 'ag0').used, 0);
});

test('读账本不占地方（世界的簿记不是产物）', () => {
  const dir = fresh();
  setBellyCap(dir, 'ag0', 100);
  pen(dir, 'world/1.md', 'a'.repeat(90));
  act(dir, 'ag0', 'read', { path: 'world/1.md' });
  const before = bellyOf(dir, 'ag0').used;
  const r = act(dir, 'ag0', 'read', { path: 'ledger/history.log' });
  assert.equal(r.ok, true);
  assert.equal(bellyOf(dir, 'ag0').used, before, '读账本不该吃预算');
});

test('buy memory 扩容并扣 credits', () => {
  const dir = fresh();
  setBellyCap(dir, 'ag0', 1000);
  const v = path.join(worldRoot(dir), 'agents', 'ag0', 'vital.json');
  const j = JSON.parse(fs.readFileSync(v, 'utf8'));
  j.credits = 10;
  fs.writeFileSync(v, JSON.stringify(j), 'utf8');
  const r = act(dir, 'ag0', 'buy', { what: 'memory' });
  assert.equal(r.ok, true);
  assert.equal(r.data.cap, 2000);
  assert.equal(r.data.paid, 3, 'memory 起价 3，比 life 贵');
  assert.equal(bellyOf(dir, 'ag0').cap, 2000);
});

test('没开胃的人 forget 明确报错，不是静默成功', () => {
  const dir = fresh();
  const r = forget(dir, 'ag0', 'oldest');
  assert.equal(r.ok, false);
  assert.match(r.reason, /没给你设上下文预算/);
  assert.throws(() => act(dir, 'ag0', 'forget', { what: 'oldest' }), /没给你设上下文预算/);
});

test('chargeBelly 直接调用：装不下返回 ok:false 不抛', () => {
  const dir = fresh();
  setBellyCap(dir, 'ag0', 50);
  const r = chargeBelly(dir, 'ag0', 'world/x.md', 60, 1);
  assert.equal(r.ok, false);
  assert.equal(r.left, 50);
  assert.match(r.reason, /forget|buy memory/);
});
