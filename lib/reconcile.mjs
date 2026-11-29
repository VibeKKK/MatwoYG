/**
 * 三本账对账：`memory/cost.jsonl`（花了多少）、`memory/log.jsonl`（干了什么）、
 * `.atw/ground/witness.jsonl` 或 `memory/verified.jsonl`（真的成了什么）。
 *
 * 为什么需要它：三本账各自都自洽，但对不上号时没人发现 ——
 * 成本账 2595 行、日志 1836 行、真值 1 行，看着都正常，实际是三种不同的计数口径。
 * 对账不猜、不修、不补：只把「这一行在另一本账里找不到对应」逐条指出来。
 */

export const RECONCILE_CONTRACT = 'atwo-reconcile/1';

const str = (v) => (typeof v === 'string' ? v.trim() : '');
const keyOf = (row, names) => {
  for (const n of names) {
    const v = str(row && row[n]);
    if (v) return v;
  }
  return '';
};

/** 一行在账本里的三个身份。缺哪个就返回空串，缺失本身也是信息。 */
export function keysOf(row, side) {
  const r = row && typeof row === 'object' ? row : {};
  const laneCallId = side === 'cost'
    ? keyOf(r, ['id', 'laneCallId'])
    : keyOf(r, ['id', 'laneCallId', 'callId']);
  // 证词链的行长这样：{seq, prev, at, by, t, v:{key, task, unit, cases, total, judge, artifact, lane, pin}}。
  // 身份嵌在 v 里 —— 只看顶层会把 26 条真值全判成「没有 taskId」（2026-11-28 实测踩到）。
  const v = r.v && typeof r.v === 'object' ? r.v : {};
  // 调用方多数走 keysOf(row, '')（统计与去重那条路径），所以不能只认 side === 'verified'：
  // 只要这一行确实带 v（证词链的形状），就把身份从 v 里取。
  const nested = (side === 'verified' || (!side && r.v)) ? v : {};
  return {
    runId: keyOf(r, ['runId', 'run', 'batchId']) || keyOf(nested, ['runId']),
    taskId: keyOf(r, ['taskId', 'task', 'jobId']) || keyOf(nested, ['taskId', 'task', 'key']),
    laneCallId: laneCallId || keyOf(nested, ['callId', 'laneCallId']),
  };
}

function indexBy(rows, field) {
  const m = new Map();
  rows.forEach((row, i) => {
    const k = keysOf(row, '').taskId && field === 'taskId' ? keysOf(row, '').taskId : keysOf(row, '')[field];
    if (!k) return;
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(i);
  });
  return m;
}

function diffKeys(aRows, bRows, field, sideA, sideB, { sample = 8 } = {}) {
  const ia = indexBy(aRows, field);
  const ib = indexBy(bRows, field);
  const onlyA = [];
  const onlyB = [];
  for (const k of ia.keys()) if (!ib.has(k)) onlyA.push(k);
  for (const k of ib.keys()) if (!ia.has(k)) onlyB.push(k);
  return {
    field,
    a: sideA, b: sideB,
    aCount: ia.size, bCount: ib.size,
    shared: [...ia.keys()].filter((k) => ib.has(k)).length,
    onlyA: onlyA.slice(0, sample),
    onlyB: onlyB.slice(0, sample),
    onlyATotal: onlyA.length,
    onlyBTotal: onlyB.length,
  };
}

/**
 * @param {{cost?:object[],log?:object[],verified?:object[],sample?:number}} input
 */
export function reconcile(input = {}) {
  const cost = Array.isArray(input.cost) ? input.cost.filter(Boolean) : [];
  const log = Array.isArray(input.log) ? input.log.filter(Boolean) : [];
  const verified = Array.isArray(input.verified) ? input.verified.filter(Boolean) : [];
  const sample = Number(input.sample) > 0 ? Number(input.sample) : 8;

  const byTask = diffKeys(cost, log, 'taskId', 'cost', 'log', { sample });
  const byRun = diffKeys(cost, log, 'runId', 'cost', 'log', { sample });
  const truthVsCost = diffKeys(verified, cost, 'taskId', 'verified', 'cost', { sample });

  // 日志里记了失败、成本账里连一行都没有的调用：失败没有被计价，就不会进任何均值。
  const costTaskIds = indexBy(cost, 'taskId');
  const uncounted = log
    .map((row, i) => ({ row, i }))
    .filter(({ row }) => row && row.ok === false)
    .filter(({ row }) => {
      const t = keysOf(row, 'log').taskId;
      return !t || !costTaskIds.has(t);
    })
    .slice(0, sample)
    .map(({ row }) => ({ time: str(row.time), agent: str(row.agent || row.lane), kind: str(row.kind), taskId: keysOf(row, 'log').taskId }));

  const verdict = (byTask.onlyATotal || byTask.onlyBTotal || byRun.onlyATotal || byRun.onlyBTotal) ? 'mismatch' : 'ok';
  const noId = (rows) => rows.filter((r) => !keysOf(r, '').taskId).length;

  return {
    contract: RECONCILE_CONTRACT,
    stats: {
      cost: { rows: cost.length, tasks: byTask.aCount, runs: byRun.aCount, noTaskId: noId(cost) },
      log: { rows: log.length, tasks: byTask.bCount, runs: byRun.bCount, noTaskId: noId(log) },
      verified: { rows: verified.length, tasks: truthVsCost.aCount, noTaskId: noId(verified) },
    },
    checks: { byTask, byRun, truthVsCost },
    uncountedFailures: { total: uncounted.length, sample: uncounted },
    verdict,
  };
}

export function formatReconcile(r) {
  const x = r && typeof r === 'object' ? r : {};
  const L = [];
  L.push('三本账对账（' + (x.contract || RECONCILE_CONTRACT) + '）');
  L.push('');
  const s = x.stats || {};
  L.push('  cost.jsonl       ' + String(s.cost?.rows ?? 0).padStart(6) + ' 行 · ' + String(s.cost?.tasks ?? 0).padStart(5) + ' 个 taskId · ' + String(s.cost?.runs ?? 0).padStart(5) + ' 个 runId');
  L.push('  log.jsonl        ' + String(s.log?.rows ?? 0).padStart(6) + ' 行 · ' + String(s.log?.tasks ?? 0).padStart(5) + ' 个 taskId · ' + String(s.log?.runs ?? 0).padStart(5) + ' 个 runId');
  L.push('  verified/witness ' + String(s.verified?.rows ?? 0).padStart(6) + ' 行 · ' + String(s.verified?.tasks ?? 0).padStart(5) + ' 个 taskId');
  const noIdBits = [];
  if (s.log?.noTaskId) noIdBits.push('log 有 ' + s.log.noTaskId + ' 行天生没有 taskId（历史行：agent 各写各的，没带批次身份）');
  if (s.cost?.noTaskId) noIdBits.push('cost 有 ' + s.cost.noTaskId + ' 行没有 taskId');
  if (noIdBits.length) L.push('  ' + noIdBits.join('；'));
  L.push('');
  for (const [label, c] of [['taskId', x.checks?.byTask], ['runId', x.checks?.byRun]]) {
    if (!c) continue;
    L.push('  按 ' + label + '：共用 ' + (c.shared ?? 0) + ' · 只在 cost 里 ' + (c.onlyATotal ?? 0) + ' · 只在 log 里 ' + (c.onlyBTotal ?? 0));
    if ((c.onlyATotal ?? 0) && c.onlyA.length) L.push('    只在 cost：' + c.onlyA.slice(0, 4).join(' · ') + (c.onlyATotal > 4 ? ' …' : ''));
    if ((c.onlyBTotal ?? 0) && c.onlyB.length) L.push('    只在 log ：' + c.onlyB.slice(0, 4).join(' · ') + (c.onlyBTotal > 4 ? ' …' : ''));
  }
  const tv = x.checks?.truthVsCost;
  if (tv) {
    L.push('  按 taskId（真值 vs 成本）：真值里有 ' + (tv.aCount ?? 0) + ' 个 · 成本账认得 ' + (tv.shared ?? 0) + ' 个' + ((tv.onlyATotal ?? 0) ? ' · ' + tv.onlyATotal + ' 个只在真值里' : ''));
  }
  if (x.uncountedFailures && x.uncountedFailures.total) {
    L.push('');
    L.push('  有 ' + x.uncountedFailures.total + ' 次失败没有成本行（失败没被计价 → 不进任何均值）：');
    for (const u of (x.uncountedFailures.sample || []).slice(0, 6)) {
      L.push('    · ' + (u.time || '-') + '  ' + (u.agent || '?') + '  ' + (u.kind || '?') + (u.taskId ? '  ' + u.taskId : '（无 taskId）'));
    }
  }
  L.push('');
  L.push('  结论：' + (x.verdict === 'ok' ? '三本账键对得上' : '存在对不上的键（不是错误，是口径差异，需要人定哪一本为准）'));
  return L.join('\n');
}
