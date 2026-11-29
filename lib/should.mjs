// lib/should.mjs —— 要不要派活：把「每次临场权衡」压成一次可解释的函数调用。
//
// 为什么需要它（真事）：今天唯一那次 atwo fanout 自审计，本该自己干，结果卡了 17 分钟。
// 连写这个工具的人都会在临场权衡上判错，说明「该不该派」不能靠想起来，得让它自己开口。
//
// 纪律：
//   1. 每条判据都能指出「哪个词触发的」，不搞黑箱打分 —— AI 看不懂理由就不会照办。
//   2. 四种结论：delegate（atwo 派）/ expand（owta 扩量）/ self（自己干）/ either（都行，但偏一侧）。
//      delegate 与 expand 都是并行，但并行的是什么不一样：
//      atwo fanout 并行的是「单元」—— N 份互不相同的产物，分而治之，每份都要对；
//      owta 并行的是「尝试」—— 同一个问题 N 个独立个体各试一遍，产出的是分布不是答案。
//      判错的代价不对称：该扩却派了，会拿回一份看着像结论的东西；该派却扩了，会拿回一堆没法收的候选。
//      永不返回「建议询问用户」——问人等于把成本又转回给人。
//   3. veto 优先：不可撤回的操作（删库 / 强推 / 提交 / 改契约）一律 self，不看分。

/** 热点文件：多路并行会互相顶掉的文件。派活撞这些必然返工。 */
export const HOT_FILES = [
  'atwo.mjs',
  'orchestra.mjs',
  'lib/cli-spec.mjs',
  'lib/fanout-run.mjs',
  'lib/fanout.mjs',
  'lib/prompt.mjs',
  'vm/oracle-contract.json',
  'package.json',
];

/** 不可撤回 / 影响面不可控 —— 这类任务派出去，出错没有第二次机会。 */
const VETO = [
  { re: /rm\s+-rf|删库|清空|格式化磁盘|drop\s+table/i, why: '不可撤回的破坏性操作' },
  { re: /git\s+push\s+--force|强推|git\s+reset\s+--hard/i, why: '会改写别人的历史' },
  // 「提交」这个词本身不是签字动作：02:19 实测，一份只是提到「提交号可查」的讨论简报被判 -99，
  // 逼得只能 --force-should —— 一个会被常态绕过的闸门等于没有闸门。所以收窄到动作形态。
  { re: /git\s+commit|git\s+push|push\s+origin|\bcommit\s+-m\b|(?:帮我|请|直接|然后)\s*提交|提交(?:代码|改动|到|并|一下)/i, why: '签字动作不许代签' },
  { re: /contract\.json|契约改|authority\.json|SHARED\.md/i, why: '契约与治理文件只有人/rank1 能改' },
];

// 写动作 vs 读动作：同一个文件名，在「读它」和「改它」里是完全不同的事。
// 实测（2026-11-17）：插件 atwo_fanout 传了一个只读审计任务，因为文本里有 atwo.mjs / package.json
// 直接被判 self 拒掉（exit 3）—— 判据抓的是文件名，不是要对文件做什么。
const WRITE_VERB = /(改|写|新增|加入|加上|加进|插入|删|去掉|移除|替换|换成|重命名|重构|实现|修|补|迁移|合并|拆分|注入|接线|落盘|生成|加到|塞进|设为|置为|覆盖|调整|更新|整理成)/;
const READ_VERB = /(看|读|查|审|评估|分析|列出|罗列|解释|在哪|是什么|说清|核对|复查|有没有|是否|盘点|对齐|比对)/;

const SIGNALS = [
  {
    key: 'multi', weight: 3, side: 'delegate',
    // 「一个」不算多份 —— 一开始写成 \d+个，结果「加一个分支」被当成批量任务（真踩过）。
    // 「三个调用点」不是三份产物 —— 中文数词后面必须跟可数产物才算 multi（2026-11-19 实测误判）。
        re: /(?:[1-9]\d+|十|几十|[二三四五六七八九十两]+)\s*个\s*(?:文件|模块|任务|单元|函数|类|测试|文档|片|包)|每个|逐个|全部|所有|批量|各自|分别|清单|多份|多路/,
    why: '多份同类产物 —— 多路并行才划得来',
  },
  {
    key: 'independent', weight: 3, side: 'delegate',
    re: /独立|互不相干|互不影响|不同仓库|并行|同时(跑|做|开)|各自独立/,
    why: '彼此独立 —— 拆分没有对齐成本',
  },
  {
    key: 'mechanical', weight: 2, side: 'delegate',
    re: /重命名|统一改成|统一为|格式化|替换成|补(注释|类型|文档)|机械|套路化|模板化/,
    why: '机械改造 —— 不需要判断力，只需要手',
  },
  {
    key: 'research', weight: 2, side: 'delegate',
    re: /调研|对比(一下|几个)|收集|列出|查一下|搜一下|罗列|盘点/,
    why: '收集类 —— 结论才是交付物，过程不值得占用主上下文',
  },
  {
    key: 'needs-context', weight: -3, side: 'self',
    re: /刚才|上面(说|写)|前面(说|那)|我们(讨论|说)|这个文件|这段代码|我(在|想|的)|上下文|你还记得/,
    why: '依赖我脑里的上下文 —— 交接描述成本 ≈ 自己做一半',
  },
  {
    key: 'judgment', weight: -3, side: 'self',
    re: /评估|判据|决策|权衡|该不该|值不值|为什么|可信吗|打分|评分|定夺/,
    why: '判断类 —— 派出去等于把判定权交给没有上下文的人',
  },
  {
    key: 'must-run', weight: -2, side: 'self',
    re: /跑(一遍)?测试|实测|复现|上机|验证(一下)?|真跑|压测/,
    why: '要真跑环境 —— 子会话卡住时你看不见，一次失败能吃光十次收益',
  },
  {
    key: 'trivial', weight: -2, side: 'self',
    re: /^.{0,12}$/,
    why: '小活 —— spawn 5–10s + 注入 400–800 token 摊不回本',
  },
];
// ── owta 岔口：并行的是「尝试」，不是「单元」 ──
// 判据来自 94 个真实世界的读数（owta/experiments/results/），不是想象：
//   · 一个世界 4 个体 × 8 轮 = 541s，产出 4 条可判死判据 + 1 条因果链被证明
//   · 单次调用 0.6–1.7s（ollama 本地），比 codebuddy 便宜一个量级
//   · 94 个世界 7,186 次 answer —— 它会干活，但 predict 只有 90 次、buy 0 次
// 所以它擅长的不是「想得更深」，是「同样的事独立做很多遍，再看它们分不分散」。
const OWTA_SIGNALS = [
  {
    key: 'explore', weight: 3, side: 'expand',
    re: /哪种(更好|写法|做法|方案|更)|哪个更好|哪些方案|候选|解空间|试几种|比较几种|有没有别的(写法|做法)|换个(思路|写法)/,
    why: '解空间探索 —— 要的是一批互不相同的候选，不是一份定稿',
  },
  {
    key: 'many-trials', weight: 3, side: 'expand',
    re: /几十次|上百次|大量(尝试|试)|反复试|试很多|多次尝试|跑很多(遍|次)|采样|多轮|反复(跑|试)/,
    why: '要跑很多次才看得出规律 —— 单次结果没有意义',
  },
  {
    key: 'distribution', weight: 2, side: 'expand',
    re: /大多数(情况|人)|通常(会|是)|概率|倾向|分布|统计|多少比例|会不会都|一般(情况|会)/,
    why: '要看分布而不是看一份 —— 一个样本回答不了「通常」',
  },
  {
    key: 'adversarial', weight: 2, side: 'expand',
    re: /互相影响|竞争|博弈|对手|不同人|各自(算|判断|决定)|别人会不会|独立(行动|决定)/,
    why: '多个独立主体互相影响 —— 这种结果只能多体跑出来',
  },
  {
    key: 'cheap-at-scale', weight: 1, side: 'expand',
    re: /本地(模型|跑)?|离线|不花钱|零成本|便宜|免费/,
    why: '单次成本必须极低 —— 这是本地通道的地盘',
  },
  {
    key: 'need-verdict', weight: -3, side: 'none',
    re: /可核|逐字|引用|交给(别人|他)|交付|别人要|外部(验|核)|测试通过|一行都不能错|要能引用/,
    why: '产物要交给别人核 —— 那是 atwo 的地盘，owta 的产物没有可核锚点',
  },
  {
    key: 'one-answer', weight: -3, side: 'none',
    re: /只要一个|给我一个|唯一(正确|答案)|标准答案|确切答案|就一个答案/,
    why: '只要一个答案 —— 扩量等于把成本乘 N 倍换回同一个东西',
  },
];

/**
 * 判一次「该不该派」。
 * @param {string} task 任务原文（就一句话，不要加工）
 * @param {{hotFiles?: string[], parts?: number, timeoutMs?: number}} [opts]
 */
export function shouldDelegate(task, opts = {}) {
  const text = String(task == null ? '' : task);
  const hot = opts.hotFiles || HOT_FILES;

  const vetoed = VETO.filter((v) => v.re.test(text)).map((v) => v.why);
  if (vetoed.length) {
    return {
      contract: 'atwo-should/2',
      verdict: 'self',
      score: -99,
      vetoed,
      signals: [],
      why: '不派：' + vetoed.join('、'),
      est: null,
      contract_note: 'veto 优先于任何正分',
    };
  }

  const signals = [];
  let score = 0;
  const expandSignals = [];
  let expandScore = 0;
  for (const s of SIGNALS) {
    const m = text.match(s.re);
    if (!m) continue;
    const evidence = m[0];
    // 同一条判据只算一次：关键词堆砌不该把分堆上去。
    const w = s.weight;
    signals.push({ key: s.key, weight: w, side: s.side, evidence, why: s.why });
    score += w;
  }

  // 热点文件单独扫：出现具体文件名比「这个文件」更硬。
  // 但只读任务不算冲突：读一个文件不会跟别人顶掉它，只有写才会。
  // 判据要窄 —— 必须「明确有读动作 且 没有任何写动作」才免罚，模糊文本仍按冲突处理。
  const hotHit = hot.filter((f) => text.includes(f));
  if (hotHit.length) {
    const writes = WRITE_VERB.test(text);
    const reads = READ_VERB.test(text);
    if (!writes && reads) {
      signals.push({
        key: 'hot-file-readonly', weight: 0, side: 'neutral', evidence: hotHit.join(','),
        why: '提到热点文件但是只读任务 —— 不构成并行冲突',
      });
    } else {
      signals.push({ key: 'hot-file', weight: -3, side: 'self', evidence: hotHit.join(','), why: '命中热点文件 —— 多路并行会互相顶掉' });
      score -= 3;
    }
  }

  // owta 侧打分：与 atwo 侧互不干扰 —— 两条路都强时不是二选一，是流水线
  for (const t of OWTA_SIGNALS) {
    const m = text.match(t.re);
    if (!m) continue;
    expandSignals.push({ key: t.key, weight: t.weight, side: t.side, evidence: m[0], why: t.why });
    expandScore += t.weight;
  }

  let verdict = score >= 3 ? 'delegate' : score <= -2 ? 'self' : 'either';
  // 两条路都强 = 先扩再收：owta 出候选，atwo 收成可核的结论。
  // 只有 owta 强 = 扩量；atwo 强或打平 = 保持原判。
  let pipe = null;
  if (expandScore >= 3 && score >= 3) {
    pipe = 'owta→atwo';
  } else if (expandScore >= 3 && score < 3) {
    verdict = 'expand';
    pipe = 'owta';
  }
  // owta 明确不适用（要可核 / 只要一个答案），而 atwo 侧又没扣分 → 这是 atwo 的地盘。
  // 只在「either 且 owta 明明说了不行」时弱推，不动 atwo 已有的判断。
  if (verdict === 'either' && expandScore <= -3 && score >= 0) verdict = 'delegate';
  const parts = Math.max(2, Math.min(6, Number(opts.parts) || (signals.some((s) => s.key === 'independent') ? 3 : 4)));
  const timeoutMs = Number(opts.timeoutMs) || 180000;

  // owta 代价：541s / (4 个体 × 8 轮) ≈ 17s 每格（settle-15 实测，concurrency 4 · ollama）
  const eAgents = Math.max(2, Math.min(6, Number(opts.agents) || 3));
  const eRounds = Math.max(2, Math.min(8, Number(opts.rounds) || 4));
  const est = verdict === 'expand' ? {
    agents: eAgents,
    rounds: eRounds,
    totalSec: Math.round(30 + eAgents * eRounds * 17),
    spendUsd: 0,
    note: '本地通道不花钱；花的是墙钟 —— 一个世界跑完才有分布，中途看不出东西',
  } : verdict === 'delegate' ? {
    parts,
    // 实测：3 路 12.3s 子 + 13.7s 父审；6 路 7.2s；启动 5–10s/路（实测 5.0–8.2s）。
    childSec: Math.round(6 + parts * 4),
    reviewSec: 14,
    totalSec: Math.round(6 + parts * 4 + 14),
    injectTokens: 400 + parts * 150,
    ctxSaveTokens: 3000,
    worstCaseSec: Math.round((timeoutMs * 2 + 120000) / 1000),
    note: '最坏情况（deadline 兜底）会跑 ' + Math.round((timeoutMs * 2 + 120000) / 1000) + 's，一次失败能吃光十次收益',
  } : null;

  const plus = signals.filter((s) => s.weight > 0);
  const minus = signals.filter((s) => s.weight < 0);
  const why = verdict === 'expand'
    ? '扩：' + expandSignals.filter((t) => t.weight > 0).map((t) => t.why).join('；')
    : verdict === 'delegate'
    ? '派：' + plus.map((s) => s.why).join('；')
    : verdict === 'self'
      ? '自己干：' + (minus.length ? minus.map((s) => s.why).join('；') : '没有值得拆的信号')
      : '两边都行（权重打平）：派能省上下文，自干能省一次验收；偏 ' + (plus.length >= minus.length ? '派，先 --dry-run 看计划' : '自干');

  return { contract: 'atwo-should/2', verdict, score, expandScore, vetoed: [], signals, expandSignals, pipe, why, est };
}

/** 人读版：一行结论 + 触发词 + 代价。 */
export function formatShould(r) {
  const lines = [];
  const NAME = {
    delegate: '派给子会话（atwo fanout）',
    expand: '扩量（owta 世界）',
    self: '自己干',
    either: '都可以（偏一侧）',
  };
  lines.push('结论：' + (NAME[r.verdict] || r.verdict) + '（score ' + r.score + (r.expandScore ? ' · 扩 ' + r.expandScore : '') + '）');
  if (r.pipe === 'owta→atwo') {
    lines.push('流水线：先 owta 出候选 → 再 atwo 收成可核结论（两条路都强，不是二选一）');
  }
  lines.push(r.why);
  if (r.signals.length) {
    lines.push('');
    lines.push('判据：');
    for (const s of r.signals) {
      lines.push('  ' + (s.weight > 0 ? '+' : '') + s.weight + '  ' + s.key + '  ←「' + s.evidence + '」');
    }
  }
  if (r.est && r.verdict === 'expand') {
    lines.push('');
    lines.push('代价：' + r.est.agents + ' 个体 × ' + r.est.rounds + ' 轮 ≈ ' + r.est.totalSec + 's，$' + r.est.spendUsd);
    lines.push('       ' + r.est.note);
  } else if (r.est) {
    lines.push('');
    lines.push('代价：' + r.est.parts + ' 路 ≈ ' + r.est.childSec + 's 子 + ' + r.est.reviewSec + 's 审 = ' + r.est.totalSec + 's，注入 ≈ ' + r.est.injectTokens + ' token，省下主上下文 ≈ ' + r.est.ctxSaveTokens + ' token');
    lines.push('       ' + r.est.note);
  }
  return lines.join('\n');
}