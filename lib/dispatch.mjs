/**
 * 中间适配层（MatwoYG 的 dispatch）——只算配比，不执行配比。
 *
 * 用户在 2026-11-18 的手稿里要的是「在 atwo 与 owta 之间做选择」。这件事有三条硬约束，
 * 少一条它就退化成凭感觉调权的黑箱：
 *
 *   1) 只加权，不合并 —— 异源 ≠ 独立。把两边的产出投票合并，会把相关错误放大成「共识」；
 *      所以这里只输出「信谁多一点」的权重，产出各自留在各自手里。
 *   2) 依据只能来自外部结算过的数据 —— 不采信工具自报的成功率，否则闭环自证必然正反馈，
 *      收敛到「atwo 永远赢」，而那只是因为它既当运动员又当记分员。
 *   3) 族级、低频 —— 判据挂在任务族上，不挂在单次任务上；按单次更新是在追噪音。
 *
 * 判据也不是成功率，是**单位真值产出的代价**：(墙钟 + token) / 通过外部真值的改动数。
 * atwo 贵墙钟、owta 贵 token，成本不对称时成功率会骗人。
 *
 * 本模块是纯计算：无 IO、无 Date、无随机。所有阈值来自 vm/oracle-contract.json（经 judge 注入），
 * 档位表来自 dispatch/weights.json（人可 diff、可否决）。同一份输入任何时候都得出同一个数。
 */

export const DISPATCH_CONTRACT = 'atwo-dispatch/1';

// 观测来源分级。只有前两级能进权重 —— 这不是礼貌排序，是「谁有资格说话」。
export const SOURCE = {
  external: 'external', // Ground 结算过：外部真值（第三方测试套件跑绿等）
  measured: 'measured', // 本机真测（账本里 source=measured 的那一档）
  self: 'self',         // 工具自报：成功率、自己的测试、自己的 sha256
};

const RANK = { external: 2, measured: 1, self: 0 };

export const DEFAULT_WEIGHTS = { atwo: 0.5, owta: 0.5 };

/** 离散档位 —— 数值被压成三档，不在浮点上做政治。 */
export const TIERS = {
  lean: { atwo: 0.8, owta: 0.2 },   // 强证据偏向
  tilt: { atwo: 0.65, owta: 0.35 }, // 中等证据偏向
  even: { atwo: 0.5, owta: 0.5 },   // 证据不足或打平
};

/** 一个族的观测必须是同一次任务在两边都跑过，否则不可比。 */
export function pairOf(obs) {
  const byKey = new Map();
  for (const o of obs || []) {
    if (!o || !o.family || !o.tool) continue;
    const k = o.family + '\u0000' + (o.task || '');
    if (!byKey.has(k)) byKey.set(k, {});
    byKey.get(k)[o.tool] = o;
  }
  const pairs = [];
  for (const [k, v] of byKey) {
    if (!v.atwo || !v.owta) continue;
    const [family, task] = k.split('\u0000');
    pairs.push({ family, task, atwo: v.atwo, owta: v.owta });
  }
  return pairs;
}

/** 单位真值产出的代价。verified=0 时不可比 —— 拿不到真值就不能比便宜，只能比快。 */
export function unitCost(o) {
  const wall = Number(o && o.wallMs);
  const tok = Number(o && o.tokens);
  const ver = Number(o && o.verified);
  if (!Number.isFinite(wall) || wall < 0) return null;
  if (!Number.isFinite(tok) || tok < 0) return null;
  if (!Number.isFinite(ver) || ver <= 0) return null;
  return (wall + tok) / ver;
}

/**
 * 把「一对可比的观测」折成一个对数字优势读数：>0 = atwo 更便宜，<0 = owta 更便宜。
 * 用 log2 比值而不是差值：差值是线性量，几毫秒和几十秒的差混在一起没有共同单位。
 */
export function advantage(pair) {
  const a = unitCost(pair.atwo);
  const b = unitCost(pair.owta);
  if (a === null || b === null) return null;
  if (a <= 0 || b <= 0) return null;
  return Math.log2(b / a);
}

// 档位强度也必须从契约读 —— 在这里写死阈值，等于把契约又抄一份，改契约就再也管不住它。
function tierOf(confidence, cut) {
  const high = Number(cut && cut.high);
  if (!Number.isFinite(high)) throw new Error('allocateFamily: 需要契约 cut.high（阈值只在 vm/oracle-contract.json 定义）');
  return confidence >= high ? 'lean' : 'tilt';
}

// atwo 的三值机判的是「能不能判」（strength=tanh(|meanZ|)），不是「判成什么」。
// 把它当方向用就会得到「九个证据都说 owta 更好 → value=+1 → 偏 atwo」这种反的结论。
// 方向只能从 meanZ 的符号读，value 只负责「这一族有没有结论」。
function directionOf(meanZ) {
  const m = Number(meanZ);
  if (!Number.isFinite(m) || m === 0) return 0;
  return m > 0 ? 1 : -1;
}

function orient(tier, value) {
  const t = TIERS[tier] || TIERS.even;
  return value >= 0 ? { atwo: t.atwo, owta: t.owta } : { atwo: t.owta, owta: t.atwo };
}

/**
 * 算一个族的配比。
 * @param {string} family
 * @param {Array} observations 该族的全部观测（两边混在一起，靠 tool 区分）
 * @param {{judge:Function, table:object}} deps judge 必须来自 vm/judge.mjs（携带契约阈值），table 是权重表
 */
export function allocateFamily(family, observations, deps = {}) {
  const judge = deps.judge;
  if (typeof judge !== 'function') throw new Error('allocateFamily: 需要注入 judge（阈值只在契约里定义）');
  const pairs = pairOf(observations).filter((p) => p.family === family);
  // 只有 external / measured 的观测有资格进权重。self 留作展示，不参与计算。
  const usable = pairs.filter((p) => {
    const ra = RANK[p.atwo.source] ?? -1;
    const rb = RANK[p.owta.source] ?? -1;
    return ra >= RANK.measured && rb >= RANK.measured;
  });
  const degraded = [];
  if (!usable.length) {
    if (pairs.length) degraded.push('evidence-self-only');
    else degraded.push('evidence-none');
    return {
      family, weights: Object.assign({}, DEFAULT_WEIGHTS), tier: 'even',
      pairs: pairs.length, usable: 0, degraded,
      reason: pairs.length
        ? '这一族只有工具自报的数据（' + pairs.length + ' 对），按约束不许进权重 —— 先等外部真值'
        : '这一族还没有两边都跑过的可比观测',
      judge: null,
    };
  }
  const z = usable.map(advantage).filter((x) => x !== null);
  if (!z.length) {
    degraded.push('no-verified-change');
    return {
      family, weights: Object.assign({}, DEFAULT_WEIGHTS), tier: 'even',
      pairs: pairs.length, usable: usable.length, degraded,
      reason: '凑不出可比读数：没有「通过真值的改动数」，单位代价算不出来',
      judge: null,
    };
  }
  if (z.length < (deps.minPairs || 3)) degraded.push('small-sample');
  const j = judge({ z });
  // judge 把统计量埋在 details.stats 里，meanZ 不在顶层 —— 读错字段名会让「方向」永远算成平。
  const meanZ = j && j.details && j.details.stats ? j.details.stats.meanZ : undefined;
  const dir = directionOf(meanZ);
  // j.value <= 0 = 证据不够强（存疑/别判）。这时方向只作参考，配比回等权 ——
  // 拿一份「判不了」去调权，等于把噪音写进表。
  const tier = j.value <= 0 || dir === 0 ? 'even' : tierOf(j.confidence, deps.cut);
  return {
    family, weights: orient(tier, dir), tier,
    pairs: pairs.length, usable: usable.length, degraded,
    reason: 'z=' + z.length + ' 条 · 方向 ' + (dir > 0 ? 'atwo' : dir < 0 ? 'owta' : '平') + '（meanZ ' + Number(meanZ).toFixed(3) + '）· 可判性 value=' + j.value + '（置信度 ' + j.confidence.toFixed(3) + '）→ ' + tier,
    judge: { value: j.value, confidence: j.confidence, meanZ: Number(meanZ), spread: j.details && j.details.stats ? j.details.stats.spread : undefined, nSources: j.details && j.details.stats ? j.details.stats.nSources : undefined }, z,
  };
}

/** 全族配比 + 总账。总权重按各族可用配对数加权平均 —— 没数据的族不投票。 */
export function allocate(observations, deps = {}) {
  const families = Array.from(new Set((observations || []).map((o) => o && o.family).filter(Boolean))).sort();
  const perFamily = families.map((f) => allocateFamily(f, observations, deps));
  let sw = 0; let sa = 0; let so = 0;
  for (const f of perFamily) {
    if (!f.usable) continue;
    sw += f.usable;
    sa += f.weights.atwo * f.usable;
    so += f.weights.owta * f.usable;
  }
  const overall = sw > 0
    ? { atwo: Math.round((sa / sw) * 1000) / 1000, owta: Math.round((so / sw) * 1000) / 1000 }
    : Object.assign({}, DEFAULT_WEIGHTS);
  const degraded = [];
  if (!sw) degraded.push('no-external-evidence');
  else if (perFamily.some((f) => f.degraded.includes('small-sample'))) degraded.push('small-sample');
  return {
    ok: true,
    contract: DISPATCH_CONTRACT,
    weights: overall,
    perFamily,
    degraded,
    // 执行权不在这一层：这里只给建议配比，派活仍由 atwo / owta 各自决定。
    executes: false,
  };
}

/**
 * 判死检验（用户 2026-11-18 定的标准，照抄不改）：
 * 固定 100% atwo / 固定 100% owta / 这套调度，三者在**未参与标定的任务族**上比；
 * 不显著优于最好的固定策略 = 过度设计，直接砍掉。
 */
export const MIN_GAIN = 0.05;
export function killCheck(rows, opts = {}) {
  const holdout = (rows || []).filter((r) => r && r.holdout);
  const policies = ['atwo', 'owta', 'dispatch'];
  const cost = {};
  for (const p of policies) {
    const rs = holdout.filter((r) => r.policy === p);
    const c = rs.reduce((s, r) => s + (Number(r.cost) || 0), 0);
    const v = rs.reduce((s, r) => s + (Number(r.verified) || 0), 0);
    cost[p] = { runs: rs.length, cost: c, verified: v, unit: v > 0 ? c / v : null };
  }
  const missing = policies.filter((p) => !cost[p].runs || cost[p].unit === null);
  if (missing.length) {
    return { verdict: 'insufficient', reason: 'holdout 上缺这些策略的可比样本：' + missing.join('、'), cost };
  }
  const best = Math.min(cost.atwo.unit, cost.owta.unit);
  const gain = (best - cost.dispatch.unit) / best;
  const ok = gain >= (opts.minGain || MIN_GAIN);
  return {
    verdict: ok ? 'kept' : 'over-designed',
    gain: Math.round(gain * 1000) / 1000,
    reason: ok
      ? '调度比最好的固定策略省 ' + (gain * 100).toFixed(1) + '% 单位代价'
      : '调度只比最好的固定策略省 ' + (gain * 100).toFixed(1) + '%（门槛 ' + ((opts.minGain || MIN_GAIN) * 100).toFixed(0) + '%）—— 按定好的判据，砍掉',
    cost,
  };
}

export function formatDispatch(r) {
  if (!r || r.ok !== true) return '[配比] 算不了：' + ((r && r.reason) || '没有结果');
  const pct = (x) => (Math.round(x * 1000) / 10).toFixed(1) + '%';
  const lines = [
    '[配比] atwo ' + pct(r.weights.atwo) + ' / owta ' + pct(r.weights.owta) + (r.degraded.length ? ' · 降级：' + r.degraded.join('、') : ''),
  ];
  for (const f of r.perFamily) {
    lines.push('  · ' + f.family + ' → atwo ' + pct(f.weights.atwo) + ' / owta ' + pct(f.weights.owta) + '　' + f.reason);
  }
  lines.push('  只加权不合并；依据只吃 external/measured；执行权仍在 atwo / owta 各自手里');
  return lines.join('\n');
}