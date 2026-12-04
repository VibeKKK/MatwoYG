// exp/regress/auto.mjs —— 判官生产线（atwo-regress-auto/1）
//
// 它做三件事，不做第四件：
//   1) 按「可判性预判」给候选 commit 排序（judgeabilityOf，读 parent 源码）
//   2) 逐个实跑生产线（exp/regress/run.mjs：bad 红 → good 绿 → 变异再红 → 稳定）
//   3) 只把 verified 记成真值，失败的连「预判 vs 实际」一起落账
//   不做：自动写候选测试。写测试需要人或通道，机器只能挑活 + 验收。
//
// 用法：
//   node exp/regress/auto.mjs                 # 用内置清单跑一遍
//   node exp/regress/auto.mjs --n 3           # 只跑预判最靠前的 3 条
//   node exp/regress/auto.mjs --write         # 顺便把结果写进 memory/log.jsonl
//   node exp/regress/auto.mjs --json
//
// 退出码：0 至少一条 verified；4 一条都没验成；3 环境前置失败
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { judgeabilityOf } from '../../lib/regress.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const argv = process.argv.slice(2);
const arg = (name, dflt = '') => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt;
};

// 已知的靶子（sha → 候选测试）。新靶子加一行即可，不用改逻辑。
const KNOWN = [
  ['3ccc5811', 'exp/regress/cand_grants_expired.test.mjs'],
  ['dd947f3f', 'exp/regress/cand_labelizer_readbase.test.mjs'],
  ['6403f354', 'd7e667e6', 'b0d21c9', '65c42e21', 'fc6478ea', 'exp/regress/cand_gate_gatelog.test.mjs'],
  ['2a316a5d', 'exp/regress/cand_index_fixture.test.mjs'],
  ['5fda026c', 'exp/regress/cand_writeback_eol.test.mjs'],
  ['59e2f2d', 'exp/regress/cand_codebuddy_banner.test.mjs'],
  ['55a80a3f', 'exp/regress/cand_writeback_receipt.test.mjs'],
  ['782fa79f', 'exp/regress/cand_fanout_dryrun_review.test.mjs'],
  ['967654a7', 'exp/regress/cand_patch_apply.test.mjs'],
  ['f6ece169', 'exp/regress/cand_onboard_wording.test.mjs'],
];

const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const parentOf = (sha) => {
  try { return git(['rev-parse', sha + '^']).trim(); } catch { return ''; }
};

// 预判：补丁 + parent 源码（读不到就只靠补丁，会保守一点）
function predict(sha) {
  let patch = '';
  try { patch = git(['show', sha]); } catch { return { grade: 'skip', score: 0, reasons: ['读不到这个 commit'] }; }
  const parent = parentOf(sha);
  const readFile = parent
    ? (p) => { try { return git(['show', parent + ':' + p]); } catch { return null; } }
    : null;
  return judgeabilityOf(patch, readFile ? { readFile } : {});
}

const rank = { good: 0, ok: 1, cli: 2, hard: 3, skip: 4 };

const jobs = KNOWN.map(([sha, cand]) => ({ sha, cand, pred: predict(sha) }))
  .sort((a, b) => (rank[a.pred.grade] ?? 9) - (rank[b.pred.grade] ?? 9));

const n = Number(arg('--n', '0')) || jobs.length;
const picked = jobs.slice(0, n);

const rows = [];
for (const job of picked) {
  const t0 = Date.now();
  let verdict = 'error';
  let out = '';
  try {
    out = execFileSync(process.execPath, [path.join(HERE, 'run.mjs'), '--sha', job.sha, '--test', job.cand], {
      cwd: ROOT, encoding: 'utf8', timeout: 300000, stdio: ['ignore', 'pipe', 'pipe'],
    });
    verdict = /结论\s+verified/.test(out) ? 'verified' : 'other';
  } catch (e) {
    out = String((e && (e.stdout || '')) || '');
    verdict = /结论\s+(\S+)/.test(out) ? (out.match(/结论\s+(\S+)/) || [])[1] : 'error';
  }
  rows.push({ ...job, verdict, ms: Date.now() - t0 });
  console.log(
    '  ' + job.sha + '  预判 ' + job.pred.grade.padEnd(5) + '  实际 ' + verdict.padEnd(10) +
    '  ' + (Date.now() - t0) + 'ms',
  );
}

const verified = rows.filter((r) => r.verdict === 'verified');
const predictHit = rows.filter((r) => {
  // 「预判命中」的定义：判成 good/ok/cli 的确实验成了；判成 hard/skip 的确实没验成。
  const saysJudgeable = ['good', 'ok', 'cli'].includes(r.pred.grade);
  return saysJudgeable === (r.verdict === 'verified');
});

const summary = {
  contract: 'atwo-regress-auto/1',
  ok: verified.length > 0,
  ran: rows.length,
  verified: verified.length,
  predictHit: predictHit.length,
  rows: rows.map((r) => ({ sha: r.sha, cand: r.cand, pred: r.pred.grade, verdict: r.verdict, ms: r.ms })),
};

if (argv.includes('--json')) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log('');
  console.log('跑了 ' + summary.ran + ' 条 · 验成 ' + summary.verified + ' 条 · 预判命中 ' + summary.predictHit + '/' + summary.ran);
  console.log('判据：判成 good/ok/cli 的必须验成；判成 hard/skip 的必须没验成。');
}

if (argv.includes('--write')) {
  const line = JSON.stringify({
    at: new Date().toISOString(),
    kind: 'exp-replicate',
    taskId: 'exp:regress-auto',
    ok: summary.ok,
    agent: 'mg',
    note: '判官生产线 auto：跑 ' + summary.ran + ' 条验成 ' + summary.verified + ' 条，预判命中 ' + summary.predictHit + '/' + summary.ran +
      '；明细 ' + summary.rows.map((r) => r.sha + ':' + r.pred + '→' + r.verdict + '(' + r.ms + 'ms)').join(' '),
  });
  fs.appendFileSync(path.join(ROOT, 'memory', 'log.jsonl'), line + '\n');
  console.log('已写入 memory/log.jsonl');
}

process.exit(summary.ok ? 0 : 4);
