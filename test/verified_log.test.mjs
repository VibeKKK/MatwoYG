// verified-log 的判据：什么算「一次通过了外部真值的改动」，什么不算。
// 这是收益侧唯一的账。记错一条，往后所有「同样的钱换回多少真值」都是假的。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verifiedRecord, appendVerified, readVerified, summarizeVerified, recordFromPick, formatVerified } from '../lib/verified-log.mjs';

let pass = 0;
let fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass += 1; return; }
  fail += 1;
  console.log('  ✗ ' + name + (extra ? '　' + extra : ''));
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vlog-'));
const file = path.join(dir, 'verified.jsonl');

// 1) 记录基本字段
const r = verifiedRecord({ task: 'undici-timers', who: 'owta-gen3', cases: 14, at: '2026-11-23T09:30:00Z' });
ok('task 保留', r.task === 'undici-timers');
ok('who 保留', r.who === 'owta-gen3');
ok('cases 是数字', r.cases === 14);
ok('family 从 task 推出', r.family === 'undici');
ok('ext 与 family 同值（给汇总函数用）', r.ext === 'undici');
ok('at 是 ISO', r.at === '2026-11-23T09:30:00.000Z');

// 2) 不合法记录要抛，不许写个空壳进账
const mustThrow = (fn, name) => { let t = false; try { fn(); } catch { t = true; } ok(name, t); };
mustThrow(() => verifiedRecord({ who: 'x', cases: 3 }), '缺 task 抛错');
mustThrow(() => verifiedRecord({ task: 't', cases: 0 }), 'cases=0 抛错');
mustThrow(() => verifiedRecord({ task: 't', cases: -2 }), 'cases 负数抛错');
mustThrow(() => verifiedRecord({ task: 't' }), '缺 cases 抛错');

// 3) 落盘与读回，坏行跳过
appendVerified(r, file);
fs.appendFileSync(file, '这不是 JSON\n');
appendVerified(verifiedRecord({ task: 'outcome-reclaim', who: 'codebuddy', cases: 59 }), file);
const back = readVerified(file);
ok('坏行被跳过', back.length === 2, '读到 ' + back.length);
ok('读不到文件返回空数组', readVerified(path.join(dir, 'nope.jsonl')).length === 0);

// 4) 汇总按 ext 分组，不许全落进 unknown
const sum = summarizeVerified(file);
ok('总改动数', sum.total.changes === 2);
ok('总断言数', sum.total.cases === 73);
ok('分到 undici 这一族', !!sum.families.undici && sum.families.undici.cases === 14);
ok('分到 outcome 这一族', !!sum.families.outcome && sum.families.outcome.cases === 59);
ok('没有 unknown 族', !sum.families.unknown, JSON.stringify(sum.families));

// 5) 三条闸：只有「真满分 + 非参考实现」才落账
const file2 = path.join(dir, 'gate.jsonl');
ok('满分的外部候选落账',
  !!recordFromPick({ winner: { who: 'owta-gen3', mech: { ext: true }, meter: { verified: 14 } } }, { task: 'undici-timers', file: file2 }));
ok('参考实现自己不落账',
  recordFromPick({ winner: { who: 'ground-ref', mech: { ext: true }, meter: { verified: 14 } } }, { task: 't', file: file2 }) === null);
ok('没满分不落账',
  recordFromPick({ winner: { who: 'owta-gen3', mech: { ext: false }, meter: { verified: 6 } } }, { task: 't', file: file2 }) === null);
ok('没有赢家不落账', recordFromPick({}, { task: 't', file: file2 }) === null);
ok('verified=0 不落账',
  recordFromPick({ winner: { who: 'x', mech: { ext: true }, meter: { verified: 0 } } }, { task: 't', file: file2 }) === null);
ok('只有一条进了闸后的账', readVerified(file2).length === 1);

// 6) 人话
ok('空账本也说人话', formatVerified(summarizeVerified(path.join(dir, 'none.jsonl'))).includes('还没有一次'));
ok('有账时报数字', formatVerified(summarizeVerified(file)).includes('2 次改动'));

try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 删不掉算过 */ }
console.log(pass + ' 通过 / ' + fail + ' 失败');
if (fail) process.exit(1);
