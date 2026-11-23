// assay/claim.mjs —— 统一「产物」的形状。
// 为什么要有这一层：atwo 的子会话交 ANSWER/EVIDENCE/FALSIFY，owta 的个体交
// action+why，两者在结构上是同一种东西 —— 一段「声称」，加一段「凭什么」。
// 判可信度的逻辑一模一样，所以只该写一遍。
// 纪律：这一层不调任何模型。解析失败也要给出形状完整的对象（宁可标 malformed）。

const NL = String.fromCharCode(10);

// 落盘产物里带「--- raw ---」分隔（原文备份段）。解析必须在这里截断 ——
// 否则反证会一路吞到文件末尾，把整段原文当成反证抄进 brief（真跑撞到过）。
const TAIL = /^-{2,}\s*raw\s*-{2,}$/im;
const tailCut = (s) => {
  const i = String(s).search(TAIL);
  return i >= 0 ? String(s).slice(0, i) : String(s);
};
const clean = (s) => tailCut(String(s == null ? '' : s)).replace(/\r/g, '').replace(/\n{3,}/g, NL + NL).trim();

/** 找标签位置（中文冒号也认）。返回 { start, bodyAt } 或 null。 */
function tagAt(raw, name) {
  const re = new RegExp(name + '\\s*[:：]', 'i');
  const m = raw.match(re);
  if (!m) return null;
  const start = raw.indexOf(m[0]);
  const colon = raw.indexOf(m[0].match(/[:：]/)[0], start);
  return { start, bodyAt: colon + 1 };
}

/**
 * 三标签解析。FALSIFY 出现时，EVIDENCE 必须切到它之前 ——
 * 否则反证会被当成证据的一部分，「凭什么」里混进了「我可能错在哪」。
 */
export function parseTriplet(text) {
  const raw = String(text == null ? '' : text).trim();
  const a = tagAt(raw, 'ANSWER');
  const e = tagAt(raw, 'EVIDENCE');
  const f = tagAt(raw, 'FALSIFY');
  const w = tagAt(raw, 'WHY');
  if (!raw) return { answer: '', evidence: '', falsify: '', malformed: true, why: '' };
  if (a && e && e.start > a.start) {
    const evEnd = f && f.start > e.start ? f.start : raw.length;
    const answer = clean(raw.slice(a.bodyAt, e.start));
    const evidence = clean(raw.slice(e.bodyAt, evEnd));
    const falsify = f && f.start > e.start ? clean(raw.slice(f.bodyAt)) : '';
    return { answer, evidence, falsify, why: '', malformed: !answer };
  }
  // 没有成对标签：整段当 answer。owta 的 why 单独认。
  const why = w ? clean(raw.slice(w.bodyAt)) : '';
  // 只有标签没内容（例如「ANSWER:」）时答案必须是空 —— 不能把标签本身当结论。
  // 否则「什么都没交」会被判成「交了但含糊」，empty 判据整条失效（自测抓到的）。
  const stripped = clean(raw).replace(/^(ANSWER|EVIDENCE|FALSIFY|WHY)\s*[:：]\s*/gim, '').trim();
  return { answer: stripped.slice(0, 1200), evidence: '', falsify: '', why, malformed: true };
}

/**
 * 任何来源的产物 → 一个 Claim。
 * source 是拿来分辨「谁说的」的，判据不读它，但读产物的人需要。
 */
export function toClaim(input = {}) {
  const text = input.text != null ? String(input.text) : '';
  const t = parseTriplet(text);
  const answer = clean(input.answer != null ? input.answer : t.answer);
  const evidence = clean(input.evidence != null ? input.evidence : t.evidence);
  const falsify = clean(input.falsify != null ? input.falsify : t.falsify);
  const why = clean(input.why != null ? input.why : t.why);
  return {
    id: String(input.id || 'c?'),
    source: String(input.source || input.lane || 'unknown'),
    answer,
    evidence,
    falsify,
    why,
    raw: text || [answer, evidence, falsify].filter(Boolean).join(NL),
    malformed: input.malformed != null ? !!input.malformed : t.malformed,
  };
}

// 标识符 = 英文词 / 数字 / 中文二元组。
// 为什么中文必须切 bigram：没有空格，用 [\u4e00-\u9fa5]{2,} 会把整句话吞成一个词，
// 于是任何一个反证都「引入了新东西」，novelty 判据永远不响（自测抓到的）。
function idents(s) {
  const out = new Set();
  const str = String(s || '').toLowerCase();
  for (const m of str.match(/[a-z_][a-z0-9_]{2,}|\d+/g) || []) out.add(m);
  for (const run of str.match(/[\u4e00-\u9fa5]+/g) || []) {
    for (let i = 0; i + 1 < run.length; i++) out.add(run.slice(i, i + 2));
  }
  return out;
}

export { idents };
/** 反证里有多少标识符是 answer+evidence 里没有的 —— 0 就是同义反复。 */
export function novelty(falsify, ...known) {
  const f = idents(falsify);
  if (!f.size) return { total: 0, fresh: 0, ratio: 0, freshList: [] };
  const k = new Set();
  for (const s of known) for (const x of idents(s)) k.add(x);
  const freshList = [...f].filter((x) => !k.has(x));
  // ratio = 反证里「结论和证据都没说过」的比例。低于 0.2 就意味着只是换了个说法。
  const ratio = Number((freshList.length / f.size).toFixed(3));
  return { total: f.size, fresh: freshList.length, ratio, freshList };
}