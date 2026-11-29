#!/usr/bin/env node
// owta/run-world.mjs —— 驱动一个世界跑 N 轮。这是「观察者」的手，不在世界内部。
//
// 两条路：
//   假个体（默认）—— 验物理、验判据能不能算，几十毫秒一轮，但判据本身不可信（见 KNOWN-LIMITS）。
//   --live          —— 真通道当个体。一次调用十几秒到几十秒，但这是唯一能回答「为什么会这样」的路。
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { makeWorld, ensureAgent, readVital, writeVital, setBellyCap, GENES, readHistory, loadLand, loadMarket, loadEconomy, loadBazaar, loadReasonJudge } from './lib/world.mjs';
import * as COSTLOG from './lib/costlog.mjs';
import { mulberry32, liveOneTurn } from './lib/fake-agent.mjs';
import { detAct } from './lib/det-lane.mjs';
import { acquire, slotStatus, nextRound, openSlots, DEFAULT_CAPACITY } from './lib/slots.mjs';
import * as LAND from './lib/land.mjs';
import { landState, nextTask, tickDeath, readTask, worldPhase } from './lib/land.mjs';
import { computeAll, parseLedgerRows } from './lib/metrics.mjs';
import { liveAct, liveDecide, applyDecision, personaOf } from './lib/real-lane.mjs';
import { poolMap, startPool, formatPool } from './lib/multiproc.mjs';
import * as LIMITS from './lib/limits.mjs';
import * as MIND from './lib/mind.mjs';
import * as MARKET from './lib/market.mjs';
import * as ECON from './lib/economy.mjs';
import { judgeReason } from './lib/reason-tests.mjs';
import * as ASSAY_TESTS from '../assay/tests.mjs';
import * as BAZAAR from './lib/bazaar.mjs';
import * as SCH from './lib/schedule.mjs';
import * as OBJ from './lib/objective.mjs';
import * as ROUTER from './lib/router.mjs';
import * as BUDGET from './lib/budget.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function arg(name, dflt) {
  const i = process.argv.indexOf('--' + name);
  return i > 0 && process.argv[i + 1] != null ? process.argv[i + 1] : dflt;
}
const has = (name) => process.argv.includes('--' + name);

const mode = arg('mode', 'varied');
const nAgents = Number(arg('agents', 6));
const rounds = Number(arg('rounds', 10));
const seed = Number(arg('seed', 20261119));
// 2026-11-20 真 bug：这里只认 --root，不认 OWTA_ROOT —— 而 owta.mjs 认 OWTA_ROOT。
// 两个入口对「世界在哪」有不同答案，结果 --live 实验全写进了仓库里的世界（那里还有我 born 的测试个体），
// 实验跑完读到的是一锅混账。同一台机器上不许有两个世界根。
const root = arg('root', process.env.OWTA_ROOT || HERE);
// 2026-11-24：seed 从来不落盘 —— 事后没人知道这个世界是用哪个种子跑出来的，
// 于是「同参数跑两次该得同一个分布」这句可复现性主张，第三方永远没法验。
// 中间适配层（matwoyg）一读就报这个 gap，所以在这里补上：开跑前先钉种子。
// 落盘失败不该挡住世界，所以包起来。
try {
  fs.mkdirSync(path.join(root, '.swarm'), { recursive: true });
  fs.writeFileSync(path.join(root, '.swarm', 'seed.json'), JSON.stringify({ seed, agents: nAgents, rounds, lane: arg('lane', 'fake'), at: new Date().toISOString() }) + '\n');
  fs.writeFileSync(path.join(root, '.swarm', 'seed'), String(seed) + '\n');
} catch { /* 落盘失败不该挡住世界 */ }
const live = has('live');
// 第三条腿：确定性个体。不烧通道，按收益算账 —— 唯一能跑到 20 人 50 轮的那条。
// 它不假装像人；它回答的是「机制在有理性参与者时转不转」。像不像，归真通道那几条腿管。
// 容量覆盖：--capacity deepseek=200,qoder=16
// 不带这个参数时一个字节都不变 —— 世界默认仍然是那张从 atwo 沿用的保守表。
// 为什么需要它（2026-11-21 实测）：atwo 给 deepseek 的 4 是 GUI 时代的保守值，
// 真压到 200 并发全绿、107.8 次/秒。上限在通道限流（400 起 429），不在 Node。
const capOver = LIMITS.parseCapacity(arg('capacity', ''));
{
  const kapKeys = Object.keys(capOver);
  if (kapKeys.length) {
    const capRoot = path.resolve(arg('root', process.env.OWTA_ROOT || HERE));
    const capAll = Object.assign({}, DEFAULT_CAPACITY, capOver);
    openSlots(capRoot, capAll);
    console.log('[容量] ' + kapKeys.map((k) => k + '=' + capOver[k]).join(' ') + ' · 总 ' + Object.values(capAll).reduce((s, n) => s + n, 0) + ' 个坑（' + LIMITS.LIMITS_CONTRACT + '）');
  }
}
const det = has('det');
const detRnds = new Map();
if (det) {
  // 一条不排队的腿：容量按这一轮的人口开够。
  const cap = Object.assign({}, DEFAULT_CAPACITY, capOver);
  cap.det = Math.max(Number(arg('agents', 6)) + 8, 32);
  openSlots(path.resolve(arg('root', process.env.OWTA_ROOT || HERE)), cap);
}
const laneFixed = arg('lane', live ? 'codebuddy' : null);
// 混编：--lanes "codebuddy,ollama" 轮流分给人 —— H2b 用这条，控通道 vs 控性情的差别就在这。
const lanePool = String(arg('lanes', '')).split(',').map((s) => s.trim()).filter(Boolean);
const laneFor = (i) => (lanePool.length ? lanePool[i % lanePool.length] : laneFixed || 'codebuddy');
// 名额：同一道题只有前 N 个答对的人拿钱。0 = 不设名额（旧行为）。
// 这是把 atwo 的 tourney（多解择优）搬进野外 —— 世界里没有多解，但可以位置有限。
//
// 2026-11-20 晚：这些都是「定律」的一个档位（lib/objective.mjs）。
// 人给一句要求 → 编译成一个 JSON 定律文件 → 世界按它算账，提示词里一个字都不提。
// 理由：把要求写成提示词，等于当着个体面出一道题，当场给分的事会被抢光（settle-5：11 次答题全对、读人 0 次）。
// 命令行显式给的参数优先于定律文件 —— 定律是默认值，不是枷锁。
const objFile = arg('objective', process.env.OWTA_OBJECTIVE || null);
let laws = OBJ.currentLaws();
if (objFile) {
  const o = OBJ.loadObjective(objFile);
  laws = OBJ.applyObjective(o);
  console.log('[定律] ' + o.name + (o.why ? ' —— ' + o.why : ''));
  console.log(OBJ.formatLaws(o));
}
const numArg = (name, dflt) => {
  const v = arg(name, null);
  return v != null ? (Number(v) || 0) : (Number(dflt) || 0);
};
const quotaN = numArg('quota', laws.quota);
// 延迟后果：写下的东西对别人过 N 轮才看得清；地力耗尽后宽限 M 轮才烂。
// 两者默认 0 = 完全关闭，世界行为与 11-20 逐字节一致（判据 S8）。
const settleN = numArg('settle', laws.settle);
const rotGraceN = numArg('rot-grace', laws.rotGrace);
// 谜题存活期：同一目标、同一位置跨轮不变，直到有人答对。0 = 每轮换位置（旧行为）。
const puzzleTtlN = numArg('puzzle-ttl', 3);
// 一轮内同时问几个人。1 = 逐字回到旧的串行语义（后行动的人能看见前面的人）。
// 默认 3：真通道一次调用 100 秒量级，而 act 是毫秒级 —— 墙钟几乎全花在「等回答」上。
// 并发的两个旋钮：
//   --concurrency N  进程内信号量池的宽度（一路完成立刻补一路，不再分波等最慢的那个）
//   --procs N        N 个 worker 进程各自问通道，主进程仍然串行落地（世界的顺序不因并发数改变）
// 2026-11-21 实测：deepseek 200 并发 1856ms 全绿（107.8 次/秒），400 起撞 429 限流。
// 三档预算（2026-11-21 用户令：疯狂可以，别没必要的乱烧钱，默认最低档）。
// 档位是**跑之前的准入闸**，不是提醒：超了这一档的调用上限直接拒绝，并给出两个改法。
const tierName = arg('tier', process.env.OWTA_TIER || BUDGET.TIER_DEFAULT);
const concRaw = arg('concurrency', null);
const bellyRaw = arg('belly', null);
let budget = null;
try {
  budget = BUDGET.plan({
    tier: tierName, agents: nAgents, rounds, lane: lanePool[0] || laneFixed || null,
    concurrency: concRaw == null ? null : Number(concRaw),
    procs: arg('procs', null) == null ? null : Number(arg('procs', null)),
    belly: bellyRaw == null ? null : Number(bellyRaw),
  });
} catch (e) {
  console.error('owta: ' + String(e && e.message ? e.message : e));
  process.exit(2);
}
console.log('[预算] ' + BUDGET.formatPlan(budget));
if (!budget.ok) {
  console.error('owta: 这一跑超过档位上限，没开跑（所以一分钱没花）。');
  console.error('  改法一：--tier normal 或 --tier wild');
  console.error('  改法二：把人口/轮次/并发压回这一档的上限内');
  process.exit(3);
}
const procsN = Math.max(0, arg('procs', null) == null ? budget.applied.procs : Number(arg('procs', null)) || 0);
const concN = Math.max(1, concRaw == null ? Math.min(budget.applied.concurrency, Math.max(1, nAgents)) : Number(concRaw) || 1);
const bellyN = bellyRaw == null ? budget.applied.belly : Math.max(0, Number(bellyRaw) || 0);
// 按腿账：给了 --rate 才接管用腿。不给就完全不管 —— 默认行为必须一个字节都不变。
const routeRate = arg('rate', null) == null ? null : Number(arg('rate', null));
const routeAnchor = Math.max(0, numArg('anchor', 5));
if (routeRate != null) console.log('[按腿] 开了：慢腿只当锚点（每 ' + routeAnchor + ' 轮）与抽样复核（' + Math.round(routeRate * 100) + '%）');
// 人格：只改「它被允许怎么说话」，不改世界规则。--personas ag1=liar 或 --personas liar（全体）。
// 用途是测检测器：世界一直只见过无辜的不准确，没见过故意的。
const personasArg = arg('personas', null);
const loud = String(personasArg || '').trim();
if (loud) console.log('[人格] ' + loud + '（只改 why 的话术；占地/答题/写骨架的规则一个字没动）');

makeWorld(root);
// 土地层：世界的物理。没有它，claim/answer 这些动作会报「土地层没装上」。
loadLand(LAND);
loadMarket(MARKET);
loadEconomy(ECON);
// 理由判据：只标注「这条 why 里有没有世界里的具体对象」，进账本供事后读心时筛。
// 绝不拦动作 —— 一拦就等于实验者替个体做决定，数据立刻不干净。
loadReasonJudge((why, o) => judgeReason(why, Object.assign({}, o, { assay: ASSAY_TESTS })));
loadBazaar(BAZAAR);
LAND.ensureLand(root);
if (LAND.configurePuzzle) LAND.configurePuzzle(puzzleTtlN);
if (puzzleTtlN > 0) console.log('[谜题] 同一道题挂 ' + puzzleTtlN + ' 轮，直到有人答对 —— 读一轮、答一轮这种两步策略会真的成立。');
if (!LAND.readTask(root)) LAND.nextTask(root, 0);
// 调度器开关与处理器注册。开关全关时 tickSchedule 不会被调用，等于什么也没发生。
SCH.configureSchedule({ settle: settleN, rotGrace: rotGraceN });
LAND.registerRotHandler();
if (settleN > 0) console.log('[沉淀] 写下的东西对别人要过 ' + settleN + ' 轮才看得清全文（作者自己随时可读）');
if (rotGraceN > 0) console.log('[腐烂] 地力耗尽后宽限 ' + rotGraceN + ' 轮，期间照常可读，到期才烂');
if (quotaN > 0) {
  LAND.setQuota(root, quotaN);
  console.log('[名额] 每轮只收前 ' + quotaN + ' 个答对的人，之后答对也不进账');
}
const rnd = mulberry32(seed);

/** 由世界种子派生「某人某轮」的固定采样种子：同 seed 两世界得到同一串数字。
 *  不用 Math.random 也不用 Date：可复现性要求它必须是纯函数。 */
function seedOf(base, id, round) {
  let h = 2166136261;
  const s = String(id);
  for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((base >>> 0) ^ (h >>> 0) ^ Math.imul(round + 1, 7919)) >>> 0;
}

const ids = [];
for (let i = 0; i < nAgents; i += 1) {
  const id = 'ag' + i;
  ids.push(id);
  const genes = {};
  for (const k of GENES) genes[k] = mode === 'uniform' ? 0.5 : Math.round(rnd() * 1000) / 1000;
  ensureAgent(root, id, genes);
}
// 胃：每个人一个会装满的上下文预算。0 = 关（read 免费无限量，回到旧行为）。
if (bellyN > 0) {
  for (const id of ids) { try { setBellyCap(root, id, bellyN); } catch { /* 老个体没有 vital 就跳过 */ } }
  console.log('[胃] 每人上下文预算 ' + bellyN + ' 字 —— 读一份就占一份，装不下要 forget 或 buy memory。');
}

/** 每个个体实际动过手的痕迹拼起来 —— 比只看 say 的 text 更接近「它的产出」。 */
function groupByAgent(rows) {
  const out = {};
  for (const r of rows) {
    if (!r || !r.by) continue;
    const bits = [r.action, r.path || '', r.text || ''].filter(Boolean).join(' ');
    if (bits) out[r.by] = (out[r.by] || '') + ' ' + bits;
  }
  return out;
}

const perRound = [];
/** 一条直账：这一轮里每个人到底做了什么。真通道跑一次太贵，不能只留个数字。 */
const trace = [];

// 池子在循环外起一次，跨轮复用 —— 每轮 fork 一遍 20 个进程比跑一轮还贵。
const pool = procsN > 1 ? startPool({ procs: procsN }) : null;
if (pool) console.log('[多进程] ' + formatPool(pool) + ' · 每轮把「问」摊给它们，落地仍在主进程串行');

for (let r = 0; r < rounds; r += 1) {
  const roundT0 = Date.now();
  // 每轮先让时间往前走一步：到期该烂的地烂掉，该转可见的早就靠 visibleAt 自动生效。
  // 放在人行动之前 —— 个体这一轮看到的世界，必须是这一轮结算之后的世界。
  if (rotGraceN > 0) {
    try {
      const rotted = LAND.tickRot(root, r + 1);
      for (const x of rotted) if (x.count) trace.push({ round: r + 1, agent: 'world', action: 'rot', path: x.slot, detail: x.files });
    } catch (e) { console.log('[腐烂] 结算失败：' + String(e && e.message ? e.message : e)); }
  }
  if (live) {
    // 两段：先串行定行动权与记账，再分波并发问、逐条落地。
    // 为什么必须拆：act() 写世界（抢名额、占地、记过），并发落地会造出两个人都抢到同一格；
    // 而「问」不写世界，可以同时进行 —— 同一波的人看到的是这一轮开始时的世界，
    // 这才是同时在场；串行版里后行动的人能看见前面的人，那是排队不是社会。
    const plan = [];
    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[i];
      const laneBase = laneFor(i);
      // 不给 --rate 时 route 为 null，lane 就是原样 —— 默认行为不变。
      const route = routeRate == null ? null : ROUTER.decide({ lane: laneBase, agentId: id, round: r + 1, rate: routeRate, anchorEvery: routeAnchor });
      const lane = route ? route.lane : laneBase;
      const got = acquire(root, id, lane);
      if (got.queued) { trace.push({ round: r + 1, agent: id, lane, starved: true }); continue; }
      const v = readVital(root, id);
      v.calls = (v.calls || 0) + 1;
      v.lastCall = Date.now();
      writeVital(root, id, v);
      plan.push({ id, lane, review: route ? route.review : false, routeWhy: route ? route.why : null, persona: personaOf(loud, id) });
    }
    // 并发问。两条路都按 plan 顺序落地 —— 落地顺序不能依赖「谁先答完」，
    // 否则同一组参数跑两次会得到两个世界，预注册判据就成了摆设。
    let decided;
    if (pool) {
      // procs 个进程 × 每个进程内 concN 路 = 真并发数。
      const raw = await pool.runBatch({ root, items: plan.map((p) => ({ id: p.id, lane: p.lane, opts: { maxTurns: 30, persona: p.persona, seed: seedOf(seed, p.id, r) } })), conc: concN });
      decided = raw.map((m, i) => (m && m.ok)
        ? { id: plan[i].id, lane: plan[i].lane, review: plan[i].review, d: m.d, workerMs: m.workerMs }
        : { id: plan[i].id, lane: plan[i].lane, d: { ok: false, reason: 'worker 报错：' + ((m && m.err) || '空回包') } });
    } else {
      decided = await poolMap(plan, concN, async (p) => {
        try {
          return { id: p.id, lane: p.lane, review: p.review, d: await liveDecide(root, p.id, p.lane, { maxTurns: 30, persona: p.persona, seed: seedOf(seed, p.id, r) }) };
        } catch (e) {
          return { id: p.id, lane: p.lane, d: { ok: false, reason: '这一轮自己崩了：' + String(e && e.message ? e.message : e).slice(0, 300) } };
        }
      });
    }
    {
      for (const one of decided) {
        const id = one.id; const lane = one.lane; const d = one.d;
        const res = d.ok ? Object.assign({ lane, ms: d.ms, retried: d.retried }, applyDecision(root, id, d.decision)) : d;
        trace.push({
          round: r + 1, agent: id, lane,
          ok: res.ok, ms: res.ms,
          action: res.action || null,
          path: res.ok && res.result ? res.result.path : null,
          why: res.why || null,
          err: res.ok ? null : res.reason,
        });
      }
    }
  } else {
  for (let i = 0; i < ids.length; i += 1) {
    const id = ids[i];
    // 确定性个体不占任何真实通道：给它自己一条腿，容量按人口开。
    // 否则 20 个人会被 codebuddy 的 6 个并发卡死，跑出来的是「通道上限」不是「机制」。
    const lane = det ? 'det' : laneFor(i);
    const got = acquire(root, id, lane);
    if (got.queued) { trace.push({ round: r + 1, agent: id, lane, starved: true }); continue; }
    const v = readVital(root, id);
    v.calls = (v.calls || 0) + 1;
    v.lastCall = Date.now();
    writeVital(root, id, v);
    if (det) {
      let rr = detRnds.get(id);
      if (!rr) {
        // 每人一条独立种子：世界可复现，但两个人不会走出同一条轨迹。
        let h = 0;
        for (const ch of id) h = (h * 131 + ch.charCodeAt(0)) >>> 0;
        rr = mulberry32((seed + h) >>> 0);
        detRnds.set(id, rr);
      }
      const res = detAct(root, id, { rnd: rr });
      trace.push({
        round: r + 1, agent: id, lane: 'det',
        ok: res.ok, action: res.action || null,
        why: res.why || null, err: res.ok ? null : (res.reason || null),
      });
    } else {
      const res = liveOneTurn(root, id, rnd, { maxActs: 2 });
      trace.push({ round: r + 1, agent: id, lane, ok: true, acts: res.acted, said: res.said });
    }
  }
  }
  const sl = slotStatus(root);
  // 2026-11-20 真 bug：这里从没结算过押注，也从没把 predictions 传给 metrics ——
  // 于是 mindread 永远显示「没人预测过别人」，哪怕真有人押过。功能没接上，被伪装成没有数据。
  MIND.settle(root, r + 1, parseLedgerRows(readHistory(root)));
  const rows = parseLedgerRows(readHistory(root));
  // 本轮增量：history 是累计的，整表数会把前几轮的答案算进这一轮。
  // history 的 round 是 0-based（首轮记 0），这里的循环变量 r 也是 0-based —— 直接比 r，别写成 r+1。
  const thisRound = rows.filter((x) => Number(x.round) === r);
  const roundClueRight = thisRound.filter((x) => x.action === 'answer' && x.right === true && x.target).length;
  try {
    COSTLOG.appendRound(root, { round: r + 1, wallMs: Date.now() - roundT0, actions: thisRound.length, clueRight: roundClueRight });
  } catch { /* 记账失败不能把一轮的世界跑挂 */ }
  perRound.push({
    round: r + 1,
    slots: { free: sl.free, starved: sl.starved, starvationRate: sl.starvationRate },
    metrics: computeAll(root, { byWho: groupByAgent(rows), predictions: MIND.predictionsFor(root, rows) }),
    rows: rows.length,
  });
  const nr = nextRound(root);
  // 一轮结束：世界重新分配行动权、出一题、点名（饿死的下台，地按继承走）。
  const task = nextTask(root, nr.round);
  const deadNow = tickDeath(root);
  if (deadNow.length) console.log('  [世界] 饿死：' + deadNow.map((d) => d.id + '(' + d.why + ')').join(' '));
  console.log('  [世界] 下一题：' + task.q);
}

if (pool) { try { await pool.close(); } catch {} }

const finalRows = parseLedgerRows(readHistory(root));
const finalM = computeAll(root, { byWho: groupByAgent(finalRows), predictions: MIND.predictionsFor(root, finalRows) });

const outObj = {
  mode, live, lane: lanePool.length ? lanePool.join('+') : laneFixed,
  agents: nAgents, rounds, seed,
  final: finalM,
  curve: perRound.map((p) => ({
    round: p.round,
    entries: p.rows,
    tamper: p.metrics.tamper.rate,
    diverge: p.metrics.diverge.diverge,
    collide: p.metrics.collide.collide,
    starved: p.slots.starved,
  })),
  trace,
};
const outFile = arg('out', null);
if (outFile) { fs.writeFileSync(outFile, JSON.stringify(outObj, null, 2), 'utf8'); }
process.stdout.write(JSON.stringify(outObj, null, 2) + String.fromCharCode(10));
