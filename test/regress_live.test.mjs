// test/regress_live.test.mjs —— 「从 git 历史造判官」这条生产线本身要有回归闸。
//
// 它验的不是某个业务函数，而是：拿一个真实 fix commit，能不能自动证明
// 「红 → 绿 → 把修复反向变异回去又红」。
// 靶子固定为 dd947f3f（fix(labelizer): 按快照核行号）—— 那是真逻辑修复，不是文案。
//
// 慢（要建两棵 git worktree），全量里按独占串行跑。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

let pass = 0;
let fail = 0;
const ok = (n, c, d) => { if (c) { pass += 1; console.log('  ✓ ' + n); } else { fail += 1; console.log('  ✗ ' + n + (d ? '　' + d : '')); } };

const ROOT = process.cwd();
const driver = path.join(ROOT, 'exp', 'regress', 'run.mjs');
const cand = 'exp/regress/cand_labelizer_readbase.test.mjs';
const sha = 'dd947f3f';

console.log('[regress] 生产线自检（真 commit · 真 worktree）');
{
  ok('驱动器与候选判官都在', fs.existsSync(driver) && fs.existsSync(path.join(ROOT, cand)));

  let out = '';
  let code = 0;
  try {
    out = execFileSync(process.execPath, [driver, '--sha', sha, '--test', cand], {
      cwd: ROOT, encoding: 'utf8', timeout: 300000, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    code = typeof e.status === 'number' ? e.status : 1;
    out = String((e && (e.stdout || '')) || '');
  }

  ok('退出码 0（verified）', code === 0, 'code=' + code + ' out=' + out.slice(0, 240));
  ok('坏版本红', /bad\s+红/.test(out), out.slice(0, 200));
  ok('好版本绿', /good\s+绿/.test(out), out.slice(0, 200));
  ok('反向变异做得成', /mutate\s+ok/.test(out), out.slice(0, 200));
  ok('变异后必须再红（挡作弊测试）', /mutant\s+红/.test(out), out.slice(0, 200));
  ok('结论是 verified', /结论\s+verified/.test(out), out.slice(0, 200));
}

console.log('');
console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
