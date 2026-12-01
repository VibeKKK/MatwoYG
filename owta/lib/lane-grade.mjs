import fs from 'node:fs';
import path from 'node:path';

// ── 通道速度分级（2026-11-30）──────────────────────────────────────────────
// 现象：qoder 单次 69 s 且不上报 token。混编时它把整条关键路径拖慢，
// 而"哪条通道慢"这件事在成本账里早就有证据（每行都有 lane + ms）。
// 做法：读 <root>/.arena/cost.jsonl，按通道算中位 ms 与中位 token，
// 快的排前面；明显慢/不报 token 的降级为"少数派"（最多 1 个名额）。
export function gradeLanes(lanes, { root, minSamples = 3, slowMs = 20000 } = {}) {
  const list = lanes.map((s) => String(s).trim()).filter(Boolean);
  const rows = [];
  for (const f of [path.join(root, '.arena', 'cost.jsonl'), path.join(root, 'o', 'ledger', 'cost.jsonl')]) {
    try {
      const txt = fs.readFileSync(f, 'utf8');
      for (const line of txt.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try { rows.push(JSON.parse(line)); } catch { /* 坏行丢掉，不影响分级 */ }
      }
      break;
    } catch { /* 换下一个位置 */ }
  }
  const med = (a) => {
    if (!a.length) return null;
    const s = [...a].sort((x, y) => x - y);
    return s[Math.floor(s.length / 2)];
  };
  const stats = new Map();
  for (const l of list) {
    const mine = rows.filter((r) => String(r.lane || r.model || '') === l);
    const ms = mine.map((r) => Number(r.ms)).filter((n) => Number.isFinite(n) && n > 0);
    const tk = mine.map((r) => Number(r.tokens)).filter((n) => Number.isFinite(n));
    const tokMax = tk.length ? Math.max(...tk) : 0;
    stats.set(l, { n: mine.length, ms: med(ms), tokens: med(tk), tokMax });
  }
  // 排序：有证据的先按中位 ms 升序；没证据的排在有证据之后但保持原顺序（不许靠猜降级）
  const known = list.filter((l) => (stats.get(l).n >= minSamples) && stats.get(l).ms != null);
  const unknown = list.filter((l) => !known.includes(l));
  known.sort((a, b) => stats.get(a).ms - stats.get(b).ms);
  const ordered = [...known, ...unknown];

  const notes = [];
  const demoted = [];
  const solo = list.length === 1;   // 只有一个通道时，「降级」没有意义，别在日志里说谎
  for (const l of ordered) {
    const s = stats.get(l);
    if (s.n >= minSamples && s.ms != null && s.ms >= slowMs) {
      demoted.push(l);
      if (!solo) notes.push('· ' + l + ' 慢（中位 ' + Math.round(s.ms / 1000) + 's · ' + s.n + ' 次）→ 降为少数派');
    } else if (s.n >= minSamples && s.tokMax === 0 && !solo) {
      notes.push('· ' + l + ' 不上报 token（' + s.n + ' 次）→ 成本口径不可信，只当少数派');
    }
  }
  // 降级的通道最多留 1 个在主力位，其余挪到最后
  const primary = ordered.filter((l) => !demoted.includes(l));
  const secondary = ordered.filter((l) => demoted.includes(l));
  const final = secondary.length > 1 ? [...primary, ...secondary.slice(0, 1), ...secondary.slice(1)] : ordered;
  return { ordered: final, stats, notes, demoted };
}
