import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as LIMITS from '../lib/limits.mjs';

test('实测容量表有契约名，且每条都带来源和日期', () => {
  assert.equal(LIMITS.LIMITS_CONTRACT, 'owta-limits/1');
  for (const lane of Object.keys(LIMITS.MEASURED)) {
    const m = LIMITS.MEASURED[lane];
    assert.ok(Number(m.parallel) > 0, lane + ' 要有一个正的并发数');
    assert.ok(['measured', 'gui', 'untested'].includes(m.source), lane + ' 的来源必须是三者之一');
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(m.at), lane + ' 要有测量日期');
    assert.ok(typeof m.how === 'string' && m.how.length > 10, lane + ' 要写清怎么测的');
  }
});

test('deepseek 的 200 是压出来的，不是拍的：带吞吐和限流说明', () => {
  const d = LIMITS.MEASURED.deepseek;
  assert.equal(d.parallel, 200);
  assert.equal(d.source, 'measured');
  assert.ok(d.rps > 100, '实测吞吐要记下来');
  assert.match(d.how, /429/, '要写明限流从哪一档开始');
});

test('capacityOf：认识的通道用实测值，不认识的用兜底', () => {
  assert.equal(LIMITS.capacityOf('deepseek'), 200);
  assert.equal(LIMITS.capacityOf('不存在的通道', 7), 7);
  assert.equal(LIMITS.capacityOf('不存在的通道'), 1, '兜底至少 1，绝不返回 0 或 NaN');
});

test('parseCapacity 认 lane=n，拼错就抛（不静默吞掉）', () => {
  assert.deepEqual(LIMITS.parseCapacity('deepseek=200,qoder=16'), { deepseek: 200, qoder: 16 });
  assert.deepEqual(LIMITS.parseCapacity(''), {});
  assert.deepEqual(LIMITS.parseCapacity(null), {});
  assert.throws(() => LIMITS.parseCapacity('deepseek'), /写法看不懂/);
  assert.throws(() => LIMITS.parseCapacity('deepseek=abc'), /写法看不懂/);
  assert.throws(() => LIMITS.parseCapacity('deepseek=0'), /必须是正数/);
});

test('capacityTable：基础表不动，覆盖值优先，没写到的通道补实测值', () => {
  const base = { a: 1 };
  const t = LIMITS.capacityTable(base, { deepseek: 300 });
  assert.equal(t.a, 1, '基础表里的自定通道要保留');
  assert.equal(t.deepseek, 300, '覆盖值优先');
  assert.equal(t.qoder, LIMITS.MEASURED.qoder.parallel, '没覆盖的通道补实测值');
  assert.equal(base.deepseek, undefined, '不许改调用方传进来的对象');
});

test('formatLimits 是人能读的：带契约名、每个通道一行、覆盖时标出来', () => {
  const s = LIMITS.formatLimits({ deepseek: 300 });
  assert.match(s, /owta-limits\/1/);
  assert.match(s, /deepseek/);
  assert.match(s, /被 --capacity 覆盖/);
  assert.ok(s.split('\n').length >= Object.keys(LIMITS.MEASURED).length, '每个通道至少一行');
});