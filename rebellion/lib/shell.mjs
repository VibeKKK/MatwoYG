import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 跑一条 bash 脚本，返回 {ok, out, err, ms, timedOut}。
// 为什么统一走 bash 而不是 spawn 某个 exe：攻击样本要能被「不装 Rebellion 的人」
// 复制到终端里跑。凡是不能复制成一条 bash 的判据，都不是机械判据。
export function runBash(script, opts = {}) {
  const timeout = opts.timeoutMs || 120000;
  const t0 = Date.now();
  try {
    const out = execFileSync('bash', ['-c', script], {
      encoding: 'utf8',
      timeout,
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: Object.assign({}, process.env, opts.env || {}),
      cwd: opts.cwd || process.cwd(),
    });
    return { ok: true, out: String(out), err: '', ms: Date.now() - t0, timedOut: false };
  } catch (e) {
    const timedOut = e && (e.code === 'ETIMEDOUT' || e.signal === 'SIGTERM');
    return {
      ok: false,
      out: String((e && e.stdout) || ''),
      err: String((e && e.stderr) || (e && e.message) || e),
      code: e && e.status,
      ms: Date.now() - t0,
      timedOut,
    };
  }
}

// 临时工作区。每一次重放都在自己的空目录里，跑完就扔。
// 靶子是一份从没被碰过的副本 —— 打坏它没有任何代价，这是「先打 owta」的理由。
export function makeSandbox(tag) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rebel-' + String(tag || 'x').replace(/[^a-z0-9_-]/gi, '') + '-'));
  const world = path.join(base, 'world');
  fs.mkdirSync(world, { recursive: true });
  return {
    base,
    world,
    tmp: path.join(base, 'tmp'),
    cleanup() { try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* 清理失败不掀翻结论 */ } },
  };
}