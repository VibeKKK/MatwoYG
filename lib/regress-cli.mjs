// lib/regress-cli.mjs —— `atwo regress`：把「从 git 历史造判官」变成能跑的一条命令。
//
// 两个子命令：
//   scan  [--limit N]                扫历史：哪些 commit 改了源码却没改测试（= 没留下尺子）
//   judge <sha> --cmd "<命令>"       真判：坏树红 / 好树绿 / 把修复反变异回去必须再红
//
// 为什么判据要三条而不是两条：只有「坏红好绿」挡不住「测试本来就不稳」和
// 「测试根本没盯住这个 bug」——加一条变异再红，才把「这条尺子量的是这个 bug」钉住。
//
// 隔离：两棵树都用 git worktree 建在 .atw/regress/ 下，跑完 --force 删掉，不动主工作树。

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { scanGitHistory, exportTree, judgeCandidate, formatRegress } from './regress.mjs';

function takeOpt(args, name) {
  const list = Array.isArray(args) ? args : [];
  for (let i = 0; i < list.length; i += 1) {
    const a = String(list[i]);
    if (a === name) return list[i + 1] === undefined ? '' : String(list[i + 1]);
    if (a.startsWith(name + '=')) return a.slice(name.length + 1);
  }
  return '';
}

function rmTree(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 删不掉就留着，报告里会说 */ }
}

function run(cmd, dir, timeoutMs) {
  const r = spawnSync(cmd, { cwd: dir, shell: true, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  return { ok: r.status === 0, code: r.status, out: String(r.stdout || '') + String(r.stderr || '') };
}

export function makeRegressVerb({ cwd, EXIT } = {}) {
  const ex = EXIT || {};
  const okCode = ex.ok === undefined ? 0 : ex.ok;
  const redCode = ex.accept === undefined ? 4 : ex.accept;
  const usageCode = ex.usage === undefined ? 2 : ex.usage;

  return function cmdRegress(args = [], RESULT = { data: {} }) {
    // 判官量的是「当前站在哪个仓库里」，所以默认取 process.cwd()，不是 atwo 自己的安装目录；
    // --repo 只是显式指到别的仓库（自测用临时仓库时必需）。
    const root = String(takeOpt(args, '--repo') || '') || process.cwd();
    const asJson = args.includes('--json');
    const sub = String(args[0] || 'scan');

    if (sub === 'scan' || sub === 'list') {
      const limit = Number(takeOpt(args, '--limit')) || 120;
      const r = scanGitHistory(root, { limit });
      RESULT.data = { regress: r };
      // --json 的包装由 atwo.mjs 主函数统一做（它会打 {ok,verb,exitCode,data,log}），
      // 这里再写一份裸 JSON 会变成「两个 JSON 拼一起」，下游 parse 直接失败（踩过）。
      if (!asJson) console.log(formatRegress(r));
      return r.ok ? okCode : redCode;
    }

    if (sub !== 'judge') {
      if (!asJson) console.log(['用法：', '  atwo regress scan [--limit N] [--repo DIR] [--json]', '  atwo regress judge <sha> --cmd "<在树里跑的命令>" [--timeout ms] [--repo DIR] [--json]'].join(String.fromCharCode(10)));
      return usageCode;
    }

    const sha = String(args[1] || '').trim();
    const cmd = takeOpt(args, '--cmd');
    const timeoutMs = Number(takeOpt(args, '--timeout')) || 180000;
    if (!sha || !cmd) {
      if (!asJson) console.log('judge 需要两个参数：一个 commit 和一条要在树里跑的命令（--cmd）。');
      return usageCode;
    }

    const tmpRoot = path.join(root, '.atw', 'regress');
    fs.mkdirSync(tmpRoot, { recursive: true });
    const tag = sha.slice(0, 8) + '-' + Date.now().toString(36);
    const badTree = exportTree(root, sha + '^', path.join(tmpRoot, tag + '-bad'));
    if (!badTree.ok) {
      RESULT.data = { regress: { ok: false, why: badTree.why } };
      if (!asJson) console.log('✗ 建不出坏树：' + badTree.why);
      return redCode;
    }
    const goodTree = exportTree(root, sha, path.join(tmpRoot, tag + '-good'));
    if (!goodTree.ok) {
      rmTree(path.join(tmpRoot, tag + '-bad'));
      RESULT.data = { regress: { ok: false, why: goodTree.why } };
      if (!asJson) console.log('✗ 建不出好树：' + goodTree.why);
      return redCode;
    }

    // 反变异：把这次修复反向应用回好树 —— 树回到「坏」的形状，但文件夹里是干净 checkout。
    const mutate = (dir) => {
      const r = spawnSync('git', ['-C', dir, 'revert', '--no-commit', '--no-edit', sha], { encoding: 'utf8', timeout: 60000 });
      if (r.status !== 0) return { ok: false, why: '反向应用修复失败：' + String(r.stderr || '').trim().slice(0, 120) };
      return { ok: true };
    };
    const restore = (dir) => {
      spawnSync('git', ['-C', dir, 'revert', '--abort'], { encoding: 'utf8', timeout: 60000 });
      spawnSync('git', ['-C', dir, 'reset', '--hard', 'HEAD'], { encoding: 'utf8', timeout: 60000 });
      spawnSync('git', ['-C', dir, 'clean', '-fd'], { encoding: 'utf8', timeout: 120000 });
    };

    const result = judgeCandidate({
      runAt: (dir) => run(cmd, dir, timeoutMs),
      badDir: badTree.dir,
      goodDir: goodTree.dir,
      mutate,
      restore,
    });

    // 收工：两棵树都拆掉（主工作树从头到尾没被碰过）
    spawnSync('git', ['-C', root, 'worktree', 'remove', '--force', goodTree.dir], { encoding: 'utf8', timeout: 120000 });
    spawnSync('git', ['-C', root, 'worktree', 'remove', '--force', badTree.dir], { encoding: 'utf8', timeout: 120000 });
    // exportTree 会在 destRoot 下面再套一层 rev 目录，所以清理要按 destRoot 删，不能只删 dirname 一次。
    rmTree(path.join(tmpRoot, tag + '-bad'));
    rmTree(path.join(tmpRoot, tag + '-good'));
    spawnSync('git', ['-C', root, 'worktree', 'prune'], { encoding: 'utf8', timeout: 60000 });

    result.sha = sha;
    result.cmd = cmd;
    RESULT.data = { regress: result };
    if (asJson) return result.ok ? okCode : redCode;
    const mark = result.ok ? '✓' : '✗';
    console.log(mark + ' ' + sha.slice(0, 8) + ' · ' + result.verdict + '：' + result.why);
    for (const f of result.facts || []) {
      const label = f.step === 'bad' ? '坏树上跑（要红）' : f.step === 'good' ? '好树上跑（要绿）' : f.step === 'mutate' ? '反变异' : '变异后再跑（要红）';
      const state = f.pass === undefined ? (f.ok ? '成' : '没成') : (f.pass ? '绿' : '红');
      console.log('  ' + label + '：' + state + (f.why ? ' · ' + f.why : ''));
    }
    return result.ok ? okCode : redCode;
  };
}
