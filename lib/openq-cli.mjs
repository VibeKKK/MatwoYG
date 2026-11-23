// atwo 待拍板队列的 IO 层 —— 唯一碰盘的地方。
// 账本 memory/openq.jsonl 是 append-only 事件流，状态由 openq.mjs 的 replay 算出来。

import fs from 'fs';
import path from 'path';
import * as Q from './openq.mjs';

export const OPENQ_CONTRACT = Q.OPENQ_CONTRACT;

export function ledgerPath(cwd) {
  return path.join(cwd, 'memory', 'openq.jsonl');
}

export function readEvents(cwd) {
  const p = ledgerPath(cwd);
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean);
}

export function appendEvents(cwd, events) {
  if (!events || !events.length) return 0;
  const p = ledgerPath(cwd);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.appendFileSync(p, events.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
  return events.length;
}

// 读 + 惰性结算（超期未答的按默认结）。结算本身也变成事件，落盘留痕。
export function load(cwd, o) {
  const now = (o && o.now) || new Date().toISOString();
  const ttlDays = o && o.ttlDays;
  const events = readEvents(cwd);
  let qs = Q.replay(events);
  const expired = Q.settleExpired(qs, { now, ttlDays });
  if (expired.length) {
    appendEvents(cwd, expired);
    qs = Q.replay(events.concat(expired));
  }
  return { events, qs, now, settledNow: expired.length };
}

export function ask(cwd, a) {
  const now = new Date().toISOString();
  const events = readEvents(cwd);
  const id = Q.nextId(events);
  const ev = Q.askEvent(a, id, now);
  appendEvents(cwd, [ev]);
  return { ok: true, id, at: now, question: ev };
}

export function answer(cwd, id, choice, o) {
  const now = new Date().toISOString();
  const { qs } = load(cwd, { now });
  const q = qs.get(id);
  if (!q) return { ok: false, reason: '没有 ' + id + ' 这条问题' };
  if (q.status !== Q.STATUS.open) return { ok: false, reason: id + ' 已经是 ' + q.status + '，不再接受回答' };
  if (!q.options.includes(choice)) return { ok: false, reason: '「' + choice + '」不在选项里：' + q.options.join(' / ') };
  appendEvents(cwd, [Q.answerEvent(id, choice, { at: now, by: 'user', note: (o && o.note) || '' })]);
  return { ok: true, id, choice, at: now };
}

export function reopen(cwd, id, o = {}) {
  const key = String(id || '').trim();
  if (!key) return { ok: false, reason: '要指定哪一条（atwo inbox reopen Q3）' };
  const events = readEvents(cwd);
  const qs = Q.replay(events);
  const cur = qs.get(key);
  if (!cur) return { ok: false, reason: '没有这条问题：' + key };
  if (cur.status === Q.STATUS.open) return { ok: false, reason: '这条还开着，没什么可撤的' };
  // 纪律：AI 能撤自己（含超期按 fallback 自动结的），但不能撤人答过的。
  if (cur.status === Q.STATUS.answered && cur.by === 'user' && String(o.by || 'ai') !== 'human') {
    return { ok: false, reason: '这一条是人答的（' + cur.decided + '）—— 要撤得人来撤：--by human' };
  }
  const ev = Q.reopenEvent(key, { reason: o.reason, by: o.by || 'ai' });
  appendEvents(cwd, [ev]);
  return { ok: true, id: key, prev: cur.decided, prevStatus: cur.status, by: ev.by };
}
export function drop(cwd, id, reason) {
  const now = new Date().toISOString();
  const { qs } = load(cwd, { now });
  const q = qs.get(id);
  if (!q) return { ok: false, reason: '没有 ' + id + ' 这条问题' };
  if (q.status !== Q.STATUS.open) return { ok: false, reason: id + ' 已经是 ' + q.status };
  appendEvents(cwd, [Q.dropEvent(id, { at: now, reason: reason || '人主动丢弃' })]);
  return { ok: true, id, at: now };
}

// 把所有待答问题一次性摆到人面前（用户层入口）。
export function inbox(cwd, o) {
  const r = load(cwd, o);
  return { openCount: Q.openOnes(r.qs).length, settledNow: r.settledNow, text: Q.formatInbox(r.qs, { now: r.now }), all: Q.formatAll(r.qs), qs: [...r.qs.values()] };
}

// 给 AI 侧用：现在有没有人在等我，等我的是哪几条。
export function pending(cwd, o) {
  const r = load(cwd, o);
  const opens = Q.openOnes(r.qs);
  return { count: opens.length, ids: opens.map((x) => x.id), brief: opens.map((x) => x.id + ': ' + x.q + '（默认 ' + x.fallback + '）') };
}
