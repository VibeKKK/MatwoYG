// owta/lib/difficulty.mjs —— 这道题值不值得开长跑。
//
// 2026-11-20：判错的代价不对称 ——
//   判「值得」判错了，白烧十四小时（2600 次调用）；
//   判「不值得」判错了，只是少了一次机会，换一道题再问一次就是。
// 所以只有一种判定说值得，其余都在劝退。
//
// 但劝退有两种，混在一起就是骗人（2026-11-20 实测踩到）：
//   · 变异装上了、分数不涨 —— 是这道题/这个通道到顶了；
//   · 变异根本没装上（被拒、致死、原样返回）—— 那不是题难，是算子没接上。
// 把第二种报成第一种，会让人以为「这题没戏」，其实换个提示词就能跑。
// 靠的是 roster 里 mutate 的真实结果，不是分数 —— 分数看不出是「想不出」还是「没改成」。

export const VERDICTS = {
  TOO_EASY: 'tooEasy',
  ONE_SHOT: 'oneShot',
  FITS: 'fits',
  STUCK_TRIED: 'stuckTried',
  STUCK_REJECTED: 'stuckRejected',
};

/**
 * 纯函数，四个数就能判。抽出来的理由是它得能被断言 ——
 * 判定散在 CLI 里，只有一个办法测它：真跑一次四分钟的探针。
 *
 * meta.applied / meta.attempts：变异真正装上的次数 / 尝试次数。
 *   applied 为 0 时，分数不动是「没改上」，不是「改不动」。
 */
export function judgeDifficulty(g0Best, g1Best, baseline, meta) {
  const g0 = Number(g0Best) || 0;
  const g1 = Number(g1Best) || 0;
  const base = Number(baseline) || 1;
  const up = g1 - g0;
  const attempts = Number(meta && meta.attempts) || 0;
  const applied = Number(meta && meta.applied) || 0;
  if (g0 >= base) {
    return {
      verdict: VERDICTS.TOO_EASY,
      why: '种子就过线了（' + g0 + ' ≥ ' + base + '）',
      advice: '这道题不出东西 —— 换一道更难的，否则跑一百代也只是在确认已知答案。',
      suggestedGens: 0,
    };
  }
  if (g1 >= base) {
    return {
      verdict: VERDICTS.ONE_SHOT,
      why: '一代就到顶（' + g0 + ' → ' + g1 + '）',
      advice: '这个通道够强，看不到「进化过程」，只需要一次重写。要看进化就换弱通道，或把题做难。',
      suggestedGens: 1,
    };
  }
  if (up > 0) {
    const need = Math.ceil((base - g0) / up);
    return {
      verdict: VERDICTS.FITS,
      why: '有进步但还没到线（' + g0 + ' → ' + g1 + '，每代约 +' + Math.round(up * 1000) / 1000 + '）',
      advice: '这是唯一值得开长跑的形状。按这个速度约需 ' + need + ' 代，留一倍余量。',
      suggestedGens: Math.max(6, need * 2),
    };
  }
  if (attempts > 0 && applied === 0) {
    return {
      verdict: VERDICTS.STUCK_REJECTED,
      why: '两代不动，而且 ' + attempts + ' 次变异一次都没装上（' + g0 + ' → ' + g1 + '）',
      advice: '这不是题难，是算子没接上：模型想改，但改动被拒了（from 不唯一 / 语法不通 / 原样返回）。先看编年史里每个人被拒的原话，把提示词的唯一化示例改狠一点再试 —— 别换题。',
      suggestedGens: 2,
    };
  }
  return {
    verdict: VERDICTS.STUCK_TRIED,
    why: '两代不动，且变异确实装上了（' + applied + '/' + attempts + ' 次，' + g0 + ' → ' + g1 + '）',
    // 2026-11-20 修正措辞：原来写「到顶了」，说重了。
    // 实测 metrics 题 8B 历史上 8 代 × 4 爬到过 1.0，探针 8 次尝试却一次没长进 ——
    // 所以这不是天花板，是成功率低。说成天花板会让人放弃一道还能爬的题，那是另一种谎。
    advice: '改是改上了，但 ' + applied + ' 次尝试一次都没长进 —— 这不是「不可能」，是成功率低。要赌就赌一次长的（--gens 10 --pop 4），别赌小的；不想赌就换通道或把题做简单一点。',
    suggestedGens: 0,
  };
}

/** 把样本量塞进判定里，好让 formatDifficulty 说出真实的那个数。 */
export function withSample(r, sample) {
  return Object.assign({}, r, { sample: Number(sample) || 0 });
}

export function formatDifficulty(r) {
  const L = [];
  L.push('难度探针：' + r.why);
  L.push('  判定 ' + r.verdict + ' —— ' + r.advice);
  if (r.suggestedGens) L.push('  建议 --gens ' + r.suggestedGens);
  // 样本量必须写出来，而且是真实的那个数 —— 「4 次」写死在字符串里，
  // 后来 --gens 3 --pop 4 跑到 8 次，它还在说 4 次。谎言常常不是编的，是没跟着改。
  if (r.sample) L.push('  （样本 ' + r.sample + ' 次调用；判「不值得」时宁可再问一次 —— 小样本的噪声本来就不小）');
  return L.join(String.fromCharCode(10));
}
