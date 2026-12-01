import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { classify, auditSamples, writeAudit, formatAudit, AUDIT_CONTRACT, AUDIT_REL } = await import('../lib/judge-audit.mjs');

let pass = 0; let fail = 0;
const ok = (c, m) => { if (c) pass += 1; else { fail += 1; console.log('  ✗ ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), m + '（实得 ' + JSON.stringify(a) + '）');

// 1. 五分类：机器判定 × 判官票
{
  eq(classify('verified', []).kind, 'unvoted', '没有票就是没票，不许算成一致');
  eq(classify('verified', [{ verdict: 'ACCEPT' }, { verdict: 'ACCEPT' }]).kind, 'both-accept', '双方都说行');
  eq(classify('verified', [{ verdict: 'ACCEPT' }, { verdict: 'REVISE' }]).kind, 'both-accept', '一票对一票时按「机器说行 + 至少一半判官说行」算通过');
  eq(classify('verified', [{ verdict: 'REVISE' }, { verdict: 'REVISE' }]).kind, 'judge-catches-fragile', '机器说立起来、判官说尺子有毛病');
  eq(classify('good-also-red', [{ verdict: 'REVISE' }]).kind, 'both-reject', '机器与判官都说不行');
  eq(classify('no-gradient', [{ verdict: 'ACCEPT' }]).kind, 'judge-too-lenient', '坏树也绿却判行 = 判官太松');
  eq(classify('verified', [{ verdict: 'UNJUDGEABLE' }]).kind, 'unvoted', 'UNJUDGEABLE 不是有效票');
  ok(/最值钱/.test(classify('verified', [{ verdict: 'REVISE' }]).note), '最值钱那一类要点明');
}

// 2. 汇总：多票同 sha 合并、按 sha 分组
{
  const items = [
    { sha: 'aaaa1111', sensor: 's.mjs', machineVerdict: 'verified', machineWhy: '' },
    { sha: 'bbbb2222', sensor: 's.mjs', machineVerdict: 'no-gradient', machineWhy: '' },
    { sha: 'cccc3333', sensor: 's.mjs', machineVerdict: 'verified', machineWhy: '' },
  ];
  const votes = [
    { sha: 'aaaa1111', lane: 'deepseek', verdict: 'ACCEPT', hasCite: true, why: '' },
    { sha: 'aaaa1111', lane: 'qoder', verdict: 'REVISE', hasCite: true, why: '依赖真实时钟' },
    { sha: 'bbbb2222', lane: 'deepseek', verdict: 'ACCEPT', hasCite: false, why: '' },
  ];
  const a = auditSamples('/tmp', items, votes);
  eq(a.contract, AUDIT_CONTRACT, '契约号要写进报告');
  eq([a.samples, a.voted, a.bothAccept, a.judgeTooLenient, a.unvoted], [3, 2, 1, 1, 1], '五个计数');
  eq(a.rows[0].votes.length, 2, '同一条的两张票要合到一行');
  ok(/依赖真实时钟/.test(formatAudit(a)), '格式里要带判官理由，否则无法判断它抓得对不对');
}

// 3. 落盘：写进 .atw/regress/audit.json，可被 score 的 file 判据读到
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'judge-audit-'));
  const a = auditSamples(tmp, [{ sha: 'dddd4444', sensor: 's.mjs', machineVerdict: 'verified', machineWhy: '' }], []);
  const file = writeAudit(tmp, a);
  ok(file.endsWith(path.join('.atw', 'regress', 'audit.json')), '落点必须固定：' + file);
  const back = JSON.parse(fs.readFileSync(file, 'utf8'));
  eq(back.contract, AUDIT_CONTRACT, '回读契约号');
  ok(fs.realpathSync(file).endsWith(path.join('.atw', 'regress', 'audit.json')), 'AUDIT_REL 与落点一致');
  eq(AUDIT_REL.split(path.sep).slice(-2).join('/'), 'regress/audit.json', 'AUDIT_REL 常量');
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('judge_audit: ' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
