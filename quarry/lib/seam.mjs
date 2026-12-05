// quarry/lib/seam.mjs —— 找脉：在真实仓库里找「可被单文件替换」的单元。
//
// 判据只有三条，全部来自代码本身，不看注释也不看作者的自我评价：
//   1. 这个单元有配套测试文件（test/<同名>.test.mjs），且测试里 import 了它；
//   2. 这套测试在**当前实现**下是全绿的（红的说明它本来就没通过，不能当判官的基线）；
//   3. 测试自己会打印「N 通过 / M 失败」—— 这是唯一能从外部数出来的分数，
//      不打印就没法给 owta 当判官（owta 只认 {"passed","total"}）。
//
// 为什么不做语法分析：依赖闭包、副作用、导出边界这些东西，最终都要落到「测试能不能跑」。
// 先跑一遍测试，比先画一张依赖图便宜，而且不会骗人。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { rewriteTestImports } from './paths.mjs';

/**
 * 用「重写后的测试」再验一次。
 * 为什么需要：有些包的测试写 `require('.')`，而 package.json 的 main 指向构建产物
 * （dlv 的 dist/dlv.js）。原样跑必然拿不到实现（2026-11-29 实测 TypeError），
 * 但重写成 require('./index.js') 后它就是一份合法判官 —— 只是得在临时文件里跑。
 */
function verifyWithRewrite(repo, testRel, unitRel) {
  let src;
  try { src = fs.readFileSync(path.join(repo, testRel), 'utf8'); } catch { return null; }
  let out;
  try {
    out = rewriteTestImports(src, unitRel, { repo, testDir: path.join(repo, path.dirname(testRel)) });
  } catch { return null; }
  if (!out || out === src) return null;
  const ext = path.extname(testRel) || '.js';
  const tmp = path.join(repo, '.seam-verify-' + Date.now().toString(36) + ext);
  try {
    fs.writeFileSync(tmp, out, 'utf8');
    return runTest(tmp, repo);
  } catch {
    return null;
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* 清不掉不影响结论 */ }
  }
}

// node --test 的机器可读摘要（别人的仓库常用这个，不打印「N 通过 / M 失败」）
const NODE_TEST_RE = /^\u2139\s*pass\s+(\d+)[\s\S]*?^\u2139\s*fail\s+(\d+)/m;
const SUMMARY_RE = /(\d+)\s*通过\s*\/\s*(\d+)\s*失败/;
const RUN_TIMEOUT_MS = 60000;

/** 一个单元文件里导出了什么（只认名字，不解析签名 —— 签名由 carve 去读注释）。 */
// CJS 导出（2026-11-30）：undici 的缓存 store 都是 module.exports = class X，
// 只认 ESM 的话这些单元会被判「没有导出，切不出题」—— 外部矿源因此全灭。
export function cjsExportsOf(source) {
  const src = String(source || "");
  const names = [];
  const push = (n) => { if (n && !names.includes(n)) names.push(n); };
  // module.exports = { a, b: c, ... }
  const obj = src.match(/module\.exports\s*=\s*\{([\s\S]{0,2000}?)\}/);
  // 末尾那个名字后面常常什么都没有（`{ A, B\n}` —— 捕获到的是 "A, B\n"，没有收尾的 `}`），
  // 旧写法要求名字后必须跟 : , } 三者之一，于是**最后一个导出永远抓不到**：
  // undici 的 `lib/web/cache/cachestorage.js` 写 `module.exports = { CacheStorage }`，
  // 解析出 0 个导出 → carve 报「这个单元没有导出，切不出题」。补 `$` 兜住末尾。
  if (obj) for (const m of obj[1].matchAll(/([A-Za-z_$][\w$]*)\s*(?::|,|\}|$)/g)) push(m[1]);
  // `{ B: c }` 里的 `c` 是**值**、不是对外名字（`{ B: c }` 只导出 B）。
  // 上面那一轮会把 c 也抓进来，导致种子多造一个不存在的符号 —— 这里把「只当过值」的名字剔掉。
  if (obj) {
    const asValue = new Set();
    const asKey = new Set();
    for (const m of obj[1].matchAll(/([A-Za-z_$][\w$]*)\s*:\s*([A-Za-z_$][\w$]*)/g)) {
      asKey.add(m[1]);
      asValue.add(m[2]);
    }
    for (const v of asValue) if (!asKey.has(v)) {
      const i = names.indexOf(v);
      if (i >= 0) names.splice(i, 1);
    }
  }
  // module.exports = class X / function x / new X()
  const one = src.match(/module\.exports\s*=\s*(?:class|function)\s+([A-Za-z_$][\w$]*)/);
  if (one) push(one[1]);
  // module.exports = <identifier>
  const ident = src.match(/module\.exports\s*=\s*([A-Za-z_$][\w$]*)\s*;?\s*$/m);
  if (ident && !["require","module","exports"].includes(ident[1])) push(ident[1]);
  // exports.foo = / module.exports.foo = 
  for (const m of src.matchAll(/(?:^|[^\w$])(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=/g)) push(m[1]);
  return names;
}

export function exportsOf(source) {
  const out = [];
  const re = /^\s*export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z_$][\w$]*)/gm;
  let m;
  while ((m = re.exec(source))) out.push(m[1]);
  // 具名导出列表：export { a, b as c } —— 只取**对外能见到的名字**（as 右侧）
  const reList = /^\s*export\s*\{([^}]+)\}/gm;
  while ((m = reList.exec(source))) {
    for (const part of String(m[1]).split(',')) {
      const seg = part.trim();
      if (!seg) continue;
      const asMatch = /\bas\s+([A-Za-z_$][\w$]*)\s*$/.exec(seg);
      const name = asMatch ? asMatch[1] : seg.replace(/\s+as\s+.*$/, '').trim();
      if (/^[A-Za-z_$][\w$]*$/.test(name) && !out.includes(name)) out.push(name);
    }
  }
  // export default function/class NAME —— 默认导出也带名字时把它算进导出集
  const reDef = /^\s*export\s+default\s+(?:async\s+)?(?:function|class)\s+([A-Za-z_$][\w$]*)/gm;
  while ((m = reDef.exec(source))) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

/** 跑一个测试文件，读出它自报的分数。跑不起来 = 不是候选，不是错误。 */
// 扫描会把每个测试文件都跑一遍，243 个文件 ≈ 150s。测试内容没变就没必要重跑 ——
// 用内容哈希做缓存（不是 mtime，避免 checkout 后全部失效）。
const TEST_CACHE = '.seam-test-cache.json';
function cachedRunTest(testAbs, cwd) {
  const cpath = path.join(cwd, TEST_CACHE);
  let store = {};
  try { store = JSON.parse(fs.readFileSync(cpath, 'utf8')) || {}; } catch { store = {}; }
  let key = '';
  try { key = crypto.createHash('sha256').update(fs.readFileSync(testAbs)).digest('hex'); } catch { return runTest(testAbs, cwd); }
  if (store[key]) return { ...store[key], cached: true };
  const r = runTest(testAbs, cwd);
  try { store[key] = r; fs.writeFileSync(cpath, JSON.stringify(store)); } catch { /* 缓存写不进去不影响结果 */ }
  return r;
}

export function runTest(testAbs, cwd) {
  const r = spawnSync(process.execPath, [testAbs], {
    cwd,
    encoding: 'utf8',
    timeout: RUN_TIMEOUT_MS,
    maxBuffer: 8 * 1024 * 1024,
  });
  let text = String(r.stdout || '') + '\n' + String(r.stderr || '');
  let m = SUMMARY_RE.exec(text);
  let exit = r.status;
  if (!m) {
    // 别人的仓库多数用 node --test：换一种跑法再取一次分（判分仍是它自己的断言）
    const r2 = spawnSync(process.execPath, ['--test', testAbs], {
      cwd,
      encoding: 'utf8',
      timeout: RUN_TIMEOUT_MS,
      maxBuffer: 8 * 1024 * 1024,
    });
    text = String(r2.stdout || '') + '\n' + String(r2.stderr || '');
    exit = r2.status;
    m = NODE_TEST_RE.exec(text);
    if (!m) {
      // 第三种：npm 包常见的「纯 assert」测试（esre / plimit 这类，用 node:assert 直接抛）。
      // 它不打印任何计数，但退出码是**它自己的断言**给的 —— 只能整包二分：绿=1 例通过，红=0。
      // 这种判官比带计数的弱（不知道它内部有几条断言），标 weak 让上层自己决定要不要用来否决。
      const plain = spawnSync(process.execPath, [testAbs], { cwd, encoding: 'utf8', timeout: RUN_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 });
      if (plain.status === 0) return { ok: true, weak: true, reason: 'green（纯 assert，1 例）', pass: 1, fail: 0, exit: 0 };
      const red = /AssertionError|Error:|Expected values|actual:|expected:/i.test(String(plain.stdout || '') + String(plain.stderr || ''));
      if (red) return { ok: false, weak: true, reason: 'red（纯 assert）', pass: 0, fail: 1, exit: plain.status == null ? 1 : plain.status };
      return { ok: false, reason: '测试既不打印「N 通过 / M 失败」，也不是 node --test 格式', pass: 0, fail: 0 };
    }
  }
  const pass = Number(m[1]);
  const fail = Number(m[2]);
  return { ok: fail === 0 && pass > 0, reason: fail === 0 ? 'green' : 'red', pass, fail, exit };
}

/** 测试文件里对被测单元的 import 语句（原样保留，carve 要用它改路径）。 */
export function importOfTest(testSource, unitRel) {
  const base = path.basename(unitRel);
  for (const line of String(testSource).split(/\r?\n/)) {
    if (!/^\s*import\s/.test(line) && !/require\(\s*['"]/.test(line)) continue;
    if (line.includes(base)) return line.trim();
    // 包根自引用：require('.') / require('./') 就是在要这个包自己的 main 源码
    if (/require\(\s*['"]\.\/?['"]\s*\)/.test(line)) return line.trim();
  }
  return null;
}

/**
 * 扫一个仓库，返回候选单元（默认只看 lib/）。
 * 只用 fs + child_process，零依赖 —— 这个工具要能被单独拿走。
 */
/** 递归收 dir 下的 .mjs/.js（返回相对 dir 的路径，正斜杠），深度上限防跑飞。 */
function walkCode(root, base = root, depth = 0, out = []) {
  if (depth > 6) return out;
  let names = [];
  try {
    names = fs.readdirSync(base, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const d of names) {
    const abs = path.join(base, d.name);
    if (d.isDirectory()) {
      if (d.name === 'node_modules' || d.name.startsWith('.')) continue;
      walkCode(root, abs, depth + 1, out);
    } else if (d.name.endsWith('.mjs') || d.name.endsWith('.js')) {
      out.push(path.relative(root, abs).split(path.sep).join('/'));
    }
  }
  return out;
}

export function findSeams(repo, { dirs = ['lib'], limit = 200 } = {}) {
  const out = [];
  // 一个单元可能被好几个测试文件覆盖（outcome 有 5 个）。只搬 test/<stem>.test.mjs 会让题面
  // 缺掉契约层判据 → 产物在隔离题里满分、回装打破真实契约（2026-11-21 被 smelt 闸拦下）。
  const testPool = [];
  try {
    const td = path.join(repo, 'test');
    for (const rel of walkCode(td)) {
      const relInTest = rel.split(path.sep).join('/');
      testPool.push({ rel: 'test/' + relInTest, abs: path.join(td, rel) });
    }
  } catch { /* 没有 test/ 就只认主测试文件 */ }
  // 测试文件 → 它 import 了哪些 basename。一次性扫完，之后按 basename 反查，
  // 这样不依赖 `test/<stem>.test.js` 这种命名（undici 是 test/util/date.js，npm 包是根级 test.js）。
  const IMP_RE = /(?:import[^'"]*from\s*|require\(\s*|import\(\s*)(['"])([^'"]+)\1/g;
  const testsByBase = new Map();
  for (const t of testPool) {
    let src = '';
    try { src = fs.readFileSync(t.abs, 'utf8'); } catch { continue; }
    if (src.length > 400 * 1024) continue; // 巨型测试文件跳过（它不是判官，是集成套件）
    for (const m of src.matchAll(IMP_RE)) {
      const spec = m[2];
      if (!spec.startsWith('.')) continue;
      const base0 = path.basename(spec).replace(/\.(mjs|cjs|js|ts)$/, '');
      // 包根自引用（require('.')) 认成 index —— 大多数包源码就叫 index.js
      const base = base0 === '' || base0 === '.' ? 'index' : base0;
      if (!testsByBase.has(base)) testsByBase.set(base, []);
      const arr = testsByBase.get(base);
      if (!arr.includes(t.rel)) arr.push(t.rel);
    }
  }
  // 被筛掉的候选（以及为什么）—— 挂到返回数组的 skipped 属性上，便于排查「矿为什么变小了」。
  const skipped = [];
  // 把「哪些文件算单元、它的测试叫什么」收成一个工作清单，两种布局都往里填：
  //   lib 布局（undici 这类）：lib/<x>.js  + test/<x>.test.js
  //   根级包布局（esre / plimit 这类 npm 包）：index.js + test.js（纯 assert）
  const work = [];
  for (const dir of dirs) {
    const abs = path.join(repo, dir);
    let names = [];
    try {
      names = walkCode(abs);
    } catch {
      continue;
    }
    for (const name of names) {
      const unitRel = path.join(dir, name).split(path.sep).join('/');
      const stem = path.basename(name).replace(/\.(mjs|js|ts|cjs)$/, '');
      const tests = testsByBase.get(stem) || [];
      if (!tests.length) continue;
      work.push({ unitRel, stem, testRels: tests.slice(0, 3) });
    }
  }
  if (work.length === 0) {
    // 根级包布局（esre / plimit 这类）：main 字段 > index.js > index.mjs，测试认根级 test.js
    let mainRel = '';
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));
      const m = typeof pkg.main === 'string' ? pkg.main : '';
      if (m && /\.(mjs|js|cjs)$/.test(m) && fs.existsSync(path.join(repo, m))) mainRel = m;
    } catch { /* 没有 package.json 就靠下面兜底 */ }
    if (!mainRel) mainRel = ['index.js', 'index.mjs', 'index.cjs'].find((f) => fs.existsSync(path.join(repo, f))) || '';
    const stem = mainRel ? path.basename(mainRel).replace(/\.(mjs|js|cjs)$/, '') : '';
    const rootTests = (testsByBase.get(stem) || [])
      .concat(['test.js', 'test.mjs', 'index.test.js', 'test/index.mjs', 'test/index.js'].filter((f) => fs.existsSync(path.join(repo, f))));
    const uniq = [...new Set(rootTests)].slice(0, 3);
    if (mainRel && uniq.length) work.push({ unitRel: mainRel.split(path.sep).join('/'), stem, testRels: uniq, rootLayout: true });
  }
  {
    for (const item of work) {
      if (out.length >= limit) { out.skipped = skipped; return out; }
      const { unitRel, stem, testRels } = item;
      const unitAbs = path.join(repo, unitRel);
      // 一个单元可能有好几个测试覆盖它：取第一个能跑绿的那个当主判官。
      let testRel = '';
      let r = null;
      for (const cand of testRels) {
        const candAbs = path.join(repo, cand);
        let src0;
        try { src0 = fs.readFileSync(candAbs, 'utf8'); } catch { continue; }
        // 判官必须真的 import 这个单元 —— 否则「按 basename 反查」会把
        // lib/web/fetch/index.js 配到 test/cache-interceptor/cache-tests-worker.mjs 这种无关文件上，
        // 切出来的题看着能跑、其实是拿别人的测试题型，分数毫无意义（2026-11-30 实测）。
        // 更硬的判据：测试源码里必须真的出现这个单元的相对路径。
        // importOfTest 会按 basename 猜，undici 那种 test/cache-interceptor/cache-tests-worker.mjs
        // 就被配到了 lib/web/fetch/index.js 上（测试里根本没有 fetch）—— 这种题切出来分数无意义。
        if (!String(src0).replace(/\\/g, '/').includes(unitRel)) continue;
        if (!importOfTest(src0, unitRel)) continue;
        // 扫描阶段不跑测试：243 个测试文件各 spawn 一次 node ≈ 150s，这是 seam 慢的唯一原因。
        // 绿不绿改成惰性判断（判官真被选上时才跑），扫描只做静态分析。
        // 扫描阶段默认不实跑测试：243 个测试文件各 spawn 一次 node ≈ 129 s，而这件事
        // assay 在挖矿时本来就要做（而且做得更准：它跑实现与空壳两次）。扫描只做静态判断。
        // 想恢复「扫描即验绿」，设 SEAM_VERIFY=1（缓存仍生效）。
        const rr = process.env.SEAM_VERIFY === '1'
          ? cachedRunTest(candAbs, repo)
          : { ok: true, weak: false, unverified: true, reason: '未验（交给 assay 判）', pass: null, fail: null };
        if (rr.ok) { testRel = cand; r = rr; break; }
        // 原样跑不绿时，试「重写后的测试」（包根 require('.') 这类）
        const rr2 = verifyWithRewrite(repo, cand, unitRel);
        if (rr2 && rr2.ok) { testRel = cand; r = rr2; break; }
        if (!r) r = rr;
      }
      if (!testRel || !r) continue;
      const testAbs = path.join(repo, testRel);
      let unitSrc;
      let testSrc;
      try {
        unitSrc = fs.readFileSync(unitAbs, 'utf8');
        testSrc = fs.readFileSync(testAbs, 'utf8');
      } catch {
        continue;
      }
      const imp = importOfTest(testSrc, unitRel);
      if (!imp) continue;
      // r 已在上面挑判官时定下（且必为 ok）；这里不再跑第二遍，避免同一测试被执行两次。
      // 依赖闭包：单元自己 import 的仓库内本地文件会一起搬进题里（2026-11-20）。
      let depsRel = [];
      // 单文件依赖闸：隔离目录里只放这一个产物，所以测试不许再 import 别的本地文件。
      // 只认相对路径；指向包名/node: 内置的不算依赖（它们哪儿都有）。
      {
        const deps = new Set();
        // 两侧都查：测试的依赖 + 被测文件自己的依赖。
        // 只查测试会放过 outcome/review 这类「测试干净、自己却 import 了 ./config.mjs」的单元（2026-11-20 实测）。
        const reImp = /(?:import[^'"]*from\s*|require\(\s*)(['"])([^'"]+)\1/g;
        for (const [src, baseDir] of [[testSrc, path.dirname(testAbs)], [unitSrc, path.dirname(unitAbs)]]) {
          for (const m of String(src || '').matchAll(reImp)) {
            const spec = m[2];
            if (!spec.startsWith('.')) continue;
            const withExt = /\.(mjs|js|cjs)$/.test(spec) ? spec : spec + '.mjs';
            deps.add(path.resolve(baseDir, withExt));
          }
        }
        deps.delete(path.resolve(repo, unitRel));
        // 仓库内的相对依赖允许了：把闭包一起搬进题里（2026-11-20）。
        // 只有「逃出仓库」的依赖才拒 —— 那是真搬不走，搬了也跑不起来。
        const outside = [...deps].filter((p) => !p.startsWith(path.resolve(repo)));
        if (outside.length > 0) {
          skipped.push({
            unit: unitRel,
            why: '依赖跑到仓库外了：' + outside.map((p) => String(p).slice(-40)).slice(0, 2).join(', '),
          });
          continue;
        }
        depsRel = [...deps].map((p) => path.relative(repo, p).split(path.sep).join('/'));
        }
      // 「单文件自洽」：测试除了被测单元与它的依赖闭包之外，不许再 import 别的仓库内文件。
      // 不自洽的典型（2026-11-29 实测 nanoid）：测试同时 import ../index.js 与 ../url-alphabet/x.js，
      // 切题只替换一个文件 → 现实现直接 0/34，mine 只能判「判官不可信」。提前算出来，省一次模型调用。
      const testOnly = new Set();
      {
        const reImp2 = /(?:import[^'"]*from\s*|require\(\s*)(['"])([^'"]+)\1/g;
        for (const m of String(testSrc || '').matchAll(reImp2)) {
          const spec = m[2];
          if (!spec.startsWith('.')) continue;
          const withExt = /\.(mjs|js|cjs)$/.test(spec) ? spec : spec + '.mjs';
          const rel = path.relative(repo, path.resolve(path.dirname(testAbs), withExt)).split(path.sep).join('/');
          testOnly.add(rel);
        }
      }
      const selfContained = [...testOnly].every((rel) => rel === unitRel || depsRel.includes(rel));
      const head = unitSrc.split(/\r?\n/).find((l) => /^\/\/\s*\S/.test(l)) || '';
      out.push({
        id: stem,
        unit: unitRel,
        test: testRel,
        // 所有直接 import 这个单元的测试文件（第一个永远是主测试）。
        tests: (() => {
          const list = [testRel];
          for (const t of testPool) {
            if (t.rel === testRel) continue;
            let src;
            try { src = fs.readFileSync(t.abs, 'utf8'); } catch { continue; }
            if (importOfTest(src, unitRel)) list.push(t.rel);
          }
          return list;
        })(),
        cases: Number.isFinite(r.pass) ? r.pass + r.fail : null,
        pass: r.pass,
        // weak=true：判官只能整包二分（纯 assert、不打印计数）。上层要不要用它否决，自己决定。
        weak: r.weak === true,
        selfContained,
        layout: item.rootLayout ? 'root' : 'lib',
        exports: (() => { const e = exportsOf(unitSrc); return e.length ? e : cjsExportsOf(unitSrc); })(),
        cjs: /module\.exports|(?:^|[^\w$])exports\./.test(unitSrc),
        // CJS 支线未完成（用例文件/产物必须是 .cjs），先标出来，让上层别把它当可挖候选
        unsupported_cjs: /module\.exports|(?:^|[^\w$])exports\./.test(unitSrc),
        importLine: imp,
        bytes: Buffer.byteLength(unitSrc, 'utf8'),
        deps: depsRel,
        title: head.replace(/^\/\/\s*/, '').replace(/^[^—]*——\s*/, '').slice(0, 80),
      });
    }
  }
  out.skipped = skipped;
  return out;
}
