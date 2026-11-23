// atwo 待拍板队列（openq）—— AI 侧入队，人侧出队。
//
// 存在理由：需要人决定的事散在对话里，跨会话就丢。
// 「我问三遍没人答」不是人不理，是问题没排到人面前，也没说清不答会怎样。
//
// 一条硬纪律：**每个问题必须自带 fallback（不回答就按这个办）**。
// 没有 fallback 的问题不收 —— 它把「做决定」又推回给提问题的人。
//
// 本文件是纯函数层：不读盘、不取时间、不随机（测试有源码守卫）。

export const OPENQ_CONTRACT = 'atwo-openq/1';

export const STATUS = {
  open: 'open',
  answered: 'answered',
  dropped: 'dropped',
  settled: 'settled',
};

export const DEFAULT_TTL_DAYS = 7;
export const MIN_Q_CHARS = 8;
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 6;

// 校验一条提问。返回 { ok, reason }，reason 一定写人话。
export function validateAsk(a) {
  const q = String((a && a.q) || '').trim();
  if (!q) return { ok: false, reason: '问题正文是空的' };
  if (q.length < MIN_Q_CHARS) return { ok: false, reason: '问题只有 ' + q.length + ' 个字，短到看不出在问什么（至少 ' + MIN_Q_CHARS + ' 字）' };
  const opts = Array.isArray(a.options) ? a.options.map((x) => String(x).trim()).filter(Boolean) : [];
  if (opts.length < MIN_OPTIONS) return { ok: false, reason: '只给了 ' + opts.length + ' 个选项 —— 一个选项的问题不是问题，是通知（至少 ' + MIN_OPTIONS + ' 个）' };
  if (opts.length > MAX_OPTIONS) return { ok: false, reason: '选项 ' + opts.length + ' 个太多了，人选不动（上限 ' + MAX_OPTIONS + '）' };
  const dup = opts.filter((x, i) => opts.indexOf(x) !== i);
  if (dup.length) return { ok: false, reason: '选项重复：' + dup.join(' / ') };
  const fb = String((a && a.fallback) || '').trim();
  if (!fb) return { ok: false, reason: '没给 fallback —— 人不回答时我该按哪个办？没有默认的问题等于把决定推回给人' };
  if (!opts.includes(fb)) return { ok: false, reason: 'fallback「' + fb + '」不在选项里 —— 默认值必须是一个真实存在的答案' };
  const why = String((a && a.why) || '').trim();
  if (!why) return { ok: false, reason: '没写 why —— 不问会怎样？说不出代价的问题不值得占用人的注意力' };
  return { ok: true, reason: '', options: opts, fallback: fb, q, why };
}

export function nextId(events) {
  let max = 0;
  for (const e of events || []) {
    const m = /^Q(\d+)$/.exec(String(e && e.id));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return 'Q' + (max + 1);
}

export function askEvent(a, id, at) {
  const v = validateAsk(a);
  if (!v.ok) throw new Error(v.reason);
  return {
    t: 'ask',
    id,
    at,
    q: v.q,
    options: v.options,
    fallback: v.fallback,
    why: v.why,
    blocks: String((a && a.blocks) || '').trim(),
    from: String((a && a.from) || '').trim(),
  };
}

export function answerEvent(id, choice, o) {
  return { t: 'answer', id, at: (o && o.at) || '', choice: String(choice), by: String((o && o.by) || 'user'), note: String((o && o.note) || '') };
}

export function reopenEvent(id, o) {
  return { t: 'reopen', id, at: (o && o.at) || '', reason: String((o && o.reason) || ''), by: String((o && o.by) || 'ai') };
}

export function dropEvent(id, o) {
  return { t: 'drop', id, at: (o && o.at) || '', reason: String((o && o.reason) || '') };
}

export function settleEvent(id, o) {
  return { t: 'settle', id, at: (o && o.at) || '', note: String((o && o.note) || '按默认结') };
}

// 事件重放成问题表。最后一条事件决定状态。
export function replay(events) {
  const map = new Map();
  for (const e of events || []) {
    if (!e || !e.id) continue;
    if (e.t === 'ask') {
      map.set(e.id, { ...e, status: STATUS.open, decided: null, decidedAt: '', by: '', note: '' });
      continue;
    }
    const cur = map.get(e.id);
    if (!cur) continue;
    if (e.t === 'answer') {
      cur.status = STATUS.answered;
      cur.decided = e.choice;
      cur.decidedAt = e.at;
      cur.by = e.by || 'user';
      cur.note = e.note || '';
    } else if (e.t === 'drop') {
      cur.status = STATUS.dropped;
      cur.decided = null;
      cur.decidedAt = e.at;
      cur.by = 'user';
      cur.note = e.reason || '';
    } else if (e.t === 'reopen') {
      // 撤销：把已答/已结的退回 open。历史留着（prevDecided + reopenCount），不删任何事件。
      cur.prevDecided = cur.decided;
      cur.status = STATUS.open;
      cur.decided = null;
      cur.decidedAt = '';
      cur.by = e.by || 'user';
      cur.note = e.reason || '';
      cur.reopenedAt = e.at;
      cur.reopenCount = (cur.reopenCount || 0) + 1;
    } else if (e.t === 'settle') {
      cur.status = STATUS.settled;
      cur.decided = cur.fallback;
      cur.decidedAt = e.at;
      cur.by = 'auto';
      cur.note = e.note || '';
    }
  }
  return map;
}

export function openOnes(qs) {
  return [...qs.values()].filter((x) => x.status === STATUS.open).sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

export function daysBetween(fromIso, nowIso) {
  const a = Date.parse(fromIso);
  const b = Date.parse(nowIso);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return (b - a) / 86400000;
}

// 超期未答的按 fallback 结。返回要追加的事件（纯函数里不落盘）。
export function settleExpired(qs, o) {
  const now = (o && o.now) || '';
  const ttl = Number.isFinite(o && o.ttlDays) ? o.ttlDays : DEFAULT_TTL_DAYS;
  const out = [];
  for (const q of openOnes(qs)) {
    if (daysBetween(q.at, now) >= ttl) {
      out.push(settleEvent(q.id, { at: now, note: '超过 ' + ttl + ' 天没答，按默认办：' + q.fallback }));
    }
  }
  return out;
}

export function formatInbox(qs, o) {
  const now = (o && o.now) || '';
  const opens = openOnes(qs);
  const all = [...qs.values()];
  const closed = all.filter((x) => x.status !== STATUS.open);
  const lines = [];
  if (!opens.length) {
    lines.push('没有待你拍板的事。' + (closed.length ? '（已结 ' + closed.length + ' 条，atwo inbox --all 可看）' : ''));
    return lines.join('\n');
  }
  lines.push('待你拍板 ' + opens.length + ' 条' + (closed.length ? '（另有 ' + closed.length + ' 条已结）' : '') + '：');
  for (const q of opens) {
    const age = Math.floor(daysBetween(q.at, now));
    lines.push('');
    lines.push(q.id + ' · ' + String(q.at).slice(0, 16).replace('T', ' ') + ' · 已等 ' + age + ' 天' + (q.from ? ' · ' + q.from : ''));
    lines.push('  ' + q.q);
    lines.push('  选项：' + q.options.join(' / '));
    lines.push('  默认（你不说话就按这个办）：' + q.fallback);
    if (q.blocks) lines.push('  挡着：' + q.blocks);
    lines.push('  → atwo inbox answer ' + q.id + ' ' + q.fallback);
  }
  return lines.join('\n');
}

export function formatAll(qs) {
  const rows = [...qs.values()].sort((a, b) => String(a.at).localeCompare(String(b.at)));
  if (!rows.length) return '一条都没有。';
  const mark = { open: '·', answered: '✓', dropped: '✗', settled: '≈' };
  return rows.map((q) => (mark[q.status] || '?') + ' ' + q.id + ' ' + String(q.q).slice(0, 60) + (q.decided ? '  → ' + q.decided : '')).join('\n');
}