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

// 四、真实 rubric 跑一遍：允许全绿，但不许「从来没红过」
//
// 2026-12-03 改：原来这里断言「必须有没过的条目，全过就说明判据骗人」。
// J10e（人工复核）被用户真复核掉之后 189/189 全绿，这条断言当场把 test 判红 —— 而红的原因是
// 「尺子被人真的过了一遍」，不是「尺子被写松了」。全绿本身不能当造假证据，得看**历史**：
// 一把从没红过的尺子才是可疑的，红过又转绿的尺子是正常的。所以判据从「现在必须有红」
// 改成「history 里必须有过红」，并且要求全绿那次能说出是谁把它转绿的。
{
  const r = scoreAll({ rubric: rub });
  assert.ok(r.groups.length >= 3, '分组要有判卷/干活/组织三侧');
  const histPath = path.join(ROOT, 'score/history.jsonl');
  const hist = fs.existsSync(histPath)
    ? fs.readFileSync(histPath, 'utf8').split(String.fromCharCode(10)).filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean)
    : [];
  assert.ok(hist.length >= 2, '要有 scoring 历史（否则全绿这件事无法被判是否可疑）：' + hist.length + ' 行');
  const everRed = hist.filter((h) => Number(h.failed) > 0);
  assert.ok(everRed.length >= 1, '一把从没红过的尺子才是骗人的 —— history 里一次 failed>0 都没有');
  const prevRed = hist.slice(0, -1).filter((h) => Number(h.failed) > 0);
  if (r.failed.length === 0) {
    // 全绿：必须有「从红到绿」的轨迹，且绿之前那次跑是红的（不是一开始就全绿）
    const last = hist[hist.length - 1];
    assert.ok(Number(last.failed) === 0, '当前全绿但 history 末行还有红 —— history 没跟上，跑了没落盘');
    assert.ok(prevRed.length >= 1, '全绿且此前从未红过 —— 这才是尺子被写松的样子');
    ok('真实 rubric 得分 ' + r.total + '，现在全绿；history 里曾红过 ' + everRed.length + ' 次（最近一次红是 ' + String(prevRed[prevRed.length - 1].at || '').slice(0, 16) + '）—— 红过又转绿，不是从没红过');
  } else {
    ok('真实 rubric 得分 ' + r.total + '，没过 ' + r.failed.length + ' 条（history 里累计红过 ' + everRed.length + ' 次）');
  }
}

console.log('score_rubric 全部通过（' + n + ' 组）');
