// 第一刀：让子会话能动手，但动在影子里。
// 硬约束（实测得出，别改）：
// 1) 主仓库一个字节都不许被子会话直接写 —— 全部写到 git worktree 影子副本里；
// 2) 产出的唯一形态是 patch，不是「已经改好了」；合不合由人/闸门决定；
// 3) 验收不过整份丢，不保留半成品（11-16 那次 vm/judge.mjs 被 LLM 回答覆写成 3 行就是没有这一层）。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createWorktreeSync, releaseWorktree, overlayWorkingTree } from './worktree.mjs';
import * as COST from './taskcost.mjs';
import * as GUARD from './grant-guard.mjs';
// 尺子清单复用 redloop 的那一份：两处各写一遍，迟早会有一边漏掉新文件。
import { RULER_FILES, RULER_PREFIX } from './redloop.mjs';

export const PATCH_CONTRACT = 'atwo-patch/1';
// Bash 是必需的：不跑 `node --check`、不跑测试，它自己不知道写对了没有。
export const WRITE_TOOLS = 'Read,Grep,Glob,Edit,Write,Bash';
export const MAX_WRITE_PARTS = 3;
// 连续失败后的降级形态：不给写权限，只要它说清卡在哪。
export const REPORT_TOOLS = 'Read,Grep,Glob';
export const CODE_EXT = /\.(mjs|js|cjs)$/i;
// 补丁判红自动回头一次（2026-11-25）。只一次：patch 一路已经 33s 起，翻倍换一次自愈机会是赚的，
// 两次就是烧钱，而且第二次往往只是在同一处打转（redloop 的 no-progress 判据说的就是这件事）。
export const MAX_PATCH_RETRY = 1;

// 尺子 = 「改了它就不是修好，是把题改了」。
// 判据必须落在文件清单上，不能压进提示词：提示词是劝，清单是拦（2026-11-16 vm/judge.mjs 被覆写的教训）。
export function isRulerPath(rel, code) {
  const p = String(rel || '').replace(/\\/g, '/');
  if (!p) return false;
  if (RULER_FILES.includes(p)) return true;
  if (!RULER_PREFIX.some((x) => p.startsWith(x))) return false;
  // 只新建（未跟踪 / 意图新增）的测试文件不算改尺子 —— 加测试是正常活。
  // 删或改已有测试照拦：那才是把题改宽。
  if (code === '??' || code === 'A') return false;
  return true;
}

// 行尾必须和 worktree 检出时一致：createWorktreeSync 用 `-c core.autocrlf=false -c core.eol=lf` 建的副本，
// 后续 git 调用若走默认 autocrlf，`status` 会说文件变了而 `diff` 规范化后是空的 ——
// 现象就是「子会话没改却报 empty-diff」，2026-11-17 实测卡在这一步。
const GIT_CONF = ['-c', 'core.autocrlf=false', '-c', 'core.eol=lf'];
function runGit(cwd, args) {
  return spawnSync('git', [...GIT_CONF, ...args], { cwd, encoding: 'utf8', timeout: 60000, windowsHide: true });
}

// grantText：父进程刚核过的授权原话（guard 的 allow 理由）。
// 为什么必须写进子提示词（2026-12-03 实测的真因）：仓库里的 AGENTS.md 规定「改代码一律走 mg patch，
// 不许直接 Edit/Write」，子会话老老实实照做 → 三次派活全部 no-change，答案原文是
// 「没有创建文件：mg patch 在授权这一步就被拦下了，我按规矩退回，不自行绕过」。
// 它没错：它不知道**它自己就是 mg patch 的那一层**，也不知道父进程已经核过授权。
// 所以这一段不是施压，是把父进程已经掌握的事实交给它。
export function buildWritePrompt(task, index = 1, total = 1, grantText = null, opts = {}) {
  const seg = total > 1 ? `（第 ${index}/${total} 路：只看你这一路要改的文件，别碰别路）` : '';
  const canWrite = !(opts && opts.canWrite === false);
  return [
    '# 任务' + seg,
    String(task || '').trim(),
    '',
    '## 硬约束（违反就整份作废）',
    ...(canWrite ? [
      '1. 你在一份**副本**里工作，改完会以 patch 形式交上去；不要执行任何 git 写操作（commit / push / checkout / reset / add 都不许）。',
      '2. 只改完成任务必需的文件。不要顺手重构、不要补注释、不要新建与本任务无关的文件。',
      '3. 改完自己验：`node --check <你改的每个 .mjs>`；如果仓库里有对应测试，跑它（`node test/<名字>.test.mjs`）。',
      '4. 回答里必须写清：改了哪几个文件、每个文件为什么必须改、验收命令与真实输出。',
    ] : [
      '1. 你看到的文件内容都是父进程贴给你的，你没有工具，读不到仓库的其它文件。',
      '2. 只改完成任务必需的文件。不要顺手重构、不要补注释、不要新建与本任务无关的文件。',
      '3. 你不用自己 verify，父进程会验；但你要保证输出是能通过 node --check 的完整代码。',
      '4. 回答按下面的格式给，只输出文件块：',
      '   - 每个要改的文件用这种形式给出（三反引号 + file: + 仓库内相对路径）：',
      '     ```file:lib/foo.mjs',
      '     <这个文件的完整内容，不要省略，不要写「...其余不变」>',
      '     ```',
      '   - 只输出文件块，不要写解释、不要写「改好了」这类话。',
      '   - 不完整的文件（带省略号的）会被整份拒收。',
    ]),
    '5. 做不到就直说做不到，不要为了交差写一半。',
    ...(grantText ? [
      '',
      '## 这次派活的授权（父进程刚核过，不是你在自己给自己开）',
      String(grantText).trim(),
      '',
      '这条不用你再核一遍，也别再退回来说「应该走 mg patch」：**你现在就是 mg patch 的那一层**，',
      '你面前这份是 git worktree 一次性副本，改完只会变成 patch 交回去，合并与验收由父进程负责。',
      '所以本窗口里直接用 Edit/Write 改文件；改完不要 git commit / push。',
    ] : []),
  ].join('\n');
}

// 判红之后重派用的任务书。三件事必须写进去：红在哪（原文，不是我转述）、不许动什么、原任务是什么。
// 「红点原文」是这一层的全部价值 —— 写成「再改改」的话第二轮会重犯第一轮（redloop 实测）。
export function buildRedPrompt(originalTask, part) {
  const p = part || {};
  const L = ['上一轮已经派过一次，验收没过。先只修让它红的那件事。', '', '## 它红在哪（闸门原话）'];
  L.push('- ' + String(p.reason || '未说明'));
  const syn = (p.syntax && p.syntax.results || []).filter((x) => !x.ok);
  for (const s of syn.slice(0, 4)) L.push('  · 语法：' + s.path + (s.err ? ' — ' + String(s.err).split('\n')[0].slice(0, 160) : ''));
  const tests = p.tests || {};
  if (tests && !tests.skipped && !tests.ok) {
    L.push('  · 验收：' + String(tests.cmd || '(未配置)') + ' → exit ' + String(tests.code));
    const tail = String(tests.out || '').trim().split('\n').slice(-12).join('\n');
    if (tail) { L.push('  · 它的输出（尾部）：'); L.push(tail); }
  }
  L.push('');
  L.push('## 这一轮不许做的事');
  L.push('不许改 ' + RULER_FILES.join('、') + '，也不许改 test/ 下的任何文件。');
  L.push('把断言改宽、把测试删掉、把闸门绕过 —— 都算把题改了，这一整轮会被丢弃并记成 ruler-touched。');
  L.push('');
  L.push('## 原任务（不要换目标，只修红点）');
  L.push(String(originalTask || '').trim());
  return L.join('\n');
}

// 副本里叠了主仓库未提交的改动 —— 不先固化基线，`git status` 会把「别人改了没提交」
// 当成「子会话改了」，patch 里就会混进不是它写的东西。
// 2026-11-17 实测踩到：主仓库当时有 6 项未提交，假会话什么都没干，patch 却非空。
// paths 给了就只固化这些路径（overlay 叠进来的那些）。
// 为什么：副本从 HEAD 检出、index 与工作区本来就一致，与 HEAD 不同的只有 overlay 的那十几个文件；
// 全仓库 `add -A` 要把 474 个文件逐个 stat+hash，实测 1.5–3.3s，而只 add 这十几个是毫秒级。
// 不传 paths 时退回全仓库 add -A（保守路径，行为与以前完全一致）。
export function baselineStage(dir, paths) {
  const only = Array.isArray(paths) ? paths.filter((p) => String(p || '').trim()) : [];
  const args = only.length ? ['add', '-A', '--', ...only] : ['add', '-A'];
  const r = runGit(dir, args);
  return { ok: r.status === 0, reason: r.status === 0 ? null : String(r.stderr || '').slice(0, 200), staged: only.length };
}

// 不能用 git status 判「子会话改了什么」：基线固化（add -A）之后，status 的前两位是相对 HEAD 的，
// 而 HEAD 里本来就没有 overlay 进来的未提交改动 —— 于是永远非空，patch 会混进不是它写的东西。
// 只看「index 与工作区的差」+「未跟踪文件」，才等于「子会话这一轮动了什么」。
export function changedFiles(dir) {
  const mod = runGit(dir, ['diff', '--name-only', '-z']);
  const added = runGit(dir, ['diff', '--name-only', '--diff-filter=A', '-z']);
  const unt = runGit(dir, ['ls-files', '--others', '--exclude-standard', '-z']);
  if (mod.status !== 0 || unt.status !== 0) {
    const why = String((mod.status !== 0 ? mod.stderr : unt.stderr) || '').slice(0, 200);
    return { ok: false, files: [], reason: 'status-failed: ' + why };
  }
  const norm = (s) => String(s || '').split(path.sep).join('/');
  const addedSet = new Set(String(added.stdout || '').split('\0').filter(Boolean).map(norm));
  const files = [];
  for (const rel of String(mod.stdout || '').split('\0')) {
    if (rel) files.push({ path: norm(rel), code: addedSet.has(norm(rel)) ? 'A' : 'M' });
  }
  for (const rel of String(unt.stdout || '').split('\0')) {
    if (rel) files.push({ path: norm(rel), code: '??' });
  }
  return { ok: true, files, reason: null };
}

// 新文件不在 git diff 里 —— 先 add -N 打成「意图新增」，否则子会话新建的文件会从 patch 里消失。
// 这一步只发生在这份一次性副本里，不影响主仓库。
export function diffOf(dir, cwd) {
  if (cwd) alignEolToMain(dir, cwd);
  runGit(dir, ['add', '-N', '.']);
  const d = runGit(dir, ['diff', '--binary', '--no-color']);
  return { ok: d.status === 0, diff: String(d.stdout || ''), reason: d.status === 0 ? null : String(d.stderr || '').slice(0, 200) };
}

export function diffStatOf(dir) {
  runGit(dir, ['add', '-N', '.']);
  const d = runGit(dir, ['diff', '--stat', '--no-color']);
  return String(d.stdout || '').trim();
}

// 只对改动的代码文件跑 node --check：不碰 md/json，也不对整仓跑（那要 20 秒）。
export function syntaxCheck(dir, files, { nodeExe = process.execPath } = {}) {
  const targets = files.filter((f) => CODE_EXT.test(f.path) && f.code !== 'D');
  const results = [];
  for (const f of targets) {
    const r = spawnSync(nodeExe, ['--check', f.path], { cwd: dir, encoding: 'utf8', timeout: 60000, windowsHide: true });
    results.push({ path: f.path, ok: r.status === 0, code: r.status, err: r.status === 0 ? null : String(r.stderr || '').trim().split(/\r?\n/).slice(0, 4).join(' ') });
  }
  return { ok: results.every((x) => x.ok), checked: results.length, results };
}

export function runTests(dir, cmd, { timeoutMs = 600000 } = {}) {
  if (!cmd) return { ok: true, skipped: true, cmd: null, code: null, out: '' };
  const r = spawnSync(cmd, { cwd: dir, shell: true, encoding: 'utf8', timeout: timeoutMs, windowsHide: true });
  const out = (String(r.stdout || '') + String(r.stderr || '')).trim();
  const tail = out.split(/\r?\n/).slice(-12).join('\n');
  return { ok: r.status === 0, skipped: false, cmd, code: r.status, timedOut: r.signal === 'SIGTERM', out: tail };
}

export function savePatch(root, diff, stamp) {
  const dir = path.join(root, '.atw', 'patches');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${stamp}.patch`);
  fs.writeFileSync(file, diff, 'utf8');
  return file;
}

function stampOf() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// 导出是给 lib/tourney.mjs 用的：锦标赛的多路并行、先到先得，需要能单独驱动一路。
// runPatch 内部仍是串行（同一仓库多 worktree 并行写会把 CPU 打满），这条边界没变。
export async function runOnePart(opts, index, total, stamp) {
  const { cwd, task, ask, timeoutMs, maxTurns, testCmd, model, onProgress, readOnly } = opts;
  const made = createWorktreeSync(cwd, {});
  if (!made.ok) return { index, ok: false, reason: 'worktree: ' + (made.reason || 'unknown'), dir: null };
  const dir = made.dir;
  const started = Date.now();
  const out = { index, ok: false, dir, changed: [], diffStat: '', diff: '', syntax: null, tests: null, answer: '', reason: null, elapsedMs: 0, patchPath: null };
  try {
    const ov = overlayWorkingTree(cwd, dir);
    if (!ov.ok && ov.reason) out.overlayReason = ov.reason;
    const base = baselineStage(dir, ov.paths || []);
    if (!base.ok) out.overlayReason = (out.overlayReason || '') + ' baseline: ' + base.reason;
    if (typeof onProgress === 'function') onProgress({ phase: 'worktree', index, dir, overlay: ov });
    const writePrompt = buildWritePrompt(task, index, total, opts.grantText || null);
    let r = null;
    let askError = null;
    try {
      r = await ask(writePrompt, {
        cwd: dir,
        timeoutMs,
        model,
        tools: readOnly ? REPORT_TOOLS : WRITE_TOOLS,
        permissionMode: readOnly ? undefined : 'bypassPermissions',
        maxTurns,
      });
    } catch (e) {
      askError = e;
      r = { text: '' };
    }
    // 记账：patch 是最花钱的口（子会话要反复 Read/Edit/跑测试）。
    // lane 这里拿不到（ask 是注入进来的，函数签名里没有通道 id）→ 记成 'patch'，
    // 宁可维度粗一点也不编一个假通道名 —— 假通造会让 byLane 的账对不上真的派活记录。
    // produced：这一路到底有没有产出（改到文件 / 降级模式下有没有交诊断），
    // 不是「模型回了话」。记账在早退分支之前，所以先探一次改动面。
    const preChanged = readOnly ? 0 : changedFiles(dir).files.length;
    try {
      COST.recordAsk(cwd, { taskId: process.env.ATWO_RUN_ID || '', kind: 'patch-child', lane: 'patch', model, askResult: r, promptChars: writePrompt.length, produced: readOnly ? String((r && r.text) || '').trim().length > 0 : preChanged > 0 });
    } catch { /* 记账失败不该让一个补丁白做 */ }
    out.answer = String((r && r.text) || '');
    if (readOnly) {
      // 降级模式：不改文件，只交诊断。改不出能过验收的代码时，硬写只会重复失败。
      out.ok = out.answer.trim().length > 0;
      out.report = out.answer;
      if (!out.ok) out.reason = 'empty-report: 降级模式也要给出卡在哪';
      return out;
    }
    const ch = changedFiles(dir);
    out.changed = ch.files;
    if (ch.files.length === 0) {
      out.reason = askError ? ('exception: ' + String(askError && askError.message)) : 'no-change: 子会话一个文件都没改';
      return out;
    }
    if (askError) {
      out.warn = '子会话中途报错（' + String(askError && askError.message || '').slice(0, 80) + '），但副本里已有改动 —— 继续验';
    }
    out.diffStat = diffStatOf(dir);
    // 尺子守卫（2026-11-25）：子会话最容易的作弊不是写错代码，是把测试改宽、把闸门绕过 ——
    // 那样 runTests 会通过，patch 被接受，尺子改动顺手进了补丁。
    // 守卫必须在跑测试之前：等测试绿了再查，账已经记成「它做对了」。
    const rulers = ch.files.map((f) => (isRulerPath(f.path, f.code) ? f.path : null)).filter(Boolean);
    if (rulers.length) {
      const rl = diffOf(dir, cwd);
      if (rl.ok) out.diff = rl.diff;
      out.reason = 'ruler-touched: ' + rulers.join(', ');
      out.rejectedPath = out.diff ? savePatch(cwd, out.diff, stamp + '-rejected-' + index) : null;
      return out;
    }
    // 失败也要留下它写了什么 —— 只存通过的 patch，出了红就只能重跑一遍去猜原因（2026-11-17 实测踩到）。
    const early = diffOf(dir, cwd);
    if (early.ok) out.diff = early.diff;
    out.syntax = syntaxCheck(dir, ch.files);
    if (!out.syntax.ok) {
      const bad = out.syntax.results.filter((x) => !x.ok).map((x) => x.path);
      out.reason = `syntax: ${bad.join(', ')}`;
      out.rejectedPath = out.diff ? savePatch(cwd, out.diff, stamp + '-rejected-' + index) : null;
      return out;
    }
    out.tests = runTests(dir, testCmd, { timeoutMs });
    if (!out.tests.ok) {
      out.reason = `tests: ${out.tests.cmd} → exit ${out.tests.code}`;
      out.rejectedPath = out.diff ? savePatch(cwd, out.diff, stamp + '-rejected-' + index) : null;
      return out;
    }
    const d = early.ok ? early : diffOf(dir, cwd);
    if (!d.ok || !d.diff.trim()) {
      out.reason = 'empty-diff: 改动读不出版本差异';
      return out;
    }
    out.diff = d.diff;
    out.patchPath = savePatch(cwd, d.diff, total > 1 ? `${stamp}-${index}` : stamp);
    out.ok = true;
    return out;
  } catch (err) {
    out.reason = 'exception: ' + (err && err.message);
    return out;
  } finally {
    out.elapsedMs = Date.now() - started;
    // 副本必须销毁：留着会占磁盘，也会让下次 listWorktrees 分不清谁是活的。
    await releaseWorktree(dir, { repo: cwd });
  }
}

export async function runPatch(opts = {}) {
  const started = Date.now();
  const cwd = path.resolve(opts.cwd || process.cwd());
  const total = Math.max(1, Math.min(MAX_WRITE_PARTS, Math.floor(Number(opts.parts) || 1)));
  const base = {
    cwd,
    task: opts.task,
    ask: opts.ask || opts.writeAsk,
    timeoutMs: Number(opts.timeoutMs) || 600000,
    maxTurns: Number(opts.maxTurns) || 24,
    testCmd: opts.testCmd || null,
    model: opts.model || null,
    onProgress: opts.onProgress,
    // 这个字段漏过一次：runPatch({readOnly:true}) 传了、base 没复制，
    // 于是降级模式照样给写权限，report 永远是空的（2026-11-17 真跑抓到）。
    readOnly: !!opts.readOnly,
  };
  if (typeof base.ask !== 'function') {
    return { contract: PATCH_CONTRACT, ok: false, error: '没有可用的写入通道（ask 未注入）', parts: [], elapsedMs: 0 };
  }
  // 授权守卫（2026-11-23 接线）：patch 会写工作树，而默认授权是「写禁止」——
  // 所以这条路一签授权就被拦。这是正确的：改代码该有人点头，不该是 AI 自己决定。
  // write 要看降级：readOnly 模式一个字节都不写，却要人先点「放开写权限」才能跑，
  // 是把「问一句」变成「挡住只读探针」（2026-11-24 授权书 v2 落地当天，patch_readonly 两条当场红）。
  const gd = GUARD.guard(cwd, { verb: 'patch', lane: opts.lane || 'codebuddy', parts: total, write: !opts.readOnly });
  const grantText = gd.ok ? String(gd.reason || '') + '（判据：authority/grants.json）' : null;
  // 授权原话要一路传到子提示词（base 在上面就建好了，这里补字段，别在 base 里引用还没声明的变量 —— 那是 TDZ）
  base.grantText = grantText;
  if (!gd.ok) {
    return { contract: PATCH_CONTRACT, ok: false, error: GUARD.formatGuard(gd), grant: { verdict: gd.verdict, reason: gd.reason, ask: gd.askInput || null }, parts: [], elapsedMs: Date.now() - started };
  }

  const stamp = stampOf() + '-' + String(process.pid);
  const parts = [];
  const maxRetry = opts.retry === false ? 0 : Math.max(0, Math.min(Number(opts.retry) || MAX_PATCH_RETRY, 2));
  for (let i = 1; i <= total; i++) {
    // 串行：同一仓库多 worktree 并行写会让 CPU 打满、且我一次也只验得动一份。
    let p = await runOnePart(base, i, total, stamp);
    // 判红回头（2026-11-25）：原来失败只落一个 -rejected-N.patch 等人来看。
    // 只对「有明确红点可喂」的失败回头：语法、验收。no-change / empty-diff 重派同一句任务只会得到同一个结果。
    // 尺子被碰不回头 —— 那不是子会话没做好，那是它作弊，再派一次等于给它第二次机会。
    const canRetry = p && !p.ok && /^(syntax|tests):/.test(String(p.reason || '')) && !/^ruler-touched/.test(String(p.reason || ''));
    if (canRetry && maxRetry > 0) {
      const redTask = buildRedPrompt(base.task, p);
      const again = await runOnePart(Object.assign({}, base, { task: redTask }), i, total, stamp);
      again.retried = true;
      again.firstReason = p.reason;
      again.rejectedPath = again.rejectedPath || p.rejectedPath;
      p = again;
    }
    parts.push(p);
  }
  const okParts = parts.filter((p) => p.ok);
  return {
    contract: PATCH_CONTRACT,
    ok: okParts.length > 0,
    allOk: parts.length > 0 && okParts.length === parts.length,
    stamp,
    parts,
    // 降级模式也会 ok，但没有 patch —— 别把 null 当路径交出去（测试当场抓到 [null]。length===1）。
    patchPaths: okParts.map((p) => p.patchPath).filter(Boolean),
    elapsedMs: Date.now() - started,
  };
}

function whyFailed(text) {
  const t = String(text || '');
  if (/ruler-touched/.test(t)) return '改了尺子（lib/gate.mjs / pregate / should / assay / vm 契约 / test/**）—— 这是设计拦截，不是坏件，需要人手工改';
  if (/超出授权|没有写权限|allowWrite/.test(t)) return '超授权 —— 需要人放一句：mg grant set --lane <通道> --write --by human --until <日期>';
  if (/Max turns/i.test(t)) return '回合耗尽 —— 任务塞太大了，拆成一个文件、一件事再派一次（今天六次实测：单文件 43–156s 全过，双文件必超 24 回合）';
  if (/没有可用的写入通道|ask 未注入/.test(t)) return '没有可写通道 —— 检查通道是否 up，以及 roles 里有没有 writer';
  if (/worktree/i.test(t)) return '副本建不起来 —— Git 侧的问题（锁、未提交改动太多、磁盘满）';
  if (/ENOTFOUND|ECONNREFUSED|timeout|没有返回/i.test(t)) return '通道没回话 —— 先跑 mg doctor 看这条通道还活着没';
  return '';
}

export function formatPatchResult(r) {
  if (!r) return '（没有结果）';
  const applied = !!(r.apply && r.apply.ok);
  const L = [];
  if (r.error) {
    const why = whyFailed(r.error);
    return why ? '✗ ' + r.error + '\n  → ' + why : '✗ ' + r.error;
  }
  for (const p of r.parts || []) {
    const head = `第 ${p.index} 路：${p.ok ? (p.report ? '✓ 出了报告（降级，未改代码）' : '✓ 出了 patch') : '✗ ' + (p.reason || '未通过')}`;
    L.push(head);
    if (p.warn) L.push('  ⚠ ' + p.warn);
    if (!p.ok && p.reason) { const w = whyFailed(p.reason); if (w) L.push('  → ' + w); }
    if (p.changed && p.changed.length) L.push('  改了：' + p.changed.map((f) => f.path).join(', '));
    if (p.diffStat) L.push('  ' + p.diffStat.split(/\r?\n/).join('\n  '));
    if (p.tests && !p.tests.skipped) L.push(`  验收：${p.tests.cmd} → exit ${p.tests.code}${p.tests.ok ? '（过）' : '（红）'}`);
    else if (p.ok) L.push('  验收：没跑（只做了 node --check —— 形状对了，对不对没人验）');
    if (p.ok && p.patchPath) L.push(`  patch：${p.patchPath}`);
    if (p.ok && p.patchPath && !applied) L.push(`  合：git apply ${p.patchPath}`);
    if (p.retried) L.push(`  回头过一轮：上一轮红在「${String(p.firstReason || '').slice(0, 80)}」`);
    if (!p.ok && p.rejectedPath) L.push(`  它写了什么（已丢弃，仅供复盘）：${p.rejectedPath}`);
  }
  L.push(`合计 ${(r.elapsedMs / 1000).toFixed(1)}s · ${r.patchPaths.length} 份 patch（${applied ? '已合入工作区，未提交' : '主仓库未改动'}）`);
  return L.join('\n');
}

function alignEolToMain(dir, cwd) {
  const out = { checked: 0, converted: [] };
  let st;
  try {
    st = runGit(dir, ['status', '--porcelain']);
  } catch {
    return out;
  }
  if (!st || st.status !== 0) return out;
  const rels = [];
  for (const line of String(st.stdout || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    let rel = line.slice(3).trim();
    const arrow = rel.indexOf(' -> ');
    if (arrow !== -1) rel = rel.slice(arrow + 4).trim();
    if (rel.length >= 2 && rel.startsWith('"') && rel.endsWith('"')) rel = rel.slice(1, -1);
    if (rel) rels.push(rel.split('\\').join('/'));
  }
  for (const rel of rels) {
    out.checked++;
    try {
      const fd = fs.openSync(path.join(cwd, rel), 'r');
      let buf;
      try {
        buf = Buffer.alloc(4096);
        buf = buf.subarray(0, fs.readSync(fd, buf, 0, 4096, 0));
      } finally {
        fs.closeSync(fd);
      }
      let crlf = 0;
      let lf = 0;
      for (let i = 0; i < buf.length; i++) {
        if (buf[i] === 13 && buf[i + 1] === 10) { crlf++; i++; }
        else if (buf[i] === 10) lf++;
      }
      const total = crlf + lf;
      if (!total || crlf * 2 <= total) continue;
      const wt = path.join(dir, rel);
      const fixed = fs.readFileSync(wt, 'utf8').replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
      fs.writeFileSync(wt, fixed, 'utf8');
      out.converted.push(rel);
    } catch { /* 文件不在 / 读不了 / 写不了：跳过这一个 */ }
  }
  return out;
}
