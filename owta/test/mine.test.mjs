// 矿场传送带的守卫（2026-11-24）。判「这题值不值得烧进化预算」+ 汇总代价。
// 为什么值得单测：这道门一旦判反，易题上会净亏 4–7 倍预算（parse-http-date 实测）。
import { test } from 'node:test';
import assert from 'node:assert';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const M = await import(pathToFileURL(path.join(ROOT, 'lib', 'mine.mjs')).href);

let pass = 0;
const fails = [];
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name); }
};

// ── 1) shouldMine：四条门槛逐个否掉 ─────────────────────────────
{
  const noAssay = M.shouldMine(null);
  ok(noAssay.mine === false && /assay 没过/.test(noAssay.why), 'ass 缺失 → 不挖（判官不可信）');

  const fewCases = M.shouldMine({ ok: true, cases: 1, implScore: 1, shellScore: 0 }, { minCases: 5 });
  ok(fewCases.mine === false && /用例太少/.test(fewCases.why), '用例太少 → 不挖');

  const flat = M.shouldMine({ ok: true, cases: 12, implScore: 1, shellScore: 1 });
  ok(flat.mine === false && /没有梯度/.test(flat.why), '空壳满分 → 不挖（没梯度）');

  const unreachable = M.shouldMine({ ok: true, cases: 12, implScore: 0.6, shellScore: 0 });
  ok(unreachable.mine === false && /拿不到满分/.test(unreachable.why), '现实现不满分 → 不挖（满分不可达）');

  const good = M.shouldMine({ ok: true, cases: 22, implScore: 1, shellScore: 0 });
  ok(good.mine === true && /有梯度/.test(good.why) && /22 例/.test(good.why), '有梯度 → 挖，理由带例数');
}

// ── 2) 缺字段不许被当成「通过」─────────────────────────────────
{
  // implScore/shellScore 缺失（判官没给这个档）时，不能因为「没证据」就放行或毙掉现实现；
  // 这里只要求：不崩、且理由里如实写 ?
  const partial = M.shouldMine({ ok: true, cases: 9 });
  ok(partial.mine === true && /空壳 \?/.test(partial.why), '缺分档 → 放行但理由里标 ?（不伪造数字）');

  const nanCase = M.shouldMine({ ok: true, cases: 'x', implScore: 1, shellScore: 0 });
  ok(nanCase.mine === false && /用例太少/, 'cases 非数字 → 按 0 例处理，不挖');
}

// ── 3) planMines：每座矿都要有判决与理由，不许静默丢 ────────────
{
  const assays = {
    a: { ok: true, cases: 10, implScore: 1, shellScore: 0 },
    b: { ok: false, cases: 10, implScore: 1, shellScore: 0 },
  };
  const plan = M.planMines(['a', 'b', 'c'], assays);
  ok(plan.length === 3, 'plan 长度等于输入长度（没有静默丢弃）');
  ok(plan.find((p) => p.id === 'a').mine === true, 'a 可挖');
  ok(plan.find((p) => p.id === 'b').mine === false, 'b 判官没过 → 不挖');
  ok(plan.find((p) => p.id === 'c').mine === false && /assay 没过/.test(plan.find((p) => p.id === 'c').why), 'c 没有标定数据 → 不挖且说明理由');
}

// ── 4) summarizeMined：代价与真值两个口径 ───────────────────────
{
  const rows = [
    { kind: 'mine', id: 'x', ascend: 0.5, verified: 6, cases: 6, tokens: 6000, wallMs: 6000 },
    { kind: 'mine', id: 'y', ascend: 0, verified: 18, cases: 22, tokens: 4000, wallMs: 4000 },
    { kind: 'skip', id: 'z', why: '没梯度' },
  ];
  const s = M.summarizeMined(rows);
  ok(s.mines === 2 && s.ascended === 1 && s.skipped === 1, '计数：2 挖 / 1 变强 / 1 跳过');
  ok(s.tokens === 10000 && s.wallMs === 10000, '代价累加正确');
  ok(s.verified === 24 && s.cases === 28, '真值断言与用例数分开累加');
  ok(s.msPerVerified === 417 && s.tokPerVerified === 417, '单位真值代价 = 四舍五入（10,000/24）');

  const empty = M.summarizeMined([]);
  ok(empty.mines === 0 && empty.msPerVerified === null, '空账 → 单位代价 null，不编 0');
}

// ── 5) formatMineReport：报告要同时出现「挖到」和「跳过」两类 ────
{
  const rows = [
    { kind: 'mine', id: 'supervise', ascend: 0.864, verified: 19, total: 22, tokens: 12986, wallMs: 7000, candidateFile: 'dispatch/cand-owta-supervise.json' },
    { kind: 'skip', id: 'worktree', why: '现实现只拿 0/6' },
  ];
  const text = M.formatMineReport(rows, M.summarizeMined(rows));
  ok(text.includes('owta-mine/1'), '报告带契约名');
  ok(text.includes('supervise') && text.includes('19/22'), '挖到的那座带真值分数');
  ok(text.includes('cand-owta-supervise.json'), '候选集文件名进报告');
  ok(text.includes('worktree') && text.includes('0/6'), '跳过的那座带理由');
  ok(!text.includes('undefined'), '报告里不出现 undefined');
}

// ---- 回装失败喂回（2026-11-25）----
// 为什么值得单测：红名喂回是 owta 在 MG 里最不可替代的能力（单发不知道别的测试会红），
// 而 parseRedTests 一漏名字，模型就等于没收到反馈，白烧一轮预算。

{
  const text = [
    '✖ RFC850 (3ms)',
    '✗ test/durfmt.test.mjs',
    '  ✖ RFC850 (2ms)',
    'ok 没事',
  ].join(String.fromCharCode(10));
  const reds = M.parseRedTests(text);
  ok(reds.length === 2, '红名：抽到 2 条（去重后）');
  ok(reds[0] === 'RFC850', '红名：第一条是用例名不是汇总行');
  ok(reds.includes('test/durfmt.test.mjs'), '红名：认得 test/ 路径行');
  ok(M.parseRedTests('').length === 0, '红名：空文本给空数组');
  const many = Array.from({ length: 20 }, (_, i) => '✖ case' + i).join(String.fromCharCode(10));
  ok(M.parseRedTests(many).length === 12, '红名：最多 12 条（不把题面撑爆）');
}

{
  const base = { task: 'x', context: '原题面', baseline: 1 };
  const aug = M.augmentContext(base, ['RFC850', 'fuzzing']);
  ok(aug !== base, '喂回：返回新对象（不就地改题目）');
  ok(base.context === '原题面', '喂回：原对象没被改动');
  ok(aug.context.includes('原题面'), '喂回：保留原题面');
  ok(aug.context.includes('RFC850'), '喂回：带具体红名');
  ok(aug.context.includes('回装'), '喂回：说明这些红是回装时出现的');
  ok(aug.task === 'x' && aug.baseline === 1, '喂回：其他字段原样带走');
  const same = M.augmentContext(base, []);
  ok(!String(same.context).includes('回装'), '喂回：没有红名就不加噪音');
}

{
  ok(M.budgetExceeded({ wallMs: 1000, tokens: 10 }, {}).stop === false, '预算：默认不限');
  const t = M.budgetExceeded({ wallMs: 0, tokens: 5000 }, { maxTokens: 4000 });
  ok(t.stop === true && t.why.includes('token'), '预算：token 到顶就停');
  const m = M.budgetExceeded({ wallMs: 70000, tokens: 0 }, { maxMinutes: 1 });
  ok(m.stop === true && m.why.includes('时间'), '预算：时间到顶就停');
  ok(M.budgetExceeded({ wallMs: 70000, tokens: 9000 }, { maxMinutes: 5, maxTokens: 99999 }).stop === false, '预算：没到顶就继续');
}

// ---- 多通道轮转（2026-11-25）----
// 分工一旦轮错，某些个体就永远用同一个脑子，diverge 上不去而我们看不出来。
{
  const lanes = ['deepseek', 'qoder'];
  ok(M.laneAt(lanes, 0) === 'deepseek', '多通道轮转：0 号用第一个');
  ok(M.laneAt(lanes, 1) === 'qoder', '多通道轮转：1 号换第二个');
  ok(M.laneAt(lanes, 2) === 'deepseek', '多通道轮转：2 号绕回第一个');
  ok(M.laneAt(lanes, -1) === 'qoder', '多通道轮转：负数也落在合法下标');
  ok(M.laneAt([], 0) === null, '多通道轮转：空名单给 null 而不是崩');
  ok(M.laneAt(['', 'x'], 0) === 'x', '多通道轮转：空串被剔掉');
}

test('mine 传送带判据', () => {
  console.log(String.fromCharCode(10) + pass + ' 通过 / ' + fails.length + ' 失败');
  if (fails.length) console.log('失败：' + fails.join(' | '));
  assert.strictEqual(fails.length, 0);
});
