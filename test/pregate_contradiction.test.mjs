// test/pregate_contradiction.test.mjs —— 两条来自真实事故的机械判据（2026-12-02）。
//
// 事故 1（P1）：deepseek 4.0s 就交卷，引了一堆函数名却没引「文件:行」，正文自称读过源码。
//   它被 preGate 拦下（EVIDENCE 无行号）。同一批另有真的编了行号的情况 —— 那必须由
//   refMatchCheck 按「原文 token 重叠」抓，不能只靠行号存在。
// 事故 2（P2）：qoder 交「导出 17 个」却列了 21 个名字，父审（同源）逐条读行才发现自相矛盾。
//   数量对不上是纯机械事实，不该花 20–60s 父审。
import fs from 'node:fs';
import path from 'node:path';
import { preGate, refMatchCheck, PRE } from '../lib/pregate.mjs';
import { triageOne, ROUTE } from '../lib/triage.mjs';

let pass = 0; let fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass += 1; console.log('  ✓ ' + name); }
  else { fail += 1; console.log('  ✗ ' + name + (detail ? '　' + detail : '')); }
}

const CWD = path.resolve(import.meta.dirname, '..');

console.log('[P2] 自称 N 个却列出 M 个 → 机械闸门直接 REVISE');
{
  const kids = [
    { id: 'c17', answer: '共导出 17 个函数：looksPlaceholder, looksIncomplete, looksStatusOnly, looksChannelError, classifyChannelError, nextLaneAction, withHardTimeout, parseLane, normalizeChannel, laneDef, laneCanRead, laneReady, resolveAsk, suggestLane, freeLaneIds, laneIds, planLanes, describePlan, resolveLaneId, LANE_ALIAS, AUTO_LANES', evidence: 'lib/lanes.mjs:237 —— export const LANE_DEFS' },
    { id: 'cok', answer: '共导出 3 个函数：planLanes, describePlan, resolveAsk', evidence: 'lib/lanes.mjs:462 —— export function planLanes' },
    { id: 'chint', answer: '至少 17 个函数，其中有 a1, b2, c3, d4, e5, f6, g7, h8, i9', evidence: 'lib/lanes.mjs:462 —— export function planLanes' },
  ];
  const a = preGate(kids[0]);
  ok('17 比 21 对不上 → REVISE', a.verdict === PRE.revise && /数量对不上/.test(a.reason || ''), JSON.stringify(a).slice(0, 120));
  ok('理由里写明两个数（17 与 20）', /17/.test(a.reason || '') && /20/.test(a.reason || ''), a.reason);
  const b = preGate(kids[1]);
  ok('3 比 3 对得上 → 放行到 defer', b.verdict === PRE.defer, JSON.stringify(b).slice(0, 90));
  const c = preGate(kids[2]);
  ok('「至少 N 个」是保守表述，不判死', c.verdict === PRE.defer, JSON.stringify(c).slice(0, 90));
}

console.log('[P1] 引了行号但原文对不上 → refMatch 抓（不是靠父审）');
{
  const real = fs.readFileSync(path.join(CWD, 'lib/lanes.mjs'), 'utf8').split(/\r?\n/);
  const lineNo = real.findIndex((l) => /^export function planLanes/.test(l)) + 1;
  ok('夹具前提：planLanes 真在第 ' + lineNo + ' 行', lineNo > 0);

  const honest = { id: 'h', answer: '负责编队', evidence: 'lib/lanes.mjs:' + lineNo + ' —— export function planLanes(parts, opts) {' };
  const faked = { id: 'f', answer: '负责读答案', evidence: 'lib/lanes.mjs:' + lineNo + ' —— 这里是读取 trae 页面答案的选择器 p.markdown-p' };
  const ghost = { id: 'g', answer: '负责编队', evidence: 'lib/lanes.mjs:999999 —— export function planLanes' };

  const rh = refMatchCheck(honest, { cwd: CWD });
  ok('如实引原文 → 没有被判零重叠', !(rh.refMatch && rh.refMatch.zero > 0), JSON.stringify(rh.refMatch && rh.refMatch.detail).slice(0, 120));
  const rf = refMatchCheck(faked, { cwd: CWD });
  ok('行号存在但内容不符 → 抓到零重叠', rf.refMatch && rf.refMatch.zero > 0, JSON.stringify(rf.refMatch && rf.refMatch.detail).slice(0, 140));
  const rg = refMatchCheck(ghost, { cwd: CWD });
  ok('行号越界 → 记 missing 而不是放过', rg.refMatch && rg.refMatch.missing > 0, JSON.stringify(rg.refMatch).slice(0, 120));
}

console.log('[P1b] 连「文件:行」都不给 → preGate 拦，不进父审');
{
  const lazy = { id: 'lz', answer: 'lanes.mjs 是编队层，导出 19 个函数', evidence: '我读过了，没问题' };
  const g = preGate(lazy);
  ok('没有行号 → REVISE', g.verdict === PRE.revise && /没有「文件:行」/.test(g.reason || ''), g.reason);
  const t = triageOne(lazy, { cwd: CWD });
  ok('triage 直接 reject，不浪费父审', t.route === ROUTE.reject, JSON.stringify(t).slice(0, 120));
}

console.log('');
console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
