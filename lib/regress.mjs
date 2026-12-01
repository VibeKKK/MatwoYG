// lib/regress.mjs —— 从 git 历史造判官（2026-12-01）
//
// 为什么需要它：quarry seam 只能找「已有测试」的单元，owta mine 只是「用已有的尺子量」。
// 真实仓库里大量 bug 是「改了代码、没补测试」，这类修复本身就是一条机器可验证的事实：
//   commit^ 上坏、commit 上好。
// 于是可以自动生成判官：候选测试必须在 commit^ 红、在 commit 绿、把修复反向变异回去必须再红。
//
// 本模块只做「找矿 + 造两棵树 + 判红绿 + 变异闸」，不做生成（生成交给 owta 进化环 / 子会话）。

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const REGRESS_CONTRACT = 'atwo-regress/1';

function git(repo, args, opts = {}) {
  const r = spawnSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    timeout: opts.timeout || 60000,
    maxBuffer: 32 * 1024 * 1024,
  });
  return { ok: r.status === 0, out: String(r.stdout || ''), err: String(r.stderr || '').trim() };
}

/** 扫历史：改了源码却没改测试的 commit —— 这些是「可能有 bug、但没留下尺子」的修复。 */
export function scanGitHistory(repo, { limit = 200, srcDirs = ['lib'], testDirs = ['test'], since = '' } = {}) {
  const args = ['log', '--no-merges', '-' + Number(limit), '--pretty=COMMIT%x09%H%x09%ad%x09%s'];
  if (since) args.push('--since=' + since);
  const r = git(repo, args);
  if (!r.ok) return { ok: false, why: 'git log 失败：' + (r.err || '未知'), candidates: [] };

  const src = srcDirs.map((d) => d.replace(/\/?$/, '/'));
  const tst = testDirs.map((d) => d.replace(/\/?$/, '/'));
  const candidates = [];

  for (const line of r.out.split('\n')) {
    if (!line.startsWith('COMMIT\t')) continue;
    const [, sha, date, subject] = line.split('\t');
    const files = git(repo, ['show', '--pretty=format:', '--name-only', sha]);
    const list = files.out.split('\n').map((x) => x.trim()).filter(Boolean);
    const touchedSrc = list.filter((f) => src.some((d) => f.startsWith(d)) || /^(index|main|atwo)\.m?js$/.test(f));
    const touchedTest = list.some((f) => tst.some((d) => f.startsWith(d)));
    if (!touchedSrc.length || touchedTest) continue;
    if (/^(chore|docs|style)\b/i.test(subject)) continue;
    candidates.push({ sha, date, subject, files: touchedSrc, hasParent: true });
  }

  return { ok: true, contract: REGRESS_CONTRACT, scanned: limit, candidates };
}

/** 把某个 commit 的「修复前」导出到独立目录，供判官跑红。 */
export function exportTree(repo, rev, destRoot) {
  const dir = path.join(destRoot, String(rev).replace(/[^\w.-]/g, '_'));
  fs.mkdirSync(dir, { recursive: true });
  const r = spawnSync('git', ['-C', repo, 'worktree', 'add', '--detach', dir, rev], {
    encoding: 'utf8',
    timeout: 180000,
  });
  if (r.status !== 0) return { ok: false, dir, why: 'worktree add 失败：' + String(r.stderr || '').trim() };
  return { ok: true, dir };
}

/** 判官：候选测试必须在坏版本红、好版本绿、变异后再次红 —— 三条缺一条都不算尺子。 */
export function judgeCandidate({
  runAt,          // (dir) => { ok, out, err }  在给定目录跑一次候选测试
  badDir,         // commit^ 的树
  goodDir,        // commit 的树
  mutate,         // (dir) => { ok, why } 把修复反向变异回去
  restore,        // (dir) => void 还原本体文件
} = {}) {
  const facts = [];
  const bad = runAt(badDir);
  facts.push({ step: 'bad', pass: bad.ok, out: String(bad.out || '').slice(0, 400) });
  if (bad.ok) return { ok: false, verdict: 'no-gradient', why: '坏版本上也通过 —— 这条题没有梯度', facts };

  const good = runAt(goodDir);
  facts.push({ step: 'good', pass: good.ok, out: String(good.out || '').slice(0, 400) });
  if (!good.ok) return { ok: false, verdict: 'good-also-red', why: '好版本上也红 —— 红的原因不是这个 bug', facts };

  const m = mutate(goodDir);
  facts.push({ step: 'mutate', ok: !!(m && m.ok), why: m && m.why });
  if (!m || !m.ok) return { ok: false, verdict: 'mutate-failed', why: '变异没做成：' + ((m && m.why) || '未知'), facts };

  const after = runAt(goodDir);
  facts.push({ step: 'mutant', pass: after.ok });
  try { if (restore) restore(goodDir); } catch { /* 还原失败不影响判定，但树会脏 */ }

  if (after.ok) return { ok: false, verdict: 'cheat', why: '把修复变异回去测试仍然绿 —— 这条测试没盯住那个 bug（作弊或太弱）', facts };
  return { ok: true, verdict: 'verified', why: '红 → 绿 → 变异再红：这条测试盯住了那个 bug', facts };
}

/** 稳定性：同一棵树连跑两次，结果必须一致（挡 flaky）。 */
export function stable(runAt, dir, times = 2) {
  const res = [];
  for (let i = 0; i < times; i += 1) res.push(!!runAt(dir).ok);
  return { ok: res.every((x) => x === res[0]), results: res };
}

export function formatRegress(result) {
  const L = [];
  if (!result || !result.ok) { L.push('✗ ' + ((result && result.why) || '没有结果')); return L.join('\n'); }
  L.push('从 git 历史找矿：扫 ' + (result.scanned || 0) + ' 个 commit，' + result.candidates.length + ' 条「改了源码但没改测试」');
  for (const c of result.candidates.slice(0, 12)) {
    L.push('  · ' + c.sha.slice(0, 8) + '  ' + c.date.slice(0, 10) + '  ' + String(c.subject).slice(0, 56));
  }
  if (result.candidates.length === 0) L.push('  （这一批没有候选：说明这段时间的改动都带了测试，或者都在文档/配置上）');
  return L.join('\n');
}
