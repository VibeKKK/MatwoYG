// 守「显式点名的通道必须真的被派到」这条线（2026-11-20 事故：`--agent qoder` 静默派给 workbuddy）。
//
// 事故链条：LANE_DEFS 里加了 qoder → atwo 的 --agent 认了 → 但 lib/swarm.mjs 的 routeTask 白名单
// 与 ALL_AGENTS 还是手写四条 → 名字匹配不上就掉进 auto 分支，任务被分给别的通道，
// 只在日志里留一行「分配：workbuddy×1」，不报错。同类事故已经三次（WRITER_ORDER / ALL_LANES / 这里）。
//
// 这条测试不跑模型、不开窗口，只断言「名字 ↔ 通道表」这一层对齐，
// 因为真正难查的从来不是模型答得好不好，而是它压根没被叫起来。
import assert from 'node:assert/strict';
import { AUTO_LANES, laneIds } from '../lib/lanes.mjs';
import { ALL_AGENTS, DEFAULT_SLOTS, routeTask, routeTasks } from '../lib/swarm.mjs';

let pass = 0;
const fails = [];
function ok(cond, name) {
  if (cond) { pass += 1; return; }
  fails.push(name);
}

// 1) 每个「已知通道」显式点名都必须原样返回。
//    这里刻意用 laneIds()（全部 8 条）而不是 AUTO_LANES（自动档位那 5 条）：
//    deepseek/ollama/codex 不参与自动档位，但用户完全可以 --agent deepseek 点名，
//    2026-11-20 就是因为白名单从 AUTO_LANES 派生，`--agent deepseek` 被静默改派给 workbuddy。
for (const lane of laneIds()) {
  ok(routeTask('只回两个字：收到', lane) === lane, 'routeTask 显式点名被改写：' + lane);
  ok(routeTask('帮我把这个模块重构成三段', lane) === lane, 'routeTask 长任务也被改写：' + lane);
}

// 2) ALL_AGENTS 必须与通道表一致（'all' 走的就是它）
ok(ALL_AGENTS.length === AUTO_LANES.length, 'ALL_AGENTS 数量与 AUTO_LANES 不一致');
ok(AUTO_LANES.every((l) => ALL_AGENTS.includes(l)), 'ALL_AGENTS 漏了 AUTO_LANES 里的通道');

// 3) 并发槽：表里能写的通道要有槽，否则接上了也排不上队
for (const lane of ['codebuddy', 'trae', 'workbuddy', 'qoder']) {
  ok(Number(DEFAULT_SLOTS[lane]) >= 1, '默认并发槽缺少：' + lane);
}
ok(DEFAULT_SLOTS.qoder === 3, 'qoder 默认槽应为 3（与 LANE_DEFS.parallel 对齐）');

// 4) 逗号串里只保留 AUTO_LANES 里的通道（routeTasks 按 ALL_AGENTS 过滤），
//    且完全不认识的串要退回单通道决策、绝不把陌生名字当通道带出去
ok(routeTasks('写个小函数', 'qoder,codebuddy').length === 2, '逗号串里合法通道数不对');
ok(routeTasks('写个小函数', 'qoder,no-such-lane').length === 1, '非法通道名没被过滤');
ok(routeTasks('写个小函数', 'no-such-lane')[0] !== 'no-such-lane', '非法通道名被当成了通道');
ok(routeTasks('写个小函数', 'all').length === ALL_AGENTS.length, "'all' 应展开成整张通道表");

assert.equal(fails.length, 0, '失败项：' + fails.join(' | '));
console.log(pass + ' 通过 / 0 失败');
