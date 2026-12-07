// 每路不同「眼睛」（2026-12-07）：性情基因（genes）被数据否掉，角度（axis）+ 生产判据（production）才是有效的。
// 这个测试盯三件事：确定性（同 index 同结果，否则「每路不同」变成「每次不同」）、
// 真的差异（相邻两路不该拿到同一个角度）、以及接线（fanout 子会话提示词里必须出现这两段）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GENE_KEYS, SEED_GENES, genesFor, driftGenes, dominant, geneBlock, geneSummary, AXES, axisFor, axisBlock, PRODUCTION_CONTEXT, productionBlock } from '../lib/genes.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
let pass = 0;
const t = (name, fn) => { try { fn(); pass += 1; console.log('  ok  ' + name); } catch (e) { console.log('  FAIL ' + name + ' :: ' + e.message); process.exitCode = 1; } };

t('基因是确定的：同 seed 同 index 恒同，不同 index 不同', () => {
  const a = genesFor(0, 's1');
  const b = genesFor(0, 's1');
  assert.deepStrictEqual(a, b);
  assert.notDeepStrictEqual(genesFor(0, 's1'), genesFor(1, 's1'));
  for (const k of GENE_KEYS) {
    const v = a[k];
    assert.ok(typeof v === 'number' && v >= 0.15 && v <= 0.95, k + ' 越界：' + v);
  }
});

t('基因漂移留在边界内，且至少变了一维', () => {
  const p = SEED_GENES;
  const c = driftGenes(p, 'salt', 0.1);
  for (const k of GENE_KEYS) assert.ok(c[k] >= 0.05 && c[k] <= 0.95, k + ' 漂出界：' + c[k]);
  assert.notDeepStrictEqual(c, p);
  const top = dominant(c);
  assert.ok(Array.isArray(top) && top.length === 2, 'dominant 应给出前两维');
  assert.ok(GENE_KEYS.includes(top[0].key), 'dominant 没给出合法维');
  assert.ok(top[0].v >= top[1].v, 'dominant 没按数值降序');
  assert.ok(geneBlock(p, { id: 'x' }).includes('aggression=0.5'), 'geneBlock 没印数值');
  const sum = geneSummary(p);
  assert.strictEqual(sum.contract, 'atwo-genes/1');
  assert.ok(Array.isArray(sum.top) && sum.top.length === 2, 'geneSummary.top 应给出前两维');
  assert.strictEqual(geneSummary(null), null);
});

t('角度：六种，同 index 恒同，相邻两路不同（这是「每路不同眼睛」的最小要求）', () => {
  assert.strictEqual(AXES.length, 6);
  assert.strictEqual(axisFor(0).key, axisFor(6).key, '六路之后应当循环');
  for (let i = 0; i < 6; i += 1) {
    assert.notStrictEqual(axisFor(i).key, axisFor(i + 1).key, '第 ' + i + ' 路和第 ' + (i + 1) + ' 路撞了同一个角度');
  }
  const blk = axisBlock(axisFor(1), { id: 'child-2' });
  assert.ok(blk.includes('只找'), '角度块必须限定「只找某一类」，否则就是不限');
  assert.ok(blk.includes('child-2'), '角度块要带上归属，产物里才对得上');
  assert.strictEqual(axisBlock(null, { id: 'x' }), '', '空角度不该产出空壳段落');
});

t('生产判据：默认开，显式关才是空', () => {
  assert.ok(PRODUCTION_CONTEXT.includes('精确到分'));
  assert.ok(productionBlock() === PRODUCTION_CONTEXT);
  assert.ok(productionBlock(true) === PRODUCTION_CONTEXT);
  assert.strictEqual(productionBlock(false), '');
});

t('接线守卫：子会话提示词里真的拼了角度与判据（不是文件里躺着一个没人调的函数）', () => {
  const src = read('lib/fanout-run.mjs');
  assert.ok(src.includes("from './genes.mjs'"), 'fanout-run 没 import genes');
  assert.ok(src.includes('axisBlock(angle, { id })') || src.includes('axisBlock(angle'), '没拼角度块');
  assert.ok(src.includes('productionBlock(foldOpts.production)'), '没拼判据块');
  assert.ok(src.includes('const childPrompt = [childPromptBase, lensText'), '拼接点没接线');
  assert.ok(src.includes('angle: angle ? angle.key : null'), '产物里没留角度，事后无法复算「哪一只眼睛看到它」');
  const cli = read('lib/fanout-cli.mjs');
  assert.ok(cli.includes("includes('--no-angle')") && cli.includes("includes('--no-production')"), 'CLI 没有关掉它的办法');
  const spec = read('lib/cli-spec.mjs');
  assert.ok(spec.includes('--no-angle') && spec.includes('--no-production'), 'cli-spec 没登记，会被当成「不认识的参数」');
});

t('产物头里写角度：事后可读（child-1.md 第一行）', () => {
  const src = read('lib/fanout.mjs');
  assert.ok(src.includes("' · 角度 ' + c.angle"), '子会话产物没写角度');
});

console.log(pass + ' pass, ' + (process.exitCode ? 'some FAIL' : '0 fail'));
