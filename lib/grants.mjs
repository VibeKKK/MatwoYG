// MatwoYG · L5 人层的最小形态：**人给的边界，机器执行**。
//
// 存在理由：AI 使用层和用户层都不是新层 —— 它们是同一个闭环的两端。
//   AI 使用层 = 求（AI 要干活）
//   用户层    = 供（人给权威、给真值、给预算）
// 中间夹着的才是 Ground（真值）和 Bazaar（验收）。
// 所以这两层一起填，第一件要建的不是报表也不是判据，是**授权书**：
// 没有它，「该不该用」「先问价」「别乱跑」三条都无处落地。
//
// 三条硬纪律：
// 1. **人垄断授权** —— AI 不能给自己发授权；提权只能提 openq 问题，人答了才生效。
// 2. **三态不是两态** —— allow / ask / deny。超限多数时候该「问」而不是「拒」：
//    拒绝会让 AI 绕路（换通道、拆两批），问会让人知道边界在哪。
// 3. **没有授权书时用保守默认，并明说自己用的是默认** —— 不安静地假装有授权。
//
// 纯函数层：不读盘、不取时间、不随机（测试有源码守卫）。

export const GRANTS_CONTRACT = 'atwo-grants/1';

export const VERDICT = { allow: 'allow', ask: 'ask', deny: 'deny' };

// 默认授权：给最小的能干活空间，不能写、不能跑命令、成本上限 1 美元/天。
export const DEFAULTS = {
  partsMax: 4,
  costUsdPerDay: 1,
  allowWrite: false,
  allowRun: false,
  lanes: ['ollama'],
};

// 任何 AI 都不能自己做的事：改授权本身、改真值定义、删账本。
export const HUMAN_ONLY = ['grant set', 'grant reset', 'ground define', 'ledger wipe'];

// 不花钱的通道（成本类 = free）。真源是 lib/lanes.mjs 的 cost 字段，
// 那份表要异步加载（会拖进 agents，几十兆），所以这里放一份同步副本；
// 两边漂了由 test/grant_free_lane.test.mjs 当场判红，不靠人记。
//
// 为什么需要这份名单：钱的闸门原本连 $0 的调用也拦 —— 实测「今天已花 $5.0192，这一调预计 $0.0000，超过上限 $5」，
// 结果本地 ollama（不花钱、不联网）一起被锁死。钱的边界应该只管花钱的路。
export const FREE_COST_LANES = new Set(['ollama', 'trae', 'workbuddy', 'doubao', 'qwen', 'qoder']);

export function defaultGrants() {
  return { contract: GRANTS_CONTRACT, version: 1, owner: 'YG', defaults: { ...DEFAULTS, lanes: [...DEFAULTS.lanes] }, grants: {} };
}

// 合成本次调用实际适用的额度（通道级覆盖默认）。
export function limitOf(lane, grants) {
  const g = grants || defaultGrants();
  const base = { ...DEFAULTS, ...(g.defaults || {}) };
  const over = (g.grants || {})[lane] || {};
  const merged = { ...base, ...over };
  // 通道级覆盖存在 = 人已经为这个通道签过字 → 它自动进入允许名单（不需要再写一遍 lanes）。
  const hasOver = Object.keys(over).length > 0;
  if (Array.isArray(over.lanes)) merged.lanes = over.lanes;
  else if (hasOver && !merged.lanes.includes(lane)) merged.lanes = [...merged.lanes, lane];
  return merged;
}

export function usingDefaults(grants) {
  const g = grants || {};
  const hasDefaults = g.defaults && Object.keys(g.defaults).length > 0;
  const hasGrants = g.grants && Object.keys(g.grants).length > 0;
  return !hasDefaults && !hasGrants;
}

// 核心判据。返回 { verdict, reason, limit }。
// ctx: { verb, lane, parts, write, run, costToday, estimateUsd, by }
export function resolve(ctx, grants) {
  const c = ctx || {};
  const g = grants || defaultGrants();
  const verb = String(c.verb || '');
  const lane = String(c.lane || 'ollama');
  const lim = limitOf(lane, g);
  const who = String(c.by || 'ai');

  const deny = (reason) => ({ verdict: VERDICT.deny, reason, limit: lim });
  const ask = (reason) => ({ verdict: VERDICT.ask, reason, limit: lim });
  const ok = (reason) => ({ verdict: VERDICT.allow, reason, limit: lim });

  // 1) 人垄断的部分：AI 一律不许
  if (who !== 'human' && HUMAN_ONLY.some((x) => verb === x || verb.startsWith(x + ' '))) {
    return deny('「' + verb + '」是人的事 —— AI 不能给自己发授权，也不能改真值定义');
  }

  // 2) 通道不在允许列表：换通道，不是拒绝
  const lanes = Array.isArray(lim.lanes) && lim.lanes.length ? lim.lanes : DEFAULTS.lanes;
  if (c.lane && !lanes.includes(lane)) {
    return ask('通道 ' + lane + ' 不在授权名单里（' + lanes.join('/') + '）—— 要么换通道，要么把人把它加进来');
  }

  // 3) 路数超限
  if (Number.isFinite(c.parts) && c.parts > lim.partsMax) {
    return ask('要派 ' + c.parts + ' 路，授权只到 ' + lim.partsMax + ' 路');
  }

  // 4) 写工作树
  if (c.write && !lim.allowWrite) {
    return ask('这次要写文件，但 ' + lane + ' 没有写权限（只读是默认）');
  }
  if (c.write && lim.allowWrite && isExpired(lim)) {
    return ask(lane + ' 的写权限到 ' + lim.until + ' 已经过期，要人重新放一句（mg grant set --lane ' + lane + ' --write --until 新日期 --by human）');
  }

  // 5) 跑命令
  if (c.run && !lim.allowRun) {
    return ask('这次要跑命令，但 ' + lane + ' 没有执行权限');
  }

  // 6) 成本。只管花钱的路：free 通道（本地 ollama / 有客户端就能用的 GUI 通道）
  //    不该被钱包余额挡住 —— 不然「钱花完了」会连带把「不花钱的活」一起关掉。
  const today = Number.isFinite(c.costToday) ? c.costToday : 0;
  const est = Number.isFinite(c.estimateUsd) ? c.estimateUsd : 0;
  const laneFree = typeof c.laneFree === 'boolean' ? c.laneFree : FREE_COST_LANES.has(lane);
  if (!laneFree && lim.costUsdPerDay >= 0 && today + est > lim.costUsdPerDay) {
    return ask('今天已花 $' + today.toFixed(4) + '，这一调预计 $' + est.toFixed(4) + '，超过上限 $' + lim.costUsdPerDay);
  }

  return ok('在授权内（' + lane + ' · 最多 ' + lim.partsMax + ' 路 · ' + (laneFree ? '这条通道不花钱，钱的闸门不管它' : '今日 $' + today.toFixed(4) + '/$' + lim.costUsdPerDay) + '）');
}

// 超授权的调用该问什么 —— 直接生成一条 openq 入参，让人一句话就能答。
export function toAskInput(ctx, verdict) {
  const c = ctx || {};
  const v = verdict || {};
  const verb = String(c.verb || '动作');
  const lane = String(c.lane || 'ollama');
  return {
    q: '要不要放开「' + verb + '」到 ' + (c.parts ? c.parts + ' 路' : '这次的范围') + '（' + lane + '）',
    options: ['这次放行', '永久放开', '不放开'],
    fallback: '不放开',
    why: v.reason || '超出现有授权',
    blocks: '这次调用要等授权',
    from: 'atwo grant',
  };
}

export function isExpired(entry, now = Date.now()) {
  if (!entry || entry.until == null) return false;
  const until = String(entry.until);
  const ts = /^\d{4}-\d{2}-\d{2}$/.test(until)
    ? Date.parse(until + 'T23:59:59.999')
    : Date.parse(until);
  if (Number.isNaN(ts)) return false;
  const at = typeof now === 'number' ? now : (now instanceof Date ? now.getTime() : Date.parse(String(now)));
  if (Number.isNaN(at)) return false;
  return at > ts;
}

export function formatGrants(grants) {
  const g = grants || defaultGrants();
  const lines = [];
  const d = { ...DEFAULTS, ...(g.defaults || {}) };
  lines.push('授权书 ' + (g.owner || '（未署名）') + ' · version ' + (g.version || 1) + (usingDefaults(grants) ? ' · **这是默认授权，还没有人签过**' : ''));
  lines.push('默认：最多 ' + d.partsMax + ' 路 · 今日上限 $' + d.costUsdPerDay + ' · 写' + (d.allowWrite ? '允许' : '禁止') + ' · 执行' + (d.allowRun ? '允许' : '禁止') + ' · 通道 ' + (d.lanes || []).join('/'));
  const gs = g.grants || {};
  const keys = Object.keys(gs);
  if (!keys.length) lines.push('通道级覆盖：无');
  else {
    lines.push('通道级覆盖：');
    for (const k of keys) {
      const x = gs[k] || {};
      const row = [
        x.partsMax != null ? x.partsMax + ' 路' : null,
        x.costUsdPerDay != null ? '$' + x.costUsdPerDay + '/天' : null,
        x.allowWrite != null ? (x.allowWrite ? '可写' : '只读') : null,
        x.allowRun != null ? (x.allowRun ? '可执行' : '不执行') : null,
        x.until ? '到 ' + x.until : null,
      ].filter(Boolean).join(' · ');
      lines.push('  ' + k + '：' + row + (isExpired(x) ? '（已过期）' : ''));
    }
  }
  lines.push('人垄断：' + HUMAN_ONLY.join(' / ') + ' —— AI 一律不许');
  return lines.join(String.fromCharCode(10));
}
