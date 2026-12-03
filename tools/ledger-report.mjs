// tools/ledger-report.mjs —— 账本报表（m05118 ③）。
//
// 为什么要有它：memory/cost.jsonl 有九千多条，之前只能一行行 grep。对外说「我们有成本账本」很容易，
// 但账本要能回答四个问题才算账本：谁在花钱、花在哪、哪条通道最慢、这账可信到什么程度。
//
// 第 4 个问题是这份报表的重点：**大部分记录的 usd 和 token 都是 0（CLI 没吐 usage）**。
// 所以它把「不可信的部分」当成一等公民报出来，而不是把 0 平均成一幅漂亮的图。
//
//   node tools/ledger-report.mjs              # 文本，最近 14 天
//   node tools/ledger-report.mjs --days 30
//   node tools/ledger-report.mjs --json
//   node tools/ledger-report.mjs --md report.md
import fs from 'node:fs';
import path from 'node:path';

export const CONTRACT = 'atwo-cost-report/1';
export const COST_REL = 'memory/cost.jsonl';

/**
 * 读账本。坏行不抛错、不静默吞掉 —— 计数后放进 bad，让「账本有多少行坏了」也可核对。
 * @param {string} cwd
 * @returns {{path:string, rows:object[], bad:number}}
 */
export function readCost(cwd = process.cwd()) {
  const p = path.join(cwd, COST_REL);
  if (!fs.existsSync(p)) return { path: p, rows: [], bad: 0 };
  const lines = fs.readFileSync(p, 'utf8').split(String.fromCharCode(10));
  const rows = [];
  let bad = 0;
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    try { rows.push(JSON.parse(t)); } catch { bad += 1; }
  }
  return { path: p, rows, bad };
}

const msOf = (r) => {
  const a = Date.parse(r.startedAt || '');
  const b = Date.parse(r.endedAt || '');
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? b - a : 0;
};
const dayOf = (r) => String(r.startedAt || '').slice(0, 10) || 'unknown';

/**
 * 聚合。只做算术，不下结论 —— 结论（比如「trae 慢」）由调用方看数说话。
 * @param {object[]} rows
 * @param {{days?:number, now?:number}} [opts]
 */
export function summarizeCost(rows, opts = {}) {
  const days = Math.max(1, Number(opts.days) || 14);
  const now = Number(opts.now) || Date.now();
  const since = now - days * 86400000;
  const inWindow = rows.filter((r) => {
    const t = Date.parse(r.startedAt || '');
    return Number.isFinite(t) ? t >= since : true;
  });

  const bucket = () => ({ calls: 0, ms: 0, usd: 0, tokensIn: 0, tokensOut: 0, untracked: 0, maxMs: 0 });
  const add = (b, r) => {
    b.calls += Number(r.calls) || 1;
    const ms = msOf(r);
    b.ms += ms;
    if (ms > b.maxMs) b.maxMs = ms;
    b.usd += Number(r.usd) || 0;
    b.tokensIn += Number(r.tokensIn) || 0;
    b.tokensOut += Number(r.tokensOut) || 0;
    if (!Number(r.usd) && !Number(r.tokensIn) && !Number(r.tokensOut)) b.untracked += 1;
    return b;
  };

  const byLane = {};
  const byKind = {};
  const byDay = {};
  const byModel = {};
  for (const r of inWindow) {
    const lane = String(r.lane || 'unknown');
    byLane[lane] = add(byLane[lane] || bucket(), r);
    const kind = String(r.kind || 'unknown');
    byKind[kind] = add(byKind[kind] || bucket(), r);
    const day = dayOf(r);
    byDay[day] = add(byDay[day] || bucket(), r);
    const model = String(r.model || 'n/a');
    byModel[model] = add(byModel[model] || bucket(), r);
  }

  const flat = (obj, key) => Object.entries(obj)
    .map(([k, v]) => ({ [key]: k, ...v, avgMs: v.calls ? Math.round(v.ms / v.calls) : 0 }))
    .sort((a, b) => b.calls - a.calls);

  const total = inWindow.reduce((b, r) => add(b, r), bucket());
  const untrackedShare = total.calls ? total.untracked / total.calls : 0;
  const sourceUnknown = inWindow.filter((r) => !r.source || r.source === 'unknown').length;
  const zeroDuration = inWindow.filter((r) => msOf(r) === 0).length;
  const zeroDurationShare = inWindow.length ? zeroDuration / inWindow.length : 0;

  return {
    contract: CONTRACT,
    windowDays: days,
    rows: inWindow.length,
    rowsAll: rows.length,
    total: { ...total, avgMs: total.calls ? Math.round(total.ms / total.calls) : 0 },
    byLane: flat(byLane, 'lane'),
    byKind: flat(byKind, 'kind'),
    byModel: flat(byModel, 'model'),
    byDay: Object.entries(byDay)
      .map(([day, v]) => ({ day, ...v, avgMs: v.calls ? Math.round(v.ms / v.calls) : 0 }))
      .sort((a, b) => a.day.localeCompare(b.day)),
    honesty: {
      untrackedShare,
      untrackedRows: total.untracked,
      sourceUnknown,
      zeroDuration,
      zeroDurationShare,
      note: untrackedShare > 0.5
        ? '过半数记录没采到 usd/token —— 这份账能证明「调了多少次、哪条通道慢」，不能证明「花了多少钱」'
        : zeroDurationShare > 0.2
          ? 'usd/token 大体采到了，但 ' + (zeroDurationShare * 100).toFixed(0) + '% 的记录耗时是 0（起止同一毫秒）—— 平均耗时那一列被这些零耗时拉低了，看单条最慢更可靠'
          : 'usd/token 与耗时都大体采到了，这份账可以直接看',
    },
  };
}

/**
 * 文本报表。刻意把「不可信」放在最前面：一张只有好数字的报表比没有报表更危险。
 * @param {ReturnType<typeof summarizeCost>} r
 */
export function formatReport(r) {
  const L = [];
  const pct = (x) => (x * 100).toFixed(0) + '%';
  L.push('账本报表 · 最近 ' + r.windowDays + ' 天 · ' + r.rows + ' 条（全本 ' + r.rowsAll + ' 条）');
  L.push('');
  L.push('先说这份账的可信度：');
  L.push('  · 没采到 usd/token 的记录 ' + r.honesty.untrackedRows + '/' + r.total.calls + '（' + pct(r.honesty.untrackedShare) + '）');
  L.push('  · source 为 unknown 的 ' + r.honesty.sourceUnknown + ' 条 · 零耗时记录 ' + r.honesty.zeroDuration + ' 条');
  L.push('  · ' + r.honesty.note);
  L.push('');
  L.push('按通道（调用次数排序）：');
  const w = (s, n) => String(s).padEnd(n).slice(0, n);
  const laneWidth = Math.max(12, ...r.byLane.map((x) => String(x.lane).length + 1));
  for (const x of r.byLane) {
    L.push('  ' + w(x.lane, laneWidth) + w(x.calls + ' 次', 9) + w('均 ' + x.avgMs + 'ms', 12) + w('最慢 ' + x.maxMs + 'ms', 14) + (x.usd ? '$' + x.usd.toFixed(4) : ''));
  }
  L.push('');
  L.push('按动作：');
  for (const x of r.byKind.slice(0, 10)) L.push('  ' + w(x.kind, 16) + w(x.calls + ' 次', 9) + '均 ' + x.avgMs + 'ms');
  L.push('');
  L.push('按天：');
  for (const d of r.byDay.slice(-7)) L.push('  ' + d.day + '  ' + w(d.calls + ' 次', 9) + '均 ' + d.avgMs + 'ms');
  return L.join(String.fromCharCode(10));
}

function main(argv) {
  const has = (f) => argv.includes(f);
  const val = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : null; };
  const cwd = path.resolve(val('--dir') || process.cwd());
  const led = readCost(cwd);
  const r = summarizeCost(led.rows, { days: Number(val('--days')) || 14 });
  if (led.bad) r.badLines = led.bad;
  if (has('--json')) { process.stdout.write(JSON.stringify(r, null, 2) + String.fromCharCode(10)); return 0; }
  const text = formatReport(r);
  const md = val('--md');
  if (md) {
    fs.writeFileSync(path.resolve(cwd, md), '# ' + text + String.fromCharCode(10), 'utf8');
    console.log('已写入 ' + md);
  }
  console.log(text);
  return 0;
}

if (process.argv[1] && /ledger-report\.mjs$/.test(process.argv[1])) process.exit(main(process.argv.slice(2)));
