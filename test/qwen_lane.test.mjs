import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LANE_DEFS, laneDef, laneReady, resolveLaneId, REVIEW_ORDER, AUTO_LANES, FLOOR_MS } from '../lib/lanes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const src = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('qwen 是一条真通道，不再被别名吃成 qoder', () => {
  assert.equal(resolveLaneId('qwen'), 'qwen');
  assert.equal(resolveLaneId('千问'), 'qwen');
  assert.equal(laneDef('qwen').id, 'qwen');
  assert.equal(resolveLaneId('qoder'), 'qoder', 'qoder 不能被 qwen 抢走');
});

test('qwen 的通道属性：GUI / 单窗口 / 只当父审 / 读不到本仓库', () => {
  const d = LANE_DEFS.qwen;
  assert.equal(d.kind, 'gui');
  assert.equal(d.parallel, 1);
  assert.deepEqual(d.roles, ['review']);
  assert.equal(d.canRead, false);
  assert.equal(d.cost, 'free');
  assert.equal(typeof d.ask, 'function');
});

test('qwen 进了评审顺序与自动编队，也进了地板表', () => {
  assert.ok(REVIEW_ORDER.includes('qwen'));
  assert.ok(AUTO_LANES.includes('qwen'));
  assert.ok(FLOOR_MS.qwen > 0);
  assert.ok(laneReady('qwen', 'review'), 'GUI 通道不静态探活，应判可试');
});

test('适配层源码守卫：完成判据认「任务已完成」，答案锚在提问气泡之后', () => {
  const s = src('agents/qwen.mjs');
  assert.match(s, /任务已完成/);
  assert.match(s, /div\.min-w-0\.rounded-lg/);
  assert.match(s, /startsWith\(head\(prompt\)\)/, '必须用「气泡以提问开头」做锚，不能拿最后一个气泡当答案');
  assert.match(s, /--remote-debugging-port=/, '端口没了要能带参数重启');
  assert.match(s, /renderer\/index\.html/, 'attachUrl 按 URL 子串匹配，标题不在 URL 里');
});

test('发送与判定守卫：长提示词要验发送、状态看本轮状态行、占位气泡不算答案', () => {
  const s = src('agents/qwen.mjs');
  // 1) 长提示词一次写完（分块会把页面拖死，实测 8 块 × 4000 字符导致 Runtime.evaluate 超时）
  assert.match(s, /insertTimeout/, '必须按长度给 insertText 伸缩超时');
  assert.doesNotMatch(s, /const chunk = 4000/, '不要再分块写提示词');
  // 2) 发送要验证：输入框清空才算发出
  assert.match(s, /输入框没清空，任务没发出去/);
  assert.match(s, /type: 'char'/, 'Enter 要三连（keyDown/char/keyUp），只发 keyDown 会被吞');
  // 3) 运行/完成判据取「最后一个状态 span」，不是整页正文
  assert.ok(s.includes('status: st.length ? st[st.length - 1] : ""'), '状态行必须取最后一个状态 span');
  assert.doesNotMatch(s, /bodyLen/, '不要再用整页正文长度');
  assert.match(s, /PLACEHOLDER_RE/, '占位气泡要单独判，不能当答案交卷');
  assert.match(s, /sawNewStatus/, '完成前必须看到本轮自己的状态变化，不能被上一轮的「任务已完成」骗到');
});

test('长提示词提交契约：30000 字符级提示词实测能写进输入框（回归 = 136s 级，不随单测跑）', () => {
  const s = src('agents/qwen.mjs');
  const m = s.match(/Math.max\((\d+), Math\.ceil\(prompt\.length \* (\d+)\)\)/);
  assert.ok(m, '应按长度算超时：Math.max(基线, prompt.length * 系数)');
  const base = Number(m[1]);
  const k = Number(m[2]);
  assert.ok(base >= 180000, '基线不得低于 180s：实测 30096 字符耗时 136s');
  assert.ok(k >= 5, '每字符系数至少 5ms：留出 30% 余量');
});

test('其它模块都登记了 qwen（漏一处就等于这条通道派不出去）', () => {
  assert.match(src('lib/fanout-run.mjs'), /GUI_REVIEW_LANES = new Set\(\[.*'qwen'/);
  assert.match(src('lib/grants.mjs'), /FREE_COST_LANES = new Set\(\[.*'qwen'/);
  assert.match(src('lib/canary.mjs'), /case 'qwen': return Number\(process\.env\.QWEN_PORT \|\| 9234\)/);
  assert.match(src('lib/lane-guard-live.mjs'), /qwen: async/);
  assert.match(src('lib/bootstrap.mjs'), /qwen: probe\('qwen'/);
});