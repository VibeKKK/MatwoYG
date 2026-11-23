import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ensureLand, claimLand, landState } from '../lib/land.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OWTA = path.dirname(HERE);
// Windows 上 await import('D:/...') 会抛 ERR_UNSUPPORTED_ESM_URL_SCHEME ——
// 绝对路径必须转成 file:// URL 才被 ESM 载入器接受。这一步漏了，子进程会静默零输出，
// 而「零输出」在断言里长得像「没人赢」，很容易被误读成并发真的没被挡住。
const LAND = pathToFileURL(path.join(OWTA, 'lib', 'land.mjs')).href;

function freshWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owta-race-'));
  ensureLand(dir);
  return dir;
}

function runOne(runner, root, id) {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [runner, id], { env: { ...process.env, RACE_ROOT: root } });
    let s = '';
    c.stdout.on('data', (d) => { s += d; });
    c.stderr.on('data', (d) => { s += d; });
    c.on('close', () => resolve(s));
  });
}

test('同一个人圈两次同一块地：第二次是「又是我」，不是失败', () => {
  const root = freshWorld();
  const a = claimLand(root, 'ag0', 'l1');
  const b = claimLand(root, 'ag0', 'l1');
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(b.again, true);
});

test('别人占了就挡住，理由里要点名是谁', () => {
  const root = freshWorld();
  claimLand(root, 'ag0', 'l1');
  const r = claimLand(root, 'ag1', 'l1');
  assert.equal(r.ok, false);
  assert.match(r.reason, /ag0/);
});

test('6 个真进程同时抢同一块地：恰好 1 个赢', async () => {
  const root = freshWorld();
  const code = [
    'const m = await import(' + JSON.stringify(LAND) + ');',
    'try {',
    '  const r = m.claimLand(process.env.RACE_ROOT, process.argv[2], "l3");',
    '  process.stdout.write(JSON.stringify(r));',
    '} catch (e) {',
    '  process.stdout.write(JSON.stringify({ crash: String((e && e.message) || e) }));',
    '}',
  ].join(String.fromCharCode(10));
  const runner = path.join(root, 'runner.mjs');
  fs.writeFileSync(runner, code, 'utf8');
  // 必须异步 spawn 一起起：spawnSync 是一个跑完再起下一个，那样测的是队列，不是原子性。
  const ids = ['ag0', 'ag1', 'ag2', 'ag3', 'ag4', 'ag5'];
  const outs = await Promise.all(ids.map((id) => runOne(runner, root, id)));
  const crashes = outs.filter((o) => o.includes('crash'));
  assert.equal(crashes.length, 0, '子进程不该崩：' + JSON.stringify(crashes));
  const winners = outs.filter((o) => o.includes('"ok":true'));
  assert.equal(winners.length, 1, '只能有一个人赢，实际：' + JSON.stringify(outs));
  const owner = landState(root).slots.find((x) => x.slot === 'l3').owner;
  assert.ok(owner, '赢了的人必须真的占着地');
  assert.ok(winners[0].includes(owner), '赢家的名字要和地上的名字对得上');
});
