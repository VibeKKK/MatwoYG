// lib/reputation.mjs —— 通道账本：把父审的每一票记下来。
//
// 为什么要有这个文件（2026-11-29 建，对应欠账 G1）：
// 到 2026-11-28 为止，atwo 判了 328 批，经验一次都没沉淀 —— 上次谁爱编引用、谁爱漏票、
// 谁一给长任务就交半截，全都随着进程退出消失了。下次派活照样按印象选通道。
// 断点不在技术上：父审票、闸门结果、批次归档这些原料一直都在，缺的只是「跑完别散」。
//
// 三条口径（改这个文件之前先读）：
//   1) 一条记录 = 一票（lane × child），不是一批。一次 fanout 里不同通道可能拿不同结论，
//      按批次记会把它们互相抵消掉，账本立刻失去分辨力。
//   2) 「没给票」不是「判重做」。unreviewed 单独一列，不进重做率的分母 ——
//      把漏票算成重做，等于让通道替父审的失职背锅（2026-11-28 漏票事故就是这类）。
//   3) 「被采用」= 这一路判 PASS 且整批 state 也是 PASS。单路 PASS 但整批被驳，
//      说明它没落地，不能算被采用。
import fs from 'node:fs';
import path from 'node:path';

export const CONTRACT = 'atwo-reputation/1';
export const REL = path.join('.atw', 'reputation.jsonl');
/** 连续几次「重做」开始削路。3 是设计稿给的数，不是拍脑袋：1 次是噪声，5 次太钝。 */
export const PENALTY_STREAK = 3;
/** 样本少于这个数就不许拿去推荐 —— 3 票以下的重做率基本都是巧合。 */
export const MIN_SAMPLE = 3;

export function ledgerPath(cwd) {
  // 2026-11-30：账本是**运行中积累的真数据**，于是同一个测试昨天绿、今天红 ——
  // 红的原因不是代码变了，是昨晚有三条通道被判了重做。判据依赖活的作业记录就不可能被复现。
  // 所以留一条显式覆盖口：测试指向空文件，生产默认不变。
  const forced = process.env.ATWO_REPUTATION_PATH;
  if (forced) return path.resolve(forced);
  return path.join(path.resolve(cwd || process.cwd()), REL);
}

// 可核对的引用长什么样：文件 + 行号。父审说「第 15 行是注释」这种能被复算，
// 「我觉得不太对」不能。这条判据和 cite-check 用同一个形状，不另立标准。
const CITE_RE = /[\w./\\-]+\.(?:mjs|js|cjs|ts|tsx|py|go|rs|java|md|json|ya?ml):\d+/;

export function hasCitation(text) {
  return CITE_RE.test(String(text == null ? '' : text));
}

/**
 * 记一批 fanout 的票。返回写了多少行 —— 写 0 行也要如实返回 0，不能返回成功。
 * 这个函数尽力而为：账本写不进去不该带崩派活（那是审计，不是主链），
 * 但调用方必须把失败打出来，否则就成了「静默丢账」。
 */
export function recordFanout(cwd, opts = {}) {
  const children = Array.isArray(opts.children) ? opts.children : [];
  const reviews = Array.isArray(opts.reviews) ? opts.reviews : [];
  const summary = opts.summary || {};
  const meta = opts.meta || {};
  const at = opts.at || new Date().toISOString();
  const taskId = opts.dir ? path.basename(String(opts.dir)) : null;
  const state = summary.state || null;
  const byId = new Map(children.map((c) => [c && c.id, c]));
  const rows = [];
  for (const r of reviews) {
    if (!r) continue;
    const child = byId.get(r.id) || {};
    const lane = child.lane || r.lane || 'unknown';
    const raw = String(r.verdict == null ? '' : r.verdict);
    // noVote 是父审没答，不是父审判坏。两种都要留痕，但不能混进同一个分母。
    const noVote = r.noVote === true || raw === '' || /^none$/i.test(raw) || /^unreviewed$/i.test(raw);
    const verdict = noVote ? 'unreviewed' : raw.toUpperCase();
    const why = String(r.reason == null ? '' : r.reason).replace(/\s+/g, ' ').trim().slice(0, 300);
    rows.push({
      contract: CONTRACT,
      at,
      lane,
      taskId,
      task: String(opts.task == null ? '' : opts.task).replace(/\s+/g, ' ').slice(0, 160),
      verdict,
      blockedBy: r.blockedBy || null,
      why,
      cited: hasCitation(why + ' ' + String(child.evidence == null ? '' : child.evidence) + ' ' + String(child.answer == null ? '' : child.answer)),
      adopted: verdict === 'PASS' && state === 'PASS',
      elapsedMs: Number.isFinite(Number(child.elapsedMs)) ? Number(child.elapsedMs) : null,
      reviewLane: meta.reviewLane || null,
    });
  }
  const p = ledgerPath(cwd);
  if (!rows.length) return { written: 0, path: p };
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.appendFileSync(p, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  return { written: rows.length, path: p };
}

/** 读账本。坏行只计数，不假装读到了 —— 账本要是能静默跳过坏行，它就不叫账本了。 */
export function readLedger(cwd) {
  const p = ledgerPath(cwd);
  if (!fs.existsSync(p)) return { rows: [], bad: 0, path: p, exists: false };
  const out = [];
  let bad = 0;
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const s = line.trim();
    if (!s) continue;
    try {
      const o = JSON.parse(s);
      if (o && o.contract === CONTRACT && o.lane) out.push(o);
      else bad++;
    } catch { bad++; }
  }
  out.sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
  return { rows: out, bad, path: p, exists: true };
}

/** 尾部连续「重做」次数。没给票的那几次跳过：它既不加也不解除 —— 没人判，就没结论。
 *  2026-12-02（缺口④）：只看时间窗内的票。长期项目里，三周前的一次 REVISE 不该永久拉黑一条通道 ——
 *  实测 `[reputation] codebuddy 连续 3 次被判重做 → 3 路削到 1 路`，账本原本是"永久记账"，
 *  通道一次坏窗口就再也抬不起头，而它可能只是当天模型服务抖动。
 *  窗口默认 72 小时，`ATWO_PENALTY_WINDOW_HOURS` 可覆盖；给 0 表示不设窗口（保留旧行为）。
 */
export const PENALTY_WINDOW_HOURS = (() => {
  const v = Number(process.env.ATWO_PENALTY_WINDOW_HOURS);
  return Number.isFinite(v) && v >= 0 ? v : 72;
})();

export function tailStreak(rows, lane, opts = {}) {
  const hours = opts.windowHours != null ? Number(opts.windowHours) : PENALTY_WINDOW_HOURS;
  const cutoff = hours > 0 ? Date.now() - hours * 3600 * 1000 : null;
  const mine = (rows || []).filter((r) => r.lane === lane).filter((r) => {
    if (cutoff == null) return true;
    const t = Date.parse(String(r.at || ''));
    // 时间戳读不出来时不当作"过期"，否则坏数据会悄悄解除惩罚
    return Number.isFinite(t) ? t >= cutoff : true;
  });
  let n = 0;
  for (let i = mine.length - 1; i >= 0; i--) {
    const r = mine[i];
    const v = r.verdict;
    if (v === 'REVISE') {
      if (r.blockedBy && r.blockedBy !== 'parent') continue;
      n++;
    } else if (v === 'PASS') break;
    // unreviewed：continue
  }
  return n;
}

/** 按通道汇总。返回按重做率升序（最靠谱在前）；没有票的通道排在最后并标 reviseRate=null。 */
export function aggregate(rows) {
  const m = new Map();
  for (const r of rows) {
    const k = r.lane || 'unknown';
    const a = m.get(k) || { lane: k, n: 0, pass: 0, revise: 0, unreviewed: 0, adopted: 0, cited: 0, lastAt: null, whys: [] };
    a.n++;
    if (r.verdict === 'PASS') a.pass++;
    else if (r.verdict === 'REVISE') a.revise++;
    else a.unreviewed++;
    if (r.adopted) a.adopted++;
    if (r.cited) a.cited++;
    if (!a.lastAt || String(r.at || '') > a.lastAt) a.lastAt = r.at || a.lastAt;
    if (r.verdict === 'REVISE' && r.why) a.whys.push(r.why);
    m.set(k, a);
  }
  const out = [...m.values()];
  for (const a of out) {
    const voted = a.pass + a.revise;
    a.voted = voted;
    a.reviseRate = voted ? a.revise / voted : null;
    a.adoptedRate = a.n ? a.adopted / a.n : null;
    a.citedRate = a.n ? a.cited / a.n : null;
    a.streak = tailStreak(rows, a.lane);
  }
  return out.sort((x, y) => {
    const rx = x.reviseRate == null ? 2 : x.reviseRate;
    const ry = y.reviseRate == null ? 2 : y.reviseRate;
    return rx - ry || y.n - x.n;
  });
}

/** 该削的通道：尾部连续 >= PENALTY_STREAK 次重做。空账本返回空集，不是「全都不可信」。 */
export function penalizedLanes(rows, minStreak = PENALTY_STREAK, opts = {}) {
  const s = new Set();
  // 逐个通道按时间窗算 streak（不能用 aggregate 的全历史 streak，否则窗口白设）
  const lanes = new Set((rows || []).map((r) => r.lane || 'unknown'));
  for (const lane of lanes) if (tailStreak(rows, lane, opts) >= minStreak) s.add(lane);
  return s;
}

/** 按账本推荐。样本不够就明说不够 —— 这是全文件最重要的一条：不许拿 1 票做结论。 */
export function pick(rows) {
  const agg = aggregate(rows);
  const usable = agg.filter((a) => a.voted >= MIN_SAMPLE && a.reviseRate != null);
  if (!usable.length) {
    return {
      lane: null,
      why: (agg.length ? '账本里只有 ' + agg.map((a) => a.lane + ' ' + a.voted + ' 票').join(' / ') + '，够 ' + MIN_SAMPLE + ' 票的通道一个都没有' : '账本是空的（.atw/reputation.jsonl 还不存在）'),
      agg,
    };
  }
  const best = usable[0];
  return { lane: best.lane, why: '重做率 ' + pct(best.reviseRate) + '（' + best.revise + '/' + best.voted + ' 票，样本 ' + best.voted + '）', agg };
}

export function pct(x) {
  if (x == null || !Number.isFinite(x)) return '—';
  return (Math.round(x * 1000) / 10) + '%';
}

export function formatList(agg, extra = {}) {
  if (!agg.length) {
    return ['通道账本：空。', '  ' + (extra.path || '') , '  还没有票。跑一次 atwo fanout 就会自动记（G1），跑完 atwo lane list 再看。'].join('\n');
  }
  const L = [];
  L.push('通道账本（' + agg.reduce((s, a) => s + a.n, 0) + ' 票' + (extra.bad ? ' · 坏行 ' + extra.bad : '') + '）');
  L.push('  ' + '通道'.padEnd(12) + '票'.padEnd(5) + '过'.padEnd(4) + '重做'.padEnd(6) + '没票'.padEnd(6) + '重做率'.padEnd(9) + '采用率'.padEnd(9) + '连续重做');
  for (const a of agg) {
    L.push('  ' + String(a.lane).padEnd(12) + String(a.n).padEnd(5) + String(a.pass).padEnd(4) + String(a.revise).padEnd(6) + String(a.unreviewed).padEnd(6) + pct(a.reviseRate).padEnd(9) + pct(a.adoptedRate).padEnd(9) + (a.streak ? a.streak + (a.streak >= PENALTY_STREAK ? '（下次减一路）' : '') : '0'));
  }
  L.push('');
  L.push('重做率的分母只算有票的（过 + 重做）——「没票」是父审没答，不是通道做错。');
  return L.join('\n');
}

export function formatShow(agg, rows, lane) {
  const a = agg.find((x) => x.lane === lane);
  if (!a) return '账本里没有通道 ' + lane + '。先 atwo lane list 看有哪些。';
  const L = [];
  L.push('通道 ' + lane + '：' + a.n + ' 票 · 过 ' + a.pass + ' · 重做 ' + a.revise + ' · 没票 ' + a.unreviewed);
  L.push('  重做率 ' + pct(a.reviseRate) + ' · 采用率 ' + pct(a.adoptedRate) + ' · 带可核引用 ' + pct(a.citedRate) + ' · 最近 ' + (a.lastAt || '—'));
  if (a.streak) L.push('  连续重做 ' + a.streak + ' 次' + (a.streak >= PENALTY_STREAK ? '（已到 ' + PENALTY_STREAK + '，下次派活会自动减一路；一次通过即解除）' : ''));
  const mine = rows.filter((r) => r.lane === lane).slice(-8).reverse();
  L.push('');
  L.push('犯错指纹（最近 8 票，原文片段）：');
  if (!mine.length) L.push('  （没有记录）');
  for (const r of mine) {
    L.push('  [' + String(r.at || '').slice(5, 16).replace('T', ' ') + '] ' + r.verdict + (r.cited ? ' · 有引用' : ' · 无引用') + ' · ' + (r.why || '（没写理由）').slice(0, 120));
  }
  return L.join('\n');
}

export function formatPick(p) {
  const L = [];
  if (!p.lane) {
    L.push('没数据，别信我');
    L.push('  ' + p.why);
    return L.join('\n');
  }
  L.push('推荐：' + p.lane + '（' + p.why + '）');
  const others = p.agg.filter((a) => a.voted >= MIN_SAMPLE).slice(0, 4);
  if (others.length > 1) L.push('  同场可比：' + others.map((a) => a.lane + ' ' + pct(a.reviseRate) + '(' + a.voted + '票)').join(' · '));
  return L.join('\n');
}
