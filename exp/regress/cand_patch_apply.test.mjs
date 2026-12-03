// 判官：967654a7 feat(patch): --apply —— 出了 patch 就自己合进工作区
// 形态：CLI 夹具（修复没有可 import 的接缝，行为全在参数解析）
// 判据：--apply 被 patch 认识（不得报「不认识的参数」）；且 dry-run 仍然明确没派活
//       —— 不能因为多了 --apply 就把 dry-run 变成真干。
import test from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';

const ROOT = process.cwd();

function patchDryRun (extra) {
  const r = spawnSync(process.execPath, ['atwo.mjs', 'patch', '占位', '--dry-run', '--json', ...extra], {
    cwd: ROOT, encoding: 'utf8',
  });
  return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

test('--apply 是 patch 认识的开关（不许报不认识的参数）', () => {
  const r = patchDryRun(['--apply']);
  assert.equal(r.status, 0, r.out);
  assert.doesNotMatch(r.out, /不认识的参数/, r.out);
  assert.doesNotMatch(r.out, /unknown (flag|option)/i, r.out);
});

test('带 --apply 的 dry-run 仍然不派活、不写盘', () => {
  const r = patchDryRun(['--apply']);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /dry-run：没有建副本、没有派活、没有写盘/, r.out);
});

test('不带 --apply 时 dry-run 行为一致（默认不改主仓库）', () => {
  const r = patchDryRun([]);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /dry-run：没有建副本、没有派活、没有写盘/, r.out);
});
