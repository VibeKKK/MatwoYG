// file-history 的判据：只断「自洽」，不断「具体数字」。
// 具体次数会随别人提交变，钉死数字等于给环境写断言 —— 这个项目以前吃过亏。
import assert from 'node:assert';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileHistory, formatHistory, HISTORY_CONTRACT } from '../lib/file-history.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass += 1; console.log('  ✓ ' + name); } else { fail += 1; console.log('  ✗ ' + name + (extra ? ' · ' + extra : '')); }
}

// 一个确实改过很多次的文件
const h = fileHistory(ROOT, 'lib/gate.mjs');

ok('合约名对得上', h.contract === HISTORY_CONTRACT);
ok('路径原样返回', h.path === 'lib/gate.mjs');
ok('改过至少一次', h.changes >= 1, 'changes=' + h.changes);
ok('authors 是非空数组', Array.isArray(h.authors) && h.authors.length >= 1);
ok('authors 没有重复', new Set(h.authors).size === h.authors.length);
ok('lastAt 是正数毫秒', Number.isFinite(h.lastAt) && h.lastAt > 0);
ok('lastAt 不超过现在', h.lastAt <= Date.now() + 60000);
ok('recent 是最多 8 条', Array.isArray(h.recent) && h.recent.length <= 8);
ok('recent 时间倒序', h.recent.every((c, i) => i === 0 || c.at <= h.recent[i - 1].at));
ok('recent 每条有 hash/at/author',
  h.recent.every((c) => typeof c.hash === 'string' && c.hash.length === 8 && typeof c.at === 'string' && typeof c.author === 'string'));

// 返工率的边界
if (h.reworkRate === null) {
  ok('只改一次时返工率是 null', h.changes <= 1, 'changes=' + h.changes);
} else {
  ok('返工率在 0..1 之间', h.reworkRate >= 0 && h.reworkRate <= 1, 'rate=' + h.reworkRate);
  ok('改过多次时返工率不是 null', h.changes > 1, 'changes=' + h.changes);
}

// 不存在的路径：不抛，给 note
const miss = fileHistory(ROOT, 'lib/__not_exist_ever__.mjs');
ok('不存在的文件 changes=0', miss.changes === 0);
ok('不存在的文件给 note', typeof miss.note === 'string' && miss.note.length > 0);
ok('不存在的文件 authors 空', Array.isArray(miss.authors) && miss.authors.length === 0);

// 人读输出
const txt = formatHistory(h);
ok('人读输出含路径', txt.includes('lib/gate.mjs'));
ok('人读输出含改动次数', /改动 \d+ 次/.test(txt));
ok('人读输出含经手人数', /经手 \d+ 人/.test(txt));
ok('不存在的人读输出说清', formatHistory(miss).includes('没有改动史') || formatHistory(miss).includes('找不到'));

// 单文件只改过一次的那种
const one = fileHistory(ROOT, 'lib/file-history.mjs');
ok('自己这个文件也能查（刚加，还没提交）',
  one.changes === 0 || one.changes >= 1, 'changes=' + one.changes);

console.log('\nfile_history: ' + pass + ' 通过 / ' + fail + ' 失败');
if (fail > 0) process.exit(1);
