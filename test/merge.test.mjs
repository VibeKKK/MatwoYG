import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parsePatch, planMerge, renderMerge } from '../lib/merge.mjs';

let pass = 0;
let fail = 0;
const it = async (name, fn) => {
  try { await fn(); pass += 1; console.log('  ok  ' + name); }
  catch (e) { fail += 1; console.log('  FAIL ' + name + '\n       ' + e.message.split('\n').slice(0, 6).join('\n       ')); }
};

const diff = (file, hunkHeader, body) => ['diff --git a/' + file + ' b/' + file, 'index 1111111..2222222 100644', '--- a/' + file, '+++ b/' + file, hunkHeader].concat(body).join('\n');

const P_A = diff('lib/a.mjs', '@@ -10,3 +10,3 @@', [' x', '-old', '+new', ' y']);
const P_B = diff('lib/b.mjs', '@@ -5,2 +5,2 @@', [' p', '-q', '+r']);
const P_A_SAME = diff('lib/a.mjs', '@@ -10,3 +10,3 @@', [' x', '-old', '+new', ' y']);
const P_A_OVERLAP = diff('lib/a.mjs', '@@ -11,3 +11,3 @@', [' y', '-z', '+w', ' k']);
const P_A_OTHER = diff('lib/a.mjs', '@@ -80,2 +80,2 @@', [' m', '-n', '+o']);

await it('解析出每份补丁碰了哪些文件、哪些行段', () => {
  const files = parsePatch(P_A + '\n' + P_B);
  assert.equal(files.length, 2);
  assert.equal(files[0].path, 'lib/a.mjs');
  assert.deepEqual(files[0].hunks, [{ oldStart: 10, oldCount: 3, newStart: 10, newCount: 3 }]);
  assert.equal(files[1].path, 'lib/b.mjs');
});

await it('两片改不同文件：直接合，两份都在', () => {
  const plan = planMerge([{ id: 'child-1', text: P_A }, { id: 'child-2', text: P_B }]);
  assert.equal(plan.ok, true);
  assert.equal(plan.merged.files, 2);
  assert.ok(plan.merged.text.includes('lib/a.mjs'));
  assert.ok(plan.merged.text.includes('lib/b.mjs'));
  assert.equal(plan.conflicts.length, 0);
});

await it('两片改出完全一样的字节：只留一份，不算冲突', () => {
  const plan = planMerge([{ id: 'child-1', text: P_A }, { id: 'child-2', text: P_A_SAME }]);
  assert.equal(plan.ok, true);
  assert.equal(plan.files[0].identical, true);
  assert.equal(plan.files[0].mergeable, true);
  assert.equal(plan.merged.text.split('diff --git').length, 2, '只能出现一份');
});

await it('两片改到同一段行：判冲突，且这份文件不进合并结果', () => {
  const plan = planMerge([{ id: 'child-1', text: P_A }, { id: 'child-2', text: P_A_OVERLAP }]);
  assert.equal(plan.ok, false);
  assert.equal(plan.conflicts[0].kind, 'overlap');
  assert.ok(/第 10-12 行|第 11-13 行/.test(plan.conflicts[0].why), plan.conflicts[0].why);
  assert.deepEqual(plan.skipped, ['lib/a.mjs']);
  assert.equal(plan.merged.text.trim(), '', '冲突文件不能被合进来');
});

await it('两片同文件但不重叠：默认不合（要人挑），给 allowDisjoint 才合', () => {
  const parts = [{ id: 'child-1', text: P_A }, { id: 'child-2', text: P_A_OTHER }];
  const strict = planMerge(parts);
  assert.equal(strict.ok, false);
  assert.equal(strict.conflicts[0].kind, 'same-file');
  const loose = planMerge(parts, { allowDisjoint: true });
  assert.equal(loose.ok, true);
  assert.equal(loose.files[0].mergeable, true);
  assert.ok(/allowDisjoint/.test(loose.files[0].note));
});

await it('新文件与二进制行不炸，仍然按文件切段', () => {
  const p = ['diff --git a/img/x.bin b/img/x.bin', 'new file mode 100644', 'index 0000000..1111111', 'Binary files /dev/null and b/img/x.bin differ'].join('\n');
  const files = parsePatch(p);
  assert.equal(files.length, 1);
  assert.equal(files[0].binary, true);
  const plan = planMerge([{ id: 'child-1', text: p }], {});
  assert.equal(plan.ok, true);
});

await it('人读的那段话必须点名卡住的文件和理由', () => {
  const plan = planMerge([{ id: 'child-1', text: P_A }, { id: 'child-2', text: P_A_OVERLAP }]);
  const txt = renderMerge(plan);
  assert.ok(txt.includes('lib/a.mjs'), txt);
  assert.ok(txt.includes('✗'), txt);
  assert.ok(/人来挑一份/.test(txt), txt);
});

await it('真 git 仓库里：合出来的补丁 git apply --check 必须过', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-merge-'));
  const git = (args) => execFileSync('git', args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  git(['init', '-q']);
  git(['config', 'user.email', 't@t']);
  git(['config', 'user.name', 't']);
  fs.writeFileSync(path.join(dir, 'a.mjs'), 'x\nold\ny\n');
  fs.writeFileSync(path.join(dir, 'b.mjs'), 'p\nq\n');
  git(['add', '-A']); git(['commit', '-qm', 'base']);
  const mk = (file, from, to) => { fs.writeFileSync(path.join(dir, file), fs.readFileSync(path.join(dir, file), 'utf8').replace(from, to)); const d = git(['diff', '--', file]); git(['checkout', '--', file]); return d; };
  const pa = mk('a.mjs', 'old', 'newer');
  const pb = mk('b.mjs', 'q', 'rr');
  const plan = planMerge([{ id: 'child-1', text: pa }, { id: 'child-2', text: pb }]);
  assert.equal(plan.ok, true);
  fs.writeFileSync(path.join(dir, 'merged.patch'), plan.merged.text + '\n');
  const chk = execFileSync('git', ['apply', '--check', 'merged.patch'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
  assert.equal(String(chk), '');
  execFileSync('git', ['apply', 'merged.patch'], { cwd: dir });
  const rd = (f2) => fs.readFileSync(path.join(dir, f2), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(rd('a.mjs'), 'x\nnewer\ny\n');
  assert.equal(rd('b.mjs'), 'p\nrr\n');
});

await it('两片都新建同一个文件：理由说人话（不是「第 0-0 行」），kind 标成 both-new', () => {
  const newFile = (body) => ['diff --git a/lib/new.mjs b/lib/new.mjs', 'new file mode 100644', 'index 0000000..1234567', '--- /dev/null', '+++ b/lib/new.mjs', '@@ -0,0 +1,1 @@', '+' + body].join('\n');
  const plan = planMerge([{ id: 'part-1', text: newFile('export const a = 1;') }, { id: 'part-2', text: newFile('export var a = 1') }]);
  assert.equal(plan.ok, false);
  assert.equal(plan.conflicts.length, 1);
  assert.equal(plan.conflicts[0].kind, 'both-new');
  assert.match(plan.conflicts[0].why, /都新建了同一个文件/);
  assert.match(plan.conflicts[0].why, /选一份/);
  assert.doesNotMatch(plan.conflicts[0].why, /第 0-0 行/);
});

console.log(pass + ' 通过 / ' + fail + ' 失败');
if (fail) process.exitCode = 1;
