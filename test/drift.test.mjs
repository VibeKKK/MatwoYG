// test/drift.test.mjs —— 「会悄悄失效的」那一层。
// 验的不是「检查对不对」，是「它会不会误报、会不会因为脏数据崩掉」。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { probePort, lastSignin, signinDrift, pileDrift, checkDrifts, formatDrifts } from '../lib/drift.mjs';

const NL = String.fromCharCode(10);
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p + '-'));

test('probePort：在听的端口 true，没在听的 false（不抛）', async () => {
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  assert.equal(await probePort(port, 800), true);
  await new Promise((r) => srv.close(r));
  assert.equal(await probePort(port, 400), false);
});

test('lastSignin：没有文件 / 空文件 / 坏 JSON 都返回 null，不抛', () => {
  const d = tmp('drift');
  assert.equal(lastSignin(d), null);
  fs.mkdirSync(path.join(d, 'memory'), { recursive: true });
  fs.writeFileSync(path.join(d, 'memory', 'signin.jsonl'), NL);
  assert.equal(lastSignin(d), null);
  fs.writeFileSync(path.join(d, 'memory', 'signin.jsonl'), '{ 这不是 json' + NL);
  assert.equal(lastSignin(d), null);
});

test('signinDrift：没记录 → 从没签过，并给出修复动作', () => {
  const d = tmp('drift');
  const r = signinDrift(d);
  assert.equal(r.ok, false);
  assert.match(r.line, /从没签过/);
  assert.match(r.fix, /atwo signin/);
});

test('signinDrift：今天签过但有人 BLOCKED → 不 ok，且点名是谁', () => {
  const d = tmp('drift');
  fs.mkdirSync(path.join(d, 'memory'), { recursive: true });
  const today = new Date('2026-11-24T06:00:00Z');
  fs.writeFileSync(path.join(d, 'memory', 'signin.jsonl'), JSON.stringify({
    at: today.toISOString(),
    results: [
      { provider: 'trae', state: 'ALREADY', credits: 100 },
      { provider: 'workbuddy', state: 'BLOCKED' },
    ],
  }) + NL);
  const r = signinDrift(d, today);
  assert.equal(r.ok, false);
  assert.match(r.line, /1 正常 \/ 1 有问题/);
  assert.match(r.line, /workbuddy·BLOCKED/);
  assert.match(r.fix, /CDP/);
});

test('signinDrift：ALREADY 不算失败（今天全绿就是 ok）', () => {
  const d = tmp('drift');
  fs.mkdirSync(path.join(d, 'memory'), { recursive: true });
  const today = new Date('2026-11-24T06:00:00Z');
  fs.writeFileSync(path.join(d, 'memory', 'signin.jsonl'), JSON.stringify({ at: today.toISOString(), results: [{ provider: 'trae', state: 'ALREADY' }] }) + NL);
  const r = signinDrift(d, today);
  assert.equal(r.ok, true);
  assert.equal(r.fix, null);
});

test('signinDrift：昨天的签到不算今天（会报「今天还没签」）', () => {
  const d = tmp('drift');
  fs.mkdirSync(path.join(d, 'memory'), { recursive: true });
  fs.writeFileSync(path.join(d, 'memory', 'signin.jsonl'), JSON.stringify({ at: '2026-11-20T06:00:00Z', results: [{ provider: 'trae', state: 'ALREADY' }] }) + NL);
  const r = signinDrift(d, new Date('2026-11-24T06:00:00Z'));
  assert.equal(r.ok, false);
  assert.match(r.line, /今天还没签/);
});

test('pileDrift：没有 fanout 目录是 ok（还没派过活，不是病）', () => {
  const d = tmp('drift');
  const r = pileDrift(d);
  assert.equal(r.ok, true);
  assert.match(r.line, /还没派过活/);
});

test('checkDrifts：组合出签到 + 产物 + 每个端口，坏的数量对得上', async () => {
  const d = tmp('drift');
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const up = srv.address().port;
  const srv2 = net.createServer();
  await new Promise((r) => srv2.listen(0, '127.0.0.1', r));
  const down = srv2.address().port;
  await new Promise((r) => srv2.close(r));
  const r = await checkDrifts(d, { today: new Date('2026-11-24T06:00:00Z'), ports: [{ port: up, what: 'A' }, { port: down, what: 'B' }], timeoutMs: 400 });
  assert.equal(r.items.length, 4);
  // 签到没记（1）+ B 没在听（1）；A 在听、没派过活都不算坏
  assert.equal(r.bad, 2);
  await new Promise((res) => srv.close(res));
});

test('formatDrifts：坏的行带修复提示，好的行不带', async () => {
  const d = tmp('drift');
  const r = await checkDrifts(d, { ports: [], today: new Date() });
  const s = formatDrifts(r);
  assert.match(s, /会悄悄失效的/);
  assert.match(s, /atwo signin/);
});
