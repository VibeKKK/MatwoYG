// test/ledger_report.test.mjs —— 账本报表（m05118 ③）。
// 测四件：聚合算对；窗口真的筛；按天平均不是 undefined（上一版就是这个 bug）；
// 以及「账不可信」这件事必须显式报出来 —— 报表最危险的不是算错，是只报好数字。
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readCost, summarizeCost, formatReport } from '../tools/ledger-report.mjs';

let n = 0;
const ok = (m) => { n++; console.log('  ok ' + n + ' · ' + m); };

const row = (o) => ({
  id: 'x', taskId: 't', kind: 'fanout-child', lane: 'codebuddy', model: 'm',
  startedAt: '2026-12-01T00:00:00.000Z', endedAt: '2026-12-01T00:00:01.000Z',
  tokensIn: 100, tokensOut: 50, calls: 1, usd: 0.01, source: 'measured', ...o,
});

// 一、按通道聚合：次数 / 总耗时 / 最慢 / 均值 / 未采集计数
{
  const rows = [
    row({ lane: 'codebuddy', endedAt: '2026-12-01T00:00:01.000Z' }),            // 1000ms
    row({ lane: 'codebuddy', endedAt: '2026-12-01T00:00:03.000Z' }),            // 3000ms
    row({ lane: 'trae', tokensIn: 0, tokensOut: 0, usd: 0, source: 'unknown' }), // 未采集
  ];
  const r = summarizeCost(rows, { days: 3650, now: Date.parse('2026-12-03T00:00:00.000Z') });
  const cb = r.byLane.find((x) => x.lane === 'codebuddy');
  assert.equal(cb.calls, 2);
  assert.equal(cb.ms, 4000);
  assert.equal(cb.maxMs, 3000);
  assert.equal(cb.avgMs, 2000);
  assert.equal(cb.untracked, 0, '带 usd/token 的不算未采集');
  const trae = r.byLane.find((x) => x.lane === 'trae');
  assert.equal(trae.untracked, 1, 'usd 与 token 全 0 才算未采集');
  assert.equal(r.byLane[0].lane, 'codebuddy', '默认按调用次数排序');
  ok('按通道聚合：次数/总耗时/最慢/均值都对，未采集只算「usd 与 token 全 0」的那些');
}

// 二、窗口真的筛：窗口外的不进账
{
  const rows = [
    row({ startedAt: '2026-12-02T00:00:00.000Z', endedAt: '2026-12-02T00:00:01.000Z' }),
    row({ startedAt: '2026-11-01T00:00:00.000Z', endedAt: '2026-11-01T00:00:01.000Z' }),
  ];
  const r = summarizeCost(rows, { days: 7, now: Date.parse('2026-12-03T00:00:00.000Z') });
  assert.equal(r.rows, 1);
  assert.equal(r.rowsAll, 2, '全本行数要照实报，不能让人以为账本只有窗口里这些');
  ok('窗口过滤：rows 只算窗口内，rowsAll 报全本 —— 两个数都在，才好判断这份账代不代表全部');
}

// 三、按天平均必须有数（上一版 byDay 少了 avgMs，打印出来是 "均 undefinedms"）
{
  const rows = [
    row({ startedAt: '2026-12-01T00:00:00.000Z', endedAt: '2026-12-01T00:00:02.000Z' }),
    row({ startedAt: '2026-12-02T00:00:00.000Z', endedAt: '2026-12-02T00:00:00.500Z' }),
  ];
  const r = summarizeCost(rows, { days: 3650, now: Date.parse('2026-12-03T00:00:00.000Z') });
  assert.deepEqual(r.byDay.map((d) => d.day), ['2026-12-01', '2026-12-02'], '按天必须升序');
  for (const d of r.byDay) assert.equal(typeof d.avgMs, 'number', d.day + ' 的 avgMs 必须是数字');
  assert.equal(r.byDay[0].avgMs, 2000);
  const text = formatReport(r);
  assert.ok(!text.includes('undefined'), '报表正文里不许出现 undefined：' + text.slice(0, 200));
  ok('按天聚合自带 avgMs 且升序，报表正文里不会出现 undefined（回归上一版那个 bug）');
}

// 四、账不可信必须显式报出来
{
  const now = Date.parse('2026-12-03T00:00:00.000Z');
  const blind = summarizeCost(
    [row({ tokensIn: 0, tokensOut: 0, usd: 0 }), row({ tokensIn: 0, tokensOut: 0, usd: 0 })],
    { days: 3650, now },
  );
  assert.equal(blind.honesty.untrackedRows, 2);
  assert.ok(blind.honesty.untrackedShare > 0.5);
  assert.ok(blind.honesty.note.includes('不能证明'), '过半数未采集时必须自己说「不能证明花了多少钱」：' + blind.honesty.note);

  const zero = summarizeCost(
    [row({ endedAt: '2026-12-01T00:00:00.000Z' }), row({ endedAt: '2026-12-01T00:00:00.000Z' }), row()],
    { days: 3650, now },
  );
  assert.equal(zero.honesty.zeroDuration, 2);
  assert.ok(zero.honesty.note.includes('零') || zero.honesty.note.includes('耗时'), '零耗时过多时要点名：' + zero.honesty.note);
  const head = formatReport(zero).split(String.fromCharCode(10)).slice(0, 6).join('|');
  assert.ok(head.includes('可信度'), '可信度必须在最前面，不能埋在表尾：' + head);
  ok('可信度放在报表最前面；未采集过半时说「不能证明花了多少钱」，零耗时过多时点名平均耗时不可信');
}

// 五、读账本：坏行计数而不是抛错（一行坏了不该让整份账读不出来）
{
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-led-'));
  fs.mkdirSync(path.join(d, 'memory'), { recursive: true });
  fs.writeFileSync(path.join(d, 'memory/cost.jsonl'), JSON.stringify(row({})) + String.fromCharCode(10) + '{坏行' + String.fromCharCode(10), 'utf8');
  const led = readCost(d);
  assert.equal(led.rows.length, 1);
  assert.equal(led.bad, 1);
  const empty = readCost(fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-led2-')));
  assert.deepEqual([empty.rows.length, empty.bad], [0, 0], '没有账本时返回空表而不是抛错');
  ok('readCost 坏行记数不抛错，账本不存在时返回空表');
}

console.log('');
console.log('ledger_report: ' + n + ' 组通过');
