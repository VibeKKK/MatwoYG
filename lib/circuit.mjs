// lib/circuit.mjs —— 熔断器：同一件事连续失败 N 次就停手，别把额度烧在一件注定失败的事上。
//
// 为什么需要它（2026-11-20 实测）：codebuddy 429 之后，批量派活仍然一遍遍重试同一条通道；
// qoder 当写手只会回「我打算怎么写」的散文，也照样被反复派。无人值守时这两种情况
// 都不会自己停 —— 它们只会安静地把时间和额度耗完，然后在早上留下一堆 0 分产物。
//
// 设计取舍：
//   · 按「种类」熔断，不是全局熔断。lane:codebuddy 熔断不该连累 lane:deepseek。
//   · 连续失败才计数，成功一次就清零 —— 偶发失败是常态，不该累积成熔断。
//   · 熔断有冷却期（默认 30 分钟），到点进入 half-open：允许放行一次试探，成功则闭合。
//   · 状态落盘 memory/circuit.json，进程重启不丢 —— 无人值守跨越多次进程重启。
import fs from 'node:fs';
import path from 'node:path';

// 第四个测试缝（ATWO_LOG / ATWO_ORCH / ATWO_MODE_FILE 之外的又一个）：
// 熔断状态是「这台机器昨晚发生了什么」，不是被测代码的性质。
// 不给缝的话，测试会读到真状态 —— 实测 codebuddy 429 连挂三次后，
// go 整条被熔断拒跑，两条与熔断无关的用例跟着红了一夜。
const FILE = () => (process.env.ATWO_CIRCUIT_FILE
  ? path.resolve(process.env.ATWO_CIRCUIT_FILE)
  : path.join(process.cwd(), 'memory', 'circuit.json'));
const DEFAULT_THRESHOLD = Number(process.env.ATWO_CIRCUIT_THRESHOLD || 3);
const DEFAULT_COOLDOWN_MS = Number(process.env.ATWO_CIRCUIT_COOLDOWN_MS || 30 * 60 * 1000);

function fileOf(cwd) {
  if (process.env.ATWO_CIRCUIT_FILE) return path.resolve(process.env.ATWO_CIRCUIT_FILE);
  return cwd ? path.join(cwd, 'memory', 'circuit.json') : FILE();
}

export function readCircuit(cwd) {
  try {
    const raw = fs.readFileSync(fileOf(cwd), 'utf8');
    const j = JSON.parse(raw);
    return j && typeof j === 'object' && j.kinds ? j : { v: 1, kinds: {} };
  } catch {
    return { v: 1, kinds: {} };
  }
}

function writeCircuit(state, cwd) {
  const file = fileOf(cwd);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // 原子写：半截文件会让下次启动读不出历史，熔断等于失效
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    /* 写不进去不该让正在跑的活失败 */
  }
}

/**
 * 这个种类现在能不能放行？
 * 返回 { allowed, open, halfOpen, fails, retryAt, reason }
 */
export function checkCircuit(kind, { cwd, now = Date.now(), threshold = DEFAULT_THRESHOLD, cooldownMs = DEFAULT_COOLDOWN_MS } = {}) {
  const st = readCircuit(cwd);
  const rec = st.kinds[String(kind)] || { fails: 0, openedAt: 0, lastReason: '' };
  const fails = Number(rec.fails) || 0;
  const openedAt = Number(rec.openedAt) || 0;
  const open = openedAt > 0;
  if (!open) return { allowed: true, open: false, halfOpen: false, fails, retryAt: 0, reason: '' };
  const readyAt = openedAt + cooldownMs;
  if (now >= readyAt) {
    // 冷却到期：放一次试探（half-open）。不闭合，等调用方回报成功再关。
    return { allowed: true, open: true, halfOpen: true, fails, retryAt: 0, reason: rec.lastReason || '冷却到期，允许试探一次' };
  }
  return {
    allowed: false,
    open: true,
    halfOpen: false,
    fails,
    retryAt: readyAt,
    reason: rec.lastReason || ('连续失败 ' + fails + ' 次'),
  };
}

/** 记一次结果。ok=true 清零；ok=false 累加，达到阈值就打开。 */
export function recordCircuit(kind, ok, { cwd, now = Date.now(), threshold = DEFAULT_THRESHOLD, reason = '' } = {}) {
  const st = readCircuit(cwd);
  const key = String(kind);
  const rec = st.kinds[key] || { fails: 0, openedAt: 0, lastReason: '' };
  if (ok) {
    rec.fails = 0;
    rec.openedAt = 0;
    rec.lastReason = '';
    st.kinds[key] = rec;
    writeCircuit(st, cwd);
    return { open: false, fails: 0, justOpened: false };
  }
  rec.fails = (Number(rec.fails) || 0) + 1;
  rec.lastReason = String(reason || rec.lastReason || '').slice(0, 200);
  const justOpened = rec.fails >= threshold && !(Number(rec.openedAt) > 0);
  if (justOpened) rec.openedAt = now;
  st.kinds[key] = rec;
  writeCircuit(st, cwd);
  return { open: Number(rec.openedAt) > 0, fails: rec.fails, justOpened };
}

/** 手动复位（一个种类，或全部）。 */
export function resetCircuit(kind, { cwd } = {}) {
  const st = readCircuit(cwd);
  if (kind) delete st.kinds[String(kind)];
  else st.kinds = {};
  writeCircuit(st, cwd);
  return st;
}

export function formatCircuit(cwd) {
  const st = readCircuit(cwd);
  const keys = Object.keys(st.kinds);
  if (!keys.length) return '熔断器：没有记录';
  const lines = ['熔断器：'];
  for (const k of keys) {
    const r = st.kinds[k];
    const opened = Number(r.openedAt) > 0;
    lines.push(
      '  ' + k.padEnd(20) + (opened ? 'OPEN  ' : 'closed') +
      '  连续失败 ' + (r.fails || 0) +
      (opened ? ' · 冷却到 ' + new Date(Number(r.openedAt) + DEFAULT_COOLDOWN_MS).toISOString() : '') +
      (r.lastReason ? ' · ' + r.lastReason : '')
    );
  }
  return lines.join('\n');
}
