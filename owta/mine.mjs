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
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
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
// 吞吐：--jobs N 把矿分片给 N 个子进程同时挖（每个子进程独立 OWTA_ROOT，账本回主库）。
// 默认 1 = 老的串行路径，一行行为都不变。
const jobs = Math.max(1, Number(flag('jobs', 1)) || 1);
// 内部用：子进程把 rows 写到这里，父进程合并（人不该手填）。
const rowsOut = flag('rows-out', '');
// 日志用：说明路由结果（不参与判断，判断在 rankOf 里）
function seamRankNote(list, rankOf) {
  const bad = list.filter((x) => rankOf(x) >= 2).map((x) => String(x.id));
  const good = list.filter((x) => rankOf(x) === 0).map((x) => String(x.id));
  return { bad, good };
}

const noAssayCache = has('no-assay-cache');
const noAssayCacheAny = has('assay-cache-any');
// 夜班一键（2026-11-25）：不给名单时自己去仓库里挑 —— 让「跑哪些矿」不再由人拍。
const autoN = Number(flag('auto', 0)) || 0;
if (autoN > 0 && !units.length) {
  const s = runCmd(process.execPath, [QUARRY, 'seam', '--repo', repo, '--json'], ROOT, 600000);
  let seams = [];
  try { const i = s.out.indexOf('{'); seams = i >= 0 ? (JSON.parse(s.out.slice(i)).seams || []) : []; } catch { seams = []; }
  // 只挑「有测试、用例够多」的单元；少的挖了也判不出差别（这道筛子和 assay 的门互补）。
  // cases === null 表示「扫描阶段没验」（SEAM_VERIFY 关）：这种不要当 0 丢掉，
  // 它只是还不知道，交给 assay 去判 —— 否则默认配置下 --auto 会挑不到任何矿。
  // 按矿难度路由（2026-11-30）：名额有限，别把名额花在「已知不自足」的题上。
  // 依据是上一次 assay 留在 quarry/work/<id>/.assay-cache.json 里的成绩：
  //   impl<1 → 题目与判官对不上（模型只能猜），shell>=1 → 没梯度（进化白花钱）。
  // 两者都是「已知无梯度（排到队尾」，直接排到最后；没有历史成绩的排中间（未知）；有梯度的排最前。
  const historyOf = (id) => {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(ROOT, "quarry", "work", id, ".assay-cache.json"), "utf8"));
      const a = (j && j.assay) || null;
      if (!a) return null;
      return { ok: a.ok === true, impl: Number(a.implScore), shell: Number(a.shellScore), cases: Number(a.cases) };
    } catch { return null; }
  };
  const rankOf = (x) => {
    const h = historyOf(String(x.id));
    if (!h) return 1;                        // 未知：可试，但排在已知有梯度之后
    if (h.ok === false) return 2;            // 已知判官不可信（assay 没过）：别浪费名额
    if (Number.isFinite(h.shell) && h.shell >= 1) return 2;   // 空壳满分 → 没梯度
    if (Number.isFinite(h.impl) && h.impl < 1) return 2;      // 现实现不满分 → 题目对不上
    return 0;                                // 已知有梯度：优先
  };
  const picked = seams
    .filter((x) => x && x.id && (x.cases == null || Number(x.cases) >= minCases))
    .map((x) => ({ x, r: rankOf(x) }))
    .sort((a, b) => (a.r - b.r) || String(a.x.id).localeCompare(String(b.x.id)))
    .map((o) => o.x);
  const skippedKnown = seamRankNote(picked, rankOf);
  for (const x of picked.slice(0, autoN)) units.push(String(x.id));
  if (!units.length) {
    log('! 仓库里没挑出可挖的单元（seam 找到 ' + seams.length + ' 个，用例 ≥' + minCases + ' 的 0 个）');
  } else {
    log('自动挑了 ' + units.length + ' 座矿（seam 共 ' + seams.length + ' 个）：' + units.join(', '));
    if (skippedKnown && skippedKnown.good.length) log('  · 已知有梯度 ' + skippedKnown.good.length + ' 座：' + skippedKnown.good.slice(0, 6).join(', '));
    if (skippedKnown && skippedKnown.bad.length) log('  · 已知无梯度（排到队尾 ' + skippedKnown.bad.length + ' 座（历史 assay 显示不自足/无梯度），已排到最后');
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
  log('用法：node owta/mine.mjs [--units <id1,id2>] [--auto N] [--jobs N] [--repo <dir>] [--gens 2] [--pop 2] [--lane deepseek,qoder] [--out dispatch] [--min-cases 1] [--smelt] [--max-tokens N] [--max-minutes N] [--dry-run]');
  log('  --auto N   不给名单时自己从 seam 里挑 N 座矿；--jobs N  分 N 路并行（各用独立 OWTA_ROOT，账本回主库）');
  process.exit(2);
}

fs.mkdirSync(outDir, { recursive: true });
const rows = [];
const startedAt = Date.now();
const cum = { wallMs: 0, tokens: 0 };

// ---- 并行挖矿 ---------------------------------------------------------------
// 为什么用「spawn 自己」而不是进程内池：每座矿的主体是三个 spawnSync 子命令
// （carve / assay / evolve），进程内并发只能等它们各自阻塞，真正的墙钟时间被
// execFileSync 串起来。分片给 N 个进程、每个进程仍然串行内部命令，才是真的并行。
// 风险点只有一个：`<OWTA_ROOT>/.arena` 里的 lineage / score-cache / cost 会抢写，
// 所以每路给独立 OWTA_ROOT，跑完再把账本追加回主库。
let fanned = 0;
if (jobs > 1 && !dryRun && !rowsOut && units.length > 1) {
  const groups = [];
  for (let i = 0; i < jobs; i++) {
    const g = units.filter((_, k) => k % jobs === i);
    if (g.length) groups.push(g);
  }
  if (groups.length > 1) {
    log('并行挖矿：' + groups.length + ' 路 → ' + groups.map((g) => g.length).join('+') + ' 座'
      + '（每路独立 OWTA_ROOT，账本回主库）');
    const tFan = Date.now();
    const kids = groups.map((g, i) => {
      const rowsFile = path.join(os.tmpdir(), 'mine-rows-' + process.pid + '-' + i + '.json');
      const arena = path.join(os.tmpdir(), 'owta-arena-' + process.pid + '-' + i);
      // 子进程 cwd=ROOT，父进程的 repo 可能是相对路径（'.'/'..'）→ 到子进程里解析成别的地方，
      // assay 于是 0/11 秒退、evolve 拿 0 例跑出 0 token（2026-11-30 实测）。这里先钉成绝对路径。
      const absRepo = path.resolve(repo);
      const args = [process.argv[1], '--units', g.join(','), '--repo', absRepo,
        '--gens', String(gens), '--pop', String(pop), '--lane', lane,
        '--out', outDir, '--min-cases', String(minCases),
        '--jobs', '1', '--rows-out', rowsFile];
      if (doSmelt) args.push('--smelt');
      if (has('full-smelt')) args.push('--full-smelt');
      if (maxTokens) args.push('--max-tokens', String(maxTokens));
      if (maxMinutes) args.push('--max-minutes', String(maxMinutes));
      return { i, rowsFile, arena, args };
    });
    const settled = kids.map((k) => new Promise((resolve) => {
      const p = spawn(process.execPath, k.args, {
        cwd: ROOT, env: { ...process.env, OWTA_ROOT: k.arena }, stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      let err = '';
      // 并行时子进程的 stdout 原先只进内存、从不落地，于是「哪一路慢/命没命中缓存」
      // 全部不可见，只能靠猜（2026-11-30 因此连续两轮把原因指错）。
      let logFd = null;
      try { logFd = fs.openSync(k.rowsFile + '.log', 'w'); } catch { /* 写不了就只留内存 */ }
      p.stdout.on('data', (d) => { out += d; if (logFd !== null) fs.writeSync(logFd, d); });
      p.stderr.on('data', (d) => { err += d; if (logFd !== null) fs.writeSync(logFd, d); });
      p.on('close', (code) => resolve({ ...k, code: Number(code), out, err }));
    }));
    const done = await Promise.all(settled);
    for (const r of done) {
      // 子进程的 token 账写在它自己的 arena 里；不追加回来，这几千 token 就等于没花过。
      const sub = path.join(r.arena, '.arena', 'cost.jsonl');
      if (fs.existsSync(sub)) fs.appendFileSync(path.join(HERE, '.arena', 'cost.jsonl'), fs.readFileSync(sub));
      if (fs.existsSync(r.rowsFile)) {
        try {
          const part = JSON.parse(fs.readFileSync(r.rowsFile, 'utf8'));
          if (Array.isArray(part)) rows.push(...part);
        } catch { log('! 第 ' + r.i + ' 路的 rows 读不出来，跳过'); }
        try { fs.rmSync(r.rowsFile, { force: true }); } catch { /* 临时文件，删不掉不算错 */ }
      }
      // 每路一行摘要：命中/未命中缓存、产出、耗时。没这行就没法判断慢在哪。
      const hit = /复用缓存/.test(r.out);
      const units = (r.out.match(/^s*[+·]s+(S+)/gm) || []).map((x) => x.trim().split(/s+/)[1]);
      log('  #' + r.i + ' ' + (units.join(',') || '?') + ' · ' + (hit ? '缓存命中' : '缓存未命中') + ' · 日志 ' + path.basename(r.rowsFile) + '.log');
      if (r.code !== 0 && r.code !== 1) {
        const tail = (r.err || r.out).trim().split(NL).slice(-2).join(' / ');
        log('! 第 ' + r.i + ' 路退出码 ' + r.code + (tail ? '：' + tail : ''));
      }
    }
    rows.sort((a, b) => String(a.id).localeCompare(String(b.id)));
    for (const r of rows) {
      cum.wallMs += Number(r.wallMs) || 0;
      cum.tokens += Number(r.tokens) || 0;
    }
    const serialMs = rows.reduce((a, r) => a + (Number(r.wallMs) || 0), 0);
    log('并行用时 ' + Math.round((Date.now() - tFan) / 1000) + 's（各路内部耗时之和 '
      + Math.round(serialMs / 1000) + 's）');
    fanned = 1;
  }
}

for (const id of (fanned ? [] : units)) {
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
  // 这一步是整条流水线里最贵的（本地跑实现与空壳两遍真实测试，约 100–140s/座），
  // 而它的答案对「同一个 commit + 同一个单元」是常量。所以按 <repo 的 HEAD sha, id> 缓存：
  // 代码没动就直接复用，动了自然失效。--no-assay-cache 可强制重算。
  // 缓存键 = 「这道题 + 它的判官 + 被测单元」的内容哈希。
  // 旧版用 git rev + dirty/clean，是单元级问题错用了全局信号：工作区里只要有一处
  // 跟这座矿无关的未提交改动，缓存就整个失效，每座矿白跑 515s 全量 assay。
  // 内容哈希能同时满足两件事：改无关文件仍命中；改到单元或判官必失效。
  const contentKey = (() => {
    const h = crypto.createHash('sha256');
    const walk = (dir, rel) => {
      let ents = [];
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      ents.sort((a, b) => (a.name < b.name ? -1 : 1));
      for (const e of ents) {
        const abs = path.join(dir, e.name);
        const r = rel ? rel + '/' + e.name : e.name;
        if (e.isDirectory()) { if (['node_modules','.git','agents','memory','.arena','out','work'].includes(e.name)) continue; walk(abs, r); continue; }
        if (e.name === '.assay-cache.json') continue;
        // demand.json 里带生成时间，每跑一次都变 → 进键会让缓存永不命中；题面本体看 cases.mjs 就够
        if (!rel && e.name === 'demand.json') continue;
        if (e.name.endsWith('.log')) continue;
        // lib/<id>.mjs 是 evolve 每轮写回的产物，不是题面：把它算进键会让缓存永远不命中（2026-11-30 实测）
        if (rel === 'lib' && e.name === id + '.mjs') continue;
        try { h.update(r).update('\0').update(fs.readFileSync(abs)).update('\0'); } catch { /* 读不到就不参与 */ }
      }
    };
    // 仓库身份也要进键：同一座矿在别的仓库里算出的分数不能复用（今天就被这条坑过：
    // 子进程曾用错 repo，把 0/11 的假分写进缓存，随后父进程命中假分）。
    h.update('repo ').update(path.resolve(repo)).update(' ');
    walk(workDir, '');
    // 被测单元本体也算进去：改了实现却没改题面时，旧分数同样不可信。
    try { h.update('unit\0').update(fs.readFileSync(path.join(repo, unit), 'x')); } catch { /* 单元可能已不在 */ }
    return h.digest('hex');
  })();
  const assayCachePath = path.join(workDir, '.assay-cache.json');
  const revOut = runCmd('git', ['-C', repo, 'rev-parse', 'HEAD'], ROOT, 30000);
  const rev = revOut.code === 0 ? String(revOut.out || '').trim() : '';
  // 脏工作树会让「同一个 HEAD」不再等于「同一份代码」。默认保守：树脏就不用缓存
  // （否则我刚改完 lib/*.mjs 却拿到旧分数，那是比慢更糟的错）。
  // 明知道自己在干什么时可以 --assay-cache-any 忽略脏标记。
  const dirtyOut = runCmd('git', ['-C', repo, 'status', '--porcelain'], ROOT, 60000);
  const treeDirty = dirtyOut.code === 0 && String(dirtyOut.out || '').trim() !== '';
  const cacheKey = contentKey + ':' + id;
  if (process.env.DEBUG_KEY) console.log('[key] '+id+' '+cacheKey.slice(0,12));
  let assay = null;
  let assayFrom = 'run';
  if (!noAssayCache && cacheKey) {
    try {
      const c = JSON.parse(fs.readFileSync(assayCachePath, 'utf8'));
      if (c && c.key === cacheKey && c.assay) { assay = c.assay; assayFrom = 'cache'; }
      else if (process.env.DEBUG_KEY) console.log('[miss] '+id+' have='+String(c&&c.key).slice(0,12)+' want='+cacheKey.slice(0,12));
    } catch { /* 没缓存或坏了，就照常重算 */ }
  }
  if (assayFrom === 'cache') {
    log('· ' + id.padEnd(14) + ' assay 复用缓存（' + cacheKey.slice(0, 8) + '）');
  } else {
    const a = runCmd(process.execPath, [QUARRY, 'assay', id, '--repo', repo, '--json'], ROOT, 600000);
    try {
      const jsonStart = a.out.indexOf('{');
      assay = jsonStart >= 0 ? JSON.parse(a.out.slice(jsonStart)) : null;
    } catch { assay = null; }
    if (assay && cacheKey) {
      try { fs.writeFileSync(assayCachePath, JSON.stringify({ key: cacheKey, at: new Date().toISOString(), assay })); } catch { /* 缓存写不进去不影响结果 */ }
    }
  }
  const a = { out: '', err: '' };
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

  // 3.5) 账桥：一次挖矿在成本账里留一行，taskId='mine:<id>' 与证词链的 v.taskId 对齐。
  // 没有这一行，reconcile 只能永远报「真值 5 个 · 成本账认得 0 个」——
  // 真值记的是矿题面、成本记的是批次号，两个命名空间从来没有桥（2026-11-28 实测）。
  try {
    const costFile = path.join(HERE, '..', 'memory', 'cost.jsonl');
    const endedAt = new Date();
    fs.appendFileSync(costFile, JSON.stringify({
      id: 'mine-' + endedAt.getTime().toString(36),
      taskId: 'mine:' + (row.unit || id),
      kind: 'owta-mine',
      lane,
      model: lane,
      startedAt: new Date(endedAt.getTime() - (Number(wallMs) || 0)).toISOString(),
      endedAt: endedAt.toISOString(),
      tokensIn: Number(row.tokens) || 0,
      tokensOut: 0,
      calls: 1,
      source: 'measured',
      produced: row.verified > 0,
      note: 'token 来源：owta 进化累计（' + gens + ' 代 × ' + pop + ' 个体）',
    }) + '\n', 'utf8');
  } catch { /* 记不上账不是这一座矿的错，别让它把挖矿结果带塌 */ }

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

// 子进程模式：只交 rows（父进程合并后统一写报告与矿账），不碰别人的文件。
if (rowsOut) {
  fs.writeFileSync(path.resolve(ROOT, rowsOut), JSON.stringify(rows, null, 2), 'utf8');
  process.exit(summary.ascended > 0 ? 0 : 1);
}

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
