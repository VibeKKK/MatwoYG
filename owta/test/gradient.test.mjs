// 梯度判据的守卫（2026-11-21）。空壳分 vs 参考分，两个数判一道题值不值得烧进化预算。
import { test } from 'node:test';
import assert from 'node:assert';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const G = await import(pathToFileURL(path.join(ROOT, 'lib', 'gradient.mjs')).href);

let pass = 0;
const fails = [];
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name); }
};

// ── 1) gradient：差距大过容差 ────────────────────────────────────
{
  const g = G.judgeGradient({ stubScore: 0.2, refScore: 1 });
  ok(g.verdict === 'gradient', '0.2 vs 1 → gradient');
  ok(g.gap === 0.8, 'gap = 0.8（浮点差已舍入）');
  ok(/有梯度/.test(g.why), 'why 说明有梯度');
}

// ── 2) flat-pass：空壳都能满分，题太容易 ─────────────────────────
{
  ok(G.judgeGradient({ stubScore: 1, refScore: 1 }).verdict === 'flat-pass', '1 vs 1 → flat-pass');
  // 2026-11-21 语义修正：空壳比参考还高 = 判官坏了，不是「太容易」。可达性按「差一例就不可达」算，
  // 容差只用来判差距够不够大（ledger 实测 stub 0.951 / ref 0.982 就是这么抓出来的）。
  ok(G.judgeGradient({ stubScore: 1, refScore: 0.99 }).verdict === 'flat-fail',
    '1 vs 0.99 → flat-fail（空壳比参考还高，判官坏了）');
}

// ── 2b) unreachable：有梯度但满分永远拿不到 ───────────────────────
{
  const g = G.judgeGradient({ stubScore: 0.951, refScore: 0.982 });
  ok(g.verdict === 'unreachable', 'ledger 实测 0.951 vs 0.982 → unreachable（差一例就永远 beat 不了）');
  ok(G.formatGradient(g).includes('不可达'), 'unreachable 那条文案含「不可达」');
}

// ── 3) flat-fail：没差距，参考也拿不到满分 ───────────────────────
{
  ok(G.judgeGradient({ stubScore: 0.5, refScore: 0.5 }).verdict === 'flat-fail', '0.5 vs 0.5 → flat-fail');
  ok(G.judgeGradient({ stubScore: 0.9, refScore: 0.91, tolerance: 0.02 }).verdict === 'flat-fail',
    '0.9 vs 0.91 → flat-fail（0.01 差在容差内，但参考没到满分）');
}

// ── 4) unknown：分数不全 ─────────────────────────────────────────
{
  const g = G.judgeGradient({ stubScore: 0.2 });
  ok(g.verdict === 'unknown' && g.gap === null, '缺 refScore → unknown 且 gap 为 null');
  ok(G.judgeGradient({ stubScore: NaN, refScore: 1 }).verdict === 'unknown', 'NaN → unknown');
  ok(G.judgeGradient({ stubScore: '1', refScore: 1 }).verdict === 'unknown', '字符串分数 → unknown（不许悄悄转数字）');
  const none = G.judgeGradient();
  ok(none && none.verdict === 'unknown', '无参调用 → unknown，不崩');
}

// ── 5) 判定过程抛错也不许向外抛 ──────────────────────────────────
{
  const boom = { get stubScore() { throw new Error('分数被踩坏了'); }, refScore: 1 };
  const g = G.judgeGradient(boom);
  ok(g && g.verdict === 'unknown' && /梯度判定失败/.test(g.why), 'getter 抛错 → unknown 且原因进 why');
}

// ── 6) formatGradient：一行中文 ──────────────────────────────────
{
  const a = G.formatGradient(G.judgeGradient({ stubScore: 0.2, refScore: 1 }));
  const b = G.formatGradient(G.judgeGradient({ stubScore: 1, refScore: 1 }));
  const c = G.formatGradient(G.judgeGradient());
  ok(typeof a === 'string' && a && typeof b === 'string' && b && typeof c === 'string' && c,
    'gradient / flat-pass / unknown 三种都是非空字符串');
  ok(b.includes('退矿'), 'flat-pass 那条含「退矿」');
  ok(a.includes('gap'), 'gradient 那条带 gap 数值');
}

// ── 7) 字段名不许漂移 ────────────────────────────────────────────
{
  const keys = Object.keys(G.judgeGradient({ stubScore: 0.2, refScore: 1 })).sort();
  ok(JSON.stringify(keys) === JSON.stringify(['gap', 'verdict', 'why']),
    '返回体字段恰好是 verdict / gap / why');
}

console.log('');
if (fails.length) {
  console.log('gradient: ' + pass + ' 通过 / ' + fails.length + ' 失败');
  console.log('失败项：' + fails.join(' | '));
  process.exitCode = 1;
} else {
  console.log('gradient: ' + pass + ' 通过 / 0 失败');
}

// 接进 node --test：断言散在上面的 console 里，这里只把它折成一个可失败的用例。
test("空壳分 vs 参考分能判这道题有没有梯度", () => {
  assert.equal(fails.length, 0, '失败项：' + fails.join(' | '));
});
