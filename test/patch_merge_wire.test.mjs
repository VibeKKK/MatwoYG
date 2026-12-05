import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { mergePatchFiles } from '../lib/merge.mjs';
import { checkFlags, specOf } from '../lib/cli-spec.mjs';

let pass = 0;
let fail = 0;
const it = async (name, fn) => {
  try { await fn(); pass += 1; console.log('  ok  ' + name); }
  catch (e) { fail += 1; console.log('  FAIL ' + name + '\n       ' + e.message.split('\n').slice(0, 6).join('\n       ')); }
};

const HERE = path.resolve(import.meta.dirname, '..');
const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8' });

// 起一个只有两个文件的临时仓库，让 git apply 真的跑一遍
const mkRepo = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-patch-merge-'));
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 't@t']);
  git(dir, ['config', 'user.name', 't']);
  fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'lib', 'a.mjs'), 'one\ntwo\nthree\n');
  fs.writeFileSync(path.join(dir, 'lib', 'b.mjs'), 'alpha\nbeta\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'init']);
  return dir;
};

// 真造补丁：改文件 → git diff → 还原，补丁文本是真的（不是手写 hunk）
const mkPatch = (dir, file, from, to, outName) => {
  const abs = path.join(dir, file);
  const before = fs.readFileSync(abs, 'utf8');
  fs.writeFileSync(abs, before.replace(from, to));
  const text = git(dir, ['diff', '--', file]);
  fs.writeFileSync(abs, before);
  const p = path.join(dir, outName);
  fs.writeFileSync(p, text);
  return p;
};

await it('两份改不同文件的真补丁：合起来 → 落盘 → git apply --check 通过', () => {
  const dir = mkRepo();
  const p1 = mkPatch(dir, 'lib/a.mjs', 'two', 'TWO', 'p1.patch');
  const p2 = mkPatch(dir, 'lib/b.mjs', 'beta', 'BETA', 'p2.patch');
  const r = mergePatchFiles([{ id: 'part-1', path: p1 }, { id: 'part-2', path: p2 }], { cwd: dir, write: true, check: true });
  assert.equal(r.ok, true);
  assert.equal(r.plan.merged.files, 2);
  assert.ok(r.written, '必须落盘到 .atw/merges/');
  assert.ok(fs.existsSync(path.join(dir, r.written)), '写的路径要真的存在：' + r.written);
  assert.equal(r.check.ok, true, 'git apply --check 必须过：' + (r.check && r.check.why));
  assert.equal(r.applied, null, '没给 apply 就不许真打');
  // 合并后的补丁真能打上，且两份改动都在
  git(dir, ['apply', r.written]);
  assert.equal(fs.readFileSync(path.join(dir, 'lib/a.mjs'), 'utf8').includes('TWO'), true);
  assert.equal(fs.readFileSync(path.join(dir, 'lib/b.mjs'), 'utf8').includes('BETA'), true);
});

await it('两份改同一文件不同行段：默认判冲突、不落盘、也不给 apply', () => {
  const dir = mkRepo();
  const p1 = mkPatch(dir, 'lib/a.mjs', 'one', 'ONE', 'q1.patch');
  const p2 = mkPatch(dir, 'lib/a.mjs', 'three', 'THREE', 'q2.patch');
  const r = mergePatchFiles([{ id: 'part-1', path: p1 }, { id: 'part-2', path: p2 }], { cwd: dir, write: true, check: true, apply: true });
  assert.equal(r.ok, false);
  assert.equal(r.written, null, '不合就不许留半份补丁');
  assert.equal(r.applied, null, '不合就绝不打');
  assert.ok(r.plan.conflicts.length >= 1);
  assert.equal(fs.existsSync(path.join(dir, '.atw', 'merges')), false, '不合时不该建目录');
});

await it('补丁文件不存在：报错而不是当成空补丁合过去', () => {
  const dir = mkRepo();
  const r = mergePatchFiles([{ id: 'part-1', path: path.join(dir, 'nope.patch') }], { cwd: dir, write: true });
  assert.equal(r.ok, false);
  assert.ok(String(r.error).includes('读不到补丁'));
  assert.equal(r.written, null);
});

await it('atwo patch --merge 必须被 cli-spec 认（strict 护栏不许报不认识）', () => {
  const spec = specOf('patch');
  assert.ok(spec.switches.includes('--merge'), 'switches 里要有 --merge');
  const res = checkFlags('patch', ['要做的事', '--parts', '3', '--merge', '--apply']);
  assert.equal(res.unknown.length, 0, '不许把它当不认识：' + JSON.stringify(res.unknown));
  assert.ok(res.ok !== false);
});

await it('源码守卫：--merge 是真的接进合并层，不是只加了个开关没接线', () => {
  const src = fs.readFileSync(path.join(HERE, 'lib', 'patch-cli.mjs'), 'utf8');
  assert.ok(src.includes("from './merge.mjs'"), '要 import 合并层');
  assert.ok(src.includes('mergePatchFiles('), '要真调它');
  assert.ok(src.includes("if (x === '--merge')"), '要解析开关');
  assert.ok(src.includes('apply = false'), '合不上时要把 apply 关掉，不许照打原来那几份');
});

await it('走完整命令行后半段：--merge 合上了就只打合并那一份，而且 --apply 之后工作区真有改动', async () => {
  const { makePatchVerb } = await import('../lib/patch-cli.mjs');
  const dir = mkRepo();
  const p1 = mkPatch(dir, 'lib/a.mjs', 'two', 'TWO', 'c1.patch');
  const p2 = mkPatch(dir, 'lib/b.mjs', 'beta', 'BETA', 'c2.patch');
  const out = [];
  const origLog = console.log;
  const EXIT = { ok: 0, usage: 2, channel: 5, accept: 4 };
  const ctx = {
    EXIT, HERE: dir, RESULT: {}, die: (m, c) => { out.push('DIE:' + m); return c; },
    // 派活换掉（不花钱），后半段全是真的
    runPatch: async () => ({ ok: true, task: 'x', parts: [{ index: 1, ok: true, patchPath: p1 }, { index: 2, ok: true, patchPath: p2 }], patchPaths: [p1, p2], testCmd: null, elapsedMs: 1 }),
  };
  console.log = (...a) => out.push(a.join(' '));
  let code;
  try { code = await makePatchVerb(ctx)(['做个活', '--parts', '2', '--merge', '--apply']); }
  finally { console.log = origLog; }
  const text = out.join('\n');
  assert.equal(code, EXIT.ok, text);
  assert.ok(text.includes('合并后的补丁：'), '要打印合并后那份补丁：' + text);
  assert.ok(text.includes('✓ git apply --check 通过'), '要真跑 git apply --check：' + text);
  assert.equal(fs.readFileSync(path.join(dir, 'lib/a.mjs'), 'utf8').includes('TWO'), true, '--apply 应把合并补丁打进工作区');
  assert.equal(fs.readFileSync(path.join(dir, 'lib/b.mjs'), 'utf8').includes('BETA'), true);
  assert.equal(ctx.RESULT.data.merge.ok, true);
  assert.equal(ctx.RESULT.data.merge.files.length, 2);
  // 只打了合并后那一份，不再逐份打
  assert.equal(ctx.RESULT.data.apply.applied.length, 1, '合成了就只打一份：' + JSON.stringify(ctx.RESULT.data.apply));
  const appliedRel = String(ctx.RESULT.data.apply.applied[0]).split(String.fromCharCode(92)).join('/');
  assert.ok(appliedRel.includes('.atw/merges/'), '打的必须是合并层写的那份：' + appliedRel);
});

await it('撞车时命令行拦住 --apply：一份都不打，工作区原样', async () => {
  const { makePatchVerb } = await import('../lib/patch-cli.mjs');
  const dir = mkRepo();
  const before = fs.readFileSync(path.join(dir, 'lib/a.mjs'), 'utf8');
  const p1 = mkPatch(dir, 'lib/a.mjs', 'one', 'ONE', 'd1.patch');
  const p2 = mkPatch(dir, 'lib/a.mjs', 'three', 'THREE', 'd2.patch');
  const out = [];
  const origLog = console.log;
  const EXIT = { ok: 0, usage: 2, channel: 5, accept: 4 };
  const ctx = {
    EXIT, HERE: dir, RESULT: {}, die: (m, c) => { out.push('DIE:' + m); return c; },
    runPatch: async () => ({ ok: true, task: 'x', parts: [{ index: 1, ok: true, patchPath: p1 }, { index: 2, ok: true, patchPath: p2 }], patchPaths: [p1, p2], testCmd: null, elapsedMs: 1 }),
  };
  console.log = (...a) => out.push(a.join(' '));
  let code;
  try { code = await makePatchVerb(ctx)(['做个活', '--parts', '2', '--merge', '--apply']); }
  finally { console.log = origLog; }
  const text = out.join('\n');
  assert.equal(code, EXIT.accept, '撞车必须 exit 4（否则脚本只看退出码会当成合好了）：' + code);
  assert.ok(text.includes('这次不合'), '要说清为什么没合：' + text);
  assert.equal(ctx.RESULT.data.merge.ok, false);
  assert.equal(ctx.RESULT.data.apply, null, '撞车就不许打');
  assert.equal(fs.readFileSync(path.join(dir, 'lib/a.mjs'), 'utf8'), before, '工作区必须原样');
});

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
if (fail > 0) process.exitCode = 1;
