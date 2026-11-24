#!/usr/bin/env node
// owta mine —— 矿场传送带。
//
//   node owta/mine.mjs --units supervise,triage --repo "D:/ai project/ai team work"
//
// 一轮做四件事：carve（没有题就切一题）→ assay（判这题值不值得挖）→ evolve（真跑进化）
// → 记账（候选集 + 矿账 + 报告）。不采哪份是 dispatch 的事，回装是 quarry smelt 的事。
//
// 为什么这道门要存在：易题上进化净亏 4–7 倍（parse-http-date 实测），
// 只有「空壳过不了、现实现能满分」的题才值得烧预算。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MINE_CONTRACT, shouldMine, summarizeMined, formatMineReport,
  parseRedTests, augmentContext, budgetExceeded,
  runCmd, readJson, appendMineLedger,
} from './lib/mine.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);                       // MG 仓根（quarry / atwo 都在这）
const QUARRY = path.join(ROOT, 'quarry', 'quarry.mjs');
const EVOLVE = path.join(HERE, 'evolve.mjs');
const LEDGER = path.join(ROOT, 'dispatch', 'mines-ledger.jsonl');
const NL = String.fromCharCode(10);

const argv = process.argv.slice(2);
const flag = (name, dflt = '') => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt;
};
const has = (name) => argv.includes('--' + name);

const repo = flag('repo', ROOT);
const units = flag('units', '').split(',').map((s) => s.trim()).filter(Boolean);
const gens = Number(flag('gens', 2)) || 2;
const pop = Number(flag('pop', 2)) || 2;
const lane = flag('lane', 'deepseek');
const outDir = path.resolve(ROOT, flag('out', 'dispatch'));
const minCases = Number(flag('min-cases', 1)) || 1;
const dryRun = has('dry-run');
const doSmelt = has('smelt');
const maxTokens = Number(flag('max-tokens', 0)) || 0;
const maxMinutes = Number(flag('max-minutes', 0)) || 0;
const unitsFrom = flag('units-from', '');
// 夜班一键（2026-11-25）：不给名单时自己去仓库里挑 —— 让「跑哪些矿」不再由人拍。
const autoN = Number(flag('auto', 0)) || 0;
if (autoN > 0 && !units.length) {
  const s = runCmd(process.execPath, [QUARRY, 'seam', '--repo', repo, '--json'], ROOT, 600000);
  let seams = [];
  try { const i = s.out.indexOf('{'); seams = i >= 0 ? (JSON.parse(s.out.slice(i)).seams || []) : []; } catch { seams = []; }
  // 只挑「有测试、用例够多」的单元；少的挖了也判不出差别（这道筛子和 assay 的门互补）。
  const picked = seams.filter((x) => x && x.id && Number(x.cases) >= minCases);
  for (const x of picked.slice(0, autoN)) units.push(String(x.id));
  if (!units.length) {
    log('! 仓库里没挑出可挖的单元（seam 找到 ' + seams.length + ' 个，用例 ≥' + minCases + ' 的 0 个）');
  } else {
    log('自动挑了 ' + units.length + ' 座矿（seam 共 ' + seams.length + ' 个）：' + units.join(', '));
  }
}
if (unitsFrom) {
  const raw = fs.readFileSync(path.resolve(ROOT, unitsFrom), 'utf8');
  let list = [];
  try { list = JSON.parse(raw); } catch { list = raw.split(/[\s,]+/); }
  for (const u of list) {
    const id = typeof u === 'string' ? u : (u && (u.id || u.unit));
    if (id && !units.includes(String(id))) units.push(String(id));
  }
}
const reportFile = flag('report', path.join(ROOT, 'docs', 'reports', 'mine-' + new Date().toISOString().slice(0, 10) + '.md'));

function log(msg) { process.stdout.write(msg + NL); }
function warn(msg) { process.stderr.write(msg + NL); }

if (!units.length) {
  log('用法：node owta/mine.mjs --units <id1,id2> [--repo <dir>] [--gens 2] [--pop 2] [--lane deepseek] [--out dispatch] [--min-cases 1] [--dry-run]');
  process.exit(2);
}

fs.mkdirSync(outDir, { recursive: true });
const rows = [];
const startedAt = Date.now();
const cum = { wallMs: 0, tokens: 0 };

for (const id of units) {
  // 预算闸：到顶就带理由收工，不点下一座矿（默认不限）。
  const bud = budgetExceeded(cum, { maxMinutes, maxTokens });
  if (bud.stop) {
    rows.push({ kind: 'skip', id, why: bud.why, cases: 0, wallMs: 0 });
    log('⏹ ' + id.padEnd(14) + ' 跳过：' + bud.why);
    continue;
  }
  const workDir = path.join(ROOT, 'quarry', 'work', id);
  const demandPath = path.join(workDir, 'demand.json');

  // 1) carve —— 没有题就切一题（切题属于 quarry，这里不重复实现）
  if (!fs.existsSync(demandPath)) {
    if (dryRun) { log('[干跑] 会 carve ' + id); continue; }
    const c = runCmd(process.execPath, [QUARRY, 'carve', id, '--repo', repo], ROOT, 300000);
    if (c.code !== 0 || !fs.existsSync(demandPath)) {
      rows.push({ kind: 'skip', id, why: 'carve 失败：' + (c.out + c.err).trim().split(NL).slice(-2).join(' / ') });
      warn('✗ ' + id + ' carve 失败');
      continue;
    }
  }

  // 2) assay —— 判官可信吗、空壳拿几分、现实现拿几分
  const a = runCmd(process.execPath, [QUARRY, 'assay', id, '--repo', repo, '--json'], ROOT, 600000);
  let assay = null;
  try {
    const jsonStart = a.out.indexOf('{');
    assay = jsonStart >= 0 ? JSON.parse(a.out.slice(jsonStart)) : null;
  } catch { assay = null; }
  const gateOf = (name) => (assay && Array.isArray(assay.gates) ? assay.gates.find((g) => g.name === name) : null);
  const scoreOf = (name) => {
    const g = gateOf(name);
    if (!g) return undefined;
    const m = String(g.got || '').match(/(\d+)\s*\/\s*(\d+)/);
    if (!m) return undefined;
    const total = Number(m[2]) || 0;
    return total > 0 ? (Number(m[1]) || 0) / total : undefined;
  };
  const cases = gateOf('impl') ? Number((String(gateOf('impl').got || '').match(/\/\s*(\d+)/) || [])[1] || 0) : 0;
  const implScore = scoreOf('impl');
  const shellScore = scoreOf('shell');
  // why 要说人话：JSON 没解析出来、还是「现实现不满分」，是两种完全不同的病。
  const whyText = !assay
    ? 'assay 没吐出 JSON：' + (a.out + a.err).trim().split(NL).filter(Boolean).slice(-1)[0]
    : (implScore !== undefined && implScore < 1
      ? '现实现只拿 ' + String(gateOf('impl').got) + ' —— 这题的测试不自足（要整个仓库才跑得对）'
      : (shellScore !== undefined && shellScore >= 1
        ? '空壳都能拿 ' + String(gateOf('shell').got) + ' —— 没有梯度'
        : 'assay 未通过'));
  const verdict = shouldMine({
    ok: !!(assay && assay.ok),
    cases,
    implScore,
    shellScore,
    why: whyText,
  }, { minCases });

  if (!verdict.mine) {
    rows.push({ kind: 'skip', id, why: verdict.why, cases });
    log('– ' + id.padEnd(14) + ' 跳过：' + verdict.why);
    continue;
  }
  if (dryRun) { log('[干跑] 会挖 ' + id + '　' + verdict.why); continue; }

  // 3) evolve —— 只在这一步花钱
  const candFile = path.join(outDir, 'cand-owta-' + id + '.json');
  const args = [EVOLVE, '--demand', demandPath, '--gens', String(gens), '--pop', String(pop),
    '--lane', lane, '--no-bank', '--json', '--candidates-out', candFile];
  // 判官自检只在「现实现满分 + 空壳 0 分」时才敢交给它当否决权（上面已算过，别重复声明）
  if (implScore === 1 && shellScore === 0) args.push('--judge-ref', '1', '--judge-stub', '0');
  const t0 = Date.now();
  const e = runCmd(process.execPath, args, ROOT, 900000);
  const wallMs = Date.now() - t0;
  let res = null;
  try {
    const s = e.out.indexOf('{');
    res = s >= 0 ? JSON.parse(e.out.slice(s)) : null;
  } catch { res = null; }

  if (!res || !Array.isArray(res.candidates) || !res.candidates.length) {
    rows.push({ kind: 'skip', id, why: 'evolve 没吐出候选集：' + (e.out + e.err).trim().split(NL).slice(-2).join(' / '), cases, wallMs });
    warn('✗ ' + id + ' evolve 没产出');
    continue;
  }

  const best = res.candidates[0];
  const meter = best.meter || {};
  const row = {
    kind: 'mine', id, unit: best.unit || '', cases: Number(meter.verified ? (best.judge ? best.judge.total : cases) : cases) || cases,
    ascend: Number(res.ascend) || 0,
    verified: Number(meter.verified) || 0,
    total: best.judge ? Number(best.judge.total) || 0 : cases,
    tokens: Number(meter.tokens) || 0,
    wallMs,
    gens, pop, lane,
    candidateFile: path.relative(ROOT, candFile),
    at: new Date().toISOString(),
  };

  // 4) 回装试一次（可选）：满分候选才值得装；真实测试红了就把红名喂回下一轮再挖一代。
  //    这是 owta 在 MG 里最不可替代的能力：单发永远不知道它会把仓库里别的测试弄红。
  if (doSmelt && row.verified > 0 && row.verified >= row.total) {
    const art = path.resolve(ROOT, best.file || row.candidateFile.replace(/\.json$/, '.mjs'));
    // 默认只跑该单元自己的测试（秒级）；全量回归留给人工/CI，否则一座矿要等 8 分钟。
    const smeltArgs = [QUARRY, 'smelt', id, art, '--repo', repo];
    if (!has('full-smelt')) smeltArgs.push('--no-full');
    const sm = runCmd(process.execPath, smeltArgs, ROOT, 900000);
    row.smelt = sm.code === 0 ? 'ok' : 'red';
    const reds = parseRedTests(sm.out + sm.err);
    row.redTests = reds;
    log((sm.code === 0 ? '  ✓ ' : '  ✗ ') + id.padEnd(14) + ' 回装 ' + (sm.code === 0 ? '通过' : '红了 ' + reds.length + ' 条'));
    if (sm.code !== 0 && reds.length) {
      // 把红名拼进题面再挖一轮：模型看见名字才知道往哪修。
      const retryDemandPath = path.join(workDir, 'demand-retry.json');
      fs.writeFileSync(retryDemandPath, JSON.stringify(augmentContext(readJson(demandPath) || {}, reds), null, 2), 'utf8');
      const retryCand = path.join(outDir, 'cand-owta-' + id + '-retry.json');
      const rArgs = [EVOLVE, '--demand', retryDemandPath, '--gens', String(gens), '--pop', String(pop),
        '--lane', lane, '--no-bank', '--json', '--candidates-out', retryCand,
        '--judge-ref', '1', '--judge-stub', '0'];
      const t1 = Date.now();
      const re = runCmd(process.execPath, rArgs, ROOT, 900000);
      row.retryWallMs = Date.now() - t1;
      let rres = null;
      try { const s = re.out.indexOf('{'); rres = s >= 0 ? JSON.parse(re.out.slice(s)) : null; } catch { rres = null; }
      if (rres && Array.isArray(rres.candidates) && rres.candidates.length) {
        const rm = rres.candidates[0].meter || {};
        row.retryVerified = Number(rm.verified) || 0;
        row.retryAscend = Number(rres.ascend) || 0;
        row.retryTokens = Number(rm.tokens) || 0;
        row.retryCandidateFile = path.relative(ROOT, retryCand);
        row.wallMs += row.retryWallMs;
        row.tokens += row.retryTokens;
        log('    ↻ 带红名再挖一轮：真值 ' + row.retryVerified + '/' + row.total + ' · ' + Math.round(row.retryWallMs / 1000) + 's');
      }
    }
  }

  rows.push(row);
  cum.wallMs += Number(row.wallMs) || 0;
  cum.tokens += Number(row.tokens) || 0;
  log('+' + ' ' + id.padEnd(14) + ' 升 ' + row.ascend + ' · 真值 ' + row.verified + '/' + row.total
    + ' · ' + Math.round(wallMs / 1000) + 's · ' + row.tokens + ' tok');
}

const summary = summarizeMined(rows);
const totalMs = Date.now() - startedAt;

if (!dryRun) {
  for (const r of rows) if (r.kind === 'mine') appendMineLedger(LEDGER, r);
  fs.mkdirSync(path.dirname(reportFile), { recursive: true });
  fs.writeFileSync(reportFile, formatMineReport(rows, summary) + NL + NL
    + '总耗时 ' + Math.round(totalMs / 1000) + 's · 矿账 ' + path.relative(ROOT, LEDGER) + NL
    + '候选集在 ' + path.relative(ROOT, outDir) + '/cand-owta-*.json，用 atwo dispatch --candidates 择一' + NL, 'utf8');
}

log('');
log(formatMineReport(rows, summary));
log('报告 ' + path.relative(ROOT, reportFile));
process.exit(summary.ascended > 0 ? 0 : (summary.mines > 0 ? 1 : 3));
