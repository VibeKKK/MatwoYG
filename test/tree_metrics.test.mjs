// test/tree_metrics.test.mjs —— G4 的机器守卫：四个指标必须真的由一个命令算出来，且父审只读折叠表。
// 这个测试不 spawn 模型：它读源码守住「结构性承诺」，真数字在 docs/decisions/2026-12-07-one-judgment-tree.md。
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const src = fs.readFileSync(path.join(HERE, 'tools', 'tree.mjs'), 'utf8');

let pass = 0, fail = 0;
const t = (n, f) => { try { f(); pass++; console.log('  ✓ ' + n); } catch (e) { fail++; console.log('  ✗ ' + n + ' — ' + ((e && e.message) || e)); } };

t('父审拿到的是折叠表，不是原始产物', () => {
  assert.ok(/buildReviewPrompt\(task, briefChildren\(kids\)/.test(src), 'buildReviewPrompt 必须吃 briefChildren(kids)');
  assert.ok(!/buildReviewPrompt\(task, kids/.test(src), '不许把原始 kids 直接递给父审');
});

t('调用数是数出来的，不是估的（每次 ask 都要过 metering）', () => {
  assert.ok(/const metering = \(fn\) =>/.test(src));
  assert.ok(/metering\(resolveAsk\(lane\)\)/.test(src), '写手通道要过计量');
  assert.ok(/metering\(resolveAsk\(reviewLane\)\)/.test(src), '父审通道也要过计量');
  assert.ok(/calls \+= 1/.test(src));
});

t('四个指标都在产物里（核过率 / 树的形状 / 一次审查覆盖率 / 冲突率）', () => {
  for (const k of ['mechanical:', 'shape:', 'reviewCoverage:', 'conflict:']) {
    assert.ok(src.includes(k), '缺指标 ' + k);
  }
  assert.ok(/TREE\.json/.test(src) && /TREE\.md/.test(src), '两份产物都要落盘');
});

t('叶子必须带折叠指令，否则机械核验无从下手', () => {
  assert.ok(/foldInstruction\(/.test(src));
  assert.ok(/verifyAnswer\(HERE, text/.test(src));
});

t('决策文档留了成本对比表（纯递归 vs 整合）', () => {
  const doc = fs.readFileSync(path.join(HERE, 'docs', 'decisions', '2026-12-07-one-judgment-tree.md'), 'utf8');
  assert.ok(doc.includes('纯递归三层') && doc.includes('父审') , '要有对比行');
  assert.ok(/27 \| \*\*1\*\*/.test(doc), '整合那行必须写明 27 个子会话只下一次父审');
});

console.log('\n' + pass + ' 通过 / ' + fail + ' 失败');
if (fail) process.exit(1);
