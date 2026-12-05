// signin/index.mjs —— 「今天签到领额度了吗」这件事的框架。
//
// 为什么值得单独做一个模块而不是一个脚本：
//   这件事的本质是「一天一次、漏一天就白丢、而且要能证明自己真的签上了」。
//   一次性脚本满足不了第三条 —— 它只会打一行 OK 就退出，第二天你照样不知道到底签没签。
//   所以这里三件事必须一起做：查（绝不盲领）/ 领（幂等）/ 回查（接口说成功不算数）。
//
// 加一个新产品只要三步：
//   1. 在 providers/ 下新建 <name>.mjs，导出 meta 与 checkin()
//   2. checkin() 返回 { state, report, points?, credits?, next? }
//      state 只许是这些值之一：OK / OK_UNVERIFIED / ALREADY / READY / NO_AUTH / INACTIVE / FAIL / BLOCKED
//   3. 在下面 PROVIDERS 里登记，再给 test/signin.test.mjs 加一条形状断言
//
// state 里最要紧的是 BLOCKED 与 ALREADY 的区别：
//   ALREADY = 今天已经签过（好事）；BLOCKED = 我们根本没法签（坏事）。
//   把 BLOCKED 混成 ALREADY 是这类脚本最常见的谎 —— 从换版本那天起一分没进，日志却说一切正常。
import fs from 'node:fs';
import path from 'node:path';
import * as trae from './providers/trae.mjs';
import * as workbuddy from './providers/workbuddy.mjs';
import * as qoder from './providers/qoder.mjs';
import * as generic from './providers/generic.mjs';

// 表驱动的通道（recipes.json）：加软件 = 加一条，不改代码。
const RECIPES = generic.loadRecipes();
export const RECIPE_LANES = RECIPES.lanes;
export const RECIPE_FILE = RECIPES.file;
export const RECIPE_OK = RECIPES.ok;
export const RECIPE_COVERED = RECIPES.coveredByCode;
export const PROVIDERS = [trae, workbuddy, qoder, ...RECIPES.lanes.map(generic.makeProvider)];

/** 这些状态算「今天这趟没白跑」。OK_UNVERIFIED 不算失败但也不算实锤，单独一档。 */
export const GOOD = new Set(['OK', 'ALREADY', 'OK_UNVERIFIED']);
export const READY = new Set(['READY', 'INACTIVE', 'NOT_APPLICABLE']);

export function byName(name) {
  return PROVIDERS.find((p) => p.meta.name === name) || null;
}

export function ledgerPath(root) {
  return path.join(root, 'memory', 'signin.jsonl');
}

/** 追加一行账。只追加不改写 —— 签到记录是「发生过什么」的证据，改了就说不清了。 */
export function appendLedger(root, run) {
  try {
    fs.mkdirSync(path.join(root, 'memory'), { recursive: true });
    fs.appendFileSync(ledgerPath(root), JSON.stringify(run) + String.fromCharCode(10), 'utf8');
    return { ok: true };
  } catch (e) {
    // 记账失败不该让签到本身变失败：分已经领到了，账本崩是账本的事。
    return { ok: false, err: e.message.slice(0, 120) };
  }
}

// ── 「已知签不了」账本 ───────────────────────────────────────────────
// 为什么要有它：退出码只有「0 全绿 / 5 有问题」两档时，任务计划每天都是红的。
// 红久了就没人看，于是「新坏」和「早就知道坏」被一起忽略 —— 这才是真损失。
// 分档之后：0 = 全绿，5 = 有新问题（要人看），6 = 只有已知问题（签名过，不吵）。
// 已知条目必须由人显式接管（--accept-known），不能自动学习 —— 自动学等于「第一次坏就闭嘴」。
const KNOWN_REL = path.join('memory', 'signin-known.json');
export const fpOf = (r) => String((r && r.provider) || '?') + '|' + String((r && r.state) || '?');

export function knownPath(root) { return path.join(root, KNOWN_REL); }

export function readKnown(root) {
  try {
    const j = JSON.parse(fs.readFileSync(knownPath(root), 'utf8'));
    return new Set(Object.keys((j && j.entries) || {}));
  } catch { return new Set(); }
}

/** 把一批指纹接管为「已知」。写临时文件再 rename，避免半截 JSON 让下次全读不到。 */
export function acceptKnown(root, fps, note) {
  let entries = {};
  try {
    const j = JSON.parse(fs.readFileSync(knownPath(root), 'utf8'));
    if (j && j.entries && typeof j.entries === 'object') entries = j.entries;
  } catch { /* 没有就新建 */ }
  const now = new Date().toISOString();
  for (const fp of fps) if (!entries[fp]) entries[fp] = { first: now, note: note || '' };
  const body = JSON.stringify({ at: now, entries }, null, 2) + String.fromCharCode(10);
  try {
    fs.mkdirSync(path.join(root, 'memory'), { recursive: true });
    const tmp = knownPath(root) + '.tmp';
    fs.writeFileSync(tmp, body, 'utf8');
    fs.renameSync(tmp, knownPath(root));
    return { ok: true, count: fps.length };
  } catch (e) { return { ok: false, err: String(e.message || e).slice(0, 120) }; }
}

export function readLedger(root) {
  try {
    return fs.readFileSync(ledgerPath(root), 'utf8').split(String.fromCharCode(10)).filter(Boolean).map((l) => JSON.parse(l));
  } catch (e) { return []; }
}

// ── 每天最多问几次（2026-12-05 补的闸门） ─────────────────────────────
// 为什么要有它：AtwoTick 每 5 分钟跑一次 atwo signin，实测 12-03 问了 97 次、12-04 问了 75 次，
// 而当初设计的「每天 3 次重试」根本不存在（memory/.signin-tries 是 2026-12-02 的死文件）。
// 反复问的代价不是钱，是「把通道问坏」和「日志里全是同一条结论」——
// 签到是一天一次的幂等动作，问第 4 次不会有新信息，只会多一条噪声。
const DAY_REL = path.join('memory', 'signin-day.json');
export const PER_DAY_DEFAULT = 3;

export function dayPath(root) { return path.join(root, DAY_REL); }

export function readDay(root, day) {
  try {
    const j = JSON.parse(fs.readFileSync(dayPath(root), 'utf8'));
    if (!j || j.day !== day) return { day, runs: 0, byProvider: {}, lastAt: null };
    return { day, runs: Number(j.runs) || 0, byProvider: j.byProvider && typeof j.byProvider === 'object' ? j.byProvider : {}, lastAt: j.lastAt || null };
  } catch { return { day, runs: 0, byProvider: {}, lastAt: null }; }
}

function writeDay(root, st) {
  try {
    fs.mkdirSync(path.join(root, 'memory'), { recursive: true });
    const tmp = dayPath(root) + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(st, null, 1) + String.fromCharCode(10), 'utf8');
    fs.renameSync(tmp, dayPath(root));
    return true;
  } catch { return false; }
}

/** 今天此刻的本地日期（跨时区按本机算：签到是给人看的，不是给 UTC 看的）。 */
export function todayLocal(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

export async function signinAll(root, opts = {}) {
  const only = opts.only ? String(opts.only).split(',').map((s) => s.trim()).filter(Boolean) : null;
  // opts.providers 只给测试用：让「先查后领 / BLOCKED 与 ALREADY 分开」这些判据能被验，而不必真发请求。
  // 真实调用方不传它 —— 通道表永远是真表，否则测试测的是假世界。
  const table0 = opts.providers || PROVIDERS;
  const picked = only ? table0.filter((p) => only.includes(p.meta.name)) : table0;
  const unknown = only ? only.filter((n) => !table0.some((p) => p.meta.name === n)) : [];
  if (unknown.length) return { ok: false, exit: 2, reason: '不认识的通道：' + unknown.join(',') + '（可用：' + table0.map((p) => p.meta.name).join(',') + '）' };
  if (!picked.length) return { ok: false, exit: 2, reason: '没有匹配的通道' };

  const started = new Date().toISOString();
  const day = todayLocal();
  const perDay = Math.max(1, Number(opts.maxPerDay || process.env.ATWO_SIGNIN_PER_DAY || PER_DAY_DEFAULT));
  const dayState = readDay(root, day);
  // 整轮闸门：今天已经问够次数就不再打端点。--status 只读不领，不受闸门限制。
  if (!opts.statusOnly && dayState.runs >= perDay && !opts.force) {
    return {
      ok: true, exit: 0, at: started, skipped: true, results: [],
      reason: '今天已经问过 ' + dayState.runs + ' 次（上限 ' + perDay + '），不再重复打端点；要强跑加 --force 或把 ATWO_SIGNIN_PER_DAY 调大',
      summary: { total: 0, good: 0, bad: 0, newBad: 0, knownBad: 0, points: 0, perDay, runsToday: dayState.runs },
    };
  }
  const results = [];
  for (const p of picked) {
    const name = p.meta.name;
    // 单通道闸门：某些通道一天只值得问一次（WorkBuddy 的 CDP 会挂、trae 是 ALREADY）。
    const asked = Number((dayState.byProvider || {})[name]) || 0;
    if (!opts.statusOnly && !opts.force && asked >= perDay) {
      results.push({ provider: name, label: p.meta.label, state: 'ALREADY', report: '今天已经问过 ' + asked + ' 次（上限 ' + perDay + '），这一轮跳过', ms: 0 });
      continue;
    }
    let r;
    try {
      r = await p.checkin({ statusOnly: !!opts.statusOnly });
    } catch (e) {
      r = { provider: name, label: p.meta.label, state: 'FAIL', report: '抛异常：' + String(e && e.message || e).slice(0, 160), ms: 0 };
    }
    results.push(r);
    if (!opts.statusOnly) {
      dayState.byProvider[name] = asked + 1;
    }
  }
  if (!opts.statusOnly) {
    dayState.runs = (Number(dayState.runs) || 0) + 1;
    dayState.lastAt = started;
    writeDay(root, dayState);
  }
  const bad = results.filter((r) => !GOOD.has(r.state) && !READY.has(r.state));
  // 分档（2026-11-29）：以前只有 0 / 5，于是「早就知道签不了」每天都把任务计划染红，
  // 红到没人看的时候，真正新坏的通道也一起被忽略。现在三档：
  //   0 = 全绿；5 = 有新问题（人得看一眼）；6 = 只有已知问题（签名过，别吵）。
  let accepted = null;
  if (opts.acceptKnown && bad.length) {
    accepted = acceptKnown(root, bad.map(fpOf), opts.note || '人工接管为已知签不了');
  }
  const known = accepted && accepted.ok ? readKnown(root) : readKnown(root);
  const newBad = bad.filter((r) => !known.has(fpOf(r)));
  const knownBad = bad.filter((r) => known.has(fpOf(r)));
  const run = {
    at: started,
    statusOnly: !!opts.statusOnly,
    results: results.map((r) => ({ provider: r.provider, state: r.state, points: r.points ?? null, credits: r.credits ?? null, report: r.report, ms: r.ms })),
  };
  const led = opts.statusOnly ? { ok: true, skipped: true } : appendLedger(root, run);
  return {
    ok: bad.length === 0,
    exit: bad.length === 0 ? 0 : (newBad.length ? 5 : 6),
    at: started,
    results,
    ledger: led,
    summary: {
      total: results.length,
      good: results.filter((r) => GOOD.has(r.state)).length,
      bad: bad.length,
      newBad: newBad.length,
      knownBad: knownBad.length,
      knownFile: KNOWN_REL.replace(/\\/g, '/'),
      accepted: accepted ? (accepted.ok ? accepted.count : -1) : null,
      points: results.reduce((s, r) => s + (Number(r.points) || 0), 0),
    },
  };
}

const MARK = { OK: '✓', ALREADY: '✓', OK_UNVERIFIED: '≈', READY: '·', INACTIVE: '·', NOT_APPLICABLE: '·', NO_AUTH: '✗', FAIL: '✗', BLOCKED: '✗' };
const CN = { OK: '签上了', ALREADY: '今天已签', OK_UNVERIFIED: '说成功但没回查上', READY: '待领', INACTIVE: '活动没开', NOT_APPLICABLE: '不适用（无签到）', NO_AUTH: '登录态失效', FAIL: '失败', BLOCKED: '签不了' };

export function formatSignin(r) {
  if (!r || r.ok === false && !r.results) return '签到：没跑成 —— ' + (r && r.reason || '未知原因');
  // 闸门生效时 results 是空的，不单独说一句的话用户只会看到一片空白，误以为签到程序坏了。
  if (r.skipped) {
    const sm = r.summary || {};
    const tail = sm.runsToday != null ? '（今天已问 ' + sm.runsToday + ' 次 · 上限 ' + (sm.perDay != null ? sm.perDay : '?') + '）' : '';
    return '签到 · 跳过' + tail + String.fromCharCode(10) + '  ' + (r.reason || '今天已经问够了，这一轮不再打端点');
  }
  const L = [];
  const s = r.summary;
  L.push('签到 · ' + r.at + (r.statusOnly ? ' · 只看不领' : ''));
  for (const x of r.results) {
    const bits = [(MARK[x.state] || '?') + ' ' + x.label, CN[x.state] || x.state];
    if (x.points) bits.push('+' + x.points);
    if (x.credits != null) bits.push('额度 ' + x.credits);
    L.push('  ' + bits.join(' · '));
    L.push('    ' + x.report);
    if (x.next) L.push('    下一步：' + x.next);
  }
  L.push('合计 ' + s.total + ' 个通道：' + s.good + ' 正常 / ' + s.bad + ' 有问题' + (s.points ? ' · 新领 ' + s.points + ' 分' : ''));
  // 分档说明（2026-11-29）：只报「几个有问题」不够 —— 早就知道的坏 和 今天新坏的 要用不同语气，
  // 否则任务计划天天红，人就不看了。这两行就是区分它们的地方。
  if (s.bad) {
    if (s.newBad) L.push('新坏 ' + s.newBad + ' 个（要人看，退出码 5）');
    if (s.knownBad) L.push('已知坏 ' + s.knownBad + ' 个（人工接管过，退出码 6 不吵）· 账本 ' + (s.knownFile || 'memory/signin-known.json'));
    if (s.accepted === -1) L.push('接管失败：写不进 ' + (s.knownFile || 'memory/signin-known.json') + '（检查目录权限）');
    else if (s.accepted) L.push('本次接管 ' + s.accepted + ' 个为已知');
  }
  if (!r.statusOnly && r.ledger && r.ledger.ok && !r.ledger.skipped) L.push('已记账：memory/signin.jsonl');
  if (!r.statusOnly && r.ledger && r.ledger.ok === false) L.push('记账失败（不影响已领到的分）：' + r.ledger.err);
  return L.join(String.fromCharCode(10));
}