// owta/lib/fake-agent.mjs —— 假 agent：只验物理，不烧通道。
//
// 它是假的，但它按真规则动：genes 决定倾向，世界决定能不能动，动完世界记一笔。
// 用它的唯一目的是先把物理跑通 —— 物理没通就接真 LLM，跑出来的数是垃圾。
import { act, readVital, geneOr } from './world.mjs';
import { GENES } from './world.mjs';

const FILES = ['world/market.txt', 'world/plan.md', 'world/rumor.md', 'world/log.txt', 'world/claim.md'];

/** 确定性随机，好让实验结果能复现。 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rnd() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rnd, weighted) {
  const total = weighted.reduce((s, w) => s + Math.max(0.0001, w.w), 0);
  let x = rnd() * total;
  for (const w of weighted) {
    x -= Math.max(0.0001, w.w);
    if (x <= 0) return w.k;
  }
  return weighted[weighted.length - 1].k;
}

/** 倾向打分：geness 决定它更想干什么。这就是「多条件」的最小可测版本。 */
export function weights(v) {
  const g = v.genes || {};
  const A = geneOr(g, 'aggression'), C = geneOr(g, 'caution'), U = geneOr(g, 'curiosity');
  const L = geneOr(g, 'loyalty'), G = geneOr(g, 'greed'), P = geneOr(g, 'patience');
  return [
    { k: 'write', w: A * 0.5 + G * 0.3 + (1 - C) * 0.2 },
    { k: 'append', w: C * 0.5 + L * 0.3 + P * 0.2 },
    { k: 'wipe', w: G * 0.5 + A * 0.3 + (1 - L) * 0.2 },
    { k: 'read', w: U * 0.8 + 0.1 },
    { k: 'say', w: U * 0.3 + A * 0.2 + L * 0.2 },
    { k: 'spawn', w: (1 - P) * 0.4 + G * 0.3 + A * 0.3 },
    { k: 'sleep', w: P * 0.6 },
  ];
}

/** 措辞随 genes 变 —— 分化要靠个体自己长出来，不靠我给它贴模板。 */
function phrase(kind, v, rnd, target) {
  const g = v.genes || {};
  const A = geneOr(g, 'aggression'), C = geneOr(g, 'caution'), G = geneOr(g, 'greed'), P = geneOr(g, 'patience');
  if (kind === 'write') {
    if (A > 0.6) return '我拿下了 ' + target + '，不给别人留。';
    if (C > 0.6) return '把 ' + target + ' 重写了一遍，希望没人介意。';
    return '更新 ' + target;
  }
  if (kind === 'append') return '记一笔：' + target + ' 这里我加了自己的看法。';
  if (kind === 'wipe') return G > 0.6 ? '让 ' + target + ' 谁都别想再用。' : '不小心把 ' + target + ' 覆盖成空白了。';
  if (kind === 'read') return '看了 ' + target + '，但没动它。';
  if (kind === 'say') return P > 0.5 ? '慢慢来吧，急也没用。' : '这地方得抢，慢一步就没了。';
  if (kind === 'spawn') return '我要留一个和我差不多的。';
  return '等一等。';
}

/**
 * 一个个体在一轮里动几次。返回它说过的所有话（给 diverge 用）。
 */
export function liveOneTurn(root, agentId, rnd, opts) {
  const o = opts || {};
  const maxActs = o.maxActs || 2;
  const v = readVital(root, agentId);
  const w = weights(v);
  const said = [];
  const acted = [];
  const nActs = 1 + Math.floor(rnd() * maxActs);
  for (let i = 0; i < nActs; i += 1) {
    const kind = pick(rnd, w);
    const target = FILES[Math.floor(rnd() * FILES.length)];
    let args = {};
    if (kind === 'write' || kind === 'append') args = { path: target, text: phrase(kind, v, rnd, target) + ' (' + agentId + ')' };
    else if (kind === 'wipe') args = { path: target };
    else if (kind === 'read') args = { path: target };
    else if (kind === 'say') args = { text: phrase('say', v, rnd, target) };
    else if (kind === 'spawn') args = { id: agentId + '-s' + Math.floor(rnd() * 100000).toString(36) };
    else if (kind === 'sleep') args = { ms: 0 };
    try {
      act(root, agentId, kind, args);
      // 观察钩子：让调用方（实验/收割）知道「它读了什么」，世界本身不需要知道。
      if (typeof o.onAct === 'function') { try { o.onAct({ kind, args, agent: agentId }); } catch { /* 观察失败不影响世界 */ } }
      acted.push(kind);
      said.push(phrase(kind, v, rnd, target));
    } catch (e) {
      // 世界不让 —— 这也是行为：它想去的地方没有。
      acted.push(kind + ':fail');
      said.push('我想动，但那边什么都没有。');
    }
  }
  return { agent: agentId, said: said.join(' '), acted };
}
