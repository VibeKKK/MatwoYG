// lib/spec-check.mjs —— 条款追溯（吸收 spec-kit 的那一半：spec 里的每一条，都要有人认领）
//
// spec-kit 真正值钱的不是「先写 spec」，是那条宪法式的强制：
// **每一条条款要么被机械核验、要么被明确分诊给人**，不许有第三条路「我觉得我检查过了」。
// 这一晚修过的 6 个缺陷全是第三条路的产物 —— 补票写了两个月没生效、削路从没真削过。
//
// 所以这个文件只做三件事：
//   1) 从 checklist 里抽出条款（- [ ] ...），用「文本指纹」当 id（顺序变了不丢映射，改了字就要重新认领）
//   2) 拿映射表 .atw/spec/dod-map.json 看每条归谁：cmd（真跑）/ human（只能人判）/ na（这条不适用，要给理由）
//   3) 没认领的 = 红。不认识的第 N 条不要猜，直接报「没分诊」。
//
// 它不提「覆盖率」这种自欺的数字：human 那一档永远不是绿，是「待人」。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

export const MAP_REL = '.atw/spec/dod-map.json';
// 文档里点名的定制位置优先；没有就用 ATW 自带那份（它会被上游更新，所以定制要另存）。
const SOURCES = ['.atw/spec/definition-of-done.md', '.atw/definition-of-done.md'];

export function normText(s) {
  return String(s || '').replace(/^- \[[ xX]\]\s*/, '').replace(/\s+/g, ' ').trim();
}

export function clauseId(text) {
  return crypto.createHash('sha1').update(normText(text)).digest('hex').slice(0, 8);
}

/** 从 markdown 里抽条款：按 ### 分节，只要 - [ ] 行。 */
export function parseChecklist(md) {
  const out = [];
  let section = '(无小节)';
  for (const raw of String(md || '').split('\n')) {
    const line = raw.replace(/\r$/, '');
    const h = /^#{2,4}\s+(.+)$/.exec(line);
    if (h) { section = h[1].trim(); continue; }
    if (!/^\s*-\s*\[[ xX]\]\s*\S/.test(line)) continue;
    const text = normText(line);
    out.push({ id: clauseId(text), section, text });
  }
  return out;
}

export function sourcePath(cwd) {
  for (const rel of SOURCES) {
    const abs = path.join(cwd, rel);
    if (fs.existsSync(abs)) return { rel, abs };
  }
  return null;
}

export function readMap(cwd) {
  const abs = path.join(cwd, MAP_REL);
  try {
    const j = JSON.parse(fs.readFileSync(abs, 'utf8'));
    return { ok: true, map: j, err: null };
  } catch (e) {
    return { ok: false, map: null, err: fs.existsSync(abs) ? '映射表解析失败：' + e.message : '没有映射表（' + MAP_REL + '）' };
  }
}

const runShell = (cwd, cmd, timeoutMs) => spawnSync(cmd, { cwd, shell: true, encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });

/**
 * 核一遍条款。
 * 三档状态：
 *   ok       —— 机械核验过了（cmd 退出 0）
 *   red      —— 没认领 / cmd 退出非 0
 *   human    —— 明说只能人判（不是绿，也不阻塞，单列出来）
 *   na       —— 不适用（必须给理由，没理由算红）
 */
export function checkSpec(cwd, opts = {}) {
  const src = sourcePath(cwd);
  if (!src) return { ok: false, err: '找不到 checklist（' + SOURCES.join(' 或 ') + '）', clauses: [] };
  const md = fs.readFileSync(src.abs, 'utf8');
  const clauses = parseChecklist(md);
  const m = readMap(cwd);
  const items = m.map && Array.isArray(m.map.items) ? m.map.items : (m.map && m.map.items) || {};
  const timeoutMs = opts.timeoutMs || 120000;
  const rows = [];
  for (const c of clauses) {
    const tri = items[c.id];
    if (!tri || !tri.by) {
      rows.push({ ...c, state: 'red', why: '没分诊：这条没人认领（cmd / human / na 三选一）' });
      continue;
    }
    if (tri.by === 'na') {
      rows.push({ ...c, state: tri.why ? 'na' : 'red', why: tri.why || '标了 na 但没写理由 —— 不适用也要说清为什么' });
      continue;
    }
    if (tri.by === 'human') {
      rows.push({ ...c, state: 'human', why: tri.why || '只能人判' });
      continue;
    }
    if (tri.by === 'cmd') {
      if (!tri.cmd) { rows.push({ ...c, state: 'red', why: '标了 cmd 但没给命令' }); continue; }
      const r = runShell(cwd, tri.cmd, timeoutMs);
      const pass = r.status === 0;
      rows.push({ ...c, state: pass ? 'ok' : 'red', why: pass ? '核验通过（' + tri.cmd + '）' : '核验没过（' + tri.cmd + '，退出 ' + r.status + '）：' + String(r.stderr || r.stdout || '').trim().split('\n').slice(-1)[0], cmd: tri.cmd });
      continue;
    }
    rows.push({ ...c, state: 'red', why: '不认识的 by=' + tri.by + '（只认 cmd / human / na）' });
  }
  const count = (s) => rows.filter((r) => r.state === s).length;
  const stale = Object.keys(items).filter((k) => !clauses.some((c) => c.id === k));
  const summary = {
    source: src.rel,
    clauses: clauses.length,
    ok: count('ok'),
    red: count('red'),
    human: count('human'),
    na: count('na'),
    stale: stale.length,
  };
  return { ok: summary.red === 0, err: null, items: rows, summary, stale, mapErr: m.ok ? null : m.err };
}

export function formatSpec(r) {
  if (r.err) return '✗ 条款追溯算不出来：' + r.err;
  const L = [];
  const s = r.summary;
  L.push((r.ok ? '✓ ' : '✗ ') + '条款 ' + s.clauses + ' 条 · 机械核验 ' + s.ok + ' · 待人 ' + s.human + ' · 不适用 ' + s.na + ' · 没认领 ' + s.red + (s.stale ? ' · 映射表里有 ' + s.stale + ' 条指向已不存在的条款（条款改了就重新认领）' : ''));
  L.push('  来源：' + s.source);
  for (const it of r.items) {
    const mark = it.state === 'ok' ? '✓' : it.state === 'human' ? '·' : it.state === 'na' ? '–' : '✗';
    L.push('  ' + mark + ' [' + it.id + '] ' + it.text.slice(0, 68));
    if (it.state !== 'ok') L.push('      ' + it.why);
  }
  if (r.mapErr) L.push('  （' + r.mapErr + '）');
  return L.join('\n');
}
