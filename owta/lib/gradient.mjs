// owta/lib/gradient.mjs —— 「这道题有没有梯度」的机械判据。
//
// 为什么要有它：进化预算反复烧在没有梯度的题上（空壳和参考实现拿一样的分，
// 怎么改都爬不升）。这件事原来靠人读代码判断，现在只用两个数就能判：
// 空壳（stub）拿分 vs 参考实现（reference）拿分 —— 差距大说明题面能把好坏分开。
//
// 纯函数，零依赖，不许 async，不许读文件。

// 判定结果只有三种：gradient（有梯度）/ flat-pass（没梯度：太容易）/ flat-fail（没梯度：判官或题面坏了）。
// 分数不全或判定过程出错一律 unknown，不许向外抛 —— 判据是辅助，不许把整跑弄崩。
export function judgeGradient(opts = {}) {
  try {
    const { stubScore, refScore, tolerance = 0.02 } = opts;
    // 字符串也要挡：'1' 会被比较运算符悄悄转成数字，宁可当分数不全。
    if (!isFiniteScore(stubScore) || !isFiniteScore(refScore)) {
      return { verdict: 'unknown', gap: null, why: '分数不全，判不了梯度' };
    }
    // 先舍入再判断：浮点差 0.7999999 和 0.8 在这里必须是同一个答案。
    const gap = Math.round((refScore - stubScore) * 1000) / 1000;
    // 参考实现自己都到不了满分：baseline 被归一化成 1.0，于是这题「永远 beat 不了」。
    // 2026-11-21 实测 ledger：stub 0.951 / ref 0.982 —— 差 1 例没通过，满分就永远拿不到。
    // 所以这里不能用 tolerance 判「可达」：差一例就是不可达，容差只用来判「差距够不够大」。
    if (refScore < 1 - 1e-6) {
      return gap <= tolerance
        ? { verdict: 'flat-fail', gap, why: '没梯度：空壳 ' + stubScore + ' 与参考 ' + refScore + ' 差不多，且参考自己也不到满分' }
        : { verdict: 'unreachable', gap, why: '满分不可达：参考实现只有 ' + refScore + '，有梯度但永远 beat 不了基线' };
    }
    if (gap > tolerance) {
      return { verdict: 'gradient', gap, why: '有梯度：参考实现比空壳高 ' + gap };
    }
    if (refScore >= 1 - tolerance) {
      return { verdict: 'flat-pass', gap, why: '没梯度：空壳都能拿分（' + stubScore + '），这题太容易' };
    }
    return { verdict: 'flat-fail', gap, why: '没梯度：参考实现也只有 ' + refScore + '，判官或题面坏了' };
  } catch (e) {
    return { verdict: 'unknown', gap: null, why: '梯度判定失败：' + String(e && e.message ? e.message : e) };
  }
}

// 一行中文，给 CLI 打。失败/未知时把 why 带出来，别让人对着 verdict 猜原因。
export function formatGradient(g) {
  if (!g || g.verdict === 'unknown') {
    return '梯度 unknown —— ' + (g && g.why ? g.why : '分数不全，判不了梯度');
  }
  if (g.verdict === 'flat-pass') {
    return '梯度 flat-pass —— 空壳都能拿分，建议退矿';
  }
  if (g.verdict === 'flat-fail') {
    return '梯度 flat-fail —— 参考实现也拿不到满分，判官或题面坏了';
  }
  if (g.verdict === 'unreachable') {
    return '梯度 unreachable —— 满分不可达，换题或修 baseline';
  }
  return '梯度 gradient（gap ' + g.gap + '）';
}

function isFiniteScore(v) {
  return typeof v === 'number' && Number.isFinite(v);
}
