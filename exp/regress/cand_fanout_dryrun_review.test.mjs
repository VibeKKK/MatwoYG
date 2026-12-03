// 判官：782fa79f「试跑就告诉你父审是谁、是不是异源」。
// 修复前 --dry-run 只说「父审模型 通道默认」，跑到一半才知道会不会自审。
// 这里只认一件事：dry-run 的输出里必须已经有「父审通道 <名字> · 异源/同源」。
import { test } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

function dryRun () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dryrun-'));
  const taskFile = path.join(dir, 'task.txt');
  fs.writeFileSync(taskFile, '只回两个字：活着\n');
  const r = spawnSync(process.execPath, ['atwo.mjs', 'fanout', '--task-file', taskFile, '--dry-run', '--parts', '1', '--lanes', 'deepseek'], {
    cwd: ROOT, encoding: 'utf8', timeout: 120000,
  });
  fs.rmSync(dir, { recursive: true, force: true });
  return (r.stdout || '') + (r.stderr || '');
}

test('dry-run 就写明父审通道与是否异源', () => {
  const out = dryRun();
  assert.match(out, /父审通道\s+\S+\s+·\s+(异源|同源)/, `输出里没有父审通道与同源/异源判定：\n${out.slice(0, 600)}`);
});

test('异源时必须点名它避开了哪个主力', () => {
  const out = dryRun();
  if (/父审通道\s+\S+\s+·\s+异源/.test(out)) {
    assert.match(out, /异源（已避开主力 deepseek）/, `异源却没写避开了谁：\n${out.slice(0, 600)}`);
  }
});

test('dry-run 不许真的派活', () => {
  const out = dryRun();
  assert.match(out, /真要跑就去掉 --dry-run/);
});
