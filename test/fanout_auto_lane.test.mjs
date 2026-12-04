// test/fanout_auto_lane.test.mjs —— 默认选路（2026-12-04）
// 断言的是「什么活派谁」这条策略，不是某次调用的输出：
// 台账里九成的活压在 codebuddy 上（9948 次调用 73.9%），而它每次要重付 7.9 秒起车费。
// 这些用例钉死三件事：改文件的活必须给能读能写的通道；其余取地板最低；读不到仓库就必须内联。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const HERE = path.resolve(import.meta.dirname, '..');
let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' — ' + (e && e.message)); }
};

const { pickWriterLane, LANE_DEFS, FLOOR_MS, laneCanRead } = await import('../lib/lanes.mjs');

console.log('fanout_auto_lane');

t('要改文件 → 落在能读能写的 CLI 通道，且不内联', () => {
  const p = pickWriterLane('把 lib/split.mjs 里的 chunk 改成按字节切');
  assert.ok(p, '应当选出通道');
  assert.ok(['codebuddy', 'qoder'].includes(p.lane), '改文件的活必须给 canRead 通道，实际 ' + p.lane);
  assert.equal(laneCanRead(p.lane), true);
  assert.equal(p.inline, false, '能读仓库就不该内联');
  assert.equal(p.policy, 'write');
});

t('审计/说明类活 → 取地板最低的通道，并要求内联', () => {
  const p = pickWriterLane('审 lib/split.mjs 与 lib/cite-check.mjs，各说一句它负责什么');
  assert.ok(p, '应当选出通道');
  assert.equal(p.policy, 'cheap');
  assert.equal(p.lane, 'deepseek', '地板最低的写手是 deepseek（361ms），实际 ' + p.lane);
  assert.equal(p.inline, true, 'deepseek 读不到仓库，必须内联源码');
});

t('写死 wantWrite 时不被关键词左右', () => {
  const p = pickWriterLane('这个模块怎么样', { wantWrite: true });
  assert.ok(['codebuddy', 'qoder'].includes(p.lane));
  assert.equal(p.policy, 'write');
});

t('选出来的通道必须在选手里且真的能当写手', () => {
  for (const task of ['审 lib/check.mjs', '修复 lib/gate.mjs 的退出码', '']) {
    const p = pickWriterLane(task);
    if (!p) continue;
    assert.ok(LANE_DEFS[p.lane], '通道必须存在于 LANE_DEFS：' + p.lane);
    assert.ok((LANE_DEFS[p.lane].roles || []).includes('writer'), p.lane + ' 没有 writer 角色');
    assert.ok(FLOOR_MS[p.lane] != null, p.lane + ' 没有地板数据，排序会是拍脑袋');
  }
});

t('不会选中 codex / ollama 这类明知起不来的通道', () => {
  const p = pickWriterLane('审 lib/check.mjs');
  assert.ok(!['codex', 'ollama'].includes(p.lane), '实际选中 ' + p.lane);
});

// ---- 源码守卫：策略要真的接进 fanout，而不是写了个没人调的函数 ----
const cli = fs.readFileSync(path.join(HERE, 'lib/fanout-cli.mjs'), 'utf8');

t('fanout-cli 真的调用了 pickWriterLane', () => {
  assert.match(cli, /pickWriterLane\(task/, '没接进 fanout 的选路 = 死代码');
});

t('选路发生在任务文本构建之后（否则拿空任务选通道）', () => {
  const iTask = cli.indexOf("let task = a.join(' ').trim();");
  const iPick = cli.indexOf('pickWriterLane(task');
  assert.ok(iTask > 0 && iPick > iTask, 'pickWriterLane 必须在 task 之后：' + iTask + ' / ' + iPick);
});

t('--no-auto 必须被抠出参数表，否则它会被 join 进任务文本', () => {
  assert.match(cli, /x !== '--no-auto'/, '--no-auto 没从 a 里抠掉');
  assert.match(cli, /const noAutoFlag = a\.includes\('--no-auto'\)/);
});

t('自动选路时内联上限必须放宽到 60000', () => {
  assert.match(cli, /inlineCap: \(fastFlag \|\| \(autoPick && autoPick\.inline\)\) \? 60000/, '内联被截断 = 拿「没看到」换速度');
});

t('内联无从内联时退到能读仓库的通道', () => {
  assert.match(cli, /fastestLane\('writer', \{ exclude: \['deepseek', 'ollama'\] \}\)/, '没点到文件时不该让 HTTP 通道硬猜');
});

const spec = fs.readFileSync(path.join(HERE, 'lib/cli-spec.mjs'), 'utf8');
t('cli-spec 认 --no-auto（否则 strict 护栏会把它当野参数）', () => {
  assert.ok(spec.includes("'--no-auto'"));
});

console.log('');
console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
