// 授权守卫：把 grants 的判定接到真实执行路径上（fanout / patch）。
//
// 为什么单独一层：grants.mjs 是纯函数（可测、无 IO），grants-cli.mjs 管读写授权书，
// 这一层只负责「在执行前问一句」—— 包含三件只有 CLI 层才知道的事：
// 没签授权书时怎么办、今日成本从哪本账读、多通道该取哪一条。
//
// 纪律（第一次真接线时定的）：
// 1) 没签授权书 = 放行，但每次都说明「边界没有生效 + 怎么签」。
//    否则第一批用的人会被自己的安全机制关在门外，然后学会加 ATWO_GRANT=0 —— 那才是真失败。
// 2) 签过之后严格按授权执行：ask 与 deny 都停手。
//    机器不能等人回答，只能停下并把该问的那条问题交出来（和 openq 同一条链）。
// 3) ATWO_GRANT=0 全局关（照 ATWO_COST=0 的成例），测试和紧急绕过用。
import * as G from './grants.mjs';
import * as IO from './grants-cli.mjs';
import { freeLaneIds, LANE_DEFS } from './lanes.mjs';

export const GUARD_CONTRACT = 'atwo-grant-guard/1';

const SEVERITY = { allow: 0, ask: 1, deny: 2 };

export function guardOff() {
  return process.env.ATWO_GRANT === '0';
}

// 'a,b c' / ['a','b'] / null → ['a','b']
export function lanesOf(v) {
  if (Array.isArray(v)) return v.map((x) => String(x || '').trim()).filter(Boolean);
  return String(v == null ? '' : v).split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
}

function unsignedNote(ctx) {
  const lane = lanesOf(ctx && ctx.lane)[0] || 'codebuddy';
  return '你还没签授权书（authority/grants.json 不存在）—— 这次按默认放行，边界没有生效。' +
    ' 签一次就生效：atwo grant set --lane ' + lane + ' --parts 4 --usd 5 --by human';
}

// 把一条 ask 入参拼成可直接粘贴的命令。
export function askCmdOf(ask) {
  const q = String((ask && ask.q) || '').replace(/"/g, '\\"');
  const opts = ((ask && ask.options) || []).join(',');
  const fb = String((ask && ask.fallback) || '');
  const why = String((ask && ask.why) || '').replace(/"/g, '\\"');
  return 'atwo ask "' + q + '" --options ' + opts + ' --fallback ' + fb + ' --why "' + why + '"';
}

// ctx: { verb, lane, parts, write, run, estimateUsd }
// 返回 { ok, verdict, reason, askCmd, unsigned, skipped }
export function guard(cwd, ctx, opts = {}) {
  const c = ctx || {};
  if (guardOff()) return { ok: true, skipped: 'ATWO_GRANT=0' };

  const rr = IO.readGrants(cwd);
  if (!rr.signed) return { ok: true, unsigned: true, verdict: 'unsigned', note: unsignedNote(c) };

  // 今日成本只从同一本账读（memory/cost.jsonl），不另开一本。
  let spent = 0;
  try { spent = IO.spentToday(cwd, opts.now).usd || 0; } catch { spent = 0; }

  const lanes = lanesOf(c.lane);
  // 多通道：逐个判，取最严的那条（deny > ask > allow）。不猜哪个「主要」。
  const probes = lanes.length ? lanes : [null];
  let worst = null;
  for (const lane of probes) {
    const v = G.resolve({ ...c, lane, costToday: spent }, rr.grants);
    if (!worst || SEVERITY[v.verdict] > SEVERITY[worst.verdict]) worst = { ...v, lane };
  }
  if (worst.verdict === G.VERDICT.allow) return { ok: true, verdict: worst.verdict, reason: worst.reason, spent };

  const askLane = worst.lane || lanes[0] || c.lane || null;
  const ask = G.toAskInput({ ...c, lane: worst.lane || lanes[0] || c.lane }, worst);
  const fallback = (() => {
    if (worst.verdict === G.VERDICT.deny) return null;
    const roles = lanesOf(c.roles);
    const pick = freeLaneIds()
      .filter((id) => {
        const def = LANE_DEFS[id];
        return def && id !== askLane && (def.roles || []).some((role) => roles.includes(role));
      })
      .sort((a, b) => LANE_DEFS[b].quality - LANE_DEFS[a].quality)[0];
    return pick ? { lane: pick, quality: LANE_DEFS[pick].quality } : null;
  })();
  return {
    ok: false,
    verdict: worst.verdict,
    reason: worst.reason,
    lane: askLane,
    askInput: ask,
    askCmd: askCmdOf(ask),
    fallback,
    spent,
  };
}

export function formatGuard(r) {
  if (!r || r.ok) {
    if (!r || r.skipped) return '';
    if (r.unsigned) return '⚠ ' + r.note;
    return '';
  }
  const head = r.verdict === G.VERDICT.deny ? '✗ 停下：授权不许' : '? 停下：超出授权，要人放一句';
  const out = [head + ' —— ' + r.reason];
  if (r.askCmd) {
    out.push('  把这条交给人（答了以后边界就挪一格）：');
    out.push('    ' + r.askCmd);
  }
  out.push('  或者直接改授权书：atwo grant set --lane ' + String(r.lane || 'ollama') + ' --parts N --usd M --by human');
  if (r.fallback) {
    out.push('  或者降到免费通道：' + r.fallback.lane + '（quality ' + r.fallback.quality + '，不花额度）');
  }
  out.push('  （这次没有派活、也没有写盘。）');
  return out.join(String.fromCharCode(10));
}
