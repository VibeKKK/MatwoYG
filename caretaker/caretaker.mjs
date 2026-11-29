// caretaker/caretaker.mjs —— 守仓人：把「给真实仓库持续产改动」这件手工活变成队列。
//
// 为什么是它：MG 缺的不是能力，是**每天都有东西可干**。仓库自带测试就是外部真值，
// 锁住 pin 就不可篡改；候选改动（死引用 / 缺测试的导出 / 声明未装的依赖）全部机械可判，
// 不需要人写判据，也不需要模型打分。
//
// 三个家族（都是「机器能指出行号」的那类，不猜意图）：
//   docs    文档代码块 import 了不存在的文件 —— 读者照抄必挂
//   mutant  导出没被任何测试提到 —— 变异杀死率为 0 的天然缺口
//   deps    package.json 声明了但没装 / 装了但没人用的依赖
//
// 纪律：
//   1) 只读仓库，不动一个字节（产 PR 是下一步的事，且只在本地克隆里）
//   2) 只报有行号的证据，报不出行号的不进队列
//   3) 一条候选一个 family，便于按家族算「值不值得派」
//
// 用法：
//   node caretaker/caretaker.mjs plan [--repo <id>] [--limit N] [--json]
//   node caretaker/caretaker.mjs status [--json]
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const REPOS_FILE = path.join(HERE, 'repos.json');
const WORK = path.join(HERE, 'work');

const SKIP_DIR = new Set([
  'node_modules', '.git', '.arena', 'o', 'out', '_probe', 'work', 'dist', 'build',
  '.next', 'coverage', '.cache', 'tmp', 'temp', '.idea', '.vscode',
  // `.atw` 里是历史 fanout 产物（每个子会话的 md 原文）。它长得像文档、其实是记录，
  // 扫进来会一次性贡献几十条「示例引用了不存在的文件」—— 噪声压过真信号。
  '.atw',
]);
const CODE_EXT = ['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx'];

function log(...a) { process.stdout.write(a.map(String).join(' ') + String.fromCharCode(10)); }

function loadRepos() {
  const j = JSON.parse(fs.readFileSync(REPOS_FILE, 'utf8'));
  const rows = Array.isArray(j.repos) ? j.repos : [];
  return rows.map((r) => ({
    id: String(r.id || ''),
    label: String(r.label || r.id || ''),
    path: String(r.path || '').replace(/\\/g, '/'),
    pin: String(r.pin || ''),
    families: Array.isArray(r.families) ? r.families.map(String) : ['docs', 'mutant', 'deps'],
    tests: String(r.tests || 'test'),
    src: String(r.src || 'lib'),
  })).filter((r) => r.id && r.path);
}

function walk(dir, acc, depth, maxDepth) {
  if (depth > maxDepth) return acc;
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of ents) {
    if (e.name.startsWith('.') && e.name !== '.') { if (SKIP_DIR.has(e.name)) continue; }
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIR.has(e.name)) continue;
      walk(p, acc, depth + 1, maxDepth);
    } else if (e.isFile()) {
      acc.push(p);
    }
  }
  return acc;
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

function relOf(repo, file) { return path.relative(repo.path, file).replace(/\\/g, '/'); }

// ---------- family: docs ----------
const FENCE_RE = /^[ \t]*```([A-Za-z0-9_+-]*)[ \t]*$/;
const REQ_RE = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
const IMP_RE = /(?:from\s*|import\s*\(\s*|^\s*import\s+)['"]([^'"]+)['"]/g;

function scanDocs(repo) {
  const findings = [];
  const mds = walk(repo.path, [], 0, 3).filter((f) => /\.md$/i.test(f) && !relOf(repo, f).startsWith('caretaker/'));
  for (const md of mds) {
    const text = readText(md);
    if (!text.includes('```')) continue;
    const lines = text.split(/\r?\n/);
    let inBlock = false;
    let lang = '';
    let blockStart = 0;
    for (let i = 0; i < lines.length; i++) {
      const m = FENCE_RE.exec(lines[i]);
      if (m) {
        if (!inBlock) { inBlock = true; lang = (m[1] || '').toLowerCase(); blockStart = i + 1; }
        else { inBlock = false; lang = ''; }
        continue;
      }
      if (!inBlock) continue;
      if (!['js', 'javascript', 'mjs', 'cjs', 'ts'].includes(lang)) continue;
      const specs = [];
      for (const re of [REQ_RE, IMP_RE]) {
        re.lastIndex = 0;
        let mm;
        while ((mm = re.exec(lines[i])) !== null) specs.push(mm[1]);
      }
      for (const spec of specs) {
        if (!spec.startsWith('.')) continue; // 裸包名不判（可能是运行时依赖）
        const target = path.resolve(path.dirname(md), spec);
        const cands = [target, target + '.js', target + '.mjs', target + '.cjs', target + '.ts',
          path.join(target, 'index.js'), path.join(target, 'index.mjs')];
        if (!cands.some((c) => { try { return fs.statSync(c).isFile(); } catch { return false; } })) {
          findings.push({
            family: 'docs', kind: 'dangling-import', weight: 3,
            file: relOf(repo, md), line: i + 1, blockLine: blockStart,
            spec,
            detail: '示例 import/require 了不存在的文件：' + spec,
          });
        }
      }
    }
  }
  return findings;
}

// ---------- family: mutant ----------
function seamsOf(repo) {
  const cli = path.join(ROOT, 'quarry', 'quarry.mjs');
  if (!fs.existsSync(cli)) return { ok: false, why: '找不到 quarry/quarry.mjs', seams: [] };
  const r = spawnSync(process.execPath, [cli, 'seam', '--repo', repo.path, '--json'],
    { encoding: 'utf8', timeout: 180000, cwd: path.join(ROOT, 'quarry') });
  const out = (r.stdout || '').trim();
  if (!out) return { ok: false, why: 'seam 没有输出：' + String(r.stderr || '').slice(-200), seams: [] };
  let j = null;
  for (const line of out.split(/\r?\n/).reverse()) {
    try { const c = JSON.parse(line); if (Array.isArray(c.seams) || Array.isArray(c.items)) { j = c; break; } } catch { /* 继续往上找 */ }
  }
  if (!j) { try { j = JSON.parse(out); } catch { return { ok: false, why: 'seam 输出不是 JSON', seams: [] }; } }
  const list = Array.isArray(j.seams) ? j.seams : (Array.isArray(j.items) ? j.items : []);
  return { ok: true, seams: list };
}

function scanMutant(repo, opts = {}) {
  const findings = [];
  // seams 可注入：单测不该为了验判据去 spawn 一次真扫描（那是 25–180 秒）。
  const s = Array.isArray(opts.seams) ? { ok: true, seams: opts.seams } : seamsOf(repo);
  if (!s.ok) return { findings, note: s.why };
  if (!s.seams.length) return { findings, note: 'quarry seam 在这仓库里切出 0 个单元（测试形态不被识别）' };
  const tests = walk(repo.path, [], 0, 4).filter((f) => {
    const rel = relOf(repo, f);
    return CODE_EXT.includes(path.extname(f)) && (rel.startsWith(repo.tests + '/') || rel.startsWith('test/'));
  });
  const testText = tests.map(readText).join(String.fromCharCode(10));
  for (const seam of s.seams) {
    const exports = Array.isArray(seam.exports) ? seam.exports.map(String) : [];
    if (!exports.length) continue;
    const missing = exports.filter((name) => {
      if (!/^[A-Za-z_$][\w$]*$/.test(name)) return false;
      return !new RegExp('(^|[^\\w$])' + name.replace(/\$/g, '\\$') + '([^\\w$]|$)').test(testText);
    });
    if (missing.length) {
      findings.push({
        family: 'mutant', kind: 'untested-export', weight: 2,
        file: String(seam.unit || ''), line: 1,
        detail: '导出没被任何测试提到：' + missing.join(', ') + '（seam ' + String(seam.id || '') + ' · ' + String(seam.cases || 0) + ' 例）',
      });
    }
  }
  return { findings };
}

// ---------- family: deps ----------
// 工具链依赖：它们由 scripts / husky / tsconfig / IDE 使用，源码里当然找不到 import。
// 判「没人用」会把它们全冤枉一遍，所以只查「装没装」，不查「引没引」。
const TOOL_NAMES = new Set([
  'typescript', 'husky', 'lint-staged', 'cross-env', 'rimraf', 'nodemon', 'tsx', 'ts-node',
  'vitest', 'jest', 'tap', 'tsd', 'c8', 'nyc', 'eslint', 'prettier', 'rollup', 'esbuild',
  'vite', 'webpack', 'concurrently', 'npm-run-all', 'jiti', 'undici-types', 'typedoc',
]);

function isTooling(name) {
  return TOOL_NAMES.has(name) || name.startsWith('@types/') || name.startsWith('@commitlint/')
    || name.startsWith('@eslint/') || name.startsWith('eslint-') || name.startsWith('prettier-plugin-');
}

function scanDeps(repo) {
  const findings = [];
  const pkgFile = path.join(repo.path, 'package.json');
  if (!fs.existsSync(pkgFile)) return { findings };
  let pkg = {};
  try { pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8')); } catch { return { findings }; }
  const deps = pkg.dependencies || {};
  const devDeps = pkg.devDependencies || {};
  const names = Object.keys({ ...deps, ...devDeps });
  if (!names.length) return { findings };

  // 判「有没有人用」要看的不止源码：npm scripts、husky 钩子、根目录配置文件都算使用者。
  const srcFiles = walk(repo.path, [], 0, 4).filter((f) => CODE_EXT.includes(path.extname(f)));
  // 但 package.json / lock 文件本身不能进语料 —— 它们把所有依赖名都写了一遍，
  // 一进来每个包都「被引用过」，unused-dep 永远判不出来（这条是被夹具抓出来的）。
  const NOT_CORPUS = new Set([
    'package.json', 'package-lock.json', 'npm-shrinkwrap.json',
    'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb',
  ]);
  const rootFiles = walk(repo.path, [], 0, 1)
    .filter((f) => /\.(json|js|mjs|cjs|ts|yml|yaml)$/i.test(f))
    .filter((f) => !NOT_CORPUS.has(path.basename(f)));
  const toolDirs = ['.husky', '.github', 'scripts', 'benchmarks', 'types']
    .map((d) => path.join(repo.path, d))
    .filter((d) => fs.existsSync(d))
    .flatMap((d) => walk(d, [], 0, 3));
  const seen = new Set();
  const corpus = [];
  for (const f of srcFiles.concat(rootFiles, toolDirs)) {
    if (seen.has(f)) continue;
    seen.add(f);
    corpus.push(readText(f));
  }
  const srcText = corpus.join(String.fromCharCode(10)) + String.fromCharCode(10) + JSON.stringify(pkg.scripts || {});

  for (const name of names) {
    const inst = path.join(repo.path, 'node_modules', name, 'package.json');
    const hasInst = fs.existsSync(inst);
    if (!hasInst) {
      findings.push({
        family: 'deps', kind: 'declared-not-installed', weight: 1,
        file: 'package.json', line: 1, detail: '声明了但 node_modules 里没有：' + name,
      });
      continue;
    }
    if (isTooling(name)) continue;
    const used = new RegExp('(^|[^\\w$/-])' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^\\w$-])').test(srcText);
    if (!used) {
      findings.push({
        family: 'deps', kind: 'unused-dep', weight: 1,
        file: 'package.json', line: 1, detail: '声明了但源码/脚本里没引用：' + name,
      });
    }
  }
  return { findings };
}

// ---------- 汇总 ----------
function planForRepo(repo, opts = {}) {
  const families = repo.families;
  let findings = [];
  const notes = [];
  if (families.includes('docs')) findings = findings.concat(scanDocs(repo, opts));
  if (families.includes('mutant')) {
    const m = scanMutant(repo, opts);
    findings = findings.concat(m.findings);
    if (m.note) notes.push('mutant: ' + m.note);
  }
  if (families.includes('deps')) {
    // 注意：这里是每个扫描器返回的「结果对象」，必须取 .findings；
    // 直接把对象 concat 进数组会得到一个 family/kind 全是 undefined 的幽灵候选。
    const d = scanDeps(repo, opts);
    findings = findings.concat(d.findings);
    if (d.note) notes.push('deps: ' + d.note);
  }

  const byFamily = {};
  for (const f of findings) byFamily[f.family] = (byFamily[f.family] || 0) + 1;
  const plan = {
    contract: 'mg-caretaker/1',
    repo: repo.id, label: repo.label, path: repo.path, pin: repo.pin,
    generatedAt: new Date().toISOString(),
    families, byFamily, total: findings.length,
    notes, findings,
  };
  const dir = path.join(opts.workDir || WORK, repo.id);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'plan.json');
  fs.writeFileSync(file, JSON.stringify(plan, null, 2) + String.fromCharCode(10));
  return { plan, file };
}

function formatPlan(plan, file) {
  const lines = [];
  lines.push('[' + plan.repo + '] ' + plan.label + ' @ ' + plan.pin + '　候选 ' + plan.total + ' 条');
  const fam = Object.keys(plan.byFamily).sort();
  if (fam.length) lines.push('  按家族：' + fam.map((k) => k + ' ' + plan.byFamily[k]).join(' · '));
  const top = plan.findings.slice().sort((a, b) => (b.weight || 0) - (a.weight || 0)).slice(0, 8);
  for (const f of top) {
    lines.push('  · [' + f.family + '/' + f.kind + '] ' + f.file + (f.line ? ':' + f.line : '') + '　' + f.detail);
  }
  if (plan.findings.length > top.length) lines.push('  …（还有 ' + (plan.findings.length - top.length) + ' 条，见 plan.json）');
  for (const n of plan.notes) lines.push('  ! ' + n);
  lines.push('  计划落盘：' + path.relative(ROOT, file).replace(/\\/g, '/'));
  return lines.join(String.fromCharCode(10));
}

function parseFlags(argv) {
  const f = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) f[k] = true;
      else { f[k] = next; i++; }
    } else f._.push(a);
  }
  return f;
}

function cmdPlan(flags) {
  const repos = loadRepos();
  if (!repos.length) { log('repos.json 里没有可用仓库'); return 2; }
  const only = typeof flags.repo === 'string' ? flags.repo : null;
  const limit = Number(flags.limit) > 0 ? Number(flags.limit) : 0;
  const picked = only ? repos.filter((r) => r.id === only) : repos;
  if (!picked.length) { log('没有这个仓库：' + only + '（现有：' + repos.map((r) => r.id).join(', ') + '）'); return 2; }

  const out = [];
  for (const repo of picked) {
    if (!fs.existsSync(repo.path)) { out.push({ repo: repo.id, error: '路径不存在：' + repo.path }); continue; }
    const { plan, file } = planForRepo(repo);
    out.push({ repo: repo.id, file, plan });
  }
  if (flags.json) { log(JSON.stringify({ contract: 'mg-caretaker/1', plans: out }, null, 2)); return 0; }
  for (const o of out) {
    if (o.error) { log('[' + o.repo + '] ' + o.error); continue; }
    log(formatPlan(o.plan, o.file));
    log('');
  }
  const tot = out.reduce((a, o) => a + ((o.plan && o.plan.total) || 0), 0);
  log('合计候选 ' + tot + ' 条。下一步：挑 weight>=2 的一条，走 owta mine / atwo dispatch 出改动。');
  return 0;
}

function cmdStatus(flags) {
  const repos = loadRepos();
  const rows = [];
  for (const repo of repos) {
    const file = path.join(WORK, repo.id, 'plan.json');
    if (!fs.existsSync(file)) { rows.push({ repo: repo.id, state: '未扫描' }); continue; }
    try {
      const p = JSON.parse(fs.readFileSync(file, 'utf8'));
      rows.push({ repo: repo.id, state: '已扫描', total: p.total, byFamily: p.byFamily, generatedAt: p.generatedAt });
    } catch { rows.push({ repo: repo.id, state: 'plan.json 坏了' }); }
  }
  if (flags.json) { log(JSON.stringify({ contract: 'mg-caretaker/1', rows }, null, 2)); return 0; }
  for (const r of rows) {
    if (r.state !== '已扫描') { log('· ' + r.repo + '　' + r.state); continue; }
    const fam = Object.keys(r.byFamily || {}).map((k) => k + ' ' + r.byFamily[k]).join(' · ');
    log('· ' + r.repo + '　候选 ' + r.total + (fam ? '（' + fam + '）' : '') + '　' + r.generatedAt);
  }
  return 0;
}

// ---------- 修：只做机械能解的那一类（悬空相对路径） ----------
// 判据：能从文档所在目录解析出**唯一**一个真实存在的文件。多于一个就放弃（那是人的事）。
// 这类改动不需要模型：改名、挪目录、README 写在子目录却按仓库根写路径，都能算出来。
function existsFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function resolveDangling(docAbs, spec) {
  const base = path.dirname(docAbs);
  const clean = String(spec).replace(/^\.\//, '');
  const segs = clean.split('/').filter(Boolean);
  const tries = [];
  const push = (p) => {
    const cands = [p, p + '.js', p + '.mjs', p + '.cjs', p + '.ts',
      path.join(p, 'index.js'), path.join(p, 'index.mjs')];
    const hit = cands.find(existsFile);
    if (hit && !tries.includes(hit)) tries.push(hit);
  };
  push(path.resolve(base, spec));
  // README 在 assay/ 里却写成 ./assay/index.mjs —— 剥掉与所在目录同名的那一段
  if (segs.length > 1) {
    push(path.resolve(base, './' + segs.slice(1).join('/')));
    // 或者它本来就想指仓库根
    push(path.resolve(ROOT_DIR_OF(docAbs), spec));
  }
  // 退一步：逐级向上找同名文件
  if (segs.length) {
    let dir = base;
    for (let i = 0; i < 4; i++) {
      dir = path.dirname(dir);
      push(path.resolve(dir, spec));
    }
  }
  return tries;
}

// 仓库根：从文档往上找到含 .git 的目录（找不到就用 CARE 的仓库根）
function ROOT_DIR_OF(docAbs) {
  let dir = path.dirname(docAbs);
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return path.dirname(docAbs);
}

function relFrom(fromDir, toAbs) {
  let rel = path.relative(fromDir, toAbs).replace(/\\/g, '/');
  if (!rel.startsWith('.')) rel = './' + rel;
  return rel;
}

// 历史记录不是待修文档：信箱、报告、账本、产物存档一律不改（改了等于篡改当时说的话）。
const NO_FIX_PREFIX = [
  'collab/mailbox/', 'docs/reports/', 'memory/', '.atw/', '.arena/',
  'caretaker/work/', 'quarry/work/', '_probe/', 'dispatch/',
];

function isHistoricalFile(relFile) {
  const p = String(relFile).replace(/\\/g, '/');
  return NO_FIX_PREFIX.some((x) => p.startsWith(x));
}

function buildFixes(repo, plan, opts = {}) {
  const fixes = [];
  const resolve = typeof opts.resolve === 'function' ? opts.resolve : resolveDangling;
  const rows = (plan.findings || []).filter((f) => f.kind === 'dangling-import');
  for (const f of rows) {
    const docAbs = path.join(repo.path, f.file);
    if (!existsFile(docAbs)) continue;
    const spec = f.spec || (String(f.detail).split('：').pop() || '').trim();
    if (!spec.startsWith('.')) continue;
    if (isHistoricalFile(f.file)) {
      fixes.push({ ...f, spec, from: spec, to: null, resolved: null, skipped: '历史记录（信箱/报告/账本/存档），只报不改' });
      continue;
    }
    const tries = resolve(docAbs, spec);
    if (tries.length !== 1) {
      fixes.push({ ...f, spec, from: spec, to: null, resolved: null, skipped: tries.length === 0 ? '找不到目标文件' : '有 ' + tries.length + ' 个候选，需人来定' });
      continue;
    }
    const to = relFrom(path.dirname(docAbs), tries[0]);
    fixes.push({ ...f, spec, from: spec, to, resolved: path.relative(repo.path, tries[0]).replace(/\\/g, '/') });
  }
  return fixes;
}

function applyFix(repo, fix) {
  // 硬闸：跳过的条目（to 为空）一律不许执行。少了这一条，`lines[idx].replace(from, undefined)`
  // 会把示例路径原地写成字符串 "undefined" —— 比不改更糟，而且它在文件里长得像真的。
  if (!fix || !fix.to) return { ok: false, why: '这条没有可改的目标（已跳过）' };
  const docAbs = path.join(repo.path, fix.file);
  const text = fs.readFileSync(docAbs, 'utf8');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const idx = fix.line - 1;
  if (idx < 0 || idx >= lines.length) return { ok: false, why: '行号越界' };
  if (!lines[idx].includes(fix.from)) return { ok: false, why: '这一行里没有 ' + fix.from };
  const backup = docAbs + '.bak-caretaker-' + new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  fs.copyFileSync(docAbs, backup);
  // 只替换这一行里的那一处 spec（同文件其它行可能有别的 spec）
  lines[idx] = lines[idx].replace(fix.from, fix.to);
  fs.writeFileSync(docAbs, lines.join(eol), 'utf8');
  // 复查：重扫这个文件，确认那条 finding 没了
  const after = scanDocs({ ...repo, path: repo.path }).filter((x) => x.file === fix.file && x.spec === fix.from);
  return { ok: after.length === 0, backup: path.relative(ROOT, backup).replace(/\\/g, '/'), stillThere: after.length };
}

function cmdFix(flags) {
  const repos = loadRepos();
  const only = typeof flags.repo === 'string' ? flags.repo : null;
  const picked = only ? repos.filter((r) => r.id === only) : repos;
  if (!picked.length) { log('没有这个仓库：' + only); return 2; }
  const limit = Number(flags.limit) > 0 ? Number(flags.limit) : 5;
  const apply = !!flags.apply;
  const out = [];
  for (const repo of picked) {
    const planFile = path.join(WORK, repo.id, 'plan.json');
    if (!fs.existsSync(planFile)) { out.push({ repo: repo.id, error: '还没扫描过，先跑 plan --repo ' + repo.id }); continue; }
    const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
    const fixes = buildFixes(repo, plan);
    const doable = fixes.filter((f) => f.to);
    const chosen = doable.slice(0, limit);
    const rows = [];
    const patchDir = path.join(WORK, repo.id, 'patches');
    if (apply && chosen.length) fs.mkdirSync(patchDir, { recursive: true });
    for (const f of chosen) {
      let r = { file: f.file, line: f.line, from: f.from, to: f.to, resolved: f.resolved };
      if (apply) r.applied = applyFix(repo, f);
      rows.push(r);
    }
    out.push({ repo: repo.id, total: fixes.length, doable: doable.length, chosen: rows, skipped: fixes.filter((f) => !f.to) });
  }
  if (flags.json) { log(JSON.stringify({ contract: 'mg-caretaker/1', fixes: out }, null, 2)); return 0; }
  for (const o of out) {
    if (o.error) { log('[' + o.repo + '] ' + o.error); continue; }
    log('[' + o.repo + '] 悬空示例 ' + o.total + ' 条，机械可解 ' + o.doable + ' 条');
    for (const c of o.chosen) {
      log('  · ' + c.file + ':' + c.line + '　' + c.from + ' → ' + c.to + '（' + c.resolved + '）' + (c.applied ? (c.applied.ok ? '　✓ 已改，复查通过' : '　✗ ' + (c.applied.why || ('复查仍报 ' + c.applied.stillThere + ' 条'))) : '　（未落盘，加 --apply）'));
    }
    for (const s of o.skipped) log('  - ' + s.file + ':' + s.line + '　' + s.spec + '　跳过：' + s.skipped);
  }
  if (!apply) log('当前是提案模式；确认无误后加 --apply（会先备份 .bak-caretaker-<时间戳>）。');
  return 0;
}

// ---------- pr：把一批可解改动写成能直接贴出去的 PR 文档 ----------
function graftImpactOf(repo, relFile) {
  const g = path.join(ROOT, 'graft', 'bin', 'graft.mjs');
  if (!fs.existsSync(g)) return { ok: false, why: 'graft 未安装（缺 graft/bin/graft.mjs）' };
  const r = spawnSync(process.execPath, [g, 'impact', relFile, '--json'],
    { encoding: 'utf8', timeout: 20000, cwd: ROOT });
  if (!r || r.status !== 0) {
    const why = String((r && (r.stderr || r.stdout)) || '').trim().split(/\r?\n/).filter(Boolean).slice(-1)[0] || '无输出';
    return { ok: false, why: 'graft impact 取不到：' + why.slice(0, 160) };
  }
  try { return { ok: true, data: JSON.parse(String(r.stdout)) }; } catch { return { ok: false, why: 'graft impact 输出不是 JSON' }; }
}

function formatPr(repo, plan, fixes) {
  const doable = fixes.filter((f) => f.to);
  const skipped = fixes.filter((f) => !f.to);
  const L = [];
  L.push('# caretaker: ' + (repo.label || repo.id) + ' —— 修掉文档里悬空的相对路径示例');
  L.push('');
  L.push('- 仓库：`' + repo.path + '`（pin ' + repo.pin + '）');
  L.push('- 生成时间：' + new Date().toISOString());
  L.push('- 候选总数：' + plan.total + '（' + Object.entries(plan.byFamily || {}).map(([k, v]) => k + ' ' + v).join(' · ') + '）');
  L.push('');
  L.push('## 为什么值得改');
  L.push('');
  L.push('文档里 `import … from \'./x.mjs\'` 指向不存在的文件时，读者照着复制粘贴必然报 `ERR_MODULE_NOT_FOUND`。');
  L.push('这类缺陷不需要设计判断，只需要把路径解析对 —— 所以它属于「机械可解」，可以由脚本产出、由人复核。');
  L.push('');
  L.push('## 改动（' + doable.length + ' 处）');
  L.push('');
  for (const f of doable) {
    L.push('### `' + f.file + ':' + f.line + '`');
    L.push('');
    L.push('- 改：`' + f.from + '` → `' + f.to + '`');
    L.push('- 目标文件：`' + f.resolved + '`（唯一命中）');
    const im = graftImpactOf(repo, f.file);
    L.push('- 影响面：' + (im.ok ? '`' + JSON.stringify(im.data).slice(0, 400) + '`' : im.why));
    L.push('');
  }
  if (skipped.length) {
    L.push('## 未改（' + skipped.length + ' 处，交给人）');
    L.push('');
    for (const s of skipped) L.push('- `' + s.file + ':' + s.line + '`　`' + s.spec + '`　' + s.skipped);
    L.push('');
  }
  L.push('## 怎么验证');
  L.push('');
  L.push('```bash');
  L.push('node caretaker/caretaker.mjs plan --repo ' + repo.id + '   # 该仓库的悬空示例应为 0 条');
  L.push('node caretaker/caretaker.mjs fix  --repo ' + repo.id + '   # 机械可解应为 0 条');
  L.push('```');
  L.push('');
  return L.join('\n');
}

function cmdPr(flags) {
  const repos = loadRepos();
  const only = typeof flags.repo === 'string' ? flags.repo : null;
  const picked = only ? repos.filter((r) => r.id === only) : repos;
  if (!picked.length) { log('没有这个仓库：' + only); return 2; }
  const prDir = path.join(HERE, 'prs');
  fs.mkdirSync(prDir, { recursive: true });
  const made = [];
  for (const repo of picked) {
    const planFile = path.join(WORK, repo.id, 'plan.json');
    if (!fs.existsSync(planFile)) { log('[' + repo.id + '] 还没扫描过，先跑 plan --repo ' + repo.id); continue; }
    const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
    const fixes = buildFixes(repo, plan);
    const doable = fixes.filter((f) => f.to);
    if (!doable.length) { log('[' + repo.id + '] 没有机械可解的条目，不写 PR'); continue; }
    const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
    const file = path.join(prDir, repo.id + '-' + stamp + '.md');
    fs.writeFileSync(file, formatPr(repo, plan, fixes), 'utf8');
    made.push({ repo: repo.id, file: path.relative(HERE, file).replace(/\\/g, '/'), changes: doable.length });
    log('[' + repo.id + '] PR 草稿已写：' + path.relative(HERE, file).replace(/\\/g, '/') + '（' + doable.length + ' 处改动）');
  }
  if (flags.json) log(JSON.stringify({ contract: 'mg-caretaker/1', prs: made }, null, 2));
  return made.length ? 0 : 1;
}

function formatReport(rows, prsCount, now = new Date()) {
  const L = [];
  L.push('# caretaker 日报 ' + now.toISOString().slice(0, 10));
  L.push('');
  L.push('- 仓库数：' + rows.length + '（已扫 ' + rows.filter((r) => r.scanned).length + '）');
  L.push('- 候选合计：' + rows.reduce((a, r) => a + (r.total || 0), 0) + '　机械可解：' + rows.reduce((a, r) => a + (r.doable || 0), 0));
  L.push('- 已写 PR 草稿：' + prsCount + ' 份（`caretaker/prs/`）');
  L.push('');
  for (const r of rows) {
    if (!r.scanned) { L.push('## ' + r.repo + '　（未扫描）'); L.push(''); continue; }
    L.push('## ' + r.repo + '　' + (r.label || ''));
    L.push('');
    L.push('- 候选 ' + r.total + '（' + Object.entries(r.byFamily || {}).map(([k, v]) => k + ' ' + v).join(' · ') + '）　机械可解 ' + r.doable);
    L.push('- 扫描于 ' + r.generatedAt);
    for (const s of r.skipped || []) L.push('  - 跳过 `' + s.file + ':' + s.line + '` `' + s.spec + '`　' + s.why);
    L.push('');
  }
  return L.join('\n');
}

// ---------- report：一份能贴给别人的日报 ----------
function cmdReport(flags) {
  const repos = loadRepos();
  const rows = [];
  for (const repo of repos) {
    const planFile = path.join(WORK, repo.id, 'plan.json');
    if (!fs.existsSync(planFile)) { rows.push({ repo: repo.id, label: repo.label, scanned: false }); continue; }
    const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
    const fixes = buildFixes(repo, plan);
    rows.push({
      repo: repo.id, label: repo.label, scanned: true, generatedAt: plan.generatedAt,
      total: plan.total, byFamily: plan.byFamily || {},
      doable: fixes.filter((f) => f.to).length,
      skipped: fixes.filter((f) => !f.to).map((f) => ({ file: f.file, line: f.line, spec: f.spec, why: f.skipped })),
    });
  }
  const prs = (() => { try { return fs.readdirSync(path.join(HERE, 'prs')).filter((f) => f.endsWith('.md')).length; } catch { return 0; } })();
  const doc = formatReport(rows, prs);
  const dir = path.join(HERE, 'report');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, new Date().toISOString().slice(0, 10) + '.md');
  fs.writeFileSync(file, doc, 'utf8');
  if (flags.json) { log(JSON.stringify({ contract: 'mg-caretaker/1', report: path.relative(HERE, file).replace(/\\/g, '/'), rows }, null, 2)); return 0; }
  log(doc);
  log('日报落盘：' + path.relative(HERE, file).replace(/\\/g, '/'));
  return 0;
}

function usage() {
  log('caretaker —— 守仓人：给真实仓库机械地产出「值得改一行」的候选');
  log('');
  log('  node caretaker/caretaker.mjs plan   [--repo <id>] [--json]');
  log('  node caretaker/caretaker.mjs status [--json]');
  log('  node caretaker/caretaker.mjs fix    [--repo <id>] [--limit N] [--apply] [--json]');
  log('  node caretaker/caretaker.mjs pr     [--repo <id>] [--json]');
  log('  node caretaker/caretaker.mjs report [--json]');
  log('');
  log('  plan  扫仓库，产出「值得改一行」的候选（docs / mutant / deps 三个家族）');
  log('  fix   只做机械能解的那一类：悬空相对路径解析出唯一目标就来改，多候选就跳过等人');
  log('        --apply 才会真改（先备份 .bak-caretaker-<时间戳>），改了立刻重扫复查');
  log('  pr    把可解条目写成能直接贴出去的 PR 草稿（caretaker/prs/<repo>-<时间戳>.md）');
  log('  report 出日报（caretaker/report/<date>.md）：候选数 / 机械可解 / 跳过原因 / PR 份数');
  log('');
  log('仓库表：caretaker/repos.json（契约 mg-caretaker/1）');
  return 0;
}

function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const flags = parseFlags(argv.slice(1));
  if (!cmd || cmd === 'help' || cmd === '-h' || cmd === '--help') return usage();
  if (cmd === 'plan') return cmdPlan(flags);
  if (cmd === 'status') return cmdStatus(flags);
  if (cmd === 'fix') return cmdFix(flags);
  if (cmd === 'pr') return cmdPr(flags);
  if (cmd === 'report') return cmdReport(flags);
  log('未知动词：' + cmd);
  usage();
  return 2;
}

// 只有「被当作脚本直接跑」才执行 main()；被 import 时只导出函数（单测要能注入 seams / workDir）。
const __isMain = (() => {
  try { return process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url; }
  catch { return false; }
})();

export { scanDocs, scanMutant, scanDeps, seamsOf, planForRepo, loadRepos, formatPlan, SKIP_DIR, TOOL_NAMES, isTooling,
  existsFile, resolveDangling, relFrom, buildFixes, applyFix, isHistoricalFile, NO_FIX_PREFIX, formatPr, formatReport };

if (__isMain) process.exit(main());
