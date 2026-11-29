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
// 「契约样板当答案」：2026-11-24 真跑抓到的 —— ollama 8B 把 buildChildPrompt 里的
// <结论，一到三行…> / <如果这轮我错了…> 连同我举的例子 lib/fanout.mjs:141 原样抄回来，交了 18 个字。
// 更糟：它含「文件:行号」，于是 fileAnchor 反而给它放行 —— 给正例等于给了标准答案。
// 判据必须能认出「这是我写的字」。
const ECHO_MARKS = ['<结论', '<你是从哪个文件', '<如果这轮我错了', '<如果我错了', '该写的样子', '别抄上面', '照这个形状写', '能给数字就给数字', '严格照抄标签', '父会话按标签解析', '路径:行号', '--inline-files', '真实行号'];
// 严格锚：只要「文件:行号」。2026-11-24 加 —— 60 批真产物的可核率只有 5.6%（197 路里 186 路
// 没有一条断言能被机械核对），根因是 ANCHOR_RE 把「两位以上数字」也算锚，于是「第 89 个字符」
// 「0.63 倍」都能过，可它们拿什么去核？真正的可核锚只有一种：某个文件的某一行的原文。
// 但这条判据不能对所有人开：owta 判的是世界里发生的事（why），本来就没有文件行号。
// 所以用 ctx.wantFileAnchor 显式打开，缺省关 —— 不开就不罚，别把没求过的东西判死。
// 2026-11-29（实测 deepseek 被误判）：prompt 的「引用」小节写的是「写「路径:行号」」，
// 但同一份 prompt 的内联文件分支又写「只有一个文件时不写文件名也算数（写「第 16 行」）」。
// 判据只认「路径:N」，于是照第二句话说「lib/x.mjs 第 67 行」的产物被判成「没有引用」——
// 规则允诺的写法被判死，等于对听话的模型罚款。
// 现在三种形状都认：path:N / path#LN / 「path 第 N 行」（中间的冒号可省，中英文都行）。
const FILE_LINE_RE = /[A-Za-z0-9_\-./]+\.(?:mjs|js|json|md|txt|py|ps1|html|yml|yaml)(?::\d{1,6}|#L\d{1,6}|\s*[:：]?\s*第\s*\d{1,6}\s*行)/;
// 纯「第 N 行」：只有在「内联文件正好一份」时才是唯一所指（prompt 就是这么允诺的），
// 靠 ctx.inlineCount 显式打开 —— 没给内联清单时它指的可能是任何一个文件，不能算锚。
const BARE_LINE_RE = /第\s*\d{1,6}\s*行/;

export const TESTS = [
  {
    name: 'echoPrompt',
    level: 'fail',
    run(c) {
      const all = [c.answer, c.evidence, c.falsify].map((x) => String(x || '')).join('\n');
      if (!all.trim()) return null;
      const hit = ECHO_MARKS.filter((m) => all.includes(m));
      if (!hit.length) return null;
      return '交回来的是格式样板，不是答案（原样抄了「' + hit[0] + '」这类占位符）—— 这一路等于没答'; 
    },
  },
  {
    // 2026-11-25 真跑抓到的第四类假产出：三路 GUI 通道（trae/workbuddy/ollama）交回
    // 「<ledger/history.log>第 123 行」—— 尖括号是契约里占位符的形状，真引用不会这么写。
    // 它们 canRead=false，写不出真位置，只能把占位符形状套上假路径。这条判据不看内容对错，
    // 只看「这个引用长得像不像抄来的模板」。放行它等于让编造冒充可核。
    name: 'placeholderRef',
    level: 'fail',
    run(c) {
      const all = [c.answer, c.evidence, c.falsify].map((x) => String(x || '')).join('\n');
      const hit = all.match(/<\s*[A-Za-z0-9_\-./]+\.(?:mjs|js|json|md|txt|log|py|ps1|ts|yml|yaml)\s*>/);
      if (!hit) return null;
      return '引用被尖括号包成了模板形状（' + hit[0] + '）—— 契约里占位符才是尖括号，真引用不这么写';
    },
  },
  {
    // 第五类：只交序号。2026-11-25 三路 GUI 通道的 ANSWER 是「1. 1 / 2. 2 / 3. 3」，
    // 格式全对、内容是序号本身 —— 这种产物能骗过长度判据，却一个字都没答。
    // 判据：去掉行首序号与标点后，剩下的实质字符太少。
    name: 'stubAnswer',
    level: 'fail',
    run(c) {
      const a = String(c.answer || '');
      if (!a.trim()) return null;   // 空答复归 empty 判，别两处抢同一个红点
      const meat = a
        .split(/\r?\n/)
        .map((l) => l.replace(/^\s*(?:\d+[.、)]|[-*•])\s*/, ''))
        .join('')
        .replace(/[\s\p{P}\p{S}]/gu, '');
      // 门槛从 12 降到 8（2026-11-25）。原来那条线是拍的，它把「短但有内容」当成「没内容」：
      // 真跑抓到 fixture 'ANSWER: 文件 x.mjs:1 里写着 a' 去掉标点后是 11 个字符，被判死。
      // 这类判据的正确失败方向是「放过」而不是「判死」——「有没有新信息」不能机械判定，
      // 不可判定时判死等于拿误杀换安宁（assay 自己的口径：误杀率的分母只能是 exact）。
      // 仍然判死的是真的只剩序号/标点：'1. 1 / 2. 2' 去掉后 2 个字符。
      if (meat.length >= 8) return null;
      return '只交了序号/标点（去掉之后只剩 ' + meat.length + ' 个字符），没有实质内容';
    },
  },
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
    name: 'fileAnchor',
    level: 'fail',
    run(c, ctx) {
      if (!ctx || ctx.wantFileAnchor !== true) return null;
      const f = String(c.falsify || '').trim();
      if (!f) return null; // 没给反证归 falsify 那条管
      // 2026-11-29（A1「强制」）：契约写的是「EVIDENCE 或 FALSIFY 至少一处给路径:行号」，
      // 判据却只看 falsify —— 规则与判据不一致时，模型照着契约在 EVIDENCE 里给引用会被判死。
      // 现在两处任一命中都算：引用写在哪不重要，能不能核才重要。
      const all = [c.evidence, c.falsify].map((x) => String(x || '')).join('\n');
      if (FILE_LINE_RE.test(all)) return null;
      // 内联单一文件时，「第 N 行」也是可核的（左列就是真实行号，父审翻得到）。
      if (ctx.inlineCount === 1 && BARE_LINE_RE.test(all)) return null;
      return 'EVIDENCE 与 FALSIFY 里都没有「文件:行号」—— 我核不了它错在哪，这条反证等于没写；改成「某某文件第几行如果其实是…那我就错了」';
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