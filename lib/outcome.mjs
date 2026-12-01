import fs from 'node:fs';
import path from 'node:path';

export const MIN_BYTES = 8;
export const STALL_MS = 20000;
export const TTFB_MS = 15000;
export const TTFB_BY_AGENT = { codebuddy: 45000 };

const MTIME_FLOOR_MS = 2000;
const SKIP_DIRS = new Set(['memory', '.atw', 'node_modules', '_probe', '.git']);

function toPosix(p) {
  return String(p).split(path.sep).join('/');
}

function isJsLike(rel) {
  return /\.(mjs|cjs|js|jsx|ts|tsx)$/.test(rel);
}

function syntaxOk(abs) {
  try {
    const src = fs.readFileSync(abs, 'utf8');
    // 用 Function 构造做粗语法检查（不执行模块体）
    // 对 ESM 的 import/export 先做剥离，避免误判
    const stripped = src
      .replace(/^\s*import\s+[^;]*;?\s*$/gm, '')
      .replace(/^\s*export\s+default\s+/gm, 'const __d = ')
      .replace(/^\s*export\s+(const|let|var|function|class|async)\s+/gm, '$1 ')
      .replace(/^\s*export\s*\{[^}]*\}\s*;?\s*$/gm, '')
      .replace(/^\s*export\s*\*\s*from\s*[^;]*;?\s*$/gm, '');
    // eslint-disable-next-line no-new-func
    new Function(stripped);
    return true;
  } catch {
    return false;
  }
}

export function ttfbFor(agent, override) {
  if (typeof override === 'number') return override;
  if (agent && Object.prototype.hasOwnProperty.call(TTFB_BY_AGENT, agent)) {
    return TTFB_BY_AGENT[agent];
  }
  return TTFB_MS;
}

export function scanSince(root, sinceMs, opts = {}) {
  const minBytes = typeof opts.minBytes === 'number' ? opts.minBytes : MIN_BYTES;
  const floor = (typeof sinceMs === 'number' ? sinceMs : 0) - MTIME_FLOOR_MS;
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue;
        walk(abs);
        continue;
      }
      if (!ent.isFile()) continue;
      let st;
      try {
        st = fs.statSync(abs);
      } catch {
        continue;
      }
      if (st.mtimeMs < floor) continue;
      if (st.size < minBytes) continue;
      const rel = toPosix(path.relative(root, abs));
      out.push({ path: rel, abs, size: st.size, mtimeMs: st.mtimeMs });
    }
  };
  walk(root);
  out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return out;
}

function extractTargets(srcText) {
  const text = String(srcText || '');
  const found = [];
  const re = /([A-Za-z0-9_./-]+\.(?:mjs|cjs|js|jsx|ts|tsx|md|json|txt|css|html|yml|yaml|toml|sh|py|go|rs))/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const p = m[1].replace(/^\.\//, '');
    if (!found.includes(p)) found.push(p);
  }
  return found;
}

// 派活前拍一张「现在盘上有什么、多少字节、什么时间」的快照。
// 用途只有一个：扫描兜底时把「派活前就在、一个字节没变」的文件排除掉。
// 2026-12-01 实测的事故：4 路并行跑全量测试时，别的用例在 lib/ 下写文件，
// 被 go 的扫盘兜底认成「这次的产物」→ 明明什么都没产出，退出码却是 0。
// 快照过滤器不能证明「这个文件是子进程写的」（共享文件系统做不到），
// 但能砍掉「本来就在盘上」这一整类假阳性；要彻底确定就关掉扫描（ATWO_OUTCOME_SCAN=0）。
export function snapshotSince(root, sinceMs, opts = {}) {
  const map = new Map();
  for (const h of scanSince(root, sinceMs, opts)) {
    map.set(h.path, h.size + ':' + Math.round(h.mtimeMs));
  }
  return map;
}

export function judgeOutcome({ srcText, sinceMs, cwd, pre = null, allowScan = true } = {}) {
  const root = cwd || process.cwd();
  const since = typeof sinceMs === 'number' ? sinceMs : 0;
  const targets = extractTargets(srcText);
  const floor = since - MTIME_FLOOR_MS;

  const landed = [];
  const verified = [];
  const seen = new Set();

  const consider = (rel, abs, size, via) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    landed.push({ path: rel, size, via });
    if (isJsLike(rel)) {
      const okSyntax = syntaxOk(abs);
      verified.push({ path: rel, syntax: okSyntax });
    }
  };

  // 1) 先看 PRD 点名的目标
  for (const rel of targets) {
    const abs = path.join(root, rel);
    let st;
    try {
      st = fs.statSync(abs);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    if (st.mtimeMs < floor) continue;
    if (st.size < MIN_BYTES) continue;
    consider(rel, abs, st.size, 'target');
  }

  let landedVia;
  if (landed.length > 0) {
    landedVia = 'target';
  } else if (allowScan) {
    // 2) 猜错目标 → 扫盘（先剔掉派活前就在、大小与时间都没变的文件）
    const hits = scanSince(root, since, { minBytes: MIN_BYTES });
    for (const h of hits) {
      if (pre && pre.get(h.path) === h.size + ':' + Math.round(h.mtimeMs)) continue;
      consider(h.path, h.abs, h.size, 'scan');
    }
    if (landed.length > 0) landedVia = 'scan';
  }

  if (landed.length === 0) {
    return {
      verdict: 'failed',
      landed: [],
      verified: [],
      hint: '盘上没有产物',
    };
  }

  const badSyntax = verified.filter((v) => v.syntax !== true);
  if (badSyntax.length > 0) {
    const names = badSyntax.map((v) => v.path).join(', ');
    return {
      verdict: 'partial',
      landed,
      verified,
      landedVia,
      hint: '产物已落盘但语法不过，需要修：' + names,
    };
  }

  let hint = '';
  if (landedVia === 'scan') {
    const guessed = targets.length > 0 ? targets.join(', ') : '(未点名)';
    hint = 'PRD 猜的路径是 ' + guessed + '，实际产物在 ' + landed.map((l) => l.path).join(', ');
  }

  return {
    verdict: 'ok',
    landed,
    verified,
    landedVia,
    hint,
  };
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
  const verified = Array.isArray(out.verified) ? out.verified : [];
  for (const v of verified) {
    lines.push('语法：' + v.path + ' ' + (v.syntax ? '通过' : '不通过'));
  }
  if (out.hint) lines.push('提示：' + out.hint);
  return lines;
}

export function exitForOutcome(code, o) {
  const verdict = o && o.verdict;
  if (verdict === 'ok') return 0;
  // verdict 是 failed 就不许退 0：子进程可能「什么都没干但正常退出」，
  // 那种情况下把 0 透出去等于告诉调用方「成了」。2026-12-01 并行跑测抓到这个洞
  // （test/go_outcome.test.mjs:66 偶发「退出码应非 0 期望 true 实际 false」）。
  if (verdict === 'failed') return (typeof code === 'number' && code !== 0) ? code : 1;
  return typeof code === 'number' ? code : 1;
}

export function judgeStall({ lastOutputAt, now } = {}) {
  const t = typeof now === 'number' ? now : Date.now();
  if (!lastOutputAt) {
    return { stalled: false, text: '' };
  }
  const gap = t - lastOutputAt;
  if (gap > STALL_MS) {
    const secs = Math.round(gap / 1000);
    return { stalled: true, text: secs + ' 秒没有新输出' };
  }
  return { stalled: false, text: '' };
}

export function judgeLaneDeadline({
  startedAt,
  firstAt,
  lastAt,
  now,
  ttfbMs,
  silenceMs,
} = {}) {
  const t = typeof now === 'number' ? now : Date.now();
  const start = typeof startedAt === 'number' ? startedAt : t;
  const waitedMs = Math.max(0, t - start);
  const ttfb = typeof ttfbMs === 'number' ? ttfbMs : TTFB_MS;
  const silence = typeof silenceMs === 'number' ? silenceMs : STALL_MS;

  if (firstAt) {
    if (silence > 0) {
      const last = typeof lastAt === 'number' ? lastAt : firstAt;
      const gap = Math.max(0, t - last);
      if (gap > silence) {
        const secs = Math.round(gap / 1000);
        return {
          dead: true,
          kind: 'silence',
          waitedMs,
          text: secs + ' 秒没有新输出',
        };
      }
    }
    return { dead: false, kind: '', waitedMs, text: '' };
  }

  if (ttfb > 0 && waitedMs >= ttfb) {
    const secs = Math.round(waitedMs / 1000);
    return {
      dead: true,
      kind: 'ttfb',
      waitedMs,
      text: secs + ' 秒还没出第一个字',
    };
  }

  return { dead: false, kind: '', waitedMs, text: '' };
}

export function pruneLanes(rows, lanes) {
  const list = Array.isArray(lanes) ? lanes.slice() : [];
  const recs = Array.isArray(rows) ? rows : [];
  const dropped = [];
  const kept = [];
  for (const lane of list) {
    const mine = recs.filter((r) => r && r.agent === lane);
    const real = mine.filter((r) => typeof r.elapsedMs === 'number' && r.elapsedMs > 0);
    const anyOk = mine.some((r) => r.ok === true);
    if (real.length > 0 && !anyOk) {
      dropped.push({ lane, samples: real.length });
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
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

export function predictRun({ records, lanes, units } = {}) {
  const recs = Array.isArray(records) ? records : [];
  const laneList = Array.isArray(lanes) ? lanes : [];
  const unitCount = typeof units === 'number' ? units : 1;

  const lines = [];
  lines.push('路数：' + laneList.length + ' 路（' + laneList.join(', ') + '）');

  // 选最弱通道（成功率最低，有样本的）
  let weakest = null;
  for (const lane of laneList) {
    const mine = recs.filter((r) => r && r.agent === lane);
    if (mine.length === 0) continue;
    const okCount = mine.filter((r) => r.ok === true).length;
    const rate = okCount / mine.length;
    if (!weakest || rate < weakest.rate) {
      weakest = { lane, rate, total: mine.length, okCount };
    }
  }

  if (!weakest) {
    lines.push('预计：算不出（没有历史样本）');
    lines.push('最弱通道：没有历史样本');
    lines.push('建议：先跑一轮攒样本');
    return { lines };
  }

  const mine = recs.filter((r) => r && r.agent === weakest.lane);
  const elapsed = mine
    .map((r) => (typeof r.elapsedMs === 'number' ? r.elapsedMs : 0))
    .filter((v) => v > 0);
  const p50ms = p50(elapsed);
  const perUnit = p50ms / 1000;
  const totalSec = Math.round(perUnit * Math.max(1, unitCount));
  lines.push('预计：' + totalSec + 's（按 ' + weakest.lane + ' 的 p50）');

  const pct = Math.round(weakest.rate * 100);
  lines.push(weakest.lane + ' 近 ' + weakest.total + ' 次成功率 ' + pct + '%');

  lines.push('建议：优先用 ' + weakest.lane + ' 之外的通道，或先修 ' + weakest.lane);

  return { lines };
}