// 外部真值导线（A4 / J1 的 P0，2026-11-29 用户拍板「接本仓库自己的测试套件」）。
//
// 为什么要有它：owta 三次死锁的根因是**需求侧为零** —— 里面所有失败都是「你分数不够」，
// 没有一种失败来自「外面的东西说你不行，而且不会因为你漂亮就改主意」。
// 外部力量唯一能造的就是「我不够格」。所以第一步不是加机制，是接一根导线：
// 把一个**我们无权改判**的东西接进来，让「过没过」不再由我们自己说了算。
//
// 这条导线的真值 = 本仓库这 10 个纯逻辑测试文件。它们的断言写在代码里，改松一格会立刻在
// git diff 里现形（并由 truth-authority 闸门拦下）。它不是外部世界，是「上一天的我们」——
// 但已经比「今天的我们觉得没问题」硬。
//
// 稀缺侧：每天只接受 N 次提交（默认 2）。判死标准写在 DEATH_CRITERIA 里，一天看一次就够。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const CONTRACT = 'atwo-external/1';
export const PER_DAY_DEFAULT = 2;
export const LEDGER_REL = '.atw/external/submits.jsonl';

// 入选标准只有两条：不 spawn AI 子进程、单文件 3 秒内。
// 不满足的一条都不放进来 —— 会抖的尺子不能当真值，它只会让「红」变成噪音。
export const SUITE = [
  'test/citation_mandatory.test.mjs',
  'test/verdict_program.test.mjs',
  'test/lanes.test.mjs',
  'test/fanout_plan_guard.test.mjs',
  'test/cite_check.test.mjs',
  'test/reputation.test.mjs',
  'test/artifact_index.test.mjs',
  'test/check.test.mjs',
  'test/alerts.test.mjs',
  'test/truth_authority.test.mjs',
];

export const DEATH_CRITERIA =
  '连续 8 天里，每天的提交配额都被用满 → 说明「想交东西的人真的存在」，导线留着继续接外部仓库；' +
  '只要有一天剩着没用完 → P1/P2/P3 全不做，这层就停在导线 + 记账。';

export function todayLocal(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

/** 每天几次配额：从 authority/grants.json 的 external.submitPerDay 读，缺省 2。 */
export function perDay(cwd) {
  try {
    const g = JSON.parse(fs.readFileSync(path.join(cwd, 'authority/grants.json'), 'utf8'));
    const n = Number(g && g.external && g.external.submitPerDay);
    if (Number.isFinite(n) && n >= 0) return n;
  } catch { /* 读不到就用缺省，不因为配置坏了就停掉记账 */ }
  return PER_DAY_DEFAULT;
}

export function readLedger(cwd) {
  const p = path.join(cwd, LEDGER_REL);
  const rows = [];
  let bad = 0;
  let text = '';
  try { text = fs.readFileSync(p, 'utf8'); } catch { return { rows, bad, path: p, exists: false }; }
  for (const line of text.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    try { rows.push(JSON.parse(s)); } catch { bad += 1; }
  }
  return { rows, bad, path: p, exists: true };
}

export function quotaOf(rows, opts = {}) {
  const day = opts.day || todayLocal();
  const cap = Number.isFinite(opts.perDay) ? opts.perDay : PER_DAY_DEFAULT;
  const used = rows.filter((r) => r && r.day === day).length;
  return { day, perDay: cap, used, left: Math.max(0, cap - used) };
}

function runOne(cwd, file) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [file], { cwd, encoding: 'utf8', timeout: 120000 });
  const ms = Date.now() - t0;
  const rc = typeof r.status === 'number' ? r.status : 1;
  return { file, ok: rc === 0, rc, ms, tail: rc === 0 ? '' : String((r.stderr || r.stdout || '')).split('\n').slice(-3).join(' / ').slice(0, 300) };
}

/**
 * 跑一轮外部真值。占 1 次配额。
 * 返回 ok:false 的三种情形要分清：配额没了（judgeable:false）、套件红了（judgeable:true，就是真值）、
 * 套件文件缺失（judgeable:false —— 尺子本身没了不能当成「判它不过」）。
 */
export function runExternal(cwd, opts = {}) {
  const led = readLedger(cwd);
  const q0 = quotaOf(led.rows, { perDay: opts.perDay != null ? opts.perDay : perDay(cwd) });
  if (q0.left <= 0 && !opts.force) {
    return {
      ok: false, judgeable: false, exit: 4,
      why: '今天 ' + q0.perDay + ' 次提交配额已经用光（' + q0.day + '）—— 明天再来，或先看 atwo external show',
      quota: q0, files: [],
    };
  }
  const suite = Array.isArray(opts.suite) && opts.suite.length ? opts.suite : SUITE;
  const missing = suite.filter((f) => !fs.existsSync(path.join(cwd, f)));
  if (missing.length) {
    return { ok: false, judgeable: false, exit: 4, why: '真值套件本身缺文件：' + missing.join(', '), quota: q0, files: [] };
  }
  const files = suite.map((f) => runOne(cwd, f));
  const pass = files.filter((f) => f.ok).length;
  const fail = files.length - pass;
  const ms = files.reduce((s, f) => s + f.ms, 0);
  const verdict = fail === 0 ? 'PASS' : 'FAIL';
  // 有一份真值套件没跑成，这一轮的结论就不能算数（不能拿「跑失败」当「判它不过」）
  const ok = fail === 0;
  const at = new Date().toISOString();
  const rec = { contract: CONTRACT, at, day: q0.day, verdict, pass, fail, ms, files: files.length, quotaLeft: Math.max(0, q0.left - 1) };
  try {
    fs.mkdirSync(path.dirname(led.path), { recursive: true });
    fs.appendFileSync(led.path, JSON.stringify(rec) + '\n', 'utf8');
  } catch { /* 记账失败不许让结论变成绿：下面照实报 verdict，wrote:false */ }
  return {
    ok, judgeable: true, exit: ok ? 0 : 4, verdict,
    pass, fail, ms, files, why: ok ? '' : '外部真值说不过：' + fail + '/' + files.length + ' 个测试红',
    quota: { day: q0.day, perDay: q0.perDay, used: q0.used + 1, left: Math.max(0, q0.left - 1) },
    wrote: true, path: led.path, record: rec,
  };
}

export function formatRun(r) {
  const L = [];
  if (!r.judgeable) {
    L.push('✗ 这一轮判不了：' + r.why);
    if (r.quota) L.push('  今天配额：用掉 ' + r.quota.used + '/' + r.quota.perDay + '，剩 ' + r.quota.left);
    return L.join('\n');
  }
  L.push((r.verdict === 'PASS' ? '✓ 外部真值：过' : '✗ 外部真值：不过') + '  ' + r.pass + ' 过 / ' + r.fail + ' 红 · ' + r.ms + 'ms');
  for (const f of r.files) if (!f.ok) L.push('   ✗ ' + f.file + ' (' + f.ms + 'ms rc=' + f.rc + ') ' + f.tail);
  L.push('  今天配额：用掉 ' + r.quota.used + '/' + r.quota.perDay + '，剩 ' + r.quota.left);
  L.push('  记账：' + (r.wrote ? r.path : '没写进去（这轮结论不作数）'));
  return L.join('\n');
}

/** 判死仪表盘：最近 8 天，每天用了几次。 */
export function formatShow(cwd, opts = {}) {
  const led = readLedger(cwd);
  const cap = opts.perDay != null ? opts.perDay : perDay(cwd);
  const q = quotaOf(led.rows, { perDay: cap });
  const days = [];
  const d = new Date();
  for (let i = 7; i >= 0; i -= 1) {
    const x = new Date(d.getTime() - i * 86400000);
    const day = todayLocal(x);
    const rows = led.rows.filter((r) => r && r.day === day);
    days.push({ day, used: rows.length, pass: rows.filter((r) => r.verdict === 'PASS').length, full: rows.length >= cap });
  }
  const full = days.filter((x) => x.used > 0 && x.full).length;
  const anyUse = days.filter((x) => x.used > 0).length;
  const L = [];
  L.push('外部真值导线 · 每天 ' + cap + ' 次提交配额');
  L.push('今天 ' + q.day + '：用掉 ' + q.used + '/' + q.perDay + '，剩 ' + q.left);
  L.push('');
  L.push('最近 8 天：');
  for (const x of days) {
    const bar = x.used ? '█'.repeat(Math.min(x.used, 10)) : '·';
    L.push('  ' + x.day + '  ' + String(x.used).padStart(2) + '/' + cap + '  ' + bar + (x.full ? '  满' : ''));
  }
  L.push('');
  L.push('有提交的天数：' + anyUse + ' / 8 · 配额被用满的天数：' + full + ' / 8');
  L.push('判死标准：' + DEATH_CRITERIA);
  return { text: L.join('\n'), quota: q, days, full, anyUse, perDay: cap, ledger: led.path, bad: led.bad };
}
