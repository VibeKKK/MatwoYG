// 证词链：只追加的 sha256 链 —— 记「谁在什么时候说过什么，事后改不动」。
//
// 为什么要 atwo 侧自己一条：owta 的 lib/ground.mjs 是同构的东西，但它的根是「世界目录」，
// 而整个 owta/ 不进 git（.gitignore 第 109–110 行）。atwo 需要一条跟着仓库走、
// 谁 clone 都能自己验一遍的链。两条链设计上刻意保持同构，方便以后并轨。
//
// 纪律：
// 1) 只追加。没有 update，没有 delete —— 改主意就再写一条，历史留着。
// 2) 每条带 prev 指向上一条的 sig，verify 从 genesis 重算，断一环就报断在哪。
// 3) by 必须写清是谁：human 与 ai 的区别是这条链全部价值所在（人给真值，AI 只能给候选）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const WITNESS_CONTRACT = 'atwo-witness/1';
export const GENESIS = 'genesis';
export const WHO = { human: 'human', ai: 'ai', external: 'external' };

export function chainPath(root) {
  return path.join(root, '.ground', 'witness.jsonl');
}

function sigOf(e) {
  const body = [e.seq, e.prev, e.at, e.by == null ? '' : e.by, e.t, JSON.stringify(e.v == null ? null : e.v)].join('|');
  return crypto.createHash('sha256').update(body).digest('hex').slice(0, 32);
}

export function readChain(root) {
  const p = chainPath(root);
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8').split(String.fromCharCode(10)).filter(Boolean).map((l) => {
    try { return JSON.parse(l); } catch { return { broken: true, raw: l }; }
  });
}

export function head(root) {
  const rows = readChain(root);
  const last = rows[rows.length - 1];
  return last ? { seq: Number(last.seq) || 0, sig: last.sig || GENESIS } : { seq: 0, sig: GENESIS };
}

export function append(root, ev) {
  const h = head(root);
  const e = {
    seq: h.seq + 1,
    prev: h.sig,
    at: new Date().toISOString(),
    by: ev.by == null ? null : String(ev.by),
    t: String(ev.t || 'note'),
    v: ev.v === undefined ? null : ev.v,
  };
  e.sig = sigOf(e);
  fs.mkdirSync(path.dirname(chainPath(root)), { recursive: true });
  fs.appendFileSync(chainPath(root), JSON.stringify(e) + String.fromCharCode(10), 'utf8');
  return e;
}

// 从 genesis 重算一遍。返回 { ok, count, brokenAt, head }。
export function verify(root) {
  const rows = readChain(root);
  let prev = GENESIS;
  for (let i = 0; i < rows.length; i++) {
    const e = rows[i];
    if (e.broken) return { ok: false, count: i, brokenAt: i + 1, why: '这一行不是合法 JSON', head: head(root) };
    if (e.prev !== prev) return { ok: false, count: i, brokenAt: i + 1, why: 'prev 断链（应是 ' + prev.slice(0, 8) + '，写的是 ' + String(e.prev).slice(0, 8) + '）', head: head(root) };
    if (sigOf(e) !== e.sig) return { ok: false, count: i, brokenAt: i + 1, why: '内容被改过（sig 对不上）', head: head(root) };
    prev = e.sig;
  }
  return { ok: true, count: rows.length, brokenAt: null, head: head(root) };
}

// 按 key（v.key）取最新一条 —— 真值会被后来的覆盖，但历史都在链上。
export function latest(root, key) {
  const rows = readChain(root).filter((r) => !r.broken && r.v && r.v.key === key);
  return rows.length ? rows[rows.length - 1] : null;
}

export function byWho(root) {
  const out = {};
  for (const r of readChain(root)) {
    if (r.broken) continue;
    const k = r.by || '（没署名）';
    out[k] = (out[k] || 0) + 1;
  }
  return out;
}

export function formatChain(rows, limit = 8) {
  if (!rows.length) return '证词链是空的 —— 还没有人（或 AI）说过一件可被记账的事。';
  const tail = rows.slice(-limit);
  const out = ['证词链 ' + rows.length + ' 条（显示最近 ' + tail.length + ' 条）：'];
  for (const r of tail) {
    const v = r.v && typeof r.v === 'object' ? JSON.stringify(r.v).slice(0, 90) : String(r.v);
    out.push('  #' + r.seq + ' ' + (r.by || '?') + ' · ' + r.t + ' · ' + v);
  }
  return out.join(String.fromCharCode(10));
}

export function formatVerify(r) {
  if (r.ok) return '✓ 证词链完好：' + r.count + ' 条，head ' + String(r.head.sig).slice(0, 8);
  return '✗ 证词链在第 ' + r.brokenAt + ' 条断掉 —— ' + r.why;
}
