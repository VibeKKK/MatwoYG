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

const SUMMARY_RE = /(\d+)\s*通过\s*\/\s*(\d+)\s*失败/;
const RUN_TIMEOUT_MS = 60000;

/** 一个单元文件里导出了什么（只认名字，不解析签名 —— 签名由 carve 去读注释）。 */
export function exportsOf(source) {
  const out = [];
  const re = /^\s*export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z_$][\w$]*)/gm;
  let m;
  while ((m = re.exec(source))) out.push(m[1]);
  return out;
}

/** 跑一个测试文件，读出它自报的分数。跑不起来 = 不是候选，不是错误。 */
export function runTest(testAbs, cwd) {
  const r = spawnSync(process.execPath, [testAbs], {
    cwd,
    encoding: 'utf8',
    timeout: RUN_TIMEOUT_MS,
    maxBuffer: 8 * 1024 * 1024,
  });
  const text = String(r.stdout || '') + '\n' + String(r.stderr || '');
  const m = SUMMARY_RE.exec(text);
  if (!m) return { ok: false, reason: '测试没打印「N 通过 / M 失败」', pass: 0, fail: 0 };
  const pass = Number(m[1]);
  const fail = Number(m[2]);
  return { ok: fail === 0 && pass > 0, reason: fail === 0 ? 'green' : 'red', pass, fail, exit: r.status };
}

/** 测试文件里对被测单元的 import 语句（原样保留，carve 要用它改路径）。 */
export function importOfTest(testSource, unitRel) {
  const base = path.basename(unitRel);
  for (const line of String(testSource).split(/\r?\n/)) {
    if (!/^\s*import\s/.test(line)) continue;
    if (!line.includes(base)) continue;
    return line.trim();
  }
  return null;
}

/**
 * 扫一个仓库，返回候选单元（默认只看 lib/）。
 * 只用 fs + child_process，零依赖 —— 这个工具要能被单独拿走。
 */
export function findSeams(repo, { dirs = ['lib'], limit = 200 } = {}) {
  const out = [];
  // 一个单元可能被好几个测试文件覆盖（outcome 有 5 个）。只搬 test/<stem>.test.mjs 会让题面
  // 缺掉契约层判据 → 产物在隔离题里满分、回装打破真实契约（2026-11-21 被 smelt 闸拦下）。
  const testPool = [];
  try {
    const td = path.join(repo, 'test');
    for (const n of fs.readdirSync(td)) {
      if (n.endsWith('.mjs')) testPool.push({ rel: 'test/' + n, abs: path.join(td, n) });
    }
  } catch { /* 没有 test/ 就只认主测试文件 */ }
  // 被筛掉的候选（以及为什么）—— 挂到返回数组的 skipped 属性上，便于排查「矿为什么变小了」。
  const skipped = [];
  for (const dir of dirs) {
    const abs = path.join(repo, dir);
    let names = [];
    try {
      names = fs.readdirSync(abs).filter((n) => n.endsWith('.mjs'));
    } catch {
      continue;
    }
    for (const name of names) {
      if (out.length >= limit) { out.skipped = skipped; return out; }
      const unitRel = path.join(dir, name).split(path.sep).join('/');
      const stem = name.replace(/\.mjs$/, '');
      const testRel = path.join('test', stem + '.test.mjs').split(path.sep).join('/');
      const unitAbs = path.join(repo, unitRel);
      const testAbs = path.join(repo, testRel);
      if (!fs.existsSync(testAbs)) continue;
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
      const r = runTest(testAbs, repo);
      if (!r.ok) continue;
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
        cases: r.pass + r.fail,
        pass: r.pass,
        exports: exportsOf(unitSrc),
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
