// test/regress_live.test.mjs —— 「从 git 历史造判官」这条生产线本身要有回归闸。
//
// 它验的不是某个业务函数，而是：拿真实 fix commit，能不能自动证明
// 「红 → 绿 → 把修复反向变异回去又红」。
// 三个靶子都是真逻辑修复（不是改文案）：
//   dd947f3f 按快照核行号（candidates 的 readBase）
//   3ccc5811 授权书 until 真的拦（新增 isExpired）
//   2a316a5d 实验仓不进 basename 索引（skip 集合加 quarry/owta/.arena）
//
// 慢（每条要建两棵 git worktree），全量里按独占串行跑。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

let pass = 0;
let fail = 0;
const ok = (n, c, d) => { if (c) { pass += 1; console.log('  ✓ ' + n); } else { fail += 1; console.log('  ✗ ' + n + (d ? '　' + d : '')); } };

const ROOT = process.cwd();
const driver = path.join(ROOT, 'exp', 'regress', 'run.mjs');

const TARGETS = [
  ['967654a7', 'exp/regress/cand_patch_apply.test.mjs'],
  ['782fa79f', 'exp/regress/cand_fanout_dryrun_review.test.mjs'],
  ['f6ece169', 'exp/regress/cand_onboard_wording.test.mjs'],
  ['dd947f3f', 'exp/regress/cand_labelizer_readbase.test.mjs'],
  ['3ccc5811', 'exp/regress/cand_grants_expired.test.mjs'],
  ['2a316a5d', 'exp/regress/cand_index_fixture.test.mjs'],
  // 第二形态：修复没留下可 import 的接缝，就驱动命令行测「用户可见的效果」
  ['6403f354', 'exp/regress/cand_gate_gatelog.test.mjs'],
  ['d7e667e6', 'exp/regress/cand_alert_dedupe_memory.test.mjs'],
  ['b0d21c9', 'exp/regress/cand_reputation_mech_votes.test.mjs'],
  ['65c42e21', 'exp/regress/cand_cite_lastline.test.mjs'],
  ['fc6478ea', 'exp/regress/cand_gate_rebellion.test.mjs'],
  // 第三形态：改动本来没有接缝，先重构出纯函数再写判官（a0407a9d 的教训）
  ['59e2f2d', 'exp/regress/cand_codebuddy_banner.test.mjs'],
  ['55a80a3f', 'exp/regress/cand_writeback_receipt.test.mjs'],
];

console.log('[regress] 生产线自检（真 commit · 真 worktree）');
// 13 个靶子 × 每靶最多 300s 一定会撞文件级超时（实测 300.0s 被掐，整文件记红）。
// 所以默认只跑前 N 个（N=4，约 70s，足够证明生产线还活着），全量要显式开：
//   REGRESS_LIMIT=0 node --test test/regress_live.test.mjs   # 0 = 全跑
// 超时分层见 docs/KNOWN-LIMITS.md §1：候选内层 180s < 驱动 300s < 测试文件 300s。
const LIMIT = Number(process.env.REGRESS_LIMIT ?? 4);
const BATCH = LIMIT > 0 ? TARGETS.slice(0, LIMIT) : TARGETS;
console.log('  本次跑 ' + BATCH.length + ' / ' + TARGETS.length + ' 个靶子（REGRESS_LIMIT=' + (LIMIT || '0=全量') + '）');
let envSkipped = 0;
for (const [sha, cand] of BATCH) {
  console.log('  · ' + sha);
  ok(sha + ' 驱动器与候选判官都在', fs.existsSync(driver) && fs.existsSync(path.join(ROOT, cand)));

  let out = '';
  let code = 0;
  try {
    out = execFileSync(process.execPath, [driver, '--sha', sha, '--test', cand], {
      cwd: ROOT, encoding: 'utf8', timeout: 300000, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    code = typeof e.status === 'number' ? e.status : 1;
    // stderr 也要收：驱动器的「前置：…」是打到 stderr 的（2026-12-08 Node 20 实测，只看 stdout 会漏）
    out = String((e && ((e.stdout || '') + (e.stderr || ''))) || '');
  }

  const has = (re) => re.test(out);
  // 退出码 3 = 环境前置失败（这台机器跑不了这些历史树），不是判据红 ——
  // 也不许悄悄算通过：打一行「没验」让读的人知道少了一条证据（2026-12-08 CI Node 20 实测）。
  if (code === 3 && /前置/.test(out)) {
    envSkipped += 1;
    console.log('  没验 ' + sha + ' —— ' + (out.match(/前置：[^\n]*/) || ['前置不明'])[0]);
    continue;
  }
  ok(sha + ' 退出码 0（verified）', code === 0, 'code=' + code + ' ' + out.slice(0, 200));
  ok(
    sha + ' 四关齐全（bad 红 / good 绿 / mutate ok / mutant 红）',
    has(/bad\s+红/) && has(/good\s+绿/) && has(/mutate\s+ok/) && has(/mutant\s+红/),
    out.slice(0, 240),
  );
  ok(sha + ' 两次一致', has(/稳定\s+两次一致/), out.slice(0, 240));
  ok(sha + ' 结论 verified', has(/结论\s+verified/), out.slice(0, 240));
}

console.log('');
if (envSkipped === BATCH.length) {
  // 全都没验 ≠ 通过：这台机器的 Node 跑不了任何一棵历史树，本文件这次一条证据都没产出。
  console.log('  注意：本文件这次全部' + envSkipped + ' 个靶子都没验（' + process.version + ' 起不来历史树，要 Node ≥ 22.5）');
} else if (envSkipped) {
  console.log('  其中 ' + envSkipped + ' 个靶子没验（环境前置失败，见上）');
}
console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
