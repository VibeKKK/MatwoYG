// 守护者的「动作层」：真正去重启客户端。判断逻辑全在 lib/lane-guard.mjs（那是 owta 进化出来的）。
//
// 为什么把状态落盘而不是放内存：无人值守时每 5 分钟是一个新进程，
// 内存里的「上次重启时间」活不过两轮，退避就永远是 0 —— 会把客户端每 5 分钟掐一次。
import fs from 'node:fs';
import path from 'node:path';
import { decideRestart } from './lane-guard.mjs';
import { sendAlert } from './alert.mjs';

const STATE_REL = path.join('memory', 'lane-guard.json');

export function readGuardState(cwd) {
  const f = path.join(cwd, STATE_REL);
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    return j && typeof j === 'object' && j.lanes && typeof j.lanes === 'object' ? j : { lanes: {} };
  } catch {
    return { lanes: {} };
  }
}

// 原子写：先写 tmp 再 rename，别在「重启之后、状态没落盘」这个窗口里被断电。
export function writeGuardState(cwd, state) {
  const f = path.join(cwd, STATE_REL);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = f + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmp, f);
}

// 每条通道自己的重启方式。懒加载：只有真要重启时才去 import 那个通道的模块。
const RESTARTERS = {
  trae: async () => {
    const m = await import('../agents/trae.mjs');
    return m.restartTrae ? m.restartTrae() : m.ensureTrae({ allowRestart: true });
  },
  workbuddy: async () => {
    const m = await import('../agents/workbuddy.mjs');
    return m.ensureWorkbuddy({ allowRestart: true });
  },
  doubao: async () => {
    const m = await import('../agents/doubao.mjs');
    return m.ensureDoubao();
  },
  qwen: async () => {
    const m = await import('../agents/qwen.mjs');
    return m.ensureQwen();
  },
};

export function restarterFor(lane) {
  return RESTARTERS[lane] || null;
}

/**
 * 一轮守护：拿探测结果，决定重启谁，重启，记账，吵人。
 * @param {object} o
 * @param {string} o.cwd        仓库根（状态与告警都落这儿）
 * @param {Array}  o.probes     [{lane, open, checkedAt}]
 * @param {number} [o.now]
 * @param {Function} [o.restart] 注入用（测试里换成假的）：(lane) => Promise<{ok, detail}>
 * @param {number} [o.graceMs] / [o.backoffMs]
 * @returns {Promise<{summary, actions, state}>}
 */
export async function guardOnce(o = {}) {
  const cwd = o.cwd || process.cwd();
  const now = typeof o.now === 'number' ? o.now : Date.now();
  const probes = Array.isArray(o.probes) ? o.probes : [];
  const restart = typeof o.restart === 'function' ? o.restart : (lane) => (restarterFor(lane) ? restarterFor(lane)() : Promise.resolve({ ok: false, detail: '这条通道没有重启方式' }));

  const state = readGuardState(cwd);
  const actions = [];

  for (const p of probes) {
    const lane = p && p.lane;
    if (!lane) continue;
    const rec = state.lanes[lane] || { lastAliveAt: 0, lastRestartAt: 0 };

    // 活着就刷新「最后见到活」的时刻 —— 这是判断死了没的唯一依据。
    if (p.open === true) {
      rec.lastAliveAt = now;
      state.lanes[lane] = rec;
      actions.push({ lane, action: 'idle', reason: '探活在' });
      continue;
    }
    // 探不到（null）不当死：端口检查本身会误报，误判会去掐一个正在干活的客户端。
    if (p.open !== false) {
      state.lanes[lane] = rec;
      actions.push({ lane, action: 'idle', reason: '探不到，不当死' });
      continue;
    }

    const d = decideRestart({ now, lastAliveAt: rec.lastAliveAt, lastRestartAt: rec.lastRestartAt, graceMs: o.graceMs, backoffMs: o.backoffMs });
    if (d.action === 'restart') {
      let result = { ok: false, detail: '' };
      try {
        result = (await restart(lane)) || result;
      } catch (e) {
        result = { ok: false, detail: e && e.message ? e.message : String(e) };
      }
      rec.lastRestartAt = now;
      if (result.ok) rec.lastAliveAt = now; // 重启成功就等于重新见到活，否则下一轮会立刻再掐
      state.lanes[lane] = rec;
      actions.push({ lane, action: result.ok ? 'restarted' : 'restart-failed', reason: d.reason, detail: result.detail || '' });
      sendAlert(
        result.ok ? '通道已重启' : '通道重启失败',
        lane + '：' + d.reason + (result.detail ? '（' + String(result.detail).slice(0, 120) + '）' : ''),
        { cwd, level: result.ok ? 'info' : 'warn' }
      );
    } else {
      state.lanes[lane] = rec;
      actions.push({ lane, action: d.action, reason: d.reason, waitMs: d.waitMs });
    }
  }

  writeGuardState(cwd, state);

  const dead = probes.filter((p) => p && p.open === false).map((p) => p.lane);
  const alive = probes.filter((p) => p && p.open === true).map((p) => p.lane);
  const unknown = probes.filter((p) => p && p.open !== true && p.open !== false).map((p) => p.lane);
  return { summary: { alive, dead, unknown, allDown: probes.length > 0 && dead.length === probes.length }, actions, state };
}
