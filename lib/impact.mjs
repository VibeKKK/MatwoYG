// lib/impact.mjs —— 跨文件影响分析（吸收 Greptile 的那一半：改了什么 → 谁会被弄坏）
//
// 已有的 lib/graph-facts.mjs 只回答「谁依赖这个文件」（用 import 文本算的），
// 它不回答更要紧的那半个问题：**这次改动把调用方弄坏了吗**。
// 商业产品（Greptile / CodeRabbit）在这件事上的做法其实很土也很硬：
// 把「被删/被改名的导出」和「调用方还在用的名字」对一遍 —— 不一致就是 BREAKING。
// 这条不需要模型，只需要诚实地做集合运算。所以它在 MG 里必须是机械判定，不是父审的自由心证。
//
// 三类结论：
//   BREAKING —— 调用方 import 的名字，改动后已经不存在了（改完就是跑不起来）
//   WARN     —— 名字还在，但参数个数变了（可能还能跑，也可能静默算错）
//   INFO     —— 新增导出（对调用方无风险，但别人该知道）
//
// 零依赖：用正则取 import/export 语句。够用，因为这只做「集合比对」，不做语义分析。

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { changedFiles } from './diffscope.mjs';

const CODE_EXT = /\.(mjs|cjs|js|ts|tsx|jsx)$/;
const SKIP = /(^|[\\/])(node_modules|\.git|\.atw|dist|build|out|coverage|\.cache)([\\/]|$)/;
const MAX_BYTES = 400 * 1024;

function readIfSmall(abs) {
  try {
    const st = fs.statSync(abs);
    if (st.size > MAX_BYTES) return null;
    return fs.readFileSync(abs, 'utf8');
  } catch { return null; }
}

function lineAt(text, idx) {
  let n = 1;
  for (let i = 0; i < idx && i < text.length; i += 1) if (text.charCodeAt(i) === 10) n += 1;
  return n;
}

/** 这个文件导出了哪些名字（含 default）。没有上限 —— 比对要准，不能截断。 */
export function exportsOf(text) {
  const out = new Set();
  const src = String(text || '');
  const push = (m, i) => { if (m && m.trim()) out.add(m.trim()); };
  let m;
  const reFn = /export\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/g;
  while ((m = reFn.exec(src))) push(m[1]);
  const reVar = /export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g;
  while ((m = reVar.exec(src))) push(m[1]);
  const reCls = /export\s+class\s+([A-Za-z_$][\w$]*)/g;
  while ((m = reCls.exec(src))) push(m[1]);
  const reDef = /export\s+default\s+(?:async\s+)?(?:function|class)\s*([A-Za-z_$][\w$]*)?/g;
  while ((m = reDef.exec(src))) push(m[1] || 'default');
  const reDefVal = /export\s+default\s+(?![a-z]*\s*(?:function|class))/g;
  let d;
  while ((d = reDefVal.exec(src))) out.add('default');
  const reList = /export\s*\{([^}]*)\}/g;
  while ((m = reList.exec(src))) {
    for (const piece of String(m[1]).split(',')) {
      const name = piece.trim().split(/\s+as\s+/).pop().trim();
      if (/^[A-Za-z_$][\w$]*$/.test(name)) out.add(name);
    }
  }
  // 星号再导出（export 星号）—— 名字在别处，这里只标记「有再导出」，不展开（展开会追到底，成本不值）
  if (/export\s+\*\s+from/.test(src)) out.add('*');
  return out;
}

/** 参数个数（只给 WARN 用：个数变了就提醒，不做类型/默认值分析）。 */
export function paramCounts(text) {
  const out = new Map();
  const src = String(text || '');
  const re = /export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/g;
  let m;
  while ((m = re.exec(src))) {
    const inner = String(m[2]).trim();
    const n = inner ? inner.split(',').filter((x) => x.trim()).length : 0;
    out.set(m[1], n);
  }
  const reArrow = /export\s+const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(([^)]*)\)\s*=>/g;
  while ((m = reArrow.exec(src))) {
    const inner = String(m[2]).trim();
    out.set(m[1], inner ? inner.split(',').filter((x) => x.trim()).length : 0);
  }
  return out;
}

/** 这个文件从哪些相对路径 import 了哪些名字。带行号，方便父审直接核对。 */
export function importsOf(text) {
  const src = String(text || '');
  const rows = [];
  const pushNames = (list, spec, kind, idx) => {
    const names = [];
    for (const piece of String(list || '').split(',')) {
      const t = piece.trim();
      if (!t) continue;
      const parts = t.split(/\s+as\s+/);
      names.push({ imported: parts[0].trim(), local: (parts[1] || parts[0]).trim() });
    }
    rows.push({ from: spec, kind, names, line: lineAt(src, idx) });
  };
  let m;
  // 注意：「默认 + 具名」混写的 import（default, { a as b }）光认「import 紧跟花括号」会整条漏掉
  const reNamed = /import\s+(?:[A-Za-z_$][\w$]*\s*,\s*)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g;
  while ((m = reNamed.exec(src))) pushNames(m[1], m[2], 'named', m.index);
  const reDef = /import\s+([A-Za-z_$][\w$]*)\s*(?:,\s*\{[^}]*\})?\s*from\s*['"]([^'"]+)['"]/g;
  while ((m = reDef.exec(src))) {
    rows.push({ from: m[2], kind: 'default', names: [{ imported: 'default', local: m[1] }], line: lineAt(src, m.index) });
  }
  const reNs = /import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s*from\s*['"]([^'"]+)['"]/g;
  while ((m = reNs.exec(src))) {
    rows.push({ from: m[2], kind: 'namespace', names: [{ imported: '*', local: m[1] }], line: lineAt(src, m.index) });
  }
  const reReq = /(?:const|let|var)\s+\{([^}]*)\}\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/g;
  while ((m = reReq.exec(src))) pushNames(m[1], m[2], 'named', m.index);
  return rows;
}

function listFiles(cwd) {
  const r = spawnSync('git', ['ls-files'], { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  if (r.status !== 0) return [];
  return r.stdout.split('\n').map((s) => s.trim()).filter((f) => f && CODE_EXT.test(f) && !SKIP.test('/' + f));
}

function showAt(cwd, base, file) {
  const r = spawnSync('git', ['show', base + ':' + file], { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  return r.status === 0 ? r.stdout : null;
}

function resolveTarget(fromPath, spec, allFiles) {
  if (!spec.startsWith('.')) return null;
  const base = path.posix.dirname(fromPath);
  const raw = path.posix.normalize(path.posix.join(base, spec));
  const noExt = raw.replace(/\.(mjs|cjs|js|ts|tsx|jsx)$/, '');
  return allFiles.find((f) => f === raw || f.replace(/\.(mjs|cjs|js|ts|tsx|jsx)$/, '') === noExt) || null;
}

/**
 * 算一次改动的跨文件影响。
 * opts: { base='HEAD', only:[...] }
 * 返回 { ok, base, changed, breaking:[], warn:[], info:[], summary, one }
 */
export function impactOf(cwd, opts = {}) {
  const base = String(opts.base || 'HEAD');
  const ch = changedFiles(cwd, { base });
  if (!ch.ok) return { ok: false, base, err: ch.err, changed: [], breaking: [], warn: [], info: [] };
  const only = Array.isArray(opts.only) && opts.only.length ? new Set(opts.only) : null;
  const allFiles = listFiles(cwd);
  const changed = ch.files.filter((f) => (!only || only.has(f.path)) && CODE_EXT.test(f.path));
  const breaking = [];
  const warn = [];
  const info = [];

  // 1) 每个改动文件：改前有哪些导出、改后有哪些、参数个数变没变
  const perFile = new Map();
  for (const f of changed) {
    const after = readIfSmall(path.join(cwd, f.path));
    if (after == null) {
      perFile.set(f.path, { before: null, after: new Set(), removed: new Set(), paramsBefore: new Map(), paramsAfter: new Map(), isNew: f.status === '?' || f.status === 'A' });
      continue;
    }
    const before = f.status === '?' || f.status === 'A' ? null : showAt(cwd, base, f.path);
    const beforeExports = before == null ? new Set() : exportsOf(before);
    const afterExports = exportsOf(after);
    const removed = new Set();
    for (const n of beforeExports) if (!afterExports.has(n) && n !== '*') removed.add(n);
    if (before != null) {
      for (const n of afterExports) if (!beforeExports.has(n) && n !== '*') info.push({ kind: 'added-export', file: f.path, name: n });
    }
    perFile.set(f.path, {
      before, after, removed,
      paramsBefore: before == null ? new Map() : paramCounts(before),
      paramsAfter: paramCounts(after),
      isNew: before == null,
    });
  }

  // 2) 全仓扫调用方：它 import 的名字还在不在
  for (const importer of allFiles) {
    const text = readIfSmall(path.join(cwd, importer));
    if (!text) continue;
    for (const row of importsOf(text)) {
      const target = resolveTarget(importer, row.from, allFiles);
      if (!target || !perFile.has(target)) continue;
      const meta = perFile.get(target);
      if (meta.isNew) continue;
      for (const n of row.names) {
        if (n.imported === '*') continue;
        if (meta.removed.has(n.imported)) {
          breaking.push({ file: target, removed: n.imported, importer, line: row.line, snippet: row.from });
          continue;
        }
        const pb = meta.paramsBefore.get(n.imported);
        const pa = meta.paramsAfter.get(n.imported);
        if (pb != null && pa != null && pb !== pa) {
          warn.push({ file: target, name: n.imported, from: pb, to: pa, importer, line: row.line });
        }
      }
    }
  }

  const summary = {
    changed: changed.length,
    breaking: breaking.length,
    warn: warn.length,
    addedExports: info.length,
  };
  const one = '影响面：改 ' + changed.length + ' 个文件 · 断 ' + breaking.length + ' 处 · 签名变动 ' + warn.length + ' 处 · 新增导出 ' + info.length + ' 个';
  return { ok: breaking.length === 0, base, changed: changed.map((f) => ({ path: f.path, status: f.status })), breaking, warn, info, summary, one };
}

/** 人类可读（带「文件:行」，这一行会被父审/闸门直接引用）。 */
export function formatImpact(imp) {
  const L = [];
  if (!imp || imp.err) return '影响面：算不出来（' + (imp.err || '未知') + '）';
  L.push((imp.breaking.length ? '✗ ' : '✓ ') + imp.one);
  for (const b of imp.breaking) {
    L.push('  ✗ BREAKING ' + b.file + ' 删了导出 ' + b.removed + ' —— ' + b.importer + ':' + b.line + ' 还在 import 它');
  }
  for (const w of imp.warn) {
    L.push('  ! WARN ' + w.file + ' 的 ' + w.name + ' 参数 ' + w.from + ' → ' + w.to + ' —— ' + w.importer + ':' + w.line);
  }
  for (const i of imp.info) {
    L.push('  + 新增导出 ' + i.name + '（' + i.file + '）');
  }
  return L.join('\n');
}
