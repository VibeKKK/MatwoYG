// `lib/spotcheck.mjs` 的行为断言。
//
// 这一层的价值全在「判得准不准」：把真活的通道判死，会白烧一次额度并误报告警；
// 把哑了的通道判活，就等于这次抽查白做，还给了假安心。所以每条分支都要有用例。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SPOT_PROMPT,
  shouldSpot,
  pickSpot,
  judgeSpot,
  checkRoute,
  runSpot,
  recordSpot,
  readSpots,
  summarizeSpots,
} from '../lib/spotcheck.mjs';

let pass = 0;
const fails = [];
function ok(cond, name) {
  if (cond) { pass += 1; return; }
  fails.push(name);
}

// —— 抽不抽：三个边界都要对，否则「默认 0.2」会变成「每次」或「从不」——
ok(shouldSpot(0, () => 0) === false, 'rate=0 不该抽');
ok(shouldSpot(0.2, () => 0.1) === true, 'rate=0.2 抽到 0.1 该抽');
ok(shouldSpot(0.2, () => 0.9) === false, 'rate=0.2 抽到 0.9 不该抽');
ok(shouldSpot(1, () => 0.999) === true, 'rate=1 必抽');
ok(shouldSpot(-1, () => 0) === false, '负数不该抽');

// —— 抽哪条：排除项要真排除；池子被排空时回退全量而不是崩 ——
ok(pickSpot(['a', 'b'], { exclude: ['a'], rand: () => 0 }) === 'b', '排除项没被排除');
ok(pickSpot(['a'], { exclude: ['a'], rand: () => 0 }) === 'a', '池子排空时该回退全量');
ok(pickSpot([], { rand: () => 0 }) === null, '空池该返 null');

// —— 判定：分别覆盖「没回、报错、空、占位、答非所问、超时、正常」——
ok(judgeSpot(null, 10).ok === false, 'null 该判失败');
ok(judgeSpot({ ok: false, err: '429 额度已用尽' }, 10).reason.includes('429'), '报错原因该带出来');
ok(judgeSpot({ addedText: '' }, 10).reason.includes('空文本'), '空文本该判失败');
ok(judgeSpot({ addedText: '已处理 5s' }, 10).reason.includes('占位'), '占位文案该判失败');
ok(judgeSpot({ addedText: '好的我明白了' }, 10).reason.includes('答非所问'), '不含口令该判失败');
ok(judgeSpot({ addedText: '收到' }, 10).ok === true, '正常回该判活');
ok(judgeSpot({ addedText: '收到' }, 200000, { maxMs: 1000 }).reason.includes('超时'), '超时该判失败');

// —— 路由核对：点名与实际不一致必须报出来（11-20 那个 bug 就该被这条挡住）——
ok(checkRoute('deepseek', 'deepseek').ok === true, '一致该通过');
const bad = checkRoute('deepseek', 'workbuddy');
ok(bad.ok === false && bad.reason.includes('workbuddy'), '改派该报出实际通道');

// —— runSpot：通道抛异常不能把异常抛给派活主流程 ——
const boom = await runSpot('x', async () => { throw new Error('炸了'); });
ok(boom.ok === false && boom.reason.includes('异常'), 'ask 抛异常该收成失败而不是崩');

// —— 落盘与汇总：坏行跳过、活率与中位耗时算对 ——
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spot-'));
recordSpot(dir, { lane: 'a', ok: true, ms: 100, at: '2026-11-21T00:00:00.000Z' });
recordSpot(dir, { lane: 'a', ok: false, ms: 300, at: '2026-11-21T00:01:00.000Z', reason: '超时（300s）' });
recordSpot(dir, { lane: 'b', ok: true, ms: 200, at: '2026-11-21T00:02:00.000Z' });
fs.appendFileSync(path.join(dir, 'memory', 'spotcheck.jsonl'), '{坏行\n');
const rows = readSpots(dir);
ok(rows.length === 3, '坏行该被跳过（实际 ' + rows.length + '）');
const sum = summarizeSpots(rows);
ok(sum.a.checks === 2 && sum.a.ok === 1, 'a 的抽/活数不对');
ok(String(sum.a.okRate) === '50%' || sum.a.okRate === 0.5, 'a 的活率不对：' + sum.a.okRate);
// 上中位：[100,300] 取 300。选上中位不是随手写的 —— 抽查关心的是「慢到让人怀疑」的那一头，
// 取上中位时偶尔一次特别慢会把中位抬高，下中位则会把它完全吃掉。
ok(sum.a.p50 === 300, 'a 的中位耗时该是 300（上中位）：' + sum.a.p50);
ok(sum.a.lastReason === '超时（300s）', '最近失败原因没留住');
fs.rmSync(dir, { recursive: true, force: true });

// —— 口令本身：改这个词就等于改了判据，钉一下 ——
ok(SPOT_PROMPT.includes('收到'), '口令应含「收到」');

assert.equal(fails.length, 0, '失败项：' + fails.join(' | '));
console.log(pass + ' 通过 / 0 失败');
