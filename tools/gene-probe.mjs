// tools/gene-probe.mjs —— 同一个问题，同一份原文，只改「这一路的性情」。
//
// 要回答的只有一件事：两路并行 0.84× 负收益，是不是因为两路是同一副眼睛？
// 做法：把同一份内联原文喂 N 次 —— 一半带 genes，一半不带 —— 各自给出引用集合，
// 再看并集能覆盖金标准几条。分开算「同眼重复」与「异眼互补」。
//
//   node tools/gene-probe.mjs --file .atw/bench/r1/lib/a.mjs --file .atw/bench/r1/lib/b.mjs \
//     --gold a.mjs:4,a.mjs:16,b.mjs:3 --lane deepseek --n 3 [--json]

import fs from 'node:fs';
import path from 'node:path';
import { resolveAsk } from '../lib/lanes.mjs';
import { genesFor, geneBlock, axisFor, axisBlock } from '../lib/genes.mjs';

const argv = process.argv.slice(2);
function take(name) {
  const i = argv.indexOf(name);
  if (i < 0) return null;
  const v = argv[i + 1];
  if (v == null || v.startsWith('--')) return true;
  argv.splice(i, 2);
  return v;
}
function takeAll(name) {
  const out = [];
  for (;;) {
    const i = argv.indexOf(name);
    if (i < 0) break;
    if (argv[i + 1] == null) { argv.splice(i, 1); break; }
    out.push(argv.splice(i, 2)[1]);
  }
  return out;
}

const files = takeAll('--file');
const gold = String(take('--gold') || '').split(',').map((s) => s.trim()).filter(Boolean);
const lane = String(take('--lane') || 'deepseek');
const n = Number(take('--n') || 3);
const asJson = take('--json') === true;
const timeoutMs = Number(take('--timeout') || 120000);

if (!files.length) {
  console.log('用法: node tools/gene-probe.mjs --file a.mjs [--file b.mjs] --gold a.mjs:4,b.mjs:3 --lane deepseek --n 3');
  process.exit(2);
}

const cwd = process.cwd();
// 行号必须由机器印：2026-12-07 实测，裸贴原文时模型自己数行，
// a.mjs 第 16 行被写成 15、第 4 行被写成 5 —— 引用全部落在错的行上。
const blocks = files.map((f) => {
  const abs = path.resolve(cwd, f);
  const numbered = fs.readFileSync(abs, 'utf8').trimEnd().split('\n')
    .map((line, i) => String(i + 1).padStart(4) + ' | ' + line).join('\n');
  return '### ' + f + '\n（左边是真实行号，引用照抄左列，不要自己数）\n' + numbered;
}).join('\n\n');

const TASK = '下面这些文件里每一处真实缺陷（会导致结果错、异常路径错、或边界崩）逐条列出。'
  + '每条必须写成 文件:行 —— 引文原文 —— 一句话为什么错。不要建议、不要总结。';

const prompt = (geneText) => [TASK, geneText, '## 原文', blocks].filter(Boolean).join('\n\n');

function citesOf(text) {
  const out = new Set();
  const re = /([A-Za-z0-9_.\/-]*?([A-Za-z0-9_.-]+\.mjs)):(\d+)/g;
  let m;
  while ((m = re.exec(String(text || ''))) != null) out.add(m[2] + ':' + m[3]);
  return out;
}

function recallOf(set) {
  if (!gold.length) return null;
  const hit = gold.filter((g) => set.has(g));
  return { hit: hit.length, of: gold.length, missing: gold.filter((g) => !set.has(g)) };
}

const ask = resolveAsk(lane);
const seed = TASK + files.join(',');

async function runArm(kind) {
  const rows = [];
  for (let i = 0; i < n; i += 1) {
    const genes = kind === 'gene' ? genesFor(i, seed) : null;
    const axis = (kind === 'axis' || kind === 'mix') ? axisFor(i) : null;
    const SPEC = [
      '## 这份代码真在哪跑（别按练习题的眼光看）',
      '- 它跑在生产里：钱要精确到分，接口要在真实网络上超时，输入来自不可信的用户。',
      '- 所以「会不会算错一分钱」「会不会永远重试」「会不会把超时当成成功」都算缺陷，哪怕代码注释里没写。',
    ].join('\n');
    const specText = (kind === 'spec' || kind === 'mix') ? SPEC : '';

    const extra = [geneBlock(genes, { id: 'probe-' + i }), axisBlock(axis, { id: 'probe-' + i }), specText].filter(Boolean).join('\n\n');
    const t0 = Date.now();
    let text = '';
    let err = null;
    try {
      const r = await ask(prompt(extra), { timeoutMs });
      text = typeof r === 'string' ? r : String((r && (r.text || r.answer)) || '');
    } catch (e) { err = e && e.message ? e.message : String(e); }
    const cites = citesOf(text);
    rows.push({ i, ms: Date.now() - t0, genes, axis: axis ? axis.key : null, err, cites: [...cites], chars: text.length });
  }
  const union = new Set();
  for (const r of rows) for (const c of r.cites) union.add(c);
  return { kind, rows, union: [...union], recall: recallOf(union) };
}

const base = await runArm('base');
const gene = await runArm('gene');
const axis = await runArm('axis');
const spec = await runArm('spec');
const mix = await runArm('mix');

// 同眼重复：两路引用集合的重合度（Jaccard）。越高说明第二路只是在重复第一路。
function jaccard(a, b) {
  const A = new Set(a); const B = new Set(b);
  if (!A.size && !B.size) return null;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter += 1;
  return inter / (A.size + B.size - inter);
}
function pairJaccard(rows) {
  const vals = [];
  for (let i = 0; i < rows.length; i += 1) {
    for (let j = i + 1; j < rows.length; j += 1) {
      const v = jaccard(rows[i].cites, rows[j].cites);
      if (v != null) vals.push(v);
    }
  }
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
}

const out = {
  contract: 'atwo-gene-probe/1',
  lane, n, files, gold,
  base: { union: base.union, recall: base.recall, overlap: pairJaccard(base.rows), rows: base.rows.map(({ genes, ...r }) => r) },
  gene: { union: gene.union, recall: gene.recall, overlap: pairJaccard(gene.rows), rows: gene.rows },
  axis: { union: axis.union, recall: axis.recall, overlap: pairJaccard(axis.rows), rows: axis.rows },
  spec: { union: spec.union, recall: spec.recall, overlap: pairJaccard(spec.rows), rows: spec.rows },
  mix: { union: mix.union, recall: mix.recall, overlap: pairJaccard(mix.rows), rows: mix.rows },
};

if (asJson) {
  console.log(JSON.stringify(out, null, 2));
} else {
  const fmt = (a) => a.recall ? a.recall.hit + '/' + a.recall.of : '—';
  console.log('通道 ' + lane + ' · 每臂 ' + n + ' 次 · 金标准 ' + gold.length + ' 条');
  console.log('无性情  引用 ' + base.union.length + ' 条 · 并集召回 ' + fmt(base) + ' · 两两重合 ' + (out.base.overlap == null ? '—' : out.base.overlap.toFixed(2)));
  base.rows.forEach((r) => console.log('   #' + r.i + ' ' + (r.err ? '错:' + r.err : r.cites.length + ' 条 ' + r.ms + 'ms')));
  console.log('有性情  引用 ' + gene.union.length + ' 条 · 并集召回 ' + fmt(gene) + ' · 两两重合 ' + (out.gene.overlap == null ? '—' : out.gene.overlap.toFixed(2)));
  gene.rows.forEach((r) => console.log('   #' + r.i + ' ' + (r.err ? '错:' + r.err : r.cites.length + ' 条 ' + r.ms + 'ms  ' + (r.genes ? 'A' + r.genes.aggression + '/C' + r.genes.caution + '/Cu' + r.genes.curiosity : ''))));
  if (base.recall) console.log('  无性情漏: ' + (base.recall.missing.join(' ') || '无'));
  if (gene.recall) console.log('  有性情漏: ' + (gene.recall.missing.join(' ') || '无'));
}
