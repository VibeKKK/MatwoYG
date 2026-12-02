// test/judge_agree.test.mjs —— 判官对照实验的机械部分：解析、一致/打架三种状态、账本累积。
//
// 这里刻意不测「判得对不对」：那需要人当金标准，机器测不了。
// 能机械钉住的只有三件：回话能不能被稳定解析、票不全与打架必须分开算、账本合并后旧票不能丢。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { parseJudgement, agree, appendLedger, readLedgerRows, judgePrompt } = await import('../lib/judge-agree.mjs');

let pass = 0;
let fail = 0;
const ok = (c, m) => { if (c) pass += 1; else { fail += 1; console.log('  ✗ ' + m); } };

{
  const p = parseJudgement('VERDICT: ACCEPT\nCITE: lib/fanout.mjs:104\nWHY: 修前无导出\nBROKE: 没测 409 行插桩');
  ok(p.verdict === 'ACCEPT', '正常回话要解析出 ACCEPT，实得 ' + p.verdict);
  ok(p.hasCite === true, '带行号的引文算 hasCite');
  ok(p.cite === 'lib/fanout.mjs:104', '引文原样保留：' + p.cite);
  ok(p.broke === '没测 409 行插桩', 'BROKE 要保留（这是父审最值钱的那句）');
}

{
  ok(parseJudgement('我觉得还行').verdict === 'NO-VERDICT', '没有 VERDICT 行必须算 NO-VERDICT，不能猜');
  ok(parseJudgement('verdict: revise\nCITE: none').hasCite === false, 'CITE: none 不算引文');
  ok(parseJudgement('VERDICT: ACCEPT').hasCite === false, '不写 CITE 不算引文');
  ok(parseJudgement('VERDICT: MAYBE').verdict === 'NO-VERDICT', '不认识的结论文必须落空，不许强行归一');
  ok(parseJudgement('VERDICT：REVISE\nCITE：lib/x.mjs：12').verdict === 'REVISE', '全角冒号也要认');
}

{
  const a = agree([
    { sha: 'aaa', lane: 'p', verdict: 'ACCEPT', hasCite: true, why: 'w1' },
    { sha: 'aaa', lane: 'q', verdict: 'ACCEPT', hasCite: true, why: 'w2' },
  ]);
  ok(a.agree === 1 && a.conflict === 0, '两张同结论票必须算一致');
  ok(a.rows[0].agreeOn === 'ACCEPT', '要记下一只什么上一致');
  ok(a.cites === 2, '带引文票数要单独统计');

  const b = agree([
    { sha: 'bbb', lane: 'p', verdict: 'ACCEPT', hasCite: true, why: '' },
    { sha: 'bbb', lane: 'q', verdict: 'REVISE', hasCite: true, why: '' },
  ]);
  ok(b.conflict === 1 && b.agree === 0, '不同结论必须算打架');
  ok(b.rows[0].agreeOn === null, '打架时没有一致结论');

  const c = agree([{ sha: 'ccc', lane: 'p', verdict: 'ACCEPT', hasCite: true, why: '' }, { sha: 'ccc', lane: 'q', verdict: 'NO-VERDICT', hasCite: false, why: '空回' }]);
  ok(c.incomplete === 1 && c.conflict === 0, '一张票不算数时必须算「票不全」，不能算打架也不能算一致');
}

{
  const p = judgePrompt('diff 行', 'assert 1', 'abcdef123456');
  ok(p.includes('VERDICT') && p.includes('CITE') && p.includes('BROKE'), '提示词必须明确要求三行结构');
  ok(p.includes('abcdef123456'), '提示词要带 commit');
}

{
  // 账本：append + 读回 + 合并（同 sha+lane 后写的覆盖先写的）
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'judge-agree-'));
  const r1 = agree([{ sha: 'ddd', lane: 'p', verdict: 'ACCEPT', hasCite: true, why: 'first' }, { sha: 'ddd', lane: 'q', verdict: 'ACCEPT', hasCite: true, why: 'q' }]);
  const f1 = appendLedger(tmp, r1);
  ok(fs.existsSync(f1), '账本要落盘');
  const rows1 = readLedgerRows(tmp);
  ok(rows1.length === 2, '读回票数应为 2，实得 ' + rows1.length);
  const r2 = agree([{ sha: 'ddd', lane: 'p', verdict: 'REVISE', hasCite: true, why: 'second' }]);
  appendLedger(tmp, r2);
  const rows2 = readLedgerRows(tmp);
  const merged = new Map();
  for (const r of rows2) merged.set(r.sha + '|' + r.lane, r);
  const back = agree([...merged.values()]);
  ok(back.samples === 1, '同一个 sha 只算一个样本');
  ok(back.conflict === 1, '后写的票要覆盖先写的：p 从 ACCEPT 变 REVISE 后应与 q 打架');
  ok(merged.get('ddd|p').why === 'second', '覆盖的是 ticket 内容不是顺序');
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

{
  // 判官必须拿到「那个 commit 的树」：没有这段，它会拿 HEAD 的实现去否认当时正确的断言（实测踩过）
  const p = judgePrompt('diff 行', 'assert 1', 'abcdef123456', { files: [{ path: 'lib/x.mjs', text: 'export function f() { return 2; }' }] });
  ok(p.includes('lib/x.mjs'), '要给判官看改到的文件');
  ok(p.includes('return 2'), '要带文件正文，不能只给路径');
  ok(p.includes('真相来源'), '要明说这是判据的真相来源，不许用别处代码推断');
  const p2 = judgePrompt('diff 行', 'assert 1', 'abcdef123456');
  ok(p2.includes('这次没给'), '没给文件时要明说，不能让判官以为没改文件');
}
{
  // 机器三判据：外部 PR 实测发现判官会凭印象否认机器跑出来的梯度
  // （deepseek 说「输入是已 resolve 的 promise」而机器坏树确实红），所以事实必须摆在判官面前。
  const facts = [
    { step: 'bad', pass: false },
    { step: 'good', pass: true },
    { step: 'mutate', ok: true },
    { step: 'mutant', pass: false },
  ];
  const p = judgePrompt('diff', 'assert 1', 'abc12345', { facts });
  ok(p.includes('机器三判据的实测结果'), '有事实时必须出现这一节');
  ok(p.includes('跑出来的'), '要写明这是实测不是推断');
  ok(p.includes('坏树（修复前）跑测试：红'), '坏树红要如实翻出来，实得：' + p.split('\n').filter((x) => x.includes('坏树')).join(' | '));
  ok(p.includes('变异后（等于修复前）再跑：红'), '变异后那一步也要翻译');
  const p2 = judgePrompt('diff', 'assert 1', 'abc12345');
  ok(!p2.includes('机器三判据的实测结果'), '没给事实时不许凭空出现这一节');
  ok(!p2.includes('undefined'), '事实缺字段时不许打出 undefined');
}
console.log('judge_agree: ' + pass + ' 通过 / ' + fail + ' 失败');
if (fail) process.exit(1);
