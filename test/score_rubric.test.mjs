// test/score_rubric.test.mjs —— H 组：把「我觉得 62 分」换成「按能核的判据算出来的分」。
// 测四件：rubric 结构合法 / 计算对 / 判不了的条目不许进分母 / 总分不可能是 100。
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scoreAll } from '../tools/score.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rub = JSON.parse(fs.readFileSync(path.join(ROOT, 'score/rubric.json'), 'utf8'));
let n = 0;
const ok = (m) => { n++; console.log('  ok ' + n + ' · ' + m); };

// 一、结构：每条判据都要有 id / weight / check.kind（白名单外的不认）
{
  // 白名单必须跟着 tools/score.mjs 的实现走：它认而这里不认 → 尺子写完就用不上。
  // 2026-11-30 补 ledger-ok（读 JSONL，只数成功的记录 —— 光看「文件存在」会认假绿）。
  const KINDS = new Set(['file', 'grep', 'ledger', 'ledger-ok', 'cmd', 'grep-dir', 'tail-has', 'git-dirty-max', 'quota-full']);
  const ids = new Set();
  for (const it of rub.items) {
    assert.ok(it.id && !ids.has(it.id), 'id 重复或缺失：' + it.id);
    ids.add(it.id);
    assert.ok(Number(it.weight) > 0, it.id + ' 权重必须 > 0');
    assert.ok(it.claim && it.claim.length >= 4, it.id + ' 要有一句能读的主张');
    assert.ok(it.check && KINDS.has(it.check.kind), it.id + ' 的 check.kind 不认识：' + (it.check && it.check.kind));
  }
  assert.ok(rub.items.length >= 15, '判据太少：' + rub.items.length);
  ok(rub.items.length + ' 条判据结构合法，kind 全在白名单内');
}

// 二、计算：权重加权，不是简单计数
{
  const r = scoreAll({
    rubric: {
      contract: 't', version: 1,
      items: [
        { id: 'a', group: 'g', weight: 3, claim: '甲', check: { kind: 'file', path: 'x' } },
        { id: 'b', group: 'g', weight: 1, claim: '乙', check: { kind: 'file', path: 'x' } },
      ],
      manual: [],
    },
    evalCheck: (c) => ({ ok: c === undefined ? false : true }),
  });
  // 两条都过 → 100
  assert.equal(r.total, 100);
  const r2 = scoreAll({
    rubric: {
      contract: 't', version: 1,
      items: [
        { id: 'a', group: 'g', weight: 3, claim: '甲', check: { kind: 'file', path: 'a' } },
        { id: 'b', group: 'g', weight: 1, claim: '乙', check: { kind: 'file', path: 'b' } },
      ],
      manual: [],
    },
    evalCheck: (c) => ({ ok: c.path === 'a' }),
  });
  assert.equal(r2.total, 75, '3/4 权重 → 75 分');
  ok('按权重算，不是数条数');
}

// 三、判不了的条目（manual）绝不许进分母
{
  const r = scoreAll({
    rubric: {
      contract: 't', version: 1,
      items: [{ id: 'a', group: 'g', weight: 4, claim: '甲', check: { kind: 'file', path: 'q' } }],
      manual: [{ id: 'm', claim: '好不好看', why: '判不了' }],
    },
    evalCheck: () => ({ ok: false }),
  });
  assert.equal(r.total, 0);
  assert.equal(r.manual.length, 1);
  assert.equal(r.manual[0].weight, 0);
  assert.equal(r.weighted.total, 4, '分母只能是可核判据的权重');
  ok('manual 条目不进总分');
}

// 四、真实 rubric 跑一遍：必须留下没过的条目（全绿说明尺子太松）
{
  const r = scoreAll({ rubric: rub });
  assert.ok(r.total < 100, '当前 24 条里必须有没过的 —— 全过就说明判据骗人。实际 ' + r.total);
  assert.ok(r.failed.length >= 1, '至少要有一条判不过：' + r.failed.length);
  assert.ok(r.groups.length >= 3, '分组要有判卷/干活/组织三侧');
  ok('真实 rubric 得分 ' + r.total + '，没过 ' + r.failed.length + ' 条（这是尺子还没被自己写松的证据）');
}

console.log('score_rubric 全部通过（' + n + ' 组）');
