// alerts：自动化的「喊人」出口（2026-11-28 建）。
//
// 为什么要有它：这套东西有五个计划任务在跑，但它们的失败几乎都只写进日志。
// 已踩过的实锤：CodeBuddy 凭据 2026-11-23 过期，直到 11-28 我翻 brief 才发现 ——
// 每天自动在跑，跑出来的是失败，而失败没人读 = 假自动。
//
// 口径（不许含糊）：
// 1) 只报「需要人动手」的，不报一切正常；
// 2) 每一条都必须带一句「现在跑哪条命令」；
// 3) 探测本身失败要报出来，不许静默通过（静默的报警等于没有报警）；
// 4) 只读：不写业务状态，只在 .atw/alerts.log 留痕（由外壳负责）。
//
// 5) 去重（2026-11-29 加，欠账 E3）：同一条警报 12 小时内只喊一次 ——
//    计划任务每 6 小时跑一次，不去重就是每天把同一句「3 条决定等你拍板」喊四遍，
//    喊到第四遍跟没报警是一个效果。升级（warn → error）不受窗口限制；--all 可强喊。
//    去重记录写 .atw/alerts-state.json（这是本脚本唯一的写盘，属于投递记录，不是业务状态）。
//
// 退出码：0 = 无事；9 = 有 error 级；8 = 只有 warn 级。
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const cwd = args.find((a) => !a.startsWith('--')) || process.cwd();
const asciiOnly = args.includes('--ascii');
const strip = (s) => {
  const t = String(s == null ? '' : s).replace(/[^\x20-\x7E]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > 80 ? t.slice(0, 80) : t;
};
const say = (s) => (asciiOnly ? strip(s) : String(s));
const readJsonl = (p) => {
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8').split(String.fromCharCode(10)).filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
};
const tailFile = (p, n) => {
  if (!fs.existsSync(p)) return '';
  const rows = fs.readFileSync(p, 'utf8').split(String.fromCharCode(10));
  return rows.slice(Math.max(0, rows.length - n)).join(String.fromCharCode(10));
};

// —— 1) 签到 ——
function checkSignin() {
  const rows = readJsonl(path.join(cwd, 'memory', 'signin.jsonl'));
  if (!rows.length) return { kind: 'signin', level: 'warn', title: '签到从没跑过', hint: 'node atwo.mjs signin' };
  const last = rows[rows.length - 1];
  const res = Array.isArray(last.results) ? last.results : [];
  const bad = res.filter((r) => r.state === 'FAIL' || r.state === 'BLOCKED' || r.state === 'NO_AUTH');
  const ageH = (Date.now() - Date.parse(String(last.at || 0))) / 3600e3;
  if (!res.length) return { kind: 'signin', level: 'warn', title: '签到快照读不出通道结果', hint: 'node atwo.mjs signin' };
  if (bad.length) {
    return {
      kind: 'signin', level: 'error',
      title: bad.length + '/' + res.length + ' 个通道签不了：' + bad.map((r) => r.provider).join('、'),
      hint: '重新登录后 node atwo.mjs signin',
      detail: bad.map((r) => r.provider + '=' + r.state),
    };
  }
  if (Number.isFinite(ageH) && ageH > 36) {
    return { kind: 'signin', level: 'warn', title: '签到已经 ' + Math.round(ageH) + ' 小时没跑了', hint: '检查计划任务 AtwoTick' };
  }
  return null;
}

// —— 2) 闸门 ——
// gate.log 是 append 的，一次运行以「可以提交了」或红项结尾；取最后 40 行判红。
function checkGate() {
  const p = path.join(cwd, '.atw', 'gate.log');
  const tail = tailFile(p, 40);
  if (!tail.trim()) return { kind: 'gate', level: 'warn', title: '闸门从没跑过', hint: 'node atwo.mjs gate --no-tests' };
  const red = tail.split(String.fromCharCode(10)).filter((l) => /✗/.test(l));
  const green = /可以提交了/.test(tail);
  if (red.length && !green) {
    return {
      kind: 'gate', level: 'error',
      title: '闸门是红的：' + red.length + ' 项没过',
      hint: 'node atwo.mjs gate --no-tests',
      detail: red.slice(-3).map((l) => l.replace(/\s+/g, ' ').trim()),
    };
  }
  return null;
}

// —— 3) 拍板积压 ——
function checkDecisions() {
  // 账本是 append-only 事件流（memory/openq.jsonl），不是「当前状态表」。
  // 同 id 只要出现过 answer/settle 事件就算结案 —— 直接看最后一条会把已答的算成没答。
  const rows = readJsonl(path.join(cwd, 'memory', 'openq.jsonl'));
  const asked = new Map();
  for (const r of rows) {
    if (!r || !r.id) continue;
    if (r.t === 'ask') { if (!asked.has(r.id)) asked.set(r.id, r); continue; }
    if (r.t === 'answer' || r.t === 'settle' || r.t === 'answered' || r.t === 'settled') asked.delete(r.id);
  }
  const open = [...asked.values()];
  if (!open.length) return null;
  const oldest = open.reduce((a, b) => (String(a.at || '') <= String(b.at || '') ? a : b), open[0]);
  const days = Math.floor((Date.now() - Date.parse(String(oldest.at || 0))) / 864e5);
  const overdue = open.filter((r) => (Date.now() - Date.parse(String(r.at || 0))) / 864e5 >= 1);
  if (!overdue.length) return null;
  return {
    kind: 'inbox', level: 'error',
    title: overdue.length + ' 条决定等你拍板（最早 ' + days + ' 天）',
    hint: 'node atwo.mjs inbox',
    detail: overdue.slice(0, 3).map((r) => r.id + ' ' + String(r.q || '').slice(0, 40)),
  };
}

const DEDUPE_HOURS = 12;
const allFlag = args.includes('--all');
const alerts = [];
for (const fn of [checkSignin, checkGate, checkDecisions]) {
  try {
    const a = fn();
    if (a) alerts.push(a);
  } catch (e) {
    alerts.push({ kind: String(fn.name || 'probe'), level: 'warn', title: '探测自己失败了：' + (e && e.message), hint: '看 .atw/alerts.log' });
  }
}

// 去重：同 kind + 同 hint 视为同一条警报（title 里的「几天」每天在变，不能当身份）
const statePath = path.join(cwd, '.atw', 'alerts-state.json');
let prevState = {};
try { prevState = JSON.parse(fs.readFileSync(statePath, 'utf8')) || {}; } catch { prevState = {}; }
const nowMs = Date.now();
const fresh = [];
const suppressed = [];
for (const a of alerts) {
  const key = String(a.kind) + '|' + String(a.hint || '');
  const before = prevState[key];
  const escalated = !!(before && a.level === 'error' && before.level !== 'error');
  const within = !!(before && Number.isFinite(before.at) && nowMs - before.at < DEDUPE_HOURS * 3600000);
  if (within && !escalated && !allFlag) {
    suppressed.push({ kind: a.kind, minutesAgo: Math.round((nowMs - before.at) / 60000) });
    continue;
  }
  fresh.push({ a, key });
}
if (fresh.length) {
  const next = { ...prevState };
  for (const f of fresh) next[f.key] = { at: nowMs, level: f.a.level };
  try {
    fs.mkdirSync(path.join(cwd, '.atw'), { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify(next, null, 2));
  } catch (e) {
    // 写不进去不影响喊人：宁可信箱里多喊一次，也不要因为记不下而去重成「永远不喊」
    fresh.push({ a: { kind: 'dedupe', level: 'warn', title: '去重记录写不进去：' + (e && e.message), hint: '看 .atw/alerts.log' }, key: 'dedupe|write-fail' });
  }
}
const errors = fresh.map((f) => f.a).filter((a) => a.level === 'error');
const warns = fresh.map((f) => f.a).filter((a) => a.level === 'warn');
const out = {
  ok: errors.length === 0 && warns.length === 0,
  errors: errors.length, warns: warns.length,
  suppressed: suppressed.length,
  suppressedDetail: suppressed,
  alerts: fresh.map((f) => ({ ...f.a, title: say(f.a.title), hint: say(f.a.hint), detail: (f.a.detail || []).map(say) })),
};
process.stdout.write(JSON.stringify(out) + String.fromCharCode(10));
process.exit(errors.length ? 9 : (warns.length ? 8 : 0));
