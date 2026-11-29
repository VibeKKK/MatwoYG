#!/usr/bin/env node
// 欠账 B1 的回归：任务文本里粘着开关（"--inline-files lib/gate.mjs"）时必须剥出来当选项，
// 而不是当成任务的一部分发给子会话。实测坑：落成「只回一句 ok --inline-files lib/gate.mjs」，
// 子会话会去读那句 flag 并把「--inline-files」当任务的一部分回答。
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
let pass = 0;
const run = (args) => spawnSync(process.execPath, [path.join(ROOT, 'atwo.mjs'), 'fanout', ...args], {
  cwd: ROOT, encoding: 'utf8', timeout: 120000,
});

// 1. 粘着 --inline-files 时：任务只剩那句话，提示里说剥掉了什么
{
  const r = run(['只回一句 ok --inline-files lib/gate.mjs', '--lanes', 'ollama', '--parts', '1', '--dry-run']);
  assert.strictEqual(r.status, 0, '试跑应当成功：' + r.stderr);
  const taskLine = (r.stdout.split('\n').find((l) => l.includes('任务')) || '').trim();
  assert.match(taskLine, /只回一句 ok$/, '任务行不该带 flag：' + taskLine);
  assert.ok(!taskLine.includes('--inline-files'), '任务行还带着 flag：' + taskLine);
  assert.match(r.stderr, /粘着开关/, '必须留一行提示说剥掉了什么');
  pass++;
}

// 2. 显式 --inline-files 优先：文本里粘的那份丢掉，实际生效的是显式给的那个
{
  const r = run(['只回一句 ok --inline-files lib/gate.mjs', '--lanes', 'ollama', '--parts', '1', '--inline-files', 'lib/check.mjs', '--dry-run']);
  assert.strictEqual(r.status, 0, '试跑应当成功：' + r.stderr);
  assert.match(r.stderr, /lib\/gate\.mjs/, '提示里要写出被剥掉的是哪一份');
  pass++;
}

// 3. 任务文本只剩开关时不能瞎跑：明说「只剩开关了」，退出码 2
{
  const r = run(['--inline-files lib/gate.mjs', '--lanes', 'ollama', '--dry-run']);
  assert.strictEqual(r.status, 2, '只剩开关时应当按用法错退出，实际 ' + r.status);
  // 上游还有一层「不认识的参数」守卫会先开口，两种说法都算拦住了；关键是不要瞎派活。
  assert.match(r.stderr + r.stdout, /只剩开关|不认识的参数/, '要明说剥完是空的');
  pass++;
}

console.log('salvage 全部通过（' + pass + ' 组）');
