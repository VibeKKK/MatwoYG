// lib/tree-split.mjs —— 把「多层」变成真的：机械切分，不调模型。
//
// 为什么要有这个文件：tools/tree.mjs 第一版把 depth 当乘数用 —— 3 层 × 3 路 = 27 个叶子，
// 但 27 个叶子拿到的提示词**一模一样**。那不是树，那是同一句话问 27 遍，
// 然后拿 27 张同源答案的平均数冒充「多层收敛」。测出来的「27/27 核过、冲突率 0/27」
// 其实是同一个模型复制 27 份，一点信息都没多。
//
// 真树的唯一硬要求：**上一层把工作切成互不重叠的片**，每个叶子只看自己那片。
// 切分必须是机械的（行区间），因为只有机械切分才能在 0 次模型调用下证明「不重不漏」。
// 没有可分片的输入时不假装有树 —— 折叠成 1 层并把原因写在 note 里。

export const SPLIT_CONTRACT = 'atwo-tree-split/1';

/** 把 total 行切成 k 段连续区间，覆盖 1..total，不重不漏。 */
export function sliceRanges(total, n) {
  const L = Math.max(0, Math.floor(Number(total) || 0));
  if (!L) return [];
  const k = Math.max(1, Math.min(Math.floor(Number(n) || 1), L));
  const out = [];
  for (let i = 0; i < k; i += 1) {
    const from = Math.floor((i * L) / k) + 1;
    const to = Math.max(from, Math.floor(((i + 1) * L) / k));
    out.push({ from, to });
  }
  return out;
}

/** parts^d >= leaves 的最小 d；用来如实报「实际几层」。 */
export function depthOf(leaves, parts) {
  const p = Math.max(2, Math.floor(Number(parts) || 2));
  let d = 1;
  let cap = p;
  while (cap < leaves) { d += 1; cap *= p; if (d > 12) break; }
  return d;
}

const linesOf = (text) => String(text).split(/\r?\n/);

/**
 * 规划一棵真树。
 * opts: { task, depthMax, parts, sources:[{file,text}], maxLeaves }
 * 返回 { contract, requested, real, sources, units, note }
 * unit: { id, file, from, to, header, text }
 */
export function planTree(opts = {}) {
  const task = String(opts.task || '').trim();
  const depthMax = Math.max(1, Math.floor(Number(opts.depthMax) || 1));
  const parts = Math.max(1, Math.floor(Number(opts.parts) || 1));
  const cap = Math.max(1, Math.floor(Number(opts.maxLeaves) || 27));
  // 2026-12-07 十轮实测：真正决定召回的是每片多少行，不是多少层。
  // 给 --lines-per-slice 就按行数反推叶子数（覆盖 parts^depth 的乘法）。
  const perSlice = Math.max(0, Math.floor(Number(opts.linesPerSlice) || 0));
  const sources = (Array.isArray(opts.sources) ? opts.sources : [])
    .filter((s) => s && s.file && typeof s.text === 'string')
    .map((s) => ({ file: String(s.file), lines: linesOf(s.text) }));
  const requested = { depth: depthMax, parts, leaves: Math.pow(parts, depthMax), linesPerSlice: perSlice || null };

  if (!sources.length) {
    return {
      contract: SPLIT_CONTRACT,
      requested,
      real: { depth: 1, leaves: 1, collapsed: true },
      sources: [],
      units: [{ id: 'leaf-1', file: null, from: null, to: null, header: '[1/1] 整段任务（没有可分片的输入）', text: '' }],
      note: '没有可分片的输入：depth 折叠成 1 层。把同一个提示词发 ' + requested.leaves + ' 遍不叫多层，那只是同一句话问很多遍。',
    };
  }

  const totalLines = sources.reduce((a, s) => a + s.lines.length, 0);
  const wantBySlice = perSlice > 0 ? Math.ceil(totalLines / perSlice) : 0;
  const want = Math.max(1, Math.min(wantBySlice || requested.leaves, totalLines, cap));

  // 按行数比例分配，每个来源至少 1 段（want >= 来源数时）
  const quota = sources.map((s) => (want >= sources.length ? 1 : 0));
  let left = want - quota.reduce((a, b) => a + b, 0);
  const raw = sources.map((s) => (want * s.lines.length) / totalLines);
  const order = sources.map((s, i) => ({ i, frac: raw[i] - Math.floor(raw[i]) })).sort((a, b) => b.frac - a.frac);
  sources.forEach((s, i) => { quota[i] += Math.max(0, Math.floor(raw[i]) - (want >= sources.length ? 1 : 0)); });
  let sum = quota.reduce((a, b) => a + b, 0);
  for (const o of order) {
    if (sum >= want) break;
    quota[o.i] += 1;
    sum += 1;
  }
  for (let i = 0; i < quota.length && sum > want; i += 1) {
    const take = Math.min(quota[i] - (want >= sources.length ? 1 : 0), sum - want);
    if (take > 0) { quota[i] -= take; sum -= take; }
  }

  const units = [];
  sources.forEach((s, i) => {
    const ranges = sliceRanges(s.lines.length, quota[i]);
    for (const r of ranges) {
      units.push({
        file: s.file,
        from: r.from,
        to: r.to,
        text: s.lines.slice(r.from - 1, r.to).join('\n'),
        lines: s.lines.length,
      });
    }
  });

  const n = units.length;
  units.forEach((u, i) => {
    u.id = 'leaf-' + (i + 1);
    u.header = '[' + (i + 1) + '/' + n + '] ' + u.file + ' 第 ' + u.from + '–' + u.to + ' 行（共 ' + u.lines + ' 行）';
  });

  const collapsed = n < requested.leaves;
  const realDepth = depthOf(n, parts);
  const note = collapsed
    ? '要 ' + requested.leaves + ' 个叶子（' + parts + '^' + depthMax + '），可切的只有 ' + totalLines + ' 行 → 实际切成 ' + n + ' 片、' + realDepth + ' 层。不凑数：宁可浅一层，也不把同一段发两遍。'
    : '按行机械切成 ' + n + ' 片，互不重叠、合起来是完整输入（' + totalLines + ' 行）。';

  return {
    contract: SPLIT_CONTRACT,
    requested,
    real: { depth: realDepth, leaves: n, collapsed },
    sources: sources.map((s) => ({ file: s.file, lines: s.lines.length, slices: quota[sources.indexOf(s)] })),
    units,
    note,
    task,
  };
}

/** 叶子提示词：只给它那一片，附切分头，防止它替别处下结论。 */
export function unitPrompt(plan, unit, instruction) {
  if (!unit || !unit.file) return [plan.task || '', instruction || ''].filter(Boolean).join('\n\n');
  // 2026-12-07 实测：只给「本片 1-18 行」时，模型靠自己数行，整片系统性偏一行
  // （a.mjs 的 for 循环在第 9 行，它写第 10 行）→ 机械核验判 excerpt-elsewhere，全片作废。
  // 行号直接印在左边，模型就不用算了 —— 这和父审提示词里「左列是真实行号」是同一招。
  const numbered = String(unit.text).split('\n')
    .map((line, i) => String(unit.from + i).padStart(5) + ' | ' + line)
    .join('\n');
  return [
    plan.task || '',
    '你只负责下面这一片，别的片有别人负责 —— 不要替其它片下结论，也不要把这片之外的代码当依据。',
    unit.header,
    '下面的行号就是文件里的真实行号（左列），引用时照抄左列的数字，不要自己数。',
    '----- 原文 -----',
    numbered,
    '----- 原文结束 -----',
    instruction || '',
  ].filter(Boolean).join('\n\n');
}
