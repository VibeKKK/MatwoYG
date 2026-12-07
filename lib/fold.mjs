// lib/fold.mjs —— 折叠器（G1）：把子会话的自由散文压成「一行一个可核对主张」。
//
// 为什么不是让子会话自己写摘要（2026-12-07）：摘要等于「它说自己干了什么」，
// 父审读摘要就是读二手话。折叠器只做一件事：从原文里**抽**出已经写在里面的位置引用，
// 一个字符都不改写。抽不出来 = 这条主张没有可核对的位置 → 记 unresolved，交给父审判 REVISE。
//
// 两种形态都收（都是仓库里真实出现过的写法）：
//   1. 显式引用：  `lib/taskcost.mjs:211`  或  lib/taskcost.mjs:211-214
//   2. 行内指路：  第 6 行 `export const COST_CONTRACT` （文件名从正文里唯一的路径推断）
// 形态二必须带「文件从哪来」的留痕：推断不出来就落 unresolved，绝不猜一个文件名安上去。
//
// 机械核验只核三种事实：文件在不在、行号超没超、引文片段是不是真在那行。
// 它不判「这条主张对不对」——那是父审的活。

import fs from 'node:fs';
import path from 'node:path';

export const FOLD_CONTRACT = 'atwo-fold/1';
export const FILE_EXT = 'mjs|js|cjs|mts|ts|tsx|jsx|json|md|ya?ml|py|sh|ps1|html|css|txt';
const RE_CITE = new RegExp('`?([\\w./@-]+\\.(?:' + FILE_EXT + '))`?\\s*[:：]\\s*(\\d+)(?:\\s*[-–~]\\s*(\\d+))?', 'g');
const RE_LINE_REF = /第\s*(\d+)(?:\s*[-–~]\s*(\d+))?\s*行\s*[`「"'『]([^`」"'』\n]{1,160})[`」"'』]/g;
// file:line 之后的引文（2026-12-07 补）：老实现只认「第 N 行 `片段`」，
// 而子会话最常写的恰恰是 `lib/x.mjs:215` + 反引号原文 —— 那种行以前全落进 cite-only，
// 于是「27 条全核过」其实是「27 条只核了行号在不在，一个字都没比对」。这是假绿，必须堵。
const RE_PATH_LINE = new RegExp('`?([\\w./@-]+\\.(?:' + FILE_EXT + '))`?\\s+第\\s*(\\d+)(?:\\s*[-–~]\\s*(\\d+))?\\s*行', 'g');
const RE_BARE_LINE = /第\s*(\d+)(?:\s*[-–~]\s*(\d+))?\s*行/g;
const RE_QUOTED = /[\`「『"]([^\`」』"\n]{2,160})[\`」』"]/;
const SECTION_RE = /^\s*(?:#{1,4}\s*)?(?:FOLD|折叠)\s*[:：]?\s*$/i;

const uniq = (xs) => Array.from(new Set(xs));

/** 找出折叠段：有显式 ## FOLD 段就只抽那段，没有就整篇抽（并标 sectioned:false）。 */
export function foldSection(text) {
  const lines = String(text == null ? '' : text).split(/\r?\n/);
  const start = lines.findIndex((l) => SECTION_RE.test(l));
  if (start < 0) return { sectioned: false, from: 1, lines };
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    // 二级以上的新标题就结束折叠段；单 # 之外还要认 ## / ###（实测 ## 结论 曾被漏判，把结论段也抽了进来）
    if (/^\s*#{1,6}\s+/.test(lines[i]) || /^\s*(?:ANSWER|EVIDENCE|FALSIFY|RAWNOTE)\s*:/i.test(lines[i])) { end = i; break; }
  }
  return { sectioned: true, from: start + 2, lines: lines.slice(start + 1, end) };
}

/** 正文里出现过的路径候选（去重、按出现顺序）。用来给「第 N 行」找归属文件。 */
export function pathCandidates(text) {
  const re = new RegExp('`?([\\w./@-]+\\.(?:' + FILE_EXT + '))`?', 'g');
  const out = [];
  let m;
  while ((m = re.exec(String(text || '')))) {
    const p = m[1];
    if (/^https?:/i.test(p) || p.startsWith('www.')) continue;
    out.push(p);
  }
  return uniq(out);
}

/**
 * 纯机械抽取。绝不改写 claim：cite 形态的 claim 就是那一整行原文（trim 后），
 * 行内形态的 claim 就是被引用的那段引文本身。
 */
/** 取一条 cite 附近的引文：先看 cite 后面（最常见），再看前面（`「原文」 lib/x.mjs:9`）。
 * 中间夹着的连接符（：,，——、空格）先剥掉，否则 `lib/x.mjs:9` —— `原文` 抽不出原文。 */
function excerptAround(line, start, end) {
  const tail = line.slice(end).replace(/^[\s:：,，\-—–、。;；]+/, '');
  let m = RE_QUOTED.exec(tail);
  if (m) return m[1].trim();
  const head = line.slice(0, start).replace(/[\s:：,，\-—–、。;；]+$/, '');
  m = RE_QUOTED.exec(head);
  return m ? m[1].trim() : '';
}

export function extractFolds(text, opts = {}) {
  const src = String(text == null ? '' : text);
  const sec = foldSection(src);
  const cands = pathCandidates(src);
  const fallbackFile = opts.file || (cands.length === 1 ? cands[0] : null);
  const items = [];
  const unresolved = [];
  const seen = new Set();
  const seenUnresolved = new Set();
  // 同一行会被 RE_LINE_REF 反复命中，未解析项只按「整行去重」记一次，否则一行刷出十几条噪声
  const pushUnresolved = (u) => {
    const k = u.raw + '|' + u.why;
    if (seenUnresolved.has(k)) return;
    seenUnresolved.add(k);
    unresolved.push(u);
  };

  for (const rawLine of sec.lines) {
    const line = rawLine.trim();
    if (!line) continue;
    let hit = false;

    RE_CITE.lastIndex = 0;
    let m;
    while ((m = RE_CITE.exec(line))) {
      hit = true;
      const key = m[1] + ':' + m[2];
      if (seen.has(key)) continue;
      seen.add(key);
      const ex = excerptAround(line, m.index, m.index + m[0].length);
      items.push({
        file: m[1],
        line: Number(m[2]),
        endLine: m[3] ? Number(m[3]) : null,
        excerpt: ex,
        claim: line.slice(0, 300),
        mode: 'cite',
        fileSource: 'inline',
        raw: line,
      });
    }
    if (hit) continue;

    RE_LINE_REF.lastIndex = 0;
    while ((m = RE_LINE_REF.exec(line))) {
      hit = true;
      const n = Number(m[1]);
      const excerpt = m[3].trim();
      const key = (fallbackFile || '?') + ':' + n + ':' + excerpt.slice(0, 30);
      if (seen.has(key)) continue;
      seen.add(key);
      if (!fallbackFile) {
        pushUnresolved({ line: n, excerpt, raw: line, why: 'no-file', detail: '正文里出现 ' + cands.length + ' 个路径候选，无法唯一判断这条指哪份文件' });
        continue;
      }
      items.push({
        file: fallbackFile,
        line: n,
        endLine: m[2] ? Number(m[2]) : null,
        excerpt,
        claim: excerpt,
        mode: 'line-ref',
        fileSource: opts.file ? 'given' : (cands.length === 1 ? 'single-path-in-text' : 'ambiguous'),
        raw: line,
      });
    }
    if (hit) continue;

    // 第三种形态（2026-12-07 补）：path 与「第 N 行」之间是空格，没有冒号。
    // assay 的锚规则认这种写法（deepseek 那次被误杀的就是它），折叠层不认 → 两套判据打架。
    RE_PATH_LINE.lastIndex = 0;
    while ((m = RE_PATH_LINE.exec(line))) {
      hit = true;
      const key = m[1] + ':' + m[2];
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({
        file: m[1],
        line: Number(m[2]),
        endLine: null,
        excerpt: '',
        claim: line.slice(0, 300),
        mode: 'path-line',
        fileSource: 'inline',
        raw: line,
      });
    }
    if (hit) continue;

    // 第四种：只写「第 N 行」，文件名靠上下文（单文件内联时 prompt 明写「不写文件名也算数」）。
    RE_BARE_LINE.lastIndex = 0;
    while ((m = RE_BARE_LINE.exec(line))) {
      hit = true;
      const n = Number(m[1]);
      const key = (fallbackFile || '?') + ':bare:' + n;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!fallbackFile) {
        pushUnresolved({ line: n, excerpt: '', raw: line, why: 'no-file', detail: '正文里出现 ' + cands.length + ' 个路径候选，无法唯一判断这条指哪份文件' });
        continue;
      }
      items.push({
        file: fallbackFile,
        line: n,
        endLine: null,
        excerpt: '',
        claim: line.slice(0, 300),
        mode: 'bare-line',
        fileSource: opts.file ? 'given' : (cands.length === 1 ? 'single-path-in-text' : 'ambiguous'),
        raw: line,
      });
    }
    if (hit) continue;

    if (/第\s*\d+\s*行|:\d+/.test(line)) pushUnresolved({ line: null, excerpt: '', raw: line, why: 'unparsable', detail: '有位置字样但不符合可核形态' });
  }

  return { items, unresolved, sectioned: sec.sectioned, candidateFiles: cands, file: fallbackFile };
}

/**
 * 读文件行。**优先读批次快照**：批次跑完到核验之间文件可能已经改了，
 * 拿 HEAD 去核当时的行号会把真的引文判成 excerpt-missing（仓库里已有同类前科）。
 */
function readLines(cwd, file, snapMap) {
  // 2026-12-07 修：调用方没给 cwd 时（测试注入、纯文本核验）不能直接 path.resolve(undefined, …) ——
  // 那会抛 TypeError（paths[0] must be of type string），被子会话的 catch 收成「通道报错」，
  // 看起来像模型答错，实际是本地代码崩了。缺 cwd 就按当前目录算。
  if (typeof cwd !== 'string' || !cwd) cwd = process.cwd();
  if (snapMap && snapMap[file]) {
    try {
      const all = fs.readFileSync(snapMap[file], 'utf8').trimEnd().split(/\r?\n/);
      return { ok: true, all, rel: file, from: 'snapshot' };
    } catch { /* 快照坏了就退回真文件，但会标 from */ }
  }
  const cands = [file];
  if (!file.includes('/')) cands.push('lib/' + file);
  for (const c of cands) {
    const abs = path.resolve(cwd, c);
    try {
      const all = fs.readFileSync(abs, 'utf8').trimEnd().split(/\r?\n/);
      return { ok: true, all, rel: path.relative(cwd, abs).replace(/\\/g, '/'), from: 'worktree' };
    } catch { /* 继续试下一个候选 */ }
  }
  return { ok: false };
}

/** 机械核验：文件在不在、行号超没超、引文是否真在那一行。不判语义。 */
export function verifyFolds(cwd, items, opts = {}) {
  const snapMap = opts.snapMap || null;
  const cache = new Map();
  const rows = items.map((it) => {
    let r = cache.get(it.file);
    if (!r) { r = readLines(cwd, it.file, snapMap); cache.set(it.file, r); }
    if (!r.ok) return { ...it, ok: false, why: 'file-missing', file: it.file };
    const total = r.all.length;
    if (it.line < 1 || it.line > total) return { ...it, ok: false, why: 'line-out-of-range', total, file: r.rel, from: r.from };
    const lineText = r.all[it.line - 1];
    const base = { ...it, file: r.rel, total, lineText, from: r.from };
    // 只给位置、不给原文（2026-12-07 判决改了）：位置本身是能核的 —— 文件在不在、行号超没超，
    // 这两件已经核过，所以它不该判成「核不过」。但也不能算「逐字核过」，必须自报 position-only，
    // 让下游（父审提示词、折叠表、账本）看得见「这一条只有位置，没有人读过那句话」。
    // 为什么改：assay 的锚规则明确允许「path:N」这种只给位置的反证；折叠层把它判死，
    // 两套判据就会打架，而更严的那套会静默赢 —— 表现为「有锚的产物被拦」。
    if (!it.excerpt) return { ...base, ok: true, why: 'position-only' };
    const norm = (s) => String(s).replace(/\s+/g, ' ').trim();
    if (norm(lineText).includes(norm(it.excerpt))) return { ...base, ok: true, why: 'excerpt-on-line' };
    const idx = r.all.findIndex((l) => norm(l).includes(norm(it.excerpt)));
    if (idx >= 0) return { ...base, ok: false, why: 'excerpt-elsewhere', at: idx + 1 };
    return { ...base, ok: false, why: 'excerpt-missing' };
  });
  const passed = rows.filter((x) => x.ok).length;
  // position-only 单独计数：它算「过」（位置能核），但下游必须能一眼看出「这几条没人读过那句话」。
  const positionOnly = rows.filter((x) => x.ok && x.why === 'position-only').length;
  return { rows, passed, failed: rows.length - passed, positionOnly };
}

/** 一个子会话的折叠结果。空折叠行 = 不合格，绝不当作「没有需要核的东西」。 */
export function foldOne(cwd, childId, text, opts = {}) {
  const ex = extractFolds(text, opts);
  const ver = verifyFolds(cwd, ex.items, opts);
  const empty = ex.items.length === 0;
  return {
    child: childId,
    sectioned: ex.sectioned,
    file: ex.file,
    items: ver.rows,
    // 未解析项只留前 6 条 + 计数：这是「它没给可核位置」的诊断，不是要逐条读的清单
    unresolved: ex.unresolved.slice(0, 6),
    unresolvedCount: ex.unresolved.length,
    total: ex.items.length,
    passed: ver.passed,
    failed: ver.failed,
    passRate: ex.items.length ? +(ver.passed / ex.items.length).toFixed(4) : 0,
    positionOnly: ver.positionOnly,
    verdict: empty ? 'NOFOLD' : (ver.failed === 0 && ver.passed > 0 ? 'PASS' : 'REVISE'),
    why: empty ? '没有一条可核对的折叠行（空折叠 = 不合格，不是合格）' : (ver.failed === 0 ? '全部引文落在所引那行' : ver.failed + ' 条核不过'),
  };
}

export function foldGate(children) {
  const noFold = children.filter((c) => c.verdict === 'NOFOLD');
  const bad = children.filter((c) => c.verdict === 'REVISE');
  const ok = children.length > 0 && noFold.length === 0 && bad.length === 0;
  const total = children.reduce((a, c) => a + c.total, 0);
  const passed = children.reduce((a, c) => a + c.passed, 0);
  return {
    ok,
    verdict: ok ? 'PASS' : 'REVISE',
    children: children.length,
    total,
    passed,
    failed: total - passed,
    passRate: total ? +(passed / total).toFixed(4) : 0,
    noFold: noFold.map((c) => c.child),
    bad: bad.map((c) => c.child),
    why: ok ? '每个子会话都有可核对引文且全部落地'
      : (noFold.length ? noFold.length + ' 个子会话没有折叠行' : '') + (noFold.length && bad.length ? '；' : '') + (bad.length ? bad.length + ' 个子会话引文核不过' : ''),
  };
}

/** 两级折叠表：摘要一行一眼能读，明细里带原文片段（父审按需展开，不用读整份产物）。 */
export function toMarkdown(table) {
  const g = table.gate;
  const L = [];
  L.push('# FOLD · ' + table.taskId);
  L.push('');
  L.push('契约 ' + FOLD_CONTRACT + ' · 生成于 ' + table.at);
  L.push('');
  L.push('## 摘要');
  L.push('');
  L.push('| 子会话 | 折叠行 | 核过 | 核不过 | 结论 |');
  L.push('| --- | --- | --- | --- | --- |');
  for (const c of table.children) L.push('| ' + c.child + ' | ' + c.total + ' | ' + c.passed + ' | ' + c.failed + ' | ' + c.verdict + ' |');
  L.push('| **合计** | **' + g.total + '** | **' + g.passed + '** | **' + g.failed + '** | **' + g.verdict + '** |');
  L.push('');
  L.push('机械核过率 ' + (g.passRate * 100).toFixed(1) + '% · ' + g.why);
  L.push('');
  L.push('## 明细');
  for (const c of table.children) {
    L.push('');
    L.push('### ' + c.child + ' · ' + c.passed + '/' + c.total + ' 过 · ' + c.verdict);
    if (!c.total) { L.push('- （没有折叠行：' + c.why + '）'); }
    for (const it of c.items) {
      const mark = it.ok ? '✓' : '✗';
      const tail = it.ok ? '' : ' — why=' + it.why + (it.at ? '（引文在第 ' + it.at + ' 行）' : '');
      L.push('- ' + mark + ' `' + it.file + ':' + it.line + '`' + (it.excerpt ? ' 「' + it.excerpt + '」' : '') + tail);
      if (it.lineText && !it.ok) L.push('  - 原行：`' + String(it.lineText).trim().slice(0, 160) + '`');
    }
    for (const u of c.unresolved) L.push('- ? 抽不出可核对位置：`' + String(u.raw).trim().slice(0, 140) + '`（' + u.why + '：' + u.detail + '）');
  }
  L.push('');
  return L.join('\n');
}

/** 对一个真批次目录做折叠（读 child-*.md）。 */
/** 从批次目录的 SNAPSHOT.json 建「原路径 → 快照文件」映射。缺快照的文件不映射，核验时会退回真文件并标 from:'worktree'。 */
export function snapMapOf(dir) {
  const abs = path.resolve(typeof dir === 'string' && dir ? dir : process.cwd());
  const out = {};
  let j = null;
  try { j = JSON.parse(fs.readFileSync(path.join(abs, 'SNAPSHOT.json'), 'utf8')); } catch { return out; }
  for (const f of (j && j.files) || []) {
    if (!f || !f.path || !f.snap || f.missing) continue;
    const sp = path.resolve(abs, f.snap);
    if (fs.existsSync(sp)) out[f.path] = sp;
  }
  return out;
}

export function foldBatch(cwd, dir, opts = {}) {
  const abs = path.resolve(cwd, dir);
  const names = fs.readdirSync(abs).filter((n) => /^child-\d+\.md$/.test(n)).sort();
  const snapMap = opts.snapMap === undefined ? snapMapOf(abs) : opts.snapMap;
  const children = names.map((n) => {
    const text = fs.readFileSync(path.join(abs, n), 'utf8');
    return foldOne(cwd, n.replace(/\.md$/, ''), text, { ...opts, snapMap });
  });
  const taskId = path.basename(abs);
  const table = { contract: FOLD_CONTRACT, taskId, at: new Date().toISOString(), fileHint: opts.file || null, snapFiles: Object.keys(snapMap), children, gate: foldGate(children) };
  table.markdown = toMarkdown(table);
  return table;
}
