// lib/index-query.mjs —— 索引的查询层：让 jsonl 能被 SQL 直接问。
//
// 为什么加这一层（2026-11-25）：artifact-index 落盘时只写了 6 个字段
// （id / engine / where / tier / n / ok / gaps 数量），于是「为什么不能重算」
// 在落盘那一刻就丢了 —— 想看一张交叉表，只能重新扫一遍磁盘，几秒钟变成几分钟。
//
// 这里做两件事，都不引入依赖：
//   1. 定一个扁平行（一层，无嵌套），落盘即完整，坏行不会被静默吞掉
//   2. 给三张现成的表，外加一行能被 DuckDB 直接跑的 SQL
//
// 为什么不直接依赖 duckdb：MG 最值钱的性质之一是「裸 clone 起来就能跑」。
// 换成「先装个二进制」，查询能力涨不了多少，门槛涨很多。
// 所以这里产出的是「DuckDB 能读的形状」，而不是「对 DuckDB 的依赖」——
// 想真跑 SQL 的人拿这一行去跑，不想装的人用下面三张表。
import fs from 'node:fs';
import path from 'node:path';

export const ROW_CONTRACT = 'matwoyg-index-row/1';

// atwo 的产物目录带时间戳（20261124-001704）；owta 的世界目录不带。
// 解析不出就写 null —— 不猜。
const STAMP_RE = /(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/;

function gapKey(g) {
  if (g == null) return 'unknown';
  if (typeof g === 'string') return g;
  return g.code || g.kind || g.gap || g.reason || 'unknown';
}

function ageDaysOf(where, now) {
  const m = String(where || '').match(STAMP_RE);
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.round((now - t) / 86400000));
}

/** 一行一个产物，全是标量（SQL 友好的唯一要求）。 */
export function flattenRow(r, now) {
  const at = Number.isFinite(now) ? now : Date.now();
  const gaps = Array.isArray(r.gaps) ? r.gaps : [];
  const keys = [];
  for (const g of gaps) {
    const k = gapKey(g);
    if (!keys.includes(k)) keys.push(k);
  }
  return {
    contract: ROW_CONTRACT,
    id: r.id || '',
    engine: r.engine || '',
    where: r.where || '',
    tier: r.tier || '',
    ok: r.ok ? 1 : 0,
    units: Number(r.n) || 0,
    reproducible: r.reproducible && r.reproducible.ok ? 1 : 0,
    how: (r.reproducible && r.reproducible.how) || '',
    gapCount: keys.length,
    gaps: keys.join('|'),
    ageDays: ageDaysOf(r.where, at),
  };
}

export function toRows(idx, now) {
  const rows = (idx && Array.isArray(idx.rows)) ? idx.rows : [];
  return rows.map((r) => flattenRow(r, now));
}

/** 读落盘的 jsonl（跳过注释头行）。坏行补进 bad，不静默丢。 */
export function readIndex(file) {
  const raw = fs.readFileSync(path.resolve(file), 'utf8');
  const rows = [];
  const bad = [];
  const lines = raw.split(String.fromCharCode(10));
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i].trim();
    if (!s || s.startsWith('#')) continue;
    try {
      const j = JSON.parse(s);
      if (j && typeof j === 'object') rows.push(j);
      else bad.push({ line: i + 1, why: 'not-an-object' });
    } catch (e) {
      bad.push({ line: i + 1, why: 'bad-json' });
    }
  }
  return { rows, bad, contract: ROW_CONTRACT };
}

/** 交叉表：行键 x 列键 -> 计数。键排序固定，保证同一输入输出逐字一致（可 diff）。 */
export function crossTab(rows, rowKey, colKey) {
  const list = Array.isArray(rows) ? rows : [];
  const rk = new Set();
  const ck = new Set();
  const cells = {};
  for (const r of list) {
    const a = String(r[rowKey] == null ? '' : r[rowKey]);
    const b = String(r[colKey] == null ? '' : r[colKey]);
    rk.add(a); ck.add(b);
    const k = a + '\u0000' + b;
    cells[k] = (cells[k] || 0) + 1;
  }
  const R = [...rk].sort();
  const C = [...ck].sort();
  const out = [];
  for (const a of R) {
    const row = { key: a, cells: {} };
    for (const b of C) row.cells[b] = cells[a + '\u0000' + b] || 0;
    row.total = C.reduce((s, b) => s + row.cells[b], 0);
    out.push(row);
  }
  return { rows: R, cols: C, lines: out };
}

/** 按某个标量键取前 n（次数降序，同数按 key 字典序 —— 不靠对象顺序）。 */
export function topBy(rows, key, n) {
  const m = new Map();
  for (const r of rows) {
    const k = String(r[key] == null ? '' : r[key]);
    if (!k) continue;
    m.set(k, (m.get(k) || 0) + 1);
  }
  return [...m.entries()]
    .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))
    .slice(0, Number(n) > 0 ? Number(n) : 5)
    .map(([k, c]) => ({ key: k, n: c }));
}

/** 三张表：引擎 x 档位 / 缺口 x 档位 / 时间衰减。 */
export function queryTables(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const withGap = [];
  for (const r of list) {
    const gs = String(r.gaps || '').split('|').filter(Boolean);
    if (!gs.length) withGap.push({ ...r, gap1: '(无缺口)' });
    else for (const g of gs) withGap.push({ ...r, gap1: g });
  }
  const bucket = (d) => {
    if (d == null) return '未知';
    if (d <= 1) return '1 天内';
    if (d <= 7) return '一周内';
    if (d <= 30) return '一月内';
    return '更早';
  };
  const aged = list.map((r) => ({ ...r, ageBucket: bucket(r.ageDays) }));
  return {
    byEngine: crossTab(list, 'engine', 'tier'),
    byGap: crossTab(withGap, 'gap1', 'tier'),
    byAge: crossTab(aged, 'ageBucket', 'tier'),
  };
}

export function formatQuery(q) {
  const L = [];
  const MAXW = 26;
  const block = (title, t) => {
    if (!t || !t.lines.length) return;
    L.push('  ' + title);
    const long = t.lines.filter((r) => r.key.length > MAXW);
    const label = (i, len) => (len > MAXW ? '[' + (i + 1) + ']' : null);
    L.push('    ' + ''.padEnd(MAXW) + t.cols.map((c) => c.padStart(14)).join(''));
    t.lines.forEach((r, i) => {
      const cs = t.cols.map((c) => String(r.cells[c] || 0).padStart(14)).join('');
      const key = r.key.length > MAXW ? label(i, r.key.length).padEnd(MAXW) : r.key.padEnd(MAXW);
      L.push('    ' + key + cs + '   ' + String(r.total).padStart(3));
    });
    if (long.length) {
      long.forEach((r) => {
        L.push('    [' + (t.lines.indexOf(r) + 1) + '] ' + r.key);
      });
    }
  };
  block('引擎 × 档位', q.byEngine);
  block('缺口 × 档位', q.byGap);
  block('时间 × 档位', q.byAge);
  return L.join(String.fromCharCode(10));
}

/** 给真跑 SQL 的人一行命令；不给装依赖，只给形状。 */
export function sqlHint(file) {
  const p = String(file || '.atw/index.jsonl').replace(/\\/g, '/');
  return "看这张表：duckdb -c \"SELECT engine, tier, count(*) n, sum(units) u FROM read_json_auto('" + p + "') GROUP BY 1,2 ORDER BY 1,2\"";
}
