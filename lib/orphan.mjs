/**
 * 账本与产物的对账（2026-12-05 抓到 833 个「花了钱、没留产物」的批次后加的）。
 *
 * 为什么单独成文件：之前所有统计都默认「账本里有这一批 == 这一批真跑过」。
 * 实测 930 个批次里只有 87 个能在 .atw/fanout/ 找到产物目录，其余 833 个
 * 在 cost.jsonl 里记了 8060 行调用、43.72 美元，却连一份 FANOUT.md 都没有。
 * 于是「这批谁判的」「通过率多少」全都无法复核 —— 账本是审计，产物才是交付。
 *
 * 判定口径（刻意窄，宁少算不多算）：
 *   - 只有 kind 以 fanout 开头的批次才「应该有产物目录」；state / review / patch / mine
 *     这些动词本来就不写 .atw/fanout/，它们缺席不是孤儿。
 *   - taskId 有两种历史形态：CLI 直写 '20261205-140148'（等于目录名），
 *     内部写 'fanout-20261205140148'（紧凑无横线）—— 两种都要试，否则统计恒为 0。
 *   - 「有目录但没 VERDICT.json」单列一类：产物在、裁定没落，和彻底没产物不是一回事。
 *
 * 2026-12-05 第二版（孤儿率 87.9% 之后）：把三类「不该和交付批次混算」的账拆出去 ——
 *   - synthetic：ATWO_SYNTHETIC=1 盖过章的压测/程序化批次。11-30 一晚 355 个、3032 行，
 *     全部同一秒内的等值行，本来就没打算交付。
 *   - unattributed：taskId 不是批次号形态（'unknown' / 手写实验名），无法映射到任何目录，
 *     分类结论只能是「不知道」，不能算成孤儿。
 *   - 剩下的孤儿再按「有没有真实耗时」拆：零时长集群是循环写入，不是跑过的交付。
 */
import fs from 'node:fs';
import path from 'node:path';

const COST_FILE = path.join('memory', 'cost.jsonl');
const FANOUT_DIR = path.join('.atw', 'fanout');
const DIR_SHAPE = /^\d{8}-\d{6}(-\d+)?$/;

// taskId → 可能的目录名（按可能性排序，去重）
export function dirCandidates(taskId) {
  const s = String(taskId || '');
  const out = [];
  const push = (v) => { if (v && !out.includes(v)) out.push(v); };
  push(s);
  const a = s.match(/^fanout-(\d{8})(\d{6})$/);
  if (a) push(a[1] + '-' + a[2]);
  const b = s.match(/^(\d{8})(\d{6})$/);
  if (b) push(b[1] + '-' + b[2]);
  return out;
}

// 这个 taskId 是否可能对应一个产物目录（形态上讲得通）
export function looksLikeBatchId(taskId) {
  return dirCandidates(taskId).some((n) => DIR_SHAPE.test(n));
}

function readCost(cwd) {
  const file = path.join(cwd || '.', COST_FILE);
  if (!fs.existsSync(file)) return [];
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* 半行不算账 */ }
  }
  return out;
}

const dayOf = (iso) => {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate());
};

/**
 * 对一批账做分类。
 * @param {string} cwd 仓库根
 * @param {{sinceDays?:number, now?:number}} opts sinceDays 只看最近几天（默认不过滤）
 */
export function classifyOrphans(cwd, opts = {}) {
  const root = cwd || '.';
  const sinceDays = Number(opts.sinceDays);
  const now = Number(opts.now) || Date.now();
  const cut = Number.isFinite(sinceDays) && sinceDays > 0 ? now - sinceDays * 864e5 : null;

  const rows = readCost(root);
  const batches = new Map();
  for (const r of rows) {
    if (!r || !r.taskId) continue;
    const t = Date.parse(r.startedAt || '');
    if (cut !== null && !(Number.isNaN(t) ? false : t >= cut)) continue;
    const key = String(r.taskId);
    const b = batches.get(key) || {
      taskId: key, kinds: new Set(), lanes: new Set(), rows: 0, usd: 0, first: null,
      syntheticRows: 0, realRows: 0,
    };
    b.kinds.add(String(r.kind || ''));
    b.lanes.add(String(r.lane || ''));
    b.rows += 1;
    b.usd += Number(r.usd || 0);
    if (r.synthetic) b.syntheticRows += 1;
    if (r.startedAt !== r.endedAt) b.realRows += 1;
    const at = Number.isNaN(t) ? null : new Date(t).toISOString();
    if (at && (!b.first || at < b.first)) b.first = at;
    batches.set(key, b);
  }

  const shaped = [];
  for (const b of batches.values()) {
    const expects = [...b.kinds].some((k) => k === 'fanout' || k.startsWith('fanout-'));
    if (!expects) continue;
    const dir = dirCandidates(b.taskId)
      .map((name) => path.join(root, FANOUT_DIR, name))
      .find((p) => fs.existsSync(p)) || null;
    const hasVerdict = dir ? fs.existsSync(path.join(dir, 'VERDICT.json')) : false;
    // 目录在但 FANOUT.md 不在 = 跑到一半被打断（跑完必然会写 FANOUT.md）。
    // 以前这类和「压根没起跑」混在一起，看不出「跑过但没交卷」。
    const hasProduct = dir ? fs.existsSync(path.join(dir, 'FANOUT.md')) : false;
    const allSynthetic = b.rows > 0 && b.syntheticRows === b.rows;
    let state;
    if (dir) state = !hasProduct ? 'interrupted' : (hasVerdict ? 'ok' : 'no-verdict');
    else if (allSynthetic) state = 'synthetic';
    else if (!looksLikeBatchId(b.taskId)) state = 'unattributed';
    else state = 'orphan';
    shaped.push({
      taskId: b.taskId,
      dir,
      verdict: hasVerdict,
      state,
      real: b.realRows > 0,
      rows: b.rows,
      usd: Math.round(b.usd * 1e6) / 1e6,
      lanes: [...b.lanes].sort(),
      kinds: [...b.kinds].sort(),
      first: b.first,
      day: dayOf(b.first || ''),
    });
  }

  const pick = (s) => shaped.filter((b) => b.state === s);
  const orphan = pick('orphan');
  const noVerdict = pick('no-verdict');
  const interrupted = pick('interrupted');
  const ok = pick('ok');
  const synthetic = pick('synthetic');
  const unattributed = pick('unattributed');
  // 孤儿再拆：真跑过时间的（该交付却没留） vs 零时长集群（循环写入）
  const orphanReal = orphan.filter((b) => b.real);
  const orphanZero = orphan.filter((b) => !b.real);
  // 所有「该交付却没交」= 没起跑 + 跑一半断掉；两个都要报，因为修法不同。
  const missing = orphan.length + interrupted.length;
  const byDay = {};
  for (const b of orphan) { const d = b.day || 'unknown'; byDay[d] = (byDay[d] || 0) + 1; }
  const sum = (arr, k) => Math.round(arr.reduce((a, x) => a + Number(x[k] || 0), 0) * 1e6) / 1e6;
  // 分母：只算「本该交付」的批次（对上 + 孤儿 + 有目录没裁定）。合成/无法归因不算。
  const judged = shaped.length - synthetic.length - unattributed.length;
  const missingSum = missing;
  return {
    since: cut === null ? null : sinceDays,
    batches: shaped.length,
    judged,
    ok: ok.length,
    orphan: orphan.length,
    interrupted: interrupted.length,
    missing: missingSum,
    orphanReal: orphanReal.length,
    orphanZero: orphanZero.length,
    noVerdict: noVerdict.length,
    synthetic: synthetic.length,
    unattributed: unattributed.length,
    rate: judged ? Math.round((missingSum / judged) * 1e4) / 1e4 : 0,
    rateReal: judged ? Math.round(((orphanReal.length + interrupted.length) / judged) * 1e4) / 1e4 : 0,
    usdOrphan: sum(orphan, 'usd'),
    usdOrphanReal: sum(orphanReal, 'usd'),
    usdOk: sum(ok, 'usd'),
    usdSynthetic: sum(synthetic, 'usd'),
    rowsOrphan: orphan.reduce((a, x) => a + x.rows, 0),
    byDay,
    samples: orphan
      .slice()
      .sort((a, b) => Number(b.usd) - Number(a.usd))
      .slice(0, 8)
      .map((b) => ({ taskId: b.taskId, rows: b.rows, usd: b.usd, lanes: b.lanes, day: b.day, real: b.real })),
  };
}

export function formatOrphans(r, opts = {}) {
  const max = Number.isFinite(Number(opts.max)) ? Number(opts.max) : null;
  const pct = (x) => (x * 100).toFixed(1) + '%';
  const lines = [];
  lines.push('批次对账' + (r.since ? '（最近 ' + r.since + ' 天）' : '（全部历史）'));
  lines.push('  该有产物的批次 ' + r.judged + ' · 对上了 ' + r.ok + ' · 没有产物目录 ' + r.orphan + ' · 跑一半断掉 ' + (r.interrupted || 0) + ' · 有目录没裁定 ' + r.noVerdict);
  lines.push('  孤儿率 ' + pct(r.rate) + (max === null ? '' : '（上限 ' + pct(max) + '）') + ' · 孤儿花掉 $' + r.usdOrphan.toFixed(2) + ' · 对上的批次 $' + r.usdOk.toFixed(2));
  if (r.orphan) {
    lines.push('  孤儿拆分：真跑过时间的 ' + r.orphanReal + '（率 ' + pct(r.rateReal) + ' · $' + r.usdOrphanReal.toFixed(2) + '） · 零时长集群 ' + r.orphanZero);
  }
  if (r.synthetic || r.unattributed) {
    lines.push('  没算进分母：合成批次 ' + r.synthetic + '（$' + r.usdSynthetic.toFixed(2) + '，ATWO_SYNTHETIC=1 盖过章） · 无法归因 ' + r.unattributed + '（taskId 不是批次号形态）');
  }
  if (r.rowsOrphan) lines.push('  这些「花了钱没留产物」的批次一共 ' + r.rowsOrphan + ' 行账');
  const days = Object.keys(r.byDay).sort();
  if (days.length) lines.push('  按天：' + days.map((d) => d.slice(4) + ' ' + r.byDay[d]).join(' · '));
  if (r.samples.length) {
    lines.push('  最贵的几条孤儿：');
    for (const s of r.samples) lines.push('    ' + s.taskId + '  ' + s.rows + ' 行 $' + Number(s.usd).toFixed(3) + '  ' + s.lanes.join(',') + '  ' + (s.day || '') + (s.real ? '' : '  （零时长）'));
  }
  lines.push('  口径：只有 fanout* 批次算「该有产物」；state/review/patch 本来就不写 .atw/fanout。');
  return lines.join('\n');
}
