// test/regress_seamhint.test.mjs —— 接缝提示（seamHintsOf）的回归闸
import { seamHintsOf, formatSeamHints } from '../lib/regress.mjs';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '　' + extra : '')); }
};

const patch = (file, lines) => 'diff --git a/' + file + ' b/' + file + '\n--- a/' + file + '\n+++ b/' + file + '\n' + (Array.isArray(lines) ? lines.join('\n') : String(lines)) + '\n';
console.log('[接缝提示] 指路指到行');

// 改动落在已导出函数体内 → 建议抽成纯函数，并给出建议名
{
  const body = [
    '@@ -10,4 +10,6 @@',
    ' export async function ask(prompt) {',
    '   const blob = read();',
    '+  const j = parse(blob);',
    '+  const text = j.result;',
    '   return text;',
    ' }',
  ].join('\n');
  const src = [
    'line1', 'line2', 'line3', 'line4', 'line5', 'line6', 'line7', 'line8', 'line9',
    'export async function ask(prompt) {',
    '  const blob = read();',
    '  return blob;',
    '}',
  ].join('\n');
  const r = seamHintsOf(patch('lib/x.mjs', body), { readFile: () => src });
  ok('返回 atwo-seam-hint/1 契约', r.contract === 'atwo-seam-hint/1', r.contract);
  ok('认出函数 ask', r.hints.length === 1 && r.hints[0].fn === 'ask', JSON.stringify(r.hints));
  ok('标为已导出', r.hints[0].exported === true, '');
  ok('建议名为 askCore', r.hints[0].suggestName === 'askCore', r.hints[0].suggestName);
  ok('行号范围覆盖新增两行', r.hints[0].from === 12 && r.hints[0].to === 13, JSON.stringify([r.hints[0].from, r.hints[0].to]));
  ok('建议里点明可以 import 断言', /import 它、喂造好的输入去断言/.test(r.hints[0].advice), r.hints[0].advice);
}

// 改动落在未导出的内部函数 → 建议先导出
{
  const body = [
    '@@ -20,3 +20,4 @@',
    ' function helper(x) {',
    '+  const y = x + 1;',
    '   return x;',
    ' }',
  ].join('\n');
  const src = ['a', 'b', 'function helper(x) {', '  return x;', '}'].join('\n');
  const r = seamHintsOf(patch('lib/y.mjs', body), { readFile: () => src });
  ok('认出未导出函数 helper', r.hints.length === 1 && r.hints[0].fn === 'helper' && r.hints[0].exported === false, JSON.stringify(r.hints));
  ok('建议里点明要先导出', /先导出/.test(r.hints[0].advice), r.hints[0].advice);
}

// 非代码文件与无源码都不炸
{
  ok('文档改动给空提示', seamHintsOf(patch('docs/x.md', ['@@ -1,2 +1,3 @@', ' a', '+b', ' c'])).hints.length === 0);
  const r = seamHintsOf(patch('lib/z.mjs', ['@@ -5,2 +5,3 @@', ' a', '+b']), {});
  ok('没有源码时仍给提示（顶层）', r.hints.length === 1 && r.hints[0].fn === '(顶层)', JSON.stringify(r.hints));
  ok('formatSeamHints 能把空提示说清楚', /没有可给/.test(formatSeamHints({ hints: [] })), '');
}


// 纯注释改动不算接缝（8f9afc49 的教训：它只在 classifyFailure 体内加了一行注释）
{
  const body = ['@@ -3,3 +3,4 @@', ' export function f(x) {', '+  // a comment', '   return x;', ' }'].join('\n');
  const src = 'export function f(x) {' + '\n' + '  return x;' + '\n' + '}';
  const r = seamHintsOf(patch('lib/c.mjs', body), { readFile: () => src });
  ok('纯注释改动不给接缝提示', r.hints.length === 0, JSON.stringify(r.hints));
}

console.log('');
console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
