// test/regress_judgeability.test.mjs —— 可判性预判本身要有闸。
//
// 它是「挑活」的先行指标：分高的先做，分低的别浪费一轮。
// 但它只是先验，不是判决 —— 真实准确率见 docs/reports（实测 3/5 命中）。
import { judgeabilityOf, formatJudgeability } from '../lib/regress.mjs';

let pass = 0;
let fail = 0;
const ok = (n, c, d) => { if (c) { pass += 1; console.log('  ✓ ' + n); } else { fail += 1; console.log('  ✗ ' + n + (d ? '　' + d : '')); } };

const patch = (file, body) => 'diff --git a/' + file + ' b/' + file + '\n--- a/' + file + '\n+++ b/' + file + '\n' + body;

console.log('[可判性] 新增导出 = 最好判');
{
  const p = patch('lib/x.mjs', '@@ -1,3 +1,8 @@\n const a = 1;\n+export function brandNew(v) {\n+  return v + 1;\n+}\n');
  const r = judgeabilityOf(p);
  ok('grade = good', r.grade === 'good', JSON.stringify(r));
  ok('分数 >= 3', r.score >= 3, String(r.score));
  ok('理由提到新增导出', /新增导出接缝/.test(r.reasons.join()), r.reasons.join());
}

console.log('[可判性] 改既有导出的签名 = 能判');
{
  const p = patch('lib/y.mjs', '@@ -10,7 +10,8 @@\n-export function diffOf(dir) {\n+export function diffOf(dir, cwd) {\n   run();\n }\n');
  const r = judgeabilityOf(p);
  ok('grade = ok 或 good', r.grade === 'ok' || r.grade === 'good', JSON.stringify(r));
}

console.log('[可判性] 只有命令行副作用 = 命令行级');
{
  const p = patch('lib/z.mjs', '@@ -5,3 +5,4 @@ function cmdGate(argv) {\n   const r = run(argv);\n+  fs.writeFileSync(logPath, text);\n   return r;\n');
  const r = judgeabilityOf(p);
  ok('grade = cli', r.grade === 'cli', JSON.stringify(r));
}

console.log('[可判性] 没碰 .mjs = 跳过');
{
  const p = 'diff --git a/docs/a.md b/docs/a.md\n--- a/docs/a.md\n+++ b/docs/a.md\n@@ -1 +1 @@\n-a\n+b\n';
  const r = judgeabilityOf(p);
  ok('grade = skip', r.grade === 'skip', JSON.stringify(r));
  ok('没有代码文件', !r.files || r.files.length === 0, JSON.stringify(r.files));
}

console.log('[可判性] 空补丁不炸');
{
  const r = judgeabilityOf('');
  ok('grade = skip', r.grade === 'skip', JSON.stringify(r));
  ok('formatJudgeability 能印', /跳过/.test(formatJudgeability(r)), formatJudgeability(r));
}


console.log('[可判性] 给 readFile 才能认出「改动落在哪个函数里」');
{
  const body = [
    '@@ -3,4 +3,5 @@',
    ' const keep = 1;',
    "-  const skip = new Set(['a']);",
    "+  const skip = new Set(['a', 'quarry']);",
    '   return skip;',
    ' }',
    '',
  ].join('\n');
  const p = patch('lib/idx.mjs', body);
  const src = "export function idx(cwd) {\n  const skip = new Set(['a']);\n  return skip;\n}\n";
  const without = judgeabilityOf(p);
  const withSrc = judgeabilityOf(p, { readFile: () => src });
  ok('没有源码时认不出（hard）', without.grade === 'hard', JSON.stringify(without));
  ok('给了源码就认出是已导出函数（ok）', withSrc.grade === 'ok', JSON.stringify(withSrc));
  ok('理由点名 idx', /idx/.test(withSrc.reasons.join()), withSrc.reasons.join());
}

console.log('[可判性] 接缝风险：能判 ≠ 现在就能写测试');
{
  const body = [
    '@@ -3,3 +3,4 @@',
    '   const blob = read();',
    '+  const j = parse(blob);',
    '+  const ok = !!j && j.result;',
    '   return ok;',
    '',
  ].join('\n');
  const p = patch('lib/buddy.mjs', body);
  const src = "export async function ask(prompt) {\n  const blob = read();\n  return blob;\n}\n";
  const r = judgeabilityOf(p, { readFile: () => src });
  ok('改动全在导出函数体内 → seamRisk 为真', r.seamRisk === true, JSON.stringify(r));
  ok('理由里点明要重构或走夹具', /接缝风险/.test(r.reasons.join()), r.reasons.join());
  ok('但分级不被它降级（仍是 ok）', r.grade === 'ok', r.grade);

  const addSrc = "export function helper(x) {\n  return x;\n}\n";
  const addBody = [
    '@@ -1,2 +1,4 @@',
    ' export function helper(x) {',
    '   return x;',
    ' }',
    '+export function seam(x) { return x + 1; }',
    '',
  ].join('\n');
  const r2 = judgeabilityOf(patch('lib/buddy.mjs', addBody), { readFile: () => addSrc });
  ok('新增导出时不标接缝风险', r2.seamRisk === false, JSON.stringify(r2));
}

console.log('');
console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
