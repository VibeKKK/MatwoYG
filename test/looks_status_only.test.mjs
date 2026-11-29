// looksStatusOnly：判「只回了过程状态」，不是判「答案很短」。
// 2026-11-29 实测（对听话的模型罚款，第 2 例）：探活问「只回两个字：收到」，通道照办回了「收到」，
// 旧判据剥完剩 2 字 < 12 就判成「只回了过程状态」，于是 workbuddy / doubao 在 spot 里永远 0% 活率，
// 而它们其实答得好好的。判据该判的是「整段都是界面过程行」，不是长度。
import assert from 'node:assert/strict';
import { looksStatusOnly } from '../lib/lanes.mjs';

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' — ' + e.message); }
}

t('短回答「收到」不算过程状态（抄了拍板 prompt 的模型不该被罚）', () => {
  assert.equal(looksStatusOnly('收到'), false);
});

t('「ok」「好」「1」这类极短回答照旧放行', () => {
  assert.equal(looksStatusOnly('ok'), false);
  assert.equal(looksStatusOnly('好'), false);
  assert.equal(looksStatusOnly('1'), false);
});

t('真·过程状态仍判死：只有状态行没有结论', () => {
  assert.equal(looksStatusOnly('正在搜索代码 EXIT'), true);
  assert.equal(looksStatusOnly('正在读取文件\n已思考 3.2s'), true);
});

t('状态行 + 一点废话（< 12 字实质）仍判死', () => {
  assert.equal(looksStatusOnly('正在搜索代码 EXIT\n已消耗 5.56\n我嘞个豆，这题有点东西'), true);
});

t('状态行 + 足够实质内容 → 判活（别把正经答案扔掉）', () => {
  const real = '正在搜索代码 EXIT\n已消耗 5.56\n结论：这张表里 value 列没有唯一约束，重复插入不会报错，需要加 UNIQUE 索引。';
  assert.equal(looksStatusOnly(real), false);
});

t('带判定词一律不当过程状态', () => {
  assert.equal(looksStatusOnly('正在处理\nPASS'), false);
  assert.equal(looksStatusOnly('正在处理\nREVISE: 这一行没人读过'), false);
});

t('空输入不算过程状态（交给 classifyChannelError 当 empty 处理）', () => {
  assert.equal(looksStatusOnly(''), false);
  assert.equal(looksStatusOnly('   \n  '), false);
});

console.log('');
console.log(pass + ' 通过 / ' + fail + ' 失败');
if (fail) process.exit(1);
