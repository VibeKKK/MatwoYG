// 外部判据（external judge）：把一个**别人的仓库**里的单元做成 owta 能吃的题，
// 判分完全由这个仓库自己的测试给 —— 不是我写的断言。
//
// 与 carve 的区别：carve 把测试改写成「N 通过 / M 失败」的自报格式；
// 这里测试原样搬过来（可以保留 tspl/mocha/node:test 任意风格），由 judge.mjs 去解析
// `node --test` 的摘要。所以分数第一次来自我改不了的地方。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const REQ = /(?:require\(\s*|from\s*)(['"])(\.{1,2}\/[^'"]+)\1/g;

/** 收一个文件的仓库内依赖（相对路径，无扩展名也试） */
function localDeps(src, fromRel) {
  const out = new Set();
  for (const m of String(src).matchAll(REQ)) {
    const spec = m[2];
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec));
    const cands = [base, base + '.js', base + '.mjs', base + '.cjs', base + '/index.js'];
    for (const c of cands) out.add(c);
  }
  return [...out];
}

function copyTree(repo, rel, dir, seen = new Set()) {
  if (seen.has(rel)) return;
  seen.add(rel);
  const from = path.join(repo, rel);
  if (!fs.existsSync(from) || !fs.statSync(from).isFile()) return;
  const to = path.join(dir, rel);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  const src = fs.readFileSync(from, 'utf8');
  for (const d of localDeps(src, rel)) copyTree(repo, d, dir, seen);
}

/** 解析 node --test 摘要 */
export function parseNodeTest(text) {
  const p = /^\u2139\s*pass\s+(\d+)/m.exec(text || '');
  const f = /^\u2139\s*fail\s+(\d+)/m.exec(text || '');
  if (!p) return null;
  const pass = Number(p[1]);
  const fail = f ? Number(f[1]) : 0;
  return { pass, fail, total: pass + fail };
}

/**
 * 把一个外部单元做成题目目录。
 * @param {object} o
 * @param {string} o.repo  外部仓库绝对路径
 * @param {string} o.unit  单元相对路径，如 lib/util/timers.js
 * @param {string[]} o.tests 测试相对路径，如 ['test/timers.js']
 * @param {string} o.dir   题目目录（会被清空重建）
 * @param {string[]} o.modules 需要一起搬的 node_modules 子包（如 ['@matteo.collina/tspl']）
 */
export function prepareExternal({ repo, unit, tests, dir, modules = [] }) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });

  const unitSrc = fs.readFileSync(path.join(repo, unit), 'utf8');
  // 1) 单元 + 它的仓库内闭包
  copyTree(repo, unit, dir);
  // 2) 测试 + 它们的仓库内闭包
  for (const t of tests) copyTree(repo, t, dir);
  // 3) 测试需要的外部包：传 'all' 就把整个 node_modules 搬过去（外部仓库的测试常有多层依赖，173MB 本地拷贝约 2-4 秒）
  if (modules === 'all') {
    const nm = path.join(repo, 'node_modules');
    if (fs.existsSync(nm)) fs.cpSync(nm, path.join(dir, 'node_modules'), { recursive: true });
  } else
  for (const m of modules) {
    const from = path.join(repo, 'node_modules', m);
    if (!fs.existsSync(from)) continue;
    const to = path.join(dir, 'node_modules', m);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.cpSync(from, to, { recursive: true });
  }

  // 3b) package.json 必须一起搬：仓库的 "type" 决定 .js 是 CJS 还是 ESM（漏了会让 require 直接报错）
  const pkg = path.join(repo, 'package.json');
  if (fs.existsSync(pkg)) fs.copyFileSync(pkg, path.join(dir, 'package.json'));

  // 4) 种子：只有导出名，没有行为
  const seed = `${seedOf(unitSrc, unit, path.join(dir, unit))}\n`;
  fs.writeFileSync(path.join(dir, 'seed.mjs'), seed);

  // 5) judge：原样跑仓库自己的测试
  const testArgs = tests.map((t) => JSON.stringify(t)).join(', ');
  fs.writeFileSync(
    path.join(dir, 'judge.mjs'),
    `// 判官 = 外部仓库自己的测试，原样执行，不掺任何自定义断言。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const HERE = path.dirname(decodeURIComponent(new URL(import.meta.url).pathname).replace(/^\\/([A-Za-z]:)/, '$1'));
const artifact = process.argv[2];
const TARGET = ${JSON.stringify(unit)};
const dest = path.join(HERE, TARGET);
fs.copyFileSync(artifact, dest);
const files = [${testArgs}];
let pass = 0, fail = 0, raw = '';
for (const f of files) {
  const r = spawnSync(process.execPath, ['--test', f], { cwd: HERE, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024 });
  raw += String(r.stdout || '') + String(r.stderr || '');
}
// 汇总行优先；套件中途抛错时没有汇总行，退回「按名字去重数勾叉」，别把已过的算成没过的。
const OK_MARK = String.fromCharCode(10004);
const NG_MARK = String.fromCharCode(10006);
const SELF = path.basename(files[0] || "x").split(".")[0];
const okNames = [];
const failNames = [];
for (const line of raw.split(String.fromCharCode(10))) {
  const isOk = line.indexOf(OK_MARK) >= 0;
  const isNg = !isOk && line.indexOf(NG_MARK) >= 0;
  if (!isOk && !isNg) continue;
  const mark = isOk ? OK_MARK : NG_MARK;
  let name = line.slice(line.indexOf(mark) + 1).trim();
  const cut = name.lastIndexOf(" (");
  if (cut > 0) name = name.slice(0, cut).trim();
  if (!name || name === SELF) continue;
  if (name.endsWith(":")) continue;
  const bucket = isOk ? okNames : failNames;
  if (!bucket.includes(name)) bucket.push(name);
}
// 汇总行用 indexOf 解析，不写正则（模板里两层转义已经坑过一次）。
const S_INFO = String.fromCharCode(8505);
let sumPass = null, sumFail = null;
for (const line of raw.split(String.fromCharCode(10))) {
  const t = line.trim();
  if (t.indexOf(S_INFO) !== 0) continue;
  const ip = t.indexOf("pass "), iff = t.indexOf("fail ");
  if (ip >= 0) { const n = parseInt(t.slice(ip + 5), 10); if (!isNaN(n)) sumPass = n; }
  else if (iff >= 0) { const n = parseInt(t.slice(iff + 5), 10); if (!isNaN(n)) sumFail = n; }
}
pass = sumPass === null ? okNames.length : sumPass;
fail = sumFail === null ? failNames.length : sumFail;
if (sumPass === null) { console.error("[judge] 套件没打汇总行，按去重勾叉计数：" + pass + " 过 / " + fail + " 挂"); }
// 分母用题目固定的例数（demand.json 里的 cases），不然套件中途挂掉会变成 3/9 = 0.33，
// 比「3/14 = 0.21」虚高，进化会误以为改动有价值。
let TOTAL = 0;
try { TOTAL = Number(JSON.parse(fs.readFileSync(path.join(HERE, "demand.json"), "utf8")).judge.cases) || 0; } catch {}
const total = Math.max(pass + fail, TOTAL, 1);
console.log(JSON.stringify({ passed: pass, total: total, fail: failNames.slice(0, 12), detail: { pass: pass, fail: fail } }));
`
  );

  // 6) 先跑一次基线：真实现必须全绿，种子必须掉分
  const run = (artifact) => {
    const r = spawnSync(process.execPath, ['judge.mjs', artifact], { cwd: dir, encoding: 'utf8', timeout: 180000 });
    const line = String(r.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || '';
    try {
      return JSON.parse(line);
    } catch {
      return { passed: -1, total: 0, raw: String(r.stdout || '') + String(r.stderr || '') };
    }
  };
  const pristine = path.join(dir, '__ref' + path.extname(unit));
  fs.copyFileSync(path.join(dir, unit), pristine);
  const refScore = run(pristine);
  const stubScore = run(path.join(dir, 'seed.mjs'));
  // 恢复真实现：题目目录里必须留原版，否则下次进来看到的是空壳
  fs.copyFileSync(pristine, path.join(dir, unit));

  const demand = {
    task: `按 test/ 里的测试重写 ${unit}：测试不能改，函数名与导出结构要和原来一致。`,
    judge: { cmd: 'node judge.mjs {file}', file: unit, cases: refScore.total || 1, timeoutMs: 180000 },
    baseline: refScore.total || 1,
    gradient: {
      stubScore: refScore.total > 0 ? Number((stubScore.passed / refScore.total).toFixed(3)) : 0,
      refScore: 1,
      tolerance: 0.02,
    },
    seed: seed,
    context: tests.map((t) => ({ path: t, text: fs.readFileSync(path.join(repo, t), 'utf8') })),
    mutation: 'rewrite',
    source: { repo: path.basename(repo), unit, tests },
  };
  fs.writeFileSync(path.join(dir, 'demand.json'), JSON.stringify(demand, null, 2));
  return { dir, demand, refScore, stubScore };
}

/** 从源码里抽导出名，生成只有壳的种子 */
function seedOf(src, unitRel, probeAbs) {
  const names = new Set();
  for (const m of String(src).matchAll(/^\s*export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
  // CJS 的导出名不靠猜：直接 require 一次读真实 Object.keys。
  if (probeAbs && String(unitRel).endsWith('.js')) {
    const r = spawnSync(process.execPath, ['-e', 'try{console.log(JSON.stringify(Object.keys(require(process.argv[1]))))}catch(e){process.exit(3)}', probeAbs], { encoding: 'utf8', timeout: 20000 });
    if (r.status === 0) {
      try { for (const n of JSON.parse(String(r.stdout).trim())) names.add(n); } catch {}
    }
  }
  for (const m of String(src).matchAll(/^\s*exports\.([A-Za-z_$][\w$]*)\s*=/gm)) names.add(m[1]);
  const ext = path.extname(unitRel);
  const head = '// 种子：只有名字，没有行为。让外部仓库自己的测试全绿，就是这一题的全部要求。';
  if (ext === '.js') {
    return head + '\nmodule.exports = { ' + [...names].map(function (n) { return n + ': function ' + n + '() { return undefined }'; }).join(', ') + ' }\n';
  }
  return head + '\n' + [...names].map(function (n) { return 'export function ' + n + '() { return undefined }'; }).join('\n') + '\n';
}
