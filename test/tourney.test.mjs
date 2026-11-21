// 锦标赛的验收：同一任务 N 路竞争，先过验收的赢，其余作废，主仓库零改动。
// 守的是三条线：①「赢」= 真过验收（语法 + 测试），不是「先回来」
//              ②输了的路必须留下可读原因（否则事后无法解释为什么这套编队输了）
//              ③账本要能算出「哪条通道一次就过」—— 在此之前那全是印象
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  runTourney, clampArms, taskKey, readLedger, laneStats,
  formatTourney, formatLaneStats, TOURNEY_CONTRACT, MAX_ARMS,
} from '../lib/tourney.mjs';

let pass = 0;
let fail = 0;
function test(name, fn) {
  return Promise.resolve().then(fn).then(
    () => { pass++; console.log('  ✓ ' + name); },
    (e) => { fail++; console.log('  ✗ ' + name + ' → ' + (e && e.message)); },
  );
}

const NL = String.fromCharCode(10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tmpRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tourney-repo-'));
  const git = (args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  git(['init', '-q']);
  git(['config', 'user.email', 't@t']);
  git(['config', 'user.name', 't']);
  fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'lib', 'base.mjs'), 'export const a = 1;' + NL);
  git(['add', '-A']);
  git(['commit', '-qm', 'init']);
  return dir;
}

// 假写手：往 worktree 里写一个文件。delay 用来造「谁先回来」的时序，
// 因为先到先得这条规则只能在时序可控时才验得清。
const writer = (rel, content, delay = 0) => async (prompt, opts) => {
  if (delay) await sleep(delay);
  const target = path.join(opts.cwd, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
  return { ok: true, text: '写了 ' + rel };
};

console.log('atwo tourney · 锦标赛');

await test('路数钳在 1..MAX_ARMS（写活同机超过 3 路，争抢吃掉收益）', () => {
  assert.equal(MAX_ARMS, 3);
  assert.equal(clampArms(0), 1);
  assert.equal(clampArms(-5), 1);
  assert.equal(clampArms(NaN), 1);
  assert.equal(clampArms(2), 2);
  assert.equal(clampArms(9), MAX_ARMS);
  assert.equal(clampArms(2.9), 2);
});

await test('任务指纹稳定且区分得开（账本靠它认「同一件事以前跑成过没有」）', () => {
  assert.equal(taskKey('把 a 改成 2'), taskKey('把 a 改成 2'));
  assert.notEqual(taskKey('把 a 改成 2'), taskKey('把 a 改成 3'));
  assert.equal(taskKey('x').length, 12);
  assert.equal(taskKey(''), taskKey(null));
});

await test('冠军 = 第一个真过验收的，不是第一个回来的（第 1 路语法错，第 2 路对）', async () => {
  const dir = tmpRepo();
  const r = await runTourney({
    cwd: dir, task: '把 a 改成 2', arms: 2, awaitAll: true,
    armDefs: [
      { lane: 'bad', ask: writer('lib/base.mjs', 'export const a = ;' + NL) },
      { lane: 'good', ask: writer('lib/base.mjs', 'export const a = 2;' + NL) },
    ],
  });
  assert.equal(r.contract, TOURNEY_CONTRACT);
  assert.equal(r.arms, 2);
  assert.ok(r.winner, '应当有一个冠军');
  assert.equal(r.winner.arm, 2);
  assert.equal(r.winner.lane, 'good');
  assert.ok(r.winner.patchPath, '冠军必须留下 patch');
  // 输家必须留下可读原因，不是空字符串
  assert.equal(r.losers.length, 1);
  assert.equal(r.losers[0].arm, 1);
  assert.match(String(r.losers[0].reason), /syntax/i);
});

await test('先到先得：两路都对，先回来的那个赢（不比较谁更好）', async () => {
  const dir = tmpRepo();
  const r = await runTourney({
    cwd: dir, task: '把 a 改成 2', arms: 2, awaitAll: true,
    armDefs: [
      { lane: 'slow', ask: writer('lib/base.mjs', 'export const a = 2;' + NL, 260) },
      { lane: 'fast', ask: writer('lib/base.mjs', 'export const a = 3;' + NL, 0) },
    ],
  });
  assert.ok(r.winner);
  assert.equal(r.winner.arm, 2);
  assert.equal(r.winner.lane, 'fast');
  // 慢的那路后来也过了，但它不是冠军 —— 这正是「并行浪费槽位、不浪费墙钟」的形状
  const slow = r.results.find((x) => x.lane === 'slow');
  assert.ok(slow && slow.ok, '慢的那路自己也是通过的');
});

await test('主仓库零改动：所有写入都发生在各自的副本里', async () => {
  const dir = tmpRepo();
  const before = fs.readFileSync(path.join(dir, 'lib', 'base.mjs'), 'utf8');
  await runTourney({
    cwd: dir, task: '把 a 改成 2', arms: 2, awaitAll: true,
    armDefs: [
      { lane: 'a', ask: writer('lib/base.mjs', 'export const a = 2;' + NL) },
      { lane: 'b', ask: writer('lib/base.mjs', 'export const a = 3;' + NL) },
    ],
  });
  assert.equal(fs.readFileSync(path.join(dir, 'lib', 'base.mjs'), 'utf8'), before);
  // patch 只有存档，没有落地 —— 落地要人显式 git apply。
  // 只断「已跟踪文件零改动」：账本（.atw/tourney.jsonl）本来就会写进工作树，
  // 它是运行时状态，靠 .gitignore 挡（主仓库 .gitignore 已有 .atw/*.jsonl）。
  const status = spawnSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' }).stdout.trim();
  const tracked = status.split(NL).filter((l) => /^ ?M/.test(l));
  assert.equal(tracked.length, 0, '不该有已跟踪文件被改：' + tracked.join(' | '));
  assert.ok(fs.existsSync(path.join(dir, '.atw', 'tourney.jsonl')), '账本应当写下了');
});

await test('全败时 winner 为 null，且不崩（每一路的原因都要能读）', async () => {
  const dir = tmpRepo();
  const r = await runTourney({
    cwd: dir, task: '把 a 改成 2', arms: 2, awaitAll: true,
    armDefs: [
      { lane: 'x', ask: writer('lib/base.mjs', 'export const a = ;' + NL) },
      { lane: 'y', ask: async () => ({ ok: true, text: '我什么都没改' }) },
    ],
  });
  assert.equal(r.winner, null);
  assert.equal(r.losers.length, 2);
  for (const l of r.losers) assert.ok(l.reason && l.reason.length > 3, '每路都要有可读原因');
  assert.match(String(r.losers[1].reason), /no-change/);
});

await test('两路都慢时，并行墙钟明显小于串行和（省的是真的）', async () => {
  const dir = tmpRepo();
  const r = await runTourney({
    cwd: dir, task: '把 a 改成 2', arms: 2, awaitAll: true,
    armDefs: [
      { lane: 'p', ask: writer('lib/base.mjs', 'export const a = ;' + NL, 500) },
      { lane: 'q', ask: writer('lib/base.mjs', 'export const a = 2;' + NL, 500) },
    ],
  });
  assert.ok(r.winner);
  assert.ok(r.serialMs >= 900, '串行成本应约等于两路之和，实际 ' + r.serialMs);
  assert.ok(r.wallMs < r.serialMs, '并行墙钟 ' + r.wallMs + ' 应小于串行 ' + r.serialMs);
});

await test('账本逐次追加，通道脾气能算出「谁一次就过」', async () => {
  const dir = tmpRepo();
  const mk = (lane, content) => ({ lane, ask: writer('lib/base.mjs', content) });
  await runTourney({ cwd: dir, task: 't1', arms: 2, awaitAll: true, armDefs: [mk('good', 'export const a = 2;' + NL), mk('bad', 'export const a = ;' + NL)] });
  await runTourney({ cwd: dir, task: 't2', arms: 2, awaitAll: true, armDefs: [mk('good', 'export const a = 2;' + NL), mk('bad', 'export const a = ;' + NL)] });
  const rows = readLedger(dir);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].contract, TOURNEY_CONTRACT);
  assert.ok(rows[0].arms.length >= 2);
  const st = laneStats(dir);
  const good = st.find((s) => s.lane === 'good');
  const bad = st.find((s) => s.lane === 'bad');
  assert.equal(good.passRate, 1);
  assert.equal(bad.passRate, 0);
  assert.ok(good.avgMs >= 0);
  // 排序：过率高的在前
  assert.equal(st[0].lane, 'good');
});

await test('没有写入通道时直接报错，不许静默降级成单路', async () => {
  const dir = tmpRepo();
  await assert.rejects(() => runTourney({ cwd: dir, task: 'x', arms: 2 }), /没有写入通道/);
  await assert.rejects(() => runTourney({ cwd: dir, task: '', arms: 2, ask: async () => ({}) }), /缺少任务/);
});

await test('人读输出带齐四样：冠军 / 输家原因 / 代价 / 合并命令', () => {
  const fake = {
    contract: TOURNEY_CONTRACT, arms: 2, taskKey: 'abcdef123456', wallMs: 1000, serialMs: 2000, saving: 0.5, stillRunning: 0,
    winner: { arm: 2, lane: 'good', patchPath: '.atw/patches/x.patch', elapsedMs: 1000 },
    results: [
      { arm: 1, lane: 'bad', ok: false, reason: 'syntax: lib/base.mjs', elapsedMs: 1000, rejectedPath: '.atw/patches/x-rejected-1.patch' },
      { arm: 2, lane: 'good', ok: true, elapsedMs: 1000, patchPath: '.atw/patches/x.patch' },
    ],
    losers: [{ arm: 1, lane: 'bad', reason: 'syntax: lib/base.mjs', elapsedMs: 1000 }],
  };
  const s = formatTourney(fake);
  assert.match(s, /← 冠军/);
  assert.match(s, /syntax/);
  assert.match(s, /省 50%/);
  assert.match(s, /git apply/);
  const empty = formatLaneStats([]);
  assert.match(empty, /还没有锦标赛记录/);
});

console.log('');
console.log('  ' + pass + ' 通过 · ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
