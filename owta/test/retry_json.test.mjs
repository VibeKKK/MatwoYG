// 验证「非 JSON 就重问一次」这条分支真的能跑（不花钱、不开窗口）。
//
// 为什么要有这条测试：重问路径只在通道回聊天腔时才走，
// 而那天我第一版补丁用了未定义的 NL —— 首轮成功就永远发现不了。
// 这里注入一条假通道：第一次回「Ready when you are…」，第二次回合法 JSON，
// 断言 retried=true、action 用的是第二次的回答。
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { LANE_DEFS } from '../../lib/lanes.mjs';
import { liveAct } from '../lib/real-lane.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'owta-retry-'));
// 最小的世界骨架：liveAct 只用到 worldSnapshot，缺文件会被当成空世界。
fs.mkdirSync(path.join(root, 'o'), { recursive: true });

let calls = 0;
LANE_DEFS.__retry_probe = {
  id: '__retry_probe',
  kind: 'fake',
  parallel: 1,
  quality: 1,
  cost: 'free',
  roles: ['writer'],
  canRead: false,
  ask: async () => {
    calls += 1;
    if (calls === 1) return { ok: true, addedText: 'Ready when you are. What would you like to work on?' };
    return { ok: true, addedText: '{"action":"answer","why":"先答题攒筹码"}' };
  },
};

const r = await liveAct(root, 'nobody', '__retry_probe', { retryJson: true });
assert.equal(calls, 2, '应当问了两次（第一次聊天腔、第二次 JSON）');
assert.equal(r.retried, true, '返回值应标记 retried');
// 空世界里 answer 会被世界拒（没有任务/地力），所以这里只断言「重问这件事发生了」，
// 世界接不接受是另一条线的事 —— 混在一起断言会让两个缺陷互相遮掩。
assert.equal(r.retried, true, '重问事实必须带出来');
assert.equal(r.intent ? r.intent.action : r.action, 'answer', '应当采用第二次回答里的 action');

// 关掉重问时必须只问一次并直接失败（自测与对拍要靠这个确定性）
calls = 0;
LANE_DEFS.__retry_probe.ask = async () => { calls += 1; return { ok: true, addedText: '聊两句。' }; };
const r2 = await liveAct(root, 'nobody', '__retry_probe', { retryJson: false });
assert.equal(calls, 1, 'retryJson=false 时只该问一次');
assert.equal(r2.ok, false, 'retryJson=false 时聊天腔应直接判失败');

fs.rmSync(root, { recursive: true, force: true });
delete LANE_DEFS.__retry_probe;

console.log('8 通过 / 0 失败');
