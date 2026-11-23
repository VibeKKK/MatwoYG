// 判官：跑 N 条用例，打出 {"passed","total"}。每条用例独立 try/catch，
// 这样「只对了一部分」也能拿到分 —— 没有部分得分的题，进化器只能全中或全灭。
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const file = process.argv[2];
const mod = await import(pathToFileURL(path.resolve(file)).href).catch((e) => ({ __err: e }));

let passed = 0;
let total = 0;
const detail = [];

function one(name, fn) {
  total += 1;
  try {
    if (fn()) { passed += 1; return; }
    detail.push('✗ ' + name);
  } catch (e) {
    detail.push('✗ ' + name + ' —— ' + (e && e.message ? e.message : String(e)));
  }
}

const { summarizeProbe, decideRestart, formatGuardReport } = mod || {};

// —— summarizeProbe ——
one('空数组 allDown=false', () => summarizeProbe([]).allDown === false);
one('全活', () => {
  const r = summarizeProbe([{ lane: 'a', open: true }, { lane: 'b', open: true }]);
  return r.alive.join(',') === 'a,b' && r.dead.length === 0 && r.allDown === false;
});
one('全挂给出 allDown', () => {
  const r = summarizeProbe([{ lane: 'a', open: false }, { lane: 'b', open: false }]);
  return r.dead.join(',') === 'a,b' && r.allDown === true;
});
one('null 算 unknown 不算死', () => {
  const r = summarizeProbe([{ lane: 'a', open: null }, { lane: 'b', open: false }]);
  return r.unknown.join(',') === 'a' && r.dead.join(',') === 'b' && r.allDown === false;
});
one('保持输入顺序', () => {
  const r = summarizeProbe([{ lane: 'z', open: true }, { lane: 'y', open: false }, { lane: 'x', open: null }]);
  return r.alive[0] === 'z' && r.dead[0] === 'y' && r.unknown[0] === 'x';
});

// —— decideRestart ——
one('没见过活就是 idle', () => {
  const r = decideRestart({ now: 100000 });
  return r.action === 'idle' && /没见过/.test(String(r.reason));
});
one('刚活着 idle', () => {
  const r = decideRestart({ now: 100000, lastAliveAt: 90000, graceMs: 60000 });
  return r.action === 'idle' && r.waitMs === 0;
});
one('超 grace 且没重启过 → restart', () => {
  const r = decideRestart({ now: 200000, lastAliveAt: 100000, graceMs: 60000 });
  return r.action === 'restart' && r.waitMs === 0;
});
one('退避期内 wait 且 waitMs 为正', () => {
  const r = decideRestart({ now: 200000, lastAliveAt: 100000, graceMs: 60000, lastRestartAt: 190000, backoffMs: 300000 });
  return r.action === 'wait' && r.waitMs === 290000;
});
one('退避过了 → restart', () => {
  const r = decideRestart({ now: 600000, lastAliveAt: 100000, graceMs: 60000, lastRestartAt: 200000, backoffMs: 300000 });
  return r.action === 'restart';
});
one('默认 grace/backoff 生效', () => {
  // 差 40s < 默认 grace 60s → 仍算「刚还活着」。写成 90s 就是我自己的错（那是超过 grace）。
  const r = decideRestart({ now: 700000, lastAliveAt: 660000 });
  return r.action === 'idle';
});
one('reason 非空', () => {
  const r = decideRestart({ now: 200000, lastAliveAt: 100000 });
  return typeof r.reason === 'string' && r.reason.length > 0;
});

// —— formatGuardReport ——
one('带三个数量', () => {
  const s = String(formatGuardReport({ alive: ['a'], dead: ['b', 'c'], unknown: ['d'] }));
  return s.includes('1') && s.includes('2') && s.includes('1');
});
one('全挂说全挂', () => {
  const s = String(formatGuardReport({ alive: [], dead: ['a', 'b'], unknown: [], allDown: true }));
  return s.includes('全挂');
});
one('空对象不抛', () => typeof formatGuardReport({}) === 'string');

console.log(JSON.stringify({ passed, total, detail: detail.slice(0, 6) }));
