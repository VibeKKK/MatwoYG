#!/usr/bin/env node
// tools/tree.mjs —— 手工实测入口（薄壳）。真正的编排在 lib/tree-run.mjs，与 atwo tree 共用一份。
//
// 2026-12-07 第二版修正（诚实修）：第一版把 depth 当乘数，27 个叶子拿到**一模一样**的提示词，
// 「27/27 核过、冲突率 0/27」只是同一个模型复制 27 份。现在切分按行机械做（lib/tree-split.mjs），
// 每片只喂自己那段原文；没有可分片的输入就老实折叠成 1 层。
//
// 用法：node tools/tree.mjs "任务" [--depth 3] [--parts 3] [--lane deepseek] [--review-lane deepseek]
//                              [--split-file lib/x.mjs]... [--inline-files a.mjs,b.mjs] [--json]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveAsk } from '../lib/lanes.mjs';
import { planTree } from '../lib/tree-split.mjs';
import { runTree, writeTreeDir, formatTree } from '../lib/tree-run.mjs';

const HERE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const argv = process.argv.slice(2);
const takeOpt = (name) => { const i = argv.indexOf(name); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const depthMax = Math.max(1, Number(takeOpt('--depth') || 3));
const parts = Math.max(1, Number(takeOpt('--parts') || 3));
const linesPerSlice = Math.max(0, Number(takeOpt('--lines-per-slice') || 0));
const lane = takeOpt('--lane') || 'deepseek';
const reviewLane = takeOpt('--review-lane') || lane;
const asJson = argv.includes('--json');

const sourceFiles = [];
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === '--split-file' && argv[i + 1]) { sourceFiles.push(argv[i + 1]); argv.splice(i, 2); i -= 2; }
}
const inline = takeOpt('--inline-files');
if (inline) for (const f of String(inline).split(',')) if (f.trim()) sourceFiles.push(f.trim());

const task = argv.filter((x) => !x.startsWith('--')).join(' ').trim();
if (!task) {
  console.error('用法：node tools/tree.mjs "任务" [--depth 3] [--parts 3] [--lane deepseek] [--review-lane deepseek] [--split-file lib/x.mjs] [--json]');
  process.exit(2);
}

const sources = [];
for (const rel of sourceFiles) {
  const p = path.isAbsolute(rel) ? rel : path.join(HERE, rel);
  if (!fs.existsSync(p)) { console.error('找不到要切分的文件：' + rel); process.exit(2); }
  sources.push({ file: rel, text: fs.readFileSync(p, 'utf8') });
}

const plan = planTree({ task, depthMax, parts, linesPerSlice, sources });
const run = await runTree(HERE, {
  task,
  plan,
  lane,
  reviewLane,
  askWrite: resolveAsk(lane),
  askReview: resolveAsk(reviewLane),
});

const outDir = path.join(HERE, '.atw', 'tree', new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14));
writeTreeDir(outDir, run, { task });

console.log(formatTree(run));
console.log('产物        ' + path.relative(HERE, outDir));
if (asJson) console.log(JSON.stringify(run.metrics, null, 2));