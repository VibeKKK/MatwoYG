// lib/fold-brief.mjs —— G4：父审读折叠表，不读原始产物。
//
// 为什么父审不该读原始产物：三层 27 个子会话，每个 2–4 KB，一次父审要吃 60–100 KB，
// 一半是重复的解释文字，真正的判据（位置对不对、原文在不在）只在几百字里。
// 折叠表把「结论 + 可核位置 + 核对结果」压成每子会话 3–6 行，父审同一次调用能看完整棵树。
//
// 两条纪律：
// 1. 只搬不写：表里的行全部来自 fold 的机械核验结果，不在这里生成任何新判断。
// 2. 核不过的行必须带着失败原因出现 —— 让父审看见「它连位置都没对上」，而不是被摘要掩盖。

export const BRIEF_CONTRACT = 'atwo-fold-brief/1';

const oneLine = (s, cap = 180) => {
  const x = String(s || '').replace(/\s+/g, ' ').trim();
  return x.length <= cap ? x : x.slice(0, cap) + '…';
};

/** 一条折叠行压成一句：文件:行 ✓「原文片段」 / 文件:行 ✗ why（真实行号在 at） */
export function rowLine(row) {
  if (!row) return '';
  const at = row.file + ':' + row.line;
  const ex = row.excerpt ? '「' + oneLine(row.excerpt, 80) + '」' : '（没给原文）';
  if (row.ok) return at + ' ✓ ' + ex;
  const why = row.why === 'excerpt-elsewhere' && row.at ? 'excerpt-elsewhere@' + row.at : (row.why || '不核过');
  return at + ' ✗ ' + why + ' ' + ex;
}

/** 一个子会话压成一段（结论首行 + 核过比例 + 最多 maxRows 行位置）。 */
export function briefOfChild(child, { maxRows = 8 } = {}) {
  const f = child && child.fold ? child.fold : null;
  // 字段名以 foldOne 的返回为准：items（不是 rows）。2026-12-07 实测踩过 ——
  // 这里读错字段不会报错，只会让每条子会话都显示「一行位置都没给」，而折叠表本身是全过的。
  const rows = (f && (Array.isArray(f.items) ? f.items : (Array.isArray(f.rows) ? f.rows : []))) || [];
  const okN = rows.filter((r) => r.ok).length;
  const head = [
    '结论: ' + (oneLine(child && child.answer, 220) || '(空)'),
    '可核: ' + (rows.length ? okN + '/' + rows.length + ' 行核得上' : '一行位置都没给') + (f && f.verdict ? '（' + f.verdict + '）' : '') + (child && child.lane ? ' · 通道 ' + child.lane : ''),
  ];
  const body = rows.slice(0, maxRows).map((r) => '- ' + rowLine(r));
  if (rows.length > maxRows) body.push('- …另有 ' + (rows.length - maxRows) + ' 行没列出（核得上 ' + (okN - rows.slice(0, maxRows).filter((r) => r.ok).length) + ' 行）');
  return head.concat(body).join('\n');
}

/**
 * 把一批子会话换成「折叠表子会话」：字段名不变（id / lane / answer / evidence），
 * 这样 buildReviewPrompt 一个字都不用改，父审拿到的就是表。
 * evidence 留空是故意的：原文片段已经写在每行里，再抄一遍等于把体积又加回去。
 */
export function briefChildren(children, opts = {}) {
  return (children || []).filter(Boolean).map((c) => ({
    id: c.id,
    lane: c.lane,
    answer: briefOfChild(c, opts),
    evidence: '',
    foldBrief: true,
  }));
}

/** 一批的汇总行（给父审开头的「这批货整体长什么样」）。 */
export function briefSummary(children) {
  const list = (children || []).filter(Boolean);
  const itemsOf = (c) => (c && c.fold && (Array.isArray(c.fold.items) ? c.fold.items : (Array.isArray(c.fold.rows) ? c.fold.rows : []))) || [];
  const rows = list.reduce((a, c) => a + itemsOf(c).length, 0);
  const ok = list.reduce((a, c) => a + itemsOf(c).filter((r) => r.ok).length, 0);
  const noPos = list.filter((c) => !itemsOf(c).length).length;
  return {
    contract: BRIEF_CONTRACT,
    children: list.length,
    rows,
    ok,
    noPos,
    rate: rows ? ok / rows : 0,
    line: '折叠表：' + list.length + ' 个子会话 · ' + ok + '/' + rows + ' 行核得上' + (noPos ? ' · ' + noPos + ' 个没给位置' : '') + (rows ? ' · 核过率 ' + Math.round((ok / rows) * 100) + '%' : ''),
  };
}

export default { BRIEF_CONTRACT, rowLine, briefOfChild, briefChildren, briefSummary };
