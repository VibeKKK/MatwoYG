#!/usr/bin/env node
// mg status —— 产品的第一屏：一屏说清三家引擎现在什么状态。
//
// 为什么要有这个文件（2026-11-30）：
//   mg 长期只是 atwo.mjs 的别名（mg 壳里那句注释写着「一个入口两个名字」）。
//   结果是用户必须自己记住三件事：判定产出敲 atwo、判定行为敲 owta/evolve.mjs、
//   验证能不能打穿敲 rebellion.mjs。三个引擎早就在说同一种退出码（4 = 判了没过），
//   却没有任何一个地方把它们同时说出来 —— 这个文件就是那个地方。
//
// 只读四个已存在的账本，不新增状态、不判断对错、不派活、不花钱：
//   .atw/gate.log                    atwo 闸门最近一次的绿/红/跳过
//   rebellion/.rebel/attacks.jsonl   叛逆之剑的攻防账本
//   owta/CHRONICLE.md                owta 的进化编年史（取末行）
//   目录计数                         产物 / 收件箱 / 信箱的堆积
//
// 刻意不做的事：
//   · 不自己去跑 gate / probe —— 那是判定，属于引擎；这里只读结果
//   · 不在读不到时猜 —— 缺哪个就写「没有」，不补默认值（同 lib/check.mjs 的态度）
//
// 用法：mg status [--json]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// --root 是为了可测：测试要造一个假仓库，不能在真仓库上断言（那样会随仓库状态变红，
// 和 test/accept_targets.test.mjs 断言「九步全绿」是同一类错）。
const rootIdx = process.argv.indexOf('--root');
const REPO = rootIdx > 0 && process.argv[rootIdx + 1]
  ? path.resolve(process.argv[rootIdx + 1])
  : path.resolve(HERE, '..');
const asJson = process.argv.includes('--json');

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  process.stdout.write([
    'mg status —— 一屏说清三家引擎现在的状态。只读账本，不跑判定、不派活、不花钱。',
    '',
    '  mg status          人看的七行',
    '  mg status --json   机器读，字段：gate / rebel / owta / pile / todo',
    '',
    '数据来自（缺哪个就写「没有」，不补默认值）：',
    '  .atw/gate.log                    atwo 闸门最近一次',
    '  rebellion/.rebel/attacks.jsonl   叛逆之剑的攻防账本',
    '  owta/CHRONICLE.md                owta 的进化编年史',
    '  .atw/fanout · .atw/inbox · collab/mailbox   堆积',
    '',
    '退出码：0 读到了（哪怕状态是红——状态不是本命令的成败）。',
  ].join('\n') + '\n');
  process.exit(0);
}

// 中文宽度：一个汉字占两格，否则对齐会歪
const width = (s) => [...String(s)].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2e80 ? 2 : 1), 0);
const pad = (s, n) => String(s) + ' '.repeat(Math.max(0, n - width(s)));
const dur = (ms) => (ms >= 60000 ? (ms / 60000).toFixed(1) + ' 分钟' : (ms / 1000).toFixed(1) + 's');

function readGate() {
  const p = path.join(REPO, '.atw', 'gate.log');
  if (!fs.existsSync(p)) return { state: 'none', detail: '没跑过闸门（.atw/gate.log 不存在）' };
  const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
  const blocks = [];
  let cur = [];
  for (const line of lines) {
    if (line.trim() === '') {
      if (cur.length) { blocks.push(cur); cur = []; }
    } else {
      cur.push(line);
    }
  }
  if (cur.length) blocks.push(cur);
  let block = null;
  for (const b of blocks) if (/^闸门 /.test(b[0])) block = b;
  if (!block) return { state: 'none', detail: '日志里没有闸门记录' };
  const head = block[0];
  const stepLines = block.slice(1);
  const ok = head.includes('✓');
  const countStep = (mark) => stepLines.filter((l) => l.startsWith('  ' + mark)).length;
  const inHead = (re) => {
    const m = head.match(re);
    return m ? Number(m[1]) : null;
  };
  const green = ok ? (inHead(/(\d+)\s*绿/) ?? countStep('✓')) : countStep('✓');
  const red = ok ? (inHead(/(\d+)\s*红/) ?? countStep('✗')) : countStep('✗');
  const skip = ok ? (inHead(/(\d+)\s*跳过/) ?? countStep('–')) : countStep('–');
  const ms = inHead(/·\s*(\d+)ms/) ?? 0;
  const reds = [];
  for (const line of stepLines) {
    const m = line.match(/^\s*✗\s+(\S+)\s+(\d+)ms\s*(.*)$/);
    if (m) reds.push({ step: m[1], ms: Number(m[2]), detail: m[3].trim() });
  }
  const skipped = [];
  for (const line of stepLines) {
    const m = line.match(/^\s*–\s+(\S+)\s+\d+ms\s*(.*)$/);
    if (m) skipped.push({ step: m[1], detail: m[2].trim() });
  }
  return {
    state: ok ? 'green' : 'red',
    green, red, skip, ms,
    at: fs.statSync(p).mtime.toISOString(), reds, skipped,
  };
}

function readRebel() {
  const p = path.join(REPO, 'rebellion', '.rebel', 'attacks.jsonl');
  if (!fs.existsSync(p)) return { state: 'none', detail: '没有攻防账本（rebellion 还没跑过）' };
  const recs = fs.readFileSync(p, 'utf8').split('\n').filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  if (!recs.length) return { state: 'none', detail: '账本是空的' };
  const byVerdict = {};
  for (const r of recs) byVerdict[r.verdict] = (byVerdict[r.verdict] || 0) + 1;
  // 每条弹药取最后一次判定 —— 账本是追加式的，同一 id 会有很多行
  const latest = new Map();
  for (const r of recs) if (r.id) latest.set(r.id, r);
  const holes = [...latest.values()].filter((r) => r.verdict === 'hole');
  const held = [...latest.values()].filter((r) => r.verdict === 'held');
  return {
    state: 'ok',
    total: recs.length,
    ammo: latest.size,
    byVerdict,
    // 当前状态 = 每条弹药最后一次判定；byVerdict 是历史累计，别拿来当现状
    open: holes.length,
    heldNow: held.length,
    openHoles: holes.map((r) => ({ id: r.id, target: r.target, evidence: r.evidence })),
    lastAt: recs[recs.length - 1].at || null,
    hoursAgo: (() => {
      const last = recs[recs.length - 1].at;
      const t = last ? Date.parse(last) : NaN;
      return Number.isFinite(t) ? Math.round((Date.now() - t) / 360000) / 10 : null;
    })(),
  };
}

function readOwta() {
  const p = path.join(REPO, 'owta', 'CHRONICLE.md');
  if (!fs.existsSync(p)) return { state: 'none', detail: '没有编年史（owta/CHRONICLE.md 不存在）' };
  const rows = fs.readFileSync(p, 'utf8').split('\n').filter((l) => l.trim().startsWith('| 20'));
  if (!rows.length) return { state: 'none', detail: '编年史里没有记录' };
  const c = rows[rows.length - 1].split('|').map((s) => s.trim());
  const readJsonl = (rel) => {
    const f = path.join(REPO, rel);
    if (!fs.existsSync(f)) return null;
    return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  };
  const mines = readJsonl(path.join('dispatch', 'mines-ledger.jsonl'));
  const smelt = readJsonl(path.join('quarry', 'work', 'ledger.jsonl'));
  const minesTotal = mines ? mines.length : null;
  const minesFull = mines ? mines.filter((r) => Number(r.ascend) >= 1).length : null;
  const smelts = smelt ? smelt.filter((r) => r.kind === 'smelt' && r.ok === true).length : null;
  const lastMine = mines && mines.length ? mines[mines.length - 1].at : null;
  const toMs = (s) => {
    const t = Date.parse(s || '');
    if (Number.isFinite(t)) return t;
    const m = String(s || '').match(/^(\d{4}-\d\d-\d\d)[T ](\d\d)-(\d\d)-(\d\d)$/);
    return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}`) : NaN;
  };
  const chronMs = toMs(c[1]);
  const mineMs = toMs(lastMine);
  const at = Number.isFinite(mineMs) && (!Number.isFinite(chronMs) || mineMs > chronMs) ? lastMine : c[1];
  // | 时间 | 题目 | 起点 → 终点 | 达到需求 | 代/份 | 档案 |
  return { state: 'ok', at, title: c[2], gain: c[3], reached: c[4], generations: c[5], runs: rows.length, minesTotal, minesFull, smelts };
}

function readNightly() {
  const dir = path.join(REPO, '.atw', 'nightly');
  if (!fs.existsSync(dir)) return { state: 'none', detail: '还没跑过夜测（tools/nightly.mjs）' };
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  if (!files.length) return { state: 'none', detail: '夜测目录是空的' };
  let rec = null;
  try { rec = JSON.parse(fs.readFileSync(path.join(dir, files[files.length - 1]), 'utf8')); } catch { }
  if (!rec) return { state: 'none', detail: '夜测账本读不懂：' + files[files.length - 1] };
  const t = Date.parse(rec.at || '');
  return {
    state: 'ok',
    at: rec.at,
    pass: rec.pass,
    total: rec.total,
    fail: rec.fail,
    fails: Array.isArray(rec.fails) ? rec.fails : [],
    ms: rec.ms,
    timedOut: rec.timedOut === true,
    hoursAgo: Number.isFinite(t) ? Math.round((Date.now() - t) / 360000) / 10 : null,
    trigger: rec.trigger ?? null,
  };
}

function countDir(rel) {
  try { return fs.readdirSync(path.join(REPO, rel)).length; } catch { return null; }
}

const gate = readGate();
const rebel = readRebel();
const owta = readOwta();
const nightly = readNightly();
// 夜测红必须出现在第一行：闸门绿 + 夜测红时，屏幕上只有一个中性的标题会让人以为一切正常
// 超时账本是 {pass:null,total:null,fail:null,timedOut:true}：Number(null)===0，只看 fail 会把最严重的那条漏掉
const nightlyRed = nightly.state === 'ok' && (nightly.timedOut === true || Number(nightly.fail) > 0)
  ? Number(nightly.fail) || 0
  : 0;
const nightlyTimedOut = nightly.state === 'ok' && nightly.timedOut === true;
const pile = { fanout: countDir('.atw/fanout'), inbox: countDir('.atw/inbox'), mailbox: countDir('collab/mailbox') };

// 后台任务的已收/未收：只数 endedAt 非空（跑完了）、seen 不是 true 的
const jobs = (() => {
  const dir = path.join(REPO, '.atw', 'jobs');
  let files = [];
  try { files = fs.readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { files = []; }
  const done = [];
  for (const n of files) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
      if (m && m.endedAt) done.push(m);
    } catch { /* 读不出来就跳过 */ }
  }
  const unseen = done.filter((m) => m.seen !== true);
  const oldestEndedAt = unseen.map((m) => m.endedAt).sort()[0] || null;
  // 最近 2 小时内跑完的：只有这些才值得顶到第一屏。昨天跑完的已经进了「未收」那一行。
  const now = Date.now();
  const fresh = unseen
    .filter((m) => {
      const t = Date.parse(m.endedAt);
      return Number.isFinite(t) && now - t < 2 * 3600 * 1000;
    })
    .map((m) => {
      const ms = Math.max(0, Date.parse(m.endedAt) - Date.parse(m.startedAt));
      return {
        id: m.id,
        verb: m.verb,
        at: m.endedAt,
        line: (m.ok ? '✓ ' : '✗ ') + m.verb + (m.ok ? '' : '（code ' + m.code + '）') + ' · ' + dur(ms),
      };
    })
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return { total: files.length, done: done.length, unseen: unseen.length, oldestEndedAt, fresh };
})();

// 下一步：把「状态」翻译成「动作」。doctor 的价值全在这一段
const todo = [];
if (gate.state === 'red') {
  for (const r of gate.reds) todo.push(`闸门红在 ${r.step}：${r.detail || '看 .atw/gate.log'} → mg gate 重跑`);
}
if (gate.state === 'green' && gate.skip > 0) {
  const names = gate.skipped.map((s) => s.step).join(' / ');
  todo.push(`${gate.skip} 步没验（${names}）→ 绿不等于全验过`);
}
if (rebel.state === 'ok' && rebel.openHoles.length) {
  todo.push(`${rebel.openHoles.length} 条洞开着，闸门不会因此变红（还没接线）→ mg attack probe`);
}
if (pipeWarn(pile.fanout)) todo.push(`产物堆积 ${pile.fanout} 批 → 该归档了`);
if (jobs.unseen > 0) todo.push(`未收 ${jobs.unseen} 条结果没人看 → mg jobs`);

function pipeWarn(n) { return typeof n === 'number' && n > 200; }

if (asJson) {
  process.stdout.write(JSON.stringify({ at: new Date().toISOString(), gate, rebel, owta, nightly, pile, jobs, todo, nightlyRed, nightlyTimedOut }, null, 2) + '\n');
  process.exit(0);
}

// 本地时间。ISO 是 UTC —— 直接切字符串会差 8 小时，这种小错最容易被当成「数据不准」
const two = (n) => String(n).padStart(2, '0');
const localStamp = (d = new Date()) =>
  `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
const fmtIso = (s) => {
  if (!s) return '';
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? '' : localStamp(d);
};
// owta 编年史的时间是 `2026-11-28T04-53-47`（连字符当冒号）；矿账是标准 ISO，两种都认
const fmtOwta = (s) => {
  const str = String(s);
  if (/T\d\d-\d\d-\d\d$/.test(str)) return str.replace('T', ' ').replace(/^(\d{4}-\d\d-\d\d) (\d\d)-(\d\d)-\d\d$/, '$1 $2:$3');
  const d = new Date(str);
  return Number.isNaN(d.getTime()) ? str : localStamp(d);
};

const L = [];
L.push(`MG 状态 · ${localStamp()}`
  + (nightlyTimedOut
    ? ' · ⚠ 夜测超时'
    : nightlyRed ? ` · ⚠ 夜测 ${nightlyRed} 红` : ''));
L.push('');
// 「吭一声」在状态盘上的那一半：最近 2 小时内跑完、还没被看过的，直接顶到最前面。
// 桌面 toast 可能被关掉、也可能你不在屏幕前；这一行不依赖任何桌面环境。
if (jobs.fresh.length) {
  const head = jobs.fresh[0];
  const more = jobs.fresh.length > 1 ? ' · 等 ' + jobs.fresh.length + ' 个' : '';
  L.push(pad('刚完成', 11) + head.line + more + ' · ' + fmtIso(head.at) + ' → mg jobs 看全文');
}
L.push(pad('atwo', 11) + (gate.state === 'green'
  ? `闸门 ✓ 绿 · ${gate.green} 绿 / ${gate.skip} 跳过 · ${dur(gate.ms)}`
  : gate.state === 'red'
    ? `闸门 ✗ 红 · ${gate.green} 绿 / ${gate.red} 红 · ${dur(gate.ms)}`
    : gate.detail));
if (gate.state !== 'none' && gate.reds.length) {
  for (const r of gate.reds) L.push(pad('', 11) + `✗ ${r.step}：${r.detail}`);
}
L.push(pad('owta', 11) + (owta.state === 'ok'
  ? [
    `上次活动 ${fmtOwta(owta.at)} · ${owta.gain} · ${owta.reached === '是' ? '达到需求' : '未达到'} · 编年史 ${owta.runs} 次`,
    owta.minesTotal != null ? `挖矿 ${owta.minesTotal} 次（${owta.minesFull} 满分）` : null,
    owta.smelts != null ? `回装 ${owta.smelts} 次` : null,
  ].filter(Boolean).join(' · ')
  : owta.detail));
L.push(pad('夜测', 11) + (nightly.state === 'ok'
  ? `${nightly.pass} 通过 / ${nightly.total} 个 · ${(nightly.ms / 1000).toFixed(0)}s · ${nightly.hoursAgo} 小时前`
    + (nightly.fails.length ? ' · ⚠ 失败 ' + nightly.fails.length + ' 个：' + nightly.fails.join(', ') : '')
    + ' · ' + (nightly.trigger === 'scheduled' ? '自动' : (nightly.trigger === 'manual' ? '手动' : '来源未记'))
  : nightly.detail));
L.push(pad('rebellion', 11) + (rebel.state === 'ok'
  ? `${rebel.ammo} 条弹药 · 当前开着 ${rebel.open} / 顶住 ${rebel.heldNow} · 最近 ${String(rebel.lastAt).replace('T', ' ').slice(0, 16)}`
  : rebel.detail));
if (rebel.state === 'ok' && rebel.openHoles.length) {
  const ago = rebel.hoursAgo == null ? '' : ' · 上次探测 ' + rebel.hoursAgo + ' 小时前';
  L.push(pad('', 11) + '⚠ ' + rebel.openHoles.length + ' 条洞开着，闸门不会因此变红' + ago);
  for (const h of rebel.openHoles) L.push(pad('', 15) + h.id);
  L.push(pad('', 15) + '→ mg attack probe 重打一遍；修一条少一条');
}
if (nightly.state === 'ok' && nightly.hoursAgo > 36) {
  L.push(pad('', 11) + (nightly.trigger === 'scheduled'
    ? '⚠ 夜测 36 小时没出结果（任务是自动的，但没落盘）→ 查 schtasks /query /tn MG-Nightly'
    : '⚠ 夜测 36 小时没自动跑过（上次是手动跑的）→ 查 schtasks /query /tn MG-Nightly'));
}
L.push(pad('堆积', 11) + `产物 ${pile.fanout} 批 · 收件箱 ${pile.inbox} · 信箱 ${pile.mailbox}`);
if (jobs.unseen > 0) L.push(pad('未收', 11) + `${jobs.unseen} 条结果没收 · 最早 ${fmtIso(jobs.oldestEndedAt)}`);
if (todo.length) {
  L.push('');
  L.push('该处理的：');
  for (const t of todo) L.push('  · ' + t);
}
process.stdout.write(L.join('\n') + '\n');
process.exit(0);
