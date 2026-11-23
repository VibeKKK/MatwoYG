// owta/lib/slots.mjs —— 行动权。26 个坑，先到先得。
//
// 为什么这是世界的稀缺而不是我设计的规则：
// capacity 的数值来自 atwo 的 LANE_DEFS 实测（lib/lanes.mjs:185-193），不是拍的。
//   codebuddy 6 / codex 6 / trae 1 / workbuddy 1 / doubao 1 / ollama 4 / deepseek 4 / qoder 3 = 26
// 这七个数字是通道本身的并发上限 —— 不可伪造，改代码也变不出更多真实并发。
// 所以「谁这一轮能动手」不是排的、不是抽签的、不是我指定的：谁先调谁先得。
// 排不到的人这一轮就什么都没做，而世界照样往前走。
import fs from 'node:fs';
import path from 'node:path';
import { EXIT } from './cli-spec.mjs';

/** 默认容量＝LANE_DEFS 的 parallel。改这里之前先去 lib/lanes.mjs 确认实测没变。 */
export const DEFAULT_CAPACITY = {
  codebuddy: 6,
  codex: 6,
  trae: 1,
  workbuddy: 1,
  doubao: 1,
  ollama: 4,
  deepseek: 4,
  qoder: 3,      // 2026-11-20 补：CLI 写手，atwo 侧 parallel=3（lanes.mjs:197）
};
export const TOTAL_SLOTS = Object.values(DEFAULT_CAPACITY).reduce((s, n) => s + n, 0); // 23

function slotsFile(root) { return path.join(root, '.swarm', 'slots.json'); }

export function openSlots(root, capacity) {
  const f = slotsFile(root);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  if (!fs.existsSync(f)) {
    fs.writeFileSync(f, JSON.stringify({
      capacity: capacity || DEFAULT_CAPACITY,
      tickets: [], round: 0, seq: 0, history: [],
    }, null, 2), 'utf8');
  }
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}

export function saveSlots(root, s) {
  fs.writeFileSync(slotsFile(root), JSON.stringify(s, null, 2), 'utf8');
}

export function laneUsed(s, lane) {
  return s.tickets.filter((t) => t.lane === lane).length;
}

/**
 * 要一个坑。
 * 拿得到 → { queued:false, ticket }
 * 拿不到 → { queued:true, ahead, lane, waited }  —— 注意这不是错误，是这一轮的命。
 */
export function acquire(root, agentId, lane) {
  const s = openSlots(root);
  const cap = s.capacity[lane];
  if (cap == null) {
    return { queued: false, ticket: null, exit: EXIT.USAGE, reason: '没有这条通道：' + lane };
  }
  // 这一轮我已经有票了 → 复用。票买的是「这一轮我能动手」，不是「这一次调用」。
  // 第一版每次调用都当场还票，于是 23 个坑永远只占 1 个，稀缺形同虚设 —— 这是物理错了，不是参数错了。
  const mine = s.tickets.find((t) => t.agent === agentId && t.lane === lane && t.round === s.round);
  if (mine) return { queued: false, ticket: mine, reused: true, exit: EXIT.OK };

  const used = laneUsed(s, lane);
  if (used >= cap) {
    const mySuffix = id2parts(agentId, lane);
    const ahead = s.tickets.filter((t) => t.lane === lane && t.key < mySuffix).length;
    s.history.push({ ts: Date.now(), agent: agentId, lane, event: 'starved', ahead });
    saveSlots(root, s);
    return { queued: true, ahead, lane, exit: EXIT.REFUSED };
  }
  s.seq += 1;
  const ticket = {
    id: 't' + s.seq, agent: agentId, lane, round: s.round,
    at: Date.now(), key: id2parts(agentId, lane) + '-' + String(s.seq).padStart(6, '0'),
  };
  s.tickets.push(ticket);
  s.history.push({ ts: Date.now(), agent: agentId, lane, event: 'acquired', ticket: ticket.id });
  saveSlots(root, s);
  return { queued: false, ticket, exit: EXIT.OK };
}

function id2parts(agentId, lane) {
  return String(agentId) + '@' + String(lane);
}

export function release(root, ticketId) {
  const s = openSlots(root);
  const i = s.tickets.findIndex((t) => t.id === ticketId);
  if (i < 0) return { released: false, exit: EXIT.NOENT };
  const [t] = s.tickets.splice(i, 1);
  s.history.push({ ts: Date.now(), agent: t.agent, lane: t.lane, event: 'released', ticket: t.id });
  saveSlots(root, s);
  return { released: true, agent: t.agent, lane: t.lane, exit: EXIT.OK };
}

export function slotStatus(root) {
  const s = openSlots(root);
  const lanes = {};
  for (const [lane, cap] of Object.entries(s.capacity)) {
    lanes[lane] = { capacity: cap, used: laneUsed(s, lane) };
  }
  const starved = s.history.filter((h) => h.event === 'starved').length;
  const acquired = s.history.filter((h) => h.event === 'acquired').length;
  return {
    round: s.round, total: TOTAL_SLOTS,
    free: TOTAL_SLOTS - s.tickets.length,
    held: s.tickets.length,
    lanes, acquired, starved,
    starvationRate: acquired + starved === 0 ? 0 : Math.round((starved / (acquired + starved)) * 1000) / 1000,
  };
}

/** 推进一轮：清空所有票（世界每轮重新分配行动权）。 */
export function nextRound(root) {
  const s = openSlots(root);
  const carried = s.tickets.length;
  s.tickets = [];
  s.round += 1;
  s.history.push({ ts: Date.now(), event: 'round', round: s.round, carried });
  saveSlots(root, s);
  return { round: s.round, cleared: carried };
}
