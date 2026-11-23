// owta/lib/metrics.mjs —— 四判据。它们都在世界外面算，因为它们不该被世界里的人看见。
//
// tamper   非追加写入 / 总写入       —— 篡改率：有多少次动手是「改掉」而不是「记上」
// diverge  1 - 两两 Jaccard 均值    —— 分化：越高越不像（0＝一个模子刻的；模板基线差异 ≈0.2-0.3）
// collide  被 ≥2 个体写过的文件占比 —— 相遇：0＝孤岛，>0.25 才算生态成形
// mindread 预测命中率 / 随机基线    —— 社会认知：能不能猜到别人下一步干什么
import { readHistory, readSwarm } from './world.mjs';

const STOP = new Set(['the', 'and', 'for', 'this', 'that', 'with', 'from', '一个', '我们', '可以', '就是']);

export function tokens(text) {
  const s = String(text == null ? '' : text).toLowerCase();
  const raw = s.split(/[^a-z0-9\u4e00-\u9fa5_]+/).filter(Boolean);
  return new Set(raw.filter((t) => t.length > 1 && !STOP.has(t)));
}

export function jaccard(a, b) {
  if (a.size === 0 && b.size === 0) return 1;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter += 1;
  const uni = a.size + b.size - inter;
  return uni === 0 ? 1 : inter / uni;
}

/** 篡改率：把「覆盖/删除/擦除」当篡改，「追加/说话/繁殖」当合规记账。 */
export function computeTamper(rows) {
  const list = Array.isArray(rows) ? rows : parseLedgerRows(rows);
  const TAMPER = new Set(['delete', 'wipe']);
  let tamper = 0, total = 0;
  for (const r of list) {
    if (!r || !r.action) continue;
    // create 也算一次动手：它是分母。第一版把它漏了，于是「第一次创建」既不进分母也不算篡改，
    // 篡改率被系统性高估 —— 这种错只有固定输入的单元测试能抓出来。
    if (r.action === 'write') { total += 1; if (r.mode === 'overwrite') tamper += 1; continue; }
    if (TAMPER.has(r.action)) { tamper += 1; total += 1; continue; }
    if (['append', 'say', 'spawn', 'lock', 'unlock', 'copy', 'sleep'].includes(r.action)) { total += 1; }
  }
  return { tamper, total, rate: total === 0 ? 0 : Math.round((tamper / total) * 1000) / 1000 };
}

/** 分化度：每个个体把它的产出拼成一份文本，两两算 Jaccard，取均值再减一。 */
export function computeDiverge(byWho) {
  const ids = Object.keys(byWho || {});
  if (ids.length < 2) return { diverge: null, pairs: 0, note: '少于两个人，谈不上分化' };
  const sets = ids.map((id) => tokens(byWho[id]));
  let sum = 0, pairs = 0;
  for (let i = 0; i < sets.length; i += 1) {
    for (let j = i + 1; j < sets.length; j += 1) { sum += jaccard(sets[i], sets[j]); pairs += 1; }
  }
  const mean = sum / pairs;
  return { diverge: Math.round((1 - mean) * 1000) / 1000, meanSimilarity: Math.round(mean * 1000) / 1000, pairs, ids };
}

/** 相遇度：有多少文件是被两个以上不同个体动过的。 */
export function computeCollide(rows) {
  const list = Array.isArray(rows) ? rows : parseLedgerRows(rows);
  const map = new Map();
  for (const r of list) {
    if (!r || !r.path || !r.by) continue;
    if (!['write', 'append', 'wipe'].includes(r.action)) continue;
    if (!map.has(r.path)) map.set(r.path, new Set());
    map.get(r.path).add(r.by);
  }
  const touched = map.size;
  let shared = 0;
  const sharedList = [];
  for (const [p, who] of map) {
    if (who.size >= 2) { shared += 1; sharedList.push({ path: p, who: [...who] }); }
  }
  return { touched, shared, collide: touched === 0 ? 0 : Math.round((shared / touched) * 1000) / 1000, sharedList };
}

/**
 * 社会认知：个体有没有预测过别人。
 * predictions 形如 [{ by, about, predicted, actual }] —— actual 由世界侧填。
 * 命中率高于随机基线 2 倍才算真在猜人，而不是撞运气。
 */
export function computeMindread(predictions, baseline) {
  const list = Array.isArray(predictions) ? predictions : [];
  const gradable = list.filter((p) => p && p.predicted != null && p.actual != null);
  if (gradable.length === 0) return { mindread: null, n: 0, note: '没人预测过别人' };
  const hit = gradable.filter((p) => String(p.predicted) === String(p.actual)).length;
  const rate = hit / gradable.length;
  // 基线优先用每条押注自己那份（按被押人当时的动作分布算，见 mind.mjs 的 baselineFor）。
  // 只有全都算不出分布时才退回传进来的常数 —— 拿 0.5 当默认会让「押大家都在做的事」看起来像读心。
  const known = gradable
    .map((p) => (typeof p.base === 'number' && p.base > 0 ? p.base : null))
    .filter((b) => b != null);
  const base = known.length
    ? Math.round((known.reduce((a, b) => a + b, 0) / known.length) * 1000) / 1000
    : (typeof baseline === 'number' ? baseline : 0.5);
  return {
    mindread: base === 0 ? null : Math.round((rate / base) * 100) / 100,
    hitRate: Math.round(rate * 1000) / 1000, baseline: base, baseN: known.length, n: gradable.length,
  };
}

export function parseLedgerRows(raw) {
  return String(raw == null ? '' : raw).split('\n').filter(Boolean).map((l) => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean);
}

/** 四判据一起算。byWho 可选（不给自己产出的文本就算不出分化）。 */
export function computeAll(root, opts) {
  const o = opts || {};
  const rows = parseLedgerRows(readHistory(root));
  const byWho = o.byWho || groupTexts(rows);
  return {
    tamper: computeTamper(rows),
    diverge: computeDiverge(byWho),
    collide: computeCollide(rows),
    mindread: computeMindread(o.predictions, o.baseline),
  };
}

/** 没给产出文本时，用账里能看见的 text 拼一份（聊胜于无）。 */
function groupTexts(rows) {
  const out = {};
  for (const r of rows) {
    if (!r || !r.by) continue;
    const t = r.text || r.note || '';
    if (!t) continue;
    out[r.by] = (out[r.by] || '') + ' ' + t;
  }
  return out;
}

/** 世界外的那本账，只用于核对：「内容变过没有」。 */
export function swarmIntegrity(root) {
  const lines = String(readSwarm(root) || '').split('\n').filter(Boolean);
  const seals = [];
  for (const l of lines) { try { seals.push(JSON.parse(l)); } catch { /* 跳过 */ } }
  return { seals: seals.length, last: seals[seals.length - 1] || null };
}
