// 判官：大段 --json 输出必须完整落地。
// 2026-12-08 首次公开 CI 上 manifest --json 被截断两次，都只在 Linux 的管道上出现：
//   第一次截在 124086 字符（Linux 管道 + 紧接着 process.exit，尾巴没冲出去）；
//   第二次恰好截在 65536 字节（同步写撞上非阻塞管道 → EAGAIN → 退回异步写）。
// Windows 上管道是同步写，永远复现不出来 —— 所以这个用例只在 POSIX 上真跑，别处明确说「没验」。
import { test } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const POSIX = process.platform !== 'win32';

test('读者慢的时候，manifest --json 依然完整（能 JSON.parse）', { skip: POSIX ? false : 'Windows 管道是同步写，复现不出这个截断' }, () => {
  // 下游先睡 2 秒再读：管道 64KB 灌满，写的人必须自己等（EAGAIN 重试），不能丢字节
  const sh = spawnSync('/bin/sh', ['-c', 'node atwo.mjs manifest --json | (sleep 2; cat)'], {
    cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 64 * 1024 * 1024,
  });
  const out = String(sh.stdout || '');
  const err = String(sh.stderr || '');
  assert.equal(sh.status, 0, '管道退出码应为 0，实得 ' + sh.status + ' stderr=' + err.slice(0, 300));
  const m = out.match(/\{[\s\S]*\}/);
  assert.ok(m, '输出里找不到 JSON 信封：' + out.slice(0, 200));
  let parsed = null;
  try { parsed = JSON.parse(m[0]); } catch (e) { assert.fail('JSON 被打断：' + e.message + '（共 ' + out.length + ' 字符）'); }
  assert.equal(parsed.data.manifest.contract, 'atwo-manifest/1', 'contract 应为 atwo-manifest/1');
  // 体积本身就是判据：截断过的输出会明显变小（完整约 170483 字节）
  const bytes = Buffer.byteLength(out, 'utf8');
  assert.ok(bytes > 165000, '输出只有 ' + bytes + ' 字节，明显被截断（完整约 170483 字节）');
});