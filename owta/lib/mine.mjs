// 矿场传送带：把仓库里的单元变成候选集。
//
// 为什么要有它：以前每开一座矿，都是我在对话里手写 demand.json、手跑 evolve、
// 手工把 best.mjs 拷成候选集。那是「我」在当传送带，不是软件在当。
//
// 这条传送带只做一件事：unit → (carve) → (assay 判值不值得挖) → (evolve) → 候选集 + 矿账。
// 它不决定采哪份（那是 dispatch 的事），也不回装（那是 quarry smelt + 人签字的事）。

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const MINE_CONTRACT = 'owta-mine/1';

// 挖矿门槛：三条都必须成立，否则这座矿挖出来也是空的。
//   1. 判官可信：assay 通过（现实现满分、改坏掉分、空壳 0 分）
//   2. 有梯度：空壳拿不到满分（否则什么都不做也能过，进化只会在原地打转）
//   3. 有余地：现实现能满分（否则这座矿的「满分」不可达，模型只能猜）
export function shouldMine(assay, opts = {}) {
  const minCases = Number.isFinite(opts.minCases) ? opts.minCases : 1;
  if (!assay || assay.ok !== true) {
    return { mine: false, why: '判官不可信（assay 没过）：' + String((assay && assay.why) || '没给理由') };
  }
  const cases = Number(assay.cases) || 0;
  if (cases < minCases) return { mine: false, why: '用例太少（' + cases + ' < ' + minCases + '），判不出差别' };
  const shell = Number(assay.shellScore);
  if (Number.isFinite(shell) && shell >= 1) {
    return { mine: false, why: '空壳都能满分（' + shell + '）—— 这题没有梯度，进化等于白花钱' };
  }
  const impl = Number(assay.implScore);
  if (Number.isFinite(impl) && impl < 1) {
    return { mine: false, why: '现实现拿不到满分（' + impl + '）—— 题目与判官对不上，模型只能猜' };
  }
  return { mine: true, why: '有梯度（空壳 ' + (Number.isFinite(shell) ? shell : '?') + ' / 现实现 ' + (Number.isFinite(impl) ? impl : '?') + '）· ' + cases + ' 例' };
}

// 把一批 unit 排成矿表：哪种跳过、为什么，一次说清，不许静默丢弃。
export function planMines(units, assays, opts = {}) {
  const plan = [];
  for (const unit of units) {
    const id = typeof unit === 'string' ? unit : unit.id;
    const a = assays && assays[id];
    const verdict = shouldMine(a, opts);
    plan.push({ id, mine: verdict.mine, why: verdict.why, cases: a ? Number(a.cases) || 0 : 0 });
  }
  return plan;
}

// 多通道分工：个体 i 该用哪个通道。轮流发，负数/非法 i 也落在合法下标上。
export function laneAt(lanes, i) {
  const list = Array.isArray(lanes) ? lanes.filter(Boolean) : [];
  if (!list.length) return null;
  const n = list.length;
  const k = Number(i);
  const idx = Number.isFinite(k) ? ((Math.trunc(k) % n) + n) % n : 0;
  return list[idx];
}

// 回装失败时，把「真实测试红了哪几条」抽出来喂回下一轮。
// 这是 owta 在 MG 里最不可替代的一件事：单发永远不知道仓库里别的测试会因为它的改动变红。
export function parseRedTests(text) {
  const names = [];
  const push = (s) => {
    const n = String(s || '').trim().replace(/^['"]|['"]$/g, '');
    if (n && !names.includes(n) && names.length < 12) names.push(n);
  };
  for (const line of String(text || '').split(String.fromCharCode(10))) {
    // node:test 的叶子失败：'✖ 用例名 (3ms)' / '✗ 用例名'
    const m = line.match(/^\s*[✖✗]\s+(.+?)(\s+\(\d+(\.\d+)?m?s\))?\s*$/);
    if (m) { push(m[1]); continue; }
    // quarry smelt 的写法：'红：test/foo.test.mjs（2 条）' / '✗ test/foo.test.mjs'
    const m2 = line.match(/(?:^|\s)[✗x]\s+(test\/[^\s（(]+)/);
    if (m2) push(m2[1]);
  }
  return names;
}

// 把红名拼进题面的 context：模型只有看见具体名字，才知道往哪修（这条前后差了 0.6 → 1.0）。
export function augmentContext(demand, redNames) {
  const base = demand && typeof demand === 'object' ? { ...demand } : {};
  const names = Array.isArray(redNames) ? redNames.filter(Boolean).slice(0, 12) : [];
  if (!names.length) return base;
  const NL = String.fromCharCode(10);
  base.context = String(base.context || '')
    + NL + NL + '## 回装时这些真实测试红了（必须让它们转绿，同时不许动已经绿的）' + NL
    + names.map((n) => '- ' + n).join(NL);
  return base;
}

// 预算闸：跑到一半发现已经超了就别再点下一座矿。默认不限。
export function budgetExceeded(usage, opts = {}) {
  const wallMs = Number(usage && usage.wallMs) || 0;
  const tokens = Number(usage && usage.tokens) || 0;
  const maxMinutes = Number(opts.maxMinutes);
  const maxTokens = Number(opts.maxTokens);
  if (Number.isFinite(maxMinutes) && maxMinutes > 0 && wallMs >= maxMinutes * 60000) {
    return { stop: true, why: '时间到顶（' + Math.round(wallMs / 60000) + ' 分 ≥ ' + maxMinutes + ' 分）' };
  }
  if (Number.isFinite(maxTokens) && maxTokens > 0 && tokens >= maxTokens) {
    return { stop: true, why: 'token 到顶（' + tokens + ' ≥ ' + maxTokens + '）' };
  }
  return { stop: false, why: '' };
}

// 矿账汇总：花了多少、挖到几座、几座真的变强了。
export function summarizeMined(rows) {  const list = Array.isArray(rows) ? rows : [];
  const mined = list.filter((r) => r && r.kind === 'mine');
  const ok = mined.filter((r) => r.ascend > 0);
  const tokens = mined.reduce((a, r) => a + (Number(r.tokens) || 0), 0);
  const wallMs = mined.reduce((a, r) => a + (Number(r.wallMs) || 0), 0);
  const cases = mined.reduce((a, r) => a + (Number(r.cases) || 0), 0);
  const verified = mined.reduce((a, r) => a + (Number(r.verified) || 0), 0);
  return {
    mines: mined.length,
    ascended: ok.length,
    skipped: list.filter((r) => r && r.kind === 'skip').length,
    tokens,
    wallMs,
    cases,
    verified,
    // 单条真值断言的代价：这是唯一能跟 atwo 单发对比的数。
    msPerVerified: verified > 0 ? Math.round(wallMs / verified) : null,
    tokPerVerified: verified > 0 ? Math.round(tokens / verified) : null,
  };
}

export function formatMineReport(rows, summary) {
  const S = summary || summarizeMined(rows);
  const lines = [];
  lines.push('矿场报告 · 契约 ' + MINE_CONTRACT);
  lines.push('挖了 ' + S.mines + ' 座 · 真的变强 ' + S.ascended + ' 座 · 跳过 ' + S.skipped + ' 座');
  lines.push('代价 ' + Math.round(S.wallMs / 1000) + 's / ' + S.tokens + ' token · 真值断言 ' + S.verified + ' 条'
    + (S.msPerVerified != null ? '（' + S.msPerVerified + ' ms/条 · ' + S.tokPerVerified + ' token/条）' : ''));
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r) continue;
    if (r.kind === 'skip') {
      lines.push('  – ' + r.id + '　跳过：' + r.why);
    } else if (r.kind === 'mine') {
      const mark = r.ascend > 0 ? '+' : '·';
      lines.push('  ' + mark + ' ' + r.id.padEnd(14) + ' 升 ' + r.ascend + ' · 真值 ' + r.verified + '/' + r.total
        + ' · ' + Math.round((Number(r.wallMs) || 0) / 1000) + 's · ' + (Number(r.tokens) || 0) + ' tok'
        + (r.candidateFile ? ' · ' + path.basename(r.candidateFile) : ''));
    }
  }
  return lines.join(String.fromCharCode(10));
}

// ---- CLI 侧工具（被 mine.mjs 用，不放纯函数区） ----

export function runCmd(cmd, args, cwd, timeoutMs = 900000) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: timeoutMs });
  return {
    code: typeof r.status === 'number' ? r.status : (r.error ? -1 : 0),
    out: String(r.stdout || ''),
    err: String(r.stderr || ''),
    error: r.error ? String(r.error.message || r.error) : null,
  };
}

export function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

export function appendMineLedger(file, row) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(row) + String.fromCharCode(10), 'utf8');
}

export function readMineLedger(file) {
  try {
    return fs.readFileSync(file, 'utf8').split(String.fromCharCode(10)).filter(Boolean).map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    }).filter(Boolean);
  } catch { return []; }
}
