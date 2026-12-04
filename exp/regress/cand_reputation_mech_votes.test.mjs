// 判官：b0d21c9 fix(reputation) 机械票不再算进通道信誉
// 行为差：tailStreak 里 REVISE 且 blockedBy 存在且不是 'parent' 时不再计入 streak。
// 反向变异（换回 parent 版）必须让「机械票不算」这条重新变红。
import { tailStreak, penalizedLanes } from '../../lib/reputation.mjs';

let fail = 0;
const ok = (name, cond, extra) => {
  if (!cond) {
    fail++;
    console.log('  FAIL ' + name + (extra === undefined ? '' : '  ' + JSON.stringify(extra)));
  } else {
    console.log('  ok   ' + name);
  }
};

const row = (verdict, blockedBy, at) => {
  const r = { lane: 'deepseek', verdict, at };
  if (blockedBy) r.blockedBy = blockedBy;
  return r;
};

// ① 两条机械闸门的 REVISE（blockedBy: pregate）→ 不该算进 streak
const mech = [row('REVISE', 'pregate', '2026-12-03T10:00:00Z'), row('REVISE', 'pregate', '2026-12-03T10:05:00Z')];
ok('机械票不算 streak', tailStreak(mech, 'deepseek') === 0, { got: tailStreak(mech, 'deepseek') });

// ② 父审的 REVISE 仍然要算
const parent = [row('REVISE', 'parent', '2026-12-03T10:00:00Z'), row('REVISE', 'parent', '2026-12-03T10:05:00Z')];
ok('父审票照常算', tailStreak(parent, 'deepseek') === 2, { got: tailStreak(parent, 'deepseek') });

// ③ 混合：父审 2 + 机械 1 → 只算 2（不被机械票放大）
const mixed = [
  row('REVISE', 'parent', '2026-12-03T10:00:00Z'),
  row('REVISE', 'parent', '2026-12-03T10:05:00Z'),
  row('REVISE', 'pregate', '2026-12-03T10:10:00Z'),
];
ok('机械票不放大父审 streak', tailStreak(mixed, 'deepseek') === 2, { got: tailStreak(mixed, 'deepseek') });

// ④ 没有 blockedBy 的旧记录照原样算（不许因为字段缺失就免罚）
const fresh = new Date(Date.now() - 3600 * 1000).toISOString();
const legacy = [row('REVISE', null, fresh)];
ok('旧记录缺 blockedBy 仍计', tailStreak(legacy, 'deepseek') === 1, { got: tailStreak(legacy, 'deepseek') });

// ⑤ PASS 仍然终止 streak
const withPass = [row('REVISE', 'parent', '2026-12-03T10:00:00Z'), row('PASS', null, '2026-12-03T10:05:00Z')];
ok('PASS 截断 streak', tailStreak(withPass, 'deepseek') === 0, { got: tailStreak(withPass, 'deepseek') });

// ⑥ 全机械票时不该进削路名单
ok('机械票不导致削路', [...penalizedLanes(mech, 2)].length === 0, { got: [...penalizedLanes(mech, 2)] });

if (fail) {
  console.log('  ' + String(fail) + ' 条断言失败');
  process.exit(1);
}
console.log('  全部断言通过');
