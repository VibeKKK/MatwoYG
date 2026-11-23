// owta/lib/chronicle.mjs —— 书写历史，不是只留胜利者。
//
// 2026-11-19 用户定调：
//   「历史虽然是由胜利者书写的，但是历史本身不是，所有的成功和失败都值得被记住，
//     哪怕是平凡也应该如此 —— owta 不必再只输出一个胜利者，而是书写一段真正的历史，
//     胜利和失败，平凡与不凡。」
//
// 三层账，各记各的，不许互相代劳：
//   history.log / ledger   —— 世界内的账，胜者可以改（战利品）
//   swarm.log              —— 世界外的账，个体看不到、改不了（只记「内容变过」）
//   CHRONICLE.md           —— 史料。不是账，是把发生过的事编成能读的叙述。
//
// 之前 evolve 只留 bestEver 一份：赢的人留名，其余全丢。那是记分牌，不是历史。
// 这里补的是「失败者的名字 + 它走过的路 + 它为什么不通」—— 下一道题开工前最该先读的就是这一段。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const HISTORY_DIR = 'history';
export const CHRONICLE_FILE = 'CHRONICLE.md';

function sha(text) {
  return crypto.createHash('sha256').update(String(text == null ? '' : text), 'utf8').digest('hex').slice(0, 12);
}

/**
 * 把一份产物永久归档。判分目录（.arena/run-*）是临时工棚，会被下一轮踩平；
 * 这里才是储藏室 —— 每一代的每一份都留着，包括拿 0 分的。
 */
export function archiveArtifact(root, gen, id, text) {
  const rel = path.join('.arena', HISTORY_DIR, 'gen-' + gen, String(id).replace(/[^\w.-]/g, '_') + '.mjs');
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const body = String(text == null ? '' : text);
  fs.writeFileSync(abs, body, 'utf8');
  return { rel: rel.split(path.sep).join('/'), sha: sha(body), bytes: Buffer.byteLength(body, 'utf8') };
}

function pct(n) { return (Math.round(Number(n || 0) * 1000) / 10).toFixed(1) + '%'; }

function short(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

/**
 * 写编年史。数据全部来自 evolve 逐代攒下的 roster —— 这里只负责叙述，不重新判分。
 * 一条硬规矩：叙述里出现的每个分数、每个路线名、每条失败原因，都必须是当时真跑出来的字符串。
 * 编年史一旦开始美化，它就退化成宣传稿，下一道题读到的人会被它骗。
 */
export function writeChronicle(root, opts) {
  const o = opts || {};
  const demand = o.demand || {};
  const rounds = Array.isArray(o.rounds) ? o.rounds : [];
  const roster = Array.isArray(o.roster) ? o.roster : [];
  const bestEver = o.bestEver || {};
  const baseline = Number(demand.baseline);
  const last = rounds[rounds.length - 1] || {};
  const first = rounds[0] || {};
  const L = [];

  L.push('# 编年史 · ' + short(demand.task, 60));
  L.push('');
  L.push('> 这份文件由世界自动写出，不是谁总结的。每一条分数都是在隔离目录里真跑 judge 得到的，'
    + '每一条失败原因都是判分器当时的原话。没有人被省略 —— 拿 0 分的也在里面。');
  L.push('');
  L.push('## 判决');
  L.push('');
  const beat = Number(last.best) >= baseline;
  L.push('- 起点 **' + pct(first.best) + '** → 终点 **' + pct(last.best) + '**（需求线 ' + pct(baseline) + '）');
  L.push('- 结论：' + (beat ? '**达到需求**' : '**未达到需求** —— 这段历史只记到「还没走通」为止，不假装走通了'));
  L.push('- 全程最好的一份：第 ' + (bestEver.gen != null ? bestEver.gen : '?') + ' 代 **' + (bestEver.id || '?') + '** · ' + pct(bestEver.score));
  L.push('- 一共 ' + rounds.length + ' 代 · ' + roster.length + ' 份产物 · 全部归档在 `' + path.join('.arena', HISTORY_DIR).split(path.sep).join('/') + '/`');
  L.push('');

  L.push('## 世代总表');
  L.push('');
  L.push('| 代 | 最好 | 中位 | 最差 | 分化 | 过关（≥中位） | 备注 |');
  L.push('|---|---|---|---|---|---|---|');
  for (const r of rounds) {
    L.push('| ' + r.gen + ' | ' + pct(r.best) + ' | ' + pct(r.median) + ' | ' + pct(r.worst) + ' | '
      + (r.diverge == null ? '—' : r.diverge) + ' | ' + (r.survivors || []).join(' ') + ' | ' + (r.stopReason || '') + ' |');
  }
  L.push('');

  // 逐代纪事：一个人一行，包括没动的那份
  const byGen = new Map();
  for (const p of roster) {
    if (!byGen.has(p.gen)) byGen.set(p.gen, []);
    byGen.get(p.gen).push(p);
  }
  L.push('## 逐代纪事');
  L.push('');
  const gens = [...byGen.keys()].sort((x, y) => x - y);
  for (const g of gens) {
    const list = byGen.get(g).slice().sort((x, y) => (y.score || 0) - (x.score || 0));
    const top = list[0] || {};
    L.push('### 第 ' + g + ' 代' + (g === 0 ? '（起点：同一份种子，各凭性情分头走）' : ''));
    L.push('');
    for (const p of list) {
      const badge = p.score === top.score ? '· 本代最高' : '';
      const born = p.parent ? '（' + p.parent + ' 的子代' + (p.mutated === false ? '·**这次没改动**' : '') + '）' : '（始祖）';
      L.push('- **' + p.id + '** ' + born + ' · ' + pct(p.score) + ' · 招式「' + (p.route || '未记') + '」' + badge);
      if (p.why) L.push('  - 卡在：' + short(p.why, 200));
      if (p.archive) L.push('  - 存稿：`' + p.archive + '`（' + (p.bytes || 0) + ' 字节 · sha ' + (p.sha || '?') + '）');
    }
    L.push('');
  }

  // 死路：这是整份文件最值钱的一段 —— 下一道题开工前先读它
  // 只有真的变过、真跑过的才算「这条路走过」；致死突变（改坏了被拦）没试成任何新路，另算。
  const dead = roster.filter((p) => p.route && p.score != null && Number(p.score) < baseline && p.mutated !== false);
  const byRoute = new Map();
  for (const p of dead) {
    const k = p.route;
    const cur = byRoute.get(k) || { route: k, best: -1, count: 0, why: null, who: null, gen: null };
    cur.count += 1;
    if (Number(p.score) > cur.best) { cur.best = Number(p.score); cur.why = p.why; cur.who = p.id; cur.gen = p.gen; }
    byRoute.set(k, cur);
  }
  L.push('## 死路（这些路走过了，别再走）');
  L.push('');
  if (!byRoute.size) {
    L.push('（这一轮没有人走过死路 —— 第一代就够了，本身是个结论：这道题没有岔路。）');
  } else {
    for (const [, v] of byRoute) {
      L.push('- **「' + v.route + '」** 试了 ' + v.count + ' 次 · 最好只到 ' + pct(v.best) + '（' + v.who + ' · 第 ' + v.gen + ' 代）');
      if (v.why) L.push('  - 尽头是：' + short(v.why, 220));
    }
  }
  L.push('');

  // 不曾改变的人：变异被世界拒收的，是最容易被漏掉的一类「失败」
  const stuck = roster.filter((p) => p.mutated === false && p.gen > 0);
  L.push('## 没有改变的人（变异没装上）');
  L.push('');
  if (!stuck.length) L.push('（每一次变异都装上了。）');
  else {
    for (const p of stuck.slice(0, 40)) {
      L.push('- **' + p.id + '**（第 ' + p.gen + ' 代·' + (p.parent || '?') + ' 的子代）· ' + pct(p.score) + (p.blockedWhy ? ' —— **' + short(p.blockedWhy, 200) + '**' : (p.why ? ' —— 分数没动，卡在：' + short(p.why, 160) : '')));
    }
    if (stuck.length > 40) L.push('- …还有 ' + (stuck.length - 40) + ' 份同样没装上，全在 roster 里。');
  }
  L.push('');

  // 里程碑：历史要有事件感，否则一百代读起来是同一行
  L.push('## 里程碑');
  L.push('');
  const miles = [];
  const firstRise = rounds.find((r, i) => i > 0 && Number(r.best) > Number(rounds[i - 1].best));
  if (firstRise) miles.push('第 ' + firstRise.gen + ' 代第一次比上一代更强（' + pct(firstRise.best) + '）—— 在这之前的所有代都是白跑。');
  const hit = rounds.find((r) => Number(r.best) >= baseline);
  if (hit) miles.push('第 ' + hit.gen + ' 代第一次越过需求线（' + pct(hit.best) + '）。');
  const dip = rounds.find((r, i) => i > 0 && Number(r.best) < Number(rounds[i - 1].best));
  if (dip) miles.push('第 ' + dip.gen + ' 代反而退步（' + pct(dip.best) + '）—— 进化不是单调的，退步也是史料。');
  const zero = rounds.find((r) => Number(r.best) === 0);
  if (zero) miles.push('第 ' + zero.gen + ' 代全族 0 分：一份都没跑起来。');
  const lethal = roster.filter((p) => p.blockedWhy && /致死突变/.test(p.blockedWhy)).length;
  if (lethal) miles.push('一共 ' + lethal + ' 次变异被判为致死（改完语法就不通了），全部拦在进下一代之前 —— 若不拦，一次手滑就灭绝全族。');
  const revived = rounds.filter((r) => r.revived).map((r) => r.gen);
  if (revived.length) miles.push('第 ' + revived.join('、') + ' 代全族 0 分，世界从史料里请回了祖先 ' + rounds.filter((r) => r.revived).map((r) => r.revived).join('、') + ' 当父代。');
  if (!miles.length) miles.push('（没有值得单独标出的事件。）');
  for (const m of miles) L.push('- ' + m);
  L.push('');
  L.push('---');
  L.push('');
  L.push('_要复算这一段历史：`node owta/evolve.mjs --demand <同一个 demand> --gens ' + rounds.length + '` 再跑一遍。_');
  L.push('_两份分数不必相同 —— 历史不会重演，但每一步的存稿（`.arena/history/`）不会再变。_');

  // 一跑一档：这一次的全部内容单独存一份，永不覆盖任何一次。
  // 编年史第一版是「每次重写 CHRONICLE.md」—— 第二次跑就把第一次的历史抹了，那不是史书那是快照。
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const slug = String(demand.task || 'task').replace(/[^\w\u4e00-\u9fa5]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'task';
  const archiveDir = path.join(root, '.arena', HISTORY_DIR, 'runs');
  fs.mkdirSync(archiveDir, { recursive: true });
  const runFile = path.join(archiveDir, 'run-' + stamp + '-' + slug + '.md');
  fs.writeFileSync(runFile, L.join(String.fromCharCode(10)) + String.fromCharCode(10), 'utf8');

  // 总索引：只追加，不重写。任何一次跑都不许把前一次从历史里抹掉。
  const file = path.join(root, CHRONICLE_FILE);
  const head = [
    '# 世界编年史 · 总索引',
    '',
    '> 每一次进化都是独立的一份档案，谁也不能覆盖谁。这张表只追加，不排序，不删行。',
    '',
    '| 时间 | 题目 | 起点 → 终点 | 达到需求 | 代/份 | 档案 |',
    '|---|---|---|---|---|---|',
  ].join(String.fromCharCode(10));
  if (!fs.existsSync(file)) fs.writeFileSync(file, head + String.fromCharCode(10), 'utf8');
  const beatNow = Number(last.best) >= baseline;
  const row = '| ' + stamp + ' | ' + short(demand.task, 24) + ' | ' + pct(first.best) + ' → ' + pct(last.best)
    + ' | ' + (beatNow ? '是' : '否') + ' | ' + rounds.length + '/' + roster.length + ' | `'
    + path.relative(root, runFile).split(path.sep).join('/') + '` |';
  fs.appendFileSync(file, row + String.fromCharCode(10), 'utf8');
  return { file, runFile, lines: L.length, people: roster.length, gens: rounds.length, deadRoutes: byRoute.size };
}