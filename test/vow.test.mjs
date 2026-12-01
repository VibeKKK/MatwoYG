// test/vow.test.mjs —— 许愿机只做一件事：把一句人话翻成可判条目，判不了就明说。
//
// 为什么必须有行为测试（原来 0 条，只在 contract_freeze 里被提到名字）：
// 拿它实跑一句最可数的愿望 —— 「把仓库地图的字符预算从 3000 提到 4000，并保证截断时仍写明
// 还有几个没进地图」—— 返回的是 items: [] 和「没有认出任何可数的约束」。
// 一个识别器全绿只证明文件存在，证明不了它认得出真话。所以这里钉三件事：
//   1) 那句话必须被认出两类（数值门槛 + 可数披露）
//   2) 认不出的必须如实说，且把「只吃哪几种句式」写出来
//   3) 每条都是 needsJudge、judged:false —— VOW 不许给自己的判官打分
import { parseWish, formatWish, VOW_SHAPES, VOW_CONTRACT } from '../lib/vow.mjs';

let pass = 0;
let fail = 0;
const ok = (c, m) => { if (c) pass += 1; else { fail += 1; console.log('  ✗ ' + m); } };

// 1) 真实那句话（就是当初判不出来的那句）
{
  const r = parseWish('把仓库地图的字符预算从 3000 提到 4000，并保证截断时仍写明还有几个没进地图');
  const rules = r.items.map((x) => x.rule);
  ok(r.ok === true, '有内容就该 ok');
  ok(r.contract === VOW_CONTRACT, '要带契约名 ' + VOW_CONTRACT);
  ok(rules.includes('number'), '「从 3000 提到 4000」必须认出数值门槛，实得 ' + JSON.stringify(rules));
  ok(rules.includes('disclose'), '「写明还有几个没进」必须认出可数披露，实得 ' + JSON.stringify(rules));
  ok(r.unjudgeable.length === 0, '这句没有不可判的部分，实得 ' + JSON.stringify(r.unjudgeable));
}

// 2) 认不出时不许硬编
{
  const r = parseWish('让它读起来更舒服一点');
  ok(r.items.length === 0, '认不出就必须是 0 条，实得 ' + r.items.length);
  ok(r.unjudgeable.length >= 1, '认不出必须留下一处「判不了」');
  const why = r.unjudgeable.map((u) => u.why).join(' ');
  ok(why.includes('只吃这几种句式'), '判不了的理由里要写清只吃哪几种句式，实得：' + why.slice(0, 120));
  ok(VOW_SHAPES.every((s) => why.includes(s)), '九种句式要一条不落列出来');
}

// 3) 其它句式各自能认（抽三种，避免只测新加的两类）
{
  const a = parseWish('把落款统一命名成日期加标题。');
  ok(a.items.some((i) => i.rule === 'rename'), '「统一命名」要认出映射，实得 ' + JSON.stringify(a.items.map((i) => i.rule)));
  const b = parseWish('按日期排序，从早到晚。');
  ok(b.items.some((i) => i.rule === 'order'), '「按日期排序」要认出次序');
  const c = parseWish('只留今天新增的，其它剔掉。');
  ok(c.items.some((i) => i.rule === 'filter'), '「只留…剔掉」要认出子集');
}

// 4) 硬禁令：VOW 不许给自己的判官打分
{
  const r = parseWish('按月份分组，每组几张也要数出来。');
  ok(r.items.length >= 1, '这句至少认出分类');
  ok(r.items.every((i) => i.needsJudge === true), '每条都必须 needsJudge（交给外面判）');
  ok(r.items.every((i) => i.judged === false), '每条都必须 judged:false（不许装作已经判过）');
  ok(/assay/.test(r.handoff.forbidden), '交接里要写死「合格与否只能由 assay 用真实梯度验」');
}

// 5) 空愿望
{
  const r = parseWish('   ');
  ok(r.ok === false, '空愿望不能算 ok');
  ok(/至少说一句/.test(r.why), '要说人话，实得：' + r.why);
}

// 6) 人类输出要能读：条目数、判不了的部分、交接口径都在
{
  const t = formatWish(parseWish('把仓库地图的字符预算从 3000 提到 4000'));
  ok(/可判条目 1 条/.test(t), '要报条目数，实得：' + t.slice(0, 80));
  ok(/threshold\/number/.test(t), '要显示 kind/rule');
}

console.log('vow: ' + pass + ' passed / ' + fail + ' failed');
process.exit(fail ? 1 : 0);