// assay/tests.mjs —— 判据注册表。每条判据独立、可单测、不调模型。
// 设计原则：判据只做「能不能查」，不做「对不对」。
// 「对不对」需要领域知识，那是父审/人干的活；判据只负责把不该占用判断带宽的东西挡掉。
// 一条判据一个 level：fail（不能用）/ warn（能用但要自己核）/ ok。

import { novelty } from './claim.mjs';

// 可核锚：文件或 file:line / 两位以上数字 / 反引号里的命令 / URL。
// 为什么两位数字起算：反证最常见的真锚是「第 89 个字符」「32 路」「0.63 倍」，
// 一位数字（第 3 行）太容易蒙。宁可漏抓，不要误杀。
const ANCHOR_RE = new RegExp(
  [
    '[A-Za-z0-9_./\\-]+\\.(?:mjs|js|json|md|txt|py|ps1|html|yml|yaml)(?::\\d+)?',
    '\\d{2,}',
    '`[^`]{2,}`',
    'https?://\\S+',
  ].join('|'),
);

const VAGUE_RE = /(可能|也许|大概|不确定|理解有偏差|需要进一步|视情况|有待)/;

export const TESTS = [
  {
    name: 'empty',
    level: 'fail',
    run(c) {
      const a = String(c.answer || '').trim();
      if (!a) return '没结论（空）';
      // 「夹一个含糊词」不等于「只有含糊词」：真跑里「竞态指并发执行导致结果不确定。」
      // 含「不确定」但后半句是实打实的结论，按长度一刀切会把它误杀（自测抓到）。
      // 判据改成：把含糊词去掉之后几乎不剩东西，才算没说。
      const stripped = a.replace(new RegExp(VAGUE_RE.source, 'g'), '');
      if (VAGUE_RE.test(a) && stripped.length < 8) return '结论只有含糊词（「' + a.slice(0, 20) + '」），没有可用的内容';
      return null;
    },
  },
  {
    name: 'evidence',
    level: 'warn',
    run(c) {
      const e = String(c.evidence || '').trim();
      if (!e) return '没给证据';
      if (e.length < 8) return '证据过短（' + e.length + ' 字），不像真去核过';
      return null;
    },
  },
  {
    name: 'falsify',
    level: 'warn',
    run(c) {
      if (!String(c.falsify || '').trim()) return '没给反证 —— 这路的可信度只能靠证据本身撑';
      return null;
    },
  },
  {
    name: 'anchor',
    level: 'fail',
    run(c) {
      const f = String(c.falsify || '').trim();
      if (!f) return null; // 没给反证是 falsify 那条的事，不在这里重复罚
      if (ANCHOR_RE.test(f)) return null;
      // 这就是真跑里 8B 交上来的那种：把定义反过来说一遍，没有任何可查的东西。
      return '反证里没有任何可核的锚（文件行号 / 数字 / 命令）—— 说了等于没说';
    },
  },
  {
    name: 'novelty',
    level: 'warn',
    run(c) {
      const f = String(c.falsify || '').trim();
      if (!f) return null;
      const n = novelty(f, c.answer, c.evidence);
      // 用比例而不是「全量命中」：中文一句反证里总会有「如果/则」这类虚词是新词，
      // 只看 fresh===0 会永远不响。低于两成新东西就该当成换个说法重复了一遍。
      if (n.total > 0 && n.ratio <= 0.2) return '反证几乎只是复述结论（' + n.total + ' 个词里只有 ' + n.fresh + ' 个是新的）—— 同义反复';
      return null;
    },
  },
];

/** 跑全部判据，返回非 ok 的那些。ctx 留给将来的上下文判据（重复度等）。 */
export function runTests(claim, ctx = {}) {
  const out = [];
  // ctx.tests 允许调用方换一张判据表：atwo 判产物（要文件锚），owta 判理由（要世界里的对象）。
  // 机制共用一份，判据各带各的 —— 否则两边的判据会互相污染，谁都不敢改。
  const table = Array.isArray(ctx.tests) && ctx.tests.length ? ctx.tests : TESTS;
  for (const t of table) {
    let why = null;
    try {
      why = t.run(claim, ctx);
    } catch (e) {
      why = '判据自己出错：' + String(e && e.message).slice(0, 120);
    }
    if (why) out.push({ name: t.name, level: t.level, why });
  }
  return out;
}

export { ANCHOR_RE };