// 红点回头：把「闸门红了」变成一个会自己转一圈的环。
//
// 它只做机器能判的那一半：取红点原文 → 出任务书 →（可选）派活 → 复诊 → 判有没有改善。
// 它刻意不做两件事：
//   1. 不改尺子。让它改闸门/断言/契约，三分钟就能全绿 —— 这是唯一必须焊死的闸。
//   2. 不无上限地转。没有上限的自动完善一定优化「它自己觉得像做完了」。
//
// 退出码：0 绿了 · 4 还在红（跑成了但结论是红）· 6 内部错。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { runGate } from './gate.mjs';

export const REDLOOP_CONTRACT = 'atwo-redloop/1';
export const MAX_ROUNDS = 3;

// 尺子：这些文件一旦在本轮被改动，就不是「修好了」，是「把题改了」。
// 判据放文件而不是靠提示词 —— 提示词是劝，文件清单是拦。
export const RULER_FILES = [
  'lib/gate.mjs',
  'assay/tests.mjs',
  'vm/oracle-contract.json',
  'lib/pregate.mjs',
  'lib/should.mjs',
];
export const RULER_PREFIX = ['test/'];

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 12);

// 红点 = 「哪一步红了 + 它自己怎么说的」。key 用来判「两轮是不是同一个红」，
// 所以 key 里不能带耗时/时间戳这类每轮都变的东西。
export function redPointsOf(gate) {
  const bad = ((gate && gate.steps) || []).filter((s) => !s.ok && !s.skip);
  return bad.map((s) => {
    const detail = String(s.detail || '').replace(/\d+ms/g, '').replace(/\s+/g, ' ').trim();
    return { step: s.name, detail, key: sha(s.name + '|' + detail.slice(0, 160)) };
  });
}

// 红点 → 可派的任务书。三条必须写进去：红在哪、别改什么、交付后怎么算绿。
export function taskFromRed(red, opts = {}) {
  if (!red || !red.length) return null;
  const lines = ['闸门红了，请只修让它红的那件事：'];
  for (const r of red) lines.push('- [' + r.step + '] ' + r.detail.slice(0, 400));
  lines.push('');
  lines.push('不许改：' + RULER_FILES.join('、') + '，也不许改 test/ 下的断言。');
  lines.push('改断言让它变绿 = 把题改了，这一轮会被回滚、并记成「改尺子」。');
  if (opts.allowWrite) lines.push('可以改实现文件；改完必须 node --check 通过。');
  else lines.push('这一轮只出「该怎么改」的具体方案（文件:行号 + 改法），不要动手。');
  return lines.join(String.fromCharCode(10));
}

// 尺子有没有被碰：只看 git 里改过的路径，不看内容 —— 内容比对会被行尾/格式化噪音淹掉。
//
// 2026-12-01 实测：一个「改 lib/bootstrap.mjs + 新建 test/xxx.test.mjs」的正常活被判
// ruler-touched 拦下，补丁被丢进 .atw/patches/*-rejected-*.patch。加测试不是改题，
// 那是误拦 —— 起因是老实现 line.slice(3) 把 git status 的两个状态字符一起丢了，
// 「新建一个测试文件」和「改一个已有测试」在它眼里长得一模一样。
// 现在保留状态字符分情况判：新建测试放行，改/删已有测试照拦。
// 不设「有测试被动过就全拦」：patch 副本会叠上主仓库未提交改动，
// 那样等于只要别人改过测试，这边新建测试就永远被拦（2026-12-02 实测 45s 白跑）。
// 删/改已有测试本身就会被拦，不需要第二道。
export function rulerTouched(cwd) {
  let out = '';
  try {
    out = execFileSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch { return []; }
  const rows = String(out).split(String.fromCharCode(10)).filter(Boolean).map((line) => ({
    status: line.slice(0, 2),
    rel: line.slice(3).trim().replace(/^"|"$/g, '').replace(/\\/g, '/'),
  })).filter((r) => r.rel);
  const underTest = (rel) => RULER_PREFIX.some((p) => rel.startsWith(p));
  const brandNew = (s) => s === '??' || s.trim() === 'A';
  const touched = [];
  for (const r of rows) {
    if (RULER_FILES.includes(r.rel)) { touched.push(r.rel); continue; }
    if (!underTest(r.rel)) continue;
    // 删/改已有测试照拦（!brandNew 为真）；新建的放行。
    // 不另设「有测试被动过就全拦」—— 副本会叠上主仓库未提交改动，那样会恒拦。
    if (!brandNew(r.status)) touched.push(r.rel);
  }
  return touched;
}

// 主循环。dispatch 是注入的（缺省 null = 只出任务书，不派活）——
// 自动改文件的权力不该是这个模块的缺省行为。
export function runRedloop(opts = {}) {
  const cwd = opts.cwd || process.cwd();
  const maxRounds = Math.max(1, Math.min(Number(opts.rounds) || MAX_ROUNDS, 9));
  const gateOpts = { cwd, skipTests: opts.skipTests !== false, files: opts.files };
  const dispatch = opts.dispatch || null;
  // 已经跑过一次闸门的人（比如 atwo done 判红那一刻）没必要再跑一遍：
  // 全量测试一轮 500s，重跑一次只是把同一个红点重新算出来。
  // 只在第 1 轮采纳，之后每轮必须真跑 —— 否则复诊看的还是旧账。
  const firstGate = opts.firstGate || null;
  const history = [];
  let stopReason = null;
  let prevKeys = null;
  const startedAt = new Date().toISOString();

  for (let round = 1; round <= maxRounds; round++) {
    const gateBefore = (round === 1 && firstGate) ? firstGate : runGate(gateOpts);
    const red = redPointsOf(gateBefore);
    if (!red.length) { history.push({ round, gate: { ok: true, ms: gateBefore.elapsedMs }, red: [], task: null, result: 'green' }); stopReason = 'green'; break; }
    const keys = red.map((r) => r.key).sort().join(',');
    if (prevKeys !== null && keys === prevKeys) {
      history.push({ round, red, task: null, result: 'no-progress' });
      stopReason = 'no-progress';
      break;
    }
    prevKeys = keys;
    const task = taskFromRed(red, { allowWrite: !!opts.allowWrite });
    const row = { round, gate: { ok: false, ms: gateBefore.elapsedMs }, red, task };
    if (!dispatch) { row.result = 'advised'; history.push(row); stopReason = 'advised-only'; break; }
    let out = null;
    try { out = dispatch(task, { round }); } catch (e) { row.result = 'channel-dead'; row.error = String(e && e.message || e); history.push(row); stopReason = 'channel-dead'; break; }
    row.result = (out && out.ok === false) ? 'dispatch-failed' : 'dispatched';
    row.dispatch = out ? { ok: out.ok !== false, ms: out.ms || null, note: (out.note || '').slice(0, 200) } : null;
    history.push(row);
    if (out && out.ok === false) { stopReason = 'channel-dead'; break; }
    // 派完立刻查尺子：子会话最容易的作弊就是把断言改成通过。
    const touched = rulerTouched(cwd);
    if (touched.length) { row.rulerTouched = touched; stopReason = 'ruler-touched'; break; }
  }

  if (!stopReason) stopReason = 'max-rounds';
  const result = {
    contract: REDLOOP_CONTRACT,
    at: startedAt,
    cwd,
    maxRounds,
    rounds: history.length,
    green: stopReason === 'green',
    stopReason,
    history,
    next: NEXT[stopReason] || '看 history 里最后一轮的红点，决定要不要人接手。',
  };
  if (opts.record !== false) result.recorded = record(cwd, result);
  return result;
}

const NEXT = {
  green: '绿了 —— 现在可以提交。',
  'no-progress': '两轮红点一模一样：换人换思路，别再让同一批手脚再来一遍。',
  'ruler-touched': '尺子被改了 —— 这一轮不算修好。先把闸门/断言回滚，再重派。',
  'channel-dead': '通道没了 —— 修通道（atwo doctor），不是修红点。',
  'max-rounds': '轮数到顶 —— 剩下的要么人接，要么拆成更小的红点。',
  'advised-only': '只出了任务书，没派活（缺省不派）。要真跑：加 --apply。',
  'dispatch-failed': '派活失败 —— 看 dispatch 的 note。',
};

// 每轮落盘：没有账的自动完善，第四轮一定会重犯第一轮的错误。
function record(cwd, result) {
  try {
    const dir = path.join(cwd, '.atw', 'redloop');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = result.at.replace(/[-:.]/g, '').replace('T', '-').slice(0, 15);
    const file = path.join(dir, stamp + '.jsonl');
    fs.writeFileSync(file, result.history.map((h) => JSON.stringify(h)).join(String.fromCharCode(10)) + String.fromCharCode(10), 'utf8');
    return path.relative(cwd, file).replace(/\\/g, '/');
  } catch (e) { return null; }
}

export function formatRedloop(r) {
  const lines = ['红点回头 · ' + (r.green ? '绿了' : '停在 ' + r.stopReason) + ' · ' + r.rounds + '/' + r.maxRounds + ' 轮'];
  for (const h of r.history) {
    const red = (h.red || []).map((x) => x.step).join('、') || '—';
    lines.push('  第 ' + h.round + ' 轮  ' + red + '  → ' + h.result);
    for (const x of (h.red || [])) lines.push('      [' + x.step + '] ' + x.detail.slice(0, 160));
    if (h.rulerTouched) lines.push('      ⚠ 尺子被改：' + h.rulerTouched.join('、'));
  }
  lines.push('');
  lines.push(r.next);
  if (r.recorded) lines.push('账：' + r.recorded);
  return lines.join(String.fromCharCode(10));
}
