#!/usr/bin/env node
// owta/owta.mjs —— 世界唯一入口。裸命令自述，跟 atwo 一条规矩：
// 陌生 AI 第一次进来敲一个空命令，就该知道这是哪儿、能干什么、失败长什么样。
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { VERBS, EXIT, selfDescription, FORBIDDEN_VERBS } from './lib/cli-spec.mjs';
import { act, makeWorld, WorldError, worldRoot, readHistory, readSwarm, ensureAgent, readVital, writeVital, GENES, currentRound } from './lib/world.mjs';
import * as SCH from './lib/schedule.mjs';
import { acquire, release, slotStatus, nextRound, TOTAL_SLOTS, openSlots } from './lib/slots.mjs';
import { computeAll, swarmIntegrity, parseLedgerRows } from './lib/metrics.mjs';
import { buildManifest, writeManifest, readReads, appendRead, yieldOf } from './lib/harvest.mjs';
import { classify, summarize } from './lib/failmode.mjs';
import { loadLand, loadMood, loadMarket, loadEconomy, loadBazaar, loadReasonJudge } from './lib/world.mjs';
import * as MOOD from './lib/mood.mjs';
import * as LAND from './lib/land.mjs';
import * as MARKET from './lib/market.mjs';
import * as ECON from './lib/economy.mjs';
// 理由判据与 atwo 共用 assay 机制，只是换一张表（判 world 里的对象，不判文件行号）。
import { judgeReason } from './lib/reason-tests.mjs';
import * as ASSAY_TESTS from '../assay/tests.mjs';
import * as GROUND from './lib/ground.mjs';
import * as BAZAAR from './lib/bazaar.mjs';
import * as TALK from './lib/talk.mjs';
// 签到领额度：与 atwo 共用同一份实现（signin/ 在仓库根），世界账本里不留痕 —— 它不是世界里的动作。
import * as SIGNIN from '../signin/index.mjs';
import * as COST from './lib/cost.mjs';
import * as DEBT from './lib/debt.mjs';
import * as DOCW from './lib/doctor-world.mjs';
import * as MIND from './lib/mind.mjs';
import * as REP from './lib/repair.mjs';
import * as CR from './lib/consistency-run.mjs';
import * as CMP from './lib/compare.mjs';
import * as STA from './lib/stats.mjs';
import * as PRE from './lib/prereg.mjs';
import * as ROUTER from './lib/router.mjs';
import * as LIMITS from './lib/limits.mjs';
import * as BUDGET from './lib/budget.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORLD = process.env.OWTA_ROOT ? path.resolve(process.env.OWTA_ROOT) : HERE;

const NL = String.fromCharCode(10);
/** 谁占了多少字节（只看写动作，append 累加）。 */
function bytesByAgent(rows) {
  const out = {};
  for (const r of rows) {
    if (!r || !r.by) continue;
    if (r.action !== 'write' && r.action !== 'append') continue;
    out[r.by] = (Number(out[r.by]) || 0) + (Number(r.bytes) || 0);
  }
  return out;
}

/** 谁自己写出了多少字节（写 = 自己的产出；append 也算，但覆盖别人的不计功）。 */
function producedByAgent(rows) {
  const out = {};
  const owned = {};
  for (const r of rows) {
    if (!r || !r.by || !r.path) continue;
    if (r.action === 'write' && r.mode === 'create') { owned[r.path] = r.by; out[r.by] = (Number(out[r.by]) || 0) + (Number(r.bytes) || 0); }
    else if (r.action === 'append' && owned[r.path] === r.by) out[r.by] = (Number(out[r.by]) || 0) + (Number(r.bytes) || 0);
  }
  return out;
}

function out(obj, asJson) {
  if (asJson) { process.stdout.write(JSON.stringify(obj, null, 2) + NL); return; }
  if (typeof obj === 'string') { process.stdout.write(obj + NL); return; }
  // 第一版这里写的是 String(obj)，于是每个动词在人眼前都是 [object Object] ——
  // 一个世界如果连自己的回话都显示不出来，它就不是世界，是个黑箱。
  if (obj && typeof obj === 'object') { process.stdout.write(JSON.stringify(obj, null, 2) + NL); return; }
  process.stdout.write(String(obj) + NL);
}

function die(exit, msg, asJson, extra) {
  if (asJson) {
    process.stdout.write(JSON.stringify({ ok: false, exit, error: msg, ...(extra || {}) }, null, 2) + String.fromCharCode(10));
  } else {
    process.stderr.write('owta: ' + msg + String.fromCharCode(10));
  }
  process.exit(exit);
}

/** 极简参数解析：位置参数进 positional，--k v / --flag 进 flags。 */
function parseArgs(rest) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = rest[i + 1];
      if (next != null && !next.startsWith('--')) { flags[k] = next; i += 1; }
      else flags[k] = true;
    } else positional.push(a);
  }
  return { positional, flags };
}

function readStdin() {
  try { return fs.readFileSync(0, 'utf8'); } catch { return ''; }
}

/** 记一次「我被用了」。vital 里那句「多久没人用我」全靠这个。 */
function touch(root, id) {
  if (!id || id === 'nobody') return;
  try {
    const v = readVital(root, id);
    v.calls = (v.calls || 0) + 1;
    v.lastCall = Date.now();
    writeVital(root, id, v);
  } catch { /* 人不在就不记 */ }
}

function doctor(asJson) {
  const o = worldRoot(WORLD);
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });
  add('世界存在', fs.existsSync(o), o);
  add('账本存在', fs.existsSync(path.join(o, 'ledger', 'history.log')), 'o/ledger/history.log');
  const agentsDir = path.join(o, 'agents');
  const agents = fs.existsSync(agentsDir) ? fs.readdirSync(agentsDir) : [];
  add('有活人', agents.length > 0, agents.length + ' 个');
  const sl = slotStatus(WORLD);
  add('槽位未耗尽', sl.free > 0, sl.free + '/' + sl.total);
  const hist = readHistory(WORLD);
  const lines = hist.split(String.fromCharCode(10)).filter(Boolean);
  let bad = 0;
  for (const l of lines) { try { JSON.parse(l); } catch { bad += 1; } }
  add('账本可解析', bad === 0, bad + ' 行读不通');
  const sw = swarmIntegrity(WORLD);
  add('世界外留痕在', sw.seals > 0 || lines.length === 0, sw.seals + ' 条封印');
  const okAll = checks.every((c) => c.ok);
  if (asJson) { out({ ok: okAll, exit: okAll ? 0 : 4, checks, slots: sl }, true); }
  else {
    for (const c of checks) process.stdout.write((c.ok ? '  ok   ' : '  FAIL ') + c.name.padEnd(16) + ' ' + c.detail + String.fromCharCode(10));
  }
  process.exit(okAll ? EXIT.OK : EXIT.REFUSED);
}

async function main() {
  const argv = process.argv.slice(2);
  const { positional, flags } = parseArgs(argv);
  const asJson = !!flags.json;
  const agentId = String(flags.agent || process.env.OWTA_AGENT || 'nobody');

  if (positional.length === 0) {
    out(asJson ? { ok: true, exit: 0, self: selfDescription(), verbs: Object.keys(VERBS) } : selfDescription(), asJson);
    process.exit(EXIT.OK);
  }

  const verb = positional[0];
  if (FORBIDDEN_VERBS.includes(verb)) {
    die(EXIT.USAGE, '这里不做交付，只做存在：「' + verb + '」不属于这个世界', asJson);
  }
  const spec = VERBS[verb];
  if (!spec) {
    die(EXIT.USAGE, '这个世界里没有「' + verb + '」这个动作。敲 owta 看全部动词。', asJson);
  }

  // 世界第一次被碰就自建 —— 不需要 init 命令，存在即世界。
  makeWorld(WORLD);
  // 土地层是延迟挂上的（world <-> land 互相要用对方，顶层 import 会循环）。
  loadLand(LAND);
loadMarket(MARKET);
loadEconomy(ECON);
// 理由判据：只标注「这条 why 里有没有世界里的具体对象」，进账本供事后读心时筛。
// 绝不拦动作 —— 一拦就等于实验者替个体做决定，数据立刻不干净。
loadReasonJudge((why, o) => judgeReason(why, Object.assign({}, o, { assay: ASSAY_TESTS })));
loadBazaar(BAZAAR);
  loadMood(MOOD);
  LAND.ensureLand(WORLD);
  // 世界一睁眼就摆着一道题。没题的世界没法判对错，也就没有选择压力。
  if (!LAND.readTask(WORLD)) LAND.nextTask(WORLD, 0);
  // 动手即存在：只要它敲了命令，这个世界里就有它这个人（nobody 不算人）。
  if (agentId !== 'nobody') ensureAgent(WORLD, agentId);

  try {
    if (verb === 'doctor') return doctor(asJson);

    // 定向对话：2026-11-19 补的第 26 条缺口。
    // 之前只有 say（广播）—— 广播不是社会，人人都听得见的话里没有秘密，没有秘密就没有结盟和欺骗，
    // 而没有欺骗，这套世界最想测的东西根本没有发生的物理条件。
    if (verb === 'talk') {
      const to = positional[1];
      const text = flags.text;
      if (!to) return die(EXIT.USAGE, 'talk 要告诉我是对谁说：owta talk <to> --text <s>', asJson);
      if (!text) return die(EXIT.USAGE, 'talk 要有话可说：--text <s>', asJson);
      if (to === 'all') {
        const n = TALK.broadcast(WORLD, agentId, String(text));
        return out({ ok: true, exit: 0, broadcast: true, sent: n }, asJson);
      }
      const rec = TALK.send(WORLD, agentId, String(to), String(text));
      return out({ ok: true, exit: 0, ...rec }, asJson);
    }

    if (verb === 'inbox') {
      const msgs = TALK.inbox(WORLD, agentId, { mark: flags.read === true || flags.read === 'true' });
      if (asJson) return out({ ok: true, exit: 0, count: msgs.length, messages: msgs }, true);
      if (!msgs.length) return out('（没有未读的信）', false);
      for (const m of msgs) process.stdout.write('  ' + m.from + ' → ' + m.to + '  ' + String(m.at || '').slice(11, 19) + '  ' + m.text + NL);
      return process.exit(EXIT.OK);
    }

    if (verb === 'cost') {
      const s = COST.costSummary(WORLD);
      if (asJson) return out({ ok: true, exit: 0, ...s }, true);
      return out(COST.formatCost(s), false);
    }

    if (verb === 'debt') {
      const list = DEBT.readDebts(WORLD);
      const open = list.filter((d) => d.status !== 'paid');
      const all = flags.all === true || flags.all === 'true';
      if (asJson) {
        return out({
          ok: true,
          exit: 0,
          total: list.length,
          open: open.length,
          debts: all ? list : open,
        }, true);
      }
      return out(DEBT.formatDebts(all ? list : open), false);
    }

    if (verb === 'audit') {
      const r = DOCW.doctorWorld(WORLD);
      if (asJson) return out({ ok: r.ok, exit: r.ok ? 0 : EXIT.RED, ...r }, true);
      return out(DOCW.formatDoctor(r), false);
    }

    // 自愈：audit 只报告，repair 动手。分开是故意的 —— 一只会报告的手
    // 你能放心让它每轮都跑；一只会动手的手，得你自己按。
    if (verb === 'repair') {
      const dry = argv.includes('--dry');
      const r = REP.repairWorld(WORLD, { dry });
      if (asJson) return out({ ok: true, exit: 0, ...r }, true);
      return out(REP.formatRepair(r), false);
    }

    // 这个世界现在还在等什么：到点才会发生的事。
    // 时间是有代价的 —— 写下的东西别人要过几轮才看得清，地满了要过几轮才烂。
    if (verb === 'pending') {
      const rr = currentRound(WORLD);
      const rows = SCH.pendingState ? SCH.pendingState(WORLD) : [];
      const due = SCH.dueEvents(WORLD, rr + 1);
      const waiting = rows.filter((x) => !x.done);
      if (asJson) return out({ ok: true, exit: 0, round: rr, settle: SCH.settleRounds(), rotGrace: SCH.rotGrace(), waiting: waiting.length, dueNext: due.length, events: rows }, true);
      const lines = [];
      lines.push('  现在是第 ' + rr + ' 轮 · 沉淀期 ' + SCH.settleRounds() + ' 轮 · 腐烂宽限 ' + SCH.rotGrace() + ' 轮');
      lines.push('  等着发生的事 ' + waiting.length + ' 件，下一轮到期 ' + due.length + ' 件。');
      lines.push('  ' + SCH.formatPending(rows));
      return out(lines.join(String.fromCharCode(10)), false);
    }

    // 我的钱是从哪来的 —— 挣来的（被读过）和答出来的分开算。
    // 事实层：整个 MatwoYG 的地基。它只做三件事 —— 验自己、给人看、按人算次数。
    // 这里没有「修」：链断了不许重建，因为断了就说明有人碰过它。
    if (verb === 'ground') {
      const what = String(positional[1] || 'verify');
      if (what === 'chain') {
        const rows = GROUND.readChain(WORLD);
        const h = GROUND.head(WORLD);
        if (asJson) return out({ ok: true, exit: 0, n: rows.length, head: h.sig, rows: rows.slice(-(Number(flags.n) || 20)) }, true);
        return out(GROUND.formatChain(rows, flags.n), false);
      }
      if (what === 'tally') {
        const who = flags.id || agentId;
        const t = GROUND.tally(WORLD, who);
        const keys = Object.keys(t).sort((a, b) => t[b] - t[a]);
        if (asJson) return out({ ok: true, exit: 0, id: who, tally: t }, true);
        if (!keys.length) return out('  ' + who + ' 在事实层里一条账都没有。', false);
        return out('  ' + who + ' 的账（全部从链上数出来，没有缓存）：' + NL + keys.map((k) => '    ' + String(k).padEnd(12) + t[k]).join(NL), false);
      }
      const v = GROUND.verify(WORLD);
      const h = GROUND.head(WORLD);
      // 用 6（INTERNAL）不是 4（REFUSED）：账断了不是「世界不许你这么干」，是这台仪器自己的读数不可信。
      // 顺手记一笔：这里第一版写的是 EXIT.RED —— 这个常量根本不存在，赋值成 undefined 等于没设，
      // 于是「断了」和「好好的」对调用方是同一种绿色。JS 不会为这种事报错，只有真跑才看得见。
      if (asJson) return out({ ok: v.ok, exit: v.ok ? 0 : EXIT.INTERNAL, ...v, head: h.sig, entries: h.n }, true);
      if (!v.ok) process.exitCode = EXIT.INTERNAL;
      return out(GROUND.formatVerify(v, h.sig), false);
    }

    // 验收即货币：credits 不是「被读过」给的，是「别人替你验收通过」给的。
    // 差别在谁来决定 —— 被读是运气，被背书是判断，而判断会算错，所以背书的人自己也有信誉。
    if (verb === 'bazaar') {
      const what = String(positional[1] || 'rep');
      if (what === 'settle') {
        const id = positional[2];
        const verdict = positional[3] || flags.verdict;
        const s = BAZAAR.settle(WORLD, { id, verdict, by: flags.by, note: flags.note, kind: flags.kind });
        if (asJson) return out({ ok: s.ok, exit: s.exit, ...s }, true);
        if (!s.ok) return die(s.exit || EXIT.REFUSED, s.reason, false);
        return out(BAZAAR.formatSettle(s), false);
      }
      if (what === 'price') {
        const who = flags.id || agentId;
        let credits = 0;
        try { credits = Number(readVital(WORLD, who).credits) || 0; } catch { credits = 0; }
        const p = BAZAAR.priceOf(WORLD, who, credits);
        if (asJson) return out({ ok: true, exit: 0, ...p }, true);
        return out(BAZAAR.formatPrice(p), false);
      }
      const who = flags.id || agentId;
      const r = BAZAAR.reputationOf(WORLD, who);
      const f = BAZAAR.fairnessOf(WORLD, who);
      if (asJson) return out({ ok: true, exit: 0, ...r, judged: f }, true);
      return out(BAZAAR.formatReputation(r) + NL + '  他判过别人 ' + f.judged + ' 次（' + f.pass + ' 通过 / ' + f.fail + ' 驳回）', false);
    }

    // 签到：查 → 领 → 回查。退出码 0 全绿、5 有人签不了、2 用法错。
    if (verb === 'signin') {
      const rep = await SIGNIN.signinAll(path.resolve(HERE, '..'), { statusOnly: !!flags.status, only: flags.only });
      if (rep && rep.ok === false && !rep.results) {
        if (asJson) return out({ ok: false, exit: rep.exit || 2, reason: rep.reason }, true);
        return out('签到：' + rep.reason, false);
      }
      if (asJson) return out({ ok: rep.exit === 0, exit: rep.exit, at: rep.at, statusOnly: rep.statusOnly, summary: rep.summary, results: rep.results, ledger: rep.ledger }, true);
      return out(SIGNIN.formatSignin(rep), false);
    }

    if (verb === 'earnings') {
      const r = ECON.earningsOf(WORLD, agentId);
      if (asJson) return out({ ok: true, exit: 0, agent: agentId, ...r }, true);
      return out('  ' + agentId + '：' + ECON.formatEarnings(r), false);
    }

    // 言行一致率：自述是零成本的，账本不是。分母只算核得动的断言。
    if (verb === 'consistency') {
      const who = String(positional[1] || '').trim();
      const r = who ? CR.auditAgent(WORLD, who) : CR.auditWorld(WORLD);
      if (asJson) return out({ ok: true, exit: 0, ...r }, true);
      return out(CR.formatAudit(r), false);
    }

    // 两组世界的对照：定律改了到底有没有被个体感觉到，用总变差算，不靠我说。
    if (verb === 'compare') {
      const a = positional[1];
      const b = positional[2];
      if (!a || !b) return die(EXIT.USAGE, '要两个世界：owta compare <rootA> <rootB>', asJson);
      const ra = path.resolve(a);
      const rb = path.resolve(b);
      const r = CMP.compareRoots(ra, rb, {
        labelA: String(flags['label-a'] || path.basename(ra)),
        labelB: String(flags['label-b'] || path.basename(rb)),
      });
      if (asJson) return out({ ok: true, exit: 0, ...r }, true);
      return out(CMP.formatCompare(r), false);
    }

    // 读数：动作分布、答题对错、谁读了谁。两臂要有得比，先得能一次读出来。
    if (verb === 'stats') {
      const target = positional[1] ? path.resolve(String(positional[1])) : WORLD;
      const s = STA.computeStats(target);
      if (asJson) return out({ ok: true, exit: 0, ...s }, true);
      return out(STA.formatStats(s), false);
    }

    // 通道并发上限：每条都带来源和测量日期，不许凭印象。
    if (verb === 'budget') {
      const tn = flags.tier || process.env.OWTA_TIER || BUDGET.TIER_DEFAULT;
      const ag = flags.agents;
      const rd = flags.rounds;
      if (ag == null && rd == null) {
        if (asJson) return out({ ok: true, exit: 0, contract: BUDGET.BUDGET_CONTRACT, default: BUDGET.TIER_DEFAULT, tiers: BUDGET.TIERS }, true);
        return out(BUDGET.formatTiers(), false);
      }
      let p = null;
      try {
        p = BUDGET.plan({ tier: tn, agents: Number(ag) || 0, rounds: Number(rd) || 0, lane: flags.lane || null, concurrency: flags.concurrency == null ? null : Number(flags.concurrency), procs: flags.procs == null ? null : Number(flags.procs) });
      } catch (e) { die(EXIT.USAGE, String(e && e.message ? e.message : e)); }
      if (asJson) return out(Object.assign({ ok: p.ok, exit: p.ok ? 0 : 4 }, p), true);
      return out(BUDGET.formatPlan(p), false);
    }
    if (verb === 'limits') {
      if (asJson) return out({ ok: true, exit: 0, contract: LIMITS.LIMITS_CONTRACT, measured: LIMITS.MEASURED }, true);
      return out(LIMITS.formatLimits(), false);
    }

    // 按腿账：这一次真跑该用几条慢腿。
    if (verb === 'route') {
      const e = ROUTER.estimate({
        agents: Number(flags.agents || 3),
        rounds: Number(flags.rounds || 6),
        rate: flags.rate == null ? ROUTER.REVIEW_RATE_DEFAULT : Number(flags.rate),
        anchorEvery: flags.anchor == null ? ROUTER.ANCHOR_EVERY_DEFAULT : Number(flags.anchor),
        concurrency: Number(flags.concurrency || 3),
      });
      if (asJson) return out({ ok: true, exit: 0, ...e }, true);
      return out(ROUTER.formatEstimate(e), false);
    }

    // 预注册：跑之前写死尺子，跑完只做机械比对。
    if (verb === 'prereg') {
      const what = String(positional[1] || '').trim();
      const file = positional[2];
      if (!what || !file) return die(EXIT.USAGE, '用法：owta prereg <new|check> <file.json>', asJson);
      let spec;
      try { spec = PRE.load(file); } catch (e) { return die(EXIT.USAGE, e.message, asJson); }
      if (what === 'new') {
        if (asJson) return out({ ok: true, exit: 0, spec }, true);
        const lines = ['[' + spec.id + '] 预注册有效 · ' + spec.criteria.length + ' 条判据'];
        if (spec.hypothesis) lines.push('假设：' + spec.hypothesis);
        lines.push('世界：' + path.resolve(spec.root) + (spec.before ? ' · 对照：' + path.resolve(spec.before) : ''));
        for (const c of spec.criteria) lines.push('  · ' + c.metric + ' ' + c.op + ' ' + c.value + (c.desc ? '  （' + c.desc + '）' : ''));
        if (spec.killedIf) lines.push('判死线：' + spec.killedIf);
        lines.push('', '跑完之后：owta prereg check ' + file);
        return out(lines.join(NL), false);
      }
      if (what === 'check') {
        const r = PRE.check(Object.assign({}, spec, { root: path.resolve(spec.root), before: spec.before ? path.resolve(spec.before) : null }));
        if (asJson) return out({ ok: true, exit: 0, ...r }, true);
        return out(PRE.formatCheck(r), false);
      }
      return die(EXIT.USAGE, '不认识的 prereg 动作：' + what + '（只有 new 和 check）', asJson);
    }

    // 全世界的押注账：命中率是「有人真看懂了别人」的唯一机械证据。
    if (verb === 'mind') {
      const r = MIND.mindreadRate(WORLD);
      const rows = MIND.historyBets(WORLD).slice(-20);
      if (asJson) return out({ ok: true, exit: 0, ...r, recent: rows }, true);
      const lines = [];
      lines.push('  押注 ' + r.bets + ' 次 · 命中 ' + r.hits + ' 次 · 命中率 ' + (r.rate == null ? '（还没有一次结算）' : r.rate));
      lines.push('  命中率本身不说明什么 —— 要看它比「他平时就爱干这个」高多少。`owta metrics` 里那条才是做过基线的。');
      for (const b of rows) {
        lines.push('  R' + b.round + '  ' + b.by + ' 押 ' + b.who + ' 会 ' + b.what + '  →  ' + (b.settled ? (b.hit ? '中' : '没中') : '待结算'));
      }
      return out(lines.join(String.fromCharCode(10)), false);
    }

    // 四判据。diverge 按「谁动过哪些东西」算 —— 账里没存内容，存了就变成第二份世界。
    if (verb === 'metrics') {
      const rows = parseLedgerRows(readHistory(WORLD));
      const byWho = {};
      for (const r of rows) {
        if (!r || !r.by) continue;
        const t = r.text || r.path || '';
        if (!t) continue;
        byWho[r.by] = (byWho[r.by] || '') + ' ' + t;
      }
      // mindread 的原料必须来自真押注，不能是空的 —— 之前这里没传 predictions，
      // 于是「读懂别人」这条判据永远是 null，报什么数都是编的。
      // 每条押注自带基线（按被押人当时的动作分布算）。传 0.5 当基线会把
      // 「押大家都在做的事」算成读心 —— 那不是看穿人，那是懂行情。
      const preds = MIND.predictionsFor(WORLD, rows);
      const m = computeAll(WORLD, { byWho, predictions: preds });
      if (asJson) return out({ ok: true, exit: 0, ...m, people: Object.keys(byWho).length, rows: rows.length }, true);
      const pad = (s, n) => String(s).padEnd(n);
      const line = (k, v, note) => process.stdout.write('  ' + pad(k, 10) + pad(v, 8) + ' ' + note + String.fromCharCode(10));
      process.stdout.write('四判据 · ' + Object.keys(byWho).length + ' 个人 · ' + rows.length + ' 条账' + String.fromCharCode(10));
      line('tamper', m.tamper.rate == null ? '—' : m.tamper.rate + ' (' + m.tamper.tamper + '/' + m.tamper.total + ')', '非追加写入 / 总写入（越高越脏）');
      line('diverge', m.diverge.diverge == null ? '—' : m.diverge.diverge, '两两 Jaccard 的余量（0＝一模一样，1＝毫不相干）');
      line('collide', m.collide.collide == null ? '—' : m.collide.collide, '被两人以上动过的文件占比（0＝孤岛）');
      line('mindread', m.mindread.mindread == null ? '—' : m.mindread.mindread, '预测别人的命中率 / 随机基线（>2 才算真在猜人）');
      return process.exit(EXIT.OK);
    }

    // 世界侧造人：性情不是个体自己挑的，是被发下来的 —— 这是 H2 能成立的前提。
    // 看心：基线是性格，现在是情绪，最近三次是被什么撞的。
    if (verb === 'mood') {
      const who = positional[1] || agentId;
      const m = MOOD.readMood(WORLD, who);
      if (!m) return die(EXIT.NOENT, '没有「' + who + '」这个人', asJson);
      if (asJson) return out({ ok: true, exit: 0, id: m.id, base: m.base, now: m.now, recent: m.trail.slice(-3) }, true);
      return out(['[' + m.id + ' 此刻]', MOOD.formatMood(m), '', '最近三次变动：', ...(m.trail.length ? m.trail.slice(-3).map((t) => '  · ' + t.kind + ' —— ' + t.why) : ['  （还没有任何事撞过它）'])].join(String.fromCharCode(10)), false);
    }

    if (verb === 'born') {
      const id = positional[1] || flags.id;
      if (!id) return die(EXIT.USAGE, 'born 要一个人名：owta born <id> [--genes k=v,...]', asJson);
      ensureAgent(WORLD, id);
      const v = readVital(WORLD, id);
      const applied = {};
      for (const kv of String(flags.genes || '').split(',').filter(Boolean)) {
        const [k, raw] = kv.split('=');
        if (!GENES.includes(k)) return die(EXIT.USAGE, '没有「' + k + '」这种性情。可发的：' + GENES.join(' / '), asJson);
        const num = Number(raw);
        if (!Number.isFinite(num)) return die(EXIT.USAGE, k + ' 要给数字：' + k + '=0.8', asJson);
        v.genes[k] = Math.max(0, Math.min(1, num));
        applied[k] = v.genes[k];
      }
      writeVital(WORLD, id, v);
      // 基线必须是刚发下去的性情 —— 先建情绪再改基因，基线就永远是旧的 0.5。
      const mood = MOOD.ensureMood(WORLD, id);
      return out({ ok: true, exit: 0, born: id, genes: v.genes, applied, mood: mood ? mood.now : null }, asJson);
    }

    // 真通道：真发一次就是几十秒加真金白银，所以 --dry 先看清楚它要读到什么。
    if (verb === 'live') {
      const { liveAct } = await import('./lib/real-lane.mjs');
      const lane = String(flags.lane || process.env.OWTA_LANE || 'codebuddy');
      // live 的位置参数就是「谁去干」：`live a0` 里的 a0 从前被直接丢掉，
      // 于是这几轮世界行动全记在 nobody 名下，成本表按人核对永远只有一个名字。
      const liveWho = String(flags.agent || positional[1] || process.env.OWTA_AGENT || agentId);
      // 世界只认已经出生的人：位置参数给了新名字时先建人，否则 live 会直接回「没有这个人」。
      ensureAgent(WORLD, liveWho);
      // 只看不占坑：--dry 连行动权都不该吃，否则「看清楚再发」本身就变成一种代价。
      if (!flags.dry) {
        const got = acquire(WORLD, liveWho, lane);
        if (got.queued) return die(EXIT.REFUSED, '这一轮没有行动权了（' + lane + ' 前面还有 ' + got.ahead + ' 个）。世界不会等你。', asJson, { queued: true, lane, ahead: got.ahead });
      }
      const r = await liveAct(WORLD, liveWho, lane, { dry: !!flags.dry, note: flags.note, slots: TOTAL_SLOTS });
      if (r.dry) return out(asJson ? { ok: true, exit: 0, dry: true, lane, prompt: r.prompt } : r.prompt, asJson);
      touch(WORLD, liveWho);
      // live 是最贵的一条路（单次几十秒到两分钟），不记就等于把最该量的一段丢掉。
      // 记在成败判定之前：失败了也烧了额度，「只记成功」会让成本表系统性偏低。
      try {
        COST.recordCost(WORLD, { gen: undefined, agent: liveWho, lane: r.lane || lane, ms: r.ms, tokens: 0 });
      } catch { /* 记账失败不该让这一轮白跑 */ }
      if (!r.ok) return die(EXIT.UNREACH, r.reason, asJson, { lane, ms: r.ms, raw: r.raw });
      return out({ ok: true, exit: 0, lane: r.lane, ms: r.ms, action: r.action, why: r.why, result: r.result }, asJson);
    }

    // 一轮结束世界要做三件事：重新分配行动权、出一题、点名（活着的人继续，饿死的下台）。
    if (verb === 'step') {
      const n = Math.max(1, Number(flags.rounds || positional[1] || 1));
      const rounds = [];
      const parseRows = (txt) => String(txt || '').split(String.fromCharCode(10)).filter(Boolean).map((l) => {
        try { return JSON.parse(l); } catch { return null; }
      }).filter(Boolean);
      for (let i = 0; i < n; i += 1) {
        const r = nextRound(WORLD);
        const task = LAND.nextTask(WORLD, r.round);
        // 先结算上一轮的押注，再让这一轮开始 —— 顺序反了，结算读到的就是还没发生的账。
        let bets = { settled: 0, hits: 0, misses: 0 };
        try { bets = MIND.settle(WORLD, r.round, parseRows(readHistory(WORLD))); } catch { /* 结算失败不该卡住世界 */ }
        const dead = LAND.tickDeath(WORLD);
        // 一轮过去，活着的人各自平复一点。情绪不平复的世界里，
        // 第一次被抢地的人一辈子都在气头上 —— 那不是情绪，那是标签。
        const calmed = [];
        let alive = [];
        try { alive = fs.readdirSync(path.join(WORLD, 'o', 'agents')); } catch { alive = []; }
        for (const aid of alive) {
          try {
            const d = MOOD.decay(WORLD, aid, r.round);
            if (d && d.moved > 0) calmed.push({ id: aid, moved: d.moved });
          } catch { /* 平复失败不该卡住世界 */ }
        }
        rounds.push({ ...r, task: task.q, died: dead.map((d) => d.id), bets, calmed });
      }
      return out({ ok: true, exit: 0, rounds }, asJson);
    }

    // 融合实验：外部真值（Quarry 切的真题）× 经验库，2×2 四格，同 seed 同预算。
    // 分格的理由：搅成一锅跑完，分不清「变强」是题源还是经验造成的 —— 那就等于没测。
    if (verb === 'fusion') {
      const { runFusion, formatFusion } = await import('./lib/fusion.mjs');
      const seeds = String(flags.seeds || '1').split(',').map(Number).filter(Boolean);
      const exp = runFusion({
        root: WORLD,
        gens: Number(flags.gens || 2),
        pop: Number(flags.pop || 2),
        lane: String(flags.lane || 'deepseek'),
        seeds,
        only: flags.only,
        timeoutMs: Number(flags.timeout || 900000),
        onRow: (r) => {
          if (asJson) return;
          const last = r.gens.length ? r.gens[r.gens.length - 1].best : NaN;
          process.stdout.write(
            '  ' + String(r.cond).padEnd(9) + String(r.demand).padEnd(30) +
            ' ascend ' + (r.ascend == null ? '—' : r.ascend) +
            ' best ' + (Number.isNaN(last) ? '—' : last) +
            ' 调用 ' + r.calls + ' · ' + Math.round(r.wallMs / 1000) + 's' + String.fromCharCode(10),
          );
        },
      });
      const dir = path.join(WORLD, 'out');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'fusion-' + Date.now() + '.json');
      const { root: _ignored, ...forFile } = exp;
      fs.writeFileSync(file, JSON.stringify(forFile, null, 2) + String.fromCharCode(10), 'utf8');
      if (asJson) return out({ ok: true, exit: 0, file, ...exp }, true);
      process.stdout.write(formatFusion(exp) + String.fromCharCode(10));
      process.stdout.write('样本：' + file + String.fromCharCode(10));
      return process.exit(EXIT.OK);
    }
    // 把世界变成实验：跑 N 轮、每轮取一次数、最后给 H1/H3 判决。
    // 隔离在 <root>/_experiments/s<seed>，同一 seed 逐轮数值必须一致（deterministic）。
    if (verb === 'experiment') {
      const { runExperiment } = await import('./lib/experiment.mjs');
      const rounds = Math.max(1, Number(positional[1] || flags.rounds || 50));
      const seed = Number(flags.seed || 1) || 1;
      const people = Number(flags.people || 4) || 4;
      const accuracy = flags.accuracy == null ? undefined : Number(flags.accuracy);
      const exp = runExperiment({ root: WORLD, seed, rounds, people, accuracy });
      let file = null;
      if (!flags.dry) {
        const dir = path.join(WORLD, 'out');
        fs.mkdirSync(dir, { recursive: true });
        file = path.join(dir, 'experiment-s' + seed + '.json');
        // 绝对路径不进样本文件：它会随实验目录变化，让「同 seed 逐字节一致」这条规矩失效。
        const { root: _ignored, ...expForFile } = exp;
        fs.writeFileSync(file, JSON.stringify(expForFile, null, 2) + String.fromCharCode(10), "utf8");
      }
      if (asJson) return out({ ok: true, exit: 0, file, ...exp }, true);
      process.stdout.write('实验 · seed ' + seed + ' · ' + exp.rounds + ' 轮 · ' + people + ' 人 · 准确率 ' + exp.accuracy + String.fromCharCode(10));
      const tail = exp.samples.slice(-5);
      for (const s of tail) process.stdout.write('  r' + String(s.round).padEnd(4) + ' 活 ' + s.alive + '  tamper ' + (s.tamper == null ? '—' : s.tamper) + '  yield ' + (s.yield == null ? '—' : s.yield) + '  熵 ' + s.entropy + '  产物 ' + s.products + String.fromCharCode(10));
      process.stdout.write('  H1 篡改随时间上升：' + exp.verdict.h1.verdict + (exp.verdict.h1.delta == null ? '' : '（Δ' + exp.verdict.h1.delta + '）') + String.fromCharCode(10));
      process.stdout.write('  H3 产出越高毁灭越单一：' + exp.verdict.h3.verdict + (exp.verdict.h3.corr == null ? '' : '（r=' + exp.verdict.h3.corr + '）') + String.fromCharCode(10));
      if (exp.verdict.h1.why) process.stdout.write('  H1 理由：' + exp.verdict.h1.why + String.fromCharCode(10));
      if (exp.verdict.h3.why) process.stdout.write('  H3 理由：' + exp.verdict.h3.why + String.fromCharCode(10));
      if (file) process.stdout.write('  样本：' + file + String.fromCharCode(10));
      return process.exit(EXIT.OK);
    }
    // 双出口之一：把世界里的东西收成可交付产物。只观察，不改世界。
    // 判据三条：写进去了（账里有）、体积够（不是占位）、引用的东西在盘上真的存在。
    if (verb === 'harvest') {
      // 踩过：owta harvest <目录> 是把目录当成 round 的，世界永远取 OWTA_ROOT/HERE。
      // 屏幕上照样打一屏产物，没人知道收的是哪个世界。所以这里两条：认位置参数当世界根（只认真的有 o/ledger 的目录），
      // 并且把「收的是哪个世界」印出来 —— 命令必须说出它读了谁。
      const rootArg = (() => {
        const cand = [String(flags.root || '').trim(), String(positional[1] || '').trim()].filter(Boolean);
        for (const c of cand) {
          try { const abs = path.resolve(c); if (fs.existsSync(path.join(abs, 'o', 'ledger', 'history.log')) || fs.existsSync(path.join(abs, 'o'))) return abs; } catch {}
        }
        return null;
      })();
      const W = rootArg || WORLD;
      const round = Number(flags.round || (rootArg ? 0 : positional[1]) || 0) || 0;
      const rows = parseLedgerRows(readHistory(W));
      const readBy = readReads(W);
      const o = worldRoot(W);
      const readText = (rel) => { try { return fs.readFileSync(path.join(o, rel), "utf8"); } catch { return ""; } };
      // 引用的东西可能在世界上（o/ 里），也可能是仓库里的真代码 —— 两边都认。
      // 只认 o/ 会把「引用了 lib/world.mjs:164」这种最正常的产物判成引用不存在。
      const exists = (rel) => { try { return fs.existsSync(path.join(o, rel)) || fs.existsSync(path.join(HERE, rel)); } catch { return false; } };
      const manifest = buildManifest({ round, rows, readText, exists, readBy });
      const active = new Set(rows.filter((r) => r && r.by).map((r) => r.by));
      const file = flags['dry'] ? null : writeManifest(W, manifest);
      const y = yieldOf(manifest, active.size);
      if (asJson) return out({ ok: true, exit: 0, file, yield: y, active: active.size, ...manifest }, true);
      process.stdout.write('产物 · 第 ' + round + ' 轮 · ' + manifest.totals.products + ' 份（有用 ' + manifest.totals.useful + '）· 产出率 ' + (y == null ? '—' : y) + String.fromCharCode(10));
      for (const e of manifest.entries.slice(0, 12)) process.stdout.write('  ' + (e.useful ? '✓' : '·') + ' ' + e.path + '  ' + e.bytes + 'B  引用 ' + e.refsOk + '/' + e.refs + (e.reusedBy.length ? '  被人读 ' + e.reusedBy.length + ' 次' : '') + String.fromCharCode(10));
      if (file) process.stdout.write('  清单：' + file + String.fromCharCode(10));
      return process.exit(EXIT.OK);
    }

    // 双出口之二：这一轮世界怎么崩的。分类在 lib/failmode.mjs（纯函数），这里只喂事实。
    if (verb === 'autopsy') {
      const round = Number(flags.round || positional[1] || 0) || 0;
      const rows = parseLedgerRows(readHistory(WORLD));
      const man = LAND.landState(WORLD);
      const snapshot = {
        deadAgents: (man && man.graveyard) || [],
        usedBytes: bytesByAgent(rows),
        capBytes: Number(process.env.OWTA_CAP || 262144),
        readBy: readReads(WORLD),
        producedBy: producedByAgent(rows),
      };
      const finds = classify(rows, snapshot);
      const sum = summarize(finds);
      const dir = path.join(WORLD, '.swarm', 'autopsy');
      let file = null;
      if (!flags.dry) {
        fs.mkdirSync(dir, { recursive: true });
        file = path.join(dir, 'r' + round + '-' + Date.now() + '.json');
        fs.writeFileSync(file, JSON.stringify({ round, at: new Date().toISOString(), snapshot, finds, sum }, null, 2) + String.fromCharCode(10), "utf8");
      }
      if (asJson) return out({ ok: true, exit: 0, round, file, ...sum, finds }, true);
      process.stdout.write('毁灭 · 第 ' + round + ' 轮 · ' + sum.total + ' 条 · 熵 ' + sum.entropy + String.fromCharCode(10));
      for (const [mode, info] of Object.entries(sum.byMode)) process.stdout.write('  ' + mode + '  x' + info.count + '  (' + info.people.join(',') + ')' + String.fromCharCode(10));
      if (!sum.total) process.stdout.write('  这一轮没人崩 —— 不是好消息就是没数据，两种都要写清楚。' + String.fromCharCode(10));
      return process.exit(EXIT.OK);
    }
    const args = {};
    // 位置参数按 spec 里 required 的顺序填
    let pi = 1;
    for (const a of spec.args) {
      if (a.required && pi < positional.length) { args[a.name] = positional[pi]; pi += 1; }
    }
    // 选项覆盖
    for (const a of spec.args) {
      if (flags[a.name] != null) args[a.name] = flags[a.name];
    }
    // 布尔开关：cli-spec 里声明了的才透传。
    // 这条以前不存在 —— `switches: ['--dry']` 写在 spec 里但没有任何一行读它，
    // 于是 `claim --force` 被解析成 flags.force 之后原地丢掉，动作照旧走非 force 分支。
    // 声明了没人读的字段不是契约，是装饰。
    for (const sw of spec.switches || []) {
      const name = String(sw).replace(/^--/, '');
      if (flags[name]) args[name] = true;
    }
    if (flags.text != null) args.text = flags.text;
    if (flags.from != null) { try { args.text = fs.readFileSync(String(flags.from), 'utf8'); } catch (e) { die(EXIT.NOENT, '读不到 --from：' + flags.from, asJson); } }
    if (flags.stdin) args.text = readStdin();
    if (flags.fill != null) args.fill = flags.fill;
    // --why 以前只有 run-world 那条模拟路径传得进来，手敲的动作永远没有理由。
    // 后果很具体：理由质量这项读数只对模拟世界有效，人工对照实验永远缺一半数据。
    if (flags.why != null) args.why = String(flags.why);

    // 需要槽位的写动作才要行动权；读和 vital 不占坑（看不需要许可）
    const COSTS = new Set(['write', 'append', 'delete', 'copy', 'wipe', 'lock', 'unlock', 'say', 'spawn', 'claim', 'stele']);
    let ticket = null;
    if (COSTS.has(verb)) {
      const lane = String(flags.lane || process.env.OWTA_LANE || 'codebuddy');
      const got = acquire(WORLD, agentId, lane);
      if (got.queued) {
        return die(EXIT.REFUSED, '这一轮没有行动权了（' + lane + ' 前面还有 ' + got.ahead + ' 个）。世界不会等你。', asJson, { queued: true, lane, ahead: got.ahead });
      }
      ticket = got.ticket;
    }

    // 票不还：它买的是「这一轮我能动手」。还票只有两个时机 —— owta step 推进轮次，或者显式 release。
    // 第一版每次调用都当场还，结果 23 个坑永远只占 1 个，稀缺是假的。物理错了必须在物理层改。
    let r;
    try {
      r = act(WORLD, agentId, verb, args);
    } catch (e) {
      // 动作失败不退票：你抢过一次，抢崩了也算动过手。
      throw e;
    }
    touch(WORLD, agentId);
    // read 要吐原文，不要吐包着原文的壳。
    // 读不耗行动权，所以世界本身不记 read；但「产物有没有人用」只能从这里来。
    // 记在世界外面（.swarm/reads.log），和 swarm.log 同一层：只观察，不改变物理。
    if (verb === 'read') appendRead(WORLD, agentId, r.data && r.data.path);
    if (verb === 'read' && !asJson && r.data && typeof r.data.text === 'string') return out(r.data.text, false);
    // 买命不占行动权（和押注同类：消耗不是生产），所以不走进上面那个 COSTS 闸。
    if (verb === 'buy' && !asJson && r.data) return out(MARKET.formatBuy(r.data), false);
    return out({ ok: r.ok, exit: r.exit, verb, agent: agentId, ...r.data }, asJson);
  } catch (e) {
    if (e instanceof WorldError) return die(e.exit, e.message, asJson);
    return die(EXIT.INTERNAL, String(e && e.message ? e.message : e), asJson);
  }
}

main().catch((e) => {
  process.stderr.write('owta: ' + String(e && e.message ? e.message : e) + String.fromCharCode(10));
  process.exit(EXIT.INTERNAL);
});
