// lib/tree-run.mjs —— 树形态的执行器：叶子各看一片 → 机械核验 → 整棵树只下一次父审。
//
// 为什么单独抽出来：tools/tree.mjs（命令行）、atwo tree（CLI 动词）、atwo fanout --depth-max>1
// 三条入口如果各写一遍「切分 → 叶子 → 核验 → 父审 → 落账」，三份实现迟早各自漂，
// 而漂掉的恰恰是「到底下了几次父审」这种必须可复算的数字。
//
// 约定：本文件不解析命令行、不选通道实现（通道由调用方解析好传进来），只负责编排与落账。

import fs from 'node:fs';
import path from 'node:path';
import { verifyAnswer, foldInstruction } from './fold-gate.mjs';
import { briefChildren, briefSummary } from './fold-brief.mjs';
import { buildReviewPrompt, parseReview } from './fanout.mjs';
import { LANE_DEFS } from './lanes.mjs';
import { planTree, unitPrompt, SPLIT_CONTRACT } from './tree-split.mjs';

export const TREE_CONTRACT = 'atwo-tree-run/1';

// 三反引号只能这样拼：源码里直接写会终结模板/字符串边界（踩过）
const BT = String.fromCharCode(96).repeat(3);

async function mapLimit(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  const width = Math.max(1, Math.min(n, items.length));
  await Promise.all(Array.from({ length: width }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

/** 冲突率 = 与多数派折叠结论不同的叶子占比（只描述不一致，不是语义矛盾检测）。 */
export function conflictOf(kids) {
  const verdicts = kids.map((k) => (k.fold ? k.fold.verdict : 'NOFOLD'));
  const countOf = (v) => verdicts.filter((x) => x === v).length;
  const majority = verdicts.slice().sort((a, b) => countOf(b) - countOf(a))[0] || 'NOFOLD';
  const dissenting = kids.filter((k) => (k.fold ? k.fold.verdict : 'NOFOLD') !== majority).length;
  return { majority, dissenting, rate: kids.length ? +(dissenting / kids.length).toFixed(4) : 0 };
}

export async function runTree(cwd, opts = {}) {
  const task = String(opts.task || '').trim();
  const plan = opts.plan || planTree({ task, depthMax: opts.depthMax, parts: opts.parts, sources: opts.sources || [] });
  const askWrite = opts.askWrite;
  const askReview = opts.askReview || opts.askWrite;
  if (typeof askWrite !== 'function') throw new Error('runTree 需要 askWrite（叶子用的通道）');
  const lane = opts.lane || 'unknown';
  const reviewLane = opts.reviewLane || lane;
  const concurrency = Math.max(1, Math.floor(Number(opts.concurrency) || 6));
  const leafTimeoutMs = Math.max(1000, Number(opts.leafTimeoutMs) || 120000);
  const reviewTimeoutMs = Math.max(1000, Number(opts.reviewTimeoutMs) || 180000);

  let calls = 0;
  const meter = (fn) => async (prompt, o) => { calls += 1; return fn(prompt, o); };
  const writeWrapped = meter(askWrite);
  const reviewWrapped = meter(askReview);
  const t0 = Date.now();

  const units = plan.units;
  const leafStart = Date.now();
  const kids = await mapLimit(units, concurrency, async (unit) => {
    const prompt = unitPrompt(plan, unit, foldInstruction({ singleFile: unit.file }));
    let r = null;
    let err = null;
    try { r = await writeWrapped(prompt, { timeoutMs: leafTimeoutMs }); } catch (e) { err = String((e && e.message) || e); }
    const text = String((r && (r.addedText || r.text || r.answer)) || '');
    const fold = verifyAnswer(cwd, text, { child: unit.id });
    return {
      id: unit.id,
      lane,
      answer: text,
      evidence: '',
      fold,
      ok: !err && !!(r && r.ok !== false),
      err,
      slice: unit.file ? unit.file + ':' + unit.from + '-' + unit.to : null,
    };
  });
  const leafMs = Date.now() - leafStart;

  const brief = briefSummary(kids);
  const okRows = kids.reduce((a, c) => a + (((c.fold && c.fold.items) || []).filter((x) => x.ok).length), 0);
  const failedRows = kids.reduce((a, c) => a + ((c.fold && c.fold.failed) || 0), 0);

  const defs = LANE_DEFS || {};
  const prompt = buildReviewPrompt(task, briefChildren(kids), opts.note || '（本次父审只读折叠表）', '', '', {
    canRead: !!(defs[reviewLane] && defs[reviewLane].canRead),
    foldTable: true,
  });
  const reviewStart = Date.now();
  let rev = null;
  let revErr = null;
  try { rev = await reviewWrapped(prompt, { timeoutMs: reviewTimeoutMs }); } catch (e) { revErr = String((e && e.message) || e); }
  const reviewMs = Date.now() - reviewStart;
  const revText = String((rev && (rev.addedText || rev.text || rev.answer)) || '');
  const votes = parseReview(revText, kids.map((k) => k.id));
  const distinctPrompts = new Set(units.map((u) => unitPrompt(plan, u, ''))).size;

  const metrics = {
    contract: TREE_CONTRACT,
    at: new Date().toISOString(),
    split: { contract: SPLIT_CONTRACT, requested: plan.requested, real: plan.real, sources: plan.sources, note: plan.note },
    shape: { depth: plan.real.depth, parts: plan.requested.parts, leaves: kids.length, requestedLeaves: plan.requested.leaves },
    distinctPrompts,
    calls: { total: calls, leaves: kids.length, review: 1 },
    wallMs: Date.now() - t0,
    leafMs,
    reviewMs,
    mechanical: { rows: brief.rows, ok: okRows, failed: failedRows, rate: brief.rate, noPos: brief.noPos },
    reviewCoverage: { kids: kids.length, votes: (votes || []).filter((v) => v && !v.noVote).length },
    conflict: conflictOf(kids),
    slices: kids.map((k) => k.slice),
    verdicts: kids.map((k) => (k.fold ? k.fold.verdict : 'NOFOLD')),
    lane,
    reviewLane,
    reviewErr: revErr,
  };

  return { metrics, kids, brief, revText, votes, prompt, okRows, failedRows };
}

/** 落盘：TREE.json / TREE.md / REVIEW-PROMPT.txt 写进 dir（不存在就建）。 */
export function writeTreeDir(dir, run, opts = {}) {
  const { metrics, kids, brief, revText, prompt } = run;
  const task = String(opts.task || '');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'TREE.json'), JSON.stringify(metrics, null, 2) + '\n');
  const body = [
    '# TREE · ' + path.basename(dir),
    '',
    '任务: ' + task,
    '',
    '## 切分（真不真看这里）',
    '- 要求: ' + metrics.split.requested.depth + ' 层 × ' + metrics.split.requested.parts + ' 路 = ' + metrics.split.requested.leaves + ' 个叶子',
    '- 实际: ' + metrics.split.real.depth + ' 层 / ' + metrics.split.real.leaves + ' 个叶子 · 提示词去重 ' + metrics.distinctPrompts + '/' + kids.length,
    '- 说明: ' + metrics.split.note,
    '',
    '## 指标',
    '- 调用数: ' + metrics.calls.total + '（叶子 ' + kids.length + ' + 父审 ' + metrics.calls.review + '）',
    '- 墙钟: ' + metrics.wallMs + 'ms（叶子 ' + metrics.leafMs + 'ms + 父审 ' + metrics.reviewMs + 'ms）',
    '- 机械核过率: ' + metrics.mechanical.ok + '/' + metrics.mechanical.rows + '（' + Math.round(metrics.mechanical.rate * 100) + '%）· ' + metrics.mechanical.noPos + ' 个没给位置',
    '- 一次审查覆盖率: ' + metrics.calls.review + ' 次父审覆盖 ' + kids.length + ' 个叶子 · 拿到 ' + metrics.reviewCoverage.votes + ' 张票',
    '- 冲突率: ' + metrics.conflict.dissenting + '/' + kids.length + '（多数派 ' + metrics.conflict.majority + '）',
    '',
    '## 切片',
    ...kids.map((k) => '- ' + k.id + ' → ' + (k.slice || '整段任务') + (k.err ? '（通道报错：' + k.err + '）' : '')),
    '',
    '## 折叠表（父审实际读到的）',
    BT,
    brief.line,
    ...briefChildren(kids, { maxRows: 3 }).map((k) => '# ' + k.id + '\n' + k.answer),
    BT,
    '',
    // 实测（2026-12-07）：只落折叠表与父审原话时，事后无法按金标准复算「树到底想到了几处」，
    // 因为折叠表只留前 3 行、且是节选。子会话原文必须整段留档，否则召回不可复算。
    '## 子会话原文（复算召回用）',
    BT,
    ...kids.map((k) => '# ' + k.id + ' · ' + (k.lane || '') + '\n' + String(k.answer || '').split(BT).join('[fence]') + '\n'),
    BT,
    '',
    '## 父审原话',
    BT,
    revText.slice(0, 4000),
    BT,
  ].join('\n') + '\n';
  fs.writeFileSync(path.join(dir, 'TREE.md'), body);
  fs.writeFileSync(path.join(dir, 'REVIEW-PROMPT.txt'), prompt);
  return dir;
}

/** 一条命令式的四行摘要，CLI 与 fanout 都用它打印，避免两处措辞漂。 */
export function formatTree(run) {
  const m = run.metrics;
  return [
    '切分        要求 ' + m.split.requested.depth + ' 层 × ' + m.split.requested.parts + ' 路 = ' + m.split.requested.leaves + ' 个叶子',
    '树的形状    ' + m.split.real.depth + ' 层 / ' + m.shape.leaves + ' 个叶子 · 提示词去重 ' + m.distinctPrompts + '/' + m.shape.leaves,
    '说明        ' + m.split.note,
    '调用数      ' + m.calls.total + '（叶子 ' + m.shape.leaves + ' + 父审 ' + m.calls.review + '）',
    '墙钟        ' + m.wallMs + 'ms（叶子 ' + m.leafMs + 'ms + 父审 ' + m.reviewMs + 'ms）',
    '机械核过率  ' + m.mechanical.ok + '/' + m.mechanical.rows + '（' + Math.round(m.mechanical.rate * 100) + '%）· 没给位置 ' + m.mechanical.noPos,
    '一次审查覆盖 ' + m.calls.review + ' 次父审 × ' + m.shape.leaves + ' 个叶子 · 票 ' + m.reviewCoverage.votes,
    '冲突率      ' + m.conflict.dissenting + '/' + m.shape.leaves + '（多数派 ' + m.conflict.majority + '）',
  ].join('\n');
}