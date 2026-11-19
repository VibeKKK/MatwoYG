// `--agent` 与 `--lanes` 同义（2026-11-19）。用户按 atwo go 的习惯敲 --agent，
// fanout 原来直接报「不认识的参数」——同一个概念两个名字，必然敲错。
// 只测「被接受 + 编队生效」，不真派活（--dry-run）。
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ATWO = path.join(ROOT, 'atwo.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-agent-alias-'));
const taskFile = path.join(tmp, 't.md');
fs.writeFileSync(taskFile, '# 一件小事\n只在 lib/ 下加一行注释，不要改逻辑。\n', 'utf8');

const run = (args) =>
  spawnSync(process.execPath, [ATWO, 'fanout', '--task-file', taskFile, ...args, '--dry-run'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 120000,
    env: { ...process.env, ATWO_TTFB_MS: '0', DEEPSEEK_DISABLE: '1' },
  });

let pass = 0;
const fails = [];
const ok = (cond, name) => {
  if (cond) {
    pass += 1;
    console.log('  ✓ ' + name);
  } else {
    fails.push(name);
    console.log('  ✗ ' + name);
  }
};

// 1) --agent 被接受，且编队里出现该通道
{
  const r = run(['--agent', 'deepseek']);
  const out = (r.stdout || '') + (r.stderr || '');
  ok(!out.includes('不认识的参数'), '--agent 不再被 checkFlags 拒');
  ok(/编队\s+deepseek/.test(out), '--agent deepseek 真的进了编队（不是被静默忽略）');
  ok(r.status === 0, '退出码 0（dry-run 不该失败）');
}

// 2) --lanes 行为不变（回归）
{
  const r = run(['--lanes', 'deepseek']);
  const out = (r.stdout || '') + (r.stderr || '');
  ok(/编队\s+deepseek/.test(out), '--lanes deepseek 仍然生效（没被别名改动弄坏）');
}

// 3) 两个都给时 --agent 赢
{
  const r = run(['--agent', 'deepseek', '--lanes', 'codebuddy']);
  const out = (r.stdout || '') + (r.stderr || '');
  ok(/编队\s+deepseek/.test(out), '两个都给时以 --agent 为准');
}

fs.rmSync(tmp, { recursive: true, force: true });

console.log('');
if (fails.length) {
  console.log('fanout_agent_alias: ' + pass + ' passed / ' + fails.length + ' failed');
  console.log('失败项：' + fails.join(' | '));
  process.exitCode = 1;
} else {
  console.log('fanout_agent_alias: ' + pass + ' passed / 0 failed');
}
