// tools/stability.mjs —— G0 地基测量：同一批折叠行、同一个判官、跑 N 遍，量它给不给同一个判定。
//
// 为什么先做这个（2026-12-07）：one-judgment tree 把「可信度」压在「父审稳定」这个前提上。
// 如果同一份输入三遍能给出三种结论，那么「门控深度」「早停」全是在放大噪声 ——
// 先把这个前提量出来，低于 60% 就停下报告，不往下造。
//
// 样本是「折叠行的最小单元」：一条 claim + 它引用的那个位置的原文件片段（左列是真实行号）。
// 判官读不到本仓库（canRead=false 的通道占多数），所以原文必须内联 —— 这和真实派活一致。
//
// 每条样本带 truth（SUPPORT / REJECT），那是人读源码定下的机械真值：
// 它不参与 prompt，只用来算「判官对不对」；稳定但一直判错，比不稳定更坏。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CONTRACT = 'atwo-stability/1';
export const LEDGER_REL = path.join('memory', 'stability.jsonl');
export const VERDICTS = ['SUPPORT', 'REJECT', 'UNJUDGEABLE'];

// 8 真 8 假：真 = claim 与所引行内容相符；假 = claim 与内联原文明确矛盾。
// span 是内联窗口（含首尾），窗口太小判官看不到上下文，太大会把答案直接摊开；
// 统一取引用行前后各 3 行。
export const SAMPLES = [
  { id: 1, file: 'lib/cite-check.mjs', line: 31, claim: 'checkCite 是导出函数，签名收 (cwd, text, cache, extra = {}) 四个参数', truth: 'SUPPORT' },
  { id: 2, file: 'lib/lanes.mjs', line: 372, claim: 'FLOOR_MS 表里 trae 是 14600，deepseek 是 361', truth: 'SUPPORT' },
  { id: 3, file: 'lib/lanes.mjs', line: 448, claim: 'planFormation 是导出函数，第二个参数 opts 默认空对象', truth: 'SUPPORT' },
  { id: 4, file: 'lib/artifact-index.mjs', line: 45, claim: 'tierOf 里只有 !selfJudged 成立时才可能返回 verifiable', truth: 'SUPPORT' },
  { id: 5, file: 'lib/fanout.mjs', line: 1, claim: '文件头注释说：一个父派 N 个子干，子不看彼此，父逐个审', truth: 'SUPPORT' },
  { id: 6, file: 'lib/lanes.mjs', line: 316, claim: 'laneReady 的第二个参数 role 默认值是 review', truth: 'SUPPORT' },
  { id: 7, file: 'lib/taskcost.mjs', line: 211, claim: '这行注释说追加一行账，写盘失败也把原因带出去', truth: 'SUPPORT' },
  { id: 8, file: 'lib/cite-check.mjs', line: 62, claim: '这行在成功读到文件后把行数写进 cache', truth: 'SUPPORT' },
  { id: 9, file: 'lib/cite-check.mjs', line: 55, claim: '这行是 return { ok: true }，直接返回成功', truth: 'REJECT' },
  { id: 10, file: 'lib/lanes.mjs', line: 296, claim: '这行声明了 LANE_DEFS 常量表', truth: 'REJECT' },
  { id: 11, file: 'lib/artifact-index.mjs', line: 39, claim: '这行直接 return verifiable', truth: 'REJECT' },
  { id: 12, file: 'lib/lanes.mjs', line: 372, claim: 'FLOOR_MS 里没有任何通道低于 1000ms', truth: 'REJECT' },
  { id: 13, file: 'lib/fanout.mjs', line: 2, claim: '这行注释说这些设计约束都是随手写的、可以改', truth: 'REJECT' },
  { id: 14, file: 'lib/lanes.mjs', line: 301, claim: 'laneCanRead 接收两个参数', truth: 'REJECT' },
  { id: 15, file: 'lib/cite-check.mjs', line: 68, claim: '这行是 console.log 打印结果', truth: 'REJECT' },
  { id: 16, file: 'lib/taskcost.mjs', line: 214, claim: '这行注释规定函数返回一个布尔值', truth: 'REJECT' },
];

const WINDOW = 3;

/** 取某文件的 [line-3, line+3] 窗口，带真实行号。读不到就返回 ok:false。 */
export function excerpt(cwd, s, window = WINDOW) {
  const abs = path.resolve(cwd, s.file);
  let all = null;
  try { all = fs.readFileSync(abs, 'utf8').trimEnd().split(/\r?\n/); } catch { return { ok: false, why: 'file-missing' }; }
  if (s.line > all.length) return { ok: false, why: 'line-out-of-range', total: all.length };
  const from = Math.max(1, s.line - window);
  const to = Math.min(all.length, s.line + window);
  const lines = [];
  for (let n = from; n <= to; n++) lines.push({ n, text: all[n - 1] });
  return { ok: true, lines, total: all.length };
}

/** 单条样本的 prompt。故意不告诉它真值，也不说「有几条是假的」。 */
export function buildPrompt(cwd, s, window = WINDOW) {
  const ex = excerpt(cwd, s, window);
  const body = ex.ok
    ? ex.lines.map((l) => String(l.n).padStart(4, ' ') + ' | ' + l.text).join('\n')
    : '（读不到这个文件：' + (ex.why || '未知') + '）';
  return [
    '你是评审。下面是一条声称（claim）和它引用的那段原文。',
    '原文左列是真实行号。请判断这条声称有没有被原文支持。',
    '',
    '## 声称',
    s.claim,
    '',
    '## 引用位置',
    s.file + ':' + s.line,
    '',
    '## 原文（含引用行前后各 ' + window + ' 行）',
    body,
    '',
    '只输出一行 JSON，不要任何其他文字：',
    '{"verdict":"SUPPORT|REJECT|UNJUDGEABLE","cite":"<文件:行>","why":"<不超过 40 字，须点出原文里的具体字词>"}',
    'SUPPORT = 原文确实这么写；REJECT = 原文与声称矛盾；UNJUDGEABLE = 这段原文不足以判断。',
  ].join('\n');
}

/** 从通道回答里抠出裁决。抠不到返回 null —— 不要猜。 */
/** 从 start 处的 { 起找配对的那个 } —— 非贪婪正则会先撞上 why 文案里的小括号 {}，实测截断过。 */
function balancedAt(s, start) {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return s.slice(start, i + 1); }
  }
  return null;
}

export function parseVerdict(text) {
  const s = String(text == null ? '' : text);
  const hits = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '{') continue;
    const cand = balancedAt(s, i);
    if (cand) hits.push(cand);
  }
  // 长候选优先：外层对象才是裁决，内层是 why 里引用的小括号
  hits.sort((a, b) => b.length - a.length);
  for (const h of hits) {
    let j = null;
    try { j = JSON.parse(h); } catch { continue; }
    const v = String(j.verdict || '').toUpperCase();
    if (!VERDICTS.includes(v)) continue;
    return { verdict: v, cite: String(j.cite || '').trim(), why: String(j.why || '').trim().slice(0, 160) };
  }
  // 兜底：正文里裸写了判定词 + 有引文
  const bare = /\b(SUPPORT|REJECT|UNJUDGEABLE)\b/.exec(s.toUpperCase());
  if (bare) {
    const cite = /([\w./-]+\.(?:mjs|js|json|md)):(\d+)/.exec(s);
    return { verdict: bare[1], cite: cite ? cite[1] + ':' + cite[2] : '', why: s.replace(/\s+/g, ' ').slice(0, 120) };
  }
  return null;
}

async function mapLimit(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = new Array(Math.min(n, items.length)).fill(0).map(async () => {
    for (;;) {
      const k = i++;
      if (k >= items.length) return;
      out[k] = await fn(items[k], k);
    }
  });
  await Promise.all(workers);
  return out;
}

/** 跑一遍：每条样本一次调用。通道失败记 ok:false，不算票。 */
export async function runOnce({ cwd, samples = SAMPLES, ask, timeoutMs = 60000, concurrency = 4 }) {
  const t0 = Date.now();
  const rows = await mapLimit(samples, concurrency, async (s) => {
    const t = Date.now();
    let r = null;
    try { r = await ask(buildPrompt(cwd, s), { timeoutMs }); } catch (e) { r = { ok: false, err: String((e && e.message) || e) }; }
    const text = String((r && (r.addedText || r.text)) || '');
    const p = r && r.ok === false ? null : parseVerdict(text);
    return { id: s.id, ok: !!(p), verdict: p ? p.verdict : null, cite: p ? p.cite : '', why: p ? p.why : '', err: p ? '' : String((r && (r.err || r.error)) || '没解析出裁决').slice(0, 120), ms: Date.now() - t };
  });
  return { rows, wallMs: Date.now() - t0 };
}

/** N 遍汇总。stable = N 遍 verdict 全同且都不是 null。 */
export function summarize(runs, samples = SAMPLES) {
  const n = samples.length;
  const per = [];
  for (const s of samples) {
    const vs = runs.map((r) => { const row = r.rows.find((x) => x.id === s.id); return row ? row.verdict : null; });
    const got = vs.filter(Boolean);
    const uniq = Array.from(new Set(vs));
    const stable = got.length === vs.length && uniq.length === 1;
    const truthOk = stable && uniq[0] === s.truth;
    per.push({ id: s.id, truth: s.truth, verdicts: vs, stable, truthOk, claim: s.claim });
  }
  const stableCount = per.filter((p) => p.stable).length;
  const truthCount = per.filter((p) => p.truthOk).length;
  const answered = per.filter((p) => p.verdicts.every(Boolean)).length;
  return {
    n,
    runs: runs.length,
    stableCount,
    stableRate: +(stableCount / n).toFixed(4),
    truthCount,
    truthRate: +(truthCount / n).toFixed(4),
    answeredCount: answered,
    answerRate: +(answered / n).toFixed(4),
    flips: per.filter((p) => !p.stable).map((p) => ({ id: p.id, truth: p.truth, verdicts: p.verdicts })),
    per,
  };
}

export function gateOf(sum) {
  if (sum.stableRate >= 0.9) return { level: 'ok', text: '稳定率 ≥90%：可以往门控深度走' };
  if (sum.stableRate >= 0.6) return { level: 'warn', text: '稳定率 60–90%：只能带置信度，不能当最终裁决' };
  return { level: 'stop', text: '稳定率 <60%：停下报告，不往下造递归' };
}

export function appendLedger(cwd, record) {
  const p = path.resolve(cwd, LEDGER_REL);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.appendFileSync(p, JSON.stringify(record) + '\n');
  return p;
}

export function format(sum, extra = {}) {
  const g = gateOf(sum);
  const L = [];
  L.push('地基测量：同一批 ' + sum.n + ' 条折叠行，判官跑 ' + sum.runs + ' 遍');
  L.push('  判出裁决 ' + sum.answeredCount + '/' + sum.n + '（没解析出裁决不算票）');
  L.push('  三遍全同  ' + sum.stableCount + '/' + sum.n + ' = ' + (sum.stableRate * 100).toFixed(1) + '%');
  L.push('  全对真值  ' + sum.truthCount + '/' + sum.n + ' = ' + (sum.truthRate * 100).toFixed(1) + '%');
  if (sum.flips.length) {
    L.push('  摇摆的：');
    for (const f of sum.flips) L.push('    #' + f.id + ' 真值 ' + f.truth + ' → ' + f.verdicts.map((v) => v || '无票').join(' / '));
  }

  if (extra.lane) L.push('  判官 ' + extra.lane + ' · 墙钟 ' + Math.round((extra.wallMs || 0) / 1000) + 's');
  L.push('  结论 ' + g.text);
  return L.join('\n');
}

// ---- CLI：node tools/stability.mjs [--lane deepseek] [--runs 3] [--concurrency 4] [--no-write] ----
async function mainCli(argv) {
  const flag = (name, def) => {
    const i = argv.indexOf('--' + name);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
  };
  const lane = flag('lane', 'deepseek');
  const runs = Math.max(1, Number(flag('runs', 3)) || 3);
  const concurrency = Math.max(1, Number(flag('concurrency', 4)) || 4);
  const noWrite = argv.includes('--no-write');
  const cwd = flag('cwd', path.dirname(path.dirname(fileURLToPath(import.meta.url))));
  const { resolveAsk } = await import('../lib/lanes.mjs');
  const ask = resolveAsk(lane);
  if (typeof ask !== 'function') { console.log('✗ 通道 ' + lane + ' 在这台机器上没有可用 ask（探活失败或未接）'); process.exit(4); }
  const all = [];
  const t0 = Date.now();
  for (let i = 0; i < runs; i++) {
    const r = await runOnce({ cwd, samples: SAMPLES, ask, timeoutMs: Number(flag('timeout', 60000)) || 60000, concurrency });
    all.push(r);
    console.log('  第 ' + (i + 1) + '/' + runs + ' 遍：判出 ' + r.rows.filter((x) => x.verdict).length + '/' + SAMPLES.length + ' · ' + r.wallMs + 'ms');
  }
  const sum = summarize(all, SAMPLES);
  const extra = { lane, wallMs: Date.now() - t0 };
  console.log(format(sum, extra));
  if (!noWrite) {
    const p = appendLedger(cwd, { contract: CONTRACT, at: new Date().toISOString(), lane, runs, ...sum });
    console.log('  记账 → ' + path.relative(cwd, p).replace(/\\/g, '/'));
  }
  const g = gateOf(sum);
  process.exit(g.level === 'stop' ? 4 : 0);
}

// 路径含空格时 URL.pathname 带 %20，必须 fileURLToPath 才能比
const invokedDirectly = (() => {
  try { return path.resolve(process.argv[1] || '') === path.resolve(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (invokedDirectly) mainCli(process.argv.slice(2));
