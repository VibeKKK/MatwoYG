// lib/gate.mjs —— 一条命令跑完所有确定性检查。
//
// 为什么要有它：判断要不要派活是决策成本，而「跑闸门」不该是决策。
// AI 不需要权衡「这次要不要跑测试」，它需要一个不需要权衡的动作。
// 所以 gate 只做确定性的事：跑测试、查运行闭包、查契约、查语法、报告未提交。
// 任何一条红 → 退出 4（验收没过），和 atwo done 同一个口径。

import fs from 'node:fs';
import { runE2E } from './e2e.mjs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { closureOf } from './bootstrap.mjs';
import { findMissingExports, formatMissingExports } from './exports-check.mjs';
import { checkTruthAuthority } from './truth-authority.mjs';
import { proofVerdict } from './proof.mjs';
import { impactOf } from './impact.mjs';

// atwo 会真正加载的源目录。syntax 步扫这些，核心目录里的坏文件一律判红。
const CORE_DIRS = ['lib', 'vm', 'agents'];

/**
 * 闭包里的文件，在 git 里是什么状态。
 *
 * 2026-11-21 实测事故：HEAD 3c4ca0a 的 lib/lanes.mjs 已 import '../agents/qoder.mjs'，
 * 而 agents/qoder.mjs 从没提交过 —— 本机一切正常，`git worktree add --detach HEAD` 之后
 * `node atwo.mjs` 第一行就 ERR_MODULE_NOT_FOUND。gate 只查磁盘，于是对「库不完整」全绿。
 *
 * 两档，判红只给真会让陌生人崩的那种：
 *   never      —— 从没被 git 跟踪（??）：忘了 add 的典型事故，clone 下来必崩。
 *   stagedOnly —— 已 add 未提交（A ）：在索引里，commit 一下就好，只警告不堵门。
 * 被 .gitignore 的不算（生成的、不该进库的）。
 */
export function closureTrackedState(cwd, files) {
  const rel = (files || [])
    .map((f) => (path.isAbsolute(f) ? path.relative(cwd, f) : f).replace(/\\/g, '/'))
    .filter((r) => !r.startsWith('..'))
    // 闭包偶尔带进目录条目（agents 本身）—— 目录不是 import 目标，不该按文件判。
    .filter((r) => { try { return fs.statSync(path.join(cwd, r)).isFile(); } catch { return false; } });
  const ls = (args) => {
    const r = run('git', args, cwd, 20000);
    const set = new Set();
    if (r.code === 0) for (const line of (r.out || '').split('\n')) { if (line.trim()) set.add(line.trim().replace(/\\/g, '/')); }
    return set;
  };
  const tracked = ls(['ls-files']);
  const head = ls(['ls-tree', '-r', '--name-only', 'HEAD']);
  // 批量问一次「谁被 .gitignore 了」。
  // 2026-12-07 实测：193 个闭包文件逐个 `git check-ignore -q -- <f>` 要 **9,675ms**，
  // 一次 `--stdin` 只要 **72ms**，两边结果逐字节相同（193 个都不被忽略）。
  // 慢的不是判定，是 193 次 git 进程启动 —— 而这 9.7 秒占了闸门 31.7 秒的 30%。
  const ignored = new Set();
  if (rel.length) {
    const g = spawnSync('git', ['check-ignore', '--stdin'], {
      cwd,
      input: rel.join('\n') + '\n',
      encoding: 'utf8',
      timeout: 20000,
      env: { ...process.env, ATWO_GATE_NESTED: '1' },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    // status 0 = 有被忽略的；1 = 一个都没被忽略（正常）；其它 = 批量问失败
    if (g.status === 0 || g.status === 1) {
      for (const line of String(g.stdout || '').split('\n')) {
        if (line.trim()) ignored.add(line.trim().replace(/\\/g, '/'));
      }
    } else {
      // 批量问不出来（老 git / 参数不支持）就退回逐个问 —— 宁可慢，不能漏判。
      for (const r of rel) if (run('git', ['check-ignore', '-q', '--', r], cwd, 8000).code === 0) ignored.add(r);
    }
  }
  const never = [];
  const stagedOnly = [];
  for (const r of rel) {
    if (ignored.has(r)) continue;
    if (!tracked.has(r)) { never.push(r); continue; }
    if (!head.has(r)) stagedOnly.push(r);
  }
  return { never, stagedOnly };
}

function run(cmd, args, cwd, timeoutMs) {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: timeoutMs, env: { ...process.env, ATWO_GATE_NESTED: '1' } });
  const out = (r.stdout || '') + (r.stderr || '');
  return { code: r.status, out, ms: Date.now() - t0, timedOut: !!r.error };
}

// 同进程内的语法检查缓存。
//
// 为什么要有：`node --check` 是「一个文件一个子进程」，118 个文件 ≈ 13s。
// 而测试里同一个进程会把 gate 连跑好几次（test/should_gate.test.mjs 一次跑 6 次），
// 于是单文件测试花 83s，其中 95% 是在重复检查同一批没变过的文件。
// 这不是加速技巧，是「同一件事不该做第二遍」。
//
// key 里带 mtimeMs + size：文件一改缓存自动失效，不存在「改了还报绿」。
// 只缓存 syntax，不缓存 git / 闭包 —— 那两者会随「新增未跟踪文件」「git add」变化，
// 缓存它们会让闸门对着刚变化的仓库说旧话。
const SYNTAX_CACHE = new Map();

// 跨进程的那一份（2026-12-07 加）。
//
// 内存缓存只管一个进程，而闸门每次都是新进程 —— 于是「昨天验过的 240 个没改过的文件」
// 今天还要再验一遍。这跟内存缓存要解决的是同一个问题，只是跨了进程边界。
//
// 判据没变松：key 里多了 node 版本。文件字节没变、解释器没变，语法结论不可能变。
// 失败一律往「重算」倒：缓存没写过 / JSON 坏 / 字段类型不对 → 当空缓存，不判红也不报错。
const SYNTAX_DISK_MAX = 5000;
let SYNTAX_DISK = null;      // 懒加载的对象，null = 还没读
let SYNTAX_DISK_DIRTY = false;
let SYNTAX_FRESH = 0;        // 本次真跑 node --check 的文件数
let SYNTAX_HITS = 0;         // 本次命中磁盘缓存的文件数

function syntaxCachePath(cwd) {
  return path.join(cwd, '.atw', 'syntax-cache.json');
}

function loadSyntaxDisk(cwd) {
  if (SYNTAX_DISK) return SYNTAX_DISK;
  SYNTAX_DISK = {};
  try {
    const j = JSON.parse(fs.readFileSync(syntaxCachePath(cwd), 'utf8'));
    if (j && typeof j === 'object' && j.entries && typeof j.entries === 'object') SYNTAX_DISK = j.entries;
  } catch { /* 没有 / 坏了：空缓存，不是错误 */ }
  return SYNTAX_DISK;
}

function saveSyntaxDisk(cwd) {
  if (!SYNTAX_DISK_DIRTY || !SYNTAX_DISK) return;
  try {
    fs.mkdirSync(path.join(cwd, '.atw'), { recursive: true });
    const p = syntaxCachePath(cwd);
    const tmp = p + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, node: process.version, entries: SYNTAX_DISK }), 'utf8');
    fs.renameSync(tmp, p);   // 原子替换：进程被杀不会留下半个 JSON
    SYNTAX_DISK_DIRTY = false;
  } catch { /* 写不进去就算了，下次重算，不影响判定 */ }
}

function syntaxOf(absPath, cwd) {
  let st;
  try { st = fs.statSync(absPath); } catch { return { code: 1, out: 'ENOENT' }; }
  const key = process.version + '|' + absPath + '|' + st.mtimeMs + '|' + st.size;
  const hit = SYNTAX_CACHE.get(key);
  // 内存命中也要算进「命中的那一堆」。
  // 否则同一个进程里连跑两次 gate，第二次一个文件都没真查，
  // 而 detail 会理直气壮地写「249 个文件语法通过」—— 这就是我刚要避免的那种假绿。
  if (hit) { SYNTAX_HITS += 1; return hit; }
  if (SYNTAX_CACHE.size > 4000) SYNTAX_CACHE.clear();
  if (cwd) {
    const disk = loadSyntaxDisk(cwd);
    const d = disk[key];
    if (d && (d.code === 0 || d.code === 1) && typeof d.out === 'string') {
      SYNTAX_HITS += 1;
      const rec = { code: d.code, out: d.out };
      SYNTAX_CACHE.set(key, rec);
      return rec;
    }
  }
  SYNTAX_FRESH += 1;
  const r = run(process.execPath, ['--check', absPath], path.dirname(absPath), 30000);
  const rec = { code: r.code, out: r.out };
  SYNTAX_CACHE.set(key, rec);
  if (cwd) {
    const disk = loadSyntaxDisk(cwd);
    disk[key] = { code: r.code, out: r.out };
    SYNTAX_DISK_DIRTY = true;
    const keys = Object.keys(disk);
    if (keys.length > SYNTAX_DISK_MAX) {
      for (const k of keys.slice(0, keys.length - SYNTAX_DISK_MAX)) delete disk[k];
    }
  }
  return rec;
}

/**
 * 找出「源文件里混进了测试内容」的文件。
 *
 * 两次事故同源：模型把代码和测试一起吐出来，落盘时没切开 ——
 * vm/judge.mjs 被整段英文回答覆盖过一次，lib/score.mjs 尾部被粘进整份
 * test/score.test.mjs（以至于 import 它就会跑测试、往 stdout 打 5 行）。
 * 语法层看不出来：粘进去的东西本身是合法 JS。
 */
export function findPollutedSources(cwd) {
  const targets = [];
  for (const d of ['lib', 'vm', 'agents']) {
    const abs = path.join(cwd, d);
    if (!fs.existsSync(abs)) continue;
    for (const f of fs.readdirSync(abs)) {
      if (f.endsWith('.mjs') && !f.includes('.bak')) targets.push(d + '/' + f);
    }
  }
  if (fs.existsSync(path.join(cwd, 'atwo.mjs'))) targets.push('atwo.mjs');
  const bad = [];
  for (const rel of targets) {
    let src;
    try { src = fs.readFileSync(path.join(cwd, rel), 'utf8'); } catch { continue; }
    // 只扫真代码行：文档注释里举「// file: test/x.behavior.mjs」这种格式是说明，不是污染。
    const code = src.split('\n').filter((l) => {
      const t = l.trim();
      return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*'));
    }).join('\n');
    // 顶格的「// file: test/」才是粘贴痕迹；块注释里缩进举例的（land.mjs 那种）不算。
    const testFileMark = src.split('\n').some((l) => /^\/\/\s*file:\s*test\//.test(l));
    const assertImport = /from\s+'node:assert(\/strict)?'/.test(code);
    const harness = /function\s+test\s*\(\s*name\s*,/.test(code);
    if (testFileMark || (assertImport && harness)) bad.push(rel);
  }
  return bad;
}

/**
 * 快档只跑纯粹的「文件级」检查：不跑测试、不跑 e2e、不算契约、不做验收五层。
 * 目的不是替代全量闸门，是让它可以被「随手跑」——10s 的闸门人只会收工跑一次，
 * 1s 以内的才可能写一行就跑一次。它只回答一个问题：现在这套东西还能不能被别人拉下来跑起来。
 */
export const QUICK_STEPS = ['closure', 'syntax', 'exports', 'uncommitted'];

async function stepAsync(name, fn) {
  const t0 = Date.now();
  try {
    const r = (await fn()) || {};
    // skip 不等于绿：跳过就是「这一步没验」，不许算进「全绿」（2026-11-29 审计 P1-8）
    return { name, ok: r.ok === true, ms: Date.now() - t0, detail: r.detail || (r.skip ? '跳过，未验证' : ''), skip: !!r.skip };
  } catch (e) {
    return { name, ok: false, ms: Date.now() - t0, detail: '抛错：' + (e && e.message) };
  }
}

function runCheck(file, cwd) {
  return new Promise((resolve) => {
    try {
      const p = spawn('node', ['--check', file], { cwd, windowsHide: true });
      let text = '';
      p.stdout.on('data', (d) => { text += d; });
      p.stderr.on('data', (d) => { text += d; });
      p.on('close', (code) => resolve({ code, text }));
      p.on('error', (e) => resolve({ code: 1, text: String(e && e.message) }));
    } catch (e) { resolve({ code: 1, text: String(e && e.message) }); }
  });
}

function step(name, fn) {
  const t0 = Date.now();
  try {
    const r = fn() || {};
    // skip 不等于绿：跳过就是「这一步没验」，不许算进「全绿」（2026-11-29 审计 P1-8）
    return { name, ok: r.ok === true, ms: Date.now() - t0, detail: r.detail || (r.skip ? '跳过，未验证' : ''), skip: !!r.skip };
  } catch (e) {
    return { name, ok: false, ms: Date.now() - t0, detail: '抛错：' + (e && e.message) };
  }
}

/**
 * @param {{cwd?: string, files?: string[], testTimeoutMs?: number, skipTests?: boolean}} [opts]
 */
export function runGate(opts = {}) {
  if (opts.quick) return runQuick(opts.cwd || process.cwd());
  const cwd = opts.cwd || process.cwd();
  const started = Date.now();

  // 闸门自己也在测试里被调用会无限递归 —— 嵌套调用直接跳过测试层并说明原因。
  const nested = process.env.ATWO_GATE_NESTED === '1' || process.env.ATWO_DONE_SKIP_REGRESSION === '1';

  const steps = [];

  // 注入点（2026-11-30 加）：测试要验的是「步序 / skip 语义 / 超时怎么说 / 退出码给几」，
  // 不是「154 个文件的闭包能不能解析」。原先没有这个口子，于是 should_gate.test.mjs 为了验
  // 四条规则，把整座闸门真跑了 7 遍 —— 121 秒里绝大部分是在重复扫同一批没变过的文件。
  // opts.impl[name] 给了就用它，没给就走真实现；不传 impl 时行为与之前逐字节一致。
  // 注入的函数拿到 { cwd, opts }，返回值与真实 step 同形状：{ ok, detail, skip? }。
  const mkStep = (name, real) => {
    const inj = opts.impl && opts.impl[name];
    if (typeof inj !== 'function') return step(name, real);
    return step(name, () => inj({ cwd, opts }));
  };

  steps.push(mkStep('closure', () => {
    const c = closureOf(path.join(cwd, 'atwo.mjs'));
    if (c.missing.length) return { ok: false, detail: '运行闭包缺 ' + c.missing.length + ' 个：' + c.missing.slice(0, 5).join(', ') };
    // 「文件在我磁盘上」不等于「别人 clone 下来也有」。
    // 2026-11-21 实测事故：HEAD 3c4ca0a 的 lib/lanes.mjs 已经 import '../agents/qoder.mjs'，
    // 而 agents/qoder.mjs 从没提交过（git status 里是 ??）。本机一切正常，
    // git worktree add --detach HEAD 之后 `node atwo.mjs` 第一行就 ERR_MODULE_NOT_FOUND。
    // 原先这一步只查磁盘，于是闸门对「库不完整」全绿 —— 陌生 AI 第一分钟就撞墙。
    // 判据：闭包里每个文件必须在 git 索引里，或者在 .gitignore 里（生成的、不该进库的）。
    const outside = (c.files || []).filter((f) => path.relative(cwd, f).startsWith('..'));
    const { never, stagedOnly } = closureTrackedState(cwd, c.files || []);
    const warn = stagedOnly.length ? '；另有 ' + stagedOnly.length + ' 个已 add 未提交（commit 后会进库）：' + stagedOnly.slice(0, 3).join(', ') : '';
    if (never.length) {
      return { ok: false, detail: '闭包里有 ' + never.length + ' 个文件从没被 git 跟踪（别人 clone 下来会 ERR_MODULE_NOT_FOUND）：' + never.slice(0, 5).join(', ') + warn };
    }
    return { ok: true, detail: c.files.length + ' 个文件全部在，且都在库里' + (outside.length ? '（' + outside.length + ' 个在仓库外，不判）' : '') + warn };
  }));

  // A5（2026-11-29 用户拍板「只有你」）：判据是整套体系里唯一不能由干活的人自己调的东西。
  // 它被悄悄改松一格，闸门依然全绿、结论已经变软 —— 所以放在 closure 之后第二步，
  // 早于任何「跑起来像没问题」的检查，让它在屏幕上第一个出现。
  steps.push(mkStep('truth-authority', () => {
    const r = checkTruthAuthority(cwd);
    if (!r.ok) return { ok: false, detail: r.why + '。补记：' + r.cmd };
    return { ok: true, detail: r.touched.length ? '判据改动有 owner 授权：' + r.touched.join(', ') : '判据未改动' };
  }));

  steps.push(mkStep('syntax', () => {
    // 每次跑都要重新数，别让上一步的计数漏进来。
    SYNTAX_FRESH = 0;
    SYNTAX_HITS = 0;
    // 扫描集必须是「atwo 真会加载的全部源文件」，不是「我顺手想到的两个目录」。
    // 2026-11-21 Rebellion 打穿：原来只扫 atwo.mjs + lib/*.mjs，vm/ 与 agents/ 压根没进集合，
    // 而 agents/ 是按名字动态 import 的（ask <lane> 才装载），静态闭包爬不到 ——
    // 于是在 agents/ 里放一句 'export const x = ;'，闸门照样报「151 个文件语法通过 · 可以提交了」。
    const targets = opts.files && opts.files.length
      ? opts.files
      : ['atwo.mjs', ...CORE_DIRS.flatMap((d) => {
        const abs = path.join(cwd, d);
        if (!fs.existsSync(abs)) return [];
        return fs.readdirSync(abs).filter((f) => f.endsWith('.mjs') && !f.includes('.bak')).map((f) => d + '/' + f);
      })];
    // 半成品不该把闸门堵死：别人正在写的未跟踪文件语法错，只记 ⚠ 不判红。
    // 例外是闭包内的文件 —— 那是 atwo 真要 import 的，坏了就必须红（否则闸门放行一个跑不起来的 atwo）。
    const tracked = new Set();
    const g = run('git', ['ls-files'], cwd, 20000);
    if (g.code === 0) for (const line of (g.out || '').split('\n')) { if (line.trim()) tracked.add(line.trim().replace(/\\/g, '/')); }
    const inClosure = new Set((closureOf(path.join(cwd, 'atwo.mjs')).files || []).map((f) => path.relative(cwd, f).replace(/\\/g, '/')));
    const bad = [];
    const warn = [];
    for (const f of targets) {
      const p = path.isAbsolute(f) ? f : path.join(cwd, f);
      if (!fs.existsSync(p)) { bad.push(f + '（不存在）'); continue; }
      const r = syntaxOf(p, cwd);
      if (r.code === 0) continue;
      const rel = path.relative(cwd, p).replace(/\\/g, '/');
      const line = f + '：' + r.out.split('\n').filter(Boolean).slice(-1)[0];
      // 只有「在本仓库内、且 git 还没跟踪」才算半成品。仓库外的临时文件（测试造的坏样本）一律判红：
      // 那是调用方显式要求检查的，放过等于闸门对坏样本失明。
      const outsideRepo = rel.startsWith('..') || path.isAbsolute(rel);
      // 核心目录不享受「未跟踪只警告」：atwo.mjs / lib / vm / agents 是 atwo 自己的肢体，
      // 半成品躺在这里 = 这具身体有一个装不上的零件。别处的未跟踪文件才配那条豁免。
      const core = CORE_DIRS.some((d) => rel.startsWith(d + '/')) || rel === 'atwo.mjs';
      if (outsideRepo || core || tracked.has(rel) || inClosure.has(rel)) bad.push(line);
      else warn.push(line);
    }
    // 说清楚「有多少个是真检查的」。
    // 缓存命中时不提这件事，就等于把「昨天验过」说成「今天验了 248 个」—— 又一个假绿。
    const cacheNote = SYNTAX_HITS
      ? '（' + SYNTAX_FRESH + ' 个本次检查，' + SYNTAX_HITS + ' 个命中缓存未变）'
      : '';
    saveSyntaxDisk(cwd);
    if (bad.length) return { ok: false, detail: bad.slice(0, 4).join(' | ') + (warn.length ? '（另有 ' + warn.length + ' 个未跟踪文件语法错，不算红）' : '') };
    if (warn.length) return { ok: true, warn: true, detail: targets.length + ' 个文件通过' + cacheNote + '；未跟踪半成品 ' + warn.length + ' 个语法错不阻塞：' + warn.slice(0, 3).join(' | ') };
    return { ok: true, detail: targets.length + ' 个文件语法通过' + cacheNote };
  }));

  // 第 9 步：import 的名字必须真的被导出。
  // 2026-11-17 实测事故：HEAD 的 lib/outcome.mjs import 了 land.mjs 的 selfLanded，
  // 而 selfLanded 只活在某人工作区没提交 —— git clone 之后 atwo 直接起不来，
  // 干净 checkout 跑 test/all.mjs 13 个测试全红。closure 只查文件在不在，查不出这个。
  steps.push(mkStep('exports', () => {
    const problems = findMissingExports(cwd);
    return problems.length
      ? { ok: false, detail: '引用了不存在的导出（裸 clone 会起不来）：' + formatMissingExports(problems) }
      : { ok: true, detail: '具名导入与导出一致' };
  }));
  steps.push(mkStep('contract', () => {
    const p = path.join(cwd, 'vm', 'oracle-contract.json');
    if (!fs.existsSync(p)) return { ok: false, detail: '没有 vm/oracle-contract.json' };
    const c = JSON.parse(fs.readFileSync(p, 'utf8'));
    const need = [
      ['cut.high', c.cut && c.cut.high],
      ['cut.mid', c.cut && c.cut.mid],
      ['votes.arity', c.votes && c.votes.arity],
      ['contractVersion', c.contractVersion],
    ].filter(([, v]) => v == null).map(([k]) => k);
    if (need.length) return { ok: false, detail: '契约缺字段：' + need.join(', ') };
    // 阈值只许在契约里出现一次：代码里出现 0.45/0.22 字面量就算漂移。
    const drift = [];
    for (const rel of ['vm/judge.mjs', 'vm/votes.mjs']) {
      const f = path.join(cwd, rel);
      if (!fs.existsSync(f)) continue;
      const src = fs.readFileSync(f, 'utf8');
      // 只扫代码行：块注释里的「不许写 0.45」是说明文字，不是写死。
      const code = src.split('\n').filter((l) => {
        const t = l.trim();
        return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*'));
      }).join('\n').replace(/\/\/.*$/gm, '');
      if (/0\.45|0\.22|0\.8\b/.test(code)) drift.push(rel);
    }
    return drift.length
      ? { ok: false, detail: '阈值被写死进代码：' + drift.join(', ') + '（改契约，不要改代码）' }
      : { ok: true, detail: '契约 v' + c.contractVersion + ' 字段齐、阈值未写死' };
  }));

  steps.push(mkStep('vm-smoke', () => {
    // 契约里写的参考向量，必须被本机 VM 重算出同一批 value。
    // 上一版问题：contract 步只查「阈值没写死在代码里」，查不出「阈值被改了」。
    // 2026-11-16 实测：cut.high 0.45→0.50，gate 全绿，但同一份 z 的结论从可判翻成存疑。
    const smoke = path.join(cwd, 'vm', 'smoke.mjs');
    // 它是唯一能发现「阈值被偷偷改了」的对拍（本文件上面那句注释自承）。缺了就是这一步没验 → 红，不是跳过。
    if (!fs.existsSync(smoke)) return { ok: false, detail: '缺少 vm/smoke.mjs：judge 与 oracle-contract 的对拍没有执行（2026-11-29 审计 P1-9）' };
    const r = run(process.execPath, [smoke], cwd, 60000);
    let out = null;
    const text = r.out.trim().split('\n').pop() || '';
    try { out = JSON.parse(text); } catch { /* 下面按退出码报 */ }
    if (!out) return { ok: false, detail: 'vm/smoke.mjs 没输出可解析的 JSON（退出码 ' + r.code + '）' };
    if (out.ok) return { ok: true, detail: out.checked + ' 组参考向量重算一致（契约 v' + out.contractVersion + '）' };
    const first = (out.failed && out.failed[0]) || {};
    return { ok: false, detail: '参考向量重算不一致（' + (out.failed ? out.failed.length : 0) + ' 组）：' + (first.name || '?') + ' —— ' + (first.why || '') };
  }));

  // 2026-11-30 加：跨文件影响（吸收 Greptile 的那一半）。
  // 前面所有步都是「本文件自己站得住吗」，没有一步回答「别人会不会被我弄坏」。
  // 这条不需要模型：调用方 import 的名字在改动后不存在了，跑起来就炸 —— 所以它能判红。
  steps.push(mkStep('impact', () => {
    const imp = impactOf(cwd, { base: 'HEAD' });
    if (imp.err) return { ok: true, skip: true, detail: '算不出影响面（' + imp.err + '）' };
    if (!imp.changed.length) return { ok: true, detail: '没有改动，没有调用方会被弄坏' };
    if (imp.breaking.length) {
      const first = imp.breaking[0];
      return { ok: false, detail: 'BREAKING ' + imp.breaking.length + ' 处：' + first.file + ' 删了 ' + first.removed + '，' + first.importer + ':' + first.line + ' 还在 import' };
    }
    return { ok: true, detail: imp.one };
  }));

  steps.push(mkStep('tests', () => {
    if (nested) return { ok: true, skip: true, detail: '嵌套调用（闸门在测试里被调），跳过回归避免递归' };
    if (opts.skipTests) return { ok: true, skip: true, detail: '--no-tests' };
    const r = run(process.execPath, ['test/all.mjs'], cwd, opts.testTimeoutMs || 300000);
    const tail = r.out.split('\n').filter(Boolean).slice(-1)[0] || '';
    return { ok: r.code === 0, detail: tail.trim() };
  }));

  steps.push(mkStep('pollution', () => {
    const bad = findPollutedSources(cwd);
    return bad.length
      ? { ok: false, detail: '源文件里混进了测试内容：' + bad.join(', ') + '（把测试拆回 test/，源文件只留实现）' }
      : { ok: true, detail: '源文件是源文件' };
  }));

  steps.push(mkStep('accept', () => {
    const files = (opts.files || []).filter((f) => /\.mjs$/.test(f));
    if (!files.length) return { ok: true, skip: true, detail: '没指定文件（给 --files 才跑五层验收）' };
    const bad = [];
    for (const f of files) {
      const r = run(process.execPath, [path.join(cwd, 'packages/accept/bin/accept.mjs'), f, '--json'], cwd, 60000);
      if (r.code !== 0) bad.push(f);
    }
    return bad.length ? { ok: false, detail: '验收未过：' + bad.join(', ') } : { ok: true, detail: files.length + ' 个文件五层验收通过' };
  }));

  steps.push(mkStep('e2e', () => {
    // 第 10 步：零件都对，接起来还能跑吗？没配置就 skip（并说清是「没人定义过」）。
    if (opts.skipE2E) return { ok: true, skip: true, detail: '--no-e2e' };
    const r = runE2E(cwd);
    return { ok: r.ok, skip: r.skip, detail: r.detail };
  }));

  // 2026-11-30 加：交付前「真跑过一次」的证据。
  // 为什么这一步必须存在：一晚上修 6 个缺陷，没有一个写错，全是「从来没真跑过」——
  // 补票写了两个月没生效、削路写了没生效、引用形状三种格式只测了一种。
  // 为什么默认只 skip 不判红：它会把每个正在改代码的人立刻判红，而天天红的闸门等于没有闸门。
  // 收工 / CI 用 --require-proof 才让它算失败；skip 本来就不计入「全绿」，所以它不会冒充验过。
  steps.push(mkStep('delivery-proof', () => {
    const v = proofVerdict(cwd);
    if (!v.required) return { ok: true, detail: v.why };
    if (v.ok) return { ok: true, detail: v.why };
    const fix = '登记一次：node atwo.mjs proof "<做了什么>" --cmd "<真跑的命令>"';
    if (opts.requireProof) return { ok: false, detail: v.why + '。' + fix };
    return { ok: true, skip: true, detail: '没验：' + v.why + '。' + fix + '；或加 --require-proof 让这一步判红' };
  }));

  // 叛逆之剑的攻防账本接进闸门 —— 2026-12-03。
  // 之前它红不红跟洞开不开没关系，等于「体检报告说你有两个问题，结论还是及格」。
  // 默认只 skip 不判红，理由和 delivery-proof 一样：天天红的闸门等于没有闸门。
  // 收工 / CI 用 --require-rebellion 才让它算失败；skip 本来就不计入「全绿」。
  // DESIGNED_HOLES 是「已确认是设计边界、不打算修」的两条 —— 写在这里才有意义，
  // 否则白名单会变成「把不想修的悄悄藏起来」的口袋。
  steps.push(mkStep('rebellion', () => {
    const DESIGNED_HOLES = new Set([
      'owta-ground-cannot-attest-identity', // 单机文件系统里，能写文件的人本来就能写
      'owta-read-internal-free',            // owta 自己写着「读账本不占地方」
    ]);
    const p = path.join(cwd, 'rebellion', '.rebel', 'attacks.jsonl');
    if (!fs.existsSync(p)) return { ok: true, skip: true, detail: '没有攻防账本（rebellion 还没跑过）' };
    let recs = [];
    try {
      recs = fs.readFileSync(p, 'utf8').split('\n').filter(Boolean)
        .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    } catch { return { ok: true, skip: true, detail: '账本读不了' }; }
    // 账本是追加式的：同一条弹药有很多行，当前状态只认最后一次判定。
    const latest = new Map();
    for (const r of recs) if (r.id) latest.set(r.id, r);
    const open = [...latest.values()].filter((r) => r.verdict === 'hole');
    const unexpected = open.filter((r) => !DESIGNED_HOLES.has(r.id));
    const designed = open.filter((r) => DESIGNED_HOLES.has(r.id));
    const tail = designed.length
      ? '；另有 ' + designed.length + ' 条是已确认的设计边界（' + designed.map((r) => r.id).join(' / ') + '）'
      : '';
    if (!unexpected.length) return { ok: true, detail: '没有未确认的洞' + tail };
    const list = unexpected.map((r) => r.id).join(' / ');
    const fix = '重打一遍：node rebellion/rebellion.mjs probe；修不了就写进 lib/gate.mjs 的 DESIGNED_HOLES 并说明理由';
    if (opts.requireRebellion) {
      return { ok: false, detail: unexpected.length + ' 条洞开着：' + list + tail + '。' + fix };
    }
    return {
      ok: true,
      skip: true,
      detail: '没验：' + unexpected.length + ' 条洞开着：' + list + tail + '。' + fix + '；或加 --require-rebellion 让这一步判红',
    };
  }));

  steps.push(mkStep('uncommitted', () => {
    const r = run('git', ['status', '--porcelain'], cwd, 20000);
    if (r.code !== 0) return { ok: true, skip: true, detail: '不是 git 仓库' };
    const n = r.out.split('\n').filter(Boolean).length;
    return { ok: true, detail: n ? n + ' 项未提交（不影响闸门，但别人看不见）' : '干净' };
  }));

  const failed = steps.filter((s) => !s.ok);
  return {
    contract: 'atwo-gate/1',
    ok: failed.length === 0,
    elapsedMs: Date.now() - started,
    steps,
    failed: failed.map((s) => s.name),
    nested,
    next: failed.length
      ? '先修 ' + failed.map((s) => s.name).join('、') + '，再看 ' + failed[0].detail
      : (function () {
        // 跳过步不等于验过：不写清「几步没验」，读者会把 – 当 ✓（2026-11-29 审计 P1-8）
        const sk = steps.filter((x) => x.skip).map((x) => x.name);
        return sk.length
          ? '可以提交了（但有 ' + sk.length + ' 步没验：' + sk.join('、') + '）'
          : '可以提交了（atwo gate 全绿）';
      })(),
  };
}

// 挑选「该被五层验收」的文件。判据不是「改了什么都验」，而是「这次交付物里有什么」：
// 测试、文档、fixtures 由 gate 其它步覆盖，塞进来只会把真交付物挤出上限。
export const ACCEPT_MAX = 8;
const ACCEPT_EXT = ['.mjs', '.js', '.cjs'];
const ACCEPT_SKIP = ['test', 'fixtures', 'docs', '_probe', 'memory', 'collab', 'reviews', 'packages', '.atw'];
const ACCEPT_BS = String.fromCharCode(92);
const ACCEPT_NL = String.fromCharCode(10);
export function acceptTargets(opts = {}) {
  const cwd = opts.cwd || process.cwd();
  const max = Number.isFinite(opts.max) && opts.max > 0 ? Math.floor(opts.max) : ACCEPT_MAX;
  const out = [];
  const seen = new Set();
  const push = (f) => {
    const rel = String(f || '').replaceAll(ACCEPT_BS, '/').trim();
    if (!rel || seen.has(rel)) return;
    if (path.isAbsolute(rel) || rel.startsWith('..')) return;
    if (!ACCEPT_EXT.some((x) => rel.toLowerCase().endsWith(x))) return;
    if (ACCEPT_SKIP.includes(rel.split('/')[0])) return;
    if (!fs.existsSync(path.resolve(cwd, rel))) return;
    seen.add(rel);
    out.push(rel);
  };
  // 任务自己声明的排前面：它比「这次碰过的所有文件」更接近交付物。
  for (const f of opts.relatedFiles || []) push(f);
  const diffs = run('git', ['diff', '--name-only', 'HEAD'], cwd, 20000);
  const others = run('git', ['ls-files', '--others', '--exclude-standard'], cwd, 20000);
  for (const line of ((diffs.out || '') + ACCEPT_NL + (others.out || '')).split(ACCEPT_NL)) push(line);
  return out.slice(0, max);
}

export function formatGate(r) {
  const sk = r.steps.filter((x) => x.skip);
  // skip 的步骤 ok 也是 true（step() 里是 r.ok !== false），所以这里必须再减掉 skip。
  // 原来只 filter(x => x.ok)：11 步里 8 绿 3 跳过，标题打成「11 绿 / 3 跳过」，同一批数了两次。
  // 2026-11-30 审计：b642a2a 只改了「skip 不许算进全绿」的判定，formatGateBrief 也跟着改了
  // （它用 steps.length - skn），唯独这里漏掉 —— 跟 done_gate 与 accept_targets 那两处同一类错。
  const greens = r.steps.filter((x) => x.ok && !x.skip).length;
  const head = r.ok
    ? '✓ ' + greens + ' 绿' + (sk.length ? ' / ' + sk.length + ' 跳过（没验）' : ' 全绿')
    : '✗ ' + r.failed.join('、') + ' 没过';
  const lines = ['闸门 ' + head + ' · ' + r.elapsedMs + 'ms'];
  for (const s of r.steps) {
    const mark = s.skip ? '– ' : s.ok ? '✓ ' : '✗ ';
    lines.push('  ' + mark + s.name.padEnd(12) + String(s.ms).padStart(6) + 'ms  ' + s.detail);
  }
  lines.push('');
  lines.push(r.next);
  return lines.join('\n');
}

// 给 done 用：只印结论与红行。全绿时两行，红时只列没过的那几步 ——
// 收工那一刻要的是「能不能交」，不是九行体检报告。
export function formatGateBrief(r) {
  const red = r.steps.filter((s) => !s.ok);
  const skn = r.steps.filter((x) => x.skip).length;
  const lines = ['闸门 ' + (r.ok ? '✓ ' + (r.steps.length - skn) + ' 绿' + (skn ? ' / ' + skn + ' 跳过' : '') : '✗ ' + r.failed.join('、') + ' 没过') + ' · ' + r.elapsedMs + 'ms'];
  for (const s of red) lines.push('  ✗ ' + s.name + '：' + String(s.detail || '').slice(0, 300));
  if (!r.ok) lines.push('', '单跑：node atwo.mjs gate');
  return lines.join(String.fromCharCode(10));
}

// ─────────── 快档：只回答「我刚动过的东西还站得住吗」 ───────────
// 全量闸门 10-24s，人只会在收工跑一次；要让检查变成习惯，它必须比「想一想」还便宜。
// 所以这里刻意不追求覆盖：只查三件「刚做完就会错」的事 ——
//   ① 新文件没进 git（别人 clone 下来 ERR_MODULE_NOT_FOUND，历史上抓到过 3 次）
//   ② 改动过的文件语法错（node --check 只对这些跑）
//   ③ 有未提交的东西（不是错，是提醒：别人看不见）
// 不做闭包全图、不跑测试、不跑 e2e —— 那是全量闸门的事，别在这里偷偷做。
export async function runQuick(cwd) {
  const started = Date.now();
  const steps = [];
  const git = run('git', ['status', '--porcelain'], cwd, 20000);
  const lines = git.code === 0 ? git.out.split('\n').filter(Boolean) : [];
  const untracked = lines.filter((l) => l.startsWith('?? ')).map((l) => l.slice(3).trim());
  const modified = lines.filter((l) => /^( M|M |MM|A |AM)/.test(l)).map((l) => l.slice(3).trim());
  // .atw/ 是运行时目录（探针、临时脚本），不进 git 也不算源码 —— 把它算进来只会让快档变慢。
  const isSrc = (p) => /\.(mjs|js)$/.test(p) && !p.includes('node_modules') && !/^\.atw\//.test(p);

  steps.push(step('untracked-src', () => {
    const fresh = untracked.filter(isSrc);
    // 查到问题就不能判绿。原来无条件 ok:true，屏幕上 ✓ 着报「2 个新源码还没进 git」——
    // 新人看到勾就以为没事，那两个文件永远不会被提交（2026-11-30 ONBOARDING 实测：
    // 一个从没听过 MG 的 agent 五分钟就撞上了，而我讲六层结构时没看见）。
    return { ok: !fresh.length, detail: fresh.length ? fresh.length + ' 个新源码还没进 git：' + fresh.slice(0, 5).join(', ') + (fresh.length > 5 ? ' …' : '') : '没有新源码' };
  }));

  // 串行 node --check 在 Windows 上是 77ms/文件（进程创建占大头），40 个就 3s。
  // 并发 8 路后约 0.4s —— 快档的意义全在这个数字上，不然它又变成「收工才跑」。
  steps.push(await stepAsync('syntax-touched', async () => {
    const touched = [...new Set([...untracked, ...modified])].filter(isSrc);
    const bad = [];
    let next = 0;
    const worker = async () => {
      while (next < touched.length) {
        const f = touched[next++];
        const r = await runCheck(f, cwd);
        if (r.code !== 0) bad.push(f + '：' + r.text.split('\n').slice(0, 3).join(' / '));
      }
    };
    await Promise.all(Array.from({ length: Math.min(8, touched.length || 1) }, worker));
    return bad.length
      ? { ok: false, detail: bad.length + ' 个语法错：' + bad.slice(0, 3).join(' | ') }
      : { ok: true, detail: touched.length + ' 个动过的文件语法通过' };
  }));

  steps.push(step('dirty', () => ({ ok: true, detail: lines.length ? lines.length + ' 项未提交（别人看不见）' : '干净' })));

  const failed = steps.filter((s) => !s.ok);
  return {
    contract: 'atwo-gate/1',
    ok: failed.length === 0,
    quick: true,
    elapsedMs: Date.now() - started,
    steps,
    failed: failed.map((s) => s.name),
    next: failed.length
      ? '先修 ' + failed.map((s) => s.name).join('、') + '：' + failed[0].detail
      : '快档绿（只查了动过的文件；要说「改完了」还得跑一次全量 atwo gate）',
  };
}