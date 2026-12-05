import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  BUILD_CONTRACT, STAGES, planOf, newState, stageOf, markStage, allOk, resumePoint, readBuild, replayCmds,
} from '../lib/build.mjs';
import { makeBuildVerb } from '../lib/build-cli.mjs';
import { checkFlags } from '../lib/cli-spec.mjs';

let pass = 0;
let fail = 0;
const it = async (name, fn) => {
  try { await fn(); pass += 1; console.log('  ok  ' + name); }
  catch (e) { fail += 1; console.log('  FAIL ' + name + '\n       ' + e.message.split('\n').slice(0, 6).join('\n       ')); }
};

const EXIT = { ok: 0, usage: 2, precondition: 3, accept: 4, channel: 5, budget: 6, internal: 6 };
const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const stOf = (st, name) => (st.stages || []).find((s) => s.name === name) || {};

// 临时仓库：build 的每一阶段都要真的动文件/跑 git，不能拿假路径糊过去
const mkRepo = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-build-'));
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
// 造一个「只测编排、不派活」的 ctx：runPatch / runGate 全注入
const mkCtx = (dir, patchPaths, opts = {}) => {
  const calls = { patch: 0, gate: 0 };
  const ctx = {
    EXIT,
    RESULT: { data: null },
    HERE: dir,
    // 和 atwo.mjs 的 die 同语义：打印 + 返回退出码（不抛），这样 build 里的 return die(...) 就是真路径
    die: (msg, code) => code,
    runPatch: async () => { calls.patch += 1; return opts.patchResult || { ok: true, patchPaths, parts: [], elapsedMs: 1 }; },
    runGate: () => { calls.gate += 1; return opts.gateResult || { status: 0, stdout: '闸门 11 绿 0 红 · 12.3s' }; },
  };
  return { ctx, calls };
};
const quiet = async (fn) => {
  const log = console.log;
  const out = [];
  console.log = (...a) => out.push(a.join(' '));
  try { const code = await fn(); return { code, out: out.join('\n') }; }
  finally { console.log = log; }
};

await it('计划随时可复算：不给 --apply 就没有 apply，--no-merge/--no-gate 各自摘掉一段', () => {
  assert.deepEqual(planOf({}), ['patch', 'merge', 'gate']);
  assert.deepEqual(planOf({ apply: true }), ['patch', 'merge', 'apply', 'gate']);
  assert.deepEqual(planOf({ apply: true, merge: false }), ['patch', 'apply', 'gate']);
  assert.deepEqual(planOf({ gate: false, apply: true }), ['patch', 'merge', 'apply', 'patch', 'merge', 'apply'].slice(0, 3));
  assert.deepEqual(STAGES, ['patch', 'merge', 'apply', 'gate']);
});

await it('状态机：resumePoint 指第一个没过完的阶段，全过之后返回 null', () => {
  const s = newState({ task: 't', parts: 2, lane: 'codebuddy', apply: true, merge: true, gate: true });
  assert.equal(s.contract, BUILD_CONTRACT);
  assert.equal(resumePoint(s), 'patch');
  markStage(s, 'patch', 'ok', { patchPaths: [] }, null);
  assert.equal(resumePoint(s), 'merge');
  markStage(s, 'merge', 'ok', {}, null);
  markStage(s, 'apply', 'skipped', null, '没给 --apply');
  markStage(s, 'gate', 'ok', {}, null);
  assert.equal(resumePoint(s), null);
  assert.equal(allOk(s), true);
});

await it('两份改不同文件的补丁：四阶段全过 → exit 0，state.json / BUILD.md / replay.sh 都落盘', async () => {
  const dir = mkRepo();
  const p1 = mkPatch(dir, 'lib/a.mjs', 'two', 'TWO', 'a.patch');
  const p2 = mkPatch(dir, 'lib/b.mjs', 'beta', 'BETA', 'b.patch');
  const { ctx, calls } = mkCtx(dir, [p1, p2]);
  const verb = makeBuildVerb(ctx);
  const { code, out } = await quiet(() => verb(['给两个文件各改一行', '--parts', '2', '--apply']));
  assert.equal(code, EXIT.ok, '应有 exit 0，实际输出：\n' + out);
  assert.equal(calls.patch, 1);
  assert.equal(calls.gate, 1);
  const st = ctx.RESULT.data.build;
  assert.equal(st.contract, BUILD_CONTRACT);
  assert.equal(stOf(st, 'merge').status, 'ok');
  assert.equal(stOf(st, 'apply').status, 'ok');
  const bdir = path.resolve(dir, st.dir);
  assert.ok(fs.existsSync(path.join(bdir, 'state.json')));
  assert.ok(fs.existsSync(path.join(bdir, 'BUILD.md')));
  assert.ok(fs.existsSync(path.join(bdir, 'replay.sh')));
  const md = fs.readFileSync(path.join(bdir, 'BUILD.md'), 'utf8');
  assert.match(md, /## 重放/);
  assert.match(md, /没做到的部分/);
  // --apply 真打了：工作区里两个文件字节都变了
  assert.equal(fs.readFileSync(path.join(dir, 'lib/a.mjs'), 'utf8').replace(/\r\n/g, '\n'), 'one\nTWO\nthree\n');
  assert.equal(fs.readFileSync(path.join(dir, 'lib/b.mjs'), 'utf8').replace(/\r\n/g, '\n'), 'alpha\nBETA\n');
  assert.ok(replayCmds(st).length >= 2);
});

await it('撞车就停：两片改同一段 → exit 4，apply 与 gate 一次都不跑', async () => {
  const dir = mkRepo();
  const p1 = mkPatch(dir, 'lib/a.mjs', 'two', 'TWO-A', 'a1.patch');
  const p2 = mkPatch(dir, 'lib/a.mjs', 'two', 'TWO-B', 'a2.patch');
  const { ctx, calls } = mkCtx(dir, [p1, p2]);
  const verb = makeBuildVerb(ctx);
  const { code, out } = await quiet(() => verb(['同一行两种改法', '--parts', '2', '--apply']));
  assert.equal(code, EXIT.accept, '撞车应 exit 4，实际：' + code);
  assert.equal(calls.gate, 0, '撞车之后不该再去跑闸门');
  assert.equal(stOf(ctx.RESULT.data.build, 'merge').status, 'fail');
  assert.equal(stOf(ctx.RESULT.data.build, 'apply').status, 'pending');
  assert.match(out, /撞车就停/);
  // 工作区一个字节都没被合进去
  assert.equal(fs.readFileSync(path.join(dir, 'lib/a.mjs'), 'utf8').replace(/\r\n/g, '\n'), 'one\ntwo\nthree\n');
});

await it('派活没产出：停在 patch，后面的阶段保持 pending，不假装往下走', async () => {
  const dir = mkRepo();
  const { ctx, calls } = mkCtx(dir, [], { patchResult: { ok: false, error: 'no-change: 子会话一个文件都没改', parts: [], patchPaths: [], elapsedMs: 9 } });
  const verb = makeBuildVerb(ctx);
  const { code } = await quiet(() => verb(['改点东西']));
  assert.equal(code, EXIT.accept);
  assert.equal(calls.gate, 0);
  const st = ctx.RESULT.data.build;
  assert.equal(stOf(st, 'patch').status, 'fail');
  assert.match(stOf(st, 'patch').why, /no-change/);
  assert.equal(resumePoint(st), 'patch');
});

await it('闸门红：记录留着，--resume 只从 gate 接着走，不再派一次活（不重花钱）', async () => {
  const dir = mkRepo();
  const p1 = mkPatch(dir, 'lib/a.mjs', 'two', 'TWO', 'a.patch');
  const bad = mkCtx(dir, [p1], { gateResult: { status: 4, stdout: '闸门 ✗ syntax 红\n闸门 10 绿 1 红 · 9.1s' } });
  const verb = makeBuildVerb(bad.ctx);
  const { code } = await quiet(() => verb(['改一行', '--apply']));
  assert.equal(code, EXIT.accept, '闸门红应 exit 4');
  const st = bad.ctx.RESULT.data.build;
  assert.equal(stOf(st, 'gate').status, 'fail');
  assert.equal(stOf(readBuild(dir, st.dir), 'gate').status, 'fail');

  // 同一个 dir 再 resume：patch/merge/apply 都已 ok → 一次派活都不该发生
  const again = mkCtx(dir, []);
  const verb2 = makeBuildVerb(again.ctx);
  const r2 = await quiet(() => verb2(['--resume', st.dir]));
  assert.equal(again.calls.patch, 0, 'resume 不该再派活');
  assert.equal(again.calls.gate, 1);
  assert.equal(r2.code, EXIT.ok, '闸门这次绿了应 exit 0：' + r2.out);
});

await it('换不了车道就报清楚：--lane 是空壳（通道加载失败）时 exit 5，不落半份构建', async () => {
  const dir = mkRepo();
  const { ctx } = mkCtx(dir, []);
  const verb = makeBuildVerb(ctx);
  const { code } = await quiet(() => verb(['x', '--lane', 'no-such-lane']));
  assert.equal(code, EXIT.channel);
});

await it('命令行护栏认得 --apply / --no-merge / --no-gate，不报「不认识的参数」', () => {
  const r = checkFlags('build', ['要改什么', '--parts', '2', '--apply', '--no-merge', '--no-gate', '--lane', 'codebuddy']);
  assert.deepEqual(r.unknown, []);
});

await it('源码守卫：合并必须排在 apply 之前，且 lane 真的传进派活', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'lib', 'build-cli.mjs'), 'utf8');
  assert.ok(src.includes("import { mergePatchFiles"), '没接合并层');
  const iMerge = src.indexOf("markStage(state, 'merge'");
  const iApply = src.indexOf("markStage(state, 'apply'");
  assert.ok(iMerge > 0 && iApply > iMerge, '阶段次序反了：apply 跑到 merge 前面去了');
  assert.ok(/\blane,/.test(src), '派活没把 lane 传下去（授权守卫会一律按 codebuddy 判）');
});

await it('子提示词必须带上「父进程已核过授权」这一段（否则子会话按仓库规矩退回、一路 no-change）', async () => {
  const { buildWritePrompt } = await import('../lib/writeback.mjs');
  const withGrant = buildWritePrompt('做个活', 1, 1, '在授权内（codebuddy · 最多 4 路 · 今日 $5.35/$10）');
  assert.match(withGrant, /这次派活的授权/);
  assert.match(withGrant, /你现在就是 mg patch 的那一层/);
  assert.match(withGrant, /在授权内/);
  // 不给授权原话时不许凭空编一段「已授权」
  const without = buildWritePrompt('做个活', 1, 1);
  assert.doesNotMatch(without, /这次派活的授权/);
});

console.log('\n' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
