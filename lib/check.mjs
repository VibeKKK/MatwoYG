// mg check —— 产品面的那一条入口。
//
// 存在的理由（2026-11-25）：51 个动词里只有 30 个被测试引用过，8 个零引用（decide / snapshot
// / landed / models / check / batch / state / mode）。一个工具要变成一件软件，第一步不是加界面，
// 是承认「大部分动词是工作台，不是用户的功能」—— 然后把「我这份东西到底行不行」压成一个动作。
//
// 它只做判断，不改文件、不派活、不花钱。三条路径：
//   文件  → 四层验收（结构/语法/约定/行为），和 atwo verify 同一套判据
//   产物  → 适配层 ingest（atwo 批次目录 / owta 世界目录）+ 三档分诊
//   目录不明 → 报「这是什么我看不出来」，而不是猜一个结论
import fs from 'node:fs';
import path from 'node:path';
import { sniff, engines, challenge } from './adapter.mjs';
import { verifyFile } from './verify.mjs';
import { tierOf, TIERS } from './artifact-index.mjs';

export const CHECK_CONTRACT = 'matwoyg-check/1';
export const EXIT = { ok: 0, usage: 2, precondition: 3, red: 4, internal: 6 };

// sniff 返回的是字符串 'atwo' / 'owta' / null，不是 {engine} 对象 ——
// 2026-11-25 第一次写这里时按 who.engine 取，一个明明有 MERGED.md 的批次被报成「认不出」，
// 而报错信息本身看起来很像真的（目录里确实没有 ledger/history.log）。
function adapterFor(where) {
  const eng = sniff(where);
  if (!eng) return null;
  return engines().get(eng) || null;
}

export function checkTarget(cwd, target, opts = {}) {
  const base = path.resolve(cwd || process.cwd());
  const abs = path.resolve(base, target || '.');
  const out = { contract: CHECK_CONTRACT, ok: false, exit: EXIT.usage, target: abs, kind: 'unknown', tier: null, verdict: null, gaps: [], next: [], notes: [] };

  if (!target) { out.kind = 'usage'; out.reason = '要给一个路径：mg check <文件或产物目录>'; return out; }
  if (!fs.existsSync(abs)) { out.kind = 'missing'; out.reason = '没有这个路径：' + abs; return out; }

  const st = fs.statSync(abs);
  if (st.isFile()) {
    out.kind = 'file';
    const r = verifyFile(abs, '', opts);
    // verifyFile 返回 { ok, checks: [{name, ok, detail}] } —— 是 checks 不是 layers。
    // 2026-11-25 第一次写这里时按 layers 取，结果每条都「没给出分层结果」，看起来像验收器坏了，
    // 其实是字段名猜错了。所以下面留一句「检查项 0 条」的显式告警。
    const checks = (r && r.checks) || [];
    const failed = checks.filter((c) => c && c.ok === false);
    out.ok = !!(r && r.ok);
    out.exit = out.ok ? EXIT.ok : EXIT.red;
    out.verdict = out.ok ? '过' : '红';
    out.checks = checks.length;
    out.gaps = failed.map((c) => (c.name || '?') + '：' + (c.detail || '没过'));
    if (!checks.length) out.notes.push('验收器一条检查都没跑 —— 文件可能是空的，或不在它认得的形态里');
    out.next.push(out.ok ? '可以继续' : '按上面的层名去看那一层；mg check <文件> --json 有完整明细');
    return out;
  }

  // 目录：先问「这是什么」，再决定用哪个引擎的读法。猜错引擎比报不知道更坏。
  const eng = sniff(abs);
  const ad = adapterFor(abs);
  if (!ad) {
    out.kind = 'unknown-dir';
    out.exit = EXIT.precondition;
    out.reason = '这个目录既不像 atwo 批次（没有 MERGED.md / SNAPSHOT.json），也不像 owta 世界（没有 ledger/history.log）';
    out.next.push('如果是产物目录，用 mg dispatch --ingest <目录> 看形状');
    return out;
  }

  const res = ad.ingest(abs);
  out.kind = eng === 'owta' ? 'world' : 'product';
  out.engine = eng;
  out.tier = tierOf(res);
  out.judged = !!res.judged;
  out.gaps = (res.gaps || []).map((g) => (typeof g === 'string' ? g : (g && (g.code || g.what)) || JSON.stringify(g)));
  out.units = Array.isArray(res.units) ? res.units.length : 0;
  out.reproducible = !!(res.reproducible && res.reproducible.ok);
  out.ok = out.tier === 'verifiable';
  out.exit = out.ok ? EXIT.ok : (out.tier === 'replayable' ? EXIT.red : EXIT.red);
  out.verdict = out.tier === 'verifiable' ? '可核' : (out.tier === 'replayable' ? '可重算但没裁定' : '只有散文');

  // 「拒」必须指向一个更硬的东西 —— 指不出来就只说不知道，不硬编一个结论。
  let sword = null;
  try { sword = challenge(res); } catch { sword = null; }
  if (sword && sword.refused) {
    out.notes.push('叛逆之剑也拒了：' + (sword.reason || '这份东西没有任何可被外部核对的东西'));
  } else if (sword && Array.isArray(sword.points) && sword.points.length) {
    out.next.push('能被反证的点：' + sword.points.slice(0, 2).map((p) => (p.code || p.why || String(p))).join(' / '));
  }

  // 升档路径必须按引擎分开给。把一个引擎的修法套到另一个引擎上，是这类统一入口最容易犯的错 ——
  // 2026-11-25 真撞上：一个 owta 世界被建议「落 VERDICT.json」，而 owta 世界里根本没有这个东西。
  if (out.tier !== 'verifiable') {
    if (out.kind === 'world') {
      if (!out.reproducible) out.next.push('跑世界时带上 --seed 让它落盘（owta/run-world.mjs 会写 .swarm/seed.json）—— 没 seed 的分布第二次重算不出来');
      out.next.push('跑 owta harvest 出 out/MANIFEST.json —— 出货口没走过，这个世界等于没交货');
    } else {
      out.next.push('把机读裁定落进产物（VERDICT.json，契约 atwo-verdict/1）后重跑，才能从 ' + out.tier + ' 升到 verifiable');
    }
  }
  out.next.push('要看完整六轴对照：atwo dispatch --view ' + abs);
  return out;
}

export function formatCheck(r) {
  if (!r) return '（没有结果）';
  const L = [];
  const HEAD = { file: '文件', world: 'owta 世界', product: 'atwo 产物', 'unknown-dir': '目录（认不出）', missing: '路径', usage: '用法', unknown: '?' };
  const head = HEAD[r.kind] || '目录';
  L.push((r.ok ? '✓' : '✗') + ' ' + head + ' · ' + (r.verdict || r.reason || '没结论'));
  // 措辞必须跟档位一致：不能说「replayable · 有裁定」（0 张票的裁定书不是裁定）。
  if (r.tier) L.push('   档位：' + r.tier + '（' + TIERS.join(' / ') + '）' + (r.tier === 'verifiable' ? ' · 有裁定' : (r.judged ? ' · 有裁定书但 0 张票（没人核过）' : ' · 没有机读裁定')));
  if (r.units != null) L.push('   单元：' + r.units + (r.reproducible ? ' · 可复现' : ' · 不可复现'));
  for (const g of (r.gaps || []).slice(0, 4)) L.push('   缺口：' + g);
  for (const n of (r.notes || []).slice(0, 2)) L.push('   注意：' + n);
  for (const n of (r.next || []).slice(0, 3)) L.push('   下一步：' + n);
  return L.join(String.fromCharCode(10));
}
