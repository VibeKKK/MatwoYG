// quarry/lib/carve.mjs —— 切题：把一个真实单元切成 owta 吃得下的一题。
//
// 一题 = 一个目录，三样东西：
//   cases.mjs   把仓库里的测试原样搬过来，只把 import 路径改成 './artifact.mjs'
//   judge.mjs   判官：把 owta 递进来的产物摆成 artifact.mjs，跑 cases，数出「N 通过 / M 失败」
//   demand.json owta 的输入（task / judge / baseline / seed）
//
// 为什么要把测试搬过来而不是直接在仓库里跑：owta 会把产物写到隔离目录里，
// 判官必须能在「只有这一个文件」的条件下判分。搬过来、改一行 import，是唯一诚实的做法 ——
// 让被测文件去迁就真实仓库，等于给它开后门（它可以 import 仓库里的任何东西）。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { injectCaseMarks } from './casemarks.mjs';
import { rewriteTestImports } from './paths.mjs';
import { extractContractConstants, detectImplicitTolerance, buildFidelitySection, checkFidelity, formatFidelity } from './fidelity.mjs';
import { detectGuards, buildGuardCase, describeGuards } from './guard.mjs';

export const JUDGE_SRC = `// quarry 判官 —— 只数跑出来的分数，不认说法。
// 约定：argv[2] 是 owta 递进来的产物路径；输出必须是单行 JSON {"passed","total"}。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const artifact = process.argv[2] || '';
const CASES = Number(process.env.QUARRY_CASES || 0) || __QUARRY_CASES__;

function out(passed, total, detail, fail) {
  // fail = 挂掉的用例名。进化器要拿它定向修，只给分数等于让模型盲猜；
  // 没有打点（比如老式 "N 通过 / M 失败" 汇总）就老实给空数组，不许编。
  console.log(JSON.stringify({ passed, total: total, detail: detail.slice(0, 8), fail: (fail || []).slice(0, 12) }));
  process.exit(0);
}

if (!artifact) out(0, CASES || 1, ['没有传产物路径']);
try {
  fs.copyFileSync(artifact, path.join(HERE, 'artifact.mjs'));
} catch (e) {
  out(0, CASES || 1, ['产物读不到：' + String(e.message).slice(0, 120)]);
}

// 一个单元可能被好几个测试文件覆盖（outcome 有 5 个：outcome / lane_deadline / army_outcome /
// outcome_scan / exports_check）。只搬一个文件 = 题面缺一半规格，进化产物会「隔离题满分、
// 回装打破契约」—— 2026-11-21 实测被 smelt 的单元测试闸拦下过（TTFB 45000 vs 20000）。
// 所以这里跑 cases.json 里列的全部文件，逐个数打点并汇总。
let caseFiles = ['cases.mjs'];
try {
  const j = JSON.parse(fs.readFileSync(path.join(HERE, 'cases.json'), 'utf8'));
  if (Array.isArray(j.files) && j.files.length) caseFiles = j.files;
} catch { /* 没有清单就退回单文件，老题照旧能判 */ }

function runOne(file) {
  const r = spawnSync(process.execPath, [path.join(HERE, file)], {
    cwd: HERE,
    encoding: 'utf8',
    timeout: Number(process.env.QUARRY_JUDGE_TIMEOUT || 60000),
    maxBuffer: 8 * 1024 * 1024,
  });
  const text = String(r.stdout || '') + String(r.stderr || '');
  // 优先用打点：线性测试脚本一旦崩，只有打点能告诉我们「崩之前过了几例」。
  const marks = text.match(/CASE_(PASS|FAIL) /g) || [];
  const fails = [];
  {
    const fr = /CASE_FAIL (\\S+)(?: (.+))?/g;
    let fm;
    while ((fm = fr.exec(text)) != null) {
      const name = fm[2] ? fm[1] + ': ' + String(fm[2]).trim() : fm[1];
      if (!fails.includes(name)) fails.push(name);
    }
  }
  if (marks.length > 0) {
    return { passed: marks.filter((x) => x.includes('PASS')).length, total: marks.length, fails, logged: true };
  }
  const m = /(\\d+)\\s*通过\\s*\\/\\s*(\\d+)\\s*失败/.exec(text)            // "28 通过 / 0 失败"
    || /(\\d+) passed\\s*\\/\\s*(\\d+) failed/.exec(text)                 // "15 passed / 0 failed"
    || /通过\\s*(\\d+)\\s*\\/\\s*失败\\s*(\\d+)/.exec(text);              // "全部通过：通过 12 / 失败 0"
  // node:test 的 CJS 测试输出是 TAP 汇总行
  // 上面三个正则一个都匹配不到 → 只数到 1 例或 0 例，好题被门误杀（2026-11-30 实测：
  // undici memory-cache-store 独立跑 20/20，判官却报 1 例、impl 0/1）。
  {
    const tp = /(?:^|[\s\u2139#])pass\s+(\d+)/.exec(text);
    const tf = /(?:^|[\s\u2139#])fail\s+(\d+)/.exec(text);
    if (tp) {
      const p2 = Number(tp[1]);
      const f2 = tf ? Number(tf[1]) : 0;
      return { passed: p2, total: p2 + f2, fails: fails.length ? fails : (f2 ? ['失败 ' + f2 + ' 例（TAP 汇总行）'] : []), logged: true };
    }
  }
  if (!m) {
    const tail = text.trim().split(/\\r?\\n/).slice(-4).join(' | ');
    return { passed: 0, total: 0, fails, logged: false, why: '用例没跑出分数：' + tail.slice(0, 200) };
  }
  const passed = Number(m[1]);
  const failed = Number(m[2]);
  // 有些测试自带小框架（t('用例名', fn)），失败行会打成「✗ 用例名 —— 原因」。
  // 这种文件没有逐例打点，只剩总数的话模型只会看到「失败 1 例」，等于没说哪一例
  // （2026-11-21 踩：lane_deadline 的那一条就这么被藏了一整轮）。能捞名字就捞。
  const named = [];
  const reX = /^[✗x×]\\s+(.+?)(?:\\s+[—-]{1,2}\\s+|$)/gm;
  let mx = reX.exec(text);
  while (mx) {
    const nm = String(mx[1] || '').trim();
    if (nm) named.push(nm);
    mx = reX.exec(text);
  }
  const failsNamed = named.length ? named.slice(0, 12) : (failed ? ['失败 ' + failed + ' 例（这个文件没有逐例打点）'] : []);
  return { passed, total: passed + failed, fails: failsNamed, logged: true };
}

let passedSum = 0;
let totalSum = 0;
const failAll = [];
const detail = [];
for (const f of caseFiles) {
  const one = runOne(f);
  passedSum += one.passed;
  totalSum += one.total;
  for (const x of one.fails) if (!failAll.includes(x)) failAll.push(x);
  if (!one.logged) detail.push(f + '：' + one.why);
}
if (totalSum === 0) out(0, CASES || 1, detail.length ? detail : ['所有用例文件都没跑出分数']);
detail.unshift('共 ' + caseFiles.length + ' 个用例文件，通过 ' + passedSum + '/' + totalSum);
out(passedSum, totalSum, detail, failAll);
`;

/** 把仓库测试搬成 cases.mjs：只改指向被测单元的那一行 import。 */
function copyFixtures(repoRoot, workDir) {
  const from = path.join(repoRoot, 'fixtures');
  if (!fs.existsSync(from)) return false;
  const to = path.join(path.dirname(workDir), 'fixtures');
  if (fs.existsSync(to)) return true;
  fs.cpSync(from, to, { recursive: true });
  return true;
}

/**
 * 收集单元的相对 import 闭包（只跟着 ".'" 开头的说明走，node: 与包名不管）。
 * 返回仓库内相对路径数组，被测文件自己在第一个。
 */
export function collectClosure(repo, unitRel) {
  const seen = new Set();
  const queue = [unitRel];
  const reImp = /(?:import[^'"]*from\s*|require\(\s*)(['"])([^'"]+)\1/g;
  while (queue.length) {
    const rel = queue.shift();
    if (seen.has(rel)) continue;
    seen.add(rel);
    let src = '';
    try { src = fs.readFileSync(path.join(repo, rel), 'utf8'); } catch { continue; }
    for (const m of String(src).matchAll(reImp)) {
      const spec = m[2];
      if (!spec.startsWith('.')) continue;
      const withExt = /\.(mjs|js|cjs|json)$/.test(spec) ? spec : spec + '.mjs';
      const abs = path.resolve(path.dirname(path.join(repo, rel)), withExt);
      if (!abs.startsWith(path.resolve(repo))) continue;
      queue.push(path.relative(repo, abs).split(path.sep).join('/'));
    }
  }
  return [...seen];
}
export function rewriteTest(testSource, unitRel, artifactRel) {
  const target = './' + (artifactRel || 'artifact.mjs');
  const base = path.basename(unitRel);
  const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // 匹配「引号 + 任意非引号字符 + 文件名」：只换这一段，收尾引号留给原文，导入表原样不动。
  const re = new RegExp("(['\"])[^'\"]*" + escaped);
  const lines = String(testSource).split(/\r?\n/);
  let hit = 0;
  const out = lines.map((line) => {
    if (!/^\s*import\s/.test(line)) return line;
    if (!line.includes(base)) return line;
    hit += 1;
    return line.replace(re, (mm, q) => q + target);
  });
  if (!hit) throw new Error('测试里找不到对 ' + unitRel + ' 的 import');
  return out.join('\n');
}

/** 空壳种子：导出名都在，行为都不对。这是「0 分起点」，进化才有地方可爬。 */
export function stubOf(seam) {
  const names = (seam.exports || []).filter(Boolean);
  if (!names.length) throw new Error('这个单元没有导出，切不出题');
  // CJS 单元要造 CJS 桩：undici 的 memory-cache-store 是 module.exports = class，
  // 给 ESM 桩它 import 进来是 {} —— 测试立刻 TypeError，梯度成绩全是假的（2026-11-30）。
  if (seam.cjs === true) {
    const head = '// 种子（CJS）：只有名字，没有行为。\n';
    const body = names.map((n) => 'class ' + n + ' { }').join('\n');
    const main = names[0];
    return head + body + '\nmodule.exports = ' + main + ';\n';
  }
  const head = '// 种子：只有名字，没有行为。让测试全绿就是这一题的全部要求。\n';
  return head + names.map((n) => 'export function ' + n + '() { return undefined; }').join('\n') + '\n';
}

/** 跑一次判官，拿回 { passed, total }；跑不动就返回 null（不许抛 —— 挖矿不该被一次判分失败打断）。 */
function probeJudge(dir, targetAbs) {
  try {
    const probe = spawnSync(process.execPath, [path.join(dir, 'judge.mjs'), targetAbs], { cwd: dir, encoding: 'utf8', timeout: 120000 });
    const j = JSON.parse(String(probe.stdout || '').trim().split(String.fromCharCode(10)).pop());
    if (!j || !(Number(j.total) > 0)) return null;
    return { passed: Number(j.passed) || 0, total: Number(j.total) || 0 };
  } catch (e) {
    if (process.env.PROBE_DEBUG) console.error('PROBE_DEBUG', e.message, String(e.stack).slice(0, 200));
    return null;
  }
}

/** 造一题。返回写好的 demand 目录与 demand 对象。 */
export function carve(repo, seam, workRoot, { seed = 'stub' } = {}) {
  const dir = path.join(workRoot, seam.id);
  fs.mkdirSync(dir, { recursive: true });

  const unitAbs = path.join(repo, seam.unit);
  const testAbs = path.join(repo, seam.test);
  const unitSrc = fs.readFileSync(unitAbs, 'utf8');
  const testSrc = fs.readFileSync(testAbs, 'utf8');

  // 依赖闭包：被测文件 + 它相对 import 到的本地文件，按仓库相对路径复制进题里。
  // 保持相对结构（lib/xxx.mjs）比拍平更稳 —— 单元内部的 './config.mjs' 不用改写。
  const closureNote = collectClosure(repo, seam.unit);
  for (const rel of closureNote) {
    const from = path.join(repo, rel);
    const to = path.join(dir, rel);
    try {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
    } catch {
      /* 复制失败就让它自然在判分时暴露（缺文件会报错，不会静默） */
    }
  }
  const artifactRel = seam.unit.split(path.sep).join('/');

  // 整目录搬 lib（约 1MB）：单元之间互相引用是常态，只搬直接依赖永远会漏。
  try { fs.cpSync(path.join(repo, 'lib'), path.join(dir, 'lib'), { recursive: true }); } catch {}
  // 有些测试（army_outcome）还会 import agents/ 里的通道适配层 —— 只搬 lib 会让它整份跑不起来，
  // 判官看到的就是「用例没跑出分数」，看着像模型不行，其实是题面缺目录（2026-11-21）。
  try { fs.cpSync(path.join(repo, 'agents'), path.join(dir, 'agents'), { recursive: true }); } catch {}
  // vm/ 同理（army_outcome 会 import vm/votes.mjs 验证票面）。
  try { fs.cpSync(path.join(repo, 'vm'), path.join(dir, 'vm'), { recursive: true }); } catch {}
  // 传 repo 与 testDir：只按「../lib/」剥前缀会把 ./land.mjs 这类平级写法留成死路径
  // （2026-11-20：review / labelizer 因此 impl 档整题 0 分）。
  const cases = injectCaseMarks(rewriteTestImports(testSrc, seam.unit, { repo, testDir: path.dirname(testAbs) }));
  fs.writeFileSync(path.join(dir, 'cases.mjs'), cases, 'utf8');
  // 其余测试文件也搬进来：outcome 有 4 个直接 import 它的测试，只搬主测试就等于只给了
  // 一半判据 —— 产物会「隔离题满分、回装打破契约」（2026-11-21 被 smelt 的单元测试闸拦下）。
  // 判官按 cases.json 逐个跑再汇总（见上面 JUDGE_SRC 的 runOne）。
  const extraTests = Array.isArray(seam.tests) ? seam.tests.slice(1) : [];
  const caseFiles = ['cases.mjs'];
  extraTests.forEach((rel, i) => {
    let src;
    try {
      src = fs.readFileSync(path.join(repo, rel), 'utf8');
    } catch {
      return;
    }
    const file = 'cases-' + (i + 2) + '.mjs';
    try {
      const body = injectCaseMarks(rewriteTestImports(src, seam.unit, { repo, testDir: path.dirname(path.join(repo, rel)) }));
      fs.writeFileSync(path.join(dir, file), body, 'utf8');
      caseFiles.push(file);
    } catch {
      /* 改不动就跳过：一个文件拖死整题更糟 */
    }
  });
  // 语义哨兵：只对认得出的模式生成（目前一种 mtime floor），认不出就不生成 —— 不猜。
  // 它和普通用例一样被 cases.json 列进去，由 judge.mjs 一起跑；红了就是「这条语义丢了」。
  let guardNote = '';
  try {
    const unitSrcForGuard = fs.readFileSync(path.join(dir, artifactRel), 'utf8');
    const guards = detectGuards(unitSrcForGuard);
    if (guards.length) {
      const guardSrc = buildGuardCase(guards, { artifactFile: artifactRel });
      if (guardSrc) {
        fs.writeFileSync(path.join(dir, 'cases-guard.mjs'), guardSrc, 'utf8');
        caseFiles.push('cases-guard.mjs');
        guardNote = describeGuards(guards);
      }
    }
  } catch {
    /* 哨兵生成失败不该拖死整题：它只是「多一道闸」，不是判分必需 */
  }
  if (caseFiles.length > 1) {
    fs.writeFileSync(path.join(dir, 'cases.json'), JSON.stringify({ files: caseFiles, from: extraTests, guard: guardNote || undefined }, null, 2), 'utf8');
  }
  // 有的测试会读仓库根的 fixtures/ 当样本（如 apispec.test.mjs 用 HERE/../fixtures）。
  // cases.mjs 搬进 work/<id>/ 后，那句 HERE/.. 就指到 work/ 了 —— 不把 fixtures 一起搬过来，
  // 判官只会报「用例没跑出分数」，看起来像模型不行，其实是题面缺文件（2026-11-20 白跑 600s）。
  copyFixtures(repo, dir);
  fs.writeFileSync(
    path.join(dir, 'judge.mjs'),
    JUDGE_SRC.split('__QUARRY_CASES__').join(String(seam.cases)).split("path.join(HERE, 'artifact.mjs')").join("path.join(HERE, '" + artifactRel + "')"),
    'utf8'
  );

  // 真实现自己跑一遍，拿真实总例数：seam.cases 只数了主测试文件（28），
  // 而题面现在有 4 个用例文件（58）—— baseline 用错就会归一化错，满分标准变成 28/58。
  let realTotal = seam.cases;
  const refProbe = probeJudge(dir, unitAbs);
  if (refProbe && refProbe.total > 0) realTotal = refProbe.total;
  const seedText = seed === 'impl' ? unitSrc : stubOf(seam);
  fs.writeFileSync(path.join(dir, 'seed.mjs'), seedText, 'utf8');

  // 空壳分 vs 参考分：两个数就能判断这题有没有梯度（判据在 owta/lib/gradient.mjs）。
  // 只给 total 不够 —— 「空壳都能拿一半分」的题挖出来也是白烧调用。
  const stubProbe = probeJudge(dir, path.join(dir, 'seed.mjs'));
  const refScore = refProbe && refProbe.total > 0 ? refProbe.passed / refProbe.total : null;
  const stubScore = stubProbe && stubProbe.total > 0 ? stubProbe.passed / stubProbe.total : null;

  const task = [
    '实现 ' + seam.unit + ' 里的 ' + (seam.exports || []).join(' / ') + '。',
    seam.title ? '这个单元负责：' + seam.title + '。' : '',
    '判据是它自己的测试：' + seam.test + '（' + realTotal + ' 例），必须全部通过。',
    '只写这一个文件，不要引用本仓库其它模块；导出名与调用约定必须与原实现一致。',
  ].filter(Boolean).join('\n');

  // 导出的常量 = 对外契约。测试往往只做相对比较（比如「比 STALL_MS 多 500ms」），
  // 于是字面值无处可推 —— 那不是题目难，是题面缺规格（2026-11-21 实测：STALL_MS 猜错就永远差 1 例）。
  // 题面保真（三条规矩固化在 lib/fidelity.mjs，各有回归测试）：
  //   契约常量 / 隐式容差与换算 / 判据原文 都在这里一次性生成，不再散落手写。
  const fidelityConstants = extractContractConstants(unitSrc);
  const fidelityTolerances = detectImplicitTolerance(unitSrc);
  const fidelitySection = buildFidelitySection({ constants: fidelityConstants, tolerances: fidelityTolerances });
  const fidelityContextFiles = caseFiles.map((f) => {
    try { return { path: f, text: fs.readFileSync(path.join(dir, f), "utf8") }; } catch { return { path: f, text: "" }; }
  });
  const fidelityCheck = checkFidelity({
    constants: fidelityConstants,
    tolerances: fidelityTolerances,
    testFiles: seam.tests || [],
    cases: realTotal,
    contextFiles: fidelityContextFiles,
  });
  const demand = {
    task: task + (fidelitySection ? String.fromCharCode(10) + String.fromCharCode(10) + fidelitySection : ""),
    judge: {
      cmd: 'node judge.mjs {file}',
      file: artifactRel,
      cases: realTotal,
      timeoutMs: 60000,
    },
    baseline: realTotal, // owta 会自动除以 cases → 归一化成 1.0（满分才算达标）
    // 梯度探测结果：owta 的 judgeGradient 直接消费这两个数。缺任一个就不写，让它报 unknown，别猜。
    gradient: (refScore != null && stubScore != null)
      ? { stubScore: Math.round(stubScore * 1000) / 1000, refScore: Math.round(refScore * 1000) / 1000, tolerance: 0.02 }
      : undefined,
    seed: seedText,
    // owta 的 buildMutatePrompt 支持两个字段，缺了它们模型就是在盲猜（2026-11-20 实测直落 0 分）：
    //   context —— 把「判定你的东西」原文摆进提示词（最多 3 个文件 × 4000 字）。
    //              只给测试文件名、不给内容，模型看不见期望行为，只能回空转的 patch。
    //   mutation:'rewrite' —— 种子是空壳，本来就不是「改几行」的活；走重写支才可能长出实现。
    // 题面体检：常量/隐式约定/用例文件/判据原文/例数，缺哪条就报哪条。
    fidelity: {
      verdict: fidelityCheck.verdict,
      reasons: fidelityCheck.reasons,
      counts: fidelityCheck.counts,
      constants: fidelityConstants,
      tolerances: fidelityTolerances,
    },
    context: caseFiles, // 全部用例文件都摆进提示词：只给主测试等于让模型看不见契约层判据
    mutation: 'rewrite',
  };
  if (guardNote) demand.guard = guardNote;
  fs.writeFileSync(path.join(dir, 'demand.json'), JSON.stringify(demand, null, 2) + '\n', 'utf8');
  // 体检结果打一行：warn 不拦人（题还能切），bad 会在 CLI 层提示但也不硬失败 ——
  // 判题的是判官，不是这段静态检查；它只负责让缺口可见，别抢判官的活。
  if (typeof console !== "undefined" && !process.env.QUARRY_QUIET) console.log("  " + formatFidelity(fidelityCheck));
  return { dir, demand, seed: seedText, unitSrc };
}
