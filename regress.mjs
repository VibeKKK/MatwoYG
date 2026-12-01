#!/usr/bin/env node
// regress.mjs —— 「从 git 历史造判官」的命令行入口（2026-12-01）
//
// 为什么先做成独立入口而不是 atwo 动词：加动词会让 contract_freeze 红（FROZEN 表要同步），
// 那边属于「只修不增」的登记流程；这条线还在验矿阶段，先让自己随时能用，别卡在流程上。
//
// 用法：
//   node regress.mjs --limit 120              扫历史，列出候选矿
//   node regress.mjs --limit 120 --json       给机器吃
//   node regress.mjs --limit 120 --export 3   把前 3 条的 commit^ 导出成独立树（供判官跑红）
//
// 判据（判官必须同时满足，缺一条都不算尺子）：
//   ① 候选测试在 commit^ 上红   ② 在 commit 上绿   ③ 把修复反向变异回去必须再红
//   ④ 连跑两次结果一致（挡 flaky）

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanGitHistory, exportTree, formatRegress, REGRESS_CONTRACT } from './lib/regress.mjs';

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const arg = (name, dflt) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt;
};

const repo = path.resolve(arg('--repo', process.cwd()));
const limit = Number(arg('--limit', '120')) || 120;
const exportN = Number(arg('--export', '0')) || 0;
const json = has('--json');

const scan = scanGitHistory(repo, { limit });
if (!scan.ok) {
  console.error('✗ ' + scan.why);
  process.exit(3);
}

if (json) {
  process.stdout.write(JSON.stringify({ contract: REGRESS_CONTRACT, repo, ...scan }, null, 2) + '\n');
} else {
  console.log(formatRegress(scan));
}

if (exportN > 0 && scan.candidates.length) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'regress-trees-'));
  console.log('\n导出对比树到 ' + root);
  for (const c of scan.candidates.slice(0, exportN)) {
    const bad = exportTree(repo, c.sha + '^', root);
    const good = exportTree(repo, c.sha, root);
    console.log('  · ' + c.sha.slice(0, 8)
      + (bad.ok ? '  ^=OK' : '  ^=FAIL(' + bad.why + ')')
      + (good.ok ? '  =OK' : '  =FAIL(' + good.why + ')'));
  }
  console.log('\n下一步：把候选测试丢进 bad/good 两棵树里跑，红→绿→变异再红，才收这条矿。');
}
