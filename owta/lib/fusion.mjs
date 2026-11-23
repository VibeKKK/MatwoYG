// owta/lib/fusion.mjs —— 融合实验：把「外部真值（Quarry 真题）」与「经验迁移（expbank）」
// 排成 2×2 四个格子，同 seed 同预算跑，看谁真的让世界变强。
//
// 为什么必须分格：搅成一锅跑完，你分不清「变强」是题源造成的、还是经验库造成的。
// 四个格子跑完才能分别回答：
//   ③ vs ①  外部真值本身值多少
//   ② vs ①  经验迁移本身值多少
//   ④ vs ③/②  两者是否互相放大（有交互才叫协同，否则拆开只留便宜那条）
//
// 判据写在 _projects/fusion/PROTOCOL.md，且必须在跑之前写定 —— 跑完再定判据等于自欺。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const FUSION_CONTRACT = 'owta-fusion/1';

/** 四个格子。source 决定题源，bank 决定给不给看经验库。 */
export const CONDITIONS = [
  { id: 'toy-off', source: 'toy', bank: false, why: '今天的基线：玩具题 + 不看经验' },
  { id: 'toy-on', source: 'toy', bank: true, why: '只有经验迁移' },
  { id: 'real-off', source: 'real', bank: false, why: '只有外部真值' },
  { id: 'real-on', source: 'real', bank: true, why: '两者都有' },
];

/** 题源：玩具题是 owta 自己的 demo；真题来自 Quarry 切的真实仓库题（判据是仓库自己的测试）。 */
export function demandsOf(source, root) {
  if (source === 'toy') return [path.join(root, 'demo', 'demand.json')];
  const q = path.resolve(root, '..', 'quarry', 'work');
  // 真题要挑「两代爬不到顶」的：durfmt/ledger 两代就到 1.0，天花板把差别全压没了（2026-11-20 第一轮实测）。
  const want = (process.env.OWTA_FUSION_REAL || 'blindspots,outcome').split(',').map((x) => x.trim()).filter(Boolean);
  return want.map((n) => path.join(q, n, 'demand.json')).filter((p) => fs.existsSync(p));
}

function parseEvolveOut(stdout) {
  const text = String(stdout || '');
  const out = { gens: [], ascend: null, diverge: null, collapsed: null, beat: null, ms: null, best: null };
  for (const line of text.split(/\r?\n/)) {
    let m;
    // diverge 可能是字面量 null（个体数=1 时算不出离散度），所以三个数值字段都按「数字或 null」解。
    const num = (x) => (x === 'null' || x === '—' || x == null ? null : Number(x));
    if ((m = /^gen\s+(\d+)\s+best=(\S+)\s+mean=(\S+)\s+diverge=(\S+)/.exec(line))) {
      out.gens.push({ gen: Number(m[1]), best: num(m[2]), mean: num(m[3]), diverge: num(m[4]) });
    } else if ((m = /^ascend\s+(\S+)/.exec(line))) out.ascend = num(m[1]);
    else if ((m = /^diverge\s+(\S+)/.exec(line))) out.diverge = num(m[1]);
    else if (/^collapsed\s+(true|false)/.test(line)) out.collapsed = /true/.test(line);
    else if ((m = /^beat\s+(true|false)/.exec(line))) out.beat = /true/.test(m[1]);
    else if ((m = /耗时\s+([\d.]+)s/.exec(line))) out.ms = Math.round(Number(m[1]) * 1000);
    else if ((m = /最好产物\s+(.+?)(?:\s*（|$)/.exec(line))) out.best = m[1].trim();
  }
  return out;
}

function costLines(root) {
  const p = path.join(root, '.arena', 'cost.jsonl');
  if (!fs.existsSync(p)) return 0;
  return fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).length;
}

/**
 * 清掉分数缓存。不清的话第二遍跑同一题会「0 调用 / 0 秒 / ascend 0」：
 * 分数全从缓存来，成本是假的、提升也是假的。测量工具自己得先知道自己没测。
 */
function clearScoreCache(root) {
  const p = path.join(root, '.arena', 'score-cache.json');
  try {
    if (fs.existsSync(p)) fs.unlinkSync(p);
  } catch {
    /* 清不掉就算了，下面的 calls/wallMs 会把异常暴露出来 */
  }
}

/**
 * 跑一轮融合实验。rows 每行 = 一个 (格子, 题, seed)。
 * 用子进程跑 evolve：同 seed 逐字节可复现这条规矩是它保证的，不该在这里重实现一遍。
 */
export function runFusion(opts = {}) {
  const root = path.resolve(opts.root || process.cwd());
  const gens = Math.max(2, Number(opts.gens || 2));
  const pop = Math.max(1, Number(opts.pop || 2));
  const lane = String(opts.lane || 'deepseek');
  const seeds = (opts.seeds && opts.seeds.length ? opts.seeds : [1]).map(Number);
  const only = opts.only ? new Set(String(opts.only).split(',').map((s) => s.trim())) : null;
  const rows = [];
  for (const cond of CONDITIONS) {
    if (only && !only.has(cond.id)) continue;
    const demands = demandsOf(cond.source, root);
    // 经验库分格隔离：on 臂在格内跨题累积（这正是「迁移」假设），off 臂连读都不读。
    const bankDir = path.join('.arena', 'expbank-' + cond.id);
    const env = { ...process.env, OWTA_BANK_DIR: bankDir };
    for (const d of demands) {
      for (const seed of seeds) {
        const t0 = Date.now();
        const before = costLines(root);
        // 必须清分数缓存：evolve 的 .arena/score-cache.json 按产物摘要命中，
        // 同一题跑第二遍会「0 调用、0 秒、ascend 0」——那不是世界变差，是我们没在测。
        clearScoreCache(root);
        const args = ['evolve.mjs', '--demand', d, '--gens', String(gens), '--pop', String(pop), '--lane', lane];
        if (!cond.bank) args.push('--no-bank');
        const r = spawnSync(process.execPath, args, { cwd: root, env, encoding: 'utf8', timeout: Number(opts.timeoutMs || 900000) });
        const parsed = parseEvolveOut((r.stdout || '') + '\n' + (r.stderr || ''));
        rows.push({
          cond: cond.id,
          source: cond.source,
          bank: cond.bank,
          seed,
          demand: path.relative(root, d).split(path.sep).join('/'),
          code: r.status,
          wallMs: Date.now() - t0,
          calls: costLines(root) - before,
          skipped: costLines(root) - before === 0,
          ...parsed,
        });
        if (opts.onRow) opts.onRow(rows[rows.length - 1]);
      }
    }
  }
  return { contract: FUSION_CONTRACT, root, gens, pop, lane, seeds, rows, verdict: judgeFusion(rows) };
}

function avg(xs) {
  const v = xs.filter((x) => typeof x === 'number' && !Number.isNaN(x));
  if (!v.length) return null;
  return v.reduce((a, b) => a + b, 0) / v.length;
}

function cellStats(rows, id) {
  const all = rows.filter((r) => r.cond === id);
  // 0 调用的行是「经验库直接命中、压根没跑」，拿它去平均等于把没测当成测了。
  const rs = all.filter((r) => !r.skipped);
  return {
    cond: id,
    runs: rs.length,
    skipped: all.length - rs.length,
    ascend: avg(rs.map((r) => r.ascend)),
    best: avg(rs.map((r) => (r.gens.length ? r.gens[r.gens.length - 1].best : null))),
    beats: rs.filter((r) => r.beat === true).length,
    diverge: avg(rs.map((r) => r.diverge)),
    calls: rs.reduce((a, r) => a + (r.calls || 0), 0),
    wallMs: rs.reduce((a, r) => a + (r.wallMs || 0), 0),
  };
}

/**
 * 预注册判据（与 PROTOCOL.md 一致，改这里就是改判据，必须同时改文档）：
 *   1. 外部真值有效：real-off 的平均 ascend 高于 toy-off，且 real-off 至少 1 次 beat
 *   2. 经验迁移有效：toy-on 的 ascend 高于 toy-off，或 real-on 的调用数少于 real-off 而 best 不降
 *   3. 两者有交互：real-on 的 ascend 高于 real-off 与 toy-on 的较大者
 * 数据不足一律 inconclusive —— 不许拿「趋势」当结论。
 */
export function judgeFusion(rows) {
  const toyOff = cellStats(rows, 'toy-off');
  const toyOn = cellStats(rows, 'toy-on');
  const realOff = cellStats(rows, 'real-off');
  const realOn = cellStats(rows, 'real-on');
  const cells = { 'toy-off': toyOff, 'toy-on': toyOn, 'real-off': realOff, 'real-on': realOn };
  const enough = (c) => c.runs > 0 && c.ascend != null;

  const external = (() => {
    if (!enough(realOff) || !enough(toyOff)) return { verdict: 'inconclusive', why: '格子没跑满' };
    const gain = realOff.ascend - toyOff.ascend;
    if (realOff.beats >= 1 && gain > 0) return { verdict: 'supports', gain, why: '真题 ascend 更高且至少一次 beat' };
    if (gain <= 0 && realOff.beats === 0) return { verdict: 'rejected', gain, why: '真题没有更好，也没有 beat' };
    return { verdict: 'inconclusive', gain, why: '方向不一致（分数或 beat 只有一条成立）' };
  })();

  const transfer = (() => {
    if (!enough(toyOn) || !enough(toyOff)) return { verdict: 'inconclusive', why: '格子没跑满' };
    const gain = toyOn.ascend - toyOff.ascend;
    const saved = realOff.calls > 0 && realOn.calls > 0 ? realOff.calls - realOn.calls : null;
    const notWorse = realOn.best != null && realOff.best != null && realOn.best >= realOff.best - 1e-9;
    if (gain > 0) return { verdict: 'supports', gain, why: '同题下看过经验的更好' };
    if (saved != null && saved > 0 && notWorse) return { verdict: 'supports', saved, why: '经验库省下了调用且没降分' };
    return { verdict: 'rejected', gain, saved, why: '既不提分也不省调用' };
  })();

  const interaction = (() => {
    if (!enough(realOn) || !enough(realOff) || !enough(toyOn)) return { verdict: 'inconclusive', why: '格子没跑满' };
    const base = Math.max(realOff.ascend, toyOn.ascend);
    const gain = realOn.ascend - base;
    if (gain > 0) return { verdict: 'supports', gain, why: '两者同开超过任一单独开启' };
    return { verdict: 'rejected', gain, why: '同开没有超过任一单独开启，说明各管各的' };
  })();

  return { cells, external, transfer, interaction };
}

export function formatFusion(exp) {
  const L = [];
  L.push('=== 融合实验 · ' + exp.contract + ' ===');
  L.push('lane ' + exp.lane + ' · ' + exp.gens + ' 代 × ' + exp.pop + ' 个体 · seeds ' + exp.seeds.join(','));
  L.push('--- 格子 ---');
  for (const id of ['toy-off', 'toy-on', 'real-off', 'real-on']) {
    const c = exp.verdict.cells[id];
    if (!c || !c.runs) continue;
    L.push(
      id.padEnd(9) +
        ' 跑 ' + c.runs + (c.skipped ? '（跳过 ' + c.skipped + '）' : '') +
        ' · ascend ' + (c.ascend == null ? '—' : c.ascend.toFixed(3)) +
        ' · 末代 best ' + (c.best == null ? '—' : c.best.toFixed(3)) +
        ' · beat ' + c.beats +
        ' · 调用 ' + c.calls +
        ' · ' + Math.round(c.wallMs / 1000) + 's',
    );
  }
  L.push('--- 判决 ---');
  const v = exp.verdict;
  L.push('外部真值：' + v.external.verdict + '（' + (v.external.why || '') + '）');
  L.push('经验迁移：' + v.transfer.verdict + '（' + (v.transfer.why || '') + '）');
  L.push('二者交互：' + v.interaction.verdict + '（' + (v.interaction.why || '') + '）');
  return L.join('\n');
}
