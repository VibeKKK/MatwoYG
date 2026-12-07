// test/fold.test.mjs —— 折叠器自检。全部用临时夹具，不读真仓库、不调通道。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractFolds, verifyFolds, foldOne, foldGate, toMarkdown, foldBatch, snapMapOf, FOLD_CONTRACT } from '../lib/fold.mjs';

const BT = String.fromCharCode(96);

let pass = 0;
let fail = 0;
const t = (name, fn) => { try { fn(); console.log('  ✓ ' + name); pass++; } catch (e) { console.log('  ✗ ' + name + ' —— ' + (e && e.message)); fail++; } };
const eq = (a, b, msg) => { const A = JSON.stringify(a); const B = JSON.stringify(b); if (A !== B) throw new Error((msg || '不相等') + '：' + A + ' ≠ ' + B); };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fold-'));
fs.mkdirSync(path.join(tmp, 'lib'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'lib', 'a.mjs'), ['// 第 1 行注释', 'export const A = 1;', '', 'export function b(x) {', '  return x + 1;', '}', '', 'export const C = "很长的常量";'].join('\n') + '\n');
fs.writeFileSync(path.join(tmp, 'lib', 'b.mjs'), ['export const D = 2;'].join('\n') + '\n');

console.log('extractFolds');
t('显式 file:line 形态抽出引用，claim 保留整行原文', () => {
  const r = extractFolds('看 lib/a.mjs:4 那个函数空行太多');
  eq(r.items.length, 1);
  eq(r.items[0].file, 'lib/a.mjs');
  eq(r.items[0].line, 4);
  eq(r.items[0].claim, '看 lib/a.mjs:4 那个函数空行太多');
});
t('一行多处引用各记一条', () => {
  const r = extractFolds('- lib/a.mjs:2 和 lib/a.mjs:4 都改了');
  eq(r.items.map((i) => i.line), [2, 4]);
});
t('同一位置只记一次（重复引用不虚增行数）', () => {
  const r = extractFolds('lib/a.mjs:2 又一次 lib/a.mjs:2');
  eq(r.items.length, 1);
});
t('行内指路 + 唯一路径 → 推断出文件并留痕', () => {
  const r = extractFolds('lib/a.mjs 里 第 4 行 ' + BT + 'export function b' + BT + ' 是入口');
  eq(r.items.length, 1);
  eq(r.items[0].file, 'lib/a.mjs');
  eq(r.items[0].excerpt, 'export function b');
  eq(r.items[0].fileSource, 'single-path-in-text');
});
t('行内指路 + 多个路径 → 落 unresolved，绝不猜文件', () => {
  const r = extractFolds('lib/a.mjs 和 lib/b.mjs 都在，第 4 行 ' + BT + 'export function b' + BT);
  eq(r.items.length, 0);
  eq(r.unresolved.length, 1);
  eq(r.unresolved[0].why, 'no-file');
});
t('给了 file 提示时行内指路直接用提示并标 given', () => {
  const r = extractFolds('lib/a.mjs 和 lib/b.mjs，第 2 行 ' + BT + 'export const A' + BT, { file: 'lib/a.mjs' });
  eq(r.items.length, 1);
  eq(r.items[0].fileSource, 'given');
});
t('同一未解析行只记一条（不刷噪声）', () => {
  const r = extractFolds('第 1 行 ' + BT + 'x' + BT + '、第 2 行 ' + BT + 'y' + BT + '、第 3 行 ' + BT + 'z' + BT);
  eq(r.unresolved.length, 1);
});
t('有显式 FOLD 段时只抽那段', () => {
  const text = ['ANSWER: 这段不该被抽 lib/a.mjs:2', '## FOLD', '- lib/a.mjs:4 抽这条', '## 结论', 'lib/a.mjs:8 不该抽'].join('\n');
  const r = extractFolds(text);
  eq(r.sectioned, true);
  eq(r.items.map((i) => i.line), [4]);
});
t('没有 FOLD 段时整篇抽并标 sectioned:false', () => {
  eq(extractFolds('lib/a.mjs:2 随便写').sectioned, false);
});

console.log('verifyFolds');
const one = (text, opts) => verifyFolds(tmp, extractFolds(text, opts).items);
t('引文真在那一行 → excerpt-on-line', () => {
  const v = one('第 2 行 ' + BT + 'export const A' + BT, { file: 'lib/a.mjs' });
  eq(v.rows[0].why, 'excerpt-on-line');
  eq(v.passed, 1);
});
t('引文在别处 → excerpt-elsewhere 并报真实行号', () => {
  const v = one('第 2 行 ' + BT + 'export const C' + BT, { file: 'lib/a.mjs' });
  eq(v.rows[0].ok, false);
  eq(v.rows[0].why, 'excerpt-elsewhere');
  eq(v.rows[0].at, 8);
});
t('引文全文件都没有 → excerpt-missing', () => {
  const v = one('第 2 行 ' + BT + '这句根本不存在' + BT, { file: 'lib/a.mjs' });
  eq(v.rows[0].why, 'excerpt-missing');
});
t('行号超出 → line-out-of-range 且带总行数', () => {
  const v = one('lib/a.mjs:99 越界', {});
  eq(v.rows[0].why, 'line-out-of-range');
  eq(v.rows[0].total, 8);
});
t('文件不存在 → file-missing', () => {
  eq(one('lib/nope.mjs:1 无', {}).rows[0].why, 'file-missing');
});
// 2026-12-07 第二轮修正：这条原本判「核不过」，与 assay 的锚规则打架（assay 允许「path:N」）。
// 现在判「过，但自报 position-only」—— 位置核过、内容没核过，两件事分开写，不许混成一句「核过了」。
t('只给位置不给引文 → 过，但必须自报 position-only（不许伪装成逐字核过）', () => {
  const v = one('lib/a.mjs:4 这个函数', {});
  eq(v.rows[0].why, 'position-only');
  eq(v.rows[0].ok, true);
  eq(v.passed, 1);
  eq(v.positionOnly, 1);
});
t('file:line 后面的反引号原文照样核（旧实现只认「第 N 行」，这里以前是假绿）', () => {
  const v = one('lib/a.mjs:4 ' + BT + 'export function b(x) {' + BT + ' 是入口', {});
  eq(v.rows[0].excerpt, 'export function b(x) {');
  eq(v.rows[0].ok, true);
  eq(v.rows[0].why, 'excerpt-on-line');
});
t('cite 与原文之间夹破折号也抽得出', () => {
  const v = one('lib/a.mjs:2 ' + BT + 'export const A = 1;' + BT, {});
  eq(v.rows[0].ok, true);
});
t('裸文件名自动补 lib/ 前缀', () => {
  const v = one('a.mjs:4 那个函数', {});
  eq(v.rows[0].file, 'lib/a.mjs');
});
t('快照优先：worktree 改了也不影响核验', () => {
  const snap = path.join(tmp, 'snap.mjs');
  fs.writeFileSync(snap, ['x', 'export const A = 1;'].join('\n') + '\n');
  fs.writeFileSync(path.join(tmp, 'lib', 'c.mjs'), 'export const Z = 9;\n');
  const v = verifyFolds(tmp, [{ file: 'lib/c.mjs', line: 2, excerpt: 'export const A', claim: '', mode: 'line-ref', fileSource: 'given', raw: '' }], { snapMap: { 'lib/c.mjs': snap } });
  eq(v.rows[0].ok, true);
  eq(v.rows[0].from, 'snapshot');
});

console.log('foldOne / foldGate');
t('空折叠 → NOFOLD，不是「没东西要核」', () => {
  const c = foldOne(tmp, 'child-1', '我今天心情不错，没有引用');
  eq(c.verdict, 'NOFOLD');
  eq(c.total, 0);
});
t('有一条核不过 → REVISE', () => {
  const c = foldOne(tmp, 'child-1', 'lib/a.mjs:2 ' + BT + 'export const A = 1;' + BT + '\nlib/a.mjs:99 ' + BT + '越界' + BT, {});
  eq(c.verdict, 'REVISE');
  eq(c.passed, 1);
  eq(c.failed, 1);
});
t('全过 → PASS', () => {
  eq(foldOne(tmp, 'child-1', 'lib/a.mjs:2 ' + BT + 'export const A = 1;' + BT + '\nlib/a.mjs:4 ' + BT + 'export function b(x) {' + BT, {}).verdict, 'PASS');
});
t('gate：有 NOFOLD 的子会话就不许过', () => {
  const g = foldGate([foldOne(tmp, 'c1', 'lib/a.mjs:2 x'), foldOne(tmp, 'c2', '没引用')]);
  eq(g.ok, false);
  eq(g.verdict, 'REVISE');
  eq(g.noFold, ['c2']);
});
t('gate：空 children 不算过（没儿子就没有结论）', () => {
  eq(foldGate([]).ok, false);
});
t('gate：全部核过才 ok，核过率按行算', () => {
  const g = foldGate([foldOne(tmp, 'c1', 'lib/a.mjs:2 ' + BT + 'export const A = 1;' + BT + '\nlib/a.mjs:4 ' + BT + 'export function b' + BT), foldOne(tmp, 'c2', 'lib/a.mjs:8 ' + BT + 'export const C' + BT)]);
  eq(g.ok, true);
  eq(g.total, 3);
  eq(g.passRate, 1);
});

console.log('toMarkdown / foldBatch / snapMapOf');
t('markdown 有摘要表与合计行', () => {
  const tab = { contract: FOLD_CONTRACT, taskId: 'T1', at: 'now', children: [foldOne(tmp, 'c1', 'lib/a.mjs:2 ' + BT + 'export const A = 1;' + BT)], gate: foldGate([foldOne(tmp, 'c1', 'lib/a.mjs:2 ' + BT + 'export const A = 1;' + BT)]) };
  const md = toMarkdown(tab);
  if (!md.includes('| 子会话 | 折叠行 | 核过 | 核不过 | 结论 |')) throw new Error('没有摘要表头');
  if (!md.includes('**合计**')) throw new Error('没有合计行');
  if (!md.includes('机械核过率 100.0%')) throw new Error('没有核过率');
});
t('foldBatch 读 child-*.md 并从 SNAPSHOT 取快照', () => {
  const b = path.join(tmp, '.atw', 'fanout', 'X1');
  fs.mkdirSync(b, { recursive: true });
  fs.writeFileSync(path.join(b, 'child-1.md'), '## FOLD\n- lib/a.mjs:2 好');
  fs.writeFileSync(path.join(b, 'child-2.md'), '什么都没写');
  fs.writeFileSync(path.join(b, 'SNAPSHOT.json'), JSON.stringify({ files: [{ path: 'lib/a.mjs', snap: 'snap/a.mjs' }] }));
  fs.mkdirSync(path.join(b, 'snap'), { recursive: true });
  fs.writeFileSync(path.join(b, 'snap', 'a.mjs'), '// 旧\n');
  const tab = foldBatch(tmp, b);
  eq(tab.children.length, 2);
  eq(tab.gate.ok, false);
  eq(tab.taskId, 'X1');
  eq(Object.keys(snapMapOf(b)), ['lib/a.mjs']);
  if (!tab.markdown.includes('FOLD · X1')) throw new Error('markdown 缺标题');
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log('\n' + pass + ' 通过 / ' + fail + ' 失败');
if (fail) process.exit(1);
