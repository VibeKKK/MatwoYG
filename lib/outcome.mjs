import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

export const MIN_BYTES = 8;
export const STALL_MS = 20000;
export const TTFB_MS = 15000;
export const TTFB_BY_AGENT = { codebuddy: 45000 };

const SKIP_DIRS = new Set(['memory', '.atw', 'node_modules', '_probe', '.git']);

export function ttfbFor(agent, override) {
  if (typeof override === 'number') return override;
  if (agent && Object.prototype.hasOwnProperty.call(TTFB_BY_AGENT, agent)) return TTFB_BY_AGENT[agent];
  return TTFB_MS;
}

function toRel(cwd, abs) {
  const rel = path.relative(cwd, abs);
  return rel.split(path.sep).join('/');
}

function walk(root, sinceMs, minBytes, out) {
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    const abs = path.join(root, ent.name);
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue;
      walk(abs, sinceMs, minBytes, out);
      continue;
    }
    if (!ent.isFile()) continue;
    let st;
    try {
      st = fs.statSync(abs);
    } catch {
      continue;
    }
    // 时间容差是生产语义，不是宽松：sinceMs 来自 Date.now()（整毫秒），
    // 而文件 mtime 是浮点、可能被文件系统截断到更粗的粒度，
    // 于是「刚写完就判」有概率看到 mtime 比 sinceMs 早几毫秒的假象。
    // 原实现留了 2000ms 的 floor，掏洞/进化版把它丢了 →
    // test/outcome.test.mjs 的「小文件也是产物」「md 产物 → ok」约 1/5 概率红（2026-11-21 实测）。
    if (st.mtimeMs < sinceMs - 2000) continue;
    if (st.size < minBytes) continue;
    out.push({ path: abs, size: st.size, mtimeMs: st.mtimeMs });
  }
}

export function scanSince(cwd, sinceMs, opts = {}) {
  const minBytes = typeof opts.minBytes === 'number' ? opts.minBytes : MIN_BYTES;
  const raw = [];
  walk(cwd, sinceMs, minBytes, raw);
  raw.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return raw.map((r) => ({ path: toRel(cwd, r.path), size: r.size, mtimeMs: r.mtimeMs }));
}

function isJsLike(p) {
  return /\.(mjs|cjs|js|jsx|ts|tsx)$/i.test(p);
}

function syntaxCheckModule(src) {
  try {
    if (typeof vm.SourceTextModule === 'function') {
      // eslint-disable-next-line no-new
      new vm.SourceTextModule(src);
      return true;
    }
  } catch {
    return false;
  }
  try {
    const stripped = src
      .replace(/^\s*import\s+[^;]*;?/gm, '')
      .replace(/^\s*export\s+default\s+/gm, 'const __d = ')
      .replace(/^\s*export\s+(const|let|var|function|class)\s+/gm, '$1 ')
      .replace(/^\s*export\s*\{[^}]*\}\s*;?/gm, '');
    // eslint-disable-next-line no-new-func
    new Function(stripped);
    return true;
  } catch {
    return false;
  }
}

function checkSyntax(absPath) {
  try {
    const src = fs.readFileSync(absPath, 'utf8');
    return syntaxCheckModule(src);
  } catch {
    return false;
  }
}

function extractTargets(srcText) {
  const text = String(srcText || '');
  const out = [];
  const seen = new Set();
  const re = /([A-Za-z0-9_./\\-]+\.(?:mjs|cjs|js|jsx|ts|tsx|md|json|txt|html|css|yml|yaml|toml|sh|py|rb|go|rs|java|c|h|cpp|hpp))/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    let p = m[1].replace(/\\/g, '/');
    p = p.replace(/^\.\//, '');
    if (p.startsWith('/')) continue;
    if (seen.has(p)) continue;
    seen.add(p);
    out.push(p);
  }
  return out;
}

function statFile(cwd, rel) {
  const abs = path.join(cwd, rel);
  try {
    const st = fs.statSync(abs);
    if (!st.isFile()) return null;
    return { abs, size: st.size, mtimeMs: st.mtimeMs };
  } catch {
    return null;
  }
}

function verifyLanded(cwd, landed) {
  const verified = [];
  for (const l of landed) {
    if (!isJsLike(l.path)) continue;
    const abs = path.join(cwd, l.path);
    const syntax = checkSyntax(abs);
    verified.push({ path: l.path, syntax });
  }
  return verified;
}

export function judgeOutcome({ srcText, sinceMs, cwd } = {}) {
  const root = cwd || process.cwd();
  const since = typeof sinceMs === 'number' ? sinceMs : 0;
  const targets = extractTargets(srcText);

  const landed = [];
  const seen = new Set();
  for (const t of targets) {
    const st = statFile(root, t);
    if (!st) continue;
    if (st.mtimeMs < since) continue;
    if (st.size < MIN_BYTES) continue;
    if (seen.has(t)) continue;
    seen.add(t);
    landed.push({ path: t, size: st.size, mtimeMs: st.mtimeMs });
  }

  let landedVia = '';
  if (landed.length === 0) {
    const hits = scanSince(root, since, { minBytes: MIN_BYTES });
    if (hits.length > 0) {
      landedVia = 'scan';
      for (const h of hits) {
        if (seen.has(h.path)) continue;
        seen.add(h.path);
        landed.push({ path: h.path, size: h.size, mtimeMs: h.mtimeMs });
      }
    }
  }

  if (landed.length === 0) {
    return {
      verdict: 'failed',
      landed: [],
      verified: [],
      hint: '盘上没有产物',
    };
  }

  const verified = verifyLanded(root, landed);
  const badSyntax = verified.filter((v) => v.syntax !== true);

  let verdict;
  let hint;
  if (badSyntax.length > 0) {
    verdict = 'partial';
    hint = '产物已落盘但语法不过，先修 ' + badSyntax.map((v) => v.path).join(', ');
  } else {
    verdict = 'ok';
    hint = '';
  }

  if (landedVia === 'scan' && targets.length > 0) {
    const missing = targets.filter((t) => !seen.has(t));
    if (missing.length > 0) {
      const note = 'PRD 猜的路径 ' + missing.join(', ') + ' 不存在，产物是扫盘找到的';
      hint = hint ? hint + '；' + note : note;
    }
  }

  const result = { verdict, landed, verified, hint };
  if (landedVia) result.landedVia = landedVia;
  return result;
}

export function formatOutcome(o) {
  const out = o || {};
  const verdict = out.verdict || 'failed';
  const mark = verdict === 'ok' ? '✓' : verdict === 'partial' ? '~' : '✗';
  const lines = [mark + ' 结果：' + verdict];
  const landed = Array.isArray(out.landed) ? out.landed : [];
  for (const l of landed) {
    lines.push('产物：' + l.path + ' ' + l.size + 'B');
  }
  if (out.hint) lines.push('提示：' + out.hint);
  return lines;
}

export function exitForOutcome(code, o) {
  const verdict = o && o.verdict;
  if (verdict === 'ok') return 0;
  return typeof code === 'number' ? code : 1;
}

export function judgeStall({ lastOutputAt, now } = {}) {
  const t = typeof now === 'number' ? now : Date.now();
  const last = typeof lastOutputAt === 'number' ? lastOutputAt : 0;
  if (!last) return { stalled: false, text: '' };
  const gap = t - last;
  if (gap > STALL_MS) {
    const sec = Math.round(gap / 1000);
    return { stalled: true, text: sec + ' 秒没有新输出' };
  }
  return { stalled: false, text: '' };
}

export function judgeLaneDeadline({ startedAt, firstAt, lastAt, now, ttfbMs, silenceMs } = {}) {
  const t = typeof now === 'number' ? now : Date.now();
  const start = typeof startedAt === 'number' ? startedAt : t;
  const waitedMs = Math.max(0, t - start);
  const ttfb = typeof ttfbMs === 'number' ? ttfbMs : TTFB_MS;
  const silence = typeof silenceMs === 'number' ? silenceMs : STALL_MS;

  const hasFirst = typeof firstAt === 'number' && firstAt > 0;
  if (!hasFirst) {
    if (ttfb > 0 && waitedMs >= ttfb) {
      return { dead: true, kind: 'ttfb', text: '等了 ' + Math.round(waitedMs / 1000) + ' 秒还没出第一个字', waitedMs };
    }
    return { dead: false, kind: '', text: '', waitedMs };
  }

  const last = typeof lastAt === 'number' && lastAt > 0 ? lastAt : firstAt;
  const gap = Math.max(0, t - last);
  if (silence > 0 && gap >= silence) {
    return { dead: true, kind: 'silence', text: Math.round(gap / 1000) + ' 秒没有新输出', waitedMs };
  }
  return { dead: false, kind: '', text: '', waitedMs };
}

export function pruneLanes(rows, lanes) {
  const list = Array.isArray(lanes) ? lanes.slice() : [];
  const recs = Array.isArray(rows) ? rows : [];
  const stats = new Map();
  for (const r of recs) {
    if (!r || !r.agent) continue;
    const elapsed = typeof r.elapsedMs === 'number' ? r.elapsedMs : 0;
    if (elapsed <= 0) continue;
    let s = stats.get(r.agent);
    if (!s) { s = { total: 0, ok: 0 }; stats.set(r.agent, s); }
    s.total += 1;
    if (r.ok) s.ok += 1;
  }
  const dropped = [];
  const kept = [];
  for (const lane of list) {
    const s = stats.get(lane);
    if (s && s.total > 0 && s.ok === 0) {
      dropped.push({ lane, total: s.total, ok: s.ok });
    } else {
      kept.push(lane);
    }
  }
  if (kept.length === 0) {
    return { dropped, kept: list };
  }
  return { dropped, kept };
}

function p50(values) {
  if (!values.length) return 0;
  const arr = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(arr.length / 2);
  if (arr.length % 2 === 1) return arr[mid];
  return Math.round((arr[mid - 1] + arr[mid]) / 2);
}

export function predictRun({ records, lanes, units } = {}) {
  const recs = Array.isArray(records) ? records : [];
  const laneList = Array.isArray(lanes) ? lanes : [];
  const unitCount = typeof units === 'number' ? units : 1;

  const lines = [];
  lines.push('路数：' + laneList.length + ' 路（' + laneList.join(', ') + '）');

  const byAgent = new Map();
  for (const r of recs) {
    if (!r || !r.agent) continue;
    let s = byAgent.get(r.agent);
    if (!s) { s = { total: 0, ok: 0, elapsed: [] }; byAgent.set(r.agent, s); }
    s.total += 1;
    if (r.ok) s.ok += 1;
    if (typeof r.elapsedMs === 'number' && r.elapsedMs > 0) s.elapsed.push(r.elapsedMs);
  }

  let slowest = null;
  let slowestP50 = 0;
  for (const lane of laneList) {
    const s = byAgent.get(lane);
    if (!s || !s.elapsed.length) continue;
    const p = p50(s.elapsed);
    if (p > slowestP50) { slowestP50 = p; slowest = lane; }
  }

  if (slowest) {
    const perUnit = slowestP50;
    const totalSec = Math.round((perUnit * Math.max(1, unitCount)) / 1000);
    lines.push('预计：' + totalSec + 's（按 ' + slowest + ' 的 p50）');
  } else {
    lines.push('预计：算不出（没有历史样本）');
  }

  let weakest = null;
  let weakestRate = 1;
  let weakestTotal = 0;
  for (const lane of laneList) {
    const s = byAgent.get(lane);
    if (!s || s.total === 0) continue;
    const rate = s.ok / s.total;
    if (rate < weakestRate) { weakestRate = rate; weakest = lane; weakestTotal = s.total; }
  }

  if (weakest) {
    const pct = Math.round(weakestRate * 100);
    lines.push('最弱：' + weakest + ' 近 ' + weakestTotal + ' 次成功率 ' + pct + '%');
  } else {
    lines.push('最弱：没有历史样本');
  }

  const totalOk = recs.filter((r) => r && r.ok).length;
  const totalAll = recs.length;
  if (totalAll > 0) {
    lines.push('样本：' + totalAll + ' 次，成功 ' + totalOk + ' 次');
  } else {
    lines.push('样本：没有历史样本');
  }

  return { lines };
}