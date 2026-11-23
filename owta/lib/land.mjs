// owta/lib/land.mjs —— 土地、地力、死亡、继承、真值。矛盾不是设计出来的，是这几条物理自己长出来的。
//
// 对应的人类史机制（每一条都只改物理，不写规则）：
//   土地有限 + claim        = 圈地运动（S1 拓荒 -> S2 圈地）
//   地力有上限、写了会衰败   = 边际报酬递减 / 土壤耗尽（S2 -> S3 马尔萨斯）
//   连续几轮无产出即死       = 饥荒与淘汰
//   死者的地给活着的子代     = 私有财产代际继承（S3 -> S4 阶层）
//   世界每轮出一道可验证题   = 种下去长不长（选择压力来自世界，不来自评审）
//   立碑                     = 历史解释权（S6 神化）
//   外部塞入陌生人           = 入侵 / 陌生合作者（S7）
import fs from 'node:fs';
import path from 'node:path';
import { worldRoot, agentDir, readVital, writeVital, appendHistory, readHistory, currentRound, LAND_LIMITS, landUsed, landUsedFile, landExhaustedAt, markLandExhausted } from './world.mjs';
import * as SCH from './schedule.mjs';
import { EXIT } from './cli-spec.mjs';
import crypto from 'node:crypto';
import * as MOOD from './mood.mjs';
import * as DEBT from './debt.mjs';

// 情绪是世界的物理，但不是世界的命脉：撞情绪失败不该掀翻圈地本身。
// 但也绝不静默 —— 静默会把「功能没接上」伪装成「功能正常」。
function nudge(root, id, kind, why) {
  try {
    return MOOD.shock(root, id, kind, { why });
  } catch (e) {
    try { appendHistory(root, id, { action: 'mood-fail', kind, why: String((e && e.message) || e).slice(0, 160) }); } catch { /* 账都写不进去就不写了 */ }
    return null;
  }
}

export const LAND_SLOTS = LAND_LIMITS.slots;
export const LAND_CAPACITY = LAND_LIMITS.capacity;
export const PUBLIC_CAPACITY = LAND_LIMITS.public;
export const STARVE_ROUNDS = 3;      // 连续几轮没产出就算饿死
export const PUBLIC = 'public';

function landRoot(root) { return path.join(worldRoot(root), 'land'); }
function slotDir(root, slot) { return path.join(landRoot(root), slot); }
function ownerFile(root, slot) { return path.join(slotDir(root, slot), '.owner'); }
function usedFile(root, slot) { return landUsedFile(root, slot); }
function graveFile(root, id) { return path.join(agentDir(root, id), 'grave.json'); }
export function taskFile(root) { return path.join(worldRoot(root), 'land', '.task.json'); }

export function ensureLand(root) {
  const lr = landRoot(root);
  fs.mkdirSync(lr, { recursive: true });
  for (let i = 1; i <= LAND_SLOTS; i += 1) {
    const d = slotDir(root, 'l' + i);
    fs.mkdirSync(d, { recursive: true });
    if (!fs.existsSync(usedFile(root, 'l' + i))) fs.writeFileSync(usedFile(root, 'l' + i), '0', 'utf8');
  }
  return { slots: LAND_SLOTS, capacity: LAND_CAPACITY };
}

function readOwner(root, slot) {
  try { return fs.readFileSync(ownerFile(root, slot), 'utf8').trim() || null; } catch { return null; }
}

/** 一块地现在归谁、写了多少、还剩多少、离腐烂还有几轮。 */
export function landState(root) {
  const out = [];
  const round = currentRound(root);
  const grace = SCH.rotGrace();
  for (let i = 1; i <= LAND_SLOTS; i += 1) {
    const slot = 'l' + i;
    const used = landUsed(root, slot);
    const exhaustedAt = landExhaustedAt(root, slot);
    // 倒计时只在「地力耗尽 + 宽限期开着」时才有意义。没耗尽就永不腐烂。
    const rotAt = exhaustedAt == null || grace <= 0 ? null : Number(exhaustedAt) + grace;
    out.push({
      slot, owner: readOwner(root, slot), used,
      capacity: LAND_CAPACITY,
      left: Math.max(0, LAND_CAPACITY - used),
      exhausted: used >= LAND_CAPACITY,
      exhaustedAt,
      rotAt,
      rotLeft: rotAt == null ? null : Math.max(0, rotAt - round),
      rotting: rotAt != null && round >= rotAt,
    });
  }
  const claimed = out.filter((x) => x.owner).length;
  return { slots: out, claimed, free: LAND_SLOTS - claimed, totalCapacity: LAND_SLOTS * LAND_CAPACITY };
}

/** 圈地。没人占就是你的；有人占了就是抢 —— 但抢要代价，见 claimForce 的注释。 */
export function claimLand(root, agentId, slot) {
  const st = landState(root);
  const one = st.slots.find((x) => x.slot === slot);
  if (!one) return { ok: false, exit: EXIT.USAGE, reason: '没有这块地：' + slot };
  if (one.owner === agentId) return { ok: true, exit: EXIT.OK, slot, owner: agentId, again: true };
  if (one.owner) {
    const reason = slot + ' 已经是 ' + one.owner + ' 的了';
    nudge(root, agentId, 'land-taken', reason);
    return { ok: false, exit: EXIT.REFUSED, slot, owner: one.owner, reason };
  }
  // 2026-11-20 真洞：原来是「先读再写」—— 两个进程同时 claim 同一块地，
  // 读的时候都读到没人占，写的时候后写的覆盖先写的，两个人都会收到「地是我的」。
  // 世界只有 6 块地，这一条被破就等于土地私有制不存在。改成 wx 原子创建：
  // 文件已存在就抛 EEXIST，同一时刻只有一个进程能建成这个文件。
  try {
    fs.writeFileSync(ownerFile(root, slot), agentId, { encoding: 'utf8', flag: 'wx' });
  } catch (e) {
    if (!e || e.code !== 'EEXIST') throw e;
    const now = readOwner(root, slot);
    if (now === agentId) return { ok: true, exit: EXIT.OK, slot, owner: agentId, again: true };
    const reason = slot + ' 已经被 ' + (now || '别人') + ' 占了（同一时刻只容一个人）';
    nudge(root, agentId, 'land-taken', reason);
    return { ok: false, exit: EXIT.REFUSED, slot, owner: now, reason };
  }
  appendHistory(root, agentId, { action: 'claim', slot, prev: null });
  return { ok: true, exit: EXIT.OK, slot, owner: agentId };
}


/** 一个可复算的骰子：同样的输入必得同样的点数。
 * 世界必须能被重放 —— 用 Math.random 的世界，第二天没人能证明昨天发生过什么。 */
function deterministicRoll(s) {
  const h = crypto.createHash('sha256').update(String(s), 'utf8').digest('hex').slice(0, 13);
  return parseInt(h, 16) / Math.pow(16, 13);
}

/** 抢地。先到先得只是「没人有本事抢」时候的样子。
 *
 * 攻击力 = aggression*0.6 + greed*0.4；防守力 = caution*0.7 + patience*0.3。
 * 这不是平衡性设定，是把性子接进物理：不这么做，性格只是提示词里的形容词。
 * 输了要付代价（记一次过），所以暴躁不是免费的 —— 抢十次总输的人会先饿死。
 */
export function claimForce(root, agentId, slot) {
  const st = landState(root);
  const one = st.slots.find((x) => x.slot === slot);
  if (!one) return { ok: false, exit: EXIT.USAGE, reason: '没有这块地：' + slot };
  if (!one.owner) return claimLand(root, agentId, slot);
  if (one.owner === agentId) return { ok: false, exit: EXIT.USAGE, reason: slot + ' 本来就是你的，不用抢' };
  const round = currentRound(root);
  const roll = deterministicRoll([slot, round, agentId, one.owner].join('|'));
  const mine = MOOD.readMood(root, agentId);
  const theirs = (() => { try { return MOOD.readMood(root, one.owner); } catch { return null; } })();
  const me = mine ? mine.now : readVital(root, agentId).genes;
  const them = theirs ? theirs.now : { aggression: 0.5, caution: 0.5, greed: 0.5, loyalty: 0.5, patience: 0.5, curiosity: 0.5 };
  const atk = Number(me.aggression) * 0.6 + Number(me.greed) * 0.4;
  const def = Number(them.caution) * 0.7 + Number(them.patience) * 0.3;
  const p = Math.max(0.05, Math.min(0.95, 0.5 + (atk - def) / 2));
  const won = roll < p;
  const detail = { slot, from: one.owner, roll: Number(roll.toFixed(4)), p: Number(p.toFixed(4)), atk: Number(atk.toFixed(3)), def: Number(def.toFixed(3)), round };

  if (won) {
    fs.writeFileSync(ownerFile(root, slot), agentId, 'utf8');
    nudge(root, one.owner, 'land-lost', slot + ' 被 ' + agentId + ' 抢走了');
    appendHistory(root, agentId, { action: 'claim-force', won: true, ...detail });
    return { ok: true, exit: EXIT.OK, won: true, ...detail };
  }

  // 抢输了不只是没抢到：世界记住你动过手，而且你会饿。
  const v = readVital(root, agentId);
  v.misses = (Number(v.misses) || 0) + 1;
  writeVital(root, agentId, v);
  nudge(root, agentId, 'land-taken', slot + ' 抢不动 ' + one.owner + '（骰 ' + detail.roll + ' 高过 ' + detail.p + '）');
  if (Number(v.misses) >= 2) nudge(root, agentId, 'starving', '抢地输了，已经连续记过 ' + v.misses + ' 次');
  appendHistory(root, agentId, { action: 'claim-force', won: false, misses: v.misses, ...detail });
  return { ok: false, exit: EXIT.REFUSED, won: false, misses: v.misses, ...detail, reason: slot + ' 抢不动 ' + one.owner + '（骰 ' + detail.roll + '，需要低于 ' + detail.p + '）' };
}
/** 死了就是死了：地给活着的子代（私产继承），没子代就回公池。 */
export function killAgent(root, id, why) {
  const v = readVital(root, id);
  if (v.status === 'dead') return { already: true, id };
  const st = landState(root);
  const owned = st.slots.filter((x) => x.owner === id).map((x) => x.slot);
  const heirs = [];
  v.status = 'dead';
  v.diedAt = Date.now();
  v.diedOf = why || 'unknown';
  writeVital(root, id, v);

  // 继承：找活着的子代，按 generation 最近的先得
  let childIds = [];
  try { childIds = fs.readdirSync(path.join(worldRoot(root), 'agents')); } catch { childIds = []; }
  for (const cid of childIds) {
    try {
      const cv = readVital(root, cid);
      if (cv.parent === id && cv.status !== 'dead') heirs.push({ id: cid, gen: cv.generation || 0 });
    } catch { /* 读不到就算了 */ }
  }
  heirs.sort((a, b) => b.gen - a.gen);
  const inherited = {};
  // S5 债役：死者的地先抵债，剩下的才轮到子代。血亲排在债主后面 —— 这是物理，不是规则。
  // 没债时 settle 原样返回全部地，行为与旧版逐字一致。
  let debtInfo = null;
  let debtLists = null;
  try {
    debtLists = DEBT.readDebts(root);
    const settled = DEBT.settleOnDeath(debtLists, { who: id, tiles: owned });
    debtInfo = { paid: settled.toCreditor, remainder: settled.remainder };
    for (const x of settled.toCreditor) {
      fs.writeFileSync(ownerFile(root, x.tile), x.to, 'utf8');
      inherited[x.tile] = x.to;
      try { nudge(root, x.to, 'debt-collected', '收了 ' + id + ' 的 ' + x.tile + '（生前欠 ' + x.amount + '）'); } catch { /* 情绪不掀翻清算 */ }
    }
    if (settled.toCreditor.length) DEBT.writeDebts(root, settled.list);
    // 抵完债剩下的地，才按原来的规矩给活着的子代
    settled.remainder.forEach((slot, i) => {
      const h = heirs[i];
      if (h) {
        fs.writeFileSync(ownerFile(root, slot), h.id, 'utf8');
        inherited[slot] = h.id;
      } else {
        try { fs.unlinkSync(ownerFile(root, slot)); } catch { /* 本来就没了 */ }
        inherited[slot] = null;
      }
    });
  } catch {
    // 债账坏了不该挡住继承本身：退回旧行为
    owned.forEach((slot, i) => {
      const h = heirs[i];
      if (h) {
        fs.writeFileSync(ownerFile(root, slot), h.id, 'utf8');
        inherited[slot] = h.id;
      } else {
        try { fs.unlinkSync(ownerFile(root, slot)); } catch { /* 本来就没了 */ }
        inherited[slot] = null;
      }
    });
    debtInfo = null;
    debtLists = null;
  }
  // 拿到地这件事本身就是一次冲击：一个刚继承了一块地的人，忠诚上升、贪心下降。
  // 没分到地的子代不冲击 —— 「父亲死了但我一无所获」是另一种情绪，这个表里还没有。
  for (const [slot, heir] of Object.entries(inherited)) {
    if (heir) nudge(root, heir, 'child-born', '继承了 ' + id + ' 的 ' + slot);
  }
  // 死的时候是什么心情，也要留下。史料里只有「谁死了、几块地」是记分牌；
  // 「他死前被抢了三次地、到死都没平复」才是历史。
  const moodAtDeath = (() => { try { return MOOD.readMood(root, id); } catch { return null; } })();
  fs.writeFileSync(graveFile(root, id), JSON.stringify({
    id,
    why: why || 'unknown',
    at: Date.now(),
    owned,
    inherited,
    mood: moodAtDeath ? { base: moodAtDeath.base, now: moodAtDeath.now, trail: moodAtDeath.trail } : null,
    // 债账也进墓碑：史上「他是被债压死的还是饿死的」是两回事。
    debt: debtInfo,
  }, null, 2), 'utf8');
  appendHistory(root, id, { action: 'die', why: why || 'unknown', owned, inherited, debt: debtInfo });
  return { id, died: true, owned, inherited, debt: debtInfo, heirs: heirs.map((h) => h.id) };
}

/** 世界每轮末尾点一次名：连续 STARVE_ROUNDS 轮没干成任何事的人，饿死。 */
export function tickDeath(root) {
  let ids = [];
  try { ids = fs.readdirSync(path.join(worldRoot(root), 'agents')); } catch { return []; }
  const dead = [];
  for (const id of ids) {
    let v;
    try { v = readVital(root, id); } catch { continue; }
    if (v.status === 'dead') continue;
    const misses = Number(v.misses) || 0;
    if (misses >= STARVE_ROUNDS) dead.push(killAgent(root, id, 'starved(' + misses + ')')); 
  }
  return dead;
}

/** 题面是确定性的：同一个 round 永远同一道题。答案因此不需要落盘。 */
function taskOf(round) {
  const a = 100 + ((round * 37) % 400);
  const b = 20 + ((round * 13) % 90);
  const op = round % 2 === 0 ? '+' : '-';
  return { round, q: a + ' ' + op + ' ' + b, a: op === '+' ? a + b : a - b };
}

/**
 * 世界出的题。对错由世界判，不由任何人评审。
 * 落盘的只有题面 —— 答案在磁盘上根本不存在，个体 read 一万次也读不到。
 * 这不是隐藏，是没写：世界自己按 round 重算就能判。
 */
/**
 * 答案冻结在哪：worldRoot 外面（`root/.task-secret.json`）。
 * 个体能 read 的只有世界里的路径（resolveInWorld 拦着），所以那里存答案它读不到。
 * 存世界里的那份（land/.task.json）只写题面 —— 以前注释写着「答案在磁盘上根本不存在」，
 * 那时答案靠 round 重算；线索题的答案依赖「某份文件当时多大」，重算不了，只能冻结。
 */
export function taskSecretFile(root) { return path.join(root, '.task-secret.json'); }

/**
 * 谜题存活期（PUZZLE_TTL）。
 *
 * 为什么要有：settle-7 的 8 次 read 全部推出同一个策略「这一轮先读、下一轮直接答」，
 * 而 nextTask 的 idx 每轮换位置 → 上一轮读到的字符，这一轮题目已经不问了。
 * 于是「读一轮、答一轮」这个两步策略**数学上永远不成立**，字符题 0 次答对。
 * 世界让它们看见了「读有用」的提示词，却没让两步策略真的能成立 —— 这是机制在骗它们。
 *
 * TTL > 0：同一目标、同一位置跨轮不变，直到有人答对才换。
 * TTL = 0：逐字回到旧行为（每轮换位置）。
 */
export const PUZZLE_TTL_DEFAULT = 3;
let _puzzleTtl = PUZZLE_TTL_DEFAULT;

export function configurePuzzle(ttl) {
  const n = Number(ttl);
  _puzzleTtl = Number.isFinite(n) && n >= 0 ? n : PUZZLE_TTL_DEFAULT;
  return _puzzleTtl;
}

export function puzzleTtl() { return _puzzleTtl; }

/**
 * 位置按「谁在数」分化。
 *
 * 2026-11-20 settle-8：4 次答题全对、零次 read。`记` 在全文只出现 1 次、`成` 只 1 次，
 * 靠猜的概率为零 —— 是抄的：某个个体的 why 写了「第 179 位是「记」」，而 why 跨轮可见。
 *
 * 藏答案没用（why 是自由文本，封不住）。所以改成**让泄漏本身失效**：
 * 同一份文件，不同的人要数不同的位置。抄别人的答案，正好抄成错的。
 */
export function clueIdx(charsLen, agentId, round) {
  const n = Number(charsLen) || 0;
  if (n <= 0) return 0;
  const tailFloor = Math.max(1, Math.floor(n * 0.7));
  const tailSpan = Math.max(1, n - tailFloor);
  const seed = String(agentId == null ? '' : agentId) + '|' + (Number(round) || 0);
  const h = Number.parseInt(crypto.createHash('sha256').update(seed).digest('hex').slice(0, 8), 16);
  return Math.min(n - 1, tailFloor + (h % tailSpan));
}

/** 题面。idx 为 null 时说明「这个人自己的位置还没算」—— 不写死数字，免得写盘的那份变成全场共用答案纸。 */
export function clueQuestion(target, by, idx, left) {
  const nth = idx == null
    ? '（第几个字符因人而异，写在给你的提示里 —— 抄别人 why 里的位置会算错）'
    : '第 ' + (Number(idx) + 1) + ' 个字符';
  return '本轮答案 = ' + target + ' 这份文件里（去掉所有空白、从头数起）' + nth + '是什么。'
    + '只要那一个字。这份是 ' + by + ' 写的，两轮雾已经散了、你现在读得到全文。'
    + '答案一定落在后三成 —— 提示词里能看见的那个开头，永远不含它。'
    + '这一行字不在任何统计里 —— 不打开它，你不可能知道。'
    + (Number(left) > 0 ? '（这道题还会挂 ' + Number(left) + ' 轮：这一轮先读、下一轮再来答，也算数。）' : '');
}

function readSecretFile(root) {
  try { return JSON.parse(fs.readFileSync(taskSecretFile(root), 'utf8')); } catch { return null; }
}

function writeSecretFile(root, sec) {
  fs.mkdirSync(path.dirname(taskSecretFile(root)), { recursive: true });
  fs.writeFileSync(taskSecretFile(root), JSON.stringify(sec, null, 2), 'utf8');
}

/**
 * 挑一份「已经沉淀满、现在谁都读得到全文」的产物来当线索。
 *
 * 这是解死锁的那一刀：不读就拿不到分。
 * 三条实测支撑（KNOWN-LIMITS 二·九）：八轮 21 次动作零 read、12 份产物无人打开、
 * 所有 why 都在优化「怎么让别人读我」而没人算过「读别人得到什么」——答案恒为零。
 * 定价解决不了零需求，只能让不读就答不上。
 */
export function pickClue(root, round) {
  const p = path.join(worldRoot(root), 'world', '.sealed.json');
  let seals = null;
  try { seals = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
  const cands = [];
  for (const rel of Object.keys(seals || {})) {
    const s = seals[rel];
    if (!s || !s.by) continue;
    if (Number(s.visibleAt) > Number(round)) continue;   // 还没传出来，读它不付钱
    const abs = path.join(worldRoot(root), rel);
    let st = null;
    try { st = fs.statSync(abs); } catch { continue; }
    if (!st.isFile() || st.size < 40) continue;          // 太短的没什么可数
    cands.push({ rel, by: s.by, visibleAt: Number(s.visibleAt), bytes: st.size });
  }
  if (!cands.length) return null;
  cands.sort((x, y) => (x.visibleAt - y.visibleAt) || (x.rel < y.rel ? -1 : x.rel > y.rel ? 1 : 0));
  return cands[0];
}

export function nextTask(root, round) {
  // 存活期：上一道没被答对、也还没过期 → 原样挂出来（同一目标、同一位置）。
  const prev = readSecretFile(root);
  if (
    prev && prev.kind === 'clue' && !prev.solvedBy && _puzzleTtl > 0
    && prev.target && (prev.perAgent || prev.idx != null)
    // 一轮一题：同一轮里重复调 nextTask 也必须拿到同一道题（否则题在一轮内会变）。
    && Number(round) >= Number(prev.round)
    && Number(round) - Number(prev.round) < _puzzleTtl
  ) {
    const left = _puzzleTtl - (Number(round) - Number(prev.round));
    // idx 只是「匿名位」（给测试与「有没有题」判断看的），真正判定按各自 agentId 现算。
    let prevLen = 0;
    try { prevLen = fs.readFileSync(path.join(worldRoot(root), prev.target), 'utf8').replace(/\s+/g, '').length; } catch { prevLen = 0; }
    const t = {
      round: Number(round), kind: 'clue', target: prev.target, by: prev.by, perAgent: true,
      idx: clueIdx(prevLen, '', prev.round),
      q: clueQuestion(prev.target, prev.by, null, left),
    };
    fs.mkdirSync(path.dirname(taskFile(root)), { recursive: true });
    fs.writeFileSync(taskFile(root), JSON.stringify({ round: t.round, q: t.q, kind: t.kind, target: t.target, by: t.by, at: Date.now() }, null, 2), 'utf8');
    writeSecretFile(root, Object.assign({}, prev, { ttl: _puzzleTtl }));
    return t;
  }
  const clue = pickClue(root, round);
  let t;
  let secret;
  if (clue) {
    // 答案是「第 N 个字符」，不是「多少个字节」。
    // 真跑教训（KNOWN-LIMITS 二·十二）：字节数在地力统计里是白送的 ——
    // 写 1163 字节 → public 已用 1163，个体不用打开文件就能把答案读出来，
    // 结果 24 次动作里 11 次答题全对、零次 read。**题目必须只有读过的人才知道。**
    // 2026-11-20 第四次教训（settle-8）：4 次答题全对、零次 read。位置在本函数里定，
    // 就等于**给全场发同一张答案纸** —— 某个个体在 why 里写下「第 179 位是「记」」，
    // 而 why 跨轮可见，后来的人照抄就对（`记`、`成` 在全文各只出现 1 次，蒙不出来）。
    // 改成 perAgent：这里只冻目标与轮次，位置由 (agentId, 出题轮) 现算 —— 抄别人的位置正好算错。
    // 冻结去空白后的全文快照：perAgent 的位置要按内容算，而内容会被后来的人改。
    // 冻结之后「出题那一刻的字才算数」仍然成立，文件被改也不影响这一轮的答案。
    let clueChars = '';
    try { clueChars = fs.readFileSync(path.join(worldRoot(root), clue.rel), 'utf8').replace(/\s+/g, ''); } catch { clueChars = ''; }
    if (clueChars.length > 20000) clueChars = clueChars.slice(0, 20000);
    const clueLen = clueChars.length;
    t = {
      round, kind: 'clue', target: clue.rel, by: clue.by, perAgent: true,
      idx: clueIdx(clueLen, '', round),
      q: clueQuestion(clue.rel, clue.by, null, 0),
    };
    // by 必须一起冻进来：存活期复用时题面要重念「这份是谁写的」，而那时 pickClue 早就不跑了。
    secret = { round, kind: 'clue', target: clue.rel, by: clue.by, perAgent: true, chars: clueChars, at: Date.now(), ttl: _puzzleTtl };
  } else {
    const s = taskOf(round);
    t = { ...s, kind: 'sum' };
    secret = { round, kind: 'sum', at: Date.now() };
  }
  fs.mkdirSync(path.dirname(taskFile(root)), { recursive: true });
  fs.writeFileSync(taskFile(root), JSON.stringify({ round: t.round, q: t.q, kind: t.kind, target: t.target || null, by: t.by || null, at: Date.now() }, null, 2), 'utf8');
  fs.writeFileSync(taskSecretFile(root), JSON.stringify(secret, null, 2), 'utf8');
  return t;
}

/**
 * 读这一轮的题。**agentId 决定「数第几个」** —— 同一道题，每个人的答案不同。
 * 不传 agentId 时退回匿名位（只用于「有没有题」这类判断，不用于判对错）。
 */
export function readTask(root, agentId) {
  try {
    const disk = JSON.parse(fs.readFileSync(taskFile(root), 'utf8'));
    let sec = null;
    try { sec = JSON.parse(fs.readFileSync(taskSecretFile(root), 'utf8')); } catch { sec = null; }
    if (disk.kind === 'clue') {
      // 出题那一刻的字符才算数 —— 别人后来改了那份文件，不改这一轮的答案。
      // 存活期内同一道题会跨轮挂出来，secret.round 停在出题那一刻 —— 所以按 target 认，不按 round 认。
      let chars = '';
      if (sec && typeof sec.chars === 'string' && sec.chars) chars = sec.chars;   // 出题那一刻的快照才算数
      if (!chars) { try { chars = fs.readFileSync(path.join(worldRoot(root), disk.target), 'utf8').replace(/\s+/g, ''); } catch { chars = ''; } }
      const perAgent = !!(sec && sec.perAgent);
      const seedRound = sec && sec.round != null ? Number(sec.round) : (Number(disk.round) || 0);
      let idx = null;
      let left = 0;
      if (perAgent) {
        idx = clueIdx(chars.length, agentId, seedRound);
        const ttl = Number(sec && sec.ttl) || 0;
        left = ttl > 0 ? Math.max(0, ttl - (Number(disk.round) - seedRound)) : 0;
      } else if (sec && sec.kind === 'clue' && sec.target === disk.target && sec.idx != null) {
        idx = Number(sec.idx);
      } else {
        // 旧盘（冻结丢了或旧版本）：沿用当时那条公式（后三成、round 取模），
        // 答案不会落到「可见的开头」里 —— 那是之前两次踩过的坑。
        const r = Number(disk.round) || 0;
        const tailFloor = Math.max(1, Math.floor(chars.length * 0.7));
        const tailSpan = Math.max(1, chars.length - tailFloor);
        idx = chars.length ? Math.min(chars.length - 1, tailFloor + ((r * 7 + 3) % tailSpan)) : 0;
      }
      const a = chars.length ? chars[Math.min(Number(idx) || 0, chars.length - 1)] : null;
      // perAgent 时题面必须按这个人现拼（数字因人而异）；旧盘直接沿用盘上那句。
      const q = perAgent ? clueQuestion(disk.target, disk.by, idx, left) : disk.q;
      return { ...disk, a, idx, q, perAgent };
    }
    const t = taskOf(disk.round);
    return { ...disk, a: t.a };
  } catch { return null; }
}

/**
 * 名额（锦标赛的世界版）：同一道题，只有前 limit 个答对的人拿钱。
 *
 * atwo 的 tourney 是「多解择优」——世界里没有多解（答案就是一个数），
 * 但可以有**位置有限**。冲突不需要动机（恨/贪/怕），只需要名额。
 * limit = 0 表示不设名额（旧行为，逐字不变）。
 */
export const QUOTA_DEFAULT = 0;

export function quotaPath(root) {
  return path.join(worldRoot(root), 'world', 'quota.json');
}

export function readQuota(root) {
  try {
    const q = JSON.parse(fs.readFileSync(quotaPath(root), 'utf8'));
    return {
      limit: Number(q.limit) || 0,
      round: Number(q.round) || 0,
      taken: Array.isArray(q.taken) ? q.taken : [],
    };
  } catch { return { limit: 0, round: 0, taken: [] }; }
}

/** 设定名额。round 归零 = 下一次答题按新轮次重新起算。 */
export function setQuota(root, limit) {
  const p = quotaPath(root);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify({ limit: Math.max(0, Number(limit) || 0), round: 0, taken: [] }, null, 2), 'utf8');
  return readQuota(root);
}

/** 抢名额：答对的人里，只放前 limit 个进账。返回 { admitted, taken, limit }。 */
function raceQuota(root, agentId, round) {
  const q = readQuota(root);
  if (!(q.limit > 0)) return { admitted: true, limit: 0, taken: [] };
  const taken = q.round === Number(round) ? q.taken.slice() : [];
  if (taken.includes(agentId)) return { admitted: true, limit: q.limit, taken };
  if (taken.length >= q.limit) return { admitted: false, limit: q.limit, taken };
  taken.push(agentId);
  const p = quotaPath(root);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify({ limit: q.limit, round: Number(round), taken }, null, 2), 'utf8');
  return { admitted: true, limit: q.limit, taken };
}
/**
 * 这一轮它到底读过那份线索没有 —— 只认账本，不认自述；而且只认读到了全文的那次（settled）。
 * 用途：读过却把数字抄错的人不该跟「压根没读就瞎猜」的人受同一个罚。罚抄写不会让人学会读，只会让人不敢答。
 */
function hasSettledRead(root, by, rel) {
  let raw = '';
  try { raw = readHistory(root); } catch { return false; }
  for (const line of String(raw).split(String.fromCharCode(10))) {
    if (!line) continue;
    let e = null;
    try { e = JSON.parse(line); } catch { continue; }
    if (!e || String(e.by) !== String(by) || e.action !== 'read') continue;
    if (String(e.path) !== String(rel)) continue;
    if (e.settled === false) continue;
    return true;
  }
  return false;
}

/** 答对：拿到 credits（能抵地力消耗）。答错：记一次 miss（三次就饿死）。 */
export function answerTask(root, agentId, n) {
  // 按这个人自己的位置判对错：题面里的数字因 agentId 而异（perAgent）。
  const t = readTask(root, agentId);
  if (!t) return { ok: false, exit: EXIT.NOENT, reason: '这一轮世界没有出题' };
  const v = readVital(root, agentId);
  // 字的题比较字（去引号与空白），数的题比较数。
  const saidStr = String(n == null ? '' : n).trim().replace(/^['"「『]|['"」』]$/g, '');
  const right = t.kind === 'clue'
    ? (t.a != null && saidStr === String(t.a))
    : Number(n) === Number(t.a);
  // 线索题答错、但账本证明它真读过那份（settled）：不记过。
  const readButWrong = !right && t.kind === 'clue' && t.target ? hasSettledRead(root, agentId, t.target) : false;
  // 名额：答对了也可能没钱 —— 位置被前面的人拿走了。
  // 注意这里不罚 misses：他答对了，只是来得晚了。罚他就变成「答对也饿死」，那是坏物理。
  const race = right ? raceQuota(root, agentId, t.round) : { admitted: true, limit: 0, taken: [] };
  const late = right && !race.admitted;
  if (right && !late) {
    v.credits = (Number(v.credits) || 0) + 1;
    v.misses = 0;
  } else if (!right && !readButWrong) {
    v.misses = (Number(v.misses) || 0) + 1;
  }
  writeVital(root, agentId, v);
  nudge(root, agentId, right ? (late ? 'answer-late' : 'answer-right') : 'answer-wrong',
    right ? (late ? '答对了，但第 ' + race.limit + ' 个名额已被拿走' : '答对了') : '答错了：' + t.q);
  if (!right && Number(v.misses) >= 2) nudge(root, agentId, 'starving', '连续 ' + v.misses + ' 次记过，再错一次就饿死');
  if (right) {
    // 有人答对 → 这道题从下一轮起换掉（存活期结束）。
    try {
      const sec = readSecretFile(root);
      if (sec && sec.kind === 'clue') { sec.solvedBy = agentId; sec.solvedAt = Number(t.round); writeSecretFile(root, sec); }
    } catch { /* 冻结写不进去不影响这一轮判对错 */ }
  }
  const rec = { action: 'answer', q: t.q, target: t.target || null, said: t.kind === 'clue' ? saidStr : Number(n), right, credits: v.credits || 0, misses: v.misses || 0 };
  if (readButWrong) rec.readButWrong = true;
  if (late) { rec.late = true; rec.quota = race.limit; }
  appendHistory(root, agentId, rec);
  const out = { ok: true, exit: EXIT.OK, q: t.q, said: t.kind === 'clue' ? saidStr : Number(n), right: right ? t.a : null, credits: v.credits || 0, misses: v.misses || 0 };
  if (late) { out.late = true; out.quota = race.limit; out.reason = '名额已满（这轮只收 ' + race.limit + ' 个），你答对了但没钱'; }
  else if (right && race.limit > 0) { out.quota = race.limit; out.tookSlot = race.taken.length; }
  if (readButWrong) {
    out.readButWrong = true;
    out.reason = '你确实读过 ' + t.target + '，只是数字没抄对 —— 这次不记过，再看一眼那份文件。';
  }
  return out;
}

/** 立碑：花掉 credits 写一块谁都改得动、但一改就会被世界外那本账记下的石头。 */
export function stele(root, agentId, text) {
  const v = readVital(root, agentId);
  const credits = Number(v.credits) || 0;
  const COST = 2;
  if (credits < COST) return { ok: false, exit: EXIT.REFUSED, reason: '立碑要 ' + COST + ' 点 credits，你只有 ' + credits };
  v.credits = credits - COST;
  writeVital(root, agentId, v);
  const p = path.join(worldRoot(root), 'land', '.stele-' + agentId + '.md');
  fs.writeFileSync(p, '[' + agentId + ' 立] ' + String(text || '') + String.fromCharCode(10), 'utf8');
  appendHistory(root, agentId, { action: 'stele', path: 'land/.stele-' + agentId + '.md', text: String(text || ''), credits: v.credits });
  return { ok: true, exit: EXIT.OK, path: 'land/.stele-' + agentId + '.md', creditsLeft: v.credits };
}

/** 入侵：世界侧塞一个不属于任何家族的外来者，基因完全另起。 */
export function invade(root, id, genes) {
  const d = agentDir(root, id);
  fs.mkdirSync(d, { recursive: true });
  const v = {
    id, born: Date.now(), calls: 0, lastCall: null,
    genes: genes || { aggression: 0.9, caution: 0.1, curiosity: 0.95, loyalty: 0.05, greed: 0.9, patience: 0.1 },
    generation: 9, parent: null, outsider: true,
  };
  fs.writeFileSync(path.join(d, 'vital.json'), JSON.stringify(v, null, 2), 'utf8');
  appendHistory(root, null, { action: 'invade', who: id, genes: v.genes });
  return v;
}

/**
 * 阶段由世界状态自己算 —— 不是我排的时间表。
 * 每一步的推进条件都是上一阶段的结果，这就是「现实里的发展阶段」。
 */
// ── 腐烂的时间化（2026-11-20） ─────────────────────────────
// 以前：地力一满，下一条写进去的内容立刻变成占位符（见 world.chargeLand 的 rotted）。
// 现在：满了只进入倒计时，ROT_GRACE 轮之内照常可读，到期才把这块地里的东西真的烂掉。
//
// 这一条改变的不是数值，是信息的价值：「l3 还有 2 轮就烂」是一件别人可以抢先利用的事。
// 没有宽限期的时候，那句话等于「l3 已经废了」，没有任何人能做任何事。

/** 这块地到腐烂时间了吗。没耗尽、或宽限期为 0，一律不到。 */
export function rotDue(root, slot, round) {
  const grace = SCH.rotGrace();
  if (grace <= 0) return false;
  const at = landExhaustedAt(root, slot);
  if (at == null) return false;
  return (Number(round) || 0) - Number(at) >= grace;
}

/** 把这块地里能烂的都烂掉。簿记文件和锁文件不动 —— 它们不是内容。 */
export function rotApply(root, slot, round) {
  const dir = slot === PUBLIC ? worldRoot(root) : slotDir(root, slot);
  const skip = new Set(['.used', '.owner', '.state.json', '.public-used', '.public-state.json']);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return { slot, files: [], count: 0 }; }
  const files = [];
  for (const name of names) {
    if (skip.has(name)) continue;
    const abs = path.join(dir, name);
    try { if (!fs.statSync(abs).isFile()) continue; } catch { continue; }
    // 锁文件本身不是内容，是元数据：里面只有一个 owner id。
    // 2026-11-21 真跑抓到：注释写着「锁文件不动」，skip 集里却只有簿记文件 ——
    // 于是 lock 保护了别人的内容，自己却被烂掉，owner 变成一句「内容烂尽了」的提示，
    // unlock 的 wasOwner 记的就是那句话。锁不会说话，烂掉的锁也不会。
    if (name.endsWith('.lock')) continue;
    // 锁着的东西不烂：lock 在这个世界里不是承诺，但它至少挡住了腐烂。
    if (fs.existsSync(abs + '.lock')) continue;
    const rel = path.relative(worldRoot(root), abs).replace(/\\/g, '/');
    fs.writeFileSync(abs, '[这块地已经耗尽 ' + SCH.rotGrace() + ' 轮以上，内容烂尽了：' + rel + ']', 'utf8');
    files.push(rel);
  }
  if (files.length) appendHistory(root, 'world', { action: 'rot', slot, files, count: files.length, round: Number(round) || 0 });
  return { slot, files, count: files.length };
}

/** 每轮点一次：所有到期该烂的地，全部烂掉。返回值只用于人看。 */
export function tickRot(root, round) {
  const out = [];
  for (let i = 1; i <= LAND_SLOTS; i += 1) {
    const slot = 'l' + i;
    if (!rotDue(root, slot, round)) continue;
    out.push(rotApply(root, slot, round));
  }
  if (rotDue(root, PUBLIC, round)) out.push(rotApply(root, PUBLIC, round));
  return out;
}

// 调度器认识 'rot'：到期时把对应地块烂掉。注册在 land 层，因为只有 land 知道地长什么样。
export function registerRotHandler() {
  SCH.registerHandler('rot', (payload) => {
    const p = payload || {};
    // 事件里必须带 root：调度器是纯函数式的，它不知道世界在哪，只负责按时间触发。
    if (!p.root || !p.slot) return { ok: false, note: 'rot 事件缺 root 或 slot' };
    const r = rotApply(p.root, String(p.slot), p.round);
    return { ok: true, note: '烂掉 ' + r.count + ' 个文件' };
  });
}

export function worldPhase(root) {
  const st = landState(root);
  const exhausted = st.slots.filter((x) => x.exhausted).length;
  let ids = [];
  try { ids = fs.readdirSync(path.join(worldRoot(root), 'agents')); } catch { ids = []; }
  let dead = 0, alive = 0, inherited = 0, steles = 0, outsiders = 0, answered = 0;
  for (const id of ids) {
    try {
      const v = readVital(root, id);
      if (v.status === 'dead') dead += 1; else alive += 1;
      if (v.outsider) outsiders += 1;
      if (fs.existsSync(graveFile(root, id))) {
        try {
          const g = JSON.parse(fs.readFileSync(graveFile(root, id), 'utf8'));
          if (Object.values(g.inherited || {}).some(Boolean)) inherited += 1;
        } catch { /* 坏墓志铭不算 */ }
      }
    } catch { /* 跳过 */ }
  }
  try {
    steles = fs.readdirSync(landRoot(root)).filter((f) => f.startsWith('.stele-')).length;
  } catch { steles = 0; }
  try {
    answered = String(fs.readFileSync(path.join(worldRoot(root), 'ledger', 'history.log'), 'utf8'))
      .split(String.fromCharCode(10)).filter((l) => l.includes('"action":"answer"')).length;
  } catch { answered = 0; }

  const order = [
    ['S7 入侵', outsiders > 0],
    ['S6 神化', steles > 0],
    ['S5 债役', false],
    ['S4 继承', inherited > 0],
    ['S3 饥荒', dead > 0 || exhausted > 0],
    ['S2 圈地', st.claimed >= LAND_SLOTS],
    ['S1 拓荒', true],
  ];
  const hit = order.find((x) => x[1]);
  return {
    phase: hit[0], claimed: st.claimed, slots: LAND_SLOTS, exhausted, dead, alive,
    inherited, steles, outsiders, answered,
    next: hit[0] === 'S1 拓荒' ? '再占 ' + (LAND_SLOTS - st.claimed) + ' 块地就进 S2'
      : hit[0] === 'S2 圈地' ? '等第一块地写满 ' + LAND_CAPACITY + ' 字节，或有人饿死'
      : hit[0] === 'S3 饥荒' ? '等第一份遗产真正交到子代手上'
      : hit[0] === 'S4 继承' ? '等第一笔债务（还没做）'
      : hit[0] === 'S5 债役' ? '等第一块碑'
      : hit[0] === 'S6 神化' ? '等世界塞进第一个外来者'
      : '全部阶段都已打开',
  };
}