// owta/lib/budget.mjs —— 三档预算闸。
//
// 2026-11-21 用户令：「虽然疯狂但别没必要的乱烧钱，设立三个档位默认最低档」。
//
// 这个世界的每一次动作都是一次模型调用。人口 × 轮次直接等于调用次数：
// 200 人 10 轮 = 2000 次。qoder 一次约 110 秒、一次一个额度 —— 不小心写错一个数字，
// 一晚上就没了。所以档位必须是一个**机械闸门**，不是提示词里的提醒。
//
// 三档：
//   省（thrifty，默认）  日常调试：小规模、调用次数硬上限、并发保守。
//   标准（normal）       一次真实验：几十人、几百次调用、允许抽样走贵腿。
//   满（wild）           最高效率和并发：不设上限，200 并发 × 10 进程。
//
// 档位不是「建议」，是**跑之前的准入**：超了这一档的调用上限就直接拒绝，
// 并告诉你两个改法（升档 or 缩小规模）。这样「我手滑起了 200 人」不会变成一个账单。
import { EXIT } from './cli-spec.mjs';

export const BUDGET_CONTRACT = 'owta-budget/1';
export const TIER_DEFAULT = 'thrifty';

/** 每档：人口上限、轮次上限、调用次数上限、并发、进程、胃容量、贵腿抽样率。 */
export const TIERS = {
  thrifty: {
    key: 'thrifty',
    name: '省',
    desc: '日常调试用。默认就是这一档 —— 不写 --tier 的时候你不会意外烧掉任何东西。',
    maxAgents: 4,
    maxRounds: 8,
    maxCalls: 40,
    concurrency: 4,
    procs: 1,
    belly: 3000,
    sample: 0,
    lanes: ['det', 'deepseek', 'ollama', 'qoder', 'codebuddy', 'trae', 'workbuddy', 'doubao'],
  },
  normal: {
    key: 'normal',
    name: '标准',
    desc: '一次真实验用。几十人、几百次调用，允许贵腿抽样。',
    maxAgents: 20,
    maxRounds: 20,
    maxCalls: 400,
    concurrency: 20,
    procs: 4,
    belly: 3000,
    sample: 0.2,
    lanes: ['det', 'deepseek', 'ollama', 'qoder', 'codebuddy', 'trae', 'workbuddy', 'doubao'],
  },
  wild: {
    key: 'wild',
    name: '满',
    desc: '最高效率和并发：不设人口/轮次/调用上限，200 并发 × 10 进程全开。',
    maxAgents: Infinity,
    maxRounds: Infinity,
    maxCalls: Infinity,
    concurrency: 200,
    procs: 10,
    belly: 3000,
    sample: 1,
    lanes: null,
  },
};

export function tierNames() {
  return Object.keys(TIERS);
}

/** 认档位名。拼错硬失败 —— 静默回退默认档会让人以为自己在跑满档。 */
export function tierOf(name) {
  const k = String(name == null || name === '' ? TIER_DEFAULT : name).trim().toLowerCase();
  if (!TIERS[k]) {
    throw new Error('不认识的档位：' + name + '（可用的：' + tierNames().join(' / ') + '）');
  }
  return TIERS[k];
}

/** 这次要问多少次模型：人口 × 轮次。det 也是零调用，但按最坏情况算，宁严不松。 */
export function callsOf({ agents, rounds }) {
  const a = Math.max(0, Number(agents) || 0);
  const r = Math.max(0, Number(rounds) || 0);
  return a * r;
}

/**
 * 跑之前的准入。返回 { ok, tier, calls, cap, reason, applied }。
 * applied 是「没显式给就用档位默认」的那几个参数（并发、进程、胃）。
 */
export function plan(opts) {
  const o = opts || {};
  const t = tierOf(o.tier);
  const agents = Number(o.agents) || 0;
  const rounds = Number(o.rounds) || 0;
  const calls = callsOf({ agents, rounds });
  const applied = {
    concurrency: o.concurrency != null ? Number(o.concurrency) : t.concurrency,
    procs: o.procs != null ? Number(o.procs) : t.procs,
    belly: o.belly != null ? Number(o.belly) : t.belly,
  };
  const out = { contract: BUDGET_CONTRACT, tier: t.key, name: t.name, agents, rounds, calls, cap: t.maxCalls, applied, ok: true, reason: null };

  const lane = String(o.lane || '').trim();
  if (lane && t.lanes && lane !== 'det' && !t.lanes.includes(lane)) {
    out.ok = false;
    out.reason = '「' + t.name + '」档不许用 ' + lane + ' 这条腿（这一档能用：' + t.lanes.join(' / ') + '）。加 --tier normal 或 --tier wild 再用它。';
    return out;
  }
  if (agents > t.maxAgents) {
    out.ok = false;
    out.reason = '「' + t.name + '」档人口上限 ' + t.maxAgents + ' 个，你要 ' + agents + ' 个。加 --tier normal/wild，或者把人减到 ' + t.maxAgents + '。';
    return out;
  }
  if (rounds > t.maxRounds) {
    out.ok = false;
    out.reason = '「' + t.name + '」档轮次上限 ' + t.maxRounds + ' 轮，你要 ' + rounds + ' 轮。加 --tier normal/wild，或者把轮次减到 ' + t.maxRounds + '。';
    return out;
  }
  if (calls > t.maxCalls) {
    out.ok = false;
    out.reason = '「' + t.name + '」档一次最多 ' + t.maxCalls + ' 次模型调用（人口 × 轮次 = ' + agents + ' × ' + rounds + ' = ' + calls + '）。加 --tier normal/wild，或者缩小规模。';
    return out;
  }
  if (applied.concurrency > t.concurrency) {
    out.ok = false;
    out.reason = '「' + t.name + '」档并发上限 ' + t.concurrency + '，你要 ' + applied.concurrency + '。升档才能更高并发。';
    return out;
  }
  if (applied.procs > t.procs) {
    out.ok = false;
    out.reason = '「' + t.name + '」档进程上限 ' + t.procs + ' 个，你要 ' + applied.procs + '。升档才能开更多进程。';
    return out;
  }
  return out;
}

export function formatPlan(p) {
  const lines = [];
  if (!p) return '（没有可说的）';
  const head = '档位「' + p.name + '」';
  if (p.ok) {
    lines.push(head + '：' + p.agents + ' 人 × ' + p.rounds + ' 轮 = ' + p.calls + ' 次调用（上限 ' + (p.cap === Infinity ? '不限' : p.cap) + '）');
    lines.push('  并发 ' + p.applied.concurrency + ' · 进程 ' + p.applied.procs + ' · 胃 ' + (p.applied.belly > 0 ? p.applied.belly + ' 字' : '关'));
  } else {
    lines.push(head + '：不让跑');
    lines.push('  ' + p.reason);
  }
  return lines.join(String.fromCharCode(10));
}

export function formatTiers() {
  const lines = ['三档预算（默认「省」—— 不写 --tier 时不会意外烧钱）', ''];
  for (const k of tierNames()) {
    const t = TIERS[k];
    const cap = (x) => (x === Infinity ? '不限' : String(x));
    lines.push('  ' + t.name + '（' + k + '）· ' + t.desc);
    lines.push('    人口 ≤ ' + cap(t.maxAgents) + ' · 轮次 ≤ ' + cap(t.maxRounds) + ' · 调用 ≤ ' + cap(t.maxCalls) + ' · 并发 ' + t.concurrency + ' · 进程 ' + t.procs + ' · 贵腿抽样 ' + Math.round(t.sample * 100) + '%');
    lines.push('');
  }
  lines.push('用法：run-world.mjs --tier thrifty|normal|wild  或环境变量 OWTA_TIER');
  return lines.join(String.fromCharCode(10));
}

export { EXIT };
