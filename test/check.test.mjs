// check 是一条产品面的入口 —— 它错了，用户看到的第一句话就是错的。
// 所以这里每一条都指向一个真撞过的坑，不是格式镀金。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkTarget, formatCheck, CHECK_CONTRACT, EXIT } from '../lib/check.mjs';
import { verifyFile } from '../lib/verify.mjs';

const results = [];
function test(name, fn) {
  try { fn(); results.push({ name, ok: true }); }
  catch (e) { results.push({ name, ok: false, err: String(e && e.message || e) }); }
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-check-'));
const put = (dir, rel, text) => {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
  return p;
};
const VERDICT = (counts, units) => JSON.stringify({ contract: 'atwo-verdict/1', state: 'REVISE', counts, units });

test('合法 .mjs 文件判过（exit 0）', () => {
  const d = tmp();
  const f = put(d, 'a.mjs', 'export const x = 1;' + String.fromCharCode(10));
  const r = checkTarget(d, 'a.mjs');
  assert.equal(r.contract, CHECK_CONTRACT);
  assert.equal(r.kind, 'file');
  assert.equal(r.ok, true, JSON.stringify(r.gaps));
  assert.equal(r.exit, EXIT.ok);
  assert.ok(f);
});

test('语法错的 .mjs 判红并指名哪一条没过', () => {
  const d = tmp();
  put(d, 'bad.mjs', 'export const = ;');
  const r = checkTarget(d, 'bad.mjs');
  assert.equal(r.ok, false);
  assert.equal(r.exit, EXIT.red);
  assert.ok(r.gaps.some((g) => /node --check|语法/.test(g)), JSON.stringify(r.gaps));
});

test('不存在的路径不猜结论（exit 2）', () => {
  const d = tmp();
  const r = checkTarget(d, 'nope.mjs');
  assert.equal(r.kind, 'missing');
  assert.equal(r.exit, EXIT.usage);
  assert.equal(r.ok, false);
});

test('verifyFile 接受绝对路径（path.join 会把 D:/a 拼成 D:/a/D:/a）', () => {
  const d = tmp();
  const abs = put(d, 'a.mjs', 'export const x = 1;' + String.fromCharCode(10));
  const r = verifyFile(abs, '', {});
  assert.equal(r.ok, true, JSON.stringify(r.checks));
});

test('atwo 批次目录：无 VERDICT 判 replayable（exit 4）', () => {
  const d = tmp();
  put(d, 'b/MERGED.md', '父审说挺好');
  put(d, 'b/SNAPSHOT.json', JSON.stringify({ contract: 'atwo-snapshot/1', repo: { head: 'abc1234', dirty: 0 }, files: [{ path: 'a.mjs' }] }));
  put(d, 'b/child-1.md', '一');
  put(d, 'b/child-2.md', '二');
  const r = checkTarget(d, 'b');
  assert.equal(r.kind, 'product');
  assert.equal(r.tier, 'replayable');
  assert.equal(r.judged, false);
  assert.equal(r.exit, EXIT.red);
  assert.ok(r.next.some((s) => /VERDICT/.test(s)), JSON.stringify(r.next));
});

test('SNAPSHOT 没有 head 只能算 prose-only（没钉住版本）', () => {
  const d = tmp();
  put(d, 's/MERGED.md', '父审');
  put(d, 's/SNAPSHOT.json', JSON.stringify({ contract: 'atwo-snapshot/1', files: [] }));
  put(d, 's/child-1.md', '一');
  const r = checkTarget(d, 's');
  assert.equal(r.tier, 'prose-only');
  assert.equal(r.reproducible, false);
});

test('atwo 批次目录：裁定齐全判 verifiable（exit 0）', () => {
  const d = tmp();
  put(d, 'c/MERGED.md', '父审');
  put(d, 'c/SNAPSHOT.json', JSON.stringify({ contract: 'atwo-snapshot/1', repo: { head: 'abc1234', dirty: 0 }, files: [{ path: 'a.mjs' }] }));
  put(d, 'c/child-1.md', '一');
  put(d, 'c/child-2.md', '二');
  put(d, 'c/VERDICT.json', VERDICT({ PASS: 1, REVISE: 1, unreviewed: 0 }, [{ id: 'child-1', verdict: 'PASS' }, { id: 'child-2', verdict: 'REVISE' }]));
  const r = checkTarget(d, 'c');
  assert.equal(r.tier, 'verifiable');
  assert.equal(r.ok, true);
  assert.equal(r.exit, EXIT.ok);
});

// 2026-11-25 真撞上的假红：VERDICT.json 的 counts 用大写键，按小写取全落空算成 0，
// 于是一份 2 单元的裁定被读成「自述 1 份」，对 2 份产物报出「对不上」。
test('大写 counts 键不该被算成 0 而报假矛盾', () => {
  const d = tmp();
  put(d, 'e/MERGED.md', '父审');
  put(d, 'e/child-1.md', '一');
  put(d, 'e/child-2.md', '二');
  put(d, 'e/VERDICT.json', VERDICT({ PASS: 0, REVISE: 1, unreviewed: 1 }, [{ id: 'child-1', verdict: 'REVISE' }, { id: 'child-2', verdict: 'unreviewed' }]));
  const r = checkTarget(d, 'e');
  assert.ok(!r.gaps.some((g) => /对不上/.test(g)), JSON.stringify(r.gaps));
});

test('counts 键名认不出要出声，不静默算 0', () => {
  const d = tmp();
  put(d, 'f/MERGED.md', '父审');
  put(d, 'f/child-1.md', '一');
  put(d, 'f/VERDICT.json', VERDICT({ 好: 1, 坏: 0 }, [{ id: 'child-1', verdict: 'PASS' }]));
  const r = checkTarget(d, 'f');
  assert.ok(r.gaps.some((g) => /键名/.test(g)), JSON.stringify(r.gaps));
});

test('契约不对的 VERDICT 不认（可能是别的东西冒充）', () => {
  const d = tmp();
  put(d, 'g/MERGED.md', '父审');
  put(d, 'g/child-1.md', '一');
  put(d, 'g/VERDICT.json', JSON.stringify({ contract: 'someone-else/1', counts: { PASS: 1 } }));
  const r = checkTarget(d, 'g');
  assert.equal(r.judged, false);
  assert.ok(r.gaps.some((s) => /契约/.test(s)), JSON.stringify(r.gaps));
});

test('owta 世界目录走 world 分支', () => {
  const d = tmp();
  put(d, 'w/o/ledger/history.log', '{"action":"answer"}' + String.fromCharCode(10));
  put(d, 'w/.swarm/seed.json', JSON.stringify({ seed: 7 }));
  const r = checkTarget(d, 'w');
  assert.equal(r.kind, 'world');
  assert.equal(r.engine, 'owta');
});

test('认不出的目录只说不知道（exit 3）', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'empty'));
  const r = checkTarget(d, 'empty');
  assert.equal(r.kind, 'unknown-dir');
  assert.equal(r.exit, EXIT.precondition);
  assert.ok(!r.verdict, '认不出的时候不该给结论');
});

test('formatCheck 把 kind 翻成人话（文件 / 产物 / 世界 / 认不出）', () => {
  const d = tmp();
  put(d, 'a.mjs', 'export const x = 1;' + String.fromCharCode(10));
  const t1 = formatCheck(checkTarget(d, 'a.mjs'));
  assert.ok(/^✓ 文件/.test(t1), t1);
  const t2 = formatCheck(checkTarget(d, 'nope'));
  assert.ok(/路径/.test(t2), t2);
  fs.mkdirSync(path.join(d, 'x'));
  const t3 = formatCheck(checkTarget(d, 'x'));
  assert.ok(/认不出/.test(t3), t3);
});

const bad = results.filter((r) => !r.ok);
for (const r of results) process.stdout.write((r.ok ? '  ✓ ' : '  ✗ ') + r.name + (r.ok ? '' : String.fromCharCode(10) + '      ' + r.err) + String.fromCharCode(10));
// ── 2026-11-26：入口判定与路径解析必须用同一个基准（调用者的 cwd） ──
// 真事故：从 lib/ 里跑 `../mg check gate.mjs`，入口判定用 HERE 拼 → 仓库根没有 gate.mjs
// → 判成「不是路径」→ 掉进 accept 分支 → 报 `读不到文件：ENOENT` 并显示一个仓库根的假路径。
// 这种 bug 的特征是**屏幕上的报错永远像用户输错路径**，所以只能靠测试守住。
test('checkTarget 以传入的 cwd 为基准解析相对路径（子目录里能用）', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(d, 'sub', 'a.mjs'), 'export const x = 1;\n', 'utf8');
  const r = checkTarget(path.join(d, 'sub'), 'a.mjs');
  assert.equal(r.kind, 'file', '子目录里的相对文件名必须被认成文件');
  assert.equal(r.target, path.join(d, 'sub', 'a.mjs'));
  assert.equal(r.ok, true);
});

test('checkTarget 吃 `../` 形式的相对目录', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'sub'), { recursive: true });
  fs.mkdirSync(path.join(d, 'out', 'b1'), { recursive: true });
  fs.writeFileSync(path.join(d, 'out', 'b1', 'child-1.md'), 'x', 'utf8');
  const r = checkTarget(path.join(d, 'sub'), path.join('..', 'out', 'b1'));
  assert.notEqual(r.kind, 'missing', '`../` 相对目录不该被报成不存在');
  assert.equal(r.target, path.join(d, 'out', 'b1'));
});

process.stdout.write(String.fromCharCode(10) + 'check: ' + (results.length - bad.length) + '/' + results.length + String.fromCharCode(10));
process.exit(bad.length ? 1 : 0);