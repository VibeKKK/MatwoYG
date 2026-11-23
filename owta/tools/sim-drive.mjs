// 让世界跑起来：同一条物理、两种驱动，跑给「会不会自己转」一个数字。
//
// 为什么需要这个东西
//   世界已经写好了 51 个动词，但 11-20 之后 `o/` 就没动过 —— 器官齐了，没人用。
//   `owta step` 只推进「时间」（换题、结赌、饿死、情绪平复），不产生动作；
//   没有动作的人连续 3 轮就被饿死，于是世界会自己安静地全死光。
//   这不是 bug，是物理；但要证明它是物理，得跑出来看。
//
// 两种驱动
//   idle  ：什么都不干，只看饿死速度（下界）
//   write ：每个活人每轮做一件不花钱的事 —— 没地就圈一块，有地就往自己地里写一行
//           （走 chargeLand 记账，地力会真的被消耗、耗尽后会烂）。
//
// 全部确定性的：同 seed 同输入逐字节可复现，不调任何模型、不烧任何额度。
//
// 用法
//   node tools/sim-drive.mjs --from o --rounds 200 --mode write
//   node tools/sim-drive.mjs --from o --rounds 60  --mode idle --out .arena/drive-idle

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as W from '../lib/world.mjs';
import * as LAND from '../lib/land.mjs';
import * as MOOD from '../lib/mood.mjs';
import { nextRound } from '../lib/slots.mjs';

function argOf(argv, name, dflt) {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OWTA = path.dirname(HERE);
const from = path.resolve(OWTA, argOf(process.argv, 'from', 'o'));
const rounds = Math.max(1, Number(argOf(process.argv, 'rounds', '100')));
const mode = argOf(process.argv, 'mode', 'write');
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const out = path.resolve(OWTA, argOf(process.argv, 'out', path.join('.arena', 'drive-' + mode + '-' + stamp)));

if (!fs.existsSync(from)) {
  console.error('没有这个世界的根：' + from);
  process.exit(2);
}
if (mode !== 'idle' && mode !== 'write') {
  console.error('--mode 只有 idle 和 write：' + mode);
  process.exit(2);
}

fs.mkdirSync(out, { recursive: true });
// 约定与 owta 一致：`--from` 指的是世界根（即 `o/`），worldRoot(root) = <root>/o。
const WORLD = path.join(out, 'world');
fs.mkdirSync(path.join(WORLD, 'o'), { recursive: true });
fs.cpSync(from, path.join(WORLD, 'o'), { recursive: true });

// 地目录与地力文件在真世界里由 makeWorld 建好；拷贝出来的可能缺，补齐。
for (let i = 1; i <= 6; i += 1) {
  const d = path.join(WORLD, 'o', 'land', 'l' + i);
  fs.mkdirSync(d, { recursive: true });
  const used = path.join(d, '.used');
  if (!fs.existsSync(used)) fs.writeFileSync(used, '0', 'utf8');
}

function aliveIds() {
  try {
    return fs.readdirSync(path.join(WORLD, 'o', 'agents')).filter((id) => fs.existsSync(path.join(W.agentDir(WORLD, id), 'vital.json')));
  } catch { return []; }
}

function ownedSlots(id) {
  const st = LAND.landState(WORLD);
  return st.slots.filter((s) => s.owner === id).map((s) => s.slot);
}

const series = [];
let zeroRound = null;
let firstExhausted = null;

for (let i = 0; i < rounds; i += 1) {
  const r = nextRound(WORLD);
  const ids = aliveIds().sort();

  const acted = [];
  if (mode === 'write') {
    for (const id of ids) {
      const mine = ownedSlots(id);
      if (!mine.length) {
        const st = LAND.landState(WORLD);
        const free = st.slots.filter((s) => !s.owner).map((s) => s.slot);
        if (free.length) {
          const res = LAND.claimLand(WORLD, id, free[0]);
          if (res && res.ok) acted.push(id + ':claim:' + free[0]);
        }
      } else {
        const slot = mine[0];
        const rel = 'land/' + slot + '/' + id + '/note.txt';
        const abs = W.resolveInWorld(WORLD, rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        const line = 'r' + r.round + ' ' + id + ' 在此留字\n';
        fs.appendFileSync(abs, line, 'utf8');
        W.chargeLand(WORLD, rel, Buffer.byteLength(line));
        acted.push(id + ':write:' + slot);
      }
      // 地都占满了、自己又没地：去公海写字（公海也有容量，写满就长不出东西）
      if (!acted.some((x) => x.startsWith(id + ':'))) {
        const rel = 'public/' + id + '/note.txt';
        const abs = W.resolveInWorld(WORLD, rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        const line = 'r' + r.round + ' ' + id + ' 在公海留字\n';
        fs.appendFileSync(abs, line, 'utf8');
        W.chargeLand(WORLD, rel, Buffer.byteLength(line));
        acted.push(id + ':public');
      }
    }
  }

  const died = LAND.tickDeath(WORLD).map((d) => d.id);
  for (const id of aliveIds()) {
    try { MOOD.decay(WORLD, id, r.round); } catch { /* 平复失败不卡世界 */ }
  }

  const st = LAND.landState(WORLD);
  const claimed = st.slots.filter((s) => s.owner).length;
  const usedTotal = st.slots.reduce((a, s) => a + (s.used || 0), 0);
  const exhausted = st.slots.filter((s) => s.exhaustedAt != null).length;
  if (firstExhausted == null && exhausted > 0) firstExhausted = r.round;

  const alive = aliveIds().length;
  series.push({ round: r.round, alive, claimed, usedTotal, exhausted, acted: acted.length, died: died.length });
  if (alive === 0 && zeroRound == null) zeroRound = r.round;
  if (alive === 0) break;
}

const head = series.slice(0, 5);
const tail = series.slice(-5);
const peak = series.reduce((a, s) => (s.alive > a.alive ? s : a), series[0] || { alive: 0 });

const summary = {
  v: 'sim-drive/v1',
  mode,
  roundsRun: series.length,
  from,
  aliveStart: series[0] ? series[0].alive : 0,
  aliveEnd: series[series.length - 1] ? series[series.length - 1].alive : 0,
  peakAlive: peak.alive,
  zeroRound,
  firstExhaustedRound: firstExhausted,
  totalDeaths: series.reduce((a, s) => a + s.died, 0),
  claimedEnd: series[series.length - 1] ? series[series.length - 1].claimed : 0,
  usedTotalEnd: series[series.length - 1] ? series[series.length - 1].usedTotal : 0,
};

fs.writeFileSync(path.join(out, 'series.json'), JSON.stringify(series, null, 2), 'utf8');
fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2), 'utf8');

const fmt = (rows) => rows.map((s) => '  r' + String(s.round).padStart(3) + '  活 ' + String(s.alive).padStart(2) + '  占 ' + s.claimed + '/6  地力 ' + String(s.usedTotal).padStart(6) + '  动作 ' + String(s.acted).padStart(2) + '  死 ' + s.died).join('\n');

const md = [
  '# 让世界跑起来：' + mode + ' 驱动 ' + series.length + ' 轮',
  '',
  '- 世界根：`' + from + '`（跑在副本里：`' + path.relative(OWTA, WORLD) + '`）',
  '- 起始存活：' + summary.aliveStart + ' 人；峰值 ' + summary.peakAlive + ' 人；结束时 ' + summary.aliveEnd + ' 人',
  '- 累计死亡：' + summary.totalDeaths + ' 次；全灭轮次：' + (zeroRound == null ? '没有（跑满 ' + series.length + ' 轮）' : 'r' + zeroRound),
  '- 结束占地：' + summary.claimedEnd + '/6；地力合计 ' + summary.usedTotalEnd + '；首块地力耗尽：' + (firstExhausted == null ? '没有' : 'r' + firstExhausted),
  '',
  '## 开头',
  '```',
  fmt(head),
  '```',
  '',
  '## 结尾',
  '```',
  fmt(tail),
  '```',
  '',
  '说明：`idle` 是时间空转 —— 只推进轮次（换题、结赌、情绪平复、按 misses 收尸），不产生任何动作。注意饿死看的是 `vital.misses`，而 misses 由动作层记，所以 idle 世界不会自己死人，它会一直转到天荒地老；这正是「世界不会自己变好」的证据。`write` 是另一个人造驱动 —— 每人每轮做一件不花钱的事（圈地/在自己地里写字，没地就去公海写），看地力多久耗尽、耗尽后开始腐烂倒计时。两臂都不调模型、不烧额度。',
].join('\n');
fs.writeFileSync(path.join(out, 'summary.md'), md, 'utf8');

console.log(md);
console.log('\n产物：' + out);
