// exp/regress/run.mjs —— 通用的「从 git 历史造判官」驱动器（atwo-regress-live/1）
//
// 与 .probe/regress-live.mjs 的区别：不做任何 commit 特判。
// 反向变异 = 把该 commit 自己的补丁用 `git apply -R` 反着打回去，
// 所以任何 fix commit 都能当靶子，不用为每个 commit 手写 mutate/restore。
//
// 用法：
//   node exp/regress/run.mjs --sha dd947f3f --test test/cand_labelizer_readbase.test.mjs
//   node exp/regress/run.mjs --sha dd947f3f --scan            # 只列候选 commit
//
// 退出码：0 verified / 4 其它结论 / 3 环境前置失败
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { exportTree, judgeCandidate, stable } from '../../lib/regress.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

const argv = process.argv.slice(2);
const arg = (name, dflt = '') => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};

const repo = path.resolve(arg('--repo', ROOT));
const sha = arg('--sha');
const testRel = arg('--test');

// 不给默认值：以前默认是某次实验留下的 `test/cand_labelizer_readbase.test.mjs`，
// 那个文件只在某台机器某天存在过 —— 不传 --test 就去读它，直接 ENOENT 崩。
if (!sha || !testRel) {
  console.error('用法：node exp/regress/run.mjs --sha <commit> --test <候选测试相对路径> [--keep-trees]');
  process.exit(3);
}

// 1) 两棵树：commit^（坏）与 commit（好）。用 git worktree，不碰主工作区。
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'regress-live-'));
const badRoot = path.join(work, 'bad');
const goodRoot = path.join(work, 'good');
const bad = exportTree(repo, sha + '^', badRoot);
const good = exportTree(repo, sha, goodRoot);
if (!bad || !bad.ok || !good || !good.ok) {
  console.error('导出树失败：' + JSON.stringify({ bad, good }));
  process.exit(3);
}

// 2) 候选测试放进两棵树（它按相对路径 import 该树的 lib/）
const testAbs = path.resolve(repo, testRel);
const body = fs.readFileSync(testAbs, 'utf8');
const put = (root, rel) => {
  const dst = path.join(root, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, body, 'utf8');
};
put(bad.dir, testRel);
put(good.dir, testRel);

// 3) 跑：退出码 0 = 绿
const DLL_INIT_FAILED = 3221225794; // 0xC0000142：并行火力下 Windows 起不来新进程，不是判据红
// 驱动器自己经常是被另一个 `node --test` 调起的（regress_live 就是）。
// 子进程会继承 NODE_TEST_CONTEXT，node 打「run() is being called recursively ... skipping running files」
// 而一条测试都不跑 → bad/good 都「红」，四关凑不齐，生产线在测试里永远是 code=4。
// 所以每次 spawn 都得把测试上下文剥掉，让被测进程是一个普通的 node。
const plainEnv = (() => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  if (env.NODE_OPTIONS) {
    const kept = env.NODE_OPTIONS.split(/\s+/).filter((t) => t && t !== '--test' && !t.startsWith('--test-'));
    if (kept.length) env.NODE_OPTIONS = kept.join(' '); else delete env.NODE_OPTIONS;
  }
  return env;
})();

// 环境前置失败的说明（非空 = 这台机器跑不了这些历史树，退出 3，不是判据红）
let envWhy = null;
const runAt = (dir) => {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const out = execFileSync(process.execPath, ['--test', testRel], {
        cwd: dir, encoding: 'utf8', timeout: 300000, stdio: ['ignore', 'pipe', 'pipe'], env: plainEnv,
      });
      return { ok: true, out };
    } catch (e) {
      const code = Number(e && e.status);
      if (code === DLL_INIT_FAILED && attempt === 0) {
        // 环境性失败：等一拍重试一次，只有同一现象第二次仍出现才算红
        try { execFileSync(process.execPath, ['-e', 'setTimeout(()=>{},800)'], { stdio: 'ignore' }); } catch {}
        continue;
      }
      // stdout 常常是空的，真话在 stderr；两边都要捞（2026-12-08 实测：只看 stdout 时环境失败被当成判据红）
      const text = String((e && ((e.stdout || '') + (e.stderr || ''))) || (e && e.message) || '') + (code ? ' [code=' + code + ']' : '');
      // 环境前置失败 ≠ 判据红：历史树是旧代码，它在当前 Node 上可能压根起不来。
      // 2026-12-08 CI 实测（Node 20）：782fa79f / f6ece169 两棵树里的 atwo.mjs 静态 import 了
      // node:sqlite，Node 20 没有这个内建模块，good 树上也红 —— 结论被记成「good-also-red」，
      // 读的人会以为补丁没生效，其实是这台机器跑不了这些树。
      if (/No such built-in module|ERR_UNKNOWN_BUILTIN_MODULE|Cannot find module 'node:/.test(text)) {
        envWhy = '这些历史树在 ' + process.version + ' 上起不来：' + (text.match(/No such built-in module: [^\s']+/) || text.match(/Cannot find module '[^']+'/) || ['缺少内建模块'])[0];
        return { ok: false, env: true, out: text };
      }
      return { ok: false, out: text };
    }
  }
  return { ok: false, out: '两次都起不来进程（0xC0000142）' };
};

// 4) 反向变异：把该 commit 的补丁反着打回去（这就是「把修复撤销」）
const patch = execFileSync('git', ['-C', repo, 'format-patch', '-1', '--stdout', sha], {
  encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
});
const patchFile = path.join(work, 'reverse.patch');
fs.writeFileSync(patchFile, patch, 'utf8');

const mutate = (dir) => {
  try {
    execFileSync('git', ['-C', dir, 'apply', '-R', '--whitespace=nowarn', patchFile], { encoding: 'utf8' });
    return { ok: true };
  } catch (e) {
    return { ok: false, detail: String((e && e.message) || '') };
  }
};
const restore = (dir) => {
  try {
    execFileSync('git', ['-C', dir, 'checkout', '--', '.'], { encoding: 'utf8' });
    return { ok: true };
  } catch (e) {
    return { ok: false, detail: String((e && e.message) || '') };
  }
};

const verdict = judgeCandidate({ runAt, badDir: bad.dir, goodDir: good.dir, mutate, restore });
const stableRun = stable(runAt, good.dir, 2);

// 注意：formatRegress 是给 scanGitHistory 的结果用的（它要 candidates 数组），
// 判官结论得自己排版 —— 早先我误传过去，只得到一句「✗ 没有结果」。
const mark = (b) => (b ? '绿' : '红');
const L = [];
L.push('从 git 历史造判官 · ' + sha.slice(0, 8) + ' · 候选 ' + testRel);
for (const f of verdict.facts || []) {
  if (f.step === 'bad') L.push('  bad    ' + mark(f.pass) + '（expect 红）');
  else if (f.step === 'good') L.push('  good   ' + mark(f.pass) + '（expect 绿）');
  else if (f.step === 'mutate') L.push('  mutate ' + (f.ok ? 'ok' : 'failed: ' + f.why));
  else if (f.step === 'mutant') L.push('  mutant ' + mark(f.pass) + '（expect 红）');
}
L.push('  稳定  ' + (stableRun.ok ? '两次一致 ' + JSON.stringify(stableRun.results) : '不一致 ' + JSON.stringify(stableRun.results)));
L.push('  结论  ' + (verdict.verdict || '?') + ' —— ' + (verdict.why || ''));
console.log(L.join('\n'));

if (!argv.includes('--keep-trees')) {
  try { fs.rmSync(work, { recursive: true, force: true }); } catch {}
}
if (envWhy) {
  console.error('前置：' + envWhy);
  process.exit(3);
}
process.exit(verdict.verdict === 'verified' ? 0 : 4);
