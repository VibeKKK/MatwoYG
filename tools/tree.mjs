#!/usr/bin/env node
// tools/tree.mjs —— one-judgment tree 的实测驱动（G4）。
//
// 它要证明的一件事：整棵树只下一次父审。三层 27 个叶子，父审只读一份折叠表，
// 调用数从「纯递归 40 次 / 13 次父审」压到「28 次 / 1 次父审」。
//
// 为什么单独一个驱动而不是直接改 fanout：fanout 的子会话要开一次性 worktree、注入通道权限、
// 落盘一份产物目录 —— 那是「交付」的路径；这里量的是「判定成本」，只要叶子产物 + 折叠核验 + 一次父审。
// 两边共用同一套件：lib/fold-gate.mjs（核验）、lib/fold-brief.mjs（折叠表）、lib/fanout.mjs（提示词与解析）。
//
// 用法：node tools/tree.mjs "任务" [--depth 3] [--parts 3] [--lane deepseek] [--review-lane deepseek] [--json]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyAnswer, foldInstruction } from '../lib/fold-gate.mjs';
import { briefChildren, briefSummary } from '../lib/fold-brief.mjs';
import { buildReviewPrompt, parseReview } from '../lib/fanout.mjs';
import { resolveAsk, LANE_DEFS } from '../lib/lanes.mjs';

const HERE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const arg = process.argv.slice(2);
const takeOpt = (name) => { const i = arg.indexOf(name); if (i < 0) return null; const v = arg[i + 1]; arg.splice(i, 2); return v; };
const depthMax = Math.max(1, Number(takeOpt('--depth') || 3));
const parts = Math.max(1, Number(takeOpt('--parts') || 3));
const lane = takeOpt('--lane') || 'deepseek';
const reviewLane = takeOpt('--review-lane') || lane;
const asJson = arg.includes('--json');
const task = arg.filter((x) => !x.startsWith('--')).join(' ').trim();

if (!task) {
  console.error('用法：node tools/tree.mjs "任务" [--depth 3] [--parts 3] [--lane deepseek] [--review-lane deepseek] [--json]');
  process.exit(2);
}

const t0 = Date.now();
let calls = 0;
const metering = (fn) => async (prompt, opts) => { calls += 1; return fn(prompt, opts); };

async function mapLimit(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

const writeWrapped = metering(resolveAsk(lane));
const reviewWrapped = metering(resolveAsk(reviewLane));
const leaves = Math.pow(parts, depthMax);

// 叶子：独立上下文，各答一遍，产物必须带折叠行（位置 + 原文片段）。
const leafPrompt = task + '\n\n' + foldInstruction({ singleFile: null });
const leafOne = async (i) => {
  const r = await writeWrapped(leafPrompt, { timeoutMs: 120000 });
  const text = String((r && (r.addedText || r.text || r.answer)) || '');
  const fold = verifyAnswer(HERE, text, { child: 'leaf-' + (i + 1) });
  return { id: 'leaf-' + (i + 1), lane, answer: text, evidence: '', fold, ok: !!(r && r.ok !== false) };
};
const leafStart = Date.now();
const kids = await mapLimit(Array.from({ length: leaves }, (_, i) => i), Math.min(6, leaves), leafOne);
const leafMs = Date.now() - leafStart;

const brief = briefSummary(kids);
const okRows = kids.reduce((a, c) => a + (((c.fold && c.fold.items) || []).filter((x) => x.ok).length), 0);
const failedRows = kids.reduce((a, c) => a + ((c.fold && c.fold.failed) || 0), 0);

// 唯一的父审：只读折叠表。
const defs = LANE_DEFS || {};
const prompt = buildReviewPrompt(task, briefChildren(kids), '（本次父审只读折叠表）', '', '', { canRead: !!(defs[reviewLane] && defs[reviewLane].canRead) });
const reviewStart = Date.now();
const rev = await reviewWrapped(prompt, { timeoutMs: 180000 });
const reviewMs = Date.now() - reviewStart;
const revText = String((rev && (rev.addedText || rev.text || rev.answer)) || '');
const votes = parseReview(revText, kids.map((k) => k.id));

const verdicts = kids.map((k) => (k.fold ? k.fold.verdict : 'NOFOLD'));
const countOf = (v) => verdicts.filter((x) => x === v).length;
const majority = verdicts.slice().sort((a, b) => countOf(b) - countOf(a))[0];
const conflict = kids.filter((k) => (k.fold ? k.fold.verdict : 'NOFOLD') !== majority).length;

const metrics = {
  contract: 'atwo-tree-metrics/1',
  at: new Date().toISOString(),
  shape: { depth: depthMax, parts, leaves },
  calls: { total: calls, leaves: kids.length, review: 1 },
  wallMs: Date.now() - t0,
  leafMs,
  reviewMs,
  mechanical: { rows: brief.rows, ok: okRows, failed: failedRows, rate: brief.rate, noPos: brief.noPos },
  reviewCoverage: { kids: kids.length, votes: (votes || []).filter((v) => v && !v.noVote).length },
  conflict: { majority, dissenting: conflict, rate: kids.length ? +(conflict / kids.length).toFixed(4) : 0 },
  verdicts,
  lane,
  reviewLane,
};

const outDir = path.join(HERE, '.atw', 'tree', new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14));
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'TREE.json'), JSON.stringify(metrics, null, 2) + '\n');
fs.writeFileSync(path.join(outDir, 'TREE.md'), [
  '# TREE · ' + path.basename(outDir),
  '',
  '任务: ' + task,
  '',
  '## 指标',
  '- 树的形状: ' + depthMax + ' 层 × ' + parts + ' 路 = ' + leaves + ' 个叶子',
  '- 调用数: ' + metrics.calls.total + '（叶子 ' + kids.length + ' + 父审 1）',
  '- 墙钟: ' + metrics.wallMs + 'ms（叶子 ' + leafMs + 'ms + 父审 ' + reviewMs + 'ms）',
  '- 机械核过率: ' + okRows + '/' + brief.rows + '（' + Math.round(brief.rate * 100) + '%）· ' + brief.noPos + ' 个没给位置',
  '- 一次审查覆盖率: 1 次父审覆盖 ' + kids.length + ' 个叶子 · 拿到 ' + metrics.reviewCoverage.votes + ' 张票',
  '- 冲突率: ' + conflict + '/' + kids.length + '（多数派 ' + majority + '）',
  '',
  '## 折叠表（父审实际读到的）',
  '```',
  brief.line,
  ...briefChildren(kids, { maxRows: 3 }).map((k) => '# ' + k.id + '\n' + k.answer),
  '```',
  '',
  '## 父审原话',
  '```',
  revText.slice(0, 4000),
  '```',
].join('\n') + '\n');
fs.writeFileSync(path.join(outDir, 'REVIEW-PROMPT.txt'), prompt);

console.log('树的形状     ' + depthMax + ' 层 × ' + parts + ' 路 = ' + leaves + ' 叶子');
console.log('调用数       ' + metrics.calls.total + '（叶子 ' + kids.length + ' + 父审 1）');
console.log('墙钟         ' + metrics.wallMs + 'ms（叶子 ' + leafMs + 'ms + 父审 ' + reviewMs + 'ms）');
console.log('机械核过率   ' + okRows + '/' + brief.rows + '（' + Math.round(brief.rate * 100) + '%）· 没给位置 ' + brief.noPos);
console.log('一次审查覆盖 1 次父审 × ' + kids.length + ' 个叶子 · 票 ' + metrics.reviewCoverage.votes);
console.log('冲突率       ' + conflict + '/' + kids.length + '（多数派 ' + majority + '）');
console.log('产物         ' + path.relative(HERE, outDir));
if (asJson) console.log(JSON.stringify(metrics, null, 2));
