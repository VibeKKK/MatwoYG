// quarry/lib/paths.mjs —— 把测试里的本地 import 全部改指向题内的 lib/。
//
// 为什么整目录搬：单元互相引用是常态（lanesnap 引 lanes + models，models 又引别的一串）。
// 只搬「被测文件自己 import 到的那几个」永远会漏 —— 漏在测试侧、漏在多行 import、
// 漏在函数里的动态 import。整目录搬一次 1MB，比逐个补依赖靠谱得多。
import fs from 'node:fs';
import path from 'node:path';

const NL = String.fromCharCode(10);

/**
 * 把 testSource 里所有「指向仓库 lib/ 的相对 import」改写成 './lib/<x>'。
 * 认多行 import（import { \n a,\n } from './x.mjs'）与 require()。
 *
 * 两种都能认：
 *   '../lib/x.mjs'（从 test/ 看上去的仓库 lib）→ './lib/x.mjs'
 *   './x.mjs'（测试与 lib 平级的旧写法）→ './lib/x.mjs'，但**只在这两个候选位置里
 *   真正存在 lib 版本时才改**，否则会把 './fixtures/x.mjs' 之类的误伤（2026-11-20：
 *   review 的 case 用 './land.mjs'、labelizer 用 '../lib/blind-objective.mjs'，
 *   旧实现只改后者、前者残留成死路径，impl 档整题 0 分）。
 */
export function rewriteTestImports(testSource, unitRel, opts = {}) {
  const src = String(testSource);
  const unitBase = path.basename(unitRel);
  const repo = opts.repo || null;
  const testDir = opts.testDir || (repo ? path.join(repo, 'test') : null);
  const exists = (p) => {
    try {
      return !!p && fs.existsSync(p);
    } catch {
      return false;
    }
  };
  const re = /(import\s+[^;]*?from\s*|import\s*\(\s*|require\(\s*)(['"])([^'"]+)\2/g;
  // 单元所在的目录前缀（'lib' / 'src' / '' 根级包）。旧实现把 'lib/' 写死，
  // 于是根级包（nanoid 的 index.js、esre 的 index.js）永远切不出题（2026-11-29 实测）。
  const unitDir = path.posix.dirname(String(unitRel).split(path.sep).join('/'));
  const inUnitDir = (rel) => (unitDir === '.' || unitDir === '' ? !rel.startsWith('test/') : rel.startsWith(unitDir + '/'));
  const dirAbs = unitDir === '.' || unitDir === '' ? repo : repo ? path.join(repo, unitDir) : null;
  let hits = 0;
  const out = src.replace(re, (mm, lead, q, spec) => {
    if (!spec.startsWith('.')) return mm;
    // 候选零：包根自引用 require('.') / require('./') —— 指向源码文件本身。
    // 旧实现直接放过，于是 dlv 这类「main 指向 dist/、源码在 index.js」的包在隔离目录里
    // require('.') 拿到空对象（2026-11-29 实测：TypeError: delve is not a function）。
    if (spec === '.' || spec === './') {
      hits += 1;
      return lead + q + './' + String(unitRel).split(path.sep).join('/') + q;
    }
    // 候选一：按「测试在 test/ 下」解析（../lib/x.mjs → lib/x.mjs）
    const norm = path.posix.normalize(spec.replace(/^\.\.\//, '').replace(/^\.\//, ''));
    if (inUnitDir(norm)) {
      hits += 1;
      return lead + q + './' + norm + q;
    }
    // 候选二：按「测试与单元目录平级」解析（./x.mjs → lib/x.mjs 或 根/x.mjs），只在盘上真有才改
    if (!testDir || !dirAbs) return mm;
    const asSibling = path.resolve(testDir, spec);
    const asUnitDir = path.resolve(dirAbs, path.basename(spec));
    const tryList = [asSibling, asUnitDir];
    for (const cand of tryList) {
      if (!exists(cand)) continue;
      const rel = path.relative(repo, cand).split(path.sep).join('/');
      if (!inUnitDir(rel)) continue;
      hits += 1;
      return lead + q + './' + rel + q;
    }
    return mm;
  });
  // 第二遍：new URL('../lib/x', import.meta.url) 也是路径，同样要改。
  const out2 = rewriteUrlSpecifiers(out, (spec) => {
    const n1 = path.posix.normalize(spec.replace(/^[.][.]\//, '').replace(/^[.]\//, ''));
    if (inUnitDir(n1)) { hits += 1; return './' + n1; }
    if (!testDir || !dirAbs) return null;
    for (const cand of [path.resolve(testDir, spec), path.resolve(dirAbs, path.basename(spec))]) {
      if (!exists(cand)) continue;
      const rel = path.relative(repo, cand).split(path.sep).join('/');
      if (!inUnitDir(rel)) continue;
      hits += 1; return './' + rel;
    }
    return null;
  });
  if (!hits) {
    throw new Error('测试里找不到对单元目录（' + unitDir + '/）的 import，切不出题：' + unitBase);
  }
  return liftRootAnchor(out2);
}

/**
 * 第三遍：`const here = path.dirname(fileURLToPath(import.meta.url))` + `const root = path.join(here, '..')`。
 *
 * 原测试住在仓库 `test/` 下，所以 `..` 正好是仓库根；搬进题库后 cases-*.mjs 就躺在
 * 题目根目录，`..` 会跑到 `work/` 去。2026-11-21 实测代价：ledger 有一例去读
 * `work/lib/fanout-run.mjs`（不存在）当场 ENOENT 崩掉 —— refScore 被压到 0.982，
 * 于是这道题被判成「满分不可达」，看上去像题坏了，其实是路径少退了一层。
 */
export function liftRootAnchor(src) {
  const s = String(src);
  const hereVar = (/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*path\.dirname\(\s*fileURLToPath\(\s*import\.meta\.url\s*\)\s*\)/.exec(s) || [])[1];
  if (!hereVar) return s;
  const h = hereVar.replace(/\$/g, String.fromCharCode(92) + '$');
  const q = '[\'"]';
  // a) path.join(here, '..', 其余...) → path.join(here, 其余...)
  const reRest = new RegExp('path\\.(join|resolve)\\(\\s*' + h + '\\s*,\\s*' + q + '\\.\\.' + q + '\\s*,\\s*', 'g');
  let out = s.replace(reRest, (mm, fn) => 'path.' + fn + '(' + hereVar + ', ');
  // b) path.join(here, '..') → here
  const reOnly = new RegExp('path\\.(join|resolve)\\(\\s*' + h + '\\s*,\\s*' + q + '\\.\\.' + q + '\\s*\\)', 'g');
  out = out.replace(reOnly, () => hereVar);
  return out;
}


/**
 * 第二遍：new URL(相对路径, import.meta.url) 这种「读源码断言」的写法。
 * 2026-11-20 实测：review 的 case 用它读被改文件的原文，路径不改就指到题外，
 * 整题 40 例全崩（判 0/1），看上去像「实现写坏了」，其实是题面缺个路径。
 */
function rewriteUrlSpecifiers(src, rewriteSpec) {
  // 手扫引号：把所有引号里的「相对路径」都交给 rewriteSpec 决定要不要改。
  // 覆盖 new URL(...)、readFileSync(...)、模板字符串里的路径，也覆盖 import 语句（幂等）。
  let out = "";
  let i = 0;
  while (i < src.length) {
    const ch = src.charAt(i);
    if (ch === String.fromCharCode(39) || ch === String.fromCharCode(34)) {
      const q = ch;
      let j = i + 1;
      let buf = "";
      while (j < src.length && src.charAt(j) !== q) { buf += src.charAt(j); j += 1; }
      if (j < src.length) {
        const next = buf.startsWith(".") ? rewriteSpec(buf) : null;
        out += q + (next || buf) + q;
        i = j + 1;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** 判官/种子用不到，但留一个：把题里的 artifact 路径算成相对 lib 的名字。 */
export function artifactRelOf(unitRel) {
  return unitRel.split(path.sep).join('/');
}
