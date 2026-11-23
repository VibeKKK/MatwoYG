// 心是状态，不是标签。
//
// 六个基因在 vital.json 里是不动的 —— 那是性格，出生时定的基线。
// 这里记的是同一个人「此刻」处在什么情绪里：被抢了地会暴躁，饿过会贪，
// 身边没人会淡。情绪每轮向基线回落一点（平复），一有事情被撞偏（冲击）。
//
// 为什么非要分开：只有一组数字的时候，模型每次看到「你 aggression 0.9」，
// 会把它当身份，一直扮演莽夫。分开之后它看到的是
// 「你 aggression 0.9（基线 0.6，刚才地被人抢了）」—— 那才是情绪。
import fs from "node:fs";
import path from "node:path";
import { GENES } from "./world.mjs";

export const MOOD_FILE = "mood.json";
// 每轮向基线回落的比例。0.3 意味着 5 轮后只剩 17% 的偏差 ——
// 情绪不平复的世界里，第一次被抢地的人一辈子都在气头上。
export const DECAY_RATE = 0.3;
// 情绪不封顶就会饱和到 0 / 1，绝对的爱与恨不存在。
export const CLAMP_LO = 0.02;
export const CLAMP_HI = 0.98;
export const TRAIL_MAX = 24;

// 什么事件撞哪个基因、撞多少。这张表是世界的物理常数，
// 不是提示词里的建议 —— 它必然改变行为，不需要个体同意。
export const SHOCKS = {
  "land-taken": { aggression: 0.12, caution: 0.08 },
  "land-lost": { aggression: 0.1, greed: 0.1 },
  "answer-right": { caution: -0.04, patience: 0.04 },
  "answer-wrong": { caution: 0.06, patience: -0.05 },
  starving: { greed: 0.12, aggression: 0.08 },
  rotted: { aggression: 0.06, curiosity: 0.06 },
  covered: { aggression: 0.1, loyalty: -0.08 },
  alone: { loyalty: -0.05, curiosity: 0.05 },
  "child-born": { loyalty: 0.1, greed: -0.04 },
  "child-died": { loyalty: 0.06, aggression: 0.1 },
};

// 情绪只留四位小数：0.7599999999999999 这种脏数字会一路写进墓碑、提示词、编年史，
// 然后每次读它的人都要怀疑是不是哪里算错了。
const clamp = (v) => Number(Math.min(CLAMP_HI, Math.max(CLAMP_LO, Number(v))).toFixed(4));

export function moodFile(root, id) {
  return path.join(root, "o", "agents", String(id), MOOD_FILE);
}

function baseOf(root, id) {
  const vf = path.join(root, "o", "agents", String(id), "vital.json");
  if (!fs.existsSync(vf)) return null;
  try {
    const v = JSON.parse(fs.readFileSync(vf, "utf8"));
    const g = v.genes || {};
    const out = {};
    for (const k of GENES) out[k] = clamp(g[k] == null ? 0.5 : g[k]);
    return out;
  } catch {
    return null;
  }
}

// 只读。文件不存在返回 null —— 读函数不写盘，写盘是 ensureMood 的事。
export function readMood(root, id) {
  const base = baseOf(root, id);
  if (!base) return null;
  const f = moodFile(root, id);
  if (!fs.existsSync(f)) return { id: String(id), base, now: { ...base }, trail: [], updated: null };
  try {
    const m = JSON.parse(fs.readFileSync(f, "utf8"));
    const now = {};
    for (const k of GENES) now[k] = clamp(m.now && m.now[k] != null ? m.now[k] : base[k]);
    return { id: String(id), base, now, trail: Array.isArray(m.trail) ? m.trail : [], updated: m.updated || null };
  } catch {
    return { id: String(id), base, now: { ...base }, trail: [], updated: null };
  }
}

export function writeMood(root, m) {
  const f = moodFile(root, m.id);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ now: m.now, trail: m.trail.slice(-TRAIL_MAX), updated: m.updated }, null, 2), "utf8");
  return f;
}

export function ensureMood(root, id) {
  const m = readMood(root, id);
  if (!m) return null;
  if (!fs.existsSync(moodFile(root, id))) writeMood(root, m);
  return m;
}

// 一次冲击：现在的值被推一把，然后夹回合法区间。
// 返回真正发生的位移（可能因为已经贴边而是 0）——「气到极点再也气不动了」
// 这件事必须能被看见，否则世界会以为自己的事件没生效。
export function shock(root, id, kind, ctx = {}) {
  const table = SHOCKS[kind];
  if (!table) return null;
  const m = ensureMood(root, id);
  if (!m) return null;
  const applied = {};
  const before = { ...m.now };
  for (const [k, d] of Object.entries(table)) {
    if (!(k in m.now)) continue;
    m.now[k] = clamp(m.now[k] + d);
    applied[k] = Number((m.now[k] - before[k]).toFixed(4));
  }
  m.trail.push({ at: new Date().toISOString(), kind, why: ctx.why || kind, d: applied });
  m.trail = m.trail.slice(-TRAIL_MAX);
  m.updated = new Date().toISOString();
  writeMood(root, m);
  return { id: String(id), kind, applied, now: m.now, base: m.base };
}

// 一轮过去，什么都没发生也是一种发生：向基线回落。
export function decay(root, id, round) {
  const m = ensureMood(root, id);
  if (!m) return null;
  const before = { ...m.now };
  let moved = 0;
  for (const k of GENES) {
    const target = m.base[k];
    const next = m.now[k] + (target - m.now[k]) * DECAY_RATE;
    moved = Math.max(moved, Math.abs(next - m.now[k]));
    m.now[k] = clamp(next);
  }
  m.updated = new Date().toISOString();
  writeMood(root, m);
  return { id: String(id), round, before, now: m.now, base: m.base, moved: Number(moved.toFixed(4)) };
}

// 给提示词用的：基线 + 当前 + 最近三次为什么变了。
export function effectiveGenes(root, id) {
  const m = readMood(root, id);
  if (!m) return null;
  return { base: m.base, now: m.now, recent: m.trail.slice(-3) };
}

export function formatMood(m) {
  if (!m) return "（没有这个人）";
  const parts = GENES.map((k) => {
    const d = Number((m.now[k] - m.base[k]).toFixed(2));
    return k + " " + m.now[k].toFixed(2) + "（基线 " + m.base[k].toFixed(2) + (d > 0.01 ? " 比基线高 " + d : d < -0.01 ? " 比基线低 " + Math.abs(d) : "") + "）";
  });
  return parts.join(" · ");
}
