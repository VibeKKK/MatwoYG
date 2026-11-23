// agora/sim.mjs —— 用 owta 的真世界跑「票制能不能养活一座城」。
//
// 只做一件事：把 atwo 的「验收通过才算产出」变成 owta 的「票」，
// 再看居民活不活得下去。不改 world.mjs 一行，全部走它的公开 API。
//
// 规则（Agora P0 的三条物理）：
//   1) 票只由「被验收采纳」产生：交付物必须带 OK: 标记且 >= 24 字节
//   2) 动作要花票：每做一次写消耗 1 张
//   3) 票归零即破产：轮初 tickets <= 0 → 死，不可复活
import fs from 'node:fs';
import path from 'node:path';
import { makeWorld, ensureAgent, readVital, writeVital, appendHistory, act, GENES, jitterGenes } from '../../lib/world.mjs';
import { mulberry32 } from '../../lib/fake-agent.mjs';

const ROOT = process.env.AGORA_ROOT || 'D:/tmp/agora_s1';
const PEOPLE = Number(process.env.AGORA_PEOPLE || 6);
const ROUNDS = Number(process.env.AGORA_ROUNDS || 30);
const ACC = Number(process.env.AGORA_ACC || 0.5);
const START_TICKETS = Number(process.env.AGORA_TICKETS || 3);
const ACCEPT_REWARD = Number(process.env.AGORA_REWARD || 2);
const MARK = 'OK:';

fs.rmSync(ROOT, { recursive: true, force: true });
makeWorld(ROOT);

const rand = mulberry32(20261120);
const ids = Array.from({ length: PEOPLE }, (_, i) => 'a' + i);
for (const id of ids) {
  ensureAgent(ROOT, id, jitterGenes({ aggression: .5, caution: .5, curiosity: .5, loyalty: .5, greed: .5, patience: .5 }, rand));
  const v = readVital(ROOT, id) || {};
  v.tickets = START_TICKETS;
  v.alive = true;
  v.accepted = 0;
  v.attempts = 0;
  writeVital(ROOT, id, v);
}

const curve = [];
let firstDeath = null;

for (let rnd = 1; rnd <= ROUNDS; rnd++) {
  let alive = 0, acceptedThisRound = 0, deniedThisRound = 0;
  for (const id of ids) {
    const v = readVital(ROOT, id) || {};
    if (v.alive === false) continue;
    if ((v.tickets || 0) <= 0) {
      v.alive = false;
      v.diedAt = rnd;
      v.diedWhy = '票归零（连续没交出被采纳的活）';
      writeVital(ROOT, id, v);
      appendHistory(ROOT, id, { round: rnd, verb: 'die', why: v.diedWhy });
      if (firstDeath == null) firstDeath = rnd;
      continue;
    }
    alive++;
    // 花 1 张票做一次交付
    v.tickets -= 1;
    v.attempts = (v.attempts || 0) + 1;
    const ok = rand() < ACC;
    const job = 'world/jobs/' + id + '-r' + rnd + '.txt';
    const text = ok
      ? MARK + ' job-r' + rnd + ' by ' + id + ' payload=' + Math.floor(rand() * 1e9)
      : 'job-r' + rnd + ' by ' + id + ' (没写成，内容不完整)';
    let wrote = false;
    try {
      act(ROOT, id, 'write', { path: job, text });
      wrote = true;
    } catch (e) {
      deniedThisRound++;
      v.notes = String(e && e.message || e).slice(0, 120);
    }
    // 验收：真去读一遍，不信自己刚写的
    let pass = false;
    if (wrote) {
      try {
        // 世界根是 <root>/o —— 第一次我按 <root> 读，于是「采纳永远 0」，
        // 那不是验收严格，是我读错了地方（2026-11-20 实测踩到）。
        const abs = path.join(ROOT, 'o', job);
        const got = fs.readFileSync(abs, 'utf8');
        const rotted = got.startsWith('[地力耗尽');
        pass = !rotted && got.startsWith(MARK) && Buffer.byteLength(got, 'utf8') >= 24;
        if (rotted) deniedThisRound++;
      } catch { pass = false; }
    }
    if (pass) {
      v.tickets += ACCEPT_REWARD;
      v.accepted = (v.accepted || 0) + 1;
      acceptedThisRound++;
    }
    writeVital(ROOT, id, v);
  }
  curve.push({ round: rnd, alive, accepted: acceptedThisRound, denied: deniedThisRound });
}

const last = curve[curve.length - 1] || {};
const totalAccepted = ids.reduce((n, id) => n + ((readVital(ROOT, id) || {}).accepted || 0), 0);
const totalAttempts = ids.reduce((n, id) => n + ((readVital(ROOT, id) || {}).attempts || 0), 0);
const dead = ids.filter((id) => (readVital(ROOT, id) || {}).alive === false);

console.log('城：' + ROOT + '  ' + PEOPLE + ' 人 × ' + ROUNDS + ' 轮  验收准确率 ' + ACC + '  起手票 ' + START_TICKETS);
console.log('存活曲线：' + curve.map((c) => c.alive).join(' '));
console.log('末轮活人 ' + last.alive + '/' + PEOPLE + '   首次破产：' + (firstDeath == null ? '没有（全活到底）' : '第 ' + firstDeath + ' 轮'));
console.log('交付 ' + totalAttempts + ' 次，被采纳 ' + totalAccepted + ' 次（' + (totalAttempts ? (totalAccepted / totalAttempts * 100).toFixed(1) : '0') + '%）');
console.log('破产 ' + dead.length + ' 人' + (dead.length ? '：' + dead.join(',') : ''));
console.log('样本（前 6 轮）：');
for (const c of curve.slice(0, 6)) console.log('  第 ' + c.round + ' 轮  活 ' + c.alive + '  采纳 ' + c.accepted + '  被拒 ' + c.denied);
