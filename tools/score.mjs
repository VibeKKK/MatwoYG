#!/usr/bin/env node
// tools/score.mjs —— 把「我觉得 62 分」换成「按 16 条能核的判据算出来的分」。
//
// 为什么要有它：我曾在 1 秒内报出一个 62 分，拆成「判卷侧 78 / 干活侧 51」。
// 那不是算出来的，是拍的。而 MG 的第一条原则就是「结论必须可复算」——
// 所以那个分数本身就是它自己最该判红的东西。
//
// 三条硬规矩：
//   1. 只有能被机械核对的东西才准进权重（file / grep / cmd / ledger / git-dirty-max 五种）。
//   2. 判不了的条目写在 rubric 的 manual 里，权重为 0，单独列出来 —— 不许拿印象分冒充总分。
//   3. 每次跑都追加一行到 score/history.jsonl，旧分不删：分数只能被重算，不能被改写。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const RUBRIC = path.join(ROOT, 'score/rubric.json');
const HISTORY = path.join(ROOT, 'score/history.jsonl');
const argv = process.argv.slice(2);
const JSON_MODE = argv.includes('--json');
const NO_WRITE = argv.includes('--no-write');

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function evalCheck(c, rubricVersion) {
  if (!c || !c.kind) return { ok: false, why: '判据没有 kind（rubric 写错了）' };
  if (c.kind === 'file') {
    const p = path.join(ROOT, c.path);
    return fs.existsSync(p) ? { ok: true, why: '文件在' } : { ok: false, why: '缺文件 ' + c.path };
  }
  if (c.kind === 'grep') {
    const p = path.join(ROOT, c.file);
    if (!fs.existsSync(p)) return { ok: false, why: '缺文件 ' + c.file };
    const s = fs.readFileSync(p, 'utf8');
    return s.includes(c.pattern) ? { ok: true, why: '命中 ' + c.pattern } : { ok: false, why: c.file + ' 里没有 ' + c.pattern };
  }
  if (c.kind === 'ledger') {
    const p = path.join(ROOT, c.path);
    if (!fs.existsSync(p)) return { ok: false, why: '账本是空的（' + c.path + ' 不存在）' };
    const n = fs.readFileSync(p, 'utf8').split(String.fromCharCode(10)).filter((x) => x.trim()).length;
    return n >= (c.min || 1) ? { ok: true, why: n + ' 条记录' } : { ok: false, why: '只有 ' + n + ' 条，至少要 ' + (c.min || 1) };
  }
  if (c.kind === 'ledger-ok') {
    // 「有记录」不等于「验过」—— 失败也记账。这条只数**成功**的那些。
    const p = path.join(ROOT, c.path);
    if (!fs.existsSync(p)) return { ok: false, why: '账本是空的（' + c.path + ' 不存在）' };
    const fld = c.field || 'ok';
    const rows = fs.readFileSync(p, 'utf8').split(String.fromCharCode(10)).filter((x) => x.trim())
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const good = rows.filter((r) => (c.eq !== undefined ? r[fld] === c.eq : r[fld] === true));
    return good.length >= (c.min || 1)
      ? { ok: true, why: good.length + ' 条成功记录（共 ' + rows.length + ' 条）' }
      : { ok: false, why: '有 ' + rows.length + ' 条记录但成功的只有 ' + good.length + ' 条' };
  }
  if (c.kind === 'grep-dir') {
    // 生效证据：不看源码里有没有这个函数，看产物里有没有它跑过的痕迹。
    const dir = path.join(ROOT, c.dir);
    if (!fs.existsSync(dir)) return { ok: false, why: '没有产物目录 ' + c.dir + '（说明这批活没跑过）' };
    const re = new RegExp(c.pattern);
    let hit = 0;
    const walk = (d, depth) => {
      if (depth > 3) return;
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) { walk(p, depth + 1); continue; }
        if (!/\.(md|json|txt|log)$/.test(e.name)) continue;
        try { if (re.test(fs.readFileSync(p, 'utf8'))) hit += 1; } catch { /* 读不动就跳过，不因为一个文件算它过 */ }
      }
    };
    walk(dir, 0);
    return hit >= (c.min || 1) ? { ok: true, why: hit + ' 份产物里有这个痕迹' } : { ok: false, why: '产物里没找到 ' + c.pattern + '（机制在，但从没真跑过）' };
  }
  if (c.kind === 'quota-full') {
    // 「配额被用满过」必须从账本算，不能看命令退出码 —— 退出码 0 只证明它跑起来了。
    const led = path.join(ROOT, c.path);
    if (!fs.existsSync(led)) return { ok: false, why: '还没有提交账本' };
    let cap = c.perDay || 2;
    try {
      const g = JSON.parse(fs.readFileSync(path.join(ROOT, 'authority/grants.json'), 'utf8'));
      if (g && g.external && Number(g.external.submitPerDay) >= 0) cap = Number(g.external.submitPerDay);
    } catch { /* 配置读不到就用 rubric 给的缺省 */ }
    const byDay = {};
    for (const line of fs.readFileSync(led, 'utf8').split(String.fromCharCode(10))) {
      const s = line.trim();
      if (!s) continue;
      try { const r = JSON.parse(s); byDay[r.day] = (byDay[r.day] || 0) + 1; } catch { /* 坏行跳过 */ }
    }
    const fullDays = Object.entries(byDay).filter(([, n]) => n >= cap).map(([d]) => d);
    return fullDays.length ? { ok: true, why: fullDays.length + ' 天被用满（' + fullDays.join(', ') + '，每天 ' + cap + ' 次）' } : { ok: false, why: '没有一天用满过每天 ' + cap + ' 次的配额' };
  }
  if (c.kind === 'tail-has') {
    const p = path.join(ROOT, c.path);
    if (!fs.existsSync(p)) return { ok: false, why: '没有日志 ' + c.path };
    const lines = fs.readFileSync(p, 'utf8').split(String.fromCharCode(10)).slice(-(c.lines || 30));
    return lines.some((l) => l.includes(c.pattern)) ? { ok: true, why: '最近日志里有「' + c.pattern + '」' } : { ok: false, why: '最近日志里没有「' + c.pattern + '」' };
  }
  if (c.kind === 'git-dirty-max') {
    const r = spawnSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' });
    if (r.status !== 0) return { ok: false, why: 'git 不可用' };
    const n = String(r.stdout || '').split(String.fromCharCode(10)).filter(Boolean).length;
    return n <= c.max ? { ok: true, why: n + ' 项未提交（上限 ' + c.max + '）' } : { ok: false, why: n + ' 项未提交，超过上限 ' + c.max };
  }
  if (c.kind === 'cmd') {
    const r = spawnSync(process.execPath ? process.execPath : 'node', [].concat(c.cmd.split(' ').slice(1)), { cwd: ROOT, encoding: 'utf8', timeout: c.timeoutMs || 180000 });
    const rc = typeof r.status === 'number' ? r.status : 1;
    if (c.expectExit != null && rc !== c.expectExit) return { ok: false, why: '退出码 ' + rc + '（期望 ' + c.expectExit + '）' + String(r.stderr || '').slice(-120) };
    if (c.expectStdout && !String(r.stdout || '').includes(c.expectStdout)) return { ok: false, why: '输出里没有「' + c.expectStdout + '」' };
    return { ok: true, why: '退出码 ' + rc };
  }
  return { ok: false, why: '不认识的 kind：' + c.kind };
}

export function scoreAll(opts = {}) {
  const rub = opts.rubric || readJson(RUBRIC);
  const items = rub.items || [];
  const rows = items.map((it) => {
    const r = opts.evalCheck ? opts.evalCheck(it.check) : evalCheck(it.check, rub.version);
    return { id: it.id, group: it.group || '未分组', claim: it.claim, weight: Number(it.weight) || 0, ok: !!r.ok, why: r.why };
  });
  const totalW = rows.reduce((s, r) => s + r.weight, 0);
  const gotW = rows.reduce((s, r) => s + (r.ok ? r.weight : 0), 0);
  const total = totalW > 0 ? Math.round((gotW / totalW) * 1000) / 10 : 0;
  const groups = {};
  for (const r of rows) {
    const g = groups[r.group] || (groups[r.group] = { group: r.group, weight: 0, got: 0, items: 0, ok: 0 });
    g.weight += r.weight;
    g.got += r.ok ? r.weight : 0;
    g.items += 1;
    if (r.ok) g.ok += 1;
  }
  const groupList = Object.values(groups).map((g) => ({ ...g, score: g.weight > 0 ? Math.round((g.got / g.weight) * 1000) / 10 : 0 }));
  return {
    contract: rub.contract,
    rubricVersion: rub.version,
    at: new Date().toISOString(),
    total,
    weighted: { got: gotW, total: totalW },
    items: rows,
    groups: groupList,
    manual: (rub.manual || []).map((m) => ({ id: m.id, claim: m.claim, why: m.why, weight: 0 })),
    failed: rows.filter((r) => !r.ok).map((r) => r.id + ' ' + r.claim + ' —— ' + r.why),
  };
}

function format(r) {
  const L = [];
  L.push('MG 自评分 · 按 ' + r.items.length + ' 条能核的判据算 · 规矩 ' + r.rubricVersion + ' 版');
  L.push('总分 ' + r.total + ' / 100（权重 ' + r.weighted.got + ' / ' + r.weighted.total + '）');
  L.push('');
  for (const g of r.groups) {
    L.push(g.group + '  ' + g.score + ' 分（' + g.ok + '/' + g.items + ' 条过）');
    for (const it of r.items.filter((x) => x.group === g.group)) {
      L.push('  ' + (it.ok ? '✓' : '✗') + ' ' + it.id + ' ' + it.claim + '  ·  ' + it.why);
    }
    L.push('');
  }
  if (r.failed.length) {
    L.push('没过的 ' + r.failed.length + ' 条就是下一步的活：');
    for (const f of r.failed) L.push('  · ' + f);
    L.push('');
  }
  L.push('不计分的（判不了，不许冒充总分）：');
  for (const m of r.manual) L.push('  · ' + m.claim + ' —— ' + m.why);
  return L.join(String.fromCharCode(10));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const r = scoreAll();
  if (!NO_WRITE) {
    fs.mkdirSync(path.dirname(HISTORY), { recursive: true });
    fs.appendFileSync(HISTORY, JSON.stringify({ at: r.at, rubricVersion: r.rubricVersion, total: r.total, groups: r.groups.map((g) => [g.group, g.score]), failed: r.failed.length }) + String.fromCharCode(10), 'utf8');
  }
  if (JSON_MODE) process.stdout.write(JSON.stringify(r, null, 2) + String.fromCharCode(10));
  else process.stdout.write(format(r) + String.fromCharCode(10));
  process.exitCode = r.failed.length ? 4 : 0;
}
