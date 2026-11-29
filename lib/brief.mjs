// 简报：一屏看完全部现状 —— 用户层唯一真正需要的那个入口。
//
// 为什么值得单独做：现状散在 6 个地方（cost / state / inbox / grant / truth / git status），
// 人要判断「现在到底怎么样」得敲 6 条命令、读 6 种格式。而人每天只愿意给一分钟。
//
// 纪律：
// 1) 只报「需要人做决定的」和「有代价的」，不报一切正常的东西。
// 2) 每一条都带下一步命令 —— 简报不是仪表盘，是一张待办。
// 3) 空的部分明说空。不假装有数据（这台机器上 token 真测率只有 43%，就别印 100%）。
export const BRIEF_CONTRACT = 'atwo-brief/1';

const pad = (s, n) => String(s).padEnd(n, ' ');

export function buildBrief(inp) {
  const x = inp || {};
  const cost = x.cost || {};
  const fan = x.fanout || {};
  const truth = x.truth || {};
  const ask = x.openq || {};
  const grant = x.grant || {};
  const git = x.git || {};
  const lines = [];

  // 最近定了什么（决策账本）。没有就不占屏 —— 简报只报需要人做决定的。
  const dec = x.decisions || {};
  if ((dec.total || 0) > 0) {
    const last = (dec.recent || []).slice(-1)[0] || {};
    lines.push('决策    ' + dec.total + ' 条已落盘；最近一条「' + String(last.title || '').slice(0, 26) + '」（选了 ' + String(last.picked || '').slice(0, 20) + '，凭据 ' + String((last.basis || {}).kind || '?') + '）· 看全部：atwo decide --list' + (dec.bad ? ' · ' + dec.bad + ' 行读不出来' : ''));
  }
  // 今天花了什么
  const spend = [];
  if (Number(cost.calls) > 0) {
    spend.push('$' + Number(cost.usd || 0).toFixed(4) + ' / ' + cost.calls + ' 次调用');
    if (Number.isFinite(cost.measuredShare)) spend.push('token 真测 ' + Math.round(cost.measuredShare * 100) + '%');
  } else spend.push('今天还没有花过钱（或者账本是空的）');
  lines.push('花销    ' + spend.join(' · '));

  // 派活
  if (Number(fan.batches) > 0) {
    lines.push('派活    ' + fan.batches + ' 批（最近 ' + (fan.latest || '?') + (fan.latestAgo ? ' · ' + fan.latestAgo : '') + '）');
  } else lines.push('派活    0 批');

  // 签到 —— 自动化在跑、跑出失败，而失败只写进日志就等于没跑（2026-11-23 凭据过期，11-28 才发现）
  const sg = x.signin || {};
  if (Number(sg.total) > 0) {
    const when = String(sg.at || '').slice(0, 16).replace('T', ' ');
    if (Number(sg.bad) > 0) lines.push('签到    ' + sg.bad + '/' + sg.total + ' 个签不了（' + (sg.badWho || []).join('、') + '）· 最近 ' + when + ' → atwo signin');
    else lines.push('签到    ' + sg.total + ' 个通道都正常 · 最近 ' + when);
  }

  // 外部真值导线（A4/J1 P0）—— 稀缺要每天被看见才有意义；只在 external show 里能查等于没有配额
  const ex = x.external || {};
  if (Number(ex.perDay) > 0) {
    const left = Number(ex.left || 0);
    lines.push('导线    今天提交 ' + Number(ex.used || 0) + '/' + ex.perDay + (left > 0 ? '（还剩 ' + left + ' 次）' : '（用光了，明天再来）') + ' · 近 8 天用满 ' + Number(ex.full || 0) + ' 天' + (Number(ex.anyUse || 0) === 0 ? ' · 一次都还没跑过' : ''));
  }

  // 真值 —— 这一行是 matwoYG 的体温计
  const chainN = Number(truth.chainCount || 0);
  if (chainN === 0) {
    lines.push('真值    证词链是空的 —— 还没有一条外部真值进来');
  } else {
    const who = truth.byWho || {};
    const ws = Object.entries(who).map(([k, v]) => k + ' ' + v).join(' · ');
    lines.push('真值    ' + Number(truth.truths || 0) + ' 条立标 · 链 ' + chainN + ' 条（' + ws + '）');
  }

  const todo = [];
  const n = Number(ask.open || 0);
  if (n > 0) {
    const d = Number(ask.oldestDays || 0);
    const age = d >= 1 ? Math.floor(d) + ' 天' : Math.max(1, Math.round(d * 24)) + ' 小时';
    todo.push('拍板 ' + n + ' 条（最早等 ' + age + '）→ atwo inbox');
  }
  if (Number(sg.bad) > 0) todo.push('签到有 ' + sg.bad + ' 个通道签不了（' + (sg.badWho || []).join('、') + '）→ 重新登录后 atwo signin');
  if (!grant.signed) todo.push('授权书还没签（现在用保守默认）→ atwo grant');
  if (chainN === 0) todo.push('还没有人立真值 → atwo truth add --key K --claim "结论" --check "命令" --by human');
  if (Number(ex.perDay) > 0 && Number(ex.anyUse || 0) === 0) todo.push('外部真值导线还一次没跑过（判死实验要 8 天数据）→ atwo external run');
  const dirty = Number(git.dirty || 0);
  if (dirty > 0) todo.push('未提交 ' + dirty + ' 项 → git status');

  if (todo.length) {
    lines.push('');
    lines.push('要你出手（' + todo.length + ' 件）：');
    for (const t of todo) lines.push('  · ' + t);
  } else {
    lines.push('');
    lines.push('没有要你出手的事。');
  }
  return { contract: BRIEF_CONTRACT, lines, counts: { open: n, dirty, chain: chainN, calls: Number(cost.calls || 0) } };
}

export function formatBrief(b) {
  // 本地时间：toISOString 是 UTC，直接印会差 8 小时（第一版就印错了）。
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const head = 'atwo 简报 · ' + d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes());
  return [head, ''].concat((b && b.lines) || []).join(String.fromCharCode(10));
}
