/**
 * 中间适配层的议事层 —— 多 agent 只干一件事：提出并审核「这两批产物在验证同一件事」。
 *
 * 为什么加这一层，而不是让 agent 表决配比：
 *   dispatch 现在的病灶是「0 对可比观测」。让 N 个 agent 对一份空账本表决配比，
 *   只会让「等权」这个结论变贵，不会变得更对 —— 表决不制造观测。
 *   真正卡住的环节是 pairOf：它靠 family + task 字符串硬匹配，匹配不上就永远等权。
 *   而「这两批产物其实在验同一件事」恰恰是需要读内容才能做出的判断 —— 这正是 agent 能干的。
 *
 * 三条判据（与 dispatch 同源，少一条就退化成投票游戏）：
 *   1) 多数不等于对 —— 三个 agent 一致同意一件错事仍然是错的。所以要看的是
 *      「独立提出 + 各自证据能落地 + 没人反驳」，不是票数多少。
 *   2) 证据必须能落到盘上 —— 引用一个不存在的批次目录，这条主张直接丢弃（unanchored），
 *      不进分母。这是 realbatch 那条教训：核不动的东西不能算「核对过」。
 *   3) 反驳优先 —— 任何一个 agent 在 FALSIFY 段点名这对的左或右，就从 adopted 降到 contested。
 *      contested 不进权重，但留档：它说明「有人不同意」，这比「没人说话」信息量大。
 *
 * 本模块纯计算：无 IO、无 Date、无随机。文件系统能力由 ctx 注入（exists / lineCount / isDir）。
 */

export const COUNCIL_CONTRACT = 'atwo-council/1';

/** 主张的三态。上游只认 adopted；其余三态都要能在人读里被看见。 */
export const STATE = {
  adopted: 'adopted',
  contested: 'contested',
  single: 'single',
  unanchored: 'unanchored',
  // 两端落在同一侧。这条是机械判据，不是提示词纪律：
  // 实测在提示词里写「只做跨组配对」，8B 模型照样提组内配对 —— 纪律必须能被执行，不能被嘱咐。
  wrongSide: 'wrongSide',
};

/** 归一化一对：让 A|B 与 B|A 算同一对，忽略大小写与首尾斜杠。 */
export function pairKey(left, right) {
  const norm = (s) => String(s || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const a = norm(left); const b = norm(right);
  if (!a || !b || a === b) return null;
  return a < b ? a + ' | ' + b : b + ' | ' + a;
}

/** 从 agent 输出里切出 PAIRS / FALSIFY / WHY 三段。标签必须独占行首。 */
export function segments(text) {
  const raw = String(text || '').replace(/\r\n/g, '\n');
  const mark = (name) => {
    const re = new RegExp('^\\s*' + name + '\\s*[:：]\\s*$', 'im');
    const m = raw.match(re);
    return m ? { at: m.index, len: m[0].length } : null;
  };
  const p = mark('PAIRS'); const f = mark('FALSIFY'); const w = mark('WHY');
  // 切片边界用**标签起点**，不是标签之后 —— 用之后会把 'FALSIFY:' 自己落进上一段的尾巴里。
  const START = (m) => (m ? m.at : -1);
  const cut = (m) => {
    if (!m) return '';
    const ends = [p, f, w].map(START).filter((x) => x > m.at).sort((a, b) => a - b);
    return raw.slice(m.at + m.len, ends.length ? ends[0] : raw.length);
  };
  return { pairs: cut(p), falsify: cut(f), why: cut(w) };
}

/** 解析一条配对行。格式：left: X | right: Y | why: ... | evidence: ...（竖线分隔，键可缺） */
function parseLine(line) {
  const parts = String(line).replace(/^\s*[-*]\s*/, '').split('|');
  const box = {};
  for (const one of parts) {
    const m = one.match(/^\s*(left|right|why|evidence)\s*[:：]\s*([\s\S]*)$/i);
    if (m) box[m[1].toLowerCase()] = m[2].trim();
  }
  return box;
}

/** 解析整段 PAIRS，产出去空的配对主张。 */
export function parseClaims(text) {
  const seg = segments(text);
  const out = [];
  for (const line of seg.pairs.split('\n')) {
    if (!line.trim() || !/left|right/i.test(line)) continue;
    const box = parseLine(line);
    const key = pairKey(box.left, box.right);
    if (!key) continue;
    out.push({ key, left: box.left, right: box.right, why: box.why || '', evidence: box.evidence || '' });
  }
  return out;
}

/** 把一条主张拆成一个 agent 的整体产出（含反驳点名）。 */
export function parseAgent(text, who) {
  const claims = parseClaims(text);
  const seg = segments(text);
  return { who: String(who || 'unknown'), claims, falsify: seg.falsify.trim(), why: seg.why.trim() };
}

/** 引用的锚点能不能落到盘上。ctx = { exists(p), isDir(p), lineCount(p) }。 */
export function anchorOk(evidence, ctx) {
  const ev = String(evidence || '').trim();
  if (!ev) return { ok: false, reason: '没给证据' };
  const deps = ctx || {};
  for (const tok of ev.split(/[\s,;，；]+/).filter(Boolean)) {
    // 实测模型会写成「路径: a/b.md:11-20」「a/b.md#L11」—— 键名前缀、行号区间、#L 三种写法都得认，
    // 否则真实的引用会被判成编造，反过来说「它没给证据」是在冤枉它。
    const clean = tok.replace(/^(路径|文件|file|path)\s*[:：]\s*/i, '').replace(/[,;，；]+$/, '');
    if (!clean) continue;
    const m = clean.match(/^(.+?):(\d+)(?:[-–](\d+))?$/) || clean.match(/^(.+?)#L(\d+)$/);
    const file = m ? m[1] : clean;
    if (/^https?:/i.test(file)) return { ok: true, reason: '外链（不在盘上，按通过算）' };
    if (typeof deps.exists !== 'function') return { ok: false, reason: '没有文件系统能力，核不了' };
    if (!deps.exists(file)) continue;
    if (!m) return { ok: true, reason: '落在 ' + file };
    const n = Number(m[2]);
    const lines = typeof deps.lineCount === 'function' ? deps.lineCount(file) : -1;
    if (lines >= 0 && n > lines) return { ok: false, reason: file + ':' + n + ' 超出行数 ' + lines };
    return { ok: true, reason: '落在 ' + file + ':' + n };
  }
  return { ok: false, reason: '证据里的路径在盘上都找不到' };
}

/** 一个 agent 的主张是否至少在形式上成立（有 why、有 evidence、两端都非空）。 */
export function auditClaim(claim, ctx) {
  if (!claim.why || claim.why.length < 6) return { ok: false, reason: '没写为什么这是同一件事' };
  const a = anchorOk(claim.evidence, ctx);
  if (!a.ok) return { ok: false, reason: a.reason };
  return { ok: true, reason: a.reason };
}

/** 反驳判定：另一个 agent 的 FALSIFY 段里点名这对的任一端（字面量命中）。 */
export function refutedBy(key, others) {
  const names = key.split(' | ');
  const hit = [];
  for (const o of others || []) {
    const txt = String(o.falsify || '');
    if (!txt) continue;
    if (names.some((n) => txt.includes(n))) hit.push(o.who);
  }
  return hit;
}

/**
 * 结算。quorum 默认 2 —— 一个 agent 提出的配对一律降级成 single，
 * 因为「只有一个人说这两件事相关」和「只有一个人说无关」一样，都还不是知识。
 * 注意：quorum 数的是**不同 who**，同一个 agent 写两遍不算两个人。
 */
export function consensus(agents, opts = {}) {
  const quorum = Number.isFinite(Number(opts.quorum)) ? Math.max(1, Number(opts.quorum)) : 2;
  const ctx = opts.ctx || {};
  const sideOf = typeof opts.sideOf === 'function' ? opts.sideOf : null;
  const list = Array.isArray(agents) ? agents.filter((a) => a && Array.isArray(a.claims)) : [];
  const byKey = new Map();
  for (const a of list) {
    for (const c of a.claims) {
      if (!byKey.has(c.key)) byKey.set(c.key, []);
      byKey.get(c.key).push({ who: a.who, claim: c });
    }
  }
  const rows = [];
  for (const [key, holders] of byKey) {
    const whos = [...new Set(holders.map((h) => h.who))];
    const audited = holders.map((h) => ({ who: h.who, c: h.claim, a: auditClaim(h.claim, ctx) }));
    const good = audited.filter((x) => x.a.ok);
    const goodWhos = [...new Set(good.map((x) => x.who))];
    const others = list.filter((a) => whos.includes(a.who) === false);
    const refuted = refutedBy(key, others);
    const base = { key, left: holders[0].claim.left, right: holders[0].claim.right, whos, goodWhos, refuted };
    const ls = sideOf ? sideOf(base.left) : null;
    const rs = sideOf ? sideOf(base.right) : null;
    base.sides = { left: ls, right: rs };
    if (sideOf && ls !== null && rs !== null && ls === rs) {
      rows.push(Object.assign({}, base, { state: STATE.wrongSide, why: '两端都在 ' + ls + ' 组 —— 这不是跨组配对' }));
    } else if (goodWhos.length === 0) {
      rows.push(Object.assign({}, base, { state: STATE.unanchored, why: audited[0] ? audited[0].a.reason : '无可审主张' }));
    } else if (goodWhos.length < quorum) {
      rows.push(Object.assign({}, base, { state: STATE.single, why: '只有 ' + goodWhos.length + ' 个 agent 提出（需 ' + quorum + '）' }));
    } else if (refuted.length > 0) {
      rows.push(Object.assign({}, base, { state: STATE.contested, why: refuted.join('、') + ' 在反证区点名了这一对' }));
    } else {
      rows.push(Object.assign({}, base, { state: STATE.adopted, why: goodWhos.length + ' 个 agent 独立提出，证据都落在盘上，无人反驳' }));
    }
  }
  const order = { adopted: 0, contested: 1, single: 2, wrongSide: 3, unanchored: 4 };
  rows.sort((a, b) => (order[a.state] - order[b.state]) || a.key.localeCompare(b.key));
  const count = (s) => rows.filter((r) => r.state === s).length;
  return {
    contract: COUNCIL_CONTRACT,
    quorum,
    agents: list.map((a) => ({ who: a.who, claims: a.claims.length, falsify: !!a.falsify })),
    rows,
    totals: {
      adopted: count(STATE.adopted),
      contested: count(STATE.contested),
      single: count(STATE.single),
      wrongSide: count(STATE.wrongSide),
      unanchored: count(STATE.unanchored),
    },
  };
}

/** 人读。第一行必须说清「有没有采纳到东西」—— 空手而归也要说出来。 */
export function formatCouncil(r) {
  if (!r || !r.totals) return '（无议事结果）';
  const t = r.totals;
  const out = [];
  const head = t.adopted > 0
    ? '[议事] 采纳 ' + t.adopted + ' 对 · 有争议 ' + t.contested + ' · 单人 ' + t.single + ' · 同侧 ' + t.wrongSide + ' · 无锚 ' + t.unanchored
    : '[议事] 一对都没采纳（单人 ' + t.single + ' · 有争议 ' + t.contested + ' · 同侧 ' + t.wrongSide + ' · 无锚 ' + t.unanchored + '）';
  out.push(head);
  out.push('  ' + r.agents.length + ' 个 agent 参与，法定 ' + r.quorum + ' 人');
  for (const row of r.rows.slice(0, 12)) {
    const tag = row.state === STATE.adopted ? '✓' : (row.state === STATE.contested ? '?' : '·');
    out.push('  ' + tag + ' ' + row.left + ' ⟷ ' + row.right + '　' + row.state + ' —— ' + row.why);
  }
  if (r.rows.length > 12) out.push('  … 另 ' + (r.rows.length - 12) + ' 对');
  out.push('  只产出配对，不改配比；采纳的对要交回 dispatch 重新配对才会进权重');
  return out.join(String.fromCharCode(10));
}
