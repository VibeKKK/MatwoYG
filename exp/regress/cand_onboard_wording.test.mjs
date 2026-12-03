// 判官：f6ece169「第一次派活被闸门挡时说人话」。
// 被 should 挡下时要说清「这是劝不是禁」并给出两条出路（--force-should / --dry-run），
// 而不是只丢一句「真要对: 加 --force-should」。
import { test } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

function refuse () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onboard-'));
  const f = path.join(dir, 't.txt');
  fs.writeFileSync(f, '回两个字：活着\n');
  const r = spawnSync(process.execPath, ['atwo.mjs', 'fanout', '--task-file', f, '--parts', '1'], {
    cwd: ROOT, encoding: 'utf8', timeout: 120000,
  });
  fs.rmSync(dir, { recursive: true, force: true });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

test('闸门挡下时明说「这不是禁止，是劝」', () => {
  const { out } = refuse();
  assert.match(out, /这不是禁止/, `没有「这不是禁止，是劝」这句：\n${out.slice(0, 500)}`);
});

test('给出两条出路：硬跑与先看它怎么跑', () => {
  const { out } = refuse();
  assert.match(out, /--force-should/, '没给硬跑的开关');
  assert.match(out, /先看它怎么跑|--dry-run/, '没给「先试跑看看」这条路');
});

test('不再只丢一句旧措辞', () => {
  const { out } = refuse();
  assert.doesNotMatch(out, /真要对: 加 --force-should/, '旧措辞还在，说明只说命令不说人话');
});

test('被挡下时不该真派活（退出码非 0）', () => {
  const { code } = refuse();
  assert.notEqual(code, 0, '闸门挡下却退 0，等于悄悄派了活');
});
