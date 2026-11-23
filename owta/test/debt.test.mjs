// owta/test/debt.test.mjs —— S5 债役的物理断言。
// 只测纯函数：IO 那层（readDebts/writeDebts）在真正的世界里由 killAgent 调用，测试里不碰盘。
import * as DEBT from '../lib/debt.mjs';

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass += 1; }
  else { fail += 1; console.error('✖ ' + name + (extra === undefined ? '' : '  ' + JSON.stringify(extra))); }
}
function eq(name, got, want) { ok(name, JSON.stringify(got) === JSON.stringify(want), { got, want }); }

// ① 借一笔：金额、状态、paid 起点
{
  const d = DEBT.makeDebt({ from: 'a0', to: 'a1', amount: 30, tile: 'T1', round: 3 });
  eq('makeDebt 基本字段', [d.from, d.to, d.amount, d.tile, d.round], ['a0', 'a1', 30, 'T1', 3]);
  eq('makeDebt 初始 paid=0 status=open', [d.paid, d.status], [0, 'open']);
  const bad = DEBT.makeDebt({ from: 'a0', to: 'a1', amount: -5 });
  eq('负数金额记 0（不把账翻过来）', bad.amount, 0);
  const nan = DEBT.makeDebt({ from: 'a0', to: 'a1', amount: 'x' });
  eq('非数字金额记 0', nan.amount, 0);
  ok('makeDebt 不抛异常', true);
}

// ② 追加：不改入参、脏数据丢弃
{
  const base = [];
  const one = DEBT.addDebt(base, DEBT.makeDebt({ from: 'a0', to: 'a1', amount: 10 }));
  eq('addDebt 原数组未被修改', base.length, 0);
  eq('addDebt 返回 1 条', one.length, 1);
  eq('脏数据（缺 to）被丢弃', DEBT.addDebt([], { from: 'a0', amount: 5 }).length, 0);
  eq('脏数据（amount 0）被丢弃', DEBT.addDebt([], { from: 'a0', to: 'a1', amount: 0 }).length, 0);
  eq('null 入参 → 空数组', DEBT.addDebt(null, null).length, 0);
}

// ③ 未清总额与按人筛选
{
  let list = [];
  list = DEBT.addDebt(list, DEBT.makeDebt({ from: 'a0', to: 'a1', amount: 30 }));
  list = DEBT.addDebt(list, DEBT.makeDebt({ from: 'a0', to: 'a2', amount: 20 }));
  list = DEBT.addDebt(list, DEBT.makeDebt({ from: 'b0', to: 'a1', amount: 7 }));
  eq('totalDebt 只算这个人', DEBT.totalDebt(list, 'a0'), 50);
  eq('openDebts 只返回开的', DEBT.openDebts(list, 'a0').length, 2);
  eq('谁的债都不欠 → 0', DEBT.totalDebt(list, 'zzz'), 0);
}

// ④ 部分还款 → paid 增加、status 仍 open；还完 → paid
{
  let list = [];
  list = DEBT.addDebt(list, DEBT.makeDebt({ from: 'a0', to: 'a1', amount: 30 }));
  const r1 = DEBT.repay(list, { from: 'a0', amount: 10 });
  eq('部分还款后 totalDebt', DEBT.totalDebt(r1.list, 'a0'), 20);
  eq('部分还款后仍 open', DEBT.openDebts(r1.list, 'a0').length, 1);
  eq('repay 的 remaining', r1.remaining, 0);
  const r2 = DEBT.repay(r1.list, { from: 'a0', amount: 100 });
  eq('多还的钱算剩余（不吞掉）', r2.remaining, 80);
  eq('还清后 totalDebt=0', DEBT.totalDebt(r2.list, 'a0'), 0);
  eq('还清后 openDebts 为空', DEBT.openDebts(r2.list, 'a0').length, 0);
  eq('还清那条 status=paid', r2.list[0].status, 'paid');
}

// ⑤ 多笔按先后顺序冲抵（先欠的先还）
{
  let list = [];
  list = DEBT.addDebt(list, DEBT.makeDebt({ from: 'a0', to: 'old', amount: 10 }));
  list = DEBT.addDebt(list, DEBT.makeDebt({ from: 'a0', to: 'new', amount: 10 }));
  const r = DEBT.repay(list, { from: 'a0', amount: 15 });
  eq('第一笔还清', [r.list[0].status, r.list[0].paid], ['paid', 10]);
  eq('第二笔还一半', [r.list[1].status, r.list[1].paid], ['open', 5]);
}

// ⑥ 死亡清算：地先抵债
{
  let list = [];
  list = DEBT.addDebt(list, DEBT.makeDebt({ from: 'dead', to: 'creditorA', amount: 30 }));
  list = DEBT.addDebt(list, DEBT.makeDebt({ from: 'dead', to: 'creditorB', amount: 20 }));
  const s = DEBT.settleOnDeath(list, { who: 'dead', tiles: ['T1', 'T2', 'T3'] });
  eq('两块地抵给两个债主', s.toCreditor.map((x) => [x.tile, x.to]), [['T1', 'creditorA'], ['T2', 'creditorB']]);
  eq('剩下的地给子代', s.remainder, ['T3']);
  eq('抵完的债变 paid', s.list.filter((d) => d.status === 'paid').length, 2);
  eq('settleOnDeath 不改入参', list[0].status, 'open');
  eq('死者的未清总额归零', DEBT.totalDebt(s.list, 'dead'), 0);
}

// ⑦ 死亡时无债 → 全部进 remainder（与旧行为一致）
{
  const s = DEBT.settleOnDeath([], { who: 'dead', tiles: ['T1', 'T2'] });
  eq('无债时 remainder 保留全部地', s.remainder, ['T1', 'T2']);
  eq('无债时 toCreditor 为空', s.toCreditor.length, 0);
}

// ⑧ 地不够抵：抵完为止，剩下的债仍开着
{
  let list = [];
  list = DEBT.addDebt(list, DEBT.makeDebt({ from: 'dead', to: 'c1', amount: 10 }));
  list = DEBT.addDebt(list, DEBT.makeDebt({ from: 'dead', to: 'c2', amount: 10 }));
  const s = DEBT.settleOnDeath(list, { who: 'dead', tiles: ['T1'] });
  eq('只有一块地 → 只抵一笔', s.toCreditor.length, 1);
  eq('另一笔仍开着', DEBT.openDebts(s.list, 'dead').length, 1);
  eq('没有剩地给子代', s.remainder, []);
}

// ⑨ 畸形输入全部安全返回
{
  ok('settleOnDeath(null) 不抛', (() => { try { DEBT.settleOnDeath(null, null); return true; } catch { return false; } })());
  eq('settleOnDeath(null) 结构安全', DEBT.settleOnDeath(null, null).remainder, []);
  eq('repay 非法金额 → remaining 0', DEBT.repay([], { from: 'x', amount: -1 }).remaining, 0);
  eq('totalDebt(null) = 0', DEBT.totalDebt(null, 'x'), 0);
  eq('openDebts(null) = []', DEBT.openDebts(null, 'x').length, 0);
}

// ⑩ 人类可读格式
{
  const empty = DEBT.formatDebts([]);
  ok('空账本有话说', empty.includes('没有人欠东西'), empty);
  let list = [];
  list = DEBT.addDebt(list, DEBT.makeDebt({ from: 'a0', to: 'a1', amount: 30 }));
  const line = DEBT.formatDebts(list);
  ok('有债时列出负债人', line.includes('a0') && line.includes('30'), line);
}

console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
