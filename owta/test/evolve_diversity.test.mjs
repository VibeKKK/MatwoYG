// 多样性的守卫（2026-11-30）。进化能不能变强，一半看判分准不准，另一半看「pop 个孩子
// 是不是真的走了不同的路」。这一组锁四件事：
//   1. 子代性情必须抖，且必须可复算（同输入同输出）—— 不许引入随机源
//   2. 性情要翻成动作，不然模型看见六个数字只会演一个人格
//   3. 每个孩子领一个不同的下手角度（角度换的是搜索空间的位置，不是语气）
//   4. 分化度是「1 - 平均文本距离」，同一份文本必须算 0
import { test } from 'node:test';
import assert from 'node:assert';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const E = await import(pathToFileURL(path.join(ROOT, 'lib', 'evolve.mjs')).href);

let pass = 0;
const fails = [];
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name); }
};

const G0 = { aggression: 0.5, caution: 0.5, curiosity: 0.5, loyalty: 0.5, greed: 0.5, patience: 0.5 };
const KEYS = ['aggression', 'caution', 'curiosity', 'loyalty', 'greed', 'patience'];

// ── 1) 性情漂移：确定性、不同孩子不同、幅度受控、不越界 ──────────
{
  const a = E.driftGenes(G0, 'g0p0', 0);
  const b = E.driftGenes(G0, 'g0p0', 0);
  const c = E.driftGenes(G0, 'g0p0', 1);
  ok(JSON.stringify(a) === JSON.stringify(b), '同一 (父代, i) 两次漂移完全相同（可复算）');
  ok(JSON.stringify(a) !== JSON.stringify(c), '同一父代的不同孩子性情不同');

  let maxD = 0;
  for (const k of KEYS) maxD = Math.max(maxD, Math.abs(a[k] - G0[k]));
  ok(maxD <= 0.1201, '单键最大偏移 ≤ 0.12（实测 ' + maxD.toFixed(3) + '）');
  ok(KEYS.every((k) => a[k] >= 0 && a[k] <= 1), '漂移后全部夹在 0..1（性情是概率）');
  ok(Object.keys(a).length === KEYS.length, '键集合不增不减');

  // 不同父代不能用同一组抖动，否则「血脉」这个说法就是空的。
  const d = E.driftGenes(G0, 'g1p7', 0);
  ok(JSON.stringify(a) !== JSON.stringify(d), '同一 i 但不同父代 → 不同漂移');

  // 贴边不越界：0 和 1 自己也是合法输入。
  const edge = E.driftGenes({ ...G0, aggression: 1, caution: 0 }, 'x', 0);
  ok(edge.aggression >= 0 && edge.aggression <= 1 && edge.caution >= 0 && edge.caution <= 1, '0/1 贴边不越界');

  ok(E.driftGenes(null, 'x', 0) === null, '没有性情就透传 null（不许编一组出来）');
}

// ── 2) 性情 → 动作 ──────────────────────────────────────────────
{
  const orders = E.geneOrders({ aggression: 0.9, caution: 0.1, curiosity: 0.2, loyalty: 0.3, greed: 0.4, patience: 0.5 });
  ok(Array.isArray(orders) && orders.length === 2, '取最高的两项，不多不少');
  ok(orders[0].key === 'aggression', '最高项排第一');
  ok(orders.every((o) => typeof o.order === 'string' && o.order.length > 8), '每条都是能执行的动作句，不是标签');

  const flat = E.geneOrders(null);
  ok(Array.isArray(flat) && flat.length === 0, '没有性情返回空数组，不抛错');
}

// ── 3) 角度表 ───────────────────────────────────────────────────
{
  ok(Array.isArray(E.ANGLES) && E.ANGLES.length >= 4, '至少四个角度（pop 默认上限 4）');
  ok(new Set(E.ANGLES).size === E.ANGLES.length, '角度互不相同');
  ok(E.ANGLES.every((a) => typeof a === 'string' && a.length > 10), '每条角度都是完整的指令');
}

// ── 4) prompt 里真的带上了这两段 ────────────────────────────────
{
  const demand = { task: '写一个函数 f(n) 返回 n', judge: { cmd: 'node j.mjs {file}', cases: 1 } };
  const p = E.buildMutatePrompt(demand, 'export function f(n){return n;}', '通过 0/1', G0, [], E.ANGLES[2]);
  ok(p.includes('## 你的性情'), 'prompt 含性情段');
  ok(p.includes('这一代你被要求这样做'), 'prompt 把性情翻成了动作');
  ok(p.includes('## 这一代你从哪下手'), 'prompt 含角度段');
  ok(p.includes(E.ANGLES[2]), '角度原文进了 prompt');

  const noAngle = E.buildMutatePrompt(demand, 'x', '', G0, []);
  ok(!noAngle.includes('## 这一代你从哪下手'), '不传角度就不写角度段（向后兼容老调用方）');
}

// ── 5) 分化度：同一份文本是 0，完全不同的两份接近 1 ──────────────
{
  ok(E.populationDiverge(['abc def ghi', 'abc def ghi']) === 0, '两份一样的文本 → 分化 0');
  const diff = E.populationDiverge(['alpha beta gamma', 'one two three']);
  ok(diff === 1, '毫无交集的文本 → 分化 1（实测 ' + diff + '）');
  ok(E.populationDiverge(['只有一份']) === null, '只有一份产物 → null，不编一个数');
  // 单字符 token 会被 tokensOf 滤掉（length > 1 才算一个词），所以这里用真的单词。
  const mid = E.populationDiverge(['alpha beta gamma delta', 'alpha beta gamma xray']);
  ok(mid > 0 && mid < 1, '部分重叠落在 0..1 之间（实测 ' + mid + '）');
}

console.log('');
if (fails.length) {
  console.log('evolve_diversity: ' + pass + ' 通过 / ' + fails.length + ' 失败');
  console.log('失败项：' + fails.join(' | '));
  process.exitCode = 1;
} else {
  console.log('evolve_diversity: ' + pass + ' 通过 / 0 失败');
}

test('进化多样性：性情会抖、动作会下、角度会分', () => {
  assert.equal(fails.length, 0, '失败项：' + fails.join(' | '));
});
