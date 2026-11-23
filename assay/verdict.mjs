// assay/verdict.mjs —— 把多条判据结算成一个结论 + 一段「给人读的摘要」。
// 摘要才是这个框架真正的产品：判断带宽是我的，不是机器的。
// 所以 brief 有硬预算（<= 3 行 / <= 240 字），超了就砍细节，不许把产物原文搬上来。

import { runTests } from './tests.mjs';

export const V = { pass: 'PASS', revise: 'REVISE', unsure: 'UNSURE' };

const cut = (s, n) => {
  const x = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return x.length <= n ? x : x.slice(0, n) + '…';
};

/**
 * 结算一个 claim。
 * fails 有 → REVISE（不能用）；只有 warns → UNSURE（能用但要自己核）；都没有 → PASS。
 * 注意：PASS 不等于「对的」，只等于「没有机械破绽」—— 这个区别写进 brief 里，不让人误读。
 */
export function assay(claim, ctx = {}) {
  const found = runTests(claim, ctx);
  const fails = found.filter((r) => r.level === 'fail');
  const warns = found.filter((r) => r.level === 'warn');
  const verdict = fails.length ? V.revise : warns.length ? V.unsure : V.pass;
  return {
    id: claim.id,
    source: claim.source,
    verdict,
    fails,
    warns,
    brief: briefOf(claim, verdict, fails, warns),
  };
}

export function briefOf(claim, verdict, fails, warns) {
  const mark = verdict === V.pass ? '[PASS] ' : verdict === V.revise ? '[REVISE] ' : '[UNSURE] ';
  const head = mark + claim.id + ' · ' + claim.source;
  const lines = [head];
  // 第一行说「能不能用」，而且要说清为什么 —— 只给判定不给理由，等于又让我回去读原文。
  const reasons = fails.map((r) => r.why);
  if (reasons.length) lines.push('  不能用：' + cut(reasons[0], 90));
  else if (warns.length) lines.push('  能用但得自己核：' + cut(warns.map((w) => w.why).join('；'), 96));
  else lines.push('  机械检查无破绽（!= 结论正确，只是没抓到硬伤）');
  // 第二行给结论本身，截断。
  lines.push('  结论：' + cut(claim.answer, 100));
  // 第三行只在有反证的时候给 —— 这是最值钱的一行：它告诉我该往哪里怀疑。
  const f = String(claim.falsify || '').trim();
  if (f) lines.push('  最可能错在：' + cut(f, 90));
  return lines.join(String.fromCharCode(10));
}

/** 批量：给一堆 claim，按 verdict 排序（不能用的排前面 —— 我只想先看要处理的）。 */
export function assayAll(claims, ctx = {}) {
  const rank = { REVISE: 0, UNSURE: 1, PASS: 2 };
  return claims.map((c) => assay(c, ctx)).sort((a, b) => (rank[a.verdict] ?? 3) - (rank[b.verdict] ?? 3));
}

/** 一批的机械总账：几张能用、几张废、几张得自己核。 */
export function tally(results) {
  const t = { total: results.length, pass: 0, revise: 0, unsure: 0 };
  for (const r of results) {
    if (r.verdict === V.pass) t.pass++;
    else if (r.verdict === V.revise) t.revise++;
    else t.unsure++;
  }
  t.usable = t.pass;
  t.needEye = t.unsure + t.revise;
  t.eyeSaved = t.total ? Number((t.pass / t.total).toFixed(2)) : 0;
  return t;
}
