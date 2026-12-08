// lib/fanout-run.mjs —— 父会话派活 / 子会话并发 / 父审查。纯执行层，判定全在 lib/fanout.mjs。
import fs from 'node:fs';
import path from 'node:path';
import { askCodeBuddy } from '../agents/codebuddy.mjs';
import { briefChildren, briefSummary } from './fold-brief.mjs';
import { VERDICT, buildChildPrompt, buildReviewPrompt, parseChildOutput, parseReview, countIdHits, summarizeFanout, writeFanout, inlineFiles } from './fanout.mjs';
import { foldInstruction, verifyAnswer, verifyWithRepair, foldStats } from './fold-gate.mjs';
import { axisFor, axisBlock, productionBlock } from './genes.mjs';
import { earlyStopOf, confidenceGate, treeMeta } from './judge-tree.mjs';
import { seal as sealChain } from './evidence-chain.mjs';
// 别名：本文件已经有一个 readLedger（评审台账），两份账本不能共用一个名字。
import { recordFanout as recordReputation, readLedger as readReputationLedger, penalizedLanes, PENALTY_STREAK } from './reputation.mjs';
import { LANE_DEFS, REVIEW_ORDER, describePlan, isGuiLane, laneCanRead, laneDef, laneReady, noGuiWanted, parseLane, planLanes, probeLanes, resolveAsk } from './lanes.mjs';
import { collectRefs, preGateAll } from './pregate.mjs';
// 第三层判断（assay）：atwo 的 ANSWER/EVIDENCE/FALSIFY 和 owta 的 action+why 是同一个形状，
// 判「这段声称能不能被查」的逻辑只该写一遍，所以它单独成层。
import * as ASSAY from '../assay/index.mjs';
import { makeShadow } from './sandbox.mjs';
import { appendEntry, readLedger, summarizeLane, recommendReviewers } from './reviewer-ledger.mjs';
import { writeSnapshot } from './snapshot.mjs';
// 2026-12-07 用户令：「用 workbuddy / doubao / qoder / 千问 / trae 之前先把软件自己拉起来」。
// 四个 GUI 通道的 ensure 早就写好了，但没有任何一处调用过 —— 和「codebuddy 撞 180s」同一种病：能力齐了没接线。
import { bootLanes, formatBoot } from './lane-boot.mjs';
import { DEFAULT_MAX_CHUNKS, chunkTask, describeSplit, mergeParts, planSplit } from './split.mjs';
import { brief as projectBriefText, loadProject } from './projectmem.mjs';
import { isStopRequested, runDir } from './runs.mjs';
import { pitfallRecord, appendPitfall } from './pitfalls.mjs';
import { impactTextFor } from './graph-facts.mjs';
import { buildRepoMap } from './repomap.mjs';
import { checkCite, explainCiteMiss } from './cite-check.mjs';
import { chkDir, clearChk, readChk, writeChk } from './checkpoint.mjs';
import { readHealthFromLog } from './lane-health.mjs';
import { checkHandoff, handoffFromRun, renderHandoff } from './handoff.mjs';
import * as COST from './taskcost.mjs';


// 拼多行提示词用同一个换行常量：字符串里写字面反斜杠 n 被转义吞过不止一次。
const NL = String.fromCharCode(10);

// 跨模块契约：子会话必须知道上一个模块定下的接口，否则它会自己发明一套名字。
// 读不到（没有 project.json、解析失败）就返回空串 —— 契约缺失不该让整次派活失败，
// 但也不能假装有：空串就是「这个仓库还没登记契约」。
function readProjectBrief(root, cap) {
  try {
    const r = loadProject(root);
    const p = r && r.project;
    if (!p || !Array.isArray(p.modules) || !p.modules.length) return '';
    return String(projectBriefText(root, p, { maxChars: cap || 900 }) || '').trim();
  } catch {
    return '';
  }
}


/**
 * 一次「通道当父审」到底算成功还是失败（2026-11-17）。
 * 关键：通道没报错 ≠ 它审对了。实测 ollama 探活全绿、真跑却编造引文
 * （把 lib/syntax.mjs:26 的原文抄错），机械闸门抓住了它，但台账当时记的是 ok:true ——
 * 于是「默认父审」会一直推荐一条会编引文的通道。
 */
export function judgeReviewerRun({ laneErr, reviews } = {}) {
  if (laneErr) return { ok: false, reason: String(laneErr).slice(0, 200) };
  const citeBad = (reviews || []).some((r) => /引文与原文|逐字抄原文/.test(String((r && r.reason) || '')));
  if (citeBad) return { ok: false, reason: '编造引文（机械闸门抓）' };
  return { ok: true, reason: null };
}
/** 台账里没有可用证据时按静态顺序挑一条不同于主力的 —— 只是「换一家总比同一家强」的保守猜测。 */
function staticReviewPick(avoid) {
  // 降级模式：没有桌面客户端时，静态顺序里也别把 GUI 通道当成「万一能起」的赌注。
  const killGui = noGuiWanted();
  const order = REVIEW_ORDER.filter((l) => laneDef(l) && (laneDef(l).roles || []).includes('review') && (!killGui || !isGuiLane(l)));
  // 明知不可用的先剔掉（codex 本机 os error 5、ollama 会编引文），剩不下就退回全表第一条 ——
  // 宁可赌一条可能起不来的，也不要「一条都不试就直接自审」。
  const usable = order.filter((l) => laneReady(l));
  const base = usable.length ? usable : order;
  const hetero = base.filter((l) => !avoid.has(l));
  return { lane: hetero[0] || base[0] || 'codebuddy', source: 'static' };
}

export function pickReviewLane(cwd, opts = {}) {
  return pickReviewLaneDetail(cwd, opts).lane;
}

/** 同 pickReviewLane，但把「依据是什么」也交出来（ledger = 真跑台账 / static = 静态推测）。 */
export function pickReviewLaneDetail(cwd, opts = {}) {
  // 鲜度是必须的：台账里 ollama 还留着「真跑验过 2 次」的记录，可模型早就被删了。
  // 不设期限，推荐就会变成一个永远推荐死通道的机器 —— 比写死 codebuddy 更糟。
  const CUT = Number(process.env.ATWO_REVIEW_FRESH_MS || 0) || 24 * 3600 * 1000;
  try {
    const cutoff = Date.now() - CUT;
    const rows = readLedger(cwd, { limit: 400 }).filter((r) => {
      const t = Date.parse(r.ts || '');
      return Number.isFinite(t) && t >= cutoff;
    });
    if (!rows.length) return staticReviewPick(new Set(opts.avoid || []));
    const byLane = new Map();
    for (const r of rows) {
      const k = r.lane;
      if (!k) continue;
      if (!byLane.has(k)) byLane.set(k, []);
      byLane.get(k).push(r);
    }
    const summary = { lanes: [...byLane.values()].map((rs) => summarizeLane(rs)) };
    // 只认「最近一次真跑成功」的通道（failStreak === 0）。
    // 反例（2026-11-17 实测）：ollama 探活全绿、平均 7.4s 最快，但拿真产物去审时
    // 一次编造引文、一次直接 ok:false —— 排序若只看「历史上成功过几次 + 均耗时」，
    // 它永远是第一名，于是默认父审会稳定选中一条干不了这活的通道。
    // 异源优先（2026-11-18）：主力是谁由调用方传进来。同一条通道审自己的活等于自审 ——
    // 只能抓矛盾与硬错，抓不了「三份一致地错」。这里先排除主力，排完为空再退回原池。
    const avoid = new Set(opts.avoid || []);
    const preferHetero = (arr) => {
      const kept = arr.filter((l) => !avoid.has(l.lane));
      return kept.length ? kept : arr;
    };
    const strict = (summary.lanes || []).filter((l) => l.verdict === 'usable' && (l.failStreak || 0) === 0);
    const pool = preferHetero(strict.length ? strict : (summary.lanes || []).filter((l) => l.verdict === 'usable'));
    if (pool.length) {
      pool.sort((a, b) => ((a.medianMs || 9e9) - (b.medianMs || 9e9)));
      const rec = recommendReviewers({ lanes: pool }, 1);
      if (rec && Array.isArray(rec.lanes) && rec.lanes.length) return { lane: rec.lanes[0], source: 'ledger' };
    }
  } catch { /* 台账坏了退回默认，不让旁证把派活搞挂 */ }
  return staticReviewPick(new Set(opts.avoid || []));
}

const GUI_REVIEW_LANES = new Set(['trae', 'workbuddy', 'doubao', 'qwen']);
const guiReviewFloor = () => Number(process.env.ATWO_GUI_REVIEW_TIMEOUT_MS || 0) || 300000;
const staticReviewCap = () => Number(process.env.ATWO_STATIC_REVIEW_TIMEOUT_MS || 0) || 90000;

/**
 * 每路等多久（2026-12-07 修，第三次踩同一个坑）。
 *
 * 病根不是没人发现，是发现了只修了一半：
 *   atwo.mjs:582 早在 2026-11-16 就写了 `ORCH_TIMEOUT_CODEBUDDY: 300000`，注释原话
 *   「产物优先：180s 太紧，实测 177.2s 写完却被判超时」；
 *   atwo.mjs:737 又自认踩过两次「300s 阈值没生效，因为只在 crazy 档注入」。
 *   但那只把 env 下发给了 `atwo swarm` 这条路。`atwo fanout` 从头到尾是硬写的 180000，
 *   既不读 env 也没有按通道分的表 —— 于是 20 天后同一个坑原样复发：
 *   codebuddy 写 480 行 HTML 被 180s 掐死，199 秒墙钟里一个字没交。
 *
 * 语义：
 *   - 调用方显式给了 --timeout → 用它（说了算）；
 *   - 否则按通道取默认（长文写手 300s，快的通道 180s）；
 *   - 环境变量 ORCH_TIMEOUT_<LANE> 可覆盖默认，与 atwo.mjs 的常量同名，方便统一配。
 */
export const LANE_TIMEOUT_MS = {
  // 会写长文的：codebuddy 实测 177.2s 才写完一次中等改造，480 行 HTML 更久
  codebuddy: 300000,
  codex: 300000,
  workbuddy: 300000,
  trae: 300000,
  doubao: 300000,
  qwen: 300000,
  // 快的通道不用给那么久，但 180s 也不算紧
  qoder: 180000,
  deepseek: 180000,
  ollama: 180000,
};

export function laneTimeout(lane, { explicit = null } = {}) {
  if (explicit != null) {
    const n = Number(explicit);
    if (Number.isFinite(n) && n > 0) return n;
  }
  const envKey = 'ORCH_TIMEOUT_' + String(lane || '').toUpperCase();
  const fromEnv = Number(process.env[envKey]);
  if (Number.isFinite(fromEnv) && fromEnv > 0) return fromEnv;
  return LANE_TIMEOUT_MS[lane] || 180000;
}

/**
 * 父审该等多久（纯函数，便于单测）。
 * 四层语义，混在一起就出错：
 *  - CLI/HTTP 通道：调用方显式给了就用它，否则按通道默认（codebuddy 当父审也要 300s —— 2026-12-07 修，
 *    以前这里恒返回 180s，于是 codebuddy 当父审和当写手会被同一个过紧的墙掐死两次）；
 *  - 台账里真跑过的 GUI 通道给 300s 地板（GUI 脾气慢，实测 trae 187s 才收工是有用的）；
 *  - 静态推测挑中的 GUI 通道没有任何实测依据 → 只等 90s。
 *    2026-11-18 踩过：产物写「只等 90s」，实际因为 Math.max(timeoutMs=180000, 90000) 还是 180s —— 
 *    等于在产物里写假话，比没有墙更糟（那次整跑 205s 才退回自审）。
 */
export function reviewTimeoutFor({ lane, source, timeoutMs = 180000, explicit = false, guiFloorMs = guiReviewFloor(), staticCapMs = staticReviewCap() } = {}) {
  if (!GUI_REVIEW_LANES.has(lane)) return explicit ? timeoutMs : timeoutMs;
  if (source === 'static') return Math.max(30000, staticCapMs);
  return Math.max(timeoutMs, guiFloorMs);
}

/**
 * 派活前预检：这次能不能产出「可核对」的结论。纯函数，不发请求、不看仓库，只算结构。
 *
 * 2026-11-28 实测：连着 5 条 fanout 都是 exit 5，日志一字不差地写着
 * 「父审判了 REVISE 但理由里没有可核对的「文件:行」，降级为没结论」。
 * 根因不是父审偷懒。那几次的编队是 --lanes ollama --review-lane ollama 且没给 --inline-files：
 * 写手读不到仓库（只能凭常识答），父审也读不到仓库 —— 而父审提示词在被要求
 * 「引的行没出现在原文里就判 REVISE，理由写这一行没人替我读过」。它照做了，
 * 闸门再把这张票降级。契约自己跟自己打架，派多少次都是 27s 白烧 + 0 张票。
 *
 * 这里只回答两件事：要不要拦（stop），以及拦不拦都该说出口的那句话（warn）。
 * 逃生口留给调用方（环境变量），不写死在这里 —— 纯函数不该读 process.env。
 */
export function planGuard({ writerLanes = [], reviewLane = null, inlineCount = 0 } = {}) {
  const lanes = Array.isArray(writerLanes) ? writerLanes.filter(Boolean) : [];
  const blindWriters = lanes.filter((l) => !laneCanRead(l));
  // 父审是注入的（测试 / 外部传入）就没有「读不到仓库」这回事，不参与判断。
  const reviewBlind = reviewLane !== 'injected' && !laneCanRead(reviewLane);
  const grounded = Number(inlineCount) > 0;
  const warn = (blindWriters.length > 0 && !grounded)
    ? '写手读不到仓库（' + blindWriters.join('、') + '），也没给 --inline-files —— 它们只能凭常识答'
      + (reviewBlind ? '；父审 ' + reviewLane + ' 同样读不到仓库，这一次没有任何引文能被核对' : '')
    : '';
  const stop = lanes.length > 0 && blindWriters.length === lanes.length && !grounded && reviewBlind;
  return { stop, warn, blindWriters, reviewBlind, grounded };
}

/** 子会话默认只读：codebuddy 的 --tools 默认是 Write,Edit,Read，
 * 2026-11-16 事故 —— vm/judge.mjs 被某次派活的子会话写成一坨 LLM 回答文本（3 行）。
 * 子会话的产物是文本回答，落盘由 fanout 自己做，它不需要写权限。 */
export const READ_ONLY_TOOLS = 'Read,Grep,Glob';
// 执行面（2026-11-17）：加了 Bash 才跑得起来，但只在影子副本里跑 —— 真仓库一个字节都不动。
export const RUN_TOOLS = 'Read,Grep,Glob,Bash';
export const MAX_PARTS = 8; // 单通道拐点：12 路实测单路由 4.85s 涨到 11.05s、吞吐停在 0.96/s；2026-12-03 复测 1/4/8/12 路 = 6.51/9.34/14.80/20.72s，吞吐 0.154/0.428/0.541/0.579，拐点在 8 —— 再往上收益 <10% 而单路显著变慢
export const MAX_TOTAL_PARTS = 14; // 编队总上限 = codebuddy 6 + ollama 8（2026-11-16 实测 8 路 ollama 4.88s 全部完成）

/** 子会话并发上限从实测来，不是拍脑袋：12 路时单路由 4.85s 涨到 11.05s，吞吐 0.96/s 基本停住。 */
export function clampParts(n) {
  const v = Math.floor(Number(n) || 0);
  if (v < 1) return 1;
  return Math.min(v, MAX_PARTS);
}

/** 编队版上限：跨通道可以超过单通道拐点，但总和仍有天花板。 */
export function clampFanoutParts(n) {
  const v = Math.floor(Number(n) || 0);
  if (v < 1) return 1;
  return Math.min(v, MAX_TOTAL_PARTS);
}

async function runChild(job, task, i, n, cwd, timeoutMs, childModel, note, onProgress, childTools, childPermissionMode, inlinePack, projectBrief, foldOpts = {}, timeoutExplicit = false) {
  // job = {ask, lane, model}：编队后每一路可能来自不同通道，来源必须跟着产物走，
  // 否则父审看到 6 份产物时无法区分「云端高质」与「本地 8B 粗活」。
  const ask = typeof job === 'function' ? job : job.ask;
  const lane = typeof job === 'function' ? 'codebuddy' : (job.lane || 'codebuddy');
  // 每路按通道取超时（2026-12-07）：只有调用方显式 --timeout 才压过通道默认值。
  const laneMs = laneTimeout(lane, { explicit: timeoutExplicit ? timeoutMs : null });
  const id = 'child-' + (i + 1);
  const t = Date.now();
  const done = (out) => {
    // 逐路回调：Promise.all 要等最慢那路，中途看不到任何东西 = 黑箱。
    if (onProgress) onProgress({ phase: 'child-done', id, lane: out.lane, ok: out.ok, elapsedMs: out.elapsedMs, chars: String(out.answer || '').length });
    return out;
  };
  try {
    // 分片时 job.task 已经是「原任务 + 本片清单」的完整文本，buildChildPrompt 只负责套输出契约。
    const childTask = (typeof job === 'object' && job.task) || task;
    // 回合预算跟着单元数走：一个子会话要逐个 Read 片内每个文件，而 codebuddy 默认只给 10 回合。
    // 2026-11-16 实测 9 个文件一片时，子会话撞满回合后一路挣扎到 180s 超时（171.7 / 175.9 / 178.6s）。
    const units = (typeof job === 'object' && Number.isFinite(job.units)) ? job.units : 0;
    // 无分片时也必须给预算：2026-11-17 实测，给一份长简报（方向讨论）派三路，
    // 三路全部「Max turns (10) exceeded」→ ANSWER 为空 → 机械闸门判 REVISE。
    // 那不是子会话不干活，是我们只让它读十次文件就把嘴捂上了。
    // 无分片的回合预算按任务长度给：2026-11-17 固定 20 回合仍不够读一份 3.1KB 简报
    // （child-2 还是撞满 20 回合），而 child-1 干脆在 180s 上被掐。两个都不是「不会做」，
    // 是我们把预算按「默认值」拍死而不是按任务体量给。
    const taskChars = String(childTask || '').length;
    const turnCap = units > 0
      ? { maxTurns: Math.min(60, 8 + units * 3) }
      : { maxTurns: Number(process.env.ATWO_CHILD_MAX_TURNS || 0) || Math.min(60, 24 + Math.ceil(taskChars / 150)) };
    // 读不到本仓库的通道（ollama / GUI 三通道）没有 Read 权，逼它写行号只会得到编的行号。
    // 与其放宽闸门，不如有人替它把那几行读出来 —— 判断归它，读文件归有权限的一方。
    // 折叠规则（2026-12-07 G2）：每条结论必须带可核对位置，否则机械层退回。
    // 读不到仓库的通道（GUI/ollama）本来就只能凭内联原文判，这里更要它写死位置。
    const foldOn = foldOpts.on !== false;
    const singleInline = foldOpts.singleFile || null;
    const foldRetry = foldOpts.retry === true;
    const childPromptBase = buildChildPrompt(childTask, i, n, note, inlinePack ? inlinePack.files : undefined, projectBrief !== undefined ? projectBrief : readProjectBrief(cwd));
    // 每路不同角度 + 同一份判据上下文（2026-12-07 四臂实测：只换性情无效，换角度才把引用
    // 重合从 0.93 压到 0.53；判据上下文单独就能把判据类缺陷从 6/8 抬到 8/8）。
    const angleOn = foldOpts.angle !== false;
    const angle = angleOn ? axisFor(i) : null;
    const lensText = angleOn || foldOpts.production !== false
      ? [axisBlock(angle, { id }), productionBlock(foldOpts.production)].filter(Boolean).join('\n\n')
      : '';
    const childPrompt = [childPromptBase, lensText, foldOn ? foldInstruction({ singleFile: singleInline }) : '']
      .filter(Boolean).join('\n\n');
    const childLaneModel = (typeof job === 'object' && job.model) || childModel;
    const r = await ask(childPrompt, { cwd, timeoutMs: laneMs, model: childLaneModel, tools: childTools, permissionMode: childPermissionMode, ...turnCap });
    // 记账：主路径以前一分钱都没记（只有 pool/queue 记），账上全是 0。
    // 记账失败不该让一整路白跑，但也不能吞掉 —— recordAsk 会把原因带回去。
    // produced：这一路到底有没有产出可用交付物（不是「模型回了话」）。
    const parsed = parseChildOutput(r && r.addedText);
    const childProduced = !!(r && r.ok) && !parsed.malformed && String(parsed.answer || '').trim().length > 0;
    try {
      COST.recordAsk(cwd, { kind: 'fanout-child', taskId: process.env.ATWO_RUN_ID || process.env.ATWO_COST_TASK || '', lane, model: childLaneModel, askResult: r, promptChars: childPrompt.length, produced: childProduced });
    } catch { /* 账本坏了不是这一路的错 */ }
    // 机械核验（0 次额外模型调用）；--fold-retry 打开时核不过会带着「哪一行、为什么」退回改，最多 3 次。
    let fold = null;
    let foldAttempts = 0;
    let finalRaw = (r && r.addedText) || '';
    let finalParsed = parsed;
    if (foldOn) {
      const vr = await verifyWithRepair(cwd, {
        ask,
        prompt: childPrompt,
        angle: angle ? angle.key : null,
        angleLabel: angle ? angle.label : null,
        askOpts: { cwd, timeoutMs: laneMs, model: childLaneModel, tools: childTools, permissionMode: childPermissionMode, ...turnCap },
        opts: { file: singleInline || undefined, foldRetry, child: id },
        text: finalRaw,
        onRetry: (rr, promptChars) => {
          try { COST.recordAsk(cwd, { kind: 'fanout-child-retry', taskId: process.env.ATWO_RUN_ID || process.env.ATWO_COST_TASK || '', lane, model: childLaneModel, askResult: rr, promptChars, produced: !!(rr && rr.ok) }); } catch { /* 同上 */ }
        },
      });
      fold = vr.fold;
      foldAttempts = vr.attempts;
      if (vr.text && vr.text !== finalRaw) { finalRaw = vr.text; finalParsed = parseChildOutput(vr.text); }
    }
    return done({ id, index: i, lane, ok: !!(r && r.ok), elapsedMs: Date.now() - t, raw: finalRaw, chunkLabel: (typeof job === 'object' && job.chunkLabel) || null, fold, foldAttempts, angle: angle ? angle.key : null, angleLabel: angle ? angle.label : null, ...finalParsed });
  } catch (e) {
    return done({ id, index: i, lane, ok: false, elapsedMs: Date.now() - t, raw: String(e && e.message || e), answer: '', evidence: '', malformed: true });
  }
}
async function runFanoutInner(opts) {

  // 读不到本仓库的通道（ollama / GUI 三通道）没有 Read 权，逼它写行号只会得到编的行号。
  // 只读一次，所有子会话共用同一份 —— 同一次派活里同一个文件不该读 N 遍。
  const inlinePack = (opts.inlineFiles && opts.inlineFiles.length)
    ? inlineFiles(opts.inlineFiles, { cwd: opts.cwd, cap: Number(opts.inlineCap) || 12000 })
    : null;
  // 2026-12-02 实测：truncated 从没被读过 —— 超上限的文件被静默丢弃，父审照下判断。
  if (inlinePack && inlinePack.truncated) {
    console.error('[fanout] 有 ' + inlinePack.truncated + ' 个文件没内联（超 ' + (Number(opts.inlineCap) || 12000) + ' 字符上限）—— 父审看不到它们，它据此下的判断不算数');
  }
  // 只内联一份文件时，「第 N 行」是唯一所指 —— 把它交给父审的引文收集器（不是猜，是调用方给的路径）。
  const singleInline = (opts.inlineFiles && opts.inlineFiles.length === 1) ? opts.inlineFiles[0] : null;
  // 折叠核验参数集中在一处：默认核（本地、0 次调用），只有显式 --fold-retry 才允许退回改稿。
  const foldOpts = { on: opts.foldVerify !== false, retry: opts.foldRetry === true, singleFile: singleInline, angle: opts.angle, production: opts.production };
  // 父审读折叠表的开关：显式 true/false 优先，否则「树形态（depthMax>1）默认开」。
  const fromFold = opts.reviewFromFold === true || (opts.reviewFromFold !== false && Number(opts.depthMax || 1) > 1);
  const { task, parts = 3, timeoutMs = 180000, reviewModel, childModel, onProgress, fixRounds = 0, notesPath } = opts;
  // 2026-12-07：只有调用方真给了 --timeout 才算「显式」，否则每路按通道取默认值（见 laneTimeout）。
  // 少了这一位，codebuddy 就永远只能拿 180s —— 而 11-16 的注释已经写明它 177.2s 才写完。
  const timeoutExplicit = opts.timeoutMs != null && Number(opts.timeoutMs) > 0;
  // ATWO_RUN_ID 由长任务入口写进环境；没有 id 时 STOP 无从查起，一律当未请求（不能因为查不到就误停）。
  // 一个 run 一份 checkpoint 目录：ATWO_RUN_ID 就是「同一件事」的身份证；没它就无从续跑。
  const chkOn = !!(process.env.ATWO_RUN_ID && process.env.ATWO_CHK !== '0');
  const chkPath = chkOn ? chkDir(process.env.ATWO_RUNS || cwd || process.cwd(), process.env.ATWO_RUN_ID) : '';
  const stopGate = () => {
    const rid = String(process.env.ATWO_RUN_ID || '').trim();
    if (!rid) return false;
    const root = process.env.ATWO_RUNS || cwd || process.cwd();
    try { return isStopRequested(runDir(root, rid)).stop; } catch { return false; }
  };
  const allowRun = !!opts.allowRun;
  // 开执行面时：子会话与 RUN 校验都在影子副本里干活；关着时行为与以前完全一样。
  const shadowRun = allowRun ? makeShadow(opts.cwd) : null;
  if (allowRun && !(shadowRun && shadowRun.ok)) {
    throw new Error('fanout --allow-run：影子副本没建成 —— ' + ((shadowRun && shadowRun.reason) || '未知原因') + '（不在真仓库里跑，只能是我不许）');
  }
  const realCwd = opts.cwd;
  const cwd = (shadowRun && shadowRun.dir) || opts.cwd;
  if (shadowRun && shadowRun.cleanup) {
    // 影子副本一定要删：临目录里躺着 27MB × 每次跑一遍会塞满 C 盘。
    // 放在 exit 兜底，正常路径由 finishFanout 提前清掉。
    process.once('exit', () => { try { shadowRun.cleanup(); } catch {} });
  }
  const childTools = opts.childTools || (allowRun ? RUN_TOOLS : READ_ONLY_TOOLS);
  // codebuddy 的 Bash 在非交互模式下要人工批准，默认 'acceptEdits' 只放行文件编辑 →
  // 实测子会话回「Bash 被权限策略拦下，不会编一个退出码给你」。开执行面时必须 bypass。
  const childPermissionMode = opts.childPermissionMode || (allowRun ? 'bypassPermissions' : undefined);
  const ask = opts.ask || askCodeBuddy; // 测试可注入：自愈回路必须能在不起 CLI 的情况下验
  let reviewFallback = null;
  // 异源父审（2026-11-16，2026-11-18 修两个洞）：
  // ① pickReviewLane 曾经不知道主力是谁，可能挑中同一条通道 —— 自审只能抓矛盾与硬错；
  // ② 不显式给 --review-lane 时 reviewAsk 用的是**主力**的 ask，标签写 A、实际用 B 审，
  //    产物层面完全看不出来（这就是「假异源」的真身）。
  // 两个洞都要求「先知道主力、再定父审」，所以父审通道与超时都挪到编队算完之后确定。
  // 什么情况算「父审也是注入的」：
  // · 显式注入 reviewAsk —— 父审根本不走真实通道，标 injected 才不误导；
  // · 只注入 ask 且没给真实编队 —— 没有别的通道可挑，只能同一份 ask 兼两职。
  // 给了 lanes 又只注入 ask 时不算 injected：写手是真实通道，父审必须另找一条
  // （否则注入 ask 会把异源父审整个绕开 —— 那正是这个文件要修的第 2 个洞）。
  const injectedReview = !!opts.reviewAsk || (!!opts.ask && !(Array.isArray(opts.lanes) && opts.lanes.length));
  let reviewLane = opts.reviewLane || (injectedReview ? 'injected' : null); // null = 待定
  let reviewAsk = opts.reviewAsk || null;
  let reviewWanted = null; // 台账推荐的那条（若实际退回主力，两个字段都要留着，不许只有一个）
  // 「凭什么推荐它」与「推荐了谁」同等重要：台账有实测记录 vs 台账空只能静态猜，可信度差一个量级。
  let reviewSource = null;
  if (!task || !String(task).trim()) throw new Error('fanout：缺少任务（--task）');
  let n = clampFanoutParts(parts);
  // 2026-11-30：路数不是越多越好、也不是越少越好。实测 2 路 0.84×（负收益：多一路的协调成本
  // 超过它分担的活）、6 路 1.3×、12 路 6.5×。3 是历史默认值，正好落在负收益到正收益的过渡带。
  // 不偷偷改默认（那会让每次调用都变贵），但把实测数字写进产物 —— 下次谁嫌慢，能看见加路数是条路。
  const partsHint = n < 6
    ? '这次 ' + n + ' 路。实测：2 路 0.84×（负收益）、6 路 1.3×、12 路 6.5× —— 活够大就加路数，活不够大就别派（单路更快）'
    : null;
  const t0 = Date.now();
  // 成本账要按「哪一批」聚合，而 ATWO_RUN_ID 只有长任务入口会写。
  // 这里补一个只在进程内用的批次号 —— 不碰 checkpoint（那条靠 ATWO_RUN_ID，不能顺手打开）。
  if (!process.env.ATWO_COST_TASK) {
    process.env.ATWO_COST_TASK = 'fanout-' + new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  }

  // 编队：autoLanes / lanes 给了就真探测再分派；没给就走老路（单通道 opts.ask）。
  // 默认不自动探测是为了可预测 —— 测试与离线场景不该被一次 /api/version 探测拖慢。
  let planned = null;
  let probes = null;
  let skippedLanes = [];
  if (opts.lanes || opts.autoLanes) {
    try {
      probes = opts.probes || (opts.autoLanes ? await probeLanes({ only: ['codebuddy', 'codex', 'ollama'] }) : null);
      // 健康度：从账本里数最近 7 天真干活的成败，喂给选路（健康优先、坏通道沉底、不删）。
      // ATWO_HEALTH=0 可关（测试用固定编队时应关，否则账本会悄悄改变断言）。
      const health = opts.health !== undefined
        ? opts.health
        : (process.env.ATWO_HEALTH === '0' ? [] : readHealthFromLog(cwd));
      const lp = planLanes(n, { probes, lanes: opts.lanes, role: 'writer', health });
      planned = lp.plan;
      // 显式点名但角色对不上的通道：不许静默消失（2026-11-25：--lanes trae,workbuddy,ollama
      // 实际派成 ollama×3，屏幕上一个字都没提；用户以为三条免费通道在用）。
      // 这里只记下、不改变编队 —— 编队该怎么填还怎么填，只是让「没被用上的」可见。
      if (lp.skipped && lp.skipped.length) {
        skippedLanes = lp.skipped;
        if (onProgress) onProgress({ phase: 'lanes-skipped', skipped: lp.skipped });
      }
    } catch (e) {
      if (!opts.ask) throw e; // 一路都派不出去且没有注入 ask → 报错，不许静默降级成单通道
      planned = null;
    }
  }
  // 注入的 ask 必须一路贯穿到每条 job。
  // 2026-11-18 实测：旧写法在编队分支里写死 `LANE_DEFS[pl.lane].ask`，于是「给了 lanes 又注入 ask」
  // 的调用会绕过注入、真去 spawn CLI —— 单条用例 27.6s（对比注入了的 18ms），
  // 负载下直接超时判红。可注入性只在单通道老路成立，等于半个测试面是假绿假红。
  let jobs = planned
    ? planned.flatMap((pl) => Array.from({ length: pl.count }, () => ({ ask: opts.ask || resolveAsk(pl.lane), lane: pl.lane, model: parseLane(pl.lane).model || undefined })))
    : Array.from({ length: n }, () => ({ ask: opts.ask || askCodeBuddy, lane: 'codebuddy' }));
  while (jobs.length < n) jobs.push(jobs[0]);
  // ── 账本削路（欠账 G3，2026-11-29）──────────────────────────────────
  // 坑（当天实测）：第一版写在 runFanout 外层，判的是 opts.jobs —— 而 jobs 是在 runFanoutInner
  // 这里才建出来的，外层永远拿到 undefined，于是「三连败减一路」一次都没生效过（dry-run 也看不出来，
  // 因为 dry-run 的「子会话 N 路」是 CLI 自己算的，根本没走到这段）。
  // 现在挪到 jobs 刚建好、mainLanes 还没算之前：削掉之后再定主力，父审避让的集合才是真的。
  const penalty = { dropped: [], note: null };
  if (!opts.noPenalty && process.env.ATWO_NO_PENALTY !== '1') {
    try {
      const pen = penalizedLanes(readReputationLedger(cwd).rows);
      if (pen.size) {
        // jobs 里可能直接放的是 ask 函数（注入路径，见派发处 typeof jobs[i] === 'function'），
        // 那种条目没有 .lane —— 按 codebuddy 兜底，否则「判据永远认不出通道」会静默变成「一条都不削」。
        const laneOf = (j) => (typeof j === 'function' ? 'codebuddy' : ((j && j.lane) || 'codebuddy'));
        const kept = jobs.filter((j) => !pen.has(laneOf(j)));
        // 全被削光就一个都不削：0 路比少派更糟（那是「什么都不干」冒充「有节制」）。
        // 但**必须说出来**——2026-11-29 实测：单通道 ollama 被账本标黑时，这里什么都不削，
        // 而除了 stderr 没人知道「这次为什么没少派一路」。沉默的规则等于没这条规则。
        if (!kept.length) {
          const bad = [...new Set(jobs.map((j) => j && j.lane))].filter((l) => pen.has(l));
          penalty.dropped = [];
          penalty.note = '账本标黑了 ' + bad.join('、') + '（连续 ' + PENALTY_STREAK + ' 次被判重做），但这次只有它一路 —— 削掉就是 0 路，所以照派。换一条通道或加 --no-penalty 可以绕开这条提示。';
          process.stderr.write('[reputation] ' + penalty.note + String.fromCharCode(10));
        }
        if (kept.length) {
          const dropped = jobs.filter((j) => pen.has(laneOf(j))).map(laneOf);
          if (dropped.length) { jobs = kept; }
          if (dropped.length) {
            // 2026-11-29 补的真洞：削路之后**必须把 n 一起降下来**。
            // 实测原文 `✗ 没派成：Cannot read properties of undefined (reading 'ask')` ——
            // 上面 while (jobs.length < n) 的补位发生在削路之前，削完 jobs 变短、n 没变，
            // 派发循环仍按 i < n 取 jobs[i]，越界拿到 undefined 当场崩。
            // 也就是说：这条机制从写下来到今天的每一次「真削」，都是崩的
            // （只有「全被削光 → 一条都不削」那条分支跑通过，所以测试里看不出来）。
            // 语义上也不该补回一条：削路的意思就是「这次少派一路」，不是「换条通道凑够数」。
            const plannedParts = n;
            n = jobs.length;
            penalty.plannedParts = plannedParts;
            penalty.parts = n;
            penalty.dropped = dropped;
            penalty.note = '按账本减少路数：' + dropped.join('、') + ' 连续 ' + PENALTY_STREAK + ' 次被判重做（' + plannedParts + ' 路削到 ' + n + ' 路；一次通过即解除；--no-penalty 可强留）';
            if (onProgress) onProgress({ phase: 'penalty', dropped, plannedParts, parts: n });
            process.stderr.write('[reputation] 按账本少派：' + dropped.join('、') + '（连续 ' + PENALTY_STREAK + ' 次被判重做）· ' + plannedParts + ' 路削到 ' + n + ' 路' + String.fromCharCode(10));
          }
        }
      }
    } catch (e) {
      // 静默失败已经害过一次（判据读不出来 → 削路一次没生效，还看不出来）。
      // 拦不拦住是次要的，说不出话才是致命的。
      process.stderr.write('[reputation] 削路判据读不出来（本次照常派活）：' + String((e && e.message) || e) + '\n');
    }
  }
  // ── 父审定通道：默认必须与主力不同 ────────────────────────────────────
  const mainLanes = [...new Set(jobs.map((j) => j.lane))];
  if (!reviewLane) {
    // 台账空（陌生人的干净 clone 就是这样）时静态推测一条 —— 不能默认 codebuddy：
    // 主力往往就是 codebuddy，那样「异源」在陌生人手上等于没做（2026-11-18 干净检出实测：
    // reviewWanted=codebuddy / homogeneous=true，父审只能自审）。
    const pick = pickReviewLaneDetail(cwd, { avoid: mainLanes });
    reviewWanted = pick.lane;
    reviewSource = pick.source;
    reviewLane = reviewWanted;
  }
  if (!reviewAsk) {
    if (reviewLane === 'injected') reviewAsk = ask;
    else {
      try { reviewAsk = resolveAsk(reviewLane); }
      catch (e) {
        // 2026-11-28 改：显式指定的通道起不来，不再直接抛。
        // 换人链就是为这件事建的 —— 抛出去等于「你点名的那家不在，这次就别审了」，
        // 而用户真正要的是「有人审、并且告诉我换过谁」。所以：记 reviewWanted + reviewFallback，
        // 让 reviewCandidates() 跳过它去试下一条。
        // 「名字不存在」和「名字对但起不来」是两回事，2026-11-30 分开：
        //   前者是打错字，换人链救不了 —— 悄悄换成别的通道，等于让一次打错字看起来像成功。
        //   后者（codex app-server 初始化被拒那种）才是换人链该管的。
        // 2026-12-01 细分：只有「用户亲手写的名字」才抛。
        // 机器挑的名字（台账历史遗留 / 静态推测挑中打错的拼写）不该让整批活作废 ——
        // 那不是用户的排版错误，换人链本来就该救回来，reviewWanted + reviewFallback 双双留痕。
        if (!laneDef(reviewLane) && opts.reviewLane) throw e;
        if (!reviewWanted) reviewWanted = reviewLane; // 显式给了 --review-lane 也要留痕
        reviewFallback = String((e && e.message) || e).slice(0, 160);
        // reviewLane 原地不动、reviewAsk 留空：换人链会把它当「起不来」跳过，
        // 再去 REVIEW_ORDER 里找真正能起的那条（预降级成主力等于放弃异源，比换人更差）。
        reviewAsk = null;
      }
    }
  }
  // GUI 通道当父审时 180s 不够：2026-11-17 实测 trae 187.4s 仍未收工（它自己判 timedOut），
  // 而 codebuddy 审同一批只要 25.2s。通道脾气不同，超时不能一刀切，但也不能无限等。
  const reviewTimeoutMs = (opts.reviewTimeoutMs == null ? reviewTimeoutFor({ lane: reviewLane, source: reviewSource, timeoutMs, explicit: timeoutExplicit }) : Number(opts.reviewTimeoutMs) || timeoutMs);

  // ── 预检：这次结构上产不出可核对的结论，就别派 ─────────────────────────
  // 2026-11-28：连着 5 条 fanout exit 5 的直接成因是「编队读不到仓库 + 父审也读不到仓库 + 没内联原文」，
  // 不是父审偷懒、也不是超时。那种派活烧 27s 墙钟 + 一次额度，换回 0 张票。
  const planCheck = planGuard({ writerLanes: mainLanes, reviewLane, inlineCount: (opts.inlineFiles && opts.inlineFiles.length) || 0 });
  if (planCheck.warn && onProgress) onProgress({ phase: 'plan-warn', text: planCheck.warn });
  // 只拦「真派活」：注入 ask（测试 / 外部接管）时读不到仓库的通道根本不参与。
  if (planCheck.stop && !opts.ask && !opts.reviewAsk && process.env.ATWO_ALLOW_BLIND_REVIEW !== '1') {
    throw new Error(planCheck.warn + '：派出去只能收回「没票」（退出码 5）。两条可走的路 —— '
      + '① 写手换能读仓库的通道：--lanes codebuddy（本机也有 qoder）；'
      + '② 把要读的文件内联进来：--inline-files lib/xxx.mjs（带行号插进提示词，父审就有的可核对）。'
      + '确实只要一份「不核对、只要第二意见」的结果，加 ATWO_ALLOW_BLIND_REVIEW=1 再跑。');
  }

  // 长尾切分：墙钟等于最慢那一个，加路数对它零作用，只能把最慢那一个本身变小。
  // 切分优先于 parts —— 片数就是路数，并且每片自己就是一个「更小的活」。
  let splitPlan = null;
  if (opts.splitPlan && Array.isArray(opts.splitPlan.chunks) && opts.splitPlan.chunks.length >= 2) {
    // 外部已经算好并做过字节负载均衡的计划优先（lib/split-load.mjs 的 rebalanceByLoad 产物）。
    // 为什么不让 runFanout 自己再算一遍：均衡需要 stat 每个单元的字节数，这属于「读盘的尺子」，
    // 放 CLI 侧算一次、把结果当纯数据传进来，runFanout 就能保持可注入、可测。
    splitPlan = opts.splitPlan;
  } else if (opts.split) {
    const maxChunks = Number(opts.split) > 1 ? Math.floor(Number(opts.split)) : DEFAULT_MAX_CHUNKS;
    splitPlan = planSplit(task, { cwd, maxChunks });
  }
  if (splitPlan && splitPlan.chunks && splitPlan.chunks.length >= 2) {
    // 分片要摊到编队里的每一条通道：全压 jobs[0] 等于把多通道并行作废（2026-11-17 核实）
    const lanePool = [];
    const seenLane = new Set();
    for (const j of jobs) {
      const ln = (j && j.lane) || 'codebuddy';
      if (seenLane.has(ln)) continue;
      seenLane.add(ln);
      lanePool.push({ ask: (typeof j === 'function' ? j : (j && j.ask)) || opts.ask || askCodeBuddy, lane: ln });
    }
    if (!lanePool.length) lanePool.push({ ask: opts.ask || askCodeBuddy, lane: 'codebuddy' });
    // 队友清单：每一片都要知道别的片在改哪些文件。
    // 2026-11-17 之前只给自己那一片，于是「改重了」只能靠事后 git diff 发现。
    const matesOf = (chunks, selfIndex) => chunks
      .filter((x) => x.index !== selfIndex)
      .map((x) => '  ' + (x.index + 1) + '. ' + (x.units || []).map((u) => u.unit).join('、'))
      .join('\n');
    jobs = splitPlan.chunks.map((c, i) => {
      const pick = lanePool[i % lanePool.length];
      const mates = matesOf(splitPlan.chunks, c.index);
      const base = chunkTask(task, c);
      return {
        ask: pick.ask,
        lane: pick.lane,
        model: undefined,
        task: mates
          ? base + '\n\n## 队友在改什么（只读，不要动）\n' + mates + '\n\n只改你清单里的文件；别人的文件只读不改。确实必须改别人的文件时，不要动手，在结论里写一行「建议队友改 <文件>：<原因>」。'
          : base,
        chunkLabel: c.label,
        units: c.units.length,
      };
    });
    // 片数也要夹在上限里：--split 12 会直接开出 12 路并发（2026-11-17 实测：12 路时单路
    // 从 4.85s 涨到 11.05s、吞吐停在 0.96/s，等于白花）。
    n = clampFanoutParts(jobs.length);
    if (jobs.length > n) { jobs = jobs.slice(0, n); }
    if (onProgress) onProgress({ phase: 'split', desc: describeSplit(splitPlan), chunks: n, units: splitPlan.units.length });
  } else if (splitPlan && onProgress) {
    onProgress({ phase: 'split-skip', reason: splitPlan.reason });
  }
  const planDesc = planned ? describePlan(planned) : 'codebuddy×' + n;
  // 两段式开关：显式 opts 优先，其次环境变量 —— 不给 --two-phase 时谁也不许多花一轮调用。
  const twoPhase = opts.twoPhase === undefined ? process.env.ATWO_TWO_PHASE === '1' : !!opts.twoPhase;
  // 两段式：先让每片交一句计划（≤120 字），再把彼此的计划插进各自的提示词。
  // 不是为了让模型更聪明，是为了让切分错误在第一分钟暴露：两片都想改同一个文件、
  // 或某片认为这活根本不该切开，都能在看计划时发现，而不是等两边改完再撞。
  if (twoPhase && jobs.length > 1) {
    const planOf = (j) => '你只需要交一份不超过 120 字的施工计划，不要动手、不要写代码。' + NL +
      '格式：改哪些文件 / 先做哪一步 / 有什么风险。任务如下：' + NL + j.task;
    const plans = await Promise.all(jobs.map(async (j) => {
      try {
        const planPrompt = planOf(j);
        const r = await j.ask(planPrompt, { cwd, timeoutMs: Math.min(timeoutMs, 120000), model: j.model });
        try { COST.recordAsk(cwd, { kind: 'fanout-plan', taskId: process.env.ATWO_RUN_ID || process.env.ATWO_COST_TASK || '', lane: j.lane, model: j.model, askResult: r, promptChars: planPrompt.length, produced: !!(r && r.ok) && String((r && r.addedText) || '').trim().length >= 8 }); } catch { /* 同上 */ }
        return String((r && r.addedText) || '').trim().slice(0, 400);
      } catch { return ''; }
    }));
    if (onProgress) onProgress({ phase: 'plans', plans });
    // 计划轮唯一的用处在这里：片子自己说「我不该被切开」。
    // 只认一行机器可读的 SPLIT: MERGE|SPLIT <理由>，散文里的「我觉得可以合并」不算 ——
    // 自由文本判断会让重排变成随机事件（2026-11-17 定）。
    const RESPLIT_RE = /^\s*SPLIT:\s*(MERGE|SPLIT)\b(.*)$/im;
    const asks = plans.map((p) => { const m = RESPLIT_RE.exec(p || ''); return m ? { kind: m[1].toUpperCase(), why: (m[2] || '').trim() } : null; }).filter(Boolean);
    if (asks.length) {
      const kind = asks.some((a) => a.kind === 'MERGE') ? 'MERGE' : 'SPLIT';
      if (onProgress) onProgress({ phase: 'resplit', kind, why: asks.map((a) => a.why).filter(Boolean).slice(0, 2) });
      // 只重排一次：重排本身也要花时间，反复横跳比切错更贵。
      if (kind === 'MERGE') {
        jobs = [{ ask: jobs[0].ask, lane: jobs[0].lane, model: jobs[0].model, task, chunkLabel: 'merged', units: jobs.reduce((a, j) => a + (j.units || 0), 0) }];
        // 并发数必须跟着收：下面 streamRound 是按 n 循环 jobs 的，n 还停在切分前的路数就会取到 undefined。
        n = 1;
        jobs = jobs.slice(0, 1);
        if (onProgress) onProgress({ phase: 'resplit-done', kind, jobs: 1 });
      }
    }
    jobs = jobs.map((j, i) => ({
      ...j,
      task: String(j.task || '') + NL + NL + '## 各片计划（只读，用来避免撞车）' + NL +
        plans.map((p, k) => '  ' + (k + 1) + '. ' + (p || '（这片没交计划）')).join(NL),
    }));
  }

  // notes.md 的读法：每送一个父审片之前重读一次。原先只在子会话全部回来时读一次，
  // 流式送审之后第一片可能在半路就发出去了 —— 那时读过的「运行中指令」必须是最新的。
  const readNote = () => {
    if (!notesPath || !fs.existsSync(notesPath)) return '';
    return String(fs.readFileSync(notesPath, 'utf8') || '').replace(/<!--[\s\S]*?-->/g, '').trim();
  };
  let note = readNote();
  if (note && onProgress) onProgress({ phase: 'notes', note });
  const refreshNote = () => {
    const v = readNote();
    if (v && v !== note) {
      note = v;
      if (onProgress) onProgress({ phase: 'notes', note });
    }
    return note;
  };

  // 父审真实耗时：只累「真把产物送给 LLM」的那一段。
  // 2026-11-17 实测的错账：3 份全被机械闸门判死、一次父审都没调，却报「子会话 256.6s + 审查 256.6s」——
  // 因为 ms 取的是整个 streamRound 的墙钟。这种账会让人去优化父审，而父审根本没跑。
  let llmReviewMs = 0;

  const reviewChunkDefault = () => (Number.isFinite(opts.reviewChunk) ? Math.max(0, Math.floor(opts.reviewChunk)) : 3);

  // 一片父审 = 一次独立的无状态调用。抽出来是为了让「批量」与「流式」两种送审
  // 走同一段代码 —— 否则两条路径的回合预算/错误理由迟早会漂。
  // 换人链（2026-11-28）：父审超时 / 通道挂掉 / 回空 → 换下一条评审通道，而不是整批记 unreviewed。
  // 只试 3 条：换人是兜底，不是把每条都烧一遍（每条 5–300s，换多了等于这次派活白跑）。
  const reviewCandidates = () => {
    if (reviewLane === 'injected') return ['injected'];
    const seen = new Set();
    const out = [];
    const push = (l) => { if (l && !seen.has(l) && l !== 'injected') { seen.add(l); out.push(l); } };
    // 降级模式（ATWO_NO_GUI=1 / opts.noGui）：换人链里也不许出现 GUI 通道 ——
    // 否则「没有桌面客户端」的环境会先撞一遍 90 秒超时再换人，等于拿等待伪装成重试。
    const killGui = noGuiWanted(opts);
    const guiOk = (l) => !killGui || !isGuiLane(l);
    if (guiOk(reviewLane)) push(reviewLane);
    const order = REVIEW_ORDER.filter((l) => laneDef(l) && (laneDef(l).roles || []).includes('review'));
    for (const l of order) { if (out.length >= 3) break; if (guiOk(l) && laneReady(l, 'review')) push(l); }
    for (const l of mainLanes) { if (out.length >= 4) break; push(l); }
    return out.length ? out : [reviewLane];
  };
  const reviewFallbacks = [];
  // 仓库地图（2026-11-30，吸收 Aider）：只给「读不到仓库」的父审。
  // GUI / HTTP 通道手里没有文件系统，它对「这个文件是什么位置、被谁依赖」只能靠印象 ——
  // 地图把结构递过去，判定才有落点。有 Read 权的通道不给：它自己读得到，塞地图只是挤占上下文。
  let repoMapText = null;
  const repoMapUse = { used: false, chars: 0 };
  const repoMapFor = (canRead) => {
    if (canRead) return '';
    if (repoMapText === null) {
      try {
        const budget = Number(process.env.ATWO_REPOMAP_CHARS || 0) || 3000;
        repoMapText = buildRepoMap(cwd, { task, budgetChars: budget }).text;
      } catch { repoMapText = ''; }
    }
    if (repoMapText) { repoMapUse.used = true; repoMapUse.chars = repoMapText.length; }
    return repoMapText;
  };
  const runReviewChunk = async (slice, askFn) => {
    const askReview = askFn || reviewAsk;
    // 父审的回合预算必须按「这一片有几份」给：每份产物通常要核对 3–8 个引用行，
    // 而 codebuddy 的默认上限是 10 回合 —— 3 份一片时必然断在中途，返回的错误被当成「没给票」。
    // 2026-11-16 实测：不调这个值，6 片必丢 3 条票。
    const reviewMaxTurns = Number(process.env.ATWO_REVIEW_MAX_TURNS || 0) || Math.min(60, 12 + slice.length * 8);
    // 波及面来自依赖图：父审自己读不到「这个函数被谁调用」，只能由我们把事实递过去。
    const impactText = impactTextFor(cwd, slice.flatMap((c) => [c.evidence, c.answer]));
    // 父审通道读不到本仓库时，提示词必须换成「只凭内联原文判」的措辞 ——
    // 否则它会被要求去 Read 一个它看不见的路径，然后回「请提供文件」（2026-11-19）。
    const refsText = collectRefs(slice, { cwd, singleFile: singleInline ?? undefined }).text;
    const capMs = Number(process.env.ATWO_REVIEW_HARD_CAP_MS || 0) || Math.max(reviewTimeoutMs + 60000, 240000);
    const tries = [];
    let lastErr = null;
    for (const cand of reviewCandidates()) {
      // 通道名不存在时，不许把 verdict 记在它头上：
      // --review-lane 手滑写错一个字（no-such-lane），换人链会把候选名原样当标签写进产物，
      // 读的人会以为真有一条叫 no-such-lane 的通道审过这批活（2026-11-29 实测：
      // 注入了 reviewAsk 时它甚至不会触发换人，直接带着错名字交卷）。
      // 'injected' 是合法特殊值（局部替换场景），不受这条约束。
      if (cand !== 'injected' && !laneDef(cand)) { tries.push({ lane: cand, why: '没有这个通道' }); continue; }
      // 注入的 ask 只属于注入场景，不许被当成别的通道用（否则「换人」会换成同一份假通道）。
      let askCand = null;
      // opts.reviewAsks 按通道局部替换 ask：只给测试与「临时替某一条通道」用。
      // 没有它，换人链的测试就必须真起 codebuddy/qoder 进程 —— 测试变慢、依赖外部 CLI、
      // 而且结果按机器状态漂移（同一份代码在两台机器上测出两种结局）。
      if (opts.reviewAsks && typeof opts.reviewAsks[cand] === 'function') askCand = opts.reviewAsks[cand];
      else if (cand === reviewLane || reviewLane === 'injected') askCand = askFn || reviewAsk;
      else { try { askCand = resolveAsk(cand); } catch (e) { tries.push({ lane: cand, why: '通道起不来：' + String((e && e.message) || e).slice(0, 80) }); continue; } }
      if (typeof askCand !== 'function') { tries.push({ lane: cand, why: '没有可用的 ask' }); continue; }
      // 提示词按「这一条通道读不读得到仓库」现建：换人之后措辞必须跟着换，不能沿用上一条的。
      const canReadCand = laneCanRead(cand);
      // G4：depthMax>1（树形态）时父审只读折叠表 —— 27 个子会话的原文一次审不完，
      // 而真正判得动的东西只有「位置对不对、原文在不在」这几百字。
      // depthMax<=1（默认，旧行为）一个字都不改，产物结构与旧路径完全兼容。
      const sliceForPrompt = fromFold ? briefChildren(slice) : slice;
      const noteForPrompt = fromFold ? (refreshNote() + '\n（本次父审只读折叠表：每条结论后面跟着它自己报的位置与机械核对结果，原文只给片段。位置核不过就必须判 REVISE，不许因为「结论听起来对」放行。）').trim() : refreshNote();
      const text = buildReviewPrompt(task, sliceForPrompt, noteForPrompt, refsText, impactText, { canRead: canReadCand, files: inlinePack ? inlinePack.files : undefined, repoMap: repoMapFor(canReadCand), foldTable: fromFold });
      try {
      // 父会话只给 Read —— 它能去核对证据，但物理上改不了文件（原先「父只审不干」只是提示词）。
      // 硬墙：GUI 通道的 ask 不一定认我们传的 timeoutMs（2026-11-17 实测 workbuddy 当父审
      // 从 01:14 一直挂到 01:31，17 分钟没有任何结论，连 deadline 都没把它收住）。
      // 「每路超时」不能当成「整体会结束」—— 这里再套一层墙，超了就报「通道太慢」，
      // 让调用方拿到结论（unreviewed）而不是一个永远不返回的 promise。
      // 每条候选用自己的超时：拿上一条的超时去等另一家，等于换个名字继续超时。
      const tmoCand = cand === reviewLane
        ? reviewTimeoutMs
        : (reviewTimeoutFor({ lane: cand, source: 'static', timeoutMs, explicit: timeoutExplicit }) || reviewTimeoutMs);
      let capTimer = null;
      const capped = Promise.race([
        askCand(text, { cwd, timeoutMs: tmoCand, model: reviewModel, tools: 'Read', maxTurns: reviewMaxTurns }),
        new Promise((resolve) => { capTimer = setTimeout(() => resolve({ ok: false, timedOut: true, hardCap: true, err: '父审超过 ' + Math.round(capMs / 1000) + 's 未回（通道太慢，不是在思考）', addedText: '' }), capMs); }),
      ]);
      const __rt = Date.now();
      const rr = await capped.finally(() => { if (capTimer) clearTimeout(capTimer); });
      llmReviewMs += Date.now() - __rt;
      // 父审常常是整批最贵的一次调用（它要读全部证据），漏记等于少算一半。
      try {
        COST.recordAsk(cwd, { kind: 'fanout-review', taskId: process.env.ATWO_RUN_ID || process.env.ATWO_COST_TASK || '', lane: cand, model: reviewModel, askResult: rr, promptChars: text.length, produced: !!(rr && rr.ok) && String((rr && rr.addedText) || '').trim().length >= 8 });
      } catch { /* 账本坏了不该让父审的结论丢掉 */ }
      // 通道自己报了失败（ok:false 且带 err）时不许当成「父审没给票」：占位文案、超时、
      // 端口没通都长这样。理由要分得清，否则事后不知道该重跑还是该修解析。
      const laneErr = rr && rr.ok === false ? (rr.err || rr.error || '通道返回 ok:false 且没给 err') : null;
      const got = String((rr && rr.addedText) || '');
      if (!laneErr && got.trim().length >= 8) {
        if (cand !== reviewLane) {
          reviewFallbacks.push({ from: reviewLane, to: cand, tried: tries.slice() });
          if (onProgress) onProgress({ phase: 'review-fallback', from: reviewLane, to: cand, why: String(lastErr || '前一条没给结论').slice(0, 140) });
          if (!reviewWanted) reviewWanted = reviewLane;
          reviewFallback = reviewFallback || ('父审换人：' + reviewLane + ' → ' + cand + '（' + String(lastErr || '').slice(0, 100) + '）');
          reviewLane = cand;
          reviewAsk = askCand;
        }
        return { slice, text: got, err: null, lane: cand, tries };
      }
      lastErr = laneErr || ('父审回了 ' + got.trim().length + ' 字，不够一条结论');
      tries.push({ lane: cand, why: String(lastErr).slice(0, 120) });
      } catch (e) {
        lastErr = String((e && e.message) || e);
        tries.push({ lane: cand, why: lastErr.slice(0, 120) });
      }
    }
    // 换人链全试完还不行：把「试过谁、为什么」写进 err —— 否则事后看起来像「没派活」。
    const why = tries.length > 1
      ? '父审换人链全部失败：' + tries.map((t) => t.lane + '（' + t.why + '）').join('；')
      : (lastErr || '父审没给结论');
    return { slice, text: '', err: why, tries };
  };

  // 把「机械结论 + 各片父审输出」拼成一次完整判定。机械结论里 id 与 deferred 不重叠，
  // 直接拼起来即可（不覆盖父审的判定）。
  // REVISE 必须带可核对引文（2026-11-17 子会话指出、父审核对通过）：
  // 真 REVISE 会精确到行（docs/decisions/2026-11-16-army.md:39-41 那种），
  // 而 011246 那次 ollama 把「同一句复读十余次」当理由判 REVISE，其实是误杀。
  // 没有「文件:行」的 REVISE 一律降级为没结论（unreviewed）—— 它不该触发重做，也不该算通过。
  // 评审的坑自动进坑账本：父审「不带文件:行 就判 REVISE」每出现一次记一次，
  // 下次派活时 cmdGo 会把命中的坑打在「头号坑」提示里（此前全靠人手记）。
  const recordReviewPitfall = (why) => {
    if (process.env.ATWO_NO_PITFALL === '1') return;
    try {
      const file = process.env.ATWO_PITFALL || ((opts.cwd || process.cwd()) + '/memory/pitfalls.jsonl');
      appendPitfall(file, pitfallRecord({
        trigger: '评审不带引文',
        lesson: '父审判 REVISE 却没给「文件:行」，被降级为没结论（原话：' + String(why || '').slice(0, 80) + '）',
        fix: '父审必须给可核对引文；验收只看引文，不看措辞',
      }));
    } catch (e) {
      // 记账失败绝不许影响派活
    }
  };
  const CITE_RE = /[\w./-]+\.(?:mjs|js|cjs|ts|json|md|py|yml|yaml|txt)(?::\d+)?/;
  // 引文落地缓存：同一次派活里同一个文件的行数只读一遍。
  const citeCache = new Map();
  const requireCitation = (rv) => {
    if (!rv) return rv;
    if (rv.verdict === VERDICT.pass) {
      const pw = String(rv.reason || '');
      // PASS 的举证责任低于 REVISE：给了引用就核对，不给不罚。
      // 但给了又对不上，说明这一票的证据是编的 —— 降级成弱证据，不进 PASS 计数。
      if (CITE_RE.test(pw)) {
        const pc = checkCite(cwd, pw, citeCache, { files: inlinePack ? inlinePack.files : undefined });
        if (!pc.ok) {
          recordReviewPitfall(pw);
          return { ...rv, weak: true, weakWhy: 'pass-citation-unverifiable', reason: pw + '（注：' + explainCiteMiss(pc.why, pw) + '）' };
        }
      }
      return rv;
    }
    if (rv.verdict !== VERDICT.revise) return rv;
    let why = String(rv.reason || '');
    // 只内联一份文件时，父审说「第 16 行」是唯一所指（它看不见仓库，只能指着我们递过去的原文说话）。
    // 这里把它的说法补成「文件:行」，只是让下游能落地核对，不改它一个字 —— 原话照旧留在 reason 里。
    // 2026-11-25 真跑：workbuddy 父审原话「值与第16行原文逐字相符可核对」，实质判断对，却因格式降级成没结论。
    if (singleInline) {
      const m = why.match(/第\s*(\d{1,6})\s*行/);
      if (m && !CITE_RE.test(why)) why = why + '（引用 ' + singleInline + ':' + m[1] + '）';
    }
    // 2026-12-06 改：没引用的 REVISE 不再降级成「没结论」。
    // 理由：.atw/jobs 里 22 次 fanout 失败有 5 次（23%）栽在这一条 —— 父审其实说了话，
    // 只是没按我们的格式给「文件:行」。AutoGen / CrewAI 的 manager 收到 feedback 就直接重派，
    // 从不要求 feedback 有格式。格式是给「落地核对」用的，不该是投票的前提。
    // 现在：接受这张票，标 weak:true（弱证据），照常触发重做。
    // 弱证据不进通道信誉账本 —— 父审说话不清楚，不该记成通道干得差。
    if (!CITE_RE.test(why)) {
      recordReviewPitfall(why);
      return { ...rv, weak: true, weakWhy: 'revise-without-citation', reason: why };
    }
    // 形状对还要落地：编造行号是最省事的一种假证据（只验「这一行存在」，不验内容语义）。
    // 落地失败同样接受为弱证据 —— 它至少指了一个真实文件，比空口强。
    const c = checkCite(cwd, why, citeCache, { files: inlinePack ? inlinePack.files : undefined });
    if (!c.ok) {
      recordReviewPitfall(why);
      return { ...rv, weak: true, weakWhy: 'revise-citation-unverifiable', reason: why + '（注：' + explainCiteMiss(c.why, why) + '）' };
    }
    return rv;
  };

  const assembleReviews = (mech, outs, chunkCount) => {
    let raw = '', err = null;
    const partsReviews = [];
    for (const o of outs) {
      if (o.text) raw += (raw ? '\n\n' : '') + o.text;
      if (o.err) err = (err ? err + '; ' : '') + o.err;
      if (o.text) {
        partsReviews.push(...parseReview(o.text, o.slice.map((c) => c.id)));
      } else {
        // 空片不能记成「父审没给票」—— 那是解析问题；空片是调用失败，理由必须写清楚，
        // 否则事后只看到 3 条 unreviewed，分不清该重跑还是该修解析。
        // 空片要写「空内容」：这是事后唯一能区分「该重跑」和「该修解析」的线索。
        // 2026-12-01 修：原来 o.err 优先，于是空片被写成「父审回了 0 字，不够一条结论」——
        // 读者看不出它压根没回东西。现在先判空，再把通道自己的错误括在后面当补充。
        const why = !String(o.text || '').trim()
          ? '父审这一片返回了空内容' + (o.err ? '（' + o.err + '）' : '')
          : (o.err ? '父审这一片调用失败：' + o.err : '父审回了 ' + String(o.text).length + ' 字但没有可解析的票（原始输出见 REVIEW-RAW.md）');
        // noVote: true —— 2026-11-29 补的一个真洞：这里原来不写 noVote，而 fillMissingVotes 判断
        // 「谁还缺票」用的是 (noVote.has(id) || !real.has(id))，其中 real 是「所有没标 noVote 的票」。
        // 于是整片调用失败的票被算成了 real → missing 永远看不到它们 → 这一片一次都不会被补问。
        // 实测 20261129-164043：8 路里 3 条没票，而 voteRetry 只问 2 条、剩下 1 条是因为分片失败
        // 连带丢的票，从头到尾没人再问过它。失败片才是最该重问的那种（不是模型漏答，是根本没问成）。
        for (const c of o.slice) partsReviews.push({ id: c.id, verdict: VERDICT.none, noVote: true, reason: why });
      }
    }
    // 机械闸门的票不走 requireCitation：它说的是「这份产物缺什么」（没文件:行、抄了模板、
    // 只交序号），它本来就不需要引用源码某一行。2026-11-25 实测的事故：三路被机械闸门判死，
    // 屏幕却写成「父审判了 REVISE 但理由里没有可核对的「文件:行」」—— 把机械的硬判断
    // 伪装成父审的软判断，读的人会以为父审参与了、还会以为父审说话没凭据。
    // 归因错了比判错更坏：判错能复跑，归因错了会让下次去修错的地方。
    const reviews = [...mech, ...partsReviews.map(requireCitation)].map((rv, i) => {
      // 谁拦下来的必须写进票里。没有这个字段，rebellion 那种站在外面的红队看到「顶住」，
      // 分不清是问题修好了，还是被另一层挡住了 —— 账本会把「看不见」记成「没事」。
      // mech 里的票自带 blockedBy；父审票在这里补。降级成 none 的不算拦（它没拦住任何东西）。
      if (i < mech.length || !rv) return rv;
      return rv.verdict === VERDICT.revise ? { ...rv, blockedBy: 'parent' } : rv;
    });
    const summary = summarizeFanout(reviews);
    summary.preGate = { mech: mech.length, deferred: reviews.length - mech.length };
    summary.reviewChunks = chunkCount;
    if (err) summary.error = err;
    return { raw, reviews, summary, preGate: summary.preGate, errs: outs.map((o) => o.err).filter(Boolean) };
  };

  // 漏票补问（2026-11-28 实测）：8B 父审经常只回一半的票（2 份产物只给 1 条），
  // 那一路在产物里长得像「没结论」，而真相是「问过了它忘了答」。
  // 只补一次：再漏就是模型不守契约，如实记进 summary.voteRetry，不再烧第二轮。
  const fillMissingVotes = async (r, kids, es) => {
    if (opts.voteRetry === false) return r;
    // 早停的批次里「没票」是判定结果，不是父审漏答 —— 补票就是再花一次父审的钱问同一件已判死的事。
    if (es && es.stop) {
      const summary = { ...(r.summary || {}), voteRetry: { asked: 0, got: 0, lane: null, err: '早停：整批不进语义审，没有票可补' } };
      return { ...r, summary, voteRetry: summary.voteRetry };
    }
    // 早停跳过的那批不许再补票：机械层已经判「这些货连位置都对不上」，
    // 再去问一次父审等于把省下的那笔钱又花回去（实测就是这样多烧了 1 次父审）。
    const rv = (r && r.reviews) || [];
    if (rv.length && rv.every((x) => x && x.noVote && /机械层早停/.test(String(x.reason || '')))) {
      const summary = { ...(r.summary || {}), voteRetry: { asked: 0, got: 0, lane: null, err: '早停：整批没送父审，没有票可补' } };
      return { ...r, summary, voteRetry: summary.voteRetry };
    }
    // parseReview 会给漏掉的 id 补一条「没有对这条给票」的占位票（verdict=none, noVote=true），
    // 所以这里不能只看「有没有这条票」，要看「这条票是不是占位票」。
    const reviews = (r && r.reviews) || [];
    const noVote = new Set(reviews.filter((x) => x && x.noVote).map((x) => x.id));
    const real = new Set(reviews.filter((x) => x && !x.noVote).map((x) => x.id));
    // 2026-11-30 修：只补「父审漏答」（noVote 占位票），不碰已经有结论的。
    // 原来还带一条 !real.has(c.id)，于是**空片**（父审已判「空内容」的那种）也被当成漏票去补问，
    // 补问失败又把那条结论覆盖成「父审这一片调用失败」—— 一次漏票 = 一条结论被抹掉。
    // 漏票的完整形态由 parseReview 的占位票表达，所以只看 noVote 就够；
    // real 那次统计留在下面 hits 校验里用。
    const missing = (kids || []).filter((c) => c && noVote.has(c.id) && !real.has(c.id));
    if (!missing.length) return r;
    if (onProgress) onProgress({ phase: 'vote-retry', ids: missing.map((c) => c.id) });
    const o = await runReviewChunk(missing);
    // 只收「原文里真的点了名」的票：parseReview 的 id 归一化会把不认识的 id 按位置顶上去，
    // 于是「它又给了一遍 child-1」会被错认成 child-2 的结论 —— 那是给错票，比漏票更坏。
    // 2026-11-29 修（第 4 例判据误杀）：这里原来用 String(o.text).includes(x.id) 判断「这条票在回答这个 id」。
    // 8B 的票写成「子会话 #1」，normId 能归一化、字面 includes 认不出 → 补到的票被全扔。
    // 实测 asked:4 / got:0，而同一目录的 REVIEW-RAW.md 里躺着 4 条合法 JSON 票。
    // 现在用 countIdHits：归一化后一对一（次数 1）才收，两条撞同一个 id 仍拒收。
    // 归一化必须用「全量 id」而不是 missing 子集：序号是按全部子会话排的。
    // 2026-11-29 真跑 + 单测双证：补问只传 child-2 时，父审写「子会话 #2」，
    // normId 拿 ids=['child-2'] 去算 → 序号 2 > 长度 1 → 归不出来 → got:0。
    // 真实场景更隐蔽：补 2 条（child-3 / child-5）时它说「子会话 #3」，序号 3 > 2 一样归不出来。
    // 所以这里用全量 ids 做归一化，再用 missing 子集过滤 —— 两边口径才对齐。
    const allIds = (kids || []).filter(Boolean).map((c) => c.id);
    const ids = missing.map((c) => c.id);
    const hits = o.text ? countIdHits(o.text, allIds) : new Map();
    const got = o.text
      ? parseReview(o.text, allIds).filter((x) => ids.indexOf(x.id) >= 0 && hits.get(x.id) === 1)
      : [];
    const info = { asked: missing.length, got: got.length, lane: o.lane || reviewLane, err: o.err || null };
    if (!got.length) {
      const summary = { ...(r.summary || {}) };
      summary.voteRetry = info;
      return { ...r, summary, voteRetry: info };
    }
    // 补到的票替换占位票（同一个 id 不能同时存在「没给票」和「给了票」）。
    const fresh = new Map(got.map(requireCitation).map((x) => [x.id, x]));
    const merged = [];
    for (const x of reviews) merged.push(fresh.has(x.id) ? fresh.get(x.id) : x);
    for (const [id, x] of fresh) if (!reviews.some((y) => y.id === id)) merged.push(x);
    const summary = summarizeFanout(merged);
    if (r.summary) { summary.preGate = r.summary.preGate; summary.reviewChunks = r.summary.reviewChunks; }
    summary.voteRetry = info;
    return { ...r, reviews: merged, summary, voteRetry: info };
  };

  // 第一层机械闸门（只判证据形式）单份版：判死的直接进 reviews，不送父审 ——
  // 父审一次 14–20s、几千 token，拿去读「没有行号」的产物是纯浪费。
  /** 反证区判据（assay）：机械闸门只管『凭什么』有没有形式，这道管『你连自己可能错在哪都说不出来』。
   * 边界要分清：给了 FALSIFY 但里面没有可核锚点 → REVISE，不送父审；
   * 根本没给反证 → 只算 warn（老通道给不出来），照旧送父审。别把两种情况混成一刀。 */
  const assayChild = (child) => {
    try {
      const text = [child.answer, child.evidence, child.falsify].filter(Boolean).join('\n');
      if (!text.trim()) return null;
      // wantFileAnchor：产物判据比 owta 的理由判据严一档 —— 产物是给下一步用的，
      // 反证里没有「文件:行号」就没人核得动它（2026-11-24：60 批真产物可核率 5.6% 的根因）。
      return ASSAY.assay(ASSAY.toClaim({
        id: child.id, source: child.lane || 'unknown', text,
        answer: child.answer, evidence: child.evidence, falsify: child.falsify,
      }), {
        // 只对「能读仓库」的通道要求文件行号：ollama/deepseek 是 HTTP 通道，canRead=false，
        // 它物理上看不到文件，逼它写 path:line 只会得到编的行号 —— 那样的锚比没有更坏。
        // 2026-11-29 起（A1「强制」）：给了内联文件就一律要求锚点 —— 行号就在内联左列，
        // 物理上看得到，B2 已实测 ollama 父审给内联后能写出真行号。放宽的理由只对「看不见文件」成立。
        wantFileAnchor: laneCanRead(child.lane) || !!inlinePack,
        // 内联文件正好一份时，prompt 允许「第 N 行」不带文件名（见 lib/fanout.mjs 内联分支），
        // 判据要靠这个数才知道「第 N 行」指向哪个文件 —— 不传就等于那条允诺不存在。
        inlineCount: inlinePack && Array.isArray(inlinePack.files) ? inlinePack.files.length : 0,
      });
    } catch { return null; }  // 判据自身出错不该让一整路白跑
  };

  const gateOne = (child) => {
    // assay 是零成本的（3ms、不调模型、只读产物文本）—— 它必须先跑，且**不受 --no-pregate 影响**。
    // 踩过的坑：原来第一行是 `if (opts.noPreGate) return { review: null };`，于是「想省那 14–20s 的判官调用」
    // 会把 3ms 的反证判据一起关掉 —— 省钱的开关顺手关掉了最便宜的保险，而屏幕上什么都看不出来。
    // 语义边界：--no-pregate 只关机械闸门（preGateAll，它要调用判官），不关 assay。
    // 另一个坑：顺序写成「先 preGateAll 遇到 deferred 就 return」时，deferred 非空恰恰意味着「放行送父审」，
    // assay 那几行永远执行不到（接线接了个寂寞）。
    const a = assayChild(child);
    if (a && a.verdict === ASSAY.V.revise) {
      return { review: { id: child.id, verdict: VERDICT.revise, blockedBy: 'assay', assay: a, reason: '反证区判死（不送父审，省一次 14–20s）：' + a.fails.map((f) => f.why).join('；') } };
    }
    if (opts.noPreGate) return { review: null };
    const { reviews, deferred } = preGateAll([child], { cwd, runVerify: allowRun ? { cwd } : null });
    if (deferred.length) return { review: null };
    return { review: reviews[0] ? { ...reviews[0], blockedBy: 'pregate' } : { id: child.id, verdict: VERDICT.none, reason: '机械闸门未给出理由' } };
  };

  /** 批量送审（自愈回合用）：等全部产物回来，再按片并发。 */
  const reviewOnce = async (kids, askFn) => {
    const t = Date.now();
    const mech = [];
    const deferred = [];
    for (const c of kids) {
      const g = gateOne(c);
      if (g.review) mech.push(g.review);
      else deferred.push(c);
    }
    if (!deferred.length) {
      if (onProgress) onProgress({ phase: 'pregate-all-revise', n: mech.length });
      const r = assembleReviews(mech, [], 0);
      return { ...r, ms: Date.now() - t };
    }
    // 第二层：父审分片并行。2026-11-16 实测 8 份送一个父审要 67.4s（约 8s/份线性叠加），
    // 而父审是独立无状态调用 —— 拆成 3 份一片并发就能把墙钟压到 ~1/3。
    // 代价：跨产物的矛盾只能在片内发现（同一片的 3 份仍互相可见）。要全局矛盾就 --review-chunk 0。
    const chunkSize = reviewChunkDefault();
    const chunks = [];
    if (chunkSize <= 0) chunks.push(deferred);
    else for (let i = 0; i < deferred.length; i += chunkSize) chunks.push(deferred.slice(i, i + chunkSize));
    let doneChunks = 0;
    const outs = await Promise.all(chunks.map((slice) => runReviewChunk(slice, askFn).then((o) => {
      doneChunks += 1;
      if (onProgress) onProgress({ phase: 'review-chunk-done', done: doneChunks, total: chunks.length, ids: slice.map((c) => c.id) });
      return o;
    })));
    const r = assembleReviews(mech, outs, chunks.length);
    const r2 = await fillMissingVotes(r, deferred);
    return { ...r2, ms: Date.now() - t };
  };

  /** 流式送审（提速）：谁先回来谁先送审，不等最慢那一路。
   * 2026-11-17 实测的浪费：3 路子会话 12.3s 全回，父审 13.7s —— 串起来 26s；
   * 而父审只需要「够一片」的产物（默认 3 份），第一批回来就能开工。
   * 附带第二件事（投机重发）：机械闸门判死的产物不等父审，当场带机械理由重发一次。
   * 父审再快也要 14–20s，而机械红是可判定的失败，等它只是排队。 */
  // 跨模块契约只读一次：每路都去读盘会让 4 路派活多 4 次 IO，而内容在这一次派活里不会变。
  // 注入优先（测试与离线场景），否则从 cwd 的 memory/project.json 取；读不到就是空串，
  // 提示词里那一节会整段消失 —— 不假装这个仓库有契约。
  const briefRoot = realCwd || cwd || process.cwd();
  const childBrief = opts.projectBrief !== undefined ? opts.projectBrief : readProjectBrief(briefRoot);
  // ── 通道预检（2026-12-07 用户令）──────────────────────────────────
  // 派活前把这次要用到的通道自己拉起来。不拉 = 每路等满超时再报「通道失败」，
  // 而真正的原因只是「那个 App 没开」。
  // 三条边界：① 默认开，--no-boot / ATWO_NO_BOOT=1 可关；② 拉起失败不拦派活，只记一行；
  // ③ 只拉这次点名的通道，不顺手拉起用户没在用的 App。
  if (opts.boot !== false && process.env.ATWO_NO_BOOT !== '1') {
    const bootIds = [...new Set([
      ...jobs.map((j) => (typeof j === 'function' ? 'codebuddy' : (j && j.lane) || 'codebuddy')),
      ...(reviewLane ? [reviewLane] : []),
    ])];
    // 注入式 ask（测试场景）没有对应通道，不要为它去启动 App
    const realIds = bootIds.filter((l) => l && l !== 'injected');
    if (realIds.length) {
      const tBoot = Date.now();
      const summary = await bootLanes(realIds, {
        onProgress,
        perLaneCapMs: Number(opts.bootCapMs) || 120000,
      });
      if (onProgress) onProgress({ phase: 'lane-boot-done', ms: Date.now() - tBoot, ...summary });
      console.log(formatBoot(summary));
    }
  }
  const streamRound = async () => {
    const t = Date.now();
    const kids = new Array(n).fill(null);
    const mech = [];
    let buffer = [];
    let dispatched = 0;
    let completed = 0;
    const outs = [];
    const pending = [];
    const chunkSize = reviewChunkDefault();
    // 早停（G3）：判据只看机械层 —— 位置对不对得上，不花一分模型钱。
    // 为什么要等一半人交卷才判：只回来 1 份就宣布「全批核不过」是把噪声当结论；
    // 而等齐了再判，父审已经在流水线里烧掉了 —— 所以门槛设在「过半」。
    let earlyStop = null;
    const stopReview = () => {
      if (opts.earlyStop === false) return null;
      const seen = kids.filter(Boolean);
      if (seen.length < Math.max(2, Math.ceil(n / 2))) return null;
      // 2026-12-07 修：早停只能说「折叠行核不过」，不能说「没有折叠行就是核不过」。
      // 折叠核验没开（--no-fold-verify / 单路内联 / 老通道）时子会话根本没被要求给位置，
      // 这时按 noFold 判停 = 把「没问过」当成「答错了」，会把 assay 的 warn-and-continue 整批掐死。
      if (!seen.some((c) => c && c.fold)) return null;
      const es = earlyStopOf(seen, { maxFailRate: opts.earlyStopFailRate });
      if (!es.stop) return null;
      if (!earlyStop) earlyStop = { ...es, atSeen: seen.length };
      return earlyStop;
    };
    const skipReview = (list, es) => {
      for (const c of list) {
        mech.push({ id: c.id, verdict: VERDICT.none, noVote: true, reason: '机械层早停：' + es.why });
      }
      if (onProgress) onProgress({ phase: 'early-stop', why: es.why, ids: list.map((c) => c.id) });
    };
    // 早停要能真拦住父审，就得「等够人再送审」：
    // 旧行为是一片回来就送一片（chunkSize=1 时第一份产物立刻进父审），
    // 那样早停永远慢一步 —— 判据需要过半的证据，而父审已经把钱花掉了。
    // 不能超过总路数：1 路批次里「等 2 个人交卷」永远等不到，最后一份产物就再也送不进父审。
    const needSeen = Math.min(n, Math.max(2, Math.ceil(n / 2)));
    const flush = () => {
      if (!buffer.length) return;
      if (opts.earlyStop !== false && kids.filter(Boolean).length < needSeen) return;
      const slice = buffer;
      buffer = [];
      const es = stopReview();
      if (es) { skipReview(slice, es); return; }
      dispatched += 1;
      const mine = dispatched;
      pending.push(runReviewChunk(slice).then((o) => {
        completed += 1;
        if (onProgress) onProgress({ phase: 'review-chunk-done', done: completed, total: dispatched, ids: slice.map((c) => c.id) });
        outs.push({ ...o, order: mine });
        return o;
      }));
    };
    const one = async (i) => {
      // STOP 只在「下一次派发前」看：不掐断已经在跑的子会话（掐断会让落盘与记账半途而废），
      // 但已经排队的片子不再白烧——用户喊停之后每片还要等 30~450 秒，那才是真正的浪费。
      if (stopGate()) {
        if (onProgress) onProgress({ phase: 'stop-skipped', index: i });
        kids[i] = { id: i, lane: (typeof jobs[i] === 'function' ? 'codebuddy' : (jobs[i] && jobs[i].lane) || 'codebuddy'), ok: false, err: '收到 STOP，未派发', answer: '', stopped: true };
        return kids[i];
      }
      // 断点续跑：上一次同一 run 已经跑完的片直接复用，别再烧一遍。
      // 只在有 run id 且 chk 开着时生效 —— 没有 run id 就没有「同一件事」的依据。
      if (chkOn) {
        const cached = readChk(chkPath, i);
        if (cached && cached.ok !== false) {
          if (onProgress) onProgress({ phase: 'resume-skip', index: i, lane: cached.lane });
          kids[i] = { ...cached, resumed: true };
          return kids[i];
        }
      }
      let child = await runChild(jobs[i], task, i, n, cwd, timeoutMs, childModel, undefined, onProgress, childTools, childPermissionMode, inlinePack, childBrief, foldOpts, timeoutExplicit);
      let gate = gateOne(child);
      // 投机重发：只对「通道成功但违反产物形式」的那一路做，且只做一次。
      // 通道自己失败（ok:false）不重发 —— 那是环境问题，重发只是再烧一次同样的等待。
      const canResend = opts.speculativeResend !== false && !opts.noPreGate && child.ok !== false;
      if (gate.review && canResend) {
        if (onProgress) onProgress({ phase: 'speculative-resend', id: child.id, reason: gate.review.reason });
        const again = await runChild(jobs[i], task, i, n, cwd, timeoutMs, childModel, gate.review.reason, onProgress, childTools, childPermissionMode, inlinePack, childBrief, foldOpts, timeoutExplicit);
        if (again.ok !== false) {
          const gate2 = gateOne(again);
          if (!gate2.review || (again.answer && String(again.answer).length > String(child.answer || '').length)) {
            child = { ...again, retried: true, speculative: true, prevAnswer: child.answer };
            gate = gate2;
          }
        }
      }
      kids[i] = child;
      // 写完立刻落盘：后面的评审/闸门失败不该让这一片白跑。
      if (chkOn) writeChk(chkPath, i, { id: child.id, lane: child.lane, ok: child.ok, answer: child.answer, evidence: child.evidence, elapsedMs: child.elapsedMs, chars: String(child.answer || '').length });
      // 通道自己失败（ok:false）时不能记成「ANSWER 为空」—— 那是我们的问题描述错了。
      // 实测：Max turns 超限 / 通道占位 / 服务端错误 全都会落成 ANSWER 空，
      // 事后分不清「子会话没交」与「通道没送到」，也就不知道该重发还是该修环境。
      if (child.ok === false && gate.review) {
        gate = { review: { id: child.id, verdict: VERDICT.none, reason: '通道报错（不是产物问题）：' + String(child.raw || '').slice(0, 160) } };
      }
      if (gate.review) mech.push(gate.review);
      else {
        const es = stopReview();
        // 已经判定早停的批次里，核不过的那份不再排队等父审 —— 排队就是白花那几秒到几分钟。
        if (es && child.fold && child.fold.verdict !== 'PASS') skipReview([child], es);
        else buffer.push(child);
      }
      if (chunkSize > 0 && buffer.length >= chunkSize) flush();
    };
    if (onProgress) onProgress({ phase: 'children-start', n, plan: planDesc });
    await Promise.all(Array.from({ length: n }, (_, i) => one(i)));
    if (onProgress) onProgress({ phase: 'children-done', children: kids.filter(Boolean) });
    const childMs = Date.now() - t;
    flush();
    if (!pending.length) {
      if (onProgress) onProgress({ phase: 'pregate-all-revise', n: mech.length });
    }
    await Promise.all(pending);
    outs.sort((a, b) => a.order - b.order);
    const r = assembleReviews(mech, outs, dispatched);
    const r2 = await fillMissingVotes(r, kids.filter(Boolean), earlyStop);
    return { children: kids, ...r2, childMs, ms: Date.now() - t, earlyStop };
  };

  const t1 = Date.now();
  const first = await streamRound();
  let children = first.children;
  let current = first;
  // 早停的事实要跟着结果走出去：不然「这次为什么没有父审结论」只能去翻日志。
  let earlyStopInfo = first.earlyStop || null;
  let rounds = [{ round: 1, children, reviews: first.reviews, summary: first.summary }];

  // 异源父审没给票（占位文案 / 超时 / 端口没通）→ 用主力重审一次。
  // 理由：异源的价值是「多一双眼睛」，不是「必须异源否则没有结论」。
  // 2026-11-18 实测：父审是 trae（异源），340s 后回「界面占位文案」，两片全 unreviewed，
  // 整跑退出 5 —— 白等 5 分钟还什么都没判出来。退回自审至少能给出结论，并把这件事写进产物。
  // 绝不静默：reviewWanted 留异源那条、reviewFallback 留原因，FANOUT.md 落「父审退回」行。
  if (String((current.summary && current.summary.state) || '') === 'unreviewed'
      && reviewLane && reviewLane !== 'injected' && mainLanes.length && reviewLane !== mainLanes[0]) {
    const homo = mainLanes[0];
    // 注入场景（测试 / 局部替换）下主力就是这份 ask；真实编队才去解析主力通道。
    let homoAsk = null;
    if (opts.ask) homoAsk = ask;
    else { try { homoAsk = resolveAsk(homo); } catch { homoAsk = null; } }
    if (homoAsk) {
      const why = String((current.summary && current.summary.error) || '没给票').slice(0, 140);
      if (!reviewWanted) reviewWanted = reviewLane;
      // 换人账不能只记「链里换成功的那几次」：退回主力也是换人。
      // 2026-12-08 CI 实测：--review-lane 写错名字、本机又没有任何异源可换时，
      // 链是空的，错名字只剩 reviewWanted 一个字段，reviewFallbacks 是 [] ——
      // 读的人看不出发生过换人，也就没法解释「我要的是 A，产物上写的是 B」。
      if (!reviewFallbacks.some((f) => f && f.to === homo)) reviewFallbacks.push({ from: reviewLane, to: homo, tried: [] });
      reviewFallback = reviewFallback || ('异源 ' + reviewLane + ' 没给票（' + why + '）');
      if (onProgress) onProgress({ phase: 'review-fallback', from: reviewLane, to: homo, why });
      reviewLane = homo;
      reviewAsk = homoAsk;
      const retry = await reviewOnce(children, homoAsk);
      const retryOk = !!(retry && retry.summary && String(retry.summary.state) !== 'unreviewed');
      if (retryOk) current = retry;
      // 退回这一笔无论如何都要进台账：退回后仍然没给票，是更严重的事实，更不能只留在内存里。
      rounds.push({
        round: rounds.length + 1,
        children,
        reviews: (retry && retry.reviews) || [],
        summary: (retry && retry.summary) || null,
        reviewFallbackFrom: why,
        reviewFallbackOk: retryOk,
      });
    }
  }

  // 重做：父会话判了 REVISE 的子会话，带着批注重做一轮（上限 fixRounds，默认 1 = 开）。
  // 2026-12-03 起默认开。依据不是「多花钱买质量」的信仰，是实测：
  // 129 份产物 452 张票里 ACCEPT 只有 42 张（9.3%），而 101 条可读的 REVISE 理由里
  // 23% 是「证据无法核对」、13% 是「数字与自己的名单自相矛盾」—— 那些理由本身就是修复指令，
  // 却从来没回传给写手。开一轮重做的成本是一轮子会话，比再加一倍路数便宜（路数有 6–8 的拐点）。
  for (let r = 0; r < Math.min(Math.max(0, Math.floor(fixRounds)), 2); r += 1) {
    // 早停之后不再重做：判停的理由是「这批货连位置都给不出」（写手读不到仓库 / 不会引文），
    // 那是系统性问题，不是某一路偷懒 —— 再把它们派出去重做一遍，只会原样再来一次并再烧一次父审。
    // 2026-12-07 实测就是这样漏了一笔：早停生效了，但重做轮仍调了 1 次父审（1.7s）。
    if (earlyStopInfo && earlyStopInfo.stop) {
      if (onProgress) onProgress({ phase: 'fix-skip-early-stop', why: earlyStopInfo.why });
      rounds.push({ round: rounds.length + 1, skipped: '早停：不做重做轮', earlyStop: earlyStopInfo });
      break;
    }
    const bad = current.reviews.filter((rv) => rv.verdict === 'REVISE');
    if (!bad.length) break;
    if (onProgress) onProgress({ phase: 'fix-start', ids: bad.map((b) => b.id) });
    const badIds = new Set(bad.map((b) => b.id));
    const touched = [];
    const redone = await Promise.all(children.map((c) => {
      if (!badIds.has(c.id)) return c;
      const why = (bad.find((b) => b.id === c.id) || {}).reason;
      return runChild(jobs[c.index], task, c.index, n, cwd, timeoutMs, childModel, why, undefined, childTools, childPermissionMode, inlinePack, childBrief, foldOpts, timeoutExplicit)
        .then((nc) => {
          const marked = { ...nc, retried: true, prevAnswer: c.answer };
          touched.push(marked);
          return marked;
        });
    }));
    children = redone;
    // 只重审「重做过的那几份」，没动过的票原样保留。
    // 2026-12-03 实测（codebuddy 3 路，同一任务 --no-fix vs 默认）：
    // 第二轮把三份全重审 → 一份被救回，两份**字节没变**的却被翻成 REVISE。
    // 那不是产物变坏，是判官第二次读换了口气（judge re-roll）——
    // 用它算「重做赔了几份」会把重做的真实收益算反（实测 2/3 → 1/3，全假）。
    // 没被改过的产物不可能变差，它的票不该被重掷。
    let mergedReviews = current.reviews;
    if (touched.length) {
      const re = await reviewOnce(touched);
      const fresh = new Map(((re && re.reviews) || []).map((x) => [x && x.id, x]));
      mergedReviews = current.reviews.map((rv) => {
        if (!badIds.has(rv.id)) return rv;
        return fresh.get(rv.id) || rv;
      });
      // 重审自己报的错（换人链全挂 / 父审没回）必须跟着走，否则「重做后没结论」会被
      // 上一轮那份 ACCEPT 的 summary 盖住。
      const summary = summarizeFanout(mergedReviews);
      if (current.summary && current.summary.preGate) summary.preGate = current.summary.preGate;
      if (re && re.summary && re.summary.error) summary.error = re.summary.error;
      current = { ...current, reviews: mergedReviews, summary, ms: (current.ms || 0) + ((re && re.ms) || 0) };
    }
    rounds.push({ round: rounds.length + 1, children, reviews: current.reviews, summary: current.summary });
    if (onProgress) onProgress({ phase: 'fix-done', summary: current.summary });
  }

  // 重做账（2026-12-03）：一次通过率既然是可算的生产力指标，就必须落进产物里。
  // 没有这三个数，「打开自愈」只是一句信仰 —— 读产物的人看不出这一轮到底救回了什么、又赔进了什么。
  const verdictOfId = (list, id) => {
    const hit = (list || []).find((x) => x && x.id === id);
    return hit && hit.verdict != null ? String(hit.verdict).toUpperCase() : null;
  };
  const allIds = children.map((c) => c.id);
  const firstPassIds = allIds.filter((id) => verdictOfId((rounds[0] || {}).reviews, id) === 'PASS');
  const finalPassIds = allIds.filter((id) => verdictOfId(current.reviews, id) === 'PASS');
  const rework = rounds.length > 1 ? {
    rounds: rounds.length - 1,
    total: allIds.length,
    firstPass: firstPassIds.length,
    finalPass: finalPassIds.length,
    // 救回来的是「第一轮没过、重做后过了」；赔进去的是「第一轮过了、重做后反而没过」——
    // 后者虽然罕见，但正因为罕见才必须看得见：它说明重做把一份对的改坏了。
    recovered: finalPassIds.filter((id) => !firstPassIds.includes(id)),
    worsened: firstPassIds.filter((id) => !finalPassIds.includes(id)),
  } : null;

  // childrenMs 取「子会话阶段」的实际时长（流式送审后它不等于 t1-t0：
  // 父审已经在子会话还没全回来时开工了，两者重叠，不能相加也不能互相覆盖）。
  const elapsed = { childrenMs: Number.isFinite(first.childMs) ? first.childMs : t1 - t0, reviewMs: llmReviewMs, totalMs: Date.now() - t0, rounds: rounds.length };

  // 真实跑过的父审也进台账：探活只是模拟（一份产物三张票），真跑的成/败更有信息量。
  // reviewLane 是 'injected'（测试注入 ask）时不记 —— 那不是真实通道的可用性。
  if (reviewLane && reviewLane !== 'injected') {
    const laneErr = (current.errs && current.errs.length) ? current.errs.join('；') : null;
    const verdictOfRun = judgeReviewerRun({ laneErr, reviews: current.reviews });
    appendEntry(cwd, { lane: reviewLane, ok: verdictOfRun.ok, ms: elapsed.reviewMs, reason: verdictOfRun.reason, chunks: current.raw ? current.raw.length : 0, source: 'fanout' });
  }

  // 整批过了就清账：checkpoint 是「这次没跑完」的证据，不是永久缓存。
  // 留着的后果是下次同一个 run id 会把旧产物当成新结果交上去 —— 那比慢更坏。
  // 判据看 state，不看 verdict：summarizeFanout 只返回 {value, state, counts, total}，
  // 从来没有 verdict 字段 —— 旧判据 `summary.verdict === 'PASS'` 恒假，checkpoint 永远清不掉。
  // 2026-11-29 审计：判据看了一个不存在的字段。语义是「这次跑完了就清账」：
  // ACCEPT / REVISE / partial 都算跑完；unreviewed（一张票都没有）算没跑完，留着续跑。
  if (chkOn && current.summary && String(current.summary.state || '').toUpperCase() !== 'UNREVIEWED') clearChk(chkPath);
  const writerLanes = [...new Set(jobs.map((j) => (typeof j === 'function' ? 'codebuddy' : (j.lane || 'codebuddy'))))];

  return {
    task, cwd: realCwd || cwd, shadowDir: (shadowRun && shadowRun.dir) || null,
    cleanupShadow: (shadowRun && shadowRun.cleanup) || null,
    parts: n, plan: planned, planDesc, probes, skippedLanes, children, reviews: current.reviews, summary: current.summary, notes: note, penalty, partsHint,
    // 机械核过率（G2）：这是「子会话有没有给可核对位置」的唯一数字。
    // 它跟 verdict 是两件事 —— 位置核得上不代表结论对，父审还得判语义。
    fold: foldStats(children),
    // 父审读的是原文还是折叠表 —— 这件事必须能从产物里读出来，不能靠猜。
    reviewFromFold: fromFold,
    brief: fromFold ? briefSummary(children) : null,
    // 早停事实 + 置信门控给的下一步 + 树形账（第几层、能不能再加深、花了多少）
    earlyStop: earlyStopInfo || null,
    gate: confidenceGate((foldStats(children) || {}).rate),
    tree: treeMeta({ depth: opts.depth, depthMax: opts.depthMax, parentTaskId: opts.parentTaskId, lineage: opts.lineage, children: children.length, retries: children.reduce((a, c) => a + Math.max(0, (Number(c.foldAttempts) || 1) - 1), 0) }),
    split: splitPlan && splitPlan.chunks && splitPlan.chunks.length ? { desc: describeSplit(splitPlan), chunks: n, units: splitPlan.units.length } : null,
    merged: mergeParts(children, splitPlan),
    reviewRaw: current.raw, elapsed, rounds, error: current.summary.error || null,
    // 谁审的：产物与汇总里都要留痕，否则事后无法回答「这份结论是不是同源自审」。
    reviewLane,
    // "同源/异源" 必须比真实的写手通道，不能比 planned/injected 这种占位符 ——
    // 旧写法 `reviewLane === (planned ? 'planned' : ...)` 恒为 false，把 8 次同源跑全标成了「（异源）」。
    writerLane: opts.ask && !planned ? 'injected' : writerLanes.join(','),
    homogeneous: reviewLane === 'injected' ? !!(opts.ask && !planned) : writerLanes.includes(reviewLane),
    // 台账原本推荐的那条通道，与实际退回原因 —— 两个字段一起留痕，
    // 否则「想异源但起不来、退回自审」这件事在产物里会彻底消失（那正是旧 bug 的形态）。
    reviewWanted: reviewWanted || reviewLane,
    reviewSource,
    reviewFallback,
    // 换人链的完整足迹：谁先被判失败、最后谁给了结论。没有这个字段，
    // 事后只看到「父审是 ollama」，看不出它本来是 trae 并且超时了。
    reviewFallbacks: reviewFallbacks.slice(),
    // 仓库地图有没有真进过提示词。没进 = 盲父审还是在凭印象判（这条要能看见，不能靠猜）。
    repoMap: repoMapUse.used ? { chars: repoMapUse.chars } : null,
    // 补票记录：asked（漏几条）/ got（补到几条）/ lane（谁补的）。null = 这次没漏票。
    voteRetry: current.voteRetry || (current.summary && current.summary.voteRetry) || null,
    // 重做账：轮数 / 首轮过几份 / 末轮过几份 / 救回谁 / 改坏了谁。null = 这次没进重做回路。
    rework,
    // 削路记录：dropped（削了谁）/ plannedParts（原计划几路）/ parts（实际几路）。
    // null = 账本这次根本没说，也没标黑任何通道。
    // 2026-12-01 修：只要账本插手过（标黑了但没削，或真削了）就要落出来 ——
    // 原来的守卫要求 dropped 非空，于是「标黑了但只有它一路所以照派」这条最需要解释的情况
    // 反而一个字都不留，读者只看到 stderr 里一闪而过的提示。
    // dropped: [] 的意思很明确：没削。note 里写清为什么没削。
    penalty: (penalty && (penalty.dropped.length || penalty.note)) ? penalty : null,
  };
}
export function finishFanout(result, dir) {
  // 先落快照再写 FANOUT.md：产物里引用的行号只对「当时那些字节」有意义，
  // 事后拿现在的仓库核引用等于测「仓库动过没有」（2026-11-17 盲测踩过）。
  try {
    const texts = (result.children || []).map((c) => String(c.raw || '') + '\n' + String(c.answer || '') + '\n' + String(c.evidence || ''));
    writeSnapshot(dir, { cwd: result.shadowDir || result.cwd || process.cwd(), texts });
  } catch (e) {
    // 快照落不下不该带崩调用方，但绝不能静默：盲测需要知道这份产物没有快照。
    process.stderr.write('[snapshot] 没落成：' + (e && e.message) + '\n');
  }
  if (result.cleanupShadow) { try { result.cleanupShadow(); } catch {} result.cleanupShadow = null; }
  const file = writeFanout(dir, { task: result.task, children: result.children, reviews: result.reviews, summary: result.summary, merged: result.merged, reviewRaw: result.reviewRaw, meta: { elapsed: result.elapsed, parts: result.parts, notes: result.notes || '', split: result.split || null, reviewLane: result.reviewLane || null, reviewWanted: result.reviewWanted || null, reviewFallback: result.reviewFallback || null, reviewSource: result.reviewSource || null, homogeneous: result.homogeneous !== false, reviewFallbacks: result.reviewFallbacks || null, voteRetry: (result.summary && result.summary.voteRetry) || null, rework: result.rework || null, penalty: result.penalty || null, partsHint: result.partsHint || null, repoMap: result.repoMap || null, fold: result.fold || null, reviewFromFold: result.reviewFromFold === true, brief: result.brief || null, earlyStop: result.earlyStop || null, gate: result.gate || null, tree: result.tree || null } });
  // 通道账本（2026-11-29 · 欠账 G1）。放在 writeFanout 之后：产物是主链，账本是审计，
  // 但账本写不进去必须出声 —— 静默丢账等于让「判了 328 批一次没沉淀」再发生一遍。
  try {
    const rec = recordReputation(result.shadowDir || result.cwd || process.cwd(), { dir, task: result.task, children: result.children, reviews: result.reviews, summary: result.summary, meta: { reviewLane: result.reviewLane || null } });
    if (!rec.written) process.stderr.write('[reputation] 这批没有票可记（父审没给票，账本不造记录）\n');
  } catch (e) {
    process.stderr.write('[reputation] 账本写失败（不影响产物）：' + String((e && e.message) || e) + '\n');
  }
  // 机读裁定落盘。此前父审的票只活在 `atwo fanout --json` 的 stdout 里 —— 磁盘上只剩 MERGED.md 散文，
  // 于是下游（适配层 / 盲测 / 验收）只能读散文，units[].outcome 永远只能是 unknown。
  // 2026-11-25 适配层一读就抓出这条缺口：它不是「读不懂」，是「根本没人写过」。
  try {
    const v = {
      contract: 'atwo-verdict/1',
      at: new Date().toISOString(),
      task: result.task || null,
      state: (result.summary && result.summary.state) || null,
      counts: (result.summary && result.summary.counts) || null,
      // 2026-11-28 实测：这一行原来读的是 result.meta.reviewLane，而 finishFanout 拿到的是 result 本身，
      // result.meta 从来不存在 → 落盘的 reviewLane 恒为 null。后果：事后看到「0 张票」却查不出
      // 是哪条通道审的（那批是 ollama —— 读不到仓库，本来就给不出引文）。归因线索断在落盘这一行。
      reviewLane: result.reviewLane || (result.meta && result.meta.reviewLane) || null,
      units: (result.reviews || []).map((r) => ({
        id: r.id,
        verdict: r.verdict == null ? null : String(r.verdict),
        blockedBy: r.blockedBy || null,
        why: String(r.reason || r.why || '').slice(0, 600),
      })),
      note: '这是父审与机械闸门的原票，不是重新解释过的结论；state=unreviewed 表示没人给票，不是通过。',
    };
    fs.writeFileSync(path.join(dir, 'VERDICT.json'), JSON.stringify(v, null, 2) + String.fromCharCode(10), 'utf8');
  } catch (e) {
    process.stderr.write('[verdict] 没落成：' + ((e && e.message) || e) + String.fromCharCode(10));
  }
  // 交接单：写手交的是散文，评审与验收要的是「改了哪些文件 / 怎么验」这一层。
  // 单独落一份 HANDOFF.md，是为了让下游只读单就能判断该不该放行，不必翻 20KB 的 FANOUT.md。
  try {
    const handoff = handoffFromRun({ task: result.task, children: result.children, summary: result.summary, now: new Date().toISOString() });
    fs.writeFileSync(path.join(dir, 'HANDOFF.md'), renderHandoff(handoff), 'utf8');
    if (typeof RESULT !== 'undefined' && RESULT && RESULT.data) RESULT.data.handoff = { file: path.join(dir, 'HANDOFF.md'), files: handoff.files.length, ok: checkHandoff(handoff).ok };
  } catch (e) {
    // finishFanout 是模块级函数，拿不到 onProgress；交接单失败不该带崩调用方，但必须留痕。
    process.stderr.write('[handoff] 没落成：' + ((e && e.message) || e) + String.fromCharCode(10));
  }
  // 2026-12-07 哈希链（借 Hyphae v2 的做法）：产物全写完才盖，链只记字节、不解释语义。
  // 盖不上不许静默 —— 但也不能带崩交付：产物已经落地，缺的只是「外人能独立核」这一层。
  try {
    const s = sealChain(dir);
    if (s && s.ok) process.stderr.write('[chain] 已盖章 ' + s.entries + ' 个产物 · 头 ' + String(s.head).slice(0, 12) + '…' + String.fromCharCode(10));
  } catch (e) {
    process.stderr.write('[chain] 盖章失败（产物照样交付，这份没进链）：' + ((e && e.message) || e) + String.fromCharCode(10));
  }
  return file;
}
/**
 * 墙钟兜底。2026-11-16 实测：一次 3 路子会话 + 父审跑了 17 分钟没有任何输出，
 * 而每路都有自己的 timeoutMs（180s）—— 说明「每路超时」不等于「整体会结束」：
 * 子进程被 kill 但它的孙进程仍握着 stdout 管道，promise 就永远等不到 close。
 *
 * 所以整体必须有一个外部上限：到点就带着「已经拿到的部分」返回，并明确标记
 * deadlineHit —— 不许伪装成通过，也不许无声挂死。上层（atwo fanout）看到
 * deadlineHit 直接退出 5（通道失败），而不是当成 REVISE 或 PASS。
 *
 * 注意：race 输掉的 work 分支不会被取消（Node 没有取消语义），它会在后台跑完。
 * 这是可接受的：进程本来就要退出，泄漏的只是一个已经没人等的 promise。
 */
export async function runFanout(opts) {
  const timeoutMs = Number(opts && opts.timeoutMs) || 180000;
  const deadlineMs = Number(opts && opts.deadlineMs) || (timeoutMs * 2 + 120000);
  let timer = null;
  const guard = new Promise((resolve) => {
    // 不 unref：这个定时器此刻是唯一会让事件循环活下去的东西（work 分支可能已经
    // 卡在没有 close 的管道上），unref 会直接让进程退出，连兜底返回值都拿不到。
    timer = setTimeout(() => resolve({ __deadline: true }), deadlineMs);
  });
  // G3：连续 ${PENALTY_STREAK} 次被父审判「重做」的通道，这次先不派。
  // 削路必须留话 —— 静默少派一路，事后没人说得清「为什么这次只有两路」。
  // 削路发生在 runFanoutInner 里（jobs 在那里才建好），这里只负责把它带出来。
  let res;
  try {
    res = await Promise.race([runFanoutInner(opts), guard]);
  } finally {
    if (timer) clearTimeout(timer);
  }
  // inner 一跑起来就可能已经削过路（jobs 在它里面建），deadline 分支也要带出来 —— 
  // 否则「整体超时」会被读成「什么都没发生」，而实际上少派那一路是有原因的。
  const penalty = (res && res.penalty) || null;
  if (res && res.__deadline) {
    return {
      task: String((opts && opts.task) || ''),
      parts: clampFanoutParts((opts && opts.parts) || 3),
      children: [],
      reviews: [],
      summary: { value: 0, state: 'unreviewed', counts: { PASS: 0, REVISE: 0, unreviewed: 0 }, total: 0, deadlineHit: true },
      reviewRaw: '',
      elapsed: { childrenMs: deadlineMs, reviewMs: 0, totalMs: deadlineMs, rounds: 0 },
      rounds: [],
      error: 'deadline：整体跑了 ' + Math.round(deadlineMs / 1000) + 's 仍未收齐（每路超时不会让整体结束 —— 见 runFanout 注释）',
      deadlineHit: true,
      penalty,
    };
  }
  return res;
}