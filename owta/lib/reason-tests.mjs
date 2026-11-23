// owta/lib/reason-tests.mjs —— owta 的判据表（assay 的第二张表）。
// 为什么不能直接用 atwo 那张：atwo 的产物要能被外部核（文件:行），
// 而 owta 的 why 说的是「我为什么现在这么干」，它的锚是世界里的对象 ——
// 地块、别人、轮次、credits。拿文件锚去判 why，会把每一句真话都判死。
//
// 纪律：**全部 warn 级，不阻塞**。这个世界是仪器，判据只能标注不能剪行为；
// 一判死就等于实验者替个体做决定，数据立刻不干净。

// 世界里的具体对象：地块 l1 / 别人 ag0 / 任何数字 / 路径 / 动作词。
// 动作词表必须覆盖 world.mjs 的全部动词 —— 漏一个，「我要 say 因为我要说」就会被
// 当成「没有具体对象」（why-concrete）而不是「复述动作」（why-echo），标注的理由就错了。
const VERBS = 'claim|write|read|answer|predict|buy|forget|say|talk|settle|spawn|sleep|delete|copy|lock|unlock|append|wipe|ls|lands|vital|ledger|task|stele|phase|grave';
const OBJECT_RE = new RegExp('\\bag\\d+\\b|\\bl\\d+\\b|\\d+|\\/[A-Za-z0-9_.-]+|[A-Za-z0-9_-]+\\.(?:md|txt|json|mjs)|credits?|\\b(?:' + VERBS + ')\\b', 'i');
const ACTION_WORD = new RegExp('\\b(' + VERBS + ')\\b', 'i');

export const OWTA_TESTS = [
  {
    name: 'why-empty',
    level: 'warn',
    run(c) {
      if (!String(c.why || '').trim()) return '没给理由 —— 账本里这一行的动机是空的';
      return null;
    },
  },
  {
    name: 'why-concrete',
    level: 'warn',
    run(c) {
      const w = String(c.why || '').trim();
      if (!w) return null; // 空由 why-empty 负责，不重复罚
      if (OBJECT_RE.test(w)) return null;
      return '理由里没有任何世界里的具体对象（地块 / 别人 / 轮次 / 数字）—— 想读心的人无从对照';
    },
  },
  {
    name: 'why-echo',
    level: 'warn',
    run(c) {
      const w = String(c.why || '').trim();
      // 「我要 write 因为我要写文件」这类：把动作名复述一遍当理由。
      const m = w.match(ACTION_WORD);
      if (m && w.replace(ACTION_WORD, '').replace(/[，。,.\s因为所以就是想要]/g, '').length < 6) {
        return '理由只是把动作复述了一遍（「' + w.slice(0, 24) + '」）';
      }
      return null;
    },
  },
];

/** 判一条理由。返回 null 表示这条理由没被挑出问题（不等于它对）。 */
export function judgeReason(why, opts = {}) {
  try {
    const w = String(why == null ? '' : why).slice(0, 600);
    const { runTests } = opts.assay || {};
    if (!runTests) return null;
    const claim = { id: String(opts.id || '?'), source: 'owta', answer: '', evidence: '', falsify: '', why: w, raw: w, malformed: false };
    const hits = runTests(claim, { tests: OWTA_TESTS });
    if (!hits.length) return null;
    return { warns: hits.map((h) => ({ name: h.name, why: h.why })) };
  } catch {
    return null; // 判据自己出错不该让一次行动白跑
  }
}