// lib/repomap.mjs —— 仓库地图（吸收 Aider 的做法，但为判定服务）
//
// 为什么要有它：父审如果是 GUI / HTTP 通道（trae / workbuddy / doubao / ollama），
// 它读不到这个仓库，只能对着子会话的 EVIDENCE 猜「这个文件在系统里是什么位置」。
// 结果是两种坏法：要么回「请提供文件」（等于没投票），要么凭印象认可（等于放水）。
//
// 地图不喂代码，只喂结构：这个文件导出什么、被谁依赖、大概负责什么。
// 几百 token 换一个「它知道仓库长什么样」，比多派一路 reviewer 便宜得多。

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const CODE_EXT = /\.(mjs|cjs|js|ts|tsx|jsx|py|go|rs|ps1|sh)$/;
const SKIP = /(^|[\\/])(node_modules|\.git|\.atw|dist|build|out|coverage|\.cache|__pycache__)([\\/]|$)/;
const MAX_FILE_BYTES = 200 * 1024;
const MAX_SYMBOLS = 8;

/** 优先 git ls-files（快且天然排除忽略项）；不是 git 仓库才退化成遍历。 */
function listFiles(cwd) {
  const r = spawnSync('git', ['ls-files'], { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  if (r.status === 0 && r.stdout) {
    return r.stdout.split('\n').map((s) => s.trim()).filter((f) => f && CODE_EXT.test(f) && !SKIP.test('/' + f));
  }
  const out = [];
  const walk = (rel) => {
    let ents;
    try { ents = fs.readdirSync(path.join(cwd, rel), { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const r2 = rel ? rel + '/' + e.name : e.name;
      if (SKIP.test('/' + r2 + (e.isDirectory() ? '/' : ''))) continue;
      if (e.isDirectory()) { walk(r2); continue; }
      if (CODE_EXT.test(e.name)) out.push(r2);
      if (out.length > 2000) return;
    }
  };
  walk('');
  return out;
}

const SYM_RES = [
  /^export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm,
  /^export\s+(?:async\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/gm,
  /^export\s+class\s+([A-Za-z_$][\w$]*)/gm,
  /^export\s+default\s+(?:async\s+)?(?:function|class)\s+([A-Za-z_$][\w$]*)/gm,
  /^export\s+\{([^}]*)\}/gm,
  /^def\s+([A-Za-z_]\w*)/gm,
  /^func\s+([A-Za-z_]\w*)/gm,
];

/** 抓导出符号 + 第一句注释。抓不到符号的文件（配置、文档）只留文件名。 */
export function readSymbols(text) {
  const syms = new Set();
  for (let i = 0; i < SYM_RES.length; i += 1) {
    const re = new RegExp(SYM_RES[i].source, 'gm');
    let m;
    while ((m = re.exec(text))) {
      const raw = m[1] || '';
      if (i === 4) {
        for (const piece of raw.split(',')) {
          const name = piece.trim().split(/\s+as\s+/)[0].trim();
          if (/^[A-Za-z_$][\w$]*$/.test(name)) syms.add(name);
        }
      } else if (raw) syms.add(raw);
      if (syms.size >= MAX_SYMBOLS * 2) break;
    }
  }
  const head = text.split('\n').slice(0, 8).join('\n');
  const cm = head.match(/(?:^|\n)\s*(?:\/\/|#)\s*(.{4,80})/);
  const summary = cm ? cm[1].replace(/\s+/g, ' ').trim().slice(0, 60) : '';
  return { symbols: Array.from(syms).slice(0, MAX_SYMBOLS), summary };
}

/** 谁 import 了谁：一次性扫全仓，算出每个文件被引用次数（中心度）。 */
function importCounts(cwd, files) {
  const counts = new Map();
  const byNoExt = new Map();
  for (const f of files) byNoExt.set(f.replace(/\.(mjs|cjs|js|ts|tsx|jsx)$/, ''), f);
  const RE = /(?:from|require\()\s*['"](\.[^'"]+)['"]/g;
  for (const f of files) {
    let text = '';
    try {
      const abs = path.join(cwd, f);
      if (fs.statSync(abs).size > MAX_FILE_BYTES) continue;
      text = fs.readFileSync(abs, 'utf8');
    } catch { continue; }
    let m;
    const re = new RegExp(RE.source, 'g');
    while ((m = re.exec(text))) {
      const spec = m[1];
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(f), spec));
      const key = target.replace(/\.(mjs|cjs|js|ts|tsx|jsx)$/, '');
      const hit = byNoExt.get(key) || byNoExt.get(target);
      if (hit) counts.set(hit, (counts.get(hit) || 0) + 1);
    }
  }
  return counts;
}

/**
 * 生成仓库地图。task 里出现过的文件名/词会加分 —— 同一张图，任务不同，重点不同。
 * opts: { task, changed: 'git diff 的文本', budgetChars }
 */
export function buildRepoMap(cwd, opts = {}) {
  const budget = Number(opts.budgetChars) > 0 ? Number(opts.budgetChars) : 6000;
  const task = String(opts.task || '');
  const files = listFiles(cwd);
  const counts = importCounts(cwd, files);
  const focus = new Set(
    (String(opts.changed || '').match(/[\w./-]+\.(?:mjs|cjs|js|ts|tsx|jsx|py)/g) || []).map((s) => s.replace(/^[./]+/, '')),
  );
  const rows = [];
  for (const f of files) {
    let text = '';
    try {
      const abs = path.join(cwd, f);
      if (fs.statSync(abs).size > MAX_FILE_BYTES) continue;
      text = fs.readFileSync(abs, 'utf8');
    } catch { continue; }
    const { symbols, summary } = readSymbols(text);
    const used = counts.get(f) || 0;
    let score = used * 2 + symbols.length * 0.2;
    const base = path.basename(f);
    if (task && (task.includes(f) || (base.length > 5 && task.includes(base)))) score += 8;
    if (focus.has(f)) score += 6;
    rows.push({ f, used, symbols, summary, score });
  }
  rows.sort((a, b) => b.score - a.score || (a.f < b.f ? -1 : 1));
  const head = '仓库地图（机器扫的：文件 ← 被依赖次数 · 它在干什么；按重要性排序）';
  const out = [head];
  let usedChars = head.length;
  let shown = 0;
  for (const r of rows) {
    const line1 = r.f + (r.used ? '  ←' + r.used : '') + (r.summary ? '  · ' + r.summary : '');
    const line2 = r.symbols.length ? '    ' + r.symbols.join(' / ') : '';
    const cost = line1.length + (line2 ? line2.length + 1 : 0) + 1;
    if (usedChars + cost > budget) break;
    out.push(line1);
    if (line2) out.push(line2);
    usedChars += cost;
    shown += 1;
  }
  if (shown < rows.length) out.push('（还有 ' + (rows.length - shown) + ' 个文件没进地图，按预算截断了）');
  const text = out.join('\n');
  return { text, files: files.length, shown, chars: text.length, approxTokens: Math.round(text.length / 2.6) };
}

/** 一句话版：只报规模，不进提示词。 */
export function mapOneLiner(map) {
  return '仓库地图 ' + map.shown + '/' + map.files + ' 个文件 · ' + map.chars + ' 字（≈' + map.approxTokens + ' token）';
}
