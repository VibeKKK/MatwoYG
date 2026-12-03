// lib/regress.mjs —— 从 git 历史造判官（2026-12-01）
//
// 为什么需要它：quarry seam 只能找「已有测试」的单元，owta mine 只是「用已有的尺子量」。
// 真实仓库里大量 bug 是「改了代码、没补测试」，这类修复本身就是一条机器可验证的事实：
//   commit^ 上坏、commit 上好。
// 于是可以自动生成判官：候选测试必须在 commit^ 红、在 commit 绿、把修复反向变异回去必须再红。
//
// 本模块只做「找矿 + 造两棵树 + 判红绿 + 变异闸」，不做生成（生成交给 owta 进化环 / 子会话）。

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const REGRESS_CONTRACT = 'atwo-regress/1';

function git(repo, args, opts = {}) {
  const r = spawnSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    timeout: opts.timeout || 60000,
    maxBuffer: 32 * 1024 * 1024,
  });
  return { ok: r.status === 0, out: String(r.stdout || ''), err: String(r.stderr || '').trim() };
}

/** 扫历史：改了源码却没改测试的 commit —— 这些是「可能有 bug、但没留下尺子」的修复。 */
export function scanGitHistory(repo, { limit = 200, srcDirs = ['lib'], testDirs = ['test'], since = '' } = {}) {
  const args = ['log', '--no-merges', '-' + Number(limit), '--pretty=COMMIT%x09%H%x09%ad%x09%s'];
  if (since) args.push('--since=' + since);
  const r = git(repo, args);
  if (!r.ok) return { ok: false, why: 'git log 失败：' + (r.err || '未知'), candidates: [] };

  const src = srcDirs.map((d) => d.replace(/\/?$/, '/'));
  const tst = testDirs.map((d) => d.replace(/\/?$/, '/'));
  const candidates = [];

  for (const line of r.out.split('\n')) {
    if (!line.startsWith('COMMIT\t')) continue;
    const [, sha, date, subject] = line.split('\t');
    const files = git(repo, ['show', '--pretty=format:', '--name-only', sha]);
    const list = files.out.split('\n').map((x) => x.trim()).filter(Boolean);
    const touchedSrc = list.filter((f) => src.some((d) => f.startsWith(d)) || /^(index|main|atwo)\.m?js$/.test(f));
    const touchedTest = list.some((f) => tst.some((d) => f.startsWith(d)));
    if (!touchedSrc.length || touchedTest) continue;
    if (/^(chore|docs|style)\b/i.test(subject)) continue;
    candidates.push({ sha, date, subject, files: touchedSrc, hasParent: true });
  }

  return { ok: true, contract: REGRESS_CONTRACT, scanned: limit, candidates };
}

/** 把某个 commit 的「修复前」导出到独立目录，供判官跑红。 */
export function exportTree(repo, rev, destRoot) {
  const dir = path.join(destRoot, String(rev).replace(/[^\w.-]/g, '_'));
  fs.mkdirSync(dir, { recursive: true });
  const r = spawnSync('git', ['-C', repo, 'worktree', 'add', '--detach', dir, rev], {
    encoding: 'utf8',
    timeout: 180000,
  });
  if (r.status !== 0) return { ok: false, dir, why: 'worktree add 失败：' + String(r.stderr || '').trim() };
  return { ok: true, dir };
}

/** 判官：候选测试必须在坏版本红、好版本绿、变异后再次红 —— 三条缺一条都不算尺子。 */
export function judgeCandidate({
  runAt,          // (dir) => { ok, out, err }  在给定目录跑一次候选测试
  badDir,         // commit^ 的树
  goodDir,        // commit 的树
  mutate,         // (dir) => { ok, why } 把修复反向变异回去
  restore,        // (dir) => void 还原本体文件
} = {}) {
  const facts = [];
  const bad = runAt(badDir);
  facts.push({ step: 'bad', pass: bad.ok, out: String(bad.out || '').slice(0, 400) });
  if (bad.ok) return { ok: false, verdict: 'no-gradient', why: '坏版本上也通过 —— 这条题没有梯度', facts };

  const good = runAt(goodDir);
  facts.push({ step: 'good', pass: good.ok, out: String(good.out || '').slice(0, 400) });
  if (!good.ok) return { ok: false, verdict: 'good-also-red', why: '好版本上也红 —— 红的原因不是这个 bug', facts };

  const m = mutate(goodDir);
  facts.push({ step: 'mutate', ok: !!(m && m.ok), why: m && m.why });
  if (!m || !m.ok) return { ok: false, verdict: 'mutate-failed', why: '变异没做成：' + ((m && m.why) || '未知'), facts };

  const after = runAt(goodDir);
  facts.push({ step: 'mutant', pass: after.ok });
  try { if (restore) restore(goodDir); } catch { /* 还原失败不影响判定，但树会脏 */ }

  if (after.ok) return { ok: false, verdict: 'cheat', why: '把修复变异回去测试仍然绿 —— 这条测试没盯住那个 bug（作弊或太弱）', facts };
  return { ok: true, verdict: 'verified', why: '红 → 绿 → 变异再红：这条测试盯住了那个 bug', facts };
}

/** 稳定性：同一棵树连跑两次，结果必须一致（挡 flaky）。 */
export function stable(runAt, dir, times = 2) {
  const res = [];
  for (let i = 0; i < times; i += 1) res.push(!!runAt(dir).ok);
  return { ok: res.every((x) => x === res[0]), results: res };
}

export function formatRegress(result) {
  const L = [];
  if (!result || !result.ok) { L.push('✗ ' + ((result && result.why) || '没有结果')); return L.join('\n'); }
  L.push('从 git 历史找矿：扫 ' + (result.scanned || 0) + ' 个 commit，' + result.candidates.length + ' 条「改了源码但没改测试」');
  for (const c of result.candidates.slice(0, 12)) {
    L.push('  · ' + c.sha.slice(0, 8) + '  ' + c.date.slice(0, 10) + '  ' + String(c.subject).slice(0, 56));
  }
  if (result.candidates.length === 0) L.push('  （这一批没有候选：说明这段时间的改动都带了测试，或者都在文档/配置上）');
  return L.join('\n');
}

// ─────────────────────────────────────────────────────────────
// 可判性预判（2026-12-02）
//
// 实测 5 条候选后得到的排序：导出函数接缝 > CLI 副作用 > 纯内部实现。
// 这一层把那条经验变成静态检查 —— 不调模型，只看补丁文本。
//
// 判据（分数越高越好判）：
//   +3 补丁里出现新的 export（新接缝，几乎一次成型）
//   +2 改动落在「该文件本来就有 export 的同名函数」里（既有接缝换了行为）
//   +1 有 CLI 副作用痕迹（写文件 / 退出码 / 打印），且没有新 export
//   -2 只改了未导出的内部函数（要造环境夹具才测得到）
//    0 没碰 .mjs（文档/配置）→ 直接 skip
// 分级：>=3 good / 2 ok / 1 cli / <=0 hard / null skip
export function judgeabilityOf(patchText, opts = {}) {
  const text = String(patchText || '');
  const readFile = typeof opts.readFile === 'function' ? opts.readFile : null;

  // ── 逐文件逐 hunk 拆开：只有按行号定位，才能算出「这行改动落在哪个函数里」
  const blocks = [];
  let cur = null;
  let hunk = null;
  for (const line of text.split('\n')) {
    const fm = /^\+\+\+ b\/(.+)$/.exec(line);
    if (fm) { cur = { file: fm[1].trim(), hunks: [] }; blocks.push(cur); hunk = null; continue; }
    const hm = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(line);
    if (hm && cur) { hunk = { newStart: Number(hm[1]), scope: (hm[2] || '').trim(), lines: [], n: Number(hm[1]) }; cur.hunks.push(hunk); continue; }
    if (!hunk) continue;
    if (line.startsWith('+') && !line.startsWith('+++')) { hunk.lines.push({ kind: 'add', text: line.slice(1), at: hunk.n }); hunk.n += 1; }
    else if (line.startsWith('-') && !line.startsWith('---')) { hunk.lines.push({ kind: 'del', text: line.slice(1), at: hunk.n }); }
    else if (line.startsWith(' ')) { hunk.lines.push({ kind: 'ctx', text: line.slice(1), at: hunk.n }); hunk.n += 1; }
  }

  const codeBlocks = blocks.filter((b) => /\.(?:mjs|cjs|js|ts)$/.test(b.file));
  if (codeBlocks.length === 0) return { grade: 'skip', score: 0, reasons: ['没碰 .mjs：文档/配置类改动没有可断言的代码行为'] };

  const reasons = [];
  let score = 0;

  const nameOf = (l) => {
    const m = /^\s*export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z_$][\w$]*)/.exec(l);
    return m ? m[1] : null;
  };

  // ── 用真实文件判断「这个函数到底导出没导出」（补丁自身看不出来，实测这是预判错的主因）
  const enclosing = [];
  const fileExports = new Set();
  for (const b of codeBlocks) {
    let src = null;
    if (readFile) { try { src = readFile(b.file); } catch { src = null; } }
    if (src) {
      const srcLines = String(src).split(/\r?\n/);
      for (const l of srcLines) { const n = nameOf(l); if (n) fileExports.add(n); }
      for (const h of b.hunks) {
        for (const c of h.lines) {
          if (c.kind === 'ctx') continue;
          for (let i = Math.min(c.at, srcLines.length) - 1; i >= 0; i -= 1) {
            const m = /^(\s*)(export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/.exec(srcLines[i]);
            if (m) { enclosing.push({ file: b.file, name: m[3], exported: !!m[2] || fileExports.has(m[3]) }); break; }
          }
        }
      }
    }
    // 没有源码可读时退回补丁自身的上下文行（只能认出「文件里本来就有的导出」）
    for (const h of b.hunks) {
      for (const c of h.lines) { const n = nameOf(c.text); if (n && c.kind !== 'add') fileExports.add(n); }
    }
  }

  const added = [];
  const addedExportLines = [];
  for (const b of codeBlocks) {
    for (const h of b.hunks) {
      for (const c of h.lines) if (c.kind === 'add') { added.push(c.text); if (nameOf(c.text)) addedExportLines.push(c.text); }
    }
  }
  // 判新增还要看补丁自身：上下文/删除行里出现过的名字说明它「本来就在」。
  // 只靠 readFile 不够 —— 读不到（路径写错、浅克隆、非源码）时会静默退回「全部算新增」。
  const existedInPatch = new Set();
  for (const b of codeBlocks) {
    for (const h of b.hunks) {
      for (const c of h.lines) { const n = c.kind !== 'add' ? nameOf(c.text) : null; if (n) existedInPatch.add(n); }
    }
  }
  // 只用补丁自身判定「新增 vs 改既有」：readFile 会在浅克隆/路径不符时静默退回，
  // 那种不确定性不该影响分级（实测同一个 commit 在两种读法下给出不同结论）。
  const known = existedInPatch;
  const newExports = addedExportLines.filter((l) => !known.has(nameOf(l)));
  const touchedExisting = addedExportLines.filter((l) => known.has(nameOf(l)));

  if (newExports.length) {
    score += 3;
    reasons.push('新增导出接缝 ' + newExports.map(nameOf).join('、') + '：直接 import 就能断言，最好判');
  } else if (touchedExisting.length) {
    score += 2;
    reasons.push('改了已有导出的签名/行为（' + touchedExisting.map(nameOf).join('、') + '）：能 import，但要读懂它换了什么');
  }

  if (!newExports.length && !touchedExisting.length && enclosing.length) {
    const exp = [...new Set(enclosing.filter((e) => e.exported).map((e) => e.name))];
    const internal = [...new Set(enclosing.filter((e) => !e.exported).map((e) => e.name))];
    if (exp.length) {
      score += 2;
      reasons.push('改动落在已导出函数体内（' + exp.slice(0, 3).join('、') + '）：既有接缝换了行为，能判');
    } else if (internal.length) {
      score -= 2;
      reasons.push('只改了未导出的内部函数（' + internal.slice(0, 3).join('、') + '）：测它得造环境夹具，常常不值得');
    }
  }

  const sideEffect = added.some((l) => /writeFileSync|appendFileSync|process\.exit|console\.(?:log|error)|mkdirSync/.test(l));
  // 有真实副作用就至少是「命令行级」：能 spawn 就能断言，不该被判成难判。
  if (sideEffect && score < 1) {
    score = 1;
    reasons.push('有命令行可见的副作用（要 spawn 一次才能断言，成本略高但稳）');
  }

  if (!reasons.length) reasons.push('没识别到明显接缝（可能是常量/配置/注释级改动）');
  const grade = score >= 3 ? 'good' : score === 2 ? 'ok' : score === 1 ? 'cli' : 'hard';

  // ── 接缝风险（seamRisk）：判「能判」不等于「现在就能写测试」
  //
  // 两次实测都栽在这里：5fda026c（修复主体在未导出函数，补丁顺带碰了导出签名）与
  // a0407a9d（修复全在 askCodeBuddy 体内，横幅剥离是一段内联 IIFE，没有可 import 的纯函数）
  // 都被预判成 ok，实跑 good-also-red。原因是分级只问「有没有导出」，没问「这个导出能不能
  // 单独驱动到这段逻辑」。这条不改分级（改了会把能判的也判死），只如实标出来：
  // 写判官之前先看 seamRisk，为真就得先重构出纯函数，或改用 CLI 夹具。
  const onlyBody =
    newExports.length === 0 &&
    touchedExisting.length === 0 &&
    enclosing.length > 0 &&
    enclosing.every((e) => e.exported);
  const seamRisk = onlyBody && (grade === 'good' || grade === 'ok');
  if (seamRisk) {
    const names = [...new Set(enclosing.map((e) => e.name))].slice(0, 3).join('、');
    reasons.push('接缝风险：改动全在已导出函数体内（' + names + '）、又没有新导出 —— 判官可能要先重构出纯函数，或只能走 CLI 夹具');
  }

  return { grade, score, seamRisk, files: codeBlocks.map((b) => b.file).slice(0, 6), reasons };
}

export function formatJudgeability(pred) {
  const tag = { good: '好判', ok: '能判', cli: '命令行级', hard: '难判', skip: '跳过' }[pred.grade] || pred.grade;
  return tag + '（分 ' + pred.score + '）：' + pred.reasons.join('；');
}

// ── 接缝提示（seamHintsOf）：知道「该动哪一段」比知道「该重构」有用得多
//
// seamRisk 只说了「这条改动没有可 import 的接缝」。人拿到这句话仍然要自己翻补丁、
// 找函数、数行号。这个函数把那段活做完：给出「哪个文件的哪个函数、第几行到第几行、
// 建议叫什么名字」。它不写代码，只指路 —— 指得准，人或通道照着改就是一次成型。
//
// 刻意不与 judgeabilityOf 共用解析器：那段代码已经被 6 条靶子校准过，
// 动它风险大于收益。两个解析器各自小、各自测。
export function seamHintsOf(patchText, opts = {}) {
  const text = String(patchText || '');
  const readFile = typeof opts.readFile === 'function' ? opts.readFile : null;

  // 1) 拆出每个文件的每个 hunk，记下增删行落在新文件的哪一行
  const files = [];
  let cur = null;
  let hunk = null;
  for (const line of text.split('\n')) {
    const fm = /^\+\+\+ b\/(.+)$/.exec(line);
    if (fm) { cur = { file: fm[1].trim(), hunks: [] }; files.push(cur); hunk = null; continue; }
    const hm = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(line);
    if (hm && cur) { hunk = { newStart: Number(hm[1]), lines: [], n: Number(hm[1]) }; cur.hunks.push(hunk); continue; }
    if (!hunk) continue;
    if (line.startsWith('+') && !line.startsWith('+++')) { hunk.lines.push({ kind: 'add', text: line.slice(1), at: hunk.n }); hunk.n += 1; }
    else if (line.startsWith('-') && !line.startsWith('---')) { hunk.lines.push({ kind: 'del', text: line.slice(1), at: hunk.n }); }
    else if (line.startsWith(' ')) { hunk.lines.push({ kind: 'ctx', text: line.slice(1), at: hunk.n }); hunk.n += 1; }
  }

  const out = [];
    // 只加注释不算接缝：8f9afc49 就是典型 —— 它在 lib/bg.mjs 的 classifyFailure 体内
    // 只加了一行注释，提示却把它当成「该抽成纯函数」的接缝。注释没有可断言的行为，
    // 指出来只会消耗人的注意力。判据：去掉首尾空白后以 // /* * */ 或 # 开头的算注释。
    const isCommentish = (t) => {
      const x = String(t || '').trim();
      return x === '' || x.startsWith('//') || x.startsWith('/*') || x.startsWith('*') || x.endsWith('*/');
    };
  for (const f of files) {
    if (!/\.(?:mjs|cjs|js|ts)$/.test(f.file)) continue;
    let srcLines = null;
    if (readFile) { try { const src = readFile(f.file); if (src) srcLines = String(src).split(/\r?\n/); } catch { srcLines = null; } }

    // 2) 找出每个改动行所属的函数（向上找最近一个 function 声明）
    const byFn = new Map();
    for (const h of f.hunks) {
      for (const c of h.lines) {
        if (c.kind === 'ctx') continue;
        if (c.kind === 'add' && isCommentish(c.text)) continue;
        let fnName = '(顶层)';
        let fnLine = 0;
        let exported = false;
        if (srcLines) {
          for (let i = Math.min(c.at, srcLines.length) - 1; i >= 0; i -= 1) {
            const m = /^(\s*)(export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/.exec(srcLines[i]);
            if (m) { fnName = m[3]; fnLine = i + 1; exported = !!m[2]; break; }
          }
        }
        const key = fnName + '@' + fnLine;
        if (!byFn.has(key)) byFn.set(key, { fn: fnName, fnLine, exported, lines: [] });
        byFn.get(key).lines.push(c.at);
      }
    }

    for (const v of byFn.values()) {
      const lines = [...new Set(v.lines)].sort((a, b) => a - b);
      const lo = lines[0];
      const hi = lines[lines.length - 1];
      out.push({
        file: f.file,
        fn: v.fn,
        exported: v.exported,
        fnLine: v.fnLine,
        from: lo,
        to: hi,
        changedLines: lines.length,
        suggestName: v.fn === '(顶层)' ? 'extractMe' : v.fn + 'Core',
        advice: v.exported
          ? '这段逻辑住在已导出函数 ' + v.fn + ' 的体内（第 ' + lo + '–' + hi + ' 行）：它本身已是导出，先直接 import 它、喂造好的输入去断言，不必再花一次 CLI 调用；只有它依赖 ctx 或 IO 时才需要抽出纯函数（建议名 ' + (v.fn === '(顶层)' ? 'extractMe' : v.fn + 'Core') + '）'
          : '改动在未导出的内部函数 ' + v.fn + ' 里（第 ' + lo + '–' + hi + ' 行）：先导出它（或把其中一段抽成导出纯函数），否则只能走 CLI 夹具',
      });
    }
  }

  return { contract: 'atwo-seam-hint/1', hints: out };
}

export function formatSeamHints(r) {
  if (!r || !r.hints || !r.hints.length) return '没有可给的接缝提示（改动不在 .mjs 函数体内）';
  return r.hints.map((h) => '· ' + h.file + ':' + h.from + '–' + h.to + '  ' + h.advice).join('\n');
}
