// 授权书的 IO 层 —— 唯一碰盘的地方。
// 授权书本身是 authority/grants.json（可 diff、可 review、可进版本库）。

import fs from 'fs';
import path from 'path';
import * as G from './grants.mjs';

export const GRANTS_CONTRACT = G.GRANTS_CONTRACT;
export const formatGrants = G.formatGrants;
export const toAskInput = G.toAskInput;
export const defaultGrants = G.defaultGrants;
export const resolve = G.resolve;

export function grantsPath(cwd) {
  const p = process.env.ATWO_GRANTS_PATH;
  return p ? path.resolve(p) : path.join(cwd, 'authority', 'grants.json');
}

export function readGrants(cwd) {
  const p = grantsPath(cwd);
  if (!fs.existsSync(p)) return { grants: null, path: p, signed: false };
  try {
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (j.contract !== G.GRANTS_CONTRACT) return { grants: null, path: p, signed: false, bad: '契约不符：' + j.contract };
    return { grants: j, path: p, signed: true };
  } catch (e) {
    return { grants: null, path: p, signed: false, bad: '读不出来：' + e.message };
  }
}

export function writeGrants(cwd, g) {
  const p = grantsPath(cwd);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(g, null, 2) + String.fromCharCode(10), 'utf8');
  return p;
}

// 今天（本地 +8）已经花了多少 —— 从成本账算，不另开一本账。
export function spentToday(cwd, nowIso) {
  const p = path.join(cwd, 'memory', 'cost.jsonl');
  if (!fs.existsSync(p)) return { usd: 0, calls: 0 };
  const now = nowIso ? new Date(nowIso) : new Date();
  const day = new Date(now.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  let usd = 0;
  let calls = 0;
  for (const line of fs.readFileSync(p, 'utf8').split(String.fromCharCode(10))) {
    if (!line.trim()) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    if (!r || !r.startedAt) continue;
    const d = new Date(Date.parse(r.startedAt) + 8 * 3600 * 1000).toISOString().slice(0, 10);
    if (d !== day) continue;
    usd += Number(r.usd) || 0;
    calls += 1;
  }
  return { usd, calls };
}

export function check(cwd, ctx, o) {
  const r = readGrants(cwd);
  const now = (o && o.now) || new Date().toISOString();
  const spent = spentToday(cwd, now);
  const v = G.resolve({ ...ctx, costToday: ctx && Number.isFinite(ctx.costToday) ? ctx.costToday : spent.usd }, r.grants);
  return { ...v, spent: spent.usd, calls: spent.calls, signed: r.signed, path: r.path, bad: r.bad || '' };
}

// 只有人能给授权。by 必须显式写 human，否则这里就拒。
export function set(cwd, lane, patch, o) {
  const by = String((o && o.by) || '');
  if (by !== 'human') {
    return { ok: false, reason: '「改授权」是人的事 —— 传 --by human 才认，AI 不能给自己发授权' };
  }
  const r = readGrants(cwd);
  const g = r.grants || G.defaultGrants();
  g.owner = String((o && o.owner) || g.owner || 'YG');
  g.version = Number(g.version || 1) + 1;
  g.grants = g.grants || {};
  if (lane === '*' || lane === 'defaults') {
    g.defaults = { ...(g.defaults || {}), ...patch };
  } else {
    g.grants[lane] = { ...(g.grants[lane] || {}), ...patch };
  }
  writeGrants(cwd, g);
  return { ok: true, path: grantsPath(cwd), version: g.version, lane, patch };
}
