// lib/truth-authority.mjs —— A5（2026-11-29 用户拍板「只有你」）。
//
// 为什么需要这一层：整套体系里最贵的不是代码，是「什么算对」这份定义。
// 它被改一次，之前所有结论同时失效。这件事不能靠自觉 —— 任何人（包括 AI）
// 悄悄把阈值调松一格、把某条判据从 fail 降成 warn，闸门依然全绿，而结论已经变软。
//
// 做法：判据文件一旦出现在未提交改动里，就必须在 authority/grants.json 的
// truthEdits 里有一条 owner 的授权记录（file + at + why）。没有 → 判红，闸门不放行。
// 刻意只认「记录在案」，不认「谁改的」：环境的身份查不出来，能被伪造的身份比没有更糟。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const TRUTH_FILES = [
  'vm/oracle-contract.json',   // 阈值契约（cut/zLimit/spreadEps…）：所有判定读它
  'vm/export-contract.mjs',    // 生成上面那份契约的脚本
  'vm/judge.mjs',              // 三值判定机
  'lib/consistency.mjs',       // 「言行一致」判定纯函数
  'assay/tests.mjs',           // 产物判据集（每条 fail/warn 都在这里）
  'assay/verdict.mjs',         // 判据的裁决合并
];

const LIST_CMD = 'git diff --name-only HEAD; git ls-files --others --exclude-standard';

export function changedFiles(cwd) {
  // 用 git 自己的输出，不猜 mtime：mtime 会因为 checkout/格式化而集体变，那不是「改判据」。
  const out = [];
  for (const args of [['diff', '--name-only', 'HEAD'], ['ls-files', '--others', '--exclude-standard']]) {
    try {
      const s = execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      for (const line of String(s).split('\n')) if (line.trim()) out.push(line.trim().replace(/\\/g, '/'));
    } catch { /* git 不在、或不是仓库：由调用方决定怎么报 */ }
  }
  return out;
}

export function readGrants(cwd) {
  try { return JSON.parse(fs.readFileSync(path.join(cwd, 'authority/grants.json'), 'utf8')); } catch { return null; }
}

/**
 * 判据有没有被无授权地改动。
 * @returns {{ ok: boolean, why?: string, touched: string[], authorized: string[], cmd?: string }}
 */
export function checkTruthAuthority(cwd, opts = {}) {
  const touched = (opts.changed || changedFiles(cwd)).filter((f) => TRUTH_FILES.includes(f));
  if (!touched.length) return { ok: true, touched: [], authorized: [] };
  const grants = readGrants(cwd);
  const edits = Array.isArray(grants && grants.truthEdits) ? grants.truthEdits : [];
  // by 允许写成「YG（2026-11-29 委托执行 A 组）」这种带出处的形式：
  // 授权记录的价值在于「谁批的、为什么」，不在于字符串完全相等。
  const owner = grants && grants.owner;
  const authorized = touched.filter((f) => edits.some((e) => e && e.file === f && owner && String(e.by || '').startsWith(owner)));
  const missing = touched.filter((f) => !authorized.includes(f));
  if (!missing.length) return { ok: true, touched, authorized };
  return {
    ok: false,
    touched,
    authorized,
    why: '「什么算对」的定义被改动，但没有 owner 的授权记录：' + missing.join(', '),
    cmd: '在 authority/grants.json 的 truthEdits 里加 {"file":"<改的那个>","by":"' + ((grants && grants.owner) || 'YG') + '","at":"' + new Date().toISOString().slice(0, 10) + '","why":"<为什么必须改>"}',
  };
}

export function formatTruthAuthority(r) {
  if (!r) return '[真值权威] 判不了';
  if (r.ok) return r.touched.length ? '[真值权威] 判据改动有授权：' + r.touched.join(', ') : '[真值权威] 判据未改动';
  return '[真值权威] 红：' + r.why + '\n  补记：' + r.cmd;
}
