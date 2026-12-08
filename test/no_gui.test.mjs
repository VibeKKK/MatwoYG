// test/no_gui.test.mjs —— 没有桌面客户端时的降级路径（ATWO_NO_GUI=1）。
//
// 为什么需要它：四条 GUI 通道（trae / workbuddy / doubao / qwen）走 CDP 往聊天框打字。
// 客户端没开、没登录、或者人在另一台机器上，它们不是「慢」，是「一定等不到」——
// 而自动编队与父审换人链都会先把它们排进去，代价是一次 90 秒超时。
// 这条测试锁三件事：开关认得出、编队不排 GUI、换人链也不排 GUI。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { noGuiWanted, isGuiLane, planFormation, LANE_DEFS } from '../lib/lanes.mjs';
import { pickReviewLaneDetail } from '../lib/fanout-run.mjs';
import { buildReviewCandidates } from '../lib/review-cli.mjs';
import * as LANES from '../lib/lanes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
let pass = 0; let fail = 0;
const ok = (c, m) => { if (c) pass += 1; else { fail += 1; console.log('  ✗ ' + m); } };
const withEnv = (v, fn) => {
  const old = process.env.ATWO_NO_GUI;
  if (v === null) delete process.env.ATWO_NO_GUI; else process.env.ATWO_NO_GUI = v;
  try { return fn(); } finally { if (old === undefined) delete process.env.ATWO_NO_GUI; else process.env.ATWO_NO_GUI = old; }
};

// 1. 开关：环境变量、显式 opts、显式关闭（显式 > 环境）
{
  ok(withEnv('1', () => noGuiWanted()) === true, 'ATWO_NO_GUI=1 应开启降级');
  ok(withEnv('0', () => noGuiWanted()) === false, 'ATWO_NO_GUI=0 不该开启');
  ok(withEnv(null, () => noGuiWanted()) === false, '没设环境变量时默认不降级');
  ok(withEnv('1', () => noGuiWanted({ noGui: false })) === false, 'opts.noGui=false 要能压过环境变量');
  ok(withEnv(null, () => noGuiWanted({ noGui: true })) === true, 'opts.noGui=true 不依赖环境变量');
}

// 2. 哪些是 GUI —— 名单只能来自 LANE_DEFS.kind，不能手抄一份
{
  const gui = Object.keys(LANE_DEFS).filter((id) => LANE_DEFS[id].kind === 'gui');
  ok(gui.length >= 4, 'kind=gui 的通道至少要四条（现有 ' + gui.length + '）');
  for (const id of gui) ok(isGuiLane(id) === true, id + ' 应被认成 GUI');
  for (const id of ['deepseek', 'codebuddy', 'qoder', 'ollama', 'codex']) {
    ok(isGuiLane(id) === false, id + ' 不该被认成 GUI');
  }
  ok(isGuiLane('没这个通道') === false, '不存在的通道不能当 GUI 抛错');
}

// 3. 自动编队：降级模式下不出现 GUI 通道，父审也不许落到 GUI
{
  const plan = withEnv('1', () => planFormation(6, { ollamaAlive: false }));
  ok(plan.lanes.length > 0, '降级模式仍应编出写手（不能因为没 GUI 就一条都不派）');
  for (const l of plan.lanes) ok(!isGuiLane(l), '编队里出现 GUI 写手：' + l);
  ok(!isGuiLane(plan.reviewLane), '降级模式下父审不该选 GUI：' + plan.reviewLane);
}

// 4. 静态选父审：没有台账时，降级模式要跳过 GUI 赌注
//    这条是实测踩出来的 —— 不降级时静态选择会落到 doubao（GUI），降级后落到 CLI 通道。
{
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-nogui-'));
  const avoid = ['codebuddy', 'codex', 'qoder', 'deepseek', 'ollama'];
  const plain = pickReviewLaneDetail(cwd, { avoid });
  const degraded = withEnv('1', () => pickReviewLaneDetail(cwd, { avoid }));
  ok(!isGuiLane(degraded.lane), '降级模式静态选中的父审是 GUI：' + degraded.lane);
  ok(typeof plain.lane === 'string' && plain.lane.length > 0, '不降级时也该选得出一条（对照）');
}

// 5. 换人链（review-cli）：降级模式不排 GUI，否则等于拿等待伪装成重试
{
  const gui = Object.keys(LANE_DEFS).find((id) => LANE_DEFS[id].kind === 'gui');
  const list = withEnv('1', () => buildReviewCandidates({ lane: 'deepseek', lanes: LANES }));
  ok(list.length > 0, '换人链不能为空');
  for (const l of list) ok(!isGuiLane(l), '换人链里出现 GUI：' + l);
  const normal = withEnv(null, () => buildReviewCandidates({ lane: gui, lanes: LANES, explicit: [gui] }));
  ok(normal[0] === gui, '显式指定的通道即使降级也该尊重（explicit 优先）');
}

// 6. 源码守卫：三处调用点真的把开关接上了（改了别的文件把开关丢了要能被发现）
{
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const fr = read('lib/fanout-run.mjs');
  ok(/const killGui = noGuiWanted\(opts\);/.test(fr), 'fanout-run 的换人链没接 noGuiWanted(opts)');
  ok(/const guiOk = \(l\) => !killGui \|\| !isGuiLane\(l\);/.test(fr), 'fanout-run 缺 guiOk 过滤');
  ok(/const killGui = noGuiWanted\(\);/.test(fr), 'staticReviewPick 没接降级开关');
  const rc = read('lib/review-cli.mjs');
  ok(/isGuiLane = \(\) => false, noGuiWanted = \(\) => false/.test(rc), 'review-cli 的依赖注入缺 isGuiLane/noGuiWanted');
  ok(/!\(killGui \|\| !isGuiLane\(l\)\)|!killGui \|\| !isGuiLane\(l\)/.test(rc), 'review-cli 的 order 没有 GUI 过滤');
}

console.log((fail ? '✗ ' : '✓ ') + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
