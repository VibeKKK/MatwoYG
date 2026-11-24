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

// ─────────────────────────────────────────────────────────────────────────────
// 选择与整合（用户 2026-11-23 补的第三件事）
//
// 用户原话：「他在 atwo 和 owta 中间，这两者都要经过他，那么中间适配层就还需要有选择和
// 整合的功能，运用多种进制机器混合判断将 atwo 和 owta 产生的代码判断并且选择或是拼合」。
//
// 这与「只加权不合并」不冲突，但必须在语义上分清两条轴：
//   · 配比（allocate）：给「这一类活」定信谁多一点 —— 不改任何一侧的内部判定，也不动产出。
//   · 择优（rank）：面对**两份已经产出的交付物**，用已结算的扇区读数决定采纳哪一份。
//   · 整合（compose）：只在**可证明不相交**或**同题同分**时放行，且合并后必须重跑扇区。
// 三条轴共用一条铁律：**不做票数平均**。异源不等于独立，平均会把相关错误放大成「共识」。
// 也共用第二条铁律：**扇区读数缺就是 unknown，不是通过** —— 缺数据不许被读成「没问题」。
//
// 四个扇区（对应仓里已有的四台机器，各自进制不同，所以不能互换算术）：
//   mech   布尔 0/1      编译 / 测试 / 外部判官 —— 只有它有一票否决权
//   tri    平衡三进制    vm/judge 的 value/confidence —— 它能说「判不了」，但不能救回「编译不过」
//   meter  连续量        verified change 条数、单位代价 —— 负责排序，不负责放行
//   attest 哈希          vm/attest 的 program+inputs+output 摘要 —— 事后不可改
// ─────────────────────────────────────────────────────────────────────────────

export const CANDIDATE_CONTRACT = 'atwo-candidates/1';

export const SECTORS = ['mech', 'tri', 'meter', 'attest'];

/**
 * 判官自检：一票否决权只能发给「被证明会判的判官」。
 * 今天刚踩过：evolve 用扁平正则抓嵌套 JSON，全场判 0 却跑得异常快 —— 判官自己坏了，
 * 否决权就成了随机淘汰机。
 *
 * 判据不是「空壳必须 0 分」（种子带了真实导出后能拿 2/14，那是合理的），而是
 * **判官能分辨**：参考实现要满分（ref ≥ 0.99），且它与空壳的差距要够大（ref - stub ≥ minGap）。
 * minGap 默认 0.5，CLI 侧从 vm/oracle-contract.json 的 dispatch.judgeMinGap 注入。
 */
export function judgedGap(selfcheck) {
  if (!selfcheck || typeof selfcheck !== 'object') return null;
  const ref = Number(selfcheck.ref); const stub = Number(selfcheck.stub);
  if (!Number.isFinite(ref) || !Number.isFinite(stub)) return null;
  return ref - stub;
}

export function judgeVerified(selfcheck, opts = {}) {
  const gap = judgedGap(selfcheck);
  if (gap === null) return false;
  const minGap = Number.isFinite(Number(opts.minGap)) ? Number(opts.minGap) : 0.5;
  const ref = Number(selfcheck.ref);
  return ref >= 0.99 && gap >= minGap;
}

/** 扇区读数归一。缺字段 → undefined（unknown），绝不补 true。 */
export function sectorFacts(c) {
  const mech = (c && c.mech) || {};
  const tri = (c && c.tri) || {};
  const meter = (c && c.meter) || {};
  const attest = (c && c.attest) || {};
  return {
    who: String((c && (c.who || c.tool)) || 'unknown'),
    file: c && c.file ? String(c.file) : null,
    // unit = 被改的是「哪一个单元」。同一个单元的两份实现是竞争关系，永远不许拼。
    unit: c && c.unit ? String(c.unit) : (c && c.file ? String(c.file) : null),
    mech: {
      compile: mech.compile === true ? true : mech.compile === false ? false : undefined,
      test: mech.test === true ? true : mech.test === false ? false : undefined,
      ext: mech.ext === true ? true : mech.ext === false ? false : undefined,
    },
    tri: {
      value: Number.isFinite(Number(tri.value)) ? Number(tri.value) : undefined,
      confidence: Number.isFinite(Number(tri.confidence)) ? Number(tri.confidence) : undefined,
    },
    meter: {
      verified: Number.isFinite(Number(meter.verified)) ? Number(meter.verified) : undefined,
      wallMs: Number.isFinite(Number(meter.wallMs)) ? Number(meter.wallMs) : undefined,
      tokens: Number.isFinite(Number(meter.tokens)) ? Number(meter.tokens) : undefined,
      bytes: Number.isFinite(Number(meter.bytes)) ? Number(meter.bytes) : undefined,
      deps: Number.isFinite(Number(meter.deps)) ? Number(meter.deps) : undefined,
    },
    attest: {
      hash: attest.hash ? String(attest.hash) : undefined,
      ok: attest.ok === true ? true : attest.ok === false ? false : undefined,
    },
  };
}

/**
 * 淘汰判定：返回被哪一扇区挡下（null = 放行）。
 * 注意 ext 的否决权是**有条件**的 —— 判官没自检过就只许排序，不许淘汰。
 */
export function blockedBy(f, opts = {}) {
  if (f.mech.compile === false) return 'mech:compile';
  if (f.mech.test === false) return 'mech:test';
  if (f.attest.ok === false) return 'attest:mismatch';
  if (f.mech.ext === false && judgeVerified(opts.judgeSelfcheck, opts)) return 'mech:ext';
  return null;
}

/** 单位代价：没有 verified 就是算不出来（不是 0，也不是无穷）。 */
function unitOf(m) {
  const wall = m.wallMs; const tok = m.tokens; const ver = m.verified;
  if (!Number.isFinite(wall) || !Number.isFinite(tok) || !Number.isFinite(ver) || ver <= 0) return null;
  return (wall + tok) / ver;
}

/**
 * 择优：先按扇区淘汰，再按「有结论的 tri → verified → 单位代价 → 字节数」逐级筛。
 * 平局时返回 tie 降级并明说「这是按字节数拆的」，不假装有优势。
 */
export function rankCandidates(cands, opts = {}) {
  const list = (cands || []).map(sectorFacts);
  const degraded = [];
  const rejected = [];
  const passed = [];
  for (const f of list) {
    const why = blockedBy(f, opts);
    if (why) rejected.push({ who: f.who, sector: why.split(':')[0], why, file: f.file });
    else passed.push(f);
  }
  if (!list.length) return { ok: false, pick: null, ordered: [], rejected, degraded: ['no-candidates'] };
  if (!passed.length) return { ok: false, pick: null, ordered: [], rejected, degraded: ['all-blocked'] };

  // tri 只用来区分「有没有结论」，不用来抬高分数：value<=0 的人排在有结论的人后面。
  const decided = (f) => Number.isFinite(f.tri.value) && f.tri.value > 0;
  if (!passed.some(decided)) degraded.push('tri-undecided');
  const ordered = passed.slice().sort((a, b) => {
    const da = decided(a) ? 0 : 1; const db = decided(b) ? 0 : 1;
    if (da !== db) return da - db;
    const va = Number.isFinite(a.meter.verified) ? a.meter.verified : -1;
    const vb = Number.isFinite(b.meter.verified) ? b.meter.verified : -1;
    if (va !== vb) return vb - va;
    const ua = unitOf(a.meter); const ub = unitOf(b.meter);
    if (ua !== null && ub !== null && ua !== ub) return ua - ub;
    if (ua === null && ub !== null) return 1;
    if (ua !== null && ub === null) return -1;
    const ba = Number.isFinite(a.meter.bytes) ? a.meter.bytes : Number.MAX_SAFE_INTEGER;
    const bb = Number.isFinite(b.meter.bytes) ? b.meter.bytes : Number.MAX_SAFE_INTEGER;
    return ba - bb;
  });
  // 完全同分（verified/单位代价/字节都一样）→ 说清楚是拆出来的，不是赢出来的。
  const top = ordered[0]; const second = ordered[1];
  if (second && top.meter.verified === second.meter.verified
      && unitOf(top.meter) === unitOf(second.meter)
      && (top.meter.bytes ?? -1) === (second.meter.bytes ?? -1)) {
    degraded.push('tie');
  }
  if (!judgeVerified(opts.judgeSelfcheck, opts)) degraded.push('judge-unchecked');
  return {
    ok: true,
    pick: top.who,
    file: top.file,
    ordered: ordered.map((f) => ({ who: f.who, file: f.file, verified: f.meter.verified, unit: unitOf(f.meter), tri: f.tri.value })),
    rejected,
    degraded,
    reason: top.who + ' 胜出：' + (Number.isFinite(top.meter.verified) ? '真值 ' + top.meter.verified + ' 条' : '真值未知')
      + (unitOf(top.meter) !== null ? '，单位代价 ' + Math.round(unitOf(top.meter)) : '，单位代价算不出')
      + (second ? '；对手 ' + second.who + ' 真值 ' + (second.meter.verified ?? '未知') : ''),
  };
}

/**
 * 整合：只认两种形状，其余一律拒绝并给理由。
 *   join    两份改的是不同文件（路径交集为空）→ 允许拼，但**必须重跑四扇区**（rescore: required）
 *   one-side 同题同分 → 只保留其中一份（更小/依赖更少），**绝不缝合源码**
 * 明确禁止：同题不同分还去拼（各取一半没有判据能证明 1+1≥2，这是把两个都对的拼成都错）。
 */
export function tryCompose(a, b, opts = {}) {
  const fa = sectorFacts(a); const fb = sectorFacts(b);
  const ba = blockedBy(fa, opts); const bb = blockedBy(fb, opts);
  if (ba || bb) return { accepted: false, mode: null, reason: '有一侧机械扇区没过：' + [ba && fa.who + ' ' + ba, bb && fb.who + ' ' + bb].filter(Boolean).join('；') };
  if (!fa.unit || !fb.unit) return { accepted: false, mode: null, reason: '缺 unit，无法判断是同一单元还是不同单元' };
  // 同一单元 → 两份实现是竞争关系，只能选一个；哪怕路径写得不一样也不许拼。
  if (fa.unit === fb.unit) {
    const va = Number.isFinite(fa.meter.verified) ? fa.meter.verified : -1;
    const vb = Number.isFinite(fb.meter.verified) ? fb.meter.verified : -1;
    if (va !== vb) return { accepted: false, mode: null, reason: '同一单元、分数不同（' + va + ' vs ' + vb + '）—— 选高者，不拼' };
    const smaller = (fa.meter.bytes ?? Number.MAX_SAFE_INTEGER) <= (fb.meter.bytes ?? Number.MAX_SAFE_INTEGER) ? fa : fb;
    return { accepted: true, mode: 'one-side', keep: smaller.who, unit: fa.unit, file: smaller.file, rescore: 'not-needed', suture: false, reason: '同一单元、同分，只保留更小的一份（' + (smaller.meter.bytes ?? '未知') + ' B）；源码不缝合' };
  }
  return { accepted: true, mode: 'join', units: [fa.unit, fb.unit], files: [fa.file, fb.file], rescore: 'required', suture: false, reason: '两份改的是不同单元，可以拼；拼完必须重跑四扇区，成绩不低于较高一侧才收' };
}

export function formatPick(r) {
  if (!r || r.ok !== true) {
    return '[择优] 出不了结论：' + ((r && (r.degraded || []).join('、')) || '没有候选');
  }
  const lines = ['[择优] 采纳 ' + r.pick + (r.file ? ' · ' + r.file : '') + (r.degraded.length ? ' · 降级：' + r.degraded.join('、') : '')];
  for (const o of r.ordered) {
    lines.push('  · ' + o.who + '　真值 ' + (o.verified ?? '未知') + ' · 单位代价 ' + (o.unit === null ? '算不出' : Math.round(o.unit)) + ' · tri ' + (o.tri ?? '未知'));
  }
  for (const x of r.rejected) lines.push('  ✗ ' + x.who + ' 被 ' + x.sector + ' 挡下（' + x.why + '）');
  lines.push('  四扇区分层过滤，不做票数平均；mech 是否决权，tri 只定方向');
  return lines.join(String.fromCharCode(10));
}

/** 候选集的整体裁决：择优 + （可选）两两整合建议。 */
export function arbitrate(cands, opts = {}) {
  const rank = rankCandidates(cands, opts);
  const pairs = [];
  if (opts.compose !== false) {
    const ok = (cands || []).map(sectorFacts).filter((f) => !blockedBy(f, opts));
    for (let i = 0; i < ok.length; i += 1) {
      for (let j = i + 1; j < ok.length; j += 1) pairs.push(tryCompose(ok[i], ok[j], opts));
    }
  }
  return { contract: CANDIDATE_CONTRACT, ...rank, compose: pairs };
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