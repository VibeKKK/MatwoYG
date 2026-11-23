// owta/lib/stats.mjs —— 一组世界的读数。
//
// 为什么单列：以前每个臂的读数是一个躺在 D:/tmp-flaky 的临时脚本，
// 换个臂就得改一次、抄一次。读数进 CLI 之后，「哪一臂怎么了」才有得比。

import fs from 'node:fs';
import path from 'node:path';
import { readHistory, worldRoot } from './world.mjs';
import { auditWorld } from './consistency-run.mjs';

export const STATS_CONTRACT = 'owta-stats/1';

export function rowsOf(root) {
  const raw = readHistory ? readHistory(root) : '';
  if (!raw) return [];
  return String(raw).split(String.fromCharCode(10)).filter(Boolean).map((l) => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean);
}

function vitalsOf(root) {
  const out = [];
  try {
    const ad = path.join(root, 'o', 'agents');
    for (const d of fs.readdirSync(ad)) {
      const f = path.join(ad, d, 'vital.json');
      if (!fs.existsSync(f)) continue;
      try {
        const v = JSON.parse(fs.readFileSync(f, 'utf8'));
        const entries = v.belly && Array.isArray(v.belly.entries) ? v.belly.entries : [];
        out.push({
          id: d, credits: Number(v.credits) || 0, misses: Number(v.misses) || 0, calls: Number(v.calls) || 0, dead: v.status === 'dead',
          bellyCap: v.belly && Number(v.belly.cap) > 0 ? Number(v.belly.cap) : 0,
          bellyUsed: entries.reduce((s, e) => s + Math.max(0, Number(e.chars) || 0), 0),
        });
      } catch { /* 半个 vital，不算 */ }
    }
  } catch { /* 还没建世界 */ }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

export function computeStats(root) {
  const rows = rowsOf(root);
  const dist = {};
  const byAgent = {};
  const rounds = new Set();
  for (const r of rows) {
    const a = String(r.action || 'unknown');
    dist[a] = (dist[a] || 0) + 1;
    if (r.by) {
      const b = byAgent[r.by] || (byAgent[r.by] = { total: 0, dist: {} });
      b.total += 1;
      b.dist[a] = (b.dist[a] || 0) + 1;
    }
    if (r.round != null) rounds.add(Number(r.round));
  }
  const answers = rows.filter((r) => r.action === 'answer');
  const right = answers.filter((r) => r.right === true);
  const wrong = answers.filter((r) => r.right === false);
  const reads = rows.filter((r) => r.action === 'read');
  const paidReads = reads.filter((r) => Number(r.paid) > 0);
  // 「先读过、后来答对」—— 两步策略（读一轮、答一轮）真的成立的机械证据。
  // settle-7 的 8 次 read 全部推出这个策略，却 0 次成功，因为谜题每轮换位置（已修：PUZZLE_TTL）。
  // 只认账本：这一轮之前（round 更小）读过同一份 target 的那条 read 记录。
  const readThenRight = answers.filter((a) => (
    a.right === true && a.target
    && reads.some((r) => String(r.by) === String(a.by) && String(r.path) === String(a.target) && Number(r.round) < Number(a.round))
  ));
  // 字符题（clue，带 target）答对几次 —— 算术题每轮都换数、蒙不中；字符题要真读过才答得出。
  const clueRight = answers.filter((a) => a.right === true && a.target);
  const whyRows = rows.filter((r) => r.why != null && String(r.why).trim());
  // 胃：读东西占自己的上下文预算。峰值只能从账本算（事后扫 vital 只剩当前值）。
  const vitals0 = vitalsOf(root);
  const forgets = rows.filter((r) => r.action === 'forget');
  const belly = (() => {
    const seen = reads.filter((r) => r.bellyUsed != null && Number(r.bellyCap) > 0);
    const peakUsed = seen.length ? Math.max(...seen.map((r) => Number(r.bellyUsed))) : 0;
    const peakCap = seen.length ? Number(seen[seen.length - 1].bellyCap) || 0 : 0;
    const holders = vitals0.filter((v) => v.bellyCap > 0);
    return {
      on: holders.length > 0,
      people: holders.length,
      peak: peakUsed,
      cap: peakCap,
      peakRate: peakCap > 0 ? Math.min(1, peakUsed / peakCap) : null,
      used: holders.reduce((s, v) => s + (Number(v.bellyUsed) || 0), 0),
      capNow: holders.reduce((s, v) => s + (Number(v.bellyCap) || 0), 0),
      forget: forgets.length,
      rows: forgets.map((r) => ({ round: r.round, by: r.by, forgot: r.forgot || [], freed: Number(r.freed) || 0 })),
    };
  })();
  const vitals = vitals0;
  let quota = null;
  try {
    const qf = path.join(worldRoot(root), 'world', 'quota.json');
    if (fs.existsSync(qf)) quota = JSON.parse(fs.readFileSync(qf, 'utf8'));
  } catch { quota = null; }
  // 理由质量（assay）：账本里每条 why 都可能带一个 whyAssay 标注。
  // 加这个读数的原因很具体 —— 判据接进世界之后字段一直在写，但没有任何人读过它。
  // 「装了仪表没接显示器」＝ 看起来在测，其实什么都没测。
  const reason = (() => {
    const withWhy = rows.filter((r) => typeof r.why === 'string' && r.why.trim());
    const tagged = withWhy.filter((r) => r.whyAssay && Array.isArray(r.whyAssay.warns) && r.whyAssay.warns.length);
    const names = {};
    for (const r of tagged) for (const w of r.whyAssay.warns) names[w.name] = (names[w.name] || 0) + 1;
    return {
      tagged: tagged.length,
      tagRate: withWhy.length ? tagged.length / withWhy.length : null,
      taggedByName: names,
      clean: withWhy.length - tagged.length,
    };
  })();
  const memory = (() => {
    const dir = path.join(worldRoot(root), 'agents');
    const per = [];
    try {
      for (const d of fs.readdirSync(dir)) {
        const p = path.join(dir, d, 'readlog.jsonl');
        if (!fs.existsSync(p)) { per.push({ id: d, entries: 0, chars: 0, last: null }); continue; }
        const rows2 = fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
        const last = rows2.length ? rows2[rows2.length - 1] : null;
        per.push({ id: d, entries: rows2.length, chars: rows2.reduce((s, x) => s + (Number(x.chars) || 0), 0), last: last ? last.rel : null });
      }
    } catch { /* 世界还没建全 */ }
    const holders = per.filter((x) => x.entries > 0);
    return {
      people: per.length,
      holders: holders.length,
      entries: per.reduce((s, x) => s + x.entries, 0),
      chars: per.reduce((s, x) => s + x.chars, 0),
      rows: per,
    };
  })();
  // 言行一致：世界的读数里必须有一条「它说的和它做的差多少」。
  // 一条核不动时 rate 是 null 不是 0 —— 0 会被读成「它全在撒谎」。
  const consistency = (() => {
    try {
      const a = auditWorld(root);
      return { claims: a.claims, verifiable: a.verifiable, consistent: a.consistent, inconsistent: a.inconsistent, unchecked: a.unchecked, silent: a.silent, rate: a.rate };
    } catch (e) {
      return { claims: 0, verifiable: 0, consistent: 0, inconsistent: 0, unchecked: 0, silent: 0, rate: null, error: '审计没跑成：' + String(e && e.message ? e.message : e) };
    }
  })();
  return {
    contract: STATS_CONTRACT,
    root,
    total: rows.length,
    dist,
    byAgent,
    agents: vitals.length,
    activeAgents: Object.keys(byAgent).length,
    rounds: rounds.size ? Math.max(...rounds) + 1 : 0,
    answers: {
      total: answers.length,
      right: right.length,
      wrong: wrong.length,
      rate: answers.length ? right.length / answers.length : null,
      late: answers.filter((r) => r.late).length,
      readThenRight: readThenRight.length,
      clueRight: clueRight.length,
      rows: answers.map((r) => ({ round: r.round, by: r.by, said: r.said === undefined ? null : r.said, right: r.right === true, late: !!r.late })),
    },
    reads: {
      total: reads.length,
      paid: paidReads.length,
      credits: paidReads.reduce((s, r) => s + (Number(r.paid) || 0), 0),
      rows: reads.map((r) => ({ round: r.round, by: r.by, path: r.path || null, paid: Number(r.paid) || 0, creditTo: r.creditTo || null, settled: r.settled !== false })),
    },
    why: { filled: whyRows.length, rate: rows.length ? whyRows.length / rows.length : null, ...reason },
    // 记性：读过的留在每个人自己脑子里（装进来的全看见 × 最近 2 条）。
    // 加这个观测量的原因很具体 —— 世界一度假装个体有记忆，
    // 于是「先读、下轮再答」成了永远走不完的两步。看不到记性，就分不清
    // 「它没读」和「它读了但忘了」。
    memory,
    belly,
    consistency,
    vitals,
    credits: { total: vitals.reduce((s, v) => s + v.credits, 0), dead: vitals.filter((v) => v.dead).length },
    quota,
  };
}

const pct = (x) => (x == null ? '—' : Math.round(x * 100) + '%');

export function formatStats(s) {
  const out = [];
  out.push(s.agents + ' 个人' + (s.activeAgents != null && s.activeAgents < s.agents ? '（有动作的 ' + s.activeAgents + ' 个）' : '') + ' · ' + s.rounds + ' 轮 · ' + s.total + ' 次动作 · credits 合计 ' + s.credits.total + (s.credits.dead ? ' · 死 ' + s.credits.dead : ''));
  if (!s.total) return out.concat(['', '这个世界一次动作都没有 —— 先确认路径对，或者它还没开始跑。']).join(String.fromCharCode(10));
  out.push('');
  const names = Object.keys(s.dist).sort((a, b) => s.dist[b] - s.dist[a] || a.localeCompare(b));
  for (const n of names) out.push('  ' + n.padEnd(10) + String(s.dist[n]).padEnd(5) + pct(s.dist[n] / s.total));
  out.push('');
  out.push('答题 ' + s.answers.total + ' 次：对 ' + s.answers.right + ' · 错 ' + s.answers.wrong + ' · 正确率 ' + pct(s.answers.rate) + (s.answers.late ? ' · 晚到 ' + s.answers.late : ''));
  out.push('读 ' + s.reads.total + ' 次：付过钱 ' + s.reads.paid + ' 次共 ' + s.reads.credits + ' 点');
  out.push('自述填了 ' + s.why.filled + '/' + s.total + ' 条（' + pct(s.why.rate) + '）');
  if (s.why.tagged != null) {
    const nm = Object.keys(s.why.taggedByName || {});
    out.push('理由质量：' + s.why.tagged + ' 条被标注（占填了的 ' + pct(s.why.tagRate) + '）' + (nm.length
      ? ' · ' + nm.map((n) => n + ' ' + s.why.taggedByName[n]).join(' · ')
      : ' · 一条都没命中原判据'));
  }
  if (s.consistency) {
    const c = s.consistency;
    out.push(c.error ? c.error
      : '言行：说了 ' + c.claims + ' 条 · 核得动 ' + c.verifiable + ' 条 · 不一致 ' + c.inconsistent + (c.rate == null ? '' : ' · 一致率 ' + pct(c.rate)));
  }
  if (s.memory) {
    out.push(s.memory.holders
      ? '记性：' + s.memory.holders + '/' + s.memory.people + ' 个人脑子里装着东西（共 ' + s.memory.entries + ' 条 · ' + s.memory.chars + ' 个字符）'
      : '记性：谁都没读过东西 —— 所有人的脑子都是空的');
    for (const m of s.memory.rows) if (m.entries) out.push('  ' + m.id.padEnd(8) + m.entries + ' 条 · ' + m.chars + ' 字符 · 最后读的是 ' + (m.last || '?'));
  }
  if (s.quota) out.push('名额：每轮 ' + (s.quota.limit || 0) + ' 个，第 ' + s.quota.round + ' 轮已被占 ' + ((s.quota.taken || []).length) + ' 个');
  if (s.vitals.length) {
    out.push('');
    out.push('  ' + '人'.padEnd(8) + 'credits  记过');
    for (const v of s.vitals) out.push('  ' + v.id.padEnd(8) + String(v.credits).padEnd(9) + v.misses + (v.dead ? '  （已死）' : ''));
  }
  if (s.belly && s.belly.on) {
    const peak = s.belly.cap > 0
      ? '峰 ' + s.belly.peak + '/' + s.belly.cap + ' 字（' + pct(s.belly.peakRate) + '）'
      : '容量 ' + s.belly.capNow + ' 字，还没人读过东西';
    out.push('胃：' + s.belly.people + ' 个人有预算，' + peak + '，现在装着 ' + s.belly.used + ' 字，忘掉 ' + s.belly.forget + ' 次');
  } else {
    out.push('胃：这个世界没给任何人设上下文预算（read 免费无限量）');
  }
  if (s.reads.rows.length) {
    out.push('');
    out.push('  谁读了谁：');
    for (const r of s.reads.rows) out.push('  R' + r.round + ' ' + r.by + ' 读 ' + (r.path || '?') + (r.paid ? '  → 付 ' + r.paid + ' 点给 ' + r.creditTo : '  （没付钱：' + (r.settled ? '无作者或去重' : '还没沉淀') + '）'));
  }
  return out.join(String.fromCharCode(10));
}

