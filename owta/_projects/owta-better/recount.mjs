#!/usr/bin/env node
// recount.mjs —— 独立复算 `.arena` 的进化账，并对三条「不进化」的固定策略基线。
//
// 为什么要有这个（2026-11-19）：
//   对端 `.arena` 那 6 代里，gen-0 是 0.75（9/12），gen-1..5 全是 0 分、字节少 2、sha 全同 ——
//   谱系上写着「进化」，实际是「越改越坏」。分数是自家判分器给的，我不采信任何一家的分数，
//   所以这里把每份归档产物重新丢进同一个 judge 复算一遍，再把复算结果和谱系里记的数对帐。
//   对不上的地方才是真问题，对得上的地方才敢叫结论。
//
// 用法（在 owta/ 下）：
//   node _projects/owta-better/recount.mjs --demand demo/fib/demand.json --arena ../.arena
//   node _projects/owta-better/recount.mjs --demand demo/fib/demand.json --arena ../.arena --json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDemand, scoreOf, populationDiverge } from '../../lib/evolve.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// 默认参数：题用 fib（lineage 里 total=12 与它一致），账本用仓库根的 .arena
function argOf(argv, name, dflt) {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt;
}

const argv = process.argv.slice(2);
const demandPath = path.resolve(argOf(argv, 'demand', path.join(HERE, '../../demo/fib/demand.json')));
const arenaDir = path.resolve(argOf(argv, 'arena', path.join(HERE, '../../../.arena')));
const asJson = argv.includes('--json');
const rescore = !argv.includes('--no-rescore');

// 进化判据（照 OWTA 的 EVOLUTION.md：三个同时成立才算进化，少一个都不算）
const ASCEND_MIN = Number(argOf(argv, 'ascend-min', 0));
const DIVERGE_MIN = Number(argOf(argv, 'diverge-min', 0.4));

function readLineage(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean);
}

function byGen(rows) {
  const m = new Map();
  for (const r of rows) {
    if (!m.has(r.gen)) m.set(r.gen, []);
    m.get(r.gen).push(r);
  }
  return [...m.entries()].sort((a, b) => a[0] - b[0]);
}

const mean = (xs) => (xs.length ? xs.reduce((s, n) => s + n, 0) / xs.length : null);
const median = (xs) => {
  if (!xs.length) return null;
  const s = xs.slice().sort((a, b) => a - b);
  const h = Math.floor(s.length / 2);
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
};
const r3 = (n) => (n == null ? null : Math.round(n * 1000) / 1000);

/** 判进化：三个判据同时成立才算，否则如实说成哪一种失败。 */
export function judgeEvolution(gens, { baseline, ascendMin = ASCEND_MIN, divergeMin = DIVERGE_MIN }) {
  if (!gens.length) return { verdict: 'no-data', why: '谱系是空的' };
  const first = gens[0];
  const last = gens[gens.length - 1];
  const ascend = r3((last.best ?? 0) - (first.best ?? 0));
  const diverge = last.diverge;
  const beat = baseline == null ? null : (last.best ?? 0) >= baseline;
  const up = ascend > ascendMin;
  const spread = diverge != null && diverge >= divergeMin;
  let verdict;
  if (up && spread) verdict = beat === false ? 'evolving-but-under-baseline' : 'evolution';
  else if (up && !spread) verdict = 'training'; // 只升不分化 = 训化成一模子
  else if (!up && spread) verdict = 'drift'; // 只分化不升 = 随机漂移（用户说的内卷）
  else verdict = 'involuting'; // 又不动又同质 = 停在原地还越改越像
  const why = up && spread
    ? 'ascend=' + ascend + ' > 0，diverge=' + diverge + ' ≥ ' + divergeMin + (beat === false ? '，但没过 baseline=' + baseline : '')
    : 'ascend=' + ascend + '，diverge=' + diverge + ' —— ' + ({ training: '只有分数升、族群塌成一个模子', drift: '只有分化、分数不升（随机漂移）', involuting: '分数不动、族群同质' }[verdict] || '没成立');
  return { verdict, ascend, diverge, beat, why, firstBest: first.best, lastBest: last.best };
}

/** 三条「不进化」的固定策略：任何进化都得先赢过它们，否则涨的是运气不是能力。 */
export function baselinesOf(gensAll, { baseline } = {}) {
  const all = gensAll.flatMap((g) => g.items);
  if (!all.length) return [];
  const firstGen = gensAll[0];
  const bestAll = all.reduce((a, b) => ((b.score ?? 0) > (a.score ?? 0) ? b : a), all[0]);
  const copyScore = Math.max(...firstGen.items.map((x) => x.score ?? 0));
  return [
    { name: 'copy（每代原样复制父代）', gens: gensAll.length, best: r3(copyScore), note: '分数曲线必平，ascend=0；它测的是「什么都不做」' },
    { name: 'best-fixed（只挑历史最高，不再改）', gens: gensAll.length, best: r3(bestAll.score), note: '不产生新个体，只挑现有的；进化必须超过它才是真变强' },
  ];
}

function main() {
  const demand = loadDemand(demandPath);
  const lineageFile = path.join(arenaDir, 'lineage.jsonl');
  const rows = readLineage(lineageFile);
  if (!rows.length) {
    console.error('谱系读不到或为空：' + lineageFile);
    process.exit(3);
  }

  // 1) 复算：把每份归档产物丢回同一个 judge。分数只认这里算出来的。
  const rescored = rows.map((r) => {
    const abs = r.archive ? path.resolve(path.dirname(arenaDir), r.archive) : null;
    const exists = abs && fs.existsSync(abs);
    const text = exists ? fs.readFileSync(abs, 'utf8') : null;
    const got = rescore && text != null ? scoreOf(arenaDir, demand, text, 'recount-' + r.gen + '-' + r.id) : null;
    return {
      gen: r.gen, id: r.id, parent: r.parent,
      recorded: r.score, passed: got ? got.passed : r.passed, total: got ? got.total : r.total,
      score: got ? got.score : r.score, // got 非空时以复算为准
      bytes: r.bytes, mutated: r.mutated, archive: r.archive, exists,
      recomputed: !!got, error: got ? got.error || null : (exists ? null : '归档文件不见了'),
      sha: r.sha,
    };
  });

  const mismatches = rescored.filter((x) => x.recomputed && x.recorded != null && Math.abs(x.recorded - x.score) > 1e-9);
  const missing = rescored.filter((x) => !x.exists);

  // 2) 逐代汇总（分化度用「这一代文本的两两差异」，与 OWTA 的 populationDiverge 同一把尺）
  const gens = byGen(rescored).map(([gen, items]) => {
    const texts = items.map((x) => (x.exists ? fs.readFileSync(path.resolve(path.dirname(arenaDir), x.archive), 'utf8') : ''));
    const scores = items.map((x) => x.score ?? 0);
    return {
      gen,
      n: items.length,
      best: r3(Math.max(...scores)),
      mean: r3(mean(scores)),
      median: r3(median(scores)),
      diverge: r3(populationDiverge(texts)),
      mutatedTrue: items.filter((x) => x.mutated === true).length,
      bytes: [...new Set(items.map((x) => x.bytes))].join('/'),
      shas: [...new Set(items.map((x) => x.sha))].length,
      items,
    };
  });

  const verdict = judgeEvolution(gens, { baseline: demand.baseline });
  const baselines = baselinesOf(gens, { baseline: demand.baseline });

  const out = {
    demand: { file: path.relative(process.cwd(), demandPath), task: demand.task, cases: demand.judge.cases, baseline: demand.baseline, mutation: demand.mutation || null },
    lineage: path.relative(process.cwd(), lineageFile),
    gens: gens.map((g) => ({ gen: g.gen, n: g.n, best: g.best, mean: g.mean, median: g.median, diverge: g.diverge, mutated: g.mutatedTrue, bytes: g.bytes, uniqSha: g.shas })),
    verdict,
    baselines,
    audit: { rows: rows.length, rescored: rescored.filter((x) => x.recomputed).length, mismatches: mismatches.length, missingArchives: missing.length },
  };

  if (asJson) {
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  // 人读版：先给判决，再给逐代，最后给对帐
  const L = String.fromCharCode(10);
  const lines = [];
  lines.push('题：' + out.demand.task + '（' + out.demand.cases + ' 例，baseline=' + out.demand.baseline + '，mutation=' + (out.demand.mutation || '默认') + '）');
  lines.push('账：' + out.lineage + '  ' + rows.length + ' 行');
  lines.push('');
  lines.push('复算（不采信记录值）：' + out.audit.rescored + ' 份重跑 judge，' +
    (out.audit.mismatches ? out.audit.mismatches + ' 份与记录不一致' : '全部一致') +
    (out.audit.missingArchives ? '，' + out.audit.missingArchives + ' 份归档文件不见了' : ''));
  lines.push('');
  lines.push('逐代：gen  个体  最好   均值   中位   分化  真变异  字节        不同sha');
  for (const g of gens) {
    lines.push('      ' + String(g.gen).padEnd(4) + String(g.n).padEnd(6) + String(g.best).padEnd(7) + String(g.mean).padEnd(7) +
      String(g.median).padEnd(7) + String(g.diverge).padEnd(7) + String(g.mutatedTrue).padEnd(8) + String(g.bytes).padEnd(12) + g.shas);
  }
  lines.push('');
  lines.push('判决：' + verdict.verdict + ' —— ' + verdict.why);
  lines.push('');
  lines.push('固定策略基线（进化不赢它们 = 涨的是运气）：');
  for (const b of baselines) lines.push('  · ' + b.name + '  best=' + b.best + '  // ' + b.note);
  if (mismatches.length) {
    lines.push('');
    lines.push('记录与复算不一致的个体：');
    for (const m of mismatches.slice(0, 10)) lines.push('  · g' + m.gen + ' ' + m.id + '  记录 ' + m.recorded + ' → 复算 ' + m.score);
  }
  console.log(lines.join(L));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) main();
