// lib/proof.mjs —— 交付真跑证据（「已修好」必须附一次真跑的输出）。
//
// 为什么要有这个：2026-11-30 复盘，一晚上修掉 6 个缺陷，**没有一个**是「写错了」，
// 全是「从来没真跑过」—— 补票写了两个月没生效过、削路写了没生效过、
// 引用形状三种格式只测了一种。共同点是：交付时说「已修好」，而机器上没有一次运行记录。
//
// 这不是测试的替代品，是测试的**前置**：
//   测试证明「代码按预期跑」，真跑证据证明「有人真的让它跑过一次」。
//   两者缺一，绿就是一厢情愿。
//
// 契约：一条一行 JSONL，只追加不改写。字段固定，供 gate / score / brief 读取。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

export const PROOF_REL = '.atw/proofs.jsonl';
/** 多久以内的记录算「本次交付」。12 小时：跨一个通宵夜班仍然算数，跨天就不算了。 */
export const PROOF_WINDOW_MS = 12 * 60 * 60 * 1000;
/** 输出尾巴留多少字。够看清 exit code 附近发生了什么，又不至于把账本撑爆。 */
const TAIL_MAX = 400;

export function proofPath(cwd) {
  return path.join(cwd, PROOF_REL);
}

/**
 * 记一条真跑证据。**不校验内容真伪** —— 它只保证「有人在这个时刻登记了这次运行」。
 * 校验是 gate 的事，不是账本的事；账本一旦开始「挑好看的记」就没价值了。
 */
export function recordProof(cwd, entry = {}) {
  const row = {
    at: new Date().toISOString(),
    what: String(entry.what || '').slice(0, 300),
    cmd: entry.cmd ? String(entry.cmd).slice(0, 500) : null,
    code: typeof entry.code === 'number' ? entry.code : null,
    ms: typeof entry.ms === 'number' ? entry.ms : null,
    outTail: entry.outTail ? String(entry.outTail).slice(-TAIL_MAX) : null,
    files: Array.isArray(entry.files) ? entry.files.slice(0, 20) : null,
    by: entry.by || process.env.ATWO_ACTOR || 'agent',
  };
  const p = proofPath(cwd);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.appendFileSync(p, JSON.stringify(row) + '\n', 'utf8');
  return row;
}

/** 真跑一条命令并把结果记进账本。命令由调用者给，这里不做任何「安全过滤」。 */
export function runProof(cwd, { what, cmd, timeoutMs = 120000, files } = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn(cmd, { cwd, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let killed = false;
    const timer = setTimeout(() => { killed = true; try { child.kill('SIGKILL'); } catch { /* 已退出 */ } }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    const done = (code) => {
      clearTimeout(timer);
      const ms = Date.now() - t0;
      const row = recordProof(cwd, { what, cmd, code: killed ? null : code, ms, outTail: out, files });
      resolve({ ...row, killed, ok: !killed && code === 0 });
    };
    child.on('error', () => done(1));
    child.on('close', (code) => done(code));
  });
}

export function readProofs(cwd, { n = 20 } = {}) {
  const p = proofPath(cwd);
  let raw = '';
  try { raw = fs.readFileSync(p, 'utf8'); } catch { return []; }
  const rows = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { /* 坏行跳过：账本不能因为一行坏就整体不可读 */ }
  }
  return rows.slice(-n);
}

export function recentProofs(cwd, windowMs = PROOF_WINDOW_MS) {
  const since = Date.now() - windowMs;
  return readProofs(cwd, { n: 10000 }).filter((r) => {
    const t = Date.parse(r.at);
    return Number.isFinite(t) && t >= since;
  });
}

/**
 * 闸门用：本次交付有没有真跑证据？
 *   required  false → 工作区没有源码改动，不该要求（空手交付不算交付）
 *   ok        true  → 窗口内有记录，且至少一条 exit 0
 *   why       给人看的一句话，直接进闸门 detail
 */
export function proofVerdict(cwd, { windowMs = PROOF_WINDOW_MS, changed = null } = {}) {
  const rows = recentProofs(cwd, windowMs);
  const srcChanged = changed === null ? detectSrcChanges(cwd) : changed;
  const good = rows.filter((r) => r.code === 0);
  if (!srcChanged.length) {
    return { required: false, ok: true, count: rows.length, why: '本次没有源码改动，不要求真跑证据', last: rows[rows.length - 1] || null };
  }
  if (!rows.length) {
    return {
      required: true, ok: false, count: 0,
      why: '源码动了 ' + srcChanged.length + ' 个文件（' + srcChanged.slice(0, 3).join(', ') + '），但 ' + (windowMs / 3600000) + ' 小时内没有一条真跑记录 —— 这不是「写错了」，是「没人真的让它跑过」',
      last: null,
    };
  }
  if (!good.length) {
    return {
      required: true, ok: false, count: rows.length,
      why: '有 ' + rows.length + ' 条真跑记录，但**没有一条成功**（全非 0 退出）—— 登记了失败也算没验',
      last: rows[rows.length - 1],
    };
  }
  const last = good[good.length - 1];
  return {
    required: true, ok: true, count: rows.length, last,
    why: '有 ' + good.length + ' 条成功真跑，最近一条：' + (last.what || '(无描述)') + (last.ms != null ? ' · ' + last.ms + 'ms' : ''),
  };
}

/** 工作区里动过的源码文件（相对路径）。只看会跑的那种 —— 文档和产物改动不该逼人去跑一遍。 */
const SRC_RE = /^(lib|tools|agents|vm|test)\/|^atwo\.mjs$|^package\.json$/;
export function detectSrcChanges(cwd) {
  try {
    const out = execFileSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8' });
    return String(out).split('\n')
      .map((l) => l.slice(3).trim())
      .filter((f) => f && SRC_RE.test(f));
  } catch { return []; }
}

export function formatProofs(rows) {
  if (!rows.length) return '（账本是空的：还没有人登记过真跑）';
  const lines = [];
  for (const r of rows) {
    const mark = r.code === 0 ? '✓' : (r.code === null ? '⌛' : '✗');
    lines.push('  ' + mark + ' ' + String(r.at).slice(0, 19).replace('T', ' ')
      + '  ' + (r.ms != null ? String(r.ms + 'ms').padStart(8) : '       -')
      + '  ' + (r.what || '(无描述)').slice(0, 60)
      + (r.cmd ? '\n       $ ' + r.cmd.slice(0, 120) : ''));
  }
  return lines.join('\n');
}
