// owta/lib/repair.mjs —— 世界半路死掉之后的自愈。
//
// 为什么必须有这个：世界的三本账（地力 / 票 / credits）都是「先写文件，再记账」。
// 进程在两步之间被杀死，文件就已经改了而账没记 —— 这不是异常，这是常态。
// 一个世界如果只能在「每次都被优雅关闭」的前提下正确，它就不是一个世界，是一个演示。
//
// 修复原则（三条，都不是可选项）：
//   1. 只修「能被外部事实证明」的东西：文件字节数是事实，.used 是副本 —— 以事实为准。
//   2. 每一次修复都要留痕，写进 history（by: 'repair'）。悄悄改账比账错了更坏。
//   3. dry 模式必须能看清「会改什么」，因为修复是要人按下按钮才发生的动作。
import fs from 'node:fs';
import path from 'node:path';
import { worldRoot, LAND_LIMITS, appendHistory } from './world.mjs';

const SLOTS = LAND_LIMITS.slots;
const CAPACITY = LAND_LIMITS.capacity;

function p(...a) { return path.join(...a); }
function landDir(root, slot) { return p(worldRoot(root), 'land', slot); }
function usedFile(root, slot) { return p(landDir(root, slot), '.used'); }
function ownerFile(root, slot) { return p(landDir(root, slot), '.owner'); }
function slotsFile(root) { return p(root, '.swarm', 'slots.json'); }
function agentsDir(root) { return p(worldRoot(root), 'agents'); }

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function listAgents(root) {
  try { return fs.readdirSync(agentsDir(root)).filter((n) => {
    try { return fs.statSync(p(agentsDir(root), n)).isDirectory(); } catch { return false; }
  }); } catch { return []; }
}

// 真的占用了多少字节：遍历这块地下的所有普通文件，跳过 .used 自己。
function realUsage(root, slot) {
  const dir = landDir(root, slot);
  let n = 0;
  const walk = (d) => {
    let names = [];
    try { names = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of names) {
      const abs = p(d, e.name);
      if (e.isDirectory()) { walk(abs); continue; }
      if (path.basename(abs) === '.used') continue;
      try { n += fs.statSync(abs).size; } catch { /* 读不到就不算，别猜 */ }
    }
  };
  walk(dir);
  return n;
}

export function repairWorld(root, opts) {
  const o = opts || {};
  const dry = !!o.dry;
  const fixed = [];
  const skipped = [];
  const note = (what, before, after, why) => fixed.push({ what, before, after, why });

  // 1) 地力副本与实际字节数不符：以文件系统为事实，改 .used。
  for (let i = 1; i <= SLOTS; i += 1) {
    const slot = 'l' + i;
    const dir = landDir(root, slot);
    if (!fs.existsSync(dir)) { skipped.push({ what: 'land-' + slot, why: '这块地还没建' }); continue; }
    const real = realUsage(root, slot);
    let told = 0;
    try { told = Number(fs.readFileSync(usedFile(root, slot), 'utf8')) || 0; } catch { told = -1; }
    if (real === told) continue;
    // 只往「更坏」的方向修：真实字节比账上多，说明有人写了没记账。
    // 真实字节比账上少（有人删了文件但没退账），也要修 —— 否则那块地永远长不出东西。
    note('land-' + slot + '-used', told, real, real > told ? '有写入没记账' : '有删除没退账');
    if (!dry) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(usedFile(root, slot), String(real), 'utf8');
    }
  }

  // 2) 票：上一轮没清的票。票买的是「这一轮」，轮次不对就是废票。
  const s = readJson(slotsFile(root), null);
  if (!s || !Array.isArray(s.tickets)) {
    skipped.push({ what: 'swarm-slots', why: '还没有票本（世界没跑过）' });
  } else {
    const stale = s.tickets.filter((t) => Number(t.round) !== Number(s.round));
    if (stale.length) {
      note('swarm-stale-tickets', stale.length, 0, '上一轮留下的票，这一轮不该还有效');
      if (!dry) {
        s.tickets = s.tickets.filter((t) => Number(t.round) === Number(s.round));
        fs.writeFileSync(slotsFile(root), JSON.stringify(s, null, 2), 'utf8');
      }
    }
  }

  // 3) 地主已经不在人世（或者根本没有这个人）：地回公池。
  const alive = new Set(listAgents(root));
  for (let i = 1; i <= SLOTS; i += 1) {
    const slot = 'l' + i;
    let owner = null;
    try { owner = fs.readFileSync(ownerFile(root, slot), 'utf8').trim() || null; } catch { owner = null; }
    if (!owner) continue;
    if (alive.has(owner)) continue;
    note('land-' + slot + '-owner', owner, null, '这个人在世界里已经不存在了（被删或从没建过）');
    if (!dry) {
      try { fs.unlinkSync(ownerFile(root, slot)); } catch { /* 已经不在了 */ }
    }
  }

  // 4) 修完把这次修复记进账 —— 悄悄改账是这一条存在的理由。
  if (!dry && fixed.length) {
    try { appendHistory(root, 'repair', { action: 'repair', fixed }); } catch { /* 记账失败不该让修复本身白做 */ }
  }

  return { ok: true, dry, fixed, skipped, changed: fixed.length };
}



export function formatRepair(r) {
  const L = String.fromCharCode(10);
  const head = r.dry ? '=== 世界自愈（只看不改） ===' : '=== 世界自愈 ===';
  if (!r.changed) return head + L + '没有需要修的东西。';
  const rows = r.fixed.map((f) => '  修 ' + f.what + '：' + f.before + ' → ' + f.after + '（' + f.why + '）');
  return [head].concat(rows).join(L);
}
