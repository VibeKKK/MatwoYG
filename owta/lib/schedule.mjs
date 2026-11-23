// owta/lib/schedule.mjs
// 事件调度器 + 沉淀期 + 腐烂计时。
//
// 为什么需要这一层：在 2026-11-20 之前，owta 里每一件事都是当场结算的 ——
// 写下去的立刻可读、满一格立刻烂。于是「我这轮做还是下轮做」不是策略问题，
// 世界的因果链只有一步。三步以上的因果链需要「N 轮之后」这个能力，
// 而这个能力必须有一个地方记着：这就是这里。
//
// 两条硬约束：
// 1. 开关默认关闭（settle<=0 / grace<=0 时本模块的所有函数都是空操作，
//    不读也不写任何文件），保证关掉之后世界行为与 11-20 逐字节一致。
// 2. tickSchedule 必须幂等：同一条事件结算两次结果一样（靠 done 折叠）。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const SCHEDULE_CONTRACT = 'owta-schedule/1';
export const SETTLE_DEFAULT = 2;   // 写下的东西对别人过 2 轮才可见
export const ROT_GRACE_DEFAULT = 3; // 地力耗尽后还能读 3 轮才烂
export const PEEK_CHARS = 80;      // 未沉淀时别人只能看到开头这么多字符

function worldDir(root) { return path.join(root, 'o', 'world'); }
export function sealPath(root) { return path.join(worldDir(root), '.sealed.json'); }
export function pendingPath(root) { return path.join(worldDir(root), 'pending.jsonl'); }

function ensureDir(d) { fs.mkdirSync(d, { recursive: true }); }
function readJson(f) {
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; }
}

// ── 沉淀 ───────────────────────────────────────────────────
export function readSeals(root) {
  const j = readJson(sealPath(root));
  return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
}

function writeSeals(root, obj) {
  ensureDir(worldDir(root));
  fs.writeFileSync(sealPath(root), JSON.stringify(obj, null, 2), 'utf8');
}

/**
 * 登记一次写入。settle<=0 时直接返回 null，不落任何文件（开关关闭语义）。
 * 同一条路径被覆盖写时，以最后一次写的轮次为准重新起算 —— 因为别人看到的
 * 是最后那一版，不是更早那一版。
 */
export function sealWrite(root, rel, by, round, settle) {
  const n = Number(settle) || 0;
  if (n <= 0) return null;
  const seals = readSeals(root);
  const at = Number(round) || 0;
  seals[String(rel)] = { by: String(by), at, visibleAt: at + n };
  writeSeals(root, seals);
  return seals[String(rel)];
}

export function sealOf(root, rel) { return readSeals(root)[String(rel)] || null; }

/**
 * 我自己写下的、还没到齐的东西。
 * 只有作者本人该看到这份清单 —— 列出别人未到齐的东西等于泄露「他正在写什么」，
 * 而沉淀期的全部意义就是「还没传出去」。
 */
export function mySeals(root, by, round) {
  const seals = readSeals(root);
  const r = Number(round) || 0;
  const out = [];
  for (const rel of Object.keys(seals)) {
    const s = seals[rel];
    if (!s || String(s.by) !== String(by)) continue;
    const need = Number(s.visibleAt) - r;
    if (need > 0) out.push({ rel: String(rel), need, visibleAt: Number(s.visibleAt) });
  }
  out.sort((a, b) => a.need - b.need || String(a.rel).localeCompare(String(b.rel)));
  return out;
}

/**
 * 某个读者在当前轮次能看到全文吗。
 * 没登记过的路径（老文件、非 write 产生的文件）一律可见 —— 记忆只在需要时启用。
 */
export function visibility(seal, readerId, round) {
  if (!seal) return { visible: true, why: 'noseal' };
  if (String(seal.by) === String(readerId)) return { visible: true, why: 'author' };
  const r = Number(round) || 0;
  const v = Number(seal.visibleAt) || 0;
  if (r >= v) return { visible: true, why: 'settled' };
  return { visible: false, why: 'settling', need: v - r };
}

export function peekText(text) {
  const s = String(text == null ? '' : text);
  return s.length <= PEEK_CHARS ? s : s.slice(0, PEEK_CHARS);
}

export function sealedNotice(need) {
  return '\n\n[还没传出去：这份东西刚写下不久，还要 ' + Number(need) + ' 轮才看得清全文。上面是开头 ' + PEEK_CHARS + ' 个字符。]';
}

// ── 调度 ───────────────────────────────────────────────────
export function appendPending(root, ev) {
  ensureDir(worldDir(root));
  const row = {
    id: String(ev.id || ('p' + crypto.randomBytes(4).toString('hex'))),
    at: Number(ev.at) || 0,
    kind: String(ev.kind || 'noop'),
    payload: ev.payload == null ? null : ev.payload,
    done: false,
    addedAt: Date.now(),
  };
  fs.appendFileSync(pendingPath(root), JSON.stringify(row) + '\n', 'utf8');
  return row;
}

export function readPending(root) {
  let raw = '';
  try { raw = fs.readFileSync(pendingPath(root), 'utf8'); } catch { return []; }
  const rows = [];
  for (const line of raw.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      const j = JSON.parse(t);
      if (j && j.id) rows.push(j);
    } catch { /* 坏行不影响整体：账本是追加写的，崩在半行是可能的 */ }
  }
  return rows;
}

/** 同一 id 的多行折叠成一条：后出现的 done 覆盖前面。 */
export function pendingState(root) {
  const map = new Map();
  for (const r of readPending(root)) {
    const cur = map.get(r.id);
    if (!cur) { map.set(r.id, Object.assign({}, r)); continue; }
    if (r.done) { cur.done = true; cur.doneAt = r.doneAt || r.addedAt || null; }
  }
  return Array.from(map.values());
}

/** 到期的、还没结算的事件，按 at 升序、id 字典序排好（稳定顺序是幂等的前提）。 */
export function dueEvents(root, round) {
  const r = Number(round) || 0;
  return pendingState(root)
    .filter((e) => !e.done && Number(e.at) <= r)
    .sort((a, b) => (Number(a.at) - Number(b.at)) || String(a.id).localeCompare(String(b.id)));
}

/**
 * 结算所有到期事件。handlers 是 { kind: fn(payload, ev) -> {ok, note} }。
 * 没有 handler 的 kind 视为已处理（不阻塞队列）；handler 抛错则记 ok:false
 * 并且**不标 done**，下一轮还会再来一次 —— 失败要留着重试，但不会悄悄吞掉。
 */
export function tickSchedule(root, round, handlers) {
  const due = dueEvents(root, round);
  const out = [];
  for (const ev of due) {
    const h = handlers ? handlers[ev.kind] : null;
    let ok = true;
    let note = null;
    if (typeof h === 'function') {
      try {
        const r = h(ev.payload, ev);
        if (r && r.ok === false) { ok = false; note = r.note || null; }
      } catch (e) {
        ok = false;
        note = String((e && e.message) || e);
      }
    }
    if (ok && handlers) {
      fs.appendFileSync(pendingPath(root), JSON.stringify({ id: ev.id, done: true, doneAt: Date.now() }) + '\n', 'utf8');
    }
    out.push({ id: ev.id, kind: ev.kind, ok, note });
  }
  return out;
}

// ── 开关与 handler 注册 ─────────────────────────────────────
// 默认全关：OWTA_SETTLE / OWTA_ROT_GRACE 都不设时，本模块除了读配置什么也不做，
// 世界行为与 11-20 逐字节一致（S8 判据）。
let _settle = Number(process.env.OWTA_SETTLE) || 0;
let _rotGrace = Number(process.env.OWTA_ROT_GRACE) || 0;
const _handlers = new Map();

export function configureSchedule(o) {
  const opt = o || {};
  if (opt.settle != null) _settle = Math.max(0, Number(opt.settle) || 0);
  if (opt.rotGrace != null) _rotGrace = Math.max(0, Number(opt.rotGrace) || 0);
  return { settle: _settle, rotGrace: _rotGrace };
}

export function settleRounds() { return _settle; }
export function rotGrace() { return _rotGrace; }

/** 注册一种到期事件的处理器。后注册的覆盖先注册的（便于测试替换）。 */
export function registerHandler(kind, fn) { _handlers.set(String(kind), fn); }
export function handlers() { return Object.fromEntries(_handlers); }
export function clearHandlers() { _handlers.clear(); }

export function formatPending(rows) {
  if (!rows || !rows.length) return '没有等着发生的事。';
  const lines = ['等着发生的事：'];
  for (const r of rows) {
    lines.push('  · 第 ' + r.at + ' 轮  ' + r.kind + (r.payload && r.payload.rel ? '  ' + r.payload.rel : '') + (r.done ? '  [已结算]' : ''));
  }
  return lines.join('\n');
}
