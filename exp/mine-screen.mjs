// 筛矿器：一个仓库值不值得挖，不看行数，看「测试能不能绑定到一个模块」。
// 上一轮手工数出 undici 可跑 88% 但严格绑定只有 7.5%，且那 4 个都挖过了 —— 收入为零。
// 这个工具把那次手工统计固化，回答一个问题：**挖这个仓库，净增几个能当尺子的模块？**
//
// 判据（都不依赖跑测试，纯静态，秒级）：
//   framework  —— 测试引了 ava/mocha/jest/tap/uvu → 本机没装，不赌
//   测试文件    —— 位于名为 test 的目录下，或文件名是 test.js/tests.js/*.test.*/*.spec.*
//   package    —— 出现 require('.') / require('..') / from '.' / from '..' → 打整包，绑不到单模块
//   bindings   —— 收集它对 ../lib/... 或 ./xxx 的引用，取模块路径（去掉 .js 与 index）
//   分类：strict（恰好 1 个模块且不打整包）/ package（打整包）/ framework / unknown
//
// 用法：node exp/mine-screen.mjs [--root _external] [--json] [--limit 3]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const FRAMEWORKS = ['ava', 'mocha', 'jest', 'tap', 'uvu', 'vitest', 'expect.js', 'chai', 'expect', 'should'];
const SKIP_DIRS = new Set(['node_modules', '.git', '.arena', '.graft', '.atw', 'coverage', 'dist', 'build']);

function arg (name, dflt) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}
const ROOT_DIR = path.resolve(ROOT, arg('--root', '_external'));
const AS_JSON = process.argv.includes('--json');

function walk (dir, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      walk(p, out);
    } else if (e.isFile()) {
      out.push(p);
    }
  }
  return out;
}

function isTestFile (abs) {
  const base = path.basename(abs);
  const parent = path.basename(path.dirname(abs));
  if (base === 'test.js' || base === 'tests.js' || base === 'test.mjs' || base === 'tests.mjs') return true;
  if (base.indexOf('.test.') >= 0 || base.indexOf('.spec.') >= 0) return true;
  return parent === 'test' || parent === 'tests' || parent === '__tests__';
}

function specsOf (text) {
  // 不用正则，避免反斜杠在 heredoc / shell 里被吃（这个仓里踩过 7 次）。
  const found = [];
  const lines = text.split(String.fromCharCode(10));
  for (const line of lines) {
    const t = line.trim();
    if (t.indexOf('//') === 0) continue;
    for (const kw of ['require(', 'from ']) {
      let idx = t.indexOf(kw);
      while (idx >= 0) {
        const rest = t.slice(idx + kw.length).trimStart();
        const q = rest[0];
        if (q === '"' || q === "'") {
          const end = rest.indexOf(q, 1);
          if (end > 1) found.push(rest.slice(1, end));
        }
        idx = t.indexOf(kw, idx + kw.length);
      }
    }
  }
  return found;
}

function normalizeModule (spec) {
  let s = spec;
  while (s.startsWith('./')) s = s.slice(2);
  if (s.endsWith('.js') || s.endsWith('.mjs') || s.endsWith('.cjs')) s = s.slice(0, s.lastIndexOf('.'));
  if (s.endsWith('/index')) s = s.slice(0, -6);
  return s;
}

function classify (file) {
  const text = fs.readFileSync(file, 'utf8');
  const specs = specsOf(text);
  let framework = specs.find((s) => FRAMEWORKS.includes(s.split(String.fromCharCode(47))[0])) || '';
  // describe/it 全局（mocha 风格）也是框架依赖：本机没装就跑不起来
  if (!framework && (text.indexOf('describe(') >= 0 || text.indexOf('it(') >= 0)) framework = 'mocha-style';
  const wholePackage = specs.some((s) => s === '.' || s === '..' || s === './' || s === '../');
  const modules = new Set();
  for (const s of specs) {
    if (s.startsWith('./') || s.startsWith('../')) {
      if (s === '.' || s === '..' || s === './' || s === '../') continue;
      const norm = normalizeModule(s.split('../lib/').join('').split('./').join(''));
      if (norm) modules.add(norm);
    }
  }
  let kind = 'unknown';
  if (framework) kind = 'framework';
  else if (wholePackage) kind = 'package';
  else if (modules.size === 1) kind = 'strict';
  else if (modules.size > 1) kind = 'multi';
  return { file: path.relative(ROOT, file), framework, wholePackage, modules: [...modules], kind };
}


// ---- 可运行性筛查（2026-12-06 加）----
// 静态绑得上不等于本机跑得起来：真服务器、TS、伪时钟、fixture 目录、环境变量
// 这五类都会让「可收割 88% / 可绑定 7.5%」那条落差继续骗人。这里把它们显式列出来。
const BLOCK_PATTERNS = [
  ['server', ['createServer(', 'http.listen(', 'server.listen(', 'fastify(', 'express(', 'net.createServer(', 'MockAgent(', 'serve(']],
  ['ts', ['require("typescript")', "require('typescript')", 'ts-node', '.ts"', ".ts'"]],
  ['fake-timers', ['useFakeTimers', 'install(', '@sinonjs/fake-timers', 'mock.timers']],
  ['fixtures', ['./fixtures', '../fixtures', "require('./utils')", "require('./helper')"]],
  ['env', ['process.env.', 'skipIf(', 'onlyOn(']],
];
function blockersOf (text) {
  const hits = [];
  for (const [name, needles] of BLOCK_PATTERNS) {
    if (needles.some((n) => text.indexOf(n) >= 0)) hits.push(name);
  }
  return hits;
}
function assertCount (text) {
  let n = 0;
  for (const kw of ['assert(', 'assert.ok(', 'assert.equal(', 'assert.deepEqual(', 'assert.strictEqual(', 'assert.deepStrictEqual(', 'assert.match(', 't.ok(', 'ok(']) {
    let i = text.indexOf(kw);
    while (i >= 0) { n += 1; i = text.indexOf(kw, i + kw.length); }
  }
  return n;
}
function minedNames (root) {
  const dir = path.join(root, 'dispatch', 'mines');
  try {
    return new Set(fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name));
  } catch { return new Set(); }
}

function srcCount (dir) {
  // 单文件库：仓库根只有 index.js / <name>.js 这类可执行源码，此时 require('.') 就是引那个模块。
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isFile()) continue;
    if (!/.(js|mjs|cjs)$/.test(e.name)) continue;
    if (isTestFile(path.join(dir, e.name))) continue;
    n++;
  }
  return n;
}
function nameMatch (testFile, moduleName) {
  const tb = path.basename(testFile).replace(/.(js|mjs|cjs)$/, ' ').trim();
  const mb = moduleName.split('/').pop();
  if (!tb || !mb) return false;
  return tb === mb || tb.indexOf(mb) >= 0 || mb.indexOf(tb) >= 0;
}
const MINED = minedNames(ROOT);

function screenRepo (dir) {
  const files = walk(dir).filter(isTestFile);
  const single = srcCount(dir) === 1;
  const rows = files.map((f) => {
    const r = classify(f);
    if (r.kind === 'package' && single) {
      r.kind = 'strict';
      r.wholePackage = false;
      r.modules = [path.basename(dir)];
      r.note = '单文件库：入口就是模块本身';
    }
    r.nameMatch = r.kind === 'strict' ? (single || nameMatch(r.file, r.modules[0] || '')) : false;
    {
      const text = fs.readFileSync(f, 'utf8');
      r.blockers = blockersOf(text);
      r.asserts = assertCount(text);
      r.mined = r.modules.some((m) => MINED.has(String(m).split('/').pop()));
      // 还能当尺子的下限：至少 3 条断言，且模块不是脚本/隐藏目录（`scripts/release`、`.url-alphabet` 这类
      // 形状上「绑得上」，当判官却没意义 —— 第一版没这条，候选表前五条有四条是噪声）。
      const mod = String(r.modules[0] || '');
      const junk = mod.startsWith('.') || mod.indexOf('scripts/') === 0;
      r.bindable = r.kind === 'strict' && r.blockers.length === 0 && !r.mined && r.asserts >= 3 && !junk;
    }
    return r;
  });
  const by = (k) => rows.filter((r) => r.kind === k).length;
  return {
    repo: path.basename(dir),
    testFiles: files.length,
    strict: by('strict'),
    multi: by('multi'),
    pkg: by('package'),
    framework: by('framework'),
    unknown: by('unknown'),
    named: rows.filter((r) => r.nameMatch).length,
    bindable: rows.filter((r) => r.bindable).length,
    rows,
  };
}

if (!fs.existsSync(ROOT_DIR)) {
  console.log('没有这个目录：' + ROOT_DIR);
  process.exit(3);
}

const repos = fs.readdirSync(ROOT_DIR, { withFileTypes: true })
  .filter((e) => e.isDirectory() && !SKIP_DIRS.has(e.name))
  .map((e) => path.join(ROOT_DIR, e.name));

const results = repos.map(screenRepo).filter((r) => r.testFiles > 0);

if (AS_JSON) {
  console.log(JSON.stringify({ root: path.relative(ROOT, ROOT_DIR), screens: results }, null, 2));
  process.exit(0);
}

console.log('筛 ' + path.relative(ROOT, ROOT_DIR) + '：' + results.length + ' 个仓库有测试');
console.log('');
console.log('  仓库            测试文件  strict  multi  整包  框架  结论');
console.log('  （named = 模块名与测试名对得上，这类才真能当判官）');
for (const r of results) {
  const verdict = r.named > 0 ? '有矿（' + r.named + ' 个同名可绑定）' : (r.strict > 0 ? '弱（' + r.strict + ' 个不同名）' : '换仓');
  const pad = (s, n) => String(s).padEnd(n);
  console.log('  ' + pad(r.repo, 16) + pad(r.testFiles, 9) + pad(r.strict, 8) + pad(r.multi, 7) + pad(r.pkg, 6) + pad(r.framework, 6) + verdict);
}
console.log('');
console.log('  strict = 只引 1 个模块且不打整包（能直接当尺子）');
console.log('  整包   = require(\'.\')/require(\'..\')（跑得再绿也绑不到单模块）');

const totalNamed = results.reduce((n, r) => n + r.named, 0);
const totalStrict = results.reduce((n, r) => n + r.strict, 0);
const totalBindable = results.reduce((n, r) => n + r.bindable, 0);
console.log('');
console.log('  合计 named ' + totalNamed + ' 个（同名可绑定）· strict ' + totalStrict + ' 个（含不同名）');
console.log('');

// 第二张表：绑得上 ≠ 本机跑得起来。这一节回答的是「净增几把能用的尺子」。
const cand = [];
for (const r of results) for (const row of r.rows) if (row.bindable) cand.push({ repo: r.repo, ...row });
cand.sort((a, b) => b.asserts - a.asserts);
console.log('  可直接当尺子（strict + 无阻塞 + 没挖过）：' + cand.length + ' 个 · 合计约 ' + cand.reduce((n, c) => n + c.asserts, 0) + ' 条断言');
if (cand.length) {
  console.log('  仓库            测试文件                        模块                        约断言');
  const pad = (s, n) => String(s).padEnd(n);
  for (const c of cand.slice(0, 12)) {
    console.log('  ' + pad(c.repo, 16) + pad(c.file.replace(/^_external.[^/]+.[^/]+./, ''), 32) + pad(c.modules[0] || '', 28) + c.asserts);
  }
} else {
  console.log('  （没有新候选：所有能绑的都挖过了 —— 这与「_external 侧 8603 条断言零收割」是同一件事的两面）');
}
const blockedRows = results.flatMap((r) => r.rows).filter((r) => r.kind === 'strict' && r.blockers.length > 0);
if (blockedRows.length) {
  const why = new Map();
  for (const r of blockedRows) for (const b of r.blockers) why.set(b, (why.get(b) || 0) + 1);
  console.log('');
  console.log('  绑得上但跑不起来的（按阻塞原因）：' + [...why].map(([k, v]) => k + ' ' + v).join(' · '));
}
console.log('');
console.log('  判据：strict = 只引 1 个模块 · 阻塞 = server/ts/fake-timers/fixtures/env · mined = 已有矿脉同名');
console.log('  这就是「换矿脉能净增多少把尺子」的答案。');
