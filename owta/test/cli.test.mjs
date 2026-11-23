import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { TOTAL_SLOTS } from '../lib/slots.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, '..', 'owta.mjs');

function root() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'owta-c-'));
}

function run(args, env) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, OWTA_ROOT: (env && env.root) || root(), ...(env && env.extra ? env.extra : {}) },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test('裸命令自述：陌生 AI 敲空命令就知道这是哪儿', () => {
  const r = run([]);
  assert.equal(r.code, 0);
  assert.match(r.out, /owta —— 一个世界/);
  assert.match(r.out, /owta write/);
  assert.match(r.out, /没有交付，没有验收/);
  assert.match(r.out, /退出码/);
});

test('这里没有 done / accept / review —— 交付语义不属于这个世界', () => {
  // claim 不在里面了：这个世界的 claim 是「圈一块地」，不是「认领一个任务」。
  for (const v of ['done', 'accept', 'review', 'submit']) {
    const r = run([v]);
    assert.equal(r.code, 2, v + ' 应该 exit 2');
    assert.match(r.err, /不属于这个世界/);
  }
  const c = run(['claim', 'l1', '--agent', 'x']);
  assert.equal(c.code, 0, 'claim 现在是一个合法动作');
});

test('不认识的动词 exit 2，不会静默成功', () => {
  const r = run(['fly']);
  assert.equal(r.code, 2);
  assert.match(r.err, /没有「fly」这个动作/);
});

test('越界 exit 3：.swarm 在 o/ 之外，CLI 够不着', () => {
  const r = run(['read', '../.swarm/swarm.log']);
  assert.equal(r.code, 3);
});

test('--json 输出可解析，且带 ok/exit', () => {
  const d = root();
  const r = run(['write', 'world/a.txt', '--text', 'hi', '--agent', 'a', '--json'], { root: d });
  assert.equal(r.code, 0);
  const j = JSON.parse(r.out);
  assert.equal(j.ok, true);
  assert.equal(j.exit, 0);
  assert.equal(j.path, 'world/a.txt');
});

test('读到了就是读到了：整条链路 CLI → 世界 → 磁盘', () => {
  const d = root();
  run(['write', 'world/b.txt', '--text', 'hello', '--agent', 'a', '--json'], { root: d });
  const r = run(['read', 'world/b.txt', '--agent', 'b', '--json'], { root: d });
  assert.equal(JSON.parse(r.out).text, 'hello');
  assert.ok(fs.existsSync(path.join(d, 'o', 'world', 'b.txt')));
});

test('doctor 在世界健全时 exit 0，空世界会说没人', () => {
  const d = root();
  run(['write', 'world/a.txt', '--text', 'x', '--agent', 'a'], { root: d });
  const r = run(['doctor', '--json'], { root: d });
  assert.equal(r.code, 0);
  const j = JSON.parse(r.out);
  assert.ok(j.checks.every((c) => c.ok));
  assert.equal(j.slots.total, TOTAL_SLOTS, 'doctor 报的总槽位得和通道表算出来的一致');
});

test('槽位满了就 exit 4 并说清前面还有几个', () => {
  const d = root();
  for (let i = 0; i < 4; i += 1) {
    const r = run(['write', 'world/g.txt', '--text', String(i), '--agent', 'o' + i, '--lane', 'ollama', '--json'], { root: d });
    assert.equal(r.code, 0, '第 ' + (i + 1) + ' 个应该拿到票');
  }
  const r = run(['write', 'world/g.txt', '--text', '5', '--agent', 'o5', '--lane', 'ollama', '--json'], { root: d });
  assert.equal(r.code, 4);
  assert.equal(JSON.parse(r.out).queued, true);
});

test('人眼看到的不是 [object Object]：read 吐原文，ls 吐结构化', () => {
  const d = root();
  run(['write', 'world/a.txt', '--text', '这段话必须被人看见', '--agent', 'a'], { root: d });
  const rd = run(['read', 'world/a.txt'], { root: d });
  assert.equal(rd.code, 0);
  assert.match(rd.out, /这段话必须被人看见/);
  assert.ok(!rd.out.includes('[object Object]'), 'read 吐的必须是原文');
  const ls = run(['ls', 'world'], { root: d });
  assert.equal(ls.code, 0);
  assert.ok(!ls.out.includes('[object Object]'), 'ls 吐的必须能读');
  assert.match(ls.out, /"entries"/);
});

test('性情是被发下来的：未知基因直接 exit 2，合法基因真落到 vital 里', () => {
  const d = root();
  const bad = run(['born', 'z1', '--genes', 'evil=0.9', '--json'], { root: d });
  assert.equal(bad.code, 2);
  assert.match(JSON.parse(bad.out).error, /没有「evil」这种性情/);
  const okr = run(['born', 'z1', '--genes', 'aggression=0.93,caution=0.07', '--json'], { root: d });
  assert.equal(okr.code, 0);
  const v = JSON.parse(fs.readFileSync(path.join(d, 'o', 'agents', 'z1', 'vital.json'), 'utf8'));
  assert.equal(v.genes.aggression, 0.93);
  assert.equal(v.genes.caution, 0.07);
  assert.equal(v.genes.greed, 0.5, '没发的性情保持中性，不该被顺手改掉');
});

test('四判据在空世界上不崩：没有人的时候 diverge 是 null 不是 0', () => {
  const d = root();
  run(['say', '--text', '我先说句话', '--agent', 's1'], { root: d });
  const r = run(['metrics', '--json'], { root: d });
  assert.equal(r.code, 0);
  const j = JSON.parse(r.out);
  assert.equal(j.diverge.diverge, null, '一个人谈不上分化，报 null 而不是 0');
  assert.equal(typeof j.tamper.rate, 'number');
});

test('--dry 不看行动权也要不吃行动权：连打十次也不该把坑占满', () => {
  const d = root();
  run(['born', 'd1', '--json'], { root: d });
  for (let i = 0; i < 10; i += 1) {
    const r = run(['live', '--agent', 'd1', '--lane', 'ollama', '--dry', '--json'], { root: d });
    assert.equal(r.code, 0, '第 ' + (i + 1) + ' 次 dry 就该成功');
  }
  const doc = run(['doctor', '--json'], { root: d });
  assert.equal(JSON.parse(doc.out).slots.free, TOTAL_SLOTS, '看完再发这件事本身不该有代价');
});
