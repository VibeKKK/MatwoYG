// 通道守护者的「判断层」：探测结果进、该不该重启出。不 spawn、不读盘、不看环境变量。
//
// 这个文件是 owta 进化出来的，不是我手写的：
//   demand  owta/_projects/guardian/demand.json（15 条用例，判官 gate.mjs）
//   运行    node evolve.mjs --demand _projects/guardian/demand.json --gens 3 --pop 3 --lane deepseek
//   结果    gen1 best=1（15/15）· ascend 1 · beat true · 15.1s · 产物 .arena/best.mjs
// 我改它的前提是先改 SPEC 与 gate：判据不改就改产物，等于自己给自己放水。
//
// 设计上故意只做判断：真去重启那一步在 lib/lane-guard-live.mjs。
// 分开的理由是重启会 spawn 进程、会失败、会互相打架 —— 那些都该在能被测的地方之外。

export function summarizeProbe(probes) {
  const list = Array.isArray(probes) ? probes : [];
  const alive = [];
  const dead = [];
  const unknown = [];
  for (const p of list) {
    const open = p && p.open;
    if (open === true) alive.push(p.lane);
    else if (open === false) dead.push(p.lane);
    else unknown.push(p && p.lane);
  }
  const allDown = list.length > 0 && dead.length === list.length;
  return { alive, dead, unknown, allDown };
}

export function decideRestart(o) {
  const opts = o || {};
  const now = typeof opts.now === 'number' ? opts.now : 0;
  const lastAliveAt = typeof opts.lastAliveAt === 'number' ? opts.lastAliveAt : 0;
  const lastRestartAt = typeof opts.lastRestartAt === 'number' ? opts.lastRestartAt : 0;
  const graceMs = typeof opts.graceMs === 'number' ? opts.graceMs : 60000;
  const backoffMs = typeof opts.backoffMs === 'number' ? opts.backoffMs : 300000;

  if (!lastAliveAt) {
    return { action: 'idle', waitMs: 0, reason: '还没见过它活着，不能判定为死' };
  }

  const sinceAlive = now - lastAliveAt;
  if (sinceAlive < graceMs) {
    return { action: 'idle', waitMs: 0, reason: '刚还活着，可能在忙，先观察' };
  }

  if (!lastRestartAt) {
    return { action: 'restart', waitMs: 0, reason: '超过宽限期且从未重启过，需要重启' };
  }

  const sinceRestart = now - lastRestartAt;
  if (sinceRestart < backoffMs) {
    return { action: 'wait', waitMs: backoffMs - sinceRestart, reason: '超过宽限期但仍在退避窗口内，继续等待' };
  }

  return { action: 'restart', waitMs: 0, reason: '超过宽限期且退避已过，需要重启' };
}

export function formatGuardReport(s) {
  const o = s || {};
  const alive = Array.isArray(o.alive) ? o.alive.length : 0;
  const dead = Array.isArray(o.dead) ? o.dead.length : 0;
  const unknown = Array.isArray(o.unknown) ? o.unknown.length : 0;
  const base = `alive=${alive} dead=${dead} unknown=${unknown}`;
  return o.allDown === true ? `${base} 全挂` : base;
}
