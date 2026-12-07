// lib/oracle-density.mjs —— 缺口①「判官密度」的度量层（2026-12-02）。
//
// 问题的原话：MG 有 644 个 mjs、9.4 万行，外部真值只有 1 条。
// 20 万行工程需要的不是"再多写点测试"，而是**每条源码背后有多密的可核验断言**。
// 所以先把它做成一个可测量的数：断言 / 千行源码，并分清「谁写的判官」：
//   · internal = 仓库自带的测试（自己出题自己判，规模一大必然失守）
//   · external = 别的仓库带来的判据（矿脉 _external/<repo>、外部测试文件）
//
// 这一层只"量"，不"判"：它不评价测试写得好不好，只回答三个可数的问题：
//   1. 有多少源码行、多少断言、密度多少
//   2. 哪些模块一行断言都没有（最该先补的地方）
//   3. 这些判官里，有多少是"别人的尺子"
import fs from 'node:fs';
import path from 'node:path';

export const DENSITY_CONTRACT = 'atwo-density/1';

const SRC_EXT = /\.(?:mjs|js|cjs|ts)$/i;
const TEST_DIR_HINT = /(^|\/)(test|tests|__tests__|spec)(\/|$)/i;
const TEST_FILE_HINT = /\.(?:test|spec)\.[cm]?js$/i;

// 断言形态：node:assert 家族 + node:test 的 t.* + 常见 BDD 的 expect/assert。
// 只认"会真的抛错"的调用；console.log 这种不算。
const ASSERT_RE = /\b(?:assert(?:\.\w+)?|expect|t\.(?:ok|is|not|deepEqual|deepStrictEqual|equal|strictEqual|throws|throwsAsync|fail|snapshot))\s*\(/g;

const WEAK_RE = /(?:snapshot|toMatchSnapshot|unverified|smoke)/i;

// 递归收集文件；跳过 node_modules / .git / 产物目录 / 矿脉工作副本。
// 2026-12-02：第一次跑把 `quarry/work/*`（undici 的源码副本）算进了本仓源码，
// 量出 905,423 行 —— 那不是 MG 的代码，是矿脉的临时工作区。产物目录必须排除，
// 否则「密度」这个数会被自己的中间产物稀释掉。
const SKIP_SEG = /^(node_modules|\.git|\.atw|\.arena|\.graft|dist|build|coverage|\.probe|snap|\.tmp|work)$/i;
const SKIP_PREFIX = /^(quarry\/work|_external|dispatch\/cand|\.atw)\//i;

function walk(root, out = [], depth = 0) {
  if (depth > 12) return out;
  let ents = [];
  try { ents = fs.readdirSync(root, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(root, e.name);
    const r = path.relative(root, p).replace(/\\/g, '/');
    if (SKIP_PREFIX.test(r + (e.isDirectory() ? '/' : ''))) continue;
    if (e.isDirectory()) {
      if (SKIP_SEG.test(e.name)) continue;
      walk(p, out, depth + 1);
    } else if (e.isFile()) out.push(p);
  }
  return out;
}

const rel = (root, p) => path.relative(root, p).replace(/\\/g, '/');

/** 一个文件里数断言；同时返回"弱判据"占比的信号。 */
export function countAsserts(text) {
  const hits = String(text || '').match(ASSERT_RE) || [];
  const weak = WEAK_RE.test(String(text || '')) ? 1 : 0;
  return { asserts: hits.length, weak };
}

/** 从测试文件的 import/require 里抽出它测的是哪些源码文件（相对仓库根的路径）。 */
export function testedTargets(testAbs, root, text) {
  const targets = new Set();
  const src = String(text || '');
  for (const m of src.matchAll(/(?:from\s+|require\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
    const abs = path.resolve(path.dirname(testAbs), m[1]);
    const candidates = [abs, abs + '.mjs', abs + '.js', abs + '.cjs', abs + '.ts', path.join(abs, 'index.mjs')];
    for (const c of candidates) {
      if (fs.existsSync(c) && SRC_EXT.test(c)) {
        const r = rel(root, c);
        if (!TEST_FILE_HINT.test(r)) targets.add(r);
        break;
      }
    }
  }
  return [...targets];
}

/**
 * 量一个仓库的判官密度。
 * @param {string} repo 仓库根（绝对或相对 cwd）
 * @param {{externalRoots?: string[]}} opts externalRoots：额外算作「外部尺子」的目录前缀
 */
/**
 * 判官来源分栏（2026-12-05）。
 *
 * 为什么必须机器算而不是靠人记得：「外部占比 10%」这个数只有在**自造判官被明确排除**
 * 时才有意义。而「自造」以前靠我写字时记得标 `source:'self'`，一旦忘标，
 * 自评就会冒充外部证据 —— 那是审计里最贵的一类错（自己给自己发证书）。
 * 这里用**结构**判，不看心情：
 *   - 矿脉目录里有 `upstream/` → 判官是别人写的（external）
 *   - 只有 `drive.*`/`judge.*` 没有 `upstream/` → 判官是我们自己写的（self）
 * 例数按 drive 里的 `check(` 计数（我们的写法），upstream 按断言数。
 */
export function scanJudgeSources(repo) {
  const root = path.resolve(repo);
  const minesDir = path.join(root, 'dispatch', 'mines');
  const out = {
    contract: DENSITY_CONTRACT,
    external: { mines: [], cases: 0 },   // 只数上游测试里的断言（别人写的尺子）
    self: { mines: [], cases: 0 },       // 只数我们 drive 里的 check()（自己写的尺子）
    mixed: [],                            // 两者都有的矿：外部证 + 自造补充
    none: [],
    mutation: { measured: 0, cases: 0, killed: 0, withSurvivors: 0, worst: null },
  };
  if (!fs.existsSync(minesDir)) return out;
  let ents = [];
  try { ents = fs.readdirSync(minesDir, { withFileTypes: true }); } catch { return out; }

  // 「有牙」证据：exp/mutate.mjs 跑过的杀死率记在 gradient.json 的 mutation 字段。
  // 条数多不等于有牙，所以密度报表必须把这两个数字分栏，不能只报条数。
  const mutationOf = (dir) => {
    try {
      const g = JSON.parse(fs.readFileSync(path.join(dir, 'gradient.json'), 'utf8'))
      const m = g && g.mutation
      if (!m || typeof m.killRate !== 'number') return null
      // 字段名历史上不统一：exp/mutate.mjs 写 counted，手写 gradient 用 cases。
      // 只认一个会让分子对、分母小（曾报出 116% 的杀死率）。
      const counted = typeof m.counted === 'number' ? m.counted : (typeof m.cases === 'number' ? m.cases : 0)
      // 分子不许超分母：gradient 可能是旧读数（后来补了断言），那也要如实按「至少 cases 条」算。
      return { killRate: m.killRate, killed: m.killed || 0, counted: Math.max(counted, m.killed || 0), survivors: (m.survivors || []).length }
    } catch { return null }
  }

  const upstreamAsserts = (dir) => {
    let n = 0;
    const walkUp = (d, depth) => {
      if (depth > 4) return;
      let list = [];
      try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of list) {
        const full = path.join(d, e.name);
        if (e.isDirectory()) {
          if (e.name === 'node_modules' || e.name === '.git') continue;
          walkUp(full, depth + 1);
          continue;
        }
        if (!/\.(m?js|cjs)$/.test(e.name)) continue;
        let text = '';
        try { text = fs.readFileSync(full, 'utf8'); } catch { continue; }
        const ca = countAsserts(text);
        n += typeof ca === 'number' ? ca : (ca && ca.asserts) || 0;
      }
    };
    walkUp(dir, 0);
    return n;
  };

  for (const e of ents) {
    if (!e.isDirectory()) continue;
    const dir = path.join(minesDir, e.name);
    const upDir = path.join(dir, 'upstream');
    const hasUpstream = fs.existsSync(upDir);
    const drive = ['drive.cjs', 'drive.mjs', 'drive.js']
      .map((n) => path.join(dir, n))
      .find((p) => fs.existsSync(p));
    if (!hasUpstream && !drive) { out.none.push(e.name); continue; }

    let driveCases = 0;
    if (drive) {
      let text = '';
      try { text = fs.readFileSync(drive, 'utf8'); } catch { text = ''; }
      // 断言写法两种：`check(` 与 `ok(`（不同时期写的 drive 用了不同名字，口径必须都认）
      driveCases = (text.match(/^\s*(?:check|ok)\(/gm) || []).length;
    }
    const upCases = hasUpstream ? upstreamAsserts(upDir) : 0;
    const mut = mutationOf(dir);
    if (mut) {
      out.mutation.measured++
      out.mutation.cases += mut.counted
      out.mutation.killed += mut.killed
      if (mut.survivors > 0) out.mutation.withSurvivors++
      if (mut.killRate < 1 && (!out.mutation.worst || mut.killRate < out.mutation.worst.killRate)) {
        out.mutation.worst = { id: e.name, killRate: mut.killRate }
      }
    }

    if (hasUpstream && driveCases) {
      // 混合矿：外部证 + 自造补充。两条轴各自计数，别让「有 upstream」把自造部分洗成外部。
      out.mixed.push({ id: e.name, upstream: upCases, drive: driveCases });
      out.external.cases += upCases;
      out.self.cases += driveCases;
      continue;
    }
    if (hasUpstream) {
      out.external.mines.push({ id: e.name, cases: upCases });
      out.external.cases += upCases;
    } else {
      out.self.mines.push({ id: e.name, cases: driveCases });
      out.self.cases += driveCases;
    }
  }
  return out;
}

export function densityOf(repo, opts = {}) {
  const root = path.resolve(repo);
  if (!fs.existsSync(root)) return { ok: false, contract: DENSITY_CONTRACT, reason: '仓库不存在：' + root };
  const files = walk(root);
  const srcFiles = files.filter((f) => SRC_EXT.test(f) && !TEST_FILE_HINT.test(rel(root, f)) && !TEST_DIR_HINT.test(rel(root, f)));
  const testFiles = files.filter((f) => SRC_EXT.test(f) && (TEST_FILE_HINT.test(rel(root, f)) || TEST_DIR_HINT.test(rel(root, f))));

  const externals = (opts.externalRoots || []).map((x) => x.replace(/\\/g, '/'));
  // 2026-12-03：外部占比一直显示 0，不是因为没有外部真值，而是口径只认 `_external/`。
  // 我们真正的尺子住 `dispatch/mines/<id>/upstream/**`（10 把 / 268 用例）——
  // 度量不认识它，等于把缺口①的主指标读成 0。`upstream/node_modules` 已被 SKIP_SEG 排除。
  const isMined = (r) => /^dispatch\/mines\/[^/]+\/upstream\//.test(r);
  const isExternal = (r) => externals.some((p) => r === p || r.startsWith(p.replace(/\/$/, '') + '/')) || /^_external\//.test(r) || isMined(r);

  let srcLines = 0; const srcMeta = [];
  for (const f of srcFiles) {
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    const lines = text.split('\n').length;
    srcLines += lines;
    srcMeta.push({ file: rel(root, f), lines });
  }

  let asserts = 0; let weakFiles = 0; let extAsserts = 0; let extTests = 0;
  const covered = new Set();
  const perTest = [];
  for (const f of testFiles) {
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    const { asserts: n, weak } = countAsserts(text);
    asserts += n; if (weak) weakFiles += 1;
    const r = rel(root, f);
    if (isExternal(r)) { extAsserts += n; extTests += 1; }
    for (const t of testedTargets(f, root, text)) covered.add(t);
    perTest.push({ file: r, asserts: n, weak: !!weak, targets: testedTargets(f, root, text) });
  }

  const testedSrc = srcMeta.filter((m) => covered.has(m.file));
  const untested = srcMeta
    .filter((m) => !covered.has(m.file) && m.lines >= 50)
    .sort((a, b) => b.lines - a.lines)
    .slice(0, 12);

  const scanExt = (rootDir) => {
    let files = 0; let asr = 0;
    const walk = (dir, depth) => {
      if (depth > 6) return;
      let ents = [];
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name === "node_modules" || e.name === ".git") continue;
          walk(full, depth + 1);
          continue;
        }
        const rel = path.relative(rootDir, full).split(path.sep).join("/");
        const parts = rel.split(String.fromCharCode(47));
        const base = parts[parts.length - 1];
        const inTestDir = parts.indexOf("test") >= 0;
        const looksTest = inTestDir || base.endsWith(".test.js") || base.endsWith(".test.mjs") || base.endsWith(".test.cjs") || base.endsWith(".spec.js");
        if (!looksTest) continue;
        let text = "";
        try { text = fs.readFileSync(full, "utf8"); } catch { continue; }
        const ca = countAsserts(text);
        files += 1;
        asr += (typeof ca === "number" ? ca : (ca && typeof ca.asserts === "number" ? ca.asserts : 0));
      }
    };
    walk(rootDir, 0);
    return { files, asserts: asr };
  };
  const dirExt = { files: 0, asserts: 0 };
  for (const r of externals) { const one = scanExt(r); dirExt.files += one.files; dirExt.asserts += one.asserts; }
  const k = srcLines / 1000 || 1;
  const minedFiles = perTest.filter((t) => isMined(t.file || t)).length;
  const externalDirFiles = extTests - minedFiles;
  const judges = scanJudgeSources(root);
  const judgeTotal = judges.external.cases + judges.self.cases;
  return {
    ok: true,
    contract: DENSITY_CONTRACT,
    repo: root,
    src: { files: srcMeta.length, lines: srcLines },
    tests: { files: perTest.length, asserts, weakFiles, externalFiles: extTests, externalAsserts: extAsserts, externalMined: minedFiles, externalDir: dirExt.files, externalDirAsserts: dirExt.asserts },
    coverage: { srcFilesWithTests: testedSrc.length, ratio: srcMeta.length ? testedSrc.length / srcMeta.length : 0 },
    density: {
      assertsPerKLines: +(asserts / k).toFixed(2),
      externalPerKLines: +(extAsserts / k).toFixed(2),
      // 「别人写的尺子」占比：0 = 全是自评，1 = 全是外部判据
      externalShare: asserts ? +(extAsserts / asserts).toFixed(3) : 0,
    },
    judges: {
      // 有 upstream 的矿 = 外部证据可用（纯外部 + 混合），混合矿同时贡献自造例数
      externalMines: judges.external.mines.length + judges.mixed.length,
      externalCases: judges.external.cases,
      selfMines: judges.self.mines.length + judges.mixed.length,
      selfCases: judges.self.cases,
      mixedMines: judges.mixed.length,
      noJudge: judges.none.length,
      selfShare: judgeTotal ? +(judges.self.cases / judgeTotal).toFixed(3) : 0,
      mutation: {
        measuredMines: judges.mutation.measured,
        counted: judges.mutation.cases,
        killed: judges.mutation.killed,
        killRate: judges.mutation.cases ? +(judges.mutation.killed / judges.mutation.cases).toFixed(3) : null,
        withSurvivors: judges.mutation.withSurvivors,
        worst: judges.mutation.worst,
      },
      detail: judges,
    },
    untestedTop: untested,
    testsTop: perTest.sort((a, b) => b.asserts - a.asserts).slice(0, 8),
  };
}

export function formatDensity(d) {
  if (!d || !d.ok) return '✗ ' + ((d && d.reason) || '量不出来');
  const L = [];
  L.push('判官密度 · ' + path.basename(d.repo));
  L.push('  源码   ' + d.src.files + ' 个文件 / ' + d.src.lines + ' 行');
  L.push('  测试   ' + d.tests.files + ' 个文件 / ' + d.tests.asserts + ' 条断言（弱判据文件 ' + d.tests.weakFiles + ' 个）');
  L.push('  密度   ' + d.density.assertsPerKLines + ' 断言/千行（外部 ' + d.density.externalPerKLines + '）');
  L.push('  外部   ' + d.tests.externalFiles + ' 个测试文件 / ' + d.tests.externalAsserts + ' 条断言，占比 ' + Math.round(d.density.externalShare * 100) + '%');
  L.push("        其中搬来的 " + (d.tests.externalMined||0) + " 个（dispatch/mines/*/upstream，已收割进矿脉）· 外部仓 " + (d.tests.externalDir||0) + " 个测试文件 / " + (d.tests.externalDirAsserts||0) + " 条断言（_external/*，未收割，不计入上面占比）");
  if (d.judges) {
    L.push('  判官   ' + d.judges.externalMines + ' 座有外部证据 / ' + d.judges.externalCases + ' 例 · ' +
      d.judges.selfMines + ' 座含自造断言 / ' + d.judges.selfCases + ' 例' +
      (d.judges.mixedMines ? '（其中 ' + d.judges.mixedMines + ' 座混合）' : '') +
      (d.judges.noJudge ? ' · ' + d.judges.noJudge + ' 座没有判官' : '') +
      '｜自造占例数 ' + Math.round(d.judges.selfShare * 100) + '%');
    const mu = d.judges.mutation
    if (mu && mu.measuredMines) {
      L.push('  有牙   ' + mu.measuredMines + ' 座测过变异 · 杀死率 ' +
        (mu.killRate === null ? '—' : Math.round(mu.killRate * 100) + '%') +
        ' (' + mu.killed + '/' + mu.counted + ')' +
        (mu.withSurvivors ? ' · 有存活变异 ' + mu.withSurvivors + ' 座' : ' · 全部有牙') +
        (mu.worst ? '｜最弱 ' + mu.worst.id + ' ' + Math.round(mu.worst.killRate * 100) + '%' : ''))
    }
  }
  L.push('  覆盖   ' + d.coverage.srcFilesWithTests + '/' + d.src.files + ' 个源码文件有测试（' + Math.round(d.coverage.ratio * 100) + '%）');
  if (d.untestedTop.length) {
    L.push('  最该先补（≥50 行且零断言）：');
    for (const u of d.untestedTop.slice(0, 6)) L.push('    · ' + u.file + '（' + u.lines + ' 行）');
  }
  L.push('  判据：外部占比 0 = 全是自评；密度低 + 覆盖低 = 这仓库还不能交给进化环');
  return L.join('\n');
}
