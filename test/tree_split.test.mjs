// test/tree_split.test.mjs —— 「多层」是不是真的（2026-12-07 修正）。
//
// 背景：第一版把 depth 当乘数，27 个叶子拿到一模一样的提示词，
// 于是「27/27 核过、冲突率 0/27」只是同一个模型复制 27 份 —— 那不叫树。
// 这个测试守的就是那条硬要求：叶子必须各看一片互不重叠的原文；切不出来就老实折叠成 1 层。
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sliceRanges, depthOf, planTree, unitPrompt, SPLIT_CONTRACT } from '../lib/tree-split.mjs';

const HERE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let pass = 0, fail = 0;
const t = (n, f) => { try { f(); pass++; console.log('  ✓ ' + n); } catch (e) { fail++; console.log('  ✗ ' + n + ' — ' + ((e && e.message) || e)); } };
const mk = (n, p) => Array.from({ length: n }, (_, i) => p + (i + 1)).join('\n');

t('切分不重不漏：合起来正好是整段，区间首尾相接', () => {
  for (const [L2, n] of [[10, 3], [136, 27], [7, 2], [1, 5], [240, 7]]) {
    const rs = sliceRanges(L2, n);
    assert.ok(rs.length >= 1);
    assert.strictEqual(rs[0].from, 1, L2 + '/' + n + ' 必须从第 1 行开始');
    assert.strictEqual(rs[rs.length - 1].to, L2, L2 + '/' + n + ' 必须覆盖到最后一行');
    for (let i = 1; i < rs.length; i += 1) assert.strictEqual(rs[i].from, rs[i - 1].to + 1, '区间之间不许有缝也不许重叠');
    for (const r of rs) assert.ok(r.to >= r.from, '不许出现空区间');
  }
});

t('没有可分片的输入 → 折叠成 1 层，并且写明为什么（不假装有树）', () => {
  const p = planTree({ task: '随便问问', depthMax: 3, parts: 3, sources: [] });
  assert.strictEqual(p.contract, SPLIT_CONTRACT);
  assert.strictEqual(p.units.length, 1);
  assert.strictEqual(p.real.collapsed, true);
  assert.strictEqual(p.real.depth, 1);
  assert.ok(/折叠成 1 层/.test(p.note), 'note 必须解释折叠，实际：' + p.note);
});

t('一份 240 行的文件要 27 个叶子 → 27 个互不相同的切分，且覆盖全部 240 行', () => {
  const p = planTree({ task: 't', depthMax: 3, parts: 3, sources: [{ file: 'lib/x.mjs', text: mk(240, 'l') }] });
  assert.strictEqual(p.units.length, 27);
  assert.strictEqual(p.real.depth, 3);
  assert.strictEqual(p.real.collapsed, false);
  assert.strictEqual(new Set(p.units.map((u) => u.header)).size, 27, '27 个叶子的切分头必须各不相同');
  assert.strictEqual(p.units.reduce((a, u) => a + (u.to - u.from + 1), 0), 240, '切出来的行数加起来必须等于全文');
});

t('文件比要求的叶子还少行 → 按行数收敛，并说明「不凑数」', () => {
  const p = planTree({ task: 't', depthMax: 3, parts: 3, sources: [{ file: 's', text: mk(10, 's') }] });
  assert.strictEqual(p.units.length, 10);
  assert.strictEqual(p.real.collapsed, true);
  assert.ok(/不凑数/.test(p.note), '实际：' + p.note);
});

t('两个文件按行数分叶子，谁都不许被漏掉', () => {
  const p = planTree({ task: 't', depthMax: 3, parts: 3, sources: [{ file: 'a', text: mk(100, 'a') }, { file: 'b', text: mk(100, 'b') }] });
  assert.strictEqual(p.units.length, 27);
  assert.ok(p.units.some((u) => u.file === 'a') && p.units.some((u) => u.file === 'b'));
  assert.strictEqual(p.units.reduce((x, u) => x + (u.to - u.from + 1), 0), 200);
});

t('每个叶子只拿到自己那片：不许看到别的片的第一行', () => {
  const text = mk(60, 'row');
  const p = planTree({ task: 'T', depthMax: 2, parts: 2, sources: [{ file: 'f', text }] });
  const prompts = p.units.map((u) => unitPrompt(p, u, 'INSTR'));
  for (let i = 0; i < p.units.length; i += 1) {
    const u = p.units[i];
    assert.ok(prompts[i].includes('row' + u.from), '自己的第一行必须在');
    const others = p.units.filter((x) => x !== u);
    for (const o of others) assert.ok(!prompts[i].includes('row' + o.from + '\n'), '不许夹带别的片（' + u.id + ' 里出现了 ' + o.id + ' 的首行）');
  }
});

t('depthOf 报的是真层数，不是要求的层数', () => {
  assert.strictEqual(depthOf(27, 3), 3);
  assert.strictEqual(depthOf(5, 3), 2);
  assert.strictEqual(depthOf(1, 3), 1);
});

t('三条入口共用一份编排：atwo tree / tools/tree.mjs 都走 lib/tree-run.mjs', () => {
  const atwo = fs.readFileSync(path.join(HERE, 'atwo.mjs'), 'utf8');
  const tool = fs.readFileSync(path.join(HERE, 'tools', 'tree.mjs'), 'utf8');
  assert.ok(/TREE\.runTree\(/.test(atwo), 'atwo tree 必须调 runTree');
  assert.ok(/runTree\(HERE/.test(tool), 'tools/tree.mjs 必须调同一个 runTree');
  assert.ok(/tree: cmdTree,/.test(atwo), 'tree 必须注册进动词表');
});

t('fanout --depth-max>1 真的走树，而不是只让父审改读折叠表', () => {
  const cli = fs.readFileSync(path.join(HERE, 'lib', 'fanout-cli.mjs'), 'utf8');
  assert.ok(/planTree\(\{ task, depthMax: depthMaxN/.test(cli), '必须按行切分');
  assert.ok(/writeTreeDir\(dir, run/.test(cli), '产物要落在批次目录');
  assert.ok(/树形态不走 worktree/.test(cli), '必须明说树形态做了什么、没做什么');
  assert.ok(cli.indexOf('planTree({ task, depthMax: depthMaxN') < cli.indexOf('res = await runFanout('), '树分支必须在正常派活之前返回');
});

t('CLI 自描述表里有 tree，且参数与实现一致', () => {
  const spec = fs.readFileSync(path.join(HERE, 'lib', 'cli-spec.mjs'), 'utf8');
  const block = spec.slice(spec.indexOf("  tree: {"), spec.indexOf("  chain: {"));
  for (const f of ['--depth', '--parts', '--lane', '--review-lane', '--split-file', '--inline-files', '--lines-per-slice']) {
    assert.ok(block.includes(f), 'spec 缺 ' + f);
  }
  assert.ok(/cost: 'spawn'/.test(block), '它会真派 AI，必须标 spawn');
});

t('片大小驱动叶子数：给了 --lines-per-slice 就按行数反推，不再按 parts^depth 摊', () => {
  const text = mk(48, 'l');
  const p = planTree({ task: 't', depthMax: 2, parts: 3, linesPerSlice: 6, sources: [{ file: 'a.mjs', text }] });
  assert.strictEqual(p.units.length, 8, '48 行 / 每片 6 行 = 8 片，实际 ' + p.units.length);
  for (const u of p.units) {
    assert.ok(u.to - u.from + 1 <= 6, u.id + ' 超出片上限：' + (u.to - u.from + 1) + ' 行');
  }
  assert.strictEqual(p.units.reduce((a, u) => a + (u.to - u.from + 1), 0), 48, '不许漏行');
  assert.strictEqual(p.requested.linesPerSlice, 6);
});

t('不给 --lines-per-slice 时行为跟以前一样（按 parts^depth）', () => {
  const text = mk(48, 'l');
  const withSlice = planTree({ task: 't', depthMax: 2, parts: 3, linesPerSlice: 0, sources: [{ file: 'a.mjs', text }] });
  const without = planTree({ task: 't', depthMax: 2, parts: 3, sources: [{ file: 'a.mjs', text }] });
  assert.strictEqual(withSlice.units.length, without.units.length);
  assert.strictEqual(withSlice.requested.linesPerSlice, null);
  assert.strictEqual(without.requested.linesPerSlice, null);
});

t('片大小也受总行数与上限约束：每片 1 行不会比文件行数更多叶子', () => {
  const text = mk(7, 'l');
  const p = planTree({ task: 't', depthMax: 1, parts: 3, linesPerSlice: 1, sources: [{ file: 'a.mjs', text }] });
  assert.ok(p.units.length <= 7, '叶子数不许超过总行数，实际 ' + p.units.length);
  assert.strictEqual(p.units.reduce((a, u) => a + (u.to - u.from + 1), 0), 7);
});
