// lib/verdict-unify.mjs —— 把两套判定摊成同一个形状（2026-12-07，用户「可以全部实现」③）
//
// 现状：atwo 的折叠核验给 {verdict:'PASS'|'REVISE', passRate}，
//       owta 的言行一致给 {value: 1|0|-1, verdict, checked}。
//       两边都说「我判了」，但没人能拿一个阈值同时读两边的结果。
//
// 统一不是把三值压成二值 —— 恰恰相反：**「判不了」必须与「判不过」分开**，
// 否则核不动的东西会被算成失败，尺子就成了噪音制造机。
// 所以对外只有三态，且 unknown 不参与任何比率的分母。
import { VALUE } from './consistency.mjs';

export const VERDICT_CONTRACT = 'mg-verdict/1';

export const STATE = { PASS: 'pass', FAIL: 'fail', UNKNOWN: 'unknown' };

export const LABEL = { pass: '过', fail: '不过', unknown: '判不了' };

// fold：有折叠行就判，没有折叠行就是判不了（不是「没问题」）。
function fromFold(raw) {
  const total = Number(raw && raw.total) || 0;
  const passed = Number(raw && raw.passed) || 0;
  const failed = Number(raw && raw.failed) || 0;
  const rate = total ? passed / total : 0;
  const state = total === 0 ? STATE.UNKNOWN : (failed === 0 ? STATE.PASS : STATE.FAIL);
  return {
    state,
    rate: total ? rate : null,
    checks: total,
    decided: total > 0,
    why: total === 0
      ? '没有任何可核的引用：不是「没问题」，是「没东西可核」'
      : (failed === 0 ? '引用的位置与原文逐字对上' : failed + ' 条引用对不上原文'),
  };
}

// consistency：value 0 是「核不动」，必须原样传成判不了。
function fromConsistency(raw) {
  const v = Number(raw && raw.value);
  const checked = Number(raw && raw.checked) || 0;
  const state = v === VALUE.CONSISTENT ? STATE.PASS : (v === VALUE.INCONSISTENT ? STATE.FAIL : STATE.UNKNOWN);
  return {
    state,
    rate: state === STATE.UNKNOWN ? null : (v === VALUE.CONSISTENT ? 1 : 0),
    checks: checked,
    decided: state !== STATE.UNKNOWN,
    why: raw && raw.verdict ? String(raw.verdict) : (state === STATE.UNKNOWN ? '没有可核的断言（全是感想）' : ''),
  };
}

const SOURCES = {
  'atwo-fold/1': { name: 'fold', map: fromFold },
  'atwo-foldstats/1': { name: 'foldstats', map: fromFold },
  'atwo-consistency/1': { name: 'consistency', map: fromConsistency },
};

export function unify(raw, opts = {}) {
  const contract = String((raw && raw.contract) || opts.contract || '');
  const src = SOURCES[contract] || (opts.source ? SOURCES[opts.source] : null);
  if (!src) {
    return {
      contract: VERDICT_CONTRACT, source: contract || (opts.source || 'unknown'),
      state: STATE.UNKNOWN, label: LABEL.unknown, rate: null, checks: 0, decided: false,
      why: '这种判定还没有统一映射：' + (contract || '（没给 contract）'),
    };
  }
  const m = src.map(raw || {});
  return {
    contract: VERDICT_CONTRACT,
    source: src.name,
    state: m.state,
    label: LABEL[m.state],
    rate: m.rate,
    checks: m.checks,
    decided: m.decided,
    why: m.why,
  };
}

export function formatUnified(r) {
  const bits = ['[' + r.source + '] ' + r.label];
  if (r.checks) bits.push('核了 ' + r.checks + (r.rate == null ? '' : ' 条 · 核过率 ' + Math.round(r.rate * 100) + '%'));
  const line = bits.join(' · ');
  return r.why ? line + ' —— ' + r.why : line;
}

// 两边都判过同一件事时才会用到：一致 / 冲突 / 有一边判不了。
export function reconcile(a, b) {
  if (!a || !b) return { state: STATE.UNKNOWN, why: '缺一边判定' };
  if (a.state === STATE.UNKNOWN || b.state === STATE.UNKNOWN) {
    return { state: STATE.UNKNOWN, why: '有一边判不了（' + (a.state === STATE.UNKNOWN ? a.source : b.source) + '）' };
  }
  if (a.state === b.state) return { state: a.state, why: '两套判据同结论' };
  return { state: STATE.UNKNOWN, why: '两套判据冲突：' + a.source + ' 判 ' + a.label + '，' + b.source + ' 判 ' + b.label };
}
