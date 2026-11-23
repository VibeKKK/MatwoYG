// 经验库「命中还能当种子」的守卫（2026-11-21）。决策集中在 planBankUse 一处，evolve 只管执行。
import { test } from 'node:test';
import assert from 'node:assert';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const E = await import(pathToFileURL(path.join(ROOT, 'lib', 'expbank.mjs')).href);

let pass = 0;
const fails = [];
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name); }
};

// ── 1) 未命中 ────────────────────────────────────────────────────
{
  ok(E.planBankUse(null, 1).mode === 'miss', 'banked 为 null → miss');
  ok(E.planBankUse(undefined, 1).mode === 'miss', 'banked 为 undefined → miss');
  ok(E.planBankUse({}, 1).mode === 'miss', 'banked 缺 text → miss');
  ok(E.planBankUse({ score: 1, text: '   ' }, 1).mode === 'miss', 'text 只有空白 → miss（不许拿空文本当种子）');
}

// ── 2) done：分数达标别重做 ──────────────────────────────────────
{
  const p = E.planBankUse({ score: 1, text: '旧解', gen: 3 }, 1);
  ok(p.mode === 'done' && p.seedText === null, 'score=1, baseline=1 → done 且不带种子');
}

// ── 3) seed：分数不够但可当种子 ──────────────────────────────────
{
  const p = E.planBankUse({ score: 0.6, text: '半个旧解', gen: 2 }, 1);
  ok(p.mode === 'seed', 'score=0.6, baseline=1 → seed');
  ok(p.seedText === '半个旧解', 'seed 模式 seedText 等于库里 text');
}

// ── 4) baseline 不是有限正数 → 按 1 算 ───────────────────────────
{
  for (const b of [0, undefined, NaN, -2]) {
    ok(E.planBankUse({ score: 1, text: 'x' }, b).mode === 'done',
      'baseline=' + String(b) + ' 按 1 算：score=1 仍是 done');
  }
}

// ── 5) 库坏了不许崩 ─────────────────────────────────────────────
{
  const boom = { get score() { throw new Error('库文件被踩坏了'); }, text: 'x' };
  let p = null;
  try { p = E.planBankUse(boom, 1); } catch { p = null; }
  ok(p && p.mode === 'miss', 'getter 抛错 → 返回 miss 且不向外抛');
  ok(p && /经验库读取失败/.test(p.note), '异常进 note，不留空话');
}

// ── 6) 三种 note 都是非空字符串 ─────────────────────────────────
{
  const a = E.planBankUse(null, 1).note;
  const b = E.planBankUse({ score: 1, text: 'x' }, 1).note;
  const c = E.planBankUse({ score: 0.6, text: 'x' }, 1).note;
  ok(typeof a === 'string' && a && typeof b === 'string' && b && typeof c === 'string' && c,
    'miss / done / seed 三条 note 都是非空字符串');
}

// ── 7) 字段名不许漂移 ───────────────────────────────────────────
{
  const p = E.planBankUse({ score: 0.6, text: 'x' }, 1);
  ok('mode' in p && 'seedText' in p && 'note' in p && Object.keys(p).length === 3,
    '返回体字段恰好是 mode / seedText / note');
}

console.log('');
if (fails.length) {
  console.log('bank_reseed: ' + pass + ' 通过 / ' + fails.length + ' 失败');
  console.log('失败项：' + fails.join(' | '));
  process.exitCode = 1;
} else {
  console.log('bank_reseed: ' + pass + ' 通过 / 0 失败');
}

// 接进 node --test：断言散在上面的 console 里，这里只把它折成一个可失败的用例。
test("经验库命中后该早退还是当种子", () => {
  assert.equal(fails.length, 0, '失败项：' + fails.join(' | '));
});
