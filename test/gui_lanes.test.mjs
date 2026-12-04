// GUI 三通道（trae / workbuddy / doubao）的回归钉。
// 2026-12-04：用户要求「GUI 全部解决」，这一轮修了三处真缺陷，每条都钉在这里，
// 免得下次改选择器/正则时又静默退化（GUI 通道坏了不会报错，只会「答得很慢 / 答一句界面词」）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanReply as wbClean, parseFooter as wbFooter } from '../agents/workbuddy.mjs';

const traeSrc = readFileSync(new URL('../agents/trae.mjs', import.meta.url), 'utf8');

test('workbuddy · 「共消耗 / 0 / 0.02 / 快速」这种双数字回执也要剥干净', () => {
  const raw = ['收到', '', '共消耗', '0', '0.02', '快速'].join('\n');
  assert.equal(wbClean(raw), '收到');
  // 档位界面词不能当模型名写进账本
  assert.deepEqual(wbFooter(raw), { units: 0, model: null });
});

test('workbuddy · 正文里出现「共消耗」但尾巴不是回执时，一个字都不许改', () => {
  const raw = ['共消耗', '0.03', '', '后面还有正文'].join('\n');
  assert.equal(wbClean(raw).includes('后面还有正文'), true);
  assert.deepEqual(wbFooter(raw), { units: null, model: null });
});

test('trae · 空面板要重连而不是重启客户端', () => {
  assert.match(traeSrc, /let blankSince = 0;/, '缺少空面板计时器');
  assert.match(traeSrc, /reattaches < 2/, '重连次数要有上限，否则空面板会变成死循环');
  assert.match(traeSrc, /\[重挂载\]/, '重连要留痕，否则线上无法判「它自己救过没有」');
});

test('trae · 失联阈值可配且默认 20 秒（原 45 秒的白等）', () => {
  assert.match(traeSrc, /ORCH_TRAE_STALE_MS \|\| 20000/, '默认值不是 20000');
  assert.match(traeSrc, /!active && Date\.now\(\) - t0 > STALE_MS/, '判据没接到 STALE_MS 上');
});

test('trae · 重启客户端要等单实例锁 + CIM 兜底 + 等面板目标', () => {
  const body = traeSrc.slice(traeSrc.indexOf('export async function restartTrae'), traeSrc.indexOf('const PICK_EDIT'));
  assert.match(body, /await sleep\(8000\)/, 'taskkill 后等待不足会把新实例立刻顶死');
  assert.match(body, /Invoke-CimMethod -ClassName Win32_Process/, '缺 CIM 兜底：spawn 起不来就再也起不来');
  assert.match(body, /waitForTarget\(port, 'Agent'/, '端口通了不等于面板建好了，attach 会空列表失败');
});
