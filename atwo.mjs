#!/usr/bin/env node
/**
 * atwo — 五个动词管住整套工作流。
 *
 * 它自己不实现派活、验收、评审：只做三件事 ——
 *   1) 转发给 orchestra.mjs / .atw 脚本
 *   2) 检查前置条件（没有 in-progress 任务就不许派活）
 *   3) 把结果说成人话
 *
 * 老命令一个都没删，全部还能用：atwo raw <原命令> 直接转过去。
 */
import { spawn, spawnSync } from 'node:child_process';
import { planGc, applyGc, formatGcPlan } from './lib/worktree-gc.mjs';
import { planCommit, formatCommitPlan, stagedFiles, adoptedOf } from './lib/commit-guard.mjs';
import { appendLog } from './lib/memory.mjs';
import { sessionInfo, createSession, dropSession, listSessions, formatSession, SESSION_ENV } from './lib/session.mjs';
import { attestFiles, auditAttestations, formatAudit, appendAttestation, readAttestations } from './lib/accept-attest.mjs';
import { signinAll, formatSignin } from './signin/index.mjs';
import { checkDrifts, formatDrifts } from './lib/drift.mjs';
import { seal as sealChain, verify as verifyChain, formatVerify as formatChain } from './lib/evidence-chain.mjs';
import { auditBatch, formatRealBatch } from './lib/real-batch.mjs';
import { run as runDispatch, formatDispatch, tablePath as dispatchTablePath, pickRun, formatPick } from './lib/dispatch-cli.mjs';
import { engines as adapterEngines, sniff as adapterSniff, unify as adapterUnify, formatView as adapterFormatView, challengeAll as adapterChallengeAll, emit as adapterEmit, formatChallenge as adapterFormatChallenge, formatHandoff as adapterFormatHandoff, submit as adapterSubmit, formatReceipt as adapterFormatReceipt } from './lib/adapter.mjs';
import { indexOf as artifactIndexOf, writeIndex as artifactWriteIndex, formatIndex as artifactFormatIndex } from './lib/artifact-index.mjs';
import { toRows as queryToRows, queryTables, formatQuery as queryFormat, sqlHint as querySqlHint } from './lib/index-query.mjs';
import * as COUNCIL from './lib/council-cli.mjs';
import * as PROOF from './lib/proof.mjs';
import * as REPOMAP from './lib/repomap.mjs';
import * as DIFFSCOPE from './lib/diffscope.mjs';
import * as IMPACT from './lib/impact.mjs';
import * as SPEC from './lib/spec-check.mjs';
import * as VMJUDGE from './vm/judge.mjs';
import * as PUB from './lib/public-api.mjs';
import { makeBuildVerb } from './lib/build-cli.mjs';
import * as MERGE from './lib/merge.mjs';
import * as MEASURE from './lib/measure.mjs';
import * as VERIFIED from './lib/verified-log.mjs';
import fs from 'node:fs';
import { discoverVotes as discoverReviewVotes } from './lib/review-feed.mjs';
import { parseLines, progressLine, classifyLine, decideAbort, summarizeRun } from './lib/supervise.mjs';
import { judgeVotes } from './vm/votes.mjs';
import { lateReviewNotice } from './lib/late-review.mjs';
import { listQueue } from './lib/queue.mjs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { groupByBehavior, splitByBehavior, renderDecisions } from './lib/divergence.mjs';
import { ledgerLine } from './lib/ledger.mjs';
import { summarize } from './lib/report.mjs';
import { quotaRecord, appendQuota } from './lib/quota-log.mjs';
import { selfLanded, detectTarget } from './lib/land.mjs';
import { makeFanoutVerb } from './lib/fanout-cli.mjs';
import { makePatchVerb } from './lib/patch-cli.mjs';
// done --fix 要自己派补丁：patch 动词那条路是给人敲的，收工回头这条要在进程内直接调。
import { runPatch, formatPatchResult } from './lib/writeback.mjs';
import { makeDrainVerb } from './lib/inbox-cli.mjs';
import { offerTask, formatOffer } from './lib/offer.mjs';
import { checkTarget, formatCheck } from './lib/check.mjs';
import { makeTourneyVerb } from './lib/tourney-cli.mjs';
import { makeEditVerb } from './lib/edit-cli.mjs';
import { makeStageVerb } from './lib/stage-cli.mjs';
import { makeQueueVerb } from './lib/queue-cli.mjs';
import { makeCostVerb } from './lib/cost-cli.mjs';
import { makePoolVerb } from './lib/pool-cli.mjs';
import { makeReviewVerb } from './lib/review-cli.mjs';
import { resolveAsk, laneIds, AUTO_LANES, resolveLaneId, suggestLane } from './lib/lanes.mjs';
import { makeArmyVerb } from './lib/army-cli.mjs';
import { makeTriageVerb } from './lib/triage-cli.mjs';
import { makeBlindVerb } from './lib/blind-objective.mjs';
import { lanesSnapshot, renderLanes } from './lib/lanesnap.mjs';
import * as REP from './lib/reputation.mjs';
import { makeBoardVerb } from './lib/board-cli.mjs';
import { makeRegressVerb } from './lib/regress-cli.mjs';
import { readHealthFromLog, renderHealth, laneFailureKinds, readEntriesFromLog } from './lib/lane-health.mjs';
import { reconcile, formatReconcile } from './lib/reconcile.mjs';
import { classifyOrphans, formatOrphans } from './lib/orphan.mjs';
import { parseWish, formatWish } from './lib/vow.mjs';
import { makeTailVerb, makeStopVerb } from './lib/runs-cli.mjs';
import { collectSelfcheck, renderSelfcheck } from './lib/selfcheck.mjs';
import { selftestAll, selftestLane, formatSelftest } from './lib/lane-selftest.mjs';
import { graphAge, renderGraphAge } from './lib/graph-age.mjs';
import { installHooks, hookStatus, removeHooks, formatHookStatus, formatInstall } from './lib/hooks.mjs';
import { VERBS, GLOBAL_FLAGS, EXIT_CODES, LIMITS, isHelp, checkFlags, positional, specOf, formatSpec, capsJson, valueFlagsOf } from './lib/cli-spec.mjs';
import { VERSION_TOKENS } from './lib/cli-spec.mjs';
import { buildManifest, formatManifest } from './lib/manifest.mjs';
import { codeOf } from './lib/error-codes.mjs';
const ATWO_NAME = 'Atwo';
const atwoVersion = () => {
  try { return JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version || '0.0.0'; }
  catch { return '0.0.0'; }
};
import * as LANDED from './lib/landed.mjs';
import { detectEnvironment, quickSelfCheck } from './lib/bootstrap.mjs';
import { probeReviewers, formatProbes } from './lib/reviewer-probe.mjs';
import { shouldDelegate, formatShould } from './lib/should.mjs';
import { runRedloop as RED_LOOP, formatRedloop as RED_FORMAT } from './lib/redloop.mjs';
import { fileHistory, formatHistory } from './lib/file-history.mjs';
import { runGate, formatGate, formatGateBrief, acceptTargets } from './lib/gate.mjs';
import { judgeOutcome, formatOutcome, exitForOutcome, judgeStall, pruneLanes, snapshotSince } from './lib/outcome.mjs';
import { checkCircuit, recordCircuit } from './lib/circuit.mjs';
import { sendAlert } from './lib/alert.mjs';
import { renderTests, runAffectedTests } from './lib/test-facts.mjs';
import { pitfallRecord, appendPitfall, readPitfalls, matchPitfalls, renderPitfalls } from './lib/pitfalls.mjs';
import { scoreRecord, appendScore, readScore, summarizeScores, dailyTrend, delta } from './lib/score.mjs';
// 抽查（2026-11-21）：随机挑一条通道真发一句话。11-20 一天四次「日志看着像跑过了、其实没派给它」，
// 靠人盯日志抓不全，所以让程序按概率自己验。
import * as OPENQ from './lib/openq-cli.mjs';
import * as GRANTS from './lib/grants-cli.mjs';
import * as TRUTH from './lib/truth-cli.mjs';
import * as EXT from './lib/external-truth.mjs';
import * as TREE from './lib/tree-run.mjs';
import { planTree as planTreeSplit } from './lib/tree-split.mjs';
import { makeTruthVerb } from './lib/truth-verb.mjs';
import * as BRIEF from './lib/brief-cli.mjs';
import * as DECIDE from './lib/decision.mjs';
import { makeSpotVerb } from './lib/spot-cli.mjs';
import { shouldSpot, pickSpot, runSpot, recordSpot, checkRoute } from './lib/spotcheck.mjs';
import { routeTask as routeTaskOf } from './lib/swarm.mjs';
import { startBg, listJobs, readJob, jobsDir, classifyFailure } from './lib/bg.mjs';
import * as DIRLOCK from './lib/dir-lock.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 三个环境变量是测试缝（与 ATWO_TASKS_DIR 同一个理由）：测试要造「日志不可写」「假 orchestra」，
// 真去动 memory/log.jsonl 与界面既破坏性又慢。不设时行为与以前完全一致。
const ORCH = process.env.ATWO_ORCH || path.join(HERE, 'orchestra.mjs');
const ATW = path.join(HERE, '.atw');
const TASK_PY = path.join(ATW, 'scripts', 'task.py');
// 允许指向别的目录：测试要复现「一条任务都没有」的状态，真去清空 .atw/tasks 是破坏性的。
const TASKS_DIR = process.env.ATWO_TASKS_DIR || path.join(ATW, 'tasks');
const ACCEPT = path.join(HERE, 'packages', 'accept', 'bin', 'accept.mjs');
const LOG = process.env.ATWO_LOG || path.join(HERE, 'memory', 'log.jsonl');
const SCORE_LOG = process.env.ATWO_SCORE || path.join(HERE, 'memory', 'score.jsonl');
const PITFALL_LOG = process.env.ATWO_PITFALL || path.join(HERE, 'memory', 'pitfalls.jsonl');   // 坑账本：同一个坑不要修第二遍   // 验收分数账本：同名断言最近有没有变好
const MODE_FILE = process.env.ATWO_MODE_FILE || path.join(ATW, 'mode.json');

const STAGE = {
  discover: '想清楚要做什么',
  specify: '需求文档写好了，等你看一眼',
  slice: '正在拆任务',
  implement: '正在做',
  accept: '做完了，等你验收',
  completed: '已经完成',
};

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    // JSON_MODE 时必须 capture：spawnSync 用 stdio:'inherit' 时子进程直接写继承的文件描述符，
    // 完全绕过 Node 的 process.stdout.write 包装 —— 实测把 write 换成 ()=>true 之后，
    // 子进程的 123 照样出现在终端上。结果就是 atwo 的 --json 出口被架空：
    // `atwo raw stats --json` 打出来的是表格，不是 JSON。
    stdio: (opts.capture || JSON_MODE) ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
    cwd: opts.cwd || HERE,
    // crazy 档要改超时、禁缓存，只能通过环境变量传给 orchestra。
    // 不传 env 时 spawnSync 继承父进程，行为与以前完全一致。
    env: opts.env ? { ...process.env, ...opts.env } : process.env,
  });
  return { code: r.status == null ? 1 : r.status, out: r.stdout || '', err: r.stderr || '' };
}

// 本机 bash 里没有 python3 别名，必须 py -3
// python 解释器：Windows 上有 py 启动器，Linux/macOS 上没有。
// 2026-11-17 CI 实测：done 改状态失败 exit 2，根因就是 sh('py') ENOENT —— 而 done 的
// 状态只写在 task.json，改不动就等于收工不了。ATWO_PYTHON 可覆盖。
const PY_EXE = process.env.ATWO_PYTHON || (process.platform === 'win32' ? 'py' : 'python3');
const PY_PREFIX = process.platform === 'win32' ? ['-3'] : [];
const py = (args, opts) => sh(PY_EXE, [...PY_PREFIX, ...args], opts);
const orchestra = (args, opts = {}) => {
  const r = sh(process.execPath, [ORCH, ...args], { cwd: HERE, ...opts });
  // capture 模式下子进程的输出进的是 r.out/r.err，不转写就彻底丢了（终端上一个字都看不到）。
  // JSON 模式下 process.stdout.write 已被接管，这两行会落进 RESULT.log。
  if (JSON_MODE || opts.capture) {
    if (r.out) process.stdout.write(r.out);
    if (r.err) process.stderr.write(r.err);
  }
  return r;
};

// 派活守护（2026-11-16）：一次派活可能几分钟。以前用 spawnSync，跑完才回话——
// 中途某一路已经死了、或者整批卡住，人只能干等（实测一次 15 分钟零输出）。
// 这里改成流式：每一行都带上「跑了多久」，并且用 supervise 的三条判断决定要不要提前收尾。
// 环境变量 ATWO_GO_DEADLINE_MS 可改总上限（默认 15 分钟）。
function orchestraSupervised(argv, opts = {}) {
  return new Promise((resolve) => {
    const deadlineMs = Number(process.env.ATWO_GO_DEADLINE_MS) || 900000;
    const expected = Number(opts.expected) || 1;
    const startedAt = Date.now();
    const channels = [];
    let buf = '';
    let lastLine = '';
    let sawReview = false;
    let aborted = false;
    let abortReason = '';
    let lastOutputAt = 0;      // 最后一次有输出的时刻：judgeStall 靠它算「卡了多久」
    let stallNoted = false;    // 卡住只提示一次，别每秒刷屏

    const child = spawn(process.execPath, [ORCH, ...argv], {
      cwd: HERE,
      env: opts.env ? { ...process.env, ...opts.env } : process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    // orchestra 有两种写法，都得认：
    //   进度行  `[02:56:52] ✓ #1 codebuddy 103ms`（标记在前）
    //   报告头  `## #1  ✓  codebuddy  98ms`（标记在后）
    // 而且验收行 `  ✓ #1 lib/probe_add.mjs` 也长这样，所以只认计划内的通道名，别把文件名当通道。
    const laneSet = new Set(opts.lanes || []);
    const noteChannel = (text) => {
      // 必须用正则找 #N：报告头是 markdown 的 `## #1  ✓  codebuddy`，
      // 用 indexOf('#') 会命中 `##`，把 '##' 当成通道名（实测就是这么漏的）。
      const m = /#(\d+)/.exec(text);
      if (!m) return;
      const ok = text.includes('✓') && !text.includes('✗');
      const after = text.slice(m.index + m[0].length).replace(/[✓✗]/g, ' ').trim();
      const name = (after.split(/\s+/)[0] || '');
      if (!laneSet.has(name)) return;
      if (channels.some((c) => c.name === name)) return;
      // 报告头 `## #1  ✓  codebuddy  98ms` 自带耗时；额度账本按路记账要它（拿不到就是 0）
      const dm = /(\d+(?:\.\d+)?)\s*(ms|s)\b/.exec(after);
      const elapsedMs = dm ? Math.round(Number(dm[1]) * (dm[2] === 's' ? 1000 : 1)) : 0;
      channels.push({ name, ok, reason: ok ? '' : (text.trim().split(/\s+/).pop() || '失败'), elapsedMs });
    };

    const handleLine = (line) => {
      if (!line.trim()) return;
      lastLine = line;
      lastOutputAt = Date.now();
      // 颜色码会把「✓ #1 xxx」拆成 ✓+ESC+#…，直接拿原文匹配会一条都认不出来（实测 0/0 路成功）。
      const plain = line.replace(/\u001b\[[0-9;]*m/g, '');
      const kind = classifyLine(plain);
      if (kind === 'review') sawReview = true;
      noteChannel(plain);
      if (JSON_MODE) return;
      // 有意义的行加时间戳，噪音行原样透传（否则 orchestra 的表格会被拆得看不出结构）
      if (kind === 'noise') process.stdout.write(line + '\n');
      else process.stdout.write(progressLine({ elapsedMs: Date.now() - startedAt, text: line }) + '\n');
    };

    const checkAbort = () => {
      if (aborted) return;
      // P0-2 停顿判定：20 秒没有新输出就告诉人一声（默认不中止，产物优先兜底）
      // 想要真中止就设 ATWO_STALL_ABORT_MS（毫秒），比如 45000。
      // 一直没输出时，基准必须是「开始时刻」而不是 0 —— 否则静默挂死永远不算卡（实测漏判）
      const st = judgeStall({ lastOutputAt: lastOutputAt || startedAt, now: Date.now() });
      if (st.stalled && !stallNoted) {
        stallNoted = true;
        RESULT.data.stall = { idleMs: st.idleMs, stallMs: st.stallMs };
        if (!JSON_MODE) {
          process.stdout.write('\n' + progressLine({ elapsedMs: Date.now() - startedAt, text: '⏳ ' + st.text }) + '\n');
        }
      }
      // 2026-11-17 改默认：从「只在显式设了才掐」变成「默认 60 秒掐」。
      // 60 秒是因为 codebuddy 是 CLI 子进程（首 token 要 20–40 秒），
      // 设成 30 秒会把整批在它开口之前就掐掉 —— 实测踩过一次。
      // 想退回旧行为写 ATWO_STALL_ABORT_MS=0。
      const hardEnv = process.env.ATWO_STALL_ABORT_MS;
      const hard = hardEnv === undefined ? 60000 : Number(hardEnv) || 0;
      if (hard > 0 && st.idleMs >= hard) {
        aborted = true;
        abortReason = '卡住 ' + Math.round(st.idleMs / 1000) + 's 没有新输出';
        if (!JSON_MODE) {
          process.stdout.write('\n' + progressLine({ elapsedMs: Date.now() - startedAt, text: '⛔ ' + abortReason + ' —— 提前收尾' }) + '\n');
        }
        child.kill('SIGTERM');
        const f2 = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* 已退 */ } }, 3000);
        if (f2.unref) f2.unref();
        return;
      }
      const d = decideAbort({
        elapsedMs: Date.now() - startedAt,
        deadlineMs,
        lastLine,
        channels,
        expectedChannels: expected,
        sawReview,
      });
      if (!d.abort) return;
      aborted = true;
      abortReason = d.reason;
      if (!JSON_MODE) {
        process.stdout.write('\n' + progressLine({ elapsedMs: Date.now() - startedAt, text: '⛔ ' + d.reason + ' —— 提前收尾' }) + '\n');
      }
      child.kill('SIGTERM');
      // orchestra 有子进程（GUI 通道），SIGTERM 未必一次收干净
      const force = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* 已经退了 */ } }, 3000);
      if (force.unref) force.unref();
    };

    const timer = setInterval(checkAbort, 1000);
    if (timer.unref) timer.unref();

    child.stdout.on('data', (chunk) => {
      const cut = parseLines(buf + chunk.toString());
      buf = cut.rest;
      for (const line of cut.lines) { handleLine(line); checkAbort(); }
    });
    child.stderr.on('data', (chunk) => {
      if (!JSON_MODE) process.stderr.write(chunk.toString());
    });
    child.on('error', () => {
      clearInterval(timer);
      resolve(EXIT.channel);
    });
    child.on('close', (code) => {
      clearInterval(timer);
      if (buf) handleLine(buf);
      const elapsedMs = Date.now() - startedAt;
      const s = summarizeRun({ channels, elapsedMs });
      // 一路都没认出来（比如 orchestra 换了输出格式）时不许谎报 0/0，只报「完成」与耗时。
      // 被守护掐掉的，不能说「完成」——那是撒谎。
      let text;
      if (aborted) text = '已中止（' + abortReason + '）· 用时 ' + (elapsedMs / 1000).toFixed(1) + 's';
      else if (s.total === 0) text = '完成 · 用时 ' + (elapsedMs / 1000).toFixed(1) + 's';
      else text = s.text;
      if (!JSON_MODE) process.stdout.write('\n' + progressLine({ elapsedMs, text }) + '\n');
      RESULT.data.run = { channels, elapsedMs, aborted, stalled: stallNoted };
      if (aborted) return resolve(EXIT.channel);
      resolve(code == null ? EXIT.channel : code);
    });
  });
}

// 退出码表（定死，别让调用方靠读文案猜）：
//   0 成功 / 2 用法错 / 3 前置不满足 / 4 验收不过 / 5 通道错 / 6 预算超
const EXIT = { ok: 0, usage: 2, precondition: 3, accept: 4, channel: 5, budget: 6, internal: 6 };

function die(msg, code = 2) {
  console.log(msg);
  return code;
}

// ─────────────────────────── 运行档位 ───────────────────────────

/**
 * 三档。**strict 是默认，而且不靠文件存在**：
 * .atwo/mode.json 不存在 = strict。默认值一旦依赖「建过档」，
 * 换机器 / 清目录 / 重装之后就丢了，而那时候没人会记得回来补。
 */
const MODES = {
  strict: { name: 'strict', label: '按任务量', hint: '小活少派、大活全押' },
  crazy: { name: 'crazy', label: '不计消耗', hint: '四路全上 + 三评审 + 返工三轮 + 禁缓存' },
  off: { name: 'off', label: '流程关闭', hint: '只转发，不拦' },
};

/** size 决定闸门硬度。S 单路不评、M 两路一评、L 四路两评。 */
const SIZE_PLAN = {
  S: { lanes: ['codebuddy'], review: 0 },
  M: { lanes: ['codebuddy'], review: 1 }, // 2026-11-17：去掉常空产出的 trae，评审由 probeReviewers 另挑
  L: { lanes: null, review: 2 }, // null = 四路全上
};

const CRAZY_PLAN = { lanes: null, review: 3, maxFix: 3 };

function readMode() {
  try {
    const j = JSON.parse(fs.readFileSync(MODE_FILE, 'utf8'));
    if (j && MODES[j.mode]) return { ...MODES[j.mode], since: j.since || null, by: j.by || null };
  } catch { /* 文件不存在 / 坏掉，都回 strict —— 这才是「装上就生效」 */ }
  return { ...MODES.strict, since: null, by: null };
}

function writeMode(name) {
  fs.mkdirSync(path.dirname(MODE_FILE), { recursive: true });
  const body = { mode: name, since: new Date().toISOString(), by: process.env.ATWO_BY || 'dsh' };
  fs.writeFileSync(MODE_FILE, JSON.stringify(body, null, 2) + '\n', 'utf8');
  return body;
}

/** 从 args 里抠「带值开关」，抠掉的部分不再当成位置参数。 */
function takeOpt(args, name) {
  const rest = [];
  let val = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === name) { val = args[i + 1] == null ? '' : args[i + 1]; i++; continue; }
    if (a.startsWith(name + '=')) { val = a.slice(name.length + 1); continue; }
    rest.push(a);
  }
  return { val, rest };
}

function cmdMode(args) {
  if (!args.length) {
    const m = readMode();
    console.log('当前档位  ' + m.name + ' · ' + m.label);
    if (m.name === 'strict') {
      console.log('生效方式  默认档，没有 mode.json 就是这个（不需要任何操作）');
    } else {
      console.log('切换时间  ' + (m.since || '（未知）') + (m.by ? '  由 ' + m.by : ''));
    }
    console.log('这一档    ' + m.hint);
    console.log('');
    if (m.name === 'strict') {
      console.log('按任务量派活：S 单路不评 / M 两路一评 / L 四路两评');
      console.log('切档：atwo mode crazy    不计消耗');
      console.log('      atwo mode off      这次别走流程');
    } else if (m.name === 'crazy') {
      console.log('派活：四路全上 · 评审 3 个 · 返工最多 3 轮 · 超时 ×1.5 · 禁缓存');
      console.log('回去：atwo mode strict');
    } else {
      console.log('派活：直接转发给 orchestra，不检查任务记录');
      console.log('回去：atwo mode strict');
    }
    return 0;
  }
  const want = String(args[0]).toLowerCase();
  if (!MODES[want]) {
    return die([
      '不认识的档：' + args[0],
      '',
      '三个合法值：',
      '  strict   按任务量（默认）',
      '  crazy    不计消耗',
      '  off      暂时关闭',
    ].join('\n'));
  }
  const body = writeMode(want);
  console.log('✓ 已切到 ' + want + ' · ' + MODES[want].label);
  console.log('  ' + MODES[want].hint);
  console.log('  记在 .atwo/mode.json（' + body.since + '）');
  console.log('  回去：atwo mode strict');
  return 0;
}

function listTasks() {
  if (!fs.existsSync(TASKS_DIR)) return [];
  const out = [];
  for (const name of fs.readdirSync(TASKS_DIR)) {
    const f = path.join(TASKS_DIR, name, 'task.json');
    if (!fs.existsSync(f)) continue;
    try {
      const j = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (j.status === 'completed') continue;
      out.push({ dir: path.join(TASKS_DIR, name), json: f, ...j });
    } catch { /* 坏文件跳过，不让它拖垮整个列表 */ }
  }
  // updatedAt 只到「天」（实测两个任务都是 "2026-11-16"），同一天里排不出先后，
  // 于是 activeTask 会稳定地选错 —— 派活就派到上一件活的账上。
  // createdAtMs 是我们自己写的毫秒时间戳，能区分；没有它时退回字符串比较。
  return out.sort((a, b) => {
    const am = Number(a.createdAtMs || 0), bm = Number(b.createdAtMs || 0);
    if (am !== bm) return am - bm;
    return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
  });
}

/**
 * 正在做的那个：implement 优先，其次 accept。
 * 同类里取**最新建的那个** —— 取第一个会把一周前的旧任务当成当前任务，
 * 实测 `atwo state` 曾因此显示 11-15-review-fallback 而不是刚建的 atwo-v1。
 */
function activeTask() {
  const list = listTasks();
  const pick = (st) => { const x = list.filter((t) => t.status === st); return x.length ? x[x.length - 1] : null; };
  return pick('implement') || pick('accept') || null;
}

function lastLog(n = 1) {
  if (!fs.existsSync(LOG)) return [];
  try {
    const lines = fs.readFileSync(LOG, 'utf8').trim().split('\n');
    return lines.slice(-n).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}

function usage() {
  // 动词表从 lib/cli-spec.mjs 生成，不在这里手写第二份 ——
  // 手写过一次，就漂了：usage 承诺「加 --help 看每个动词的参数」，
  // 而代码里根本没有分动词 help，--help 被 fanout 当成任务真派出去了三个子会话。
  const L = [];
  L.push('atwo（产品名 mg）— 给你的东西一个能核的结论。人看结论，机器读 --json。');
  L.push('');
  L.push('先自学（不花钱、不派活）：');
  L.push('  atwo caps --json            全部动词 + 参数 + 退出码 + 上限，一屏 JSON');
  L.push('  atwo help <动词> [--json]   单动词完整规格');
  L.push('');
  // 默认视野只列产品面七个；其余折叠成一行。规格书不该第一屏放 52 条 ——
  // 第一次用的人要的是「我该敲哪一条」，不是「你能做多少件事」。
  const PRODUCT = ['check', 'gate', 'judge', 'fanout', 'patch', 'offer', 'doctor'];
  L.push('你会用到的就这几条：');
  for (const k of PRODUCT) {
    const v = VERBS[k];
    if (!v) continue;
    const cost = v.cost === 'spawn' ? '[派活·花钱]' : v.cost === 'io' ? '[本地·免费]' : '[不动]    ';
    L.push('  atwo ' + k.padEnd(7) + cost + ' ' + v.summary);
  }
  L.push('');
  const bench = Object.keys(VERBS).filter((k) => !PRODUCT.includes(k) && k !== 'dev');
  L.push('工作台（' + bench.length + ' 条，干具体活才用）：atwo dev list 看全部分类 · atwo dev <动词> 直接调');
  L.push('');
  L.push('档位（.atwo/mode.json 不存在 = strict，装上就生效）：');
  L.push('  strict   按任务量：S 单路不评 / M 两路一评 / L 四路两评');
  L.push('  crazy    不计消耗：四路全上 · 评审 3 个 · 返工 3 轮 · 超时 ×1.5 · 禁缓存');
  L.push('  off      只转发，不检查任务记录');
  L.push('');
  L.push('全局开关：' + Object.entries(GLOBAL_FLAGS).map(([k, d]) => k + '（' + d + '）').join(' · '));
  L.push('上限：parts ≤ ' + LIMITS.maxParts + ' · timeout 默认 ' + LIMITS.defaultTimeoutMs + 'ms · 自愈 ≤ ' + LIMITS.maxFixRounds + ' 轮');
  L.push('');
  L.push('退出码（机器判成败只看这个，不要靠读文案）：');
  for (const [c, d] of Object.entries(EXIT_CODES)) L.push('  ' + c + '  ' + d);
  L.push('');
  L.push('铁律：-h / --help / help 在任何位置都只是求助，不会变成任务文本；不认识的参数一律退出 2。');
  console.log(L.join(String.fromCharCode(10)));
}

function cmdNew(args) {
  const { val: sizeRaw, rest } = takeOpt(args, '--size');
  // 不给 --size 就是 M：绝大多数任务是一个模块 / 一份文档，M 的两路一评正对
  const size = sizeRaw == null || sizeRaw === '' ? 'M' : String(sizeRaw).toUpperCase();
  if (!SIZE_PLAN[size]) return die('--size 只能是 S / M / L（收到 ' + sizeRaw + '）');
  const title = rest.join(' ').trim();
  if (!title) return die('用法：atwo new "一句话说清你要做什么" [--size S|M|L]');
  const slug = 'atwo-' + Date.now().toString(36).slice(-6);
  const r = py(['.atw/scripts/task.py', 'create', title, '--slug', slug, '-p', 'P1', '--no-start', '-d', title], { capture: true });
  if (r.code !== 0) return die('建任务失败：' + (r.err.trim() || r.out.trim()));
  const m = r.out.match(/\.atw[\/\\]tasks[\/\\]([^\s]+)/);
  const taskId = m ? m[1] : slug;

  // size 写进 task.json —— 存文件而不是每次问，是因为「按任务量」必须可复现：
  // 明天再来跑同一个任务，不该因为记不清而换了档位。
  try {
    const jf = path.join(TASKS_DIR, taskId, 'task.json');
    const j = JSON.parse(fs.readFileSync(jf, 'utf8'));
    j.size = size;
    // task.py 的 createdAt 只精确到天，同一天建两个任务就分不出先后；
    // listTasks 排序靠它，选错会让派活的账记到上一件活身上。
    j.createdAtMs = Date.now();
    fs.writeFileSync(jf, JSON.stringify(j, null, 2) + '\n', 'utf8');
  } catch (e) {
    console.log('（size 没写进 task.json，本次按 ' + size + ' 走：' + e.message + '）');
  }

  const sp = SIZE_PLAN[size];
  console.log('✓ 建好了：' + taskId + '   [' + size + ' 档 → ' + (sp.lanes ? sp.lanes.length : 4) + ' 路'
    + (sp.review ? ' + 评审 ' + sp.review : '，不评') + ']');
  console.log('');
  console.log('下一步二选一：');
  console.log('  · 直接开工：atwo go .atw/tasks/' + taskId + '/prd.md');
  console.log('  · 先写清需求再开工（推荐，返工最少）：编辑 .atw/tasks/' + taskId + '/prd.md');
  console.log('');
  console.log('档位不对：atwo new "..." --size S|M|L （S 单函数 / M 一个模块 / L 多文件）');
  return 0;
}

/**
 * 派活结束后记一行账。
 * 失败绝不影响主流程：账本没写成是可惜，把已经跑完的活搞崩是事故。
 */
function writeLedger(task, code) {
  try {
    const entry = lastLog(1)[0] || null;
    const plan = ledgerLine({ task, entry, code });
    // 决定日志要求「先 start 再 add」：没有 start 行时 add 会直接 exit 2
    // （实测原文：错误：日志还没有：这次对话先跑 start（带 --lang））
    const td = ['--task-dir', path.relative(HERE, task.dir).replace(/\\/g, '/')];
    // --session 显式传身份名：ATW 取不到对话编号时会自己猜，猜不到就报警「别的对话插写」（Q2）
    const sd = ['--session', 'dsh-lead'];
    py(['.atw/scripts/decision_log.py', 'start', '--lang', 'zh', ...td, ...sd], { capture: true });
    const args = ['.atw/scripts/decision_log.py', ...plan.args, ...td, ...sd];
    if (plan.mark) args.push('--mark', plan.mark);
    const r = py(args, { capture: true });
    if (r.code === 0) {
      console.log('');
      // 不在这里说「成功」：成败由 memory/log.jsonl 判定，决定日志只记人的判断（Q2）
      console.log('已记账：决定日志一行' + (plan.abnormal ? '（等你确认）' : '') + '；成败以 memory/log.jsonl 为准');
    } else {
      console.log('');
      console.log('记账没写成（结果不受影响）：' + (r.err.trim() || r.out.trim()).slice(0, 200));
    }
  } catch (e) {
    console.log('');
    console.log('记账异常（结果不受影响）：' + e.message);
  }
}

// 2026-11-20：不再手写白名单。手写的代价是「通道加了却漏在这张表外」——
// qoder 就是这样在档位外待了一整天（只有 --agent 手点才能用上）。
const ALL_LANES = AUTO_LANES;
// 2026-11-17：默认档只派这一路。它是唯一「CLI 直连、无 GUI 触摸、实测 33s 出活」的通道；
// GUI 三通道要先点界面、再等首字节，空产出与 300s 超时是常态（见 memory/log.jsonl）。
// 想要多视角就升档（--size L / crazy），别在 S/M 上白烧。
const FAST_LANES = ['codebuddy'];
// --agent 的合法值取编队表（含 deepseek/ollama/codex），与档位计划的 ALL_LANES 分开：
// 档位不该把已知跑不起来的 codex 也算进去，但人显式点名时不该被挡住。
const KNOWN_LANES = laneIds();
const DEFAULT_TIMEOUTS = {
  ORCH_TIMEOUT_TRAE: 120000,
  ORCH_TIMEOUT_DOUBAO: 120000,
  ORCH_TIMEOUT_WORKBUDDY: 300000,
  ORCH_TIMEOUT_CODEBUDDY: 300000,   // 2026-11-16 产物优先：180s 太紧，实测 177.2s 写完却被判超时
};

async function cmdGo(args) {
  const __t0 = Date.now();   // P0-1 产物优先：只认这之后落地的文件
  const mode = readMode();
  const { val: sizeRaw, rest: rest1 } = takeOpt(args, '--size');
  // --plan 只算参数不派活：四路全上的 crazy 真跑一次几分钟，验证档位不该花这个钱
  const planOnly = rest1.includes('--plan');
  // 坑账本：按任务文本（PRD + 参数）匹配已知坑，派活前先说清楚
  const pitfallHits = (() => {
    try {
      const cands = rest1.filter((a) => !a.startsWith('--'));
      let prdText = '';
      for (const c of cands) {
        try {
          if (fs.existsSync(c) && fs.statSync(c).isFile()) { prdText = fs.readFileSync(c, 'utf8'); break; }
        } catch { /* 忽略单个候选 */ }
      }
      return matchPitfalls(readPitfalls(PITFALL_LOG), prdText + ' ' + rest1.join(' '));
    } catch { return []; }
  })();
  if (pitfallHits.length > 0) {
    for (const line of renderPitfalls(pitfallHits)) console.log(line);
    RESULT.data.pitfalls = pitfallHits.map((r) => r.trigger);
  }
  // 图龄：六处融合里有三处读不到图会静默退回旧行为（切分不吃依赖、父审没有波及面、验收不跑测试）。
  // 只提示不阻断 —— 图过期不该拦住一次小修，但必须让人知道「现在眼睛是闭着的」。
  const gAge = (() => { try { return graphAge(HERE); } catch { return null; } })();
  if (gAge && (gAge.stale || !gAge.exists)) {
    console.log('⚠ ' + renderGraphAge(gAge));
    RESULT.data.graph = { exists: gAge.exists, stale: gAge.stale, reason: gAge.reason };
  }
  const src = rest1.filter((a) => !a.startsWith('--'));
  // --agent 不透传：路数由档位决定。放行它会让「本次：N 路」这行打印与真实参数对不上，
  // 而用户唯一能核对的就是那行（PRD R6）。
  const passThrough = rest1.filter((a) => a.startsWith('--') && !a.startsWith('--agent') && a !== '--plan' && a !== '--all-lanes' && a !== '--no-canary');

  const t = activeTask();
  if (!t && mode.name !== 'off') {
    return die([
      '现在没有正在做的任务 —— 不会替你派活。',
      '',
      '先建一个：atwo new "把你想让它做的事说成一句话"',
      '（这是故意的：没有任务记录就派活，出了问题查不到任何痕迹）',
      '',
      '确实不想走流程：atwo mode off（只影响这一次之后的派活）',
    ].join('\n'), EXIT.precondition);
  }
  if (!src.length) {
    return die([
      '任务：' + (t ? t.title : '（没有进行中的任务）'),
      '',
      '用法：atwo go <任务源> [--size S|M|L]',
      '  任务源可以是一个 .md（每段 # N 标题是一个独立任务），也可以是一句话。',
      t ? '  例：atwo go ' + path.relative(HERE, path.join(t.dir, 'prd.md')).replace(/\\/g, '/') : '',
    ].filter(Boolean).join('\n'));
  }

  let size = sizeRaw ? String(sizeRaw).toUpperCase() : '';
  if (size && !SIZE_PLAN[size]) return die('--size 只能是 S / M / L（收到 ' + sizeRaw + '）');
  if (!size) size = t && t.size ? String(t.size).toUpperCase() : 'M';
  if (!SIZE_PLAN[size]) size = 'M';

  const plan = mode.name === 'crazy' ? CRAZY_PLAN : SIZE_PLAN[size];
  // 2026-11-16：--agent 允许显式指定，而且必须让下面的「本次：N 路」跟着变
  const { val: agentRaw } = takeOpt(rest1, '--agent');
  let lanes = plan.lanes || ALL_LANES;
  // 2026-11-17：--all-lanes 强制四路并派（S/M 默认单/双路；L 档本来就是四路）
  if (!agentRaw && process.argv.includes('--all-lanes')) lanes = ALL_LANES;
  // 2026-11-17 速度优先：S/M 档默认只派一路（codebuddy）。
  // 依据（同机实测）：单件派活 codebuddy CLI 33.3s 出活；GUI 三通道空产出/超时 281.4s / 309.9s / 300s。
  // 四路并派在 S/M 上是「花四份时间买一份答案」，多视角只在 L 档（--size L）或 crazy 档才有意义。
  // 想强行四路：--all-lanes；想指定某几路：--agent a,b。
  if (!agentRaw && !plan.lanes) {
    const wantAll = process.argv.includes('--all-lanes') || process.env.ATWO_ALL_LANES === '1';
    lanes = mode.name === 'crazy' || size === 'L' || wantAll ? ALL_LANES : FAST_LANES;
  }
  if (agentRaw) {
    // 别名先归一（qwen / 千问 → qoder）：用户不会记得我们的内部 id。
    const picked = String(agentRaw).split(',').map((x) => x.trim()).filter(Boolean).map((x) => resolveLaneId(x) || x);
    const bad = picked.filter((x) => !KNOWN_LANES.includes(x));
    if (bad.length) return die('--agent 只支持 ' + KNOWN_LANES.join(' / ') + '（收到 ' + bad.join(',') + '）');
    if (!picked.length) return die('--agent 后面要写通道名：' + KNOWN_LANES.join(' / '));
    lanes = picked;
  }

  // 通道裁剪（2026-11-17）：账本里「近期有样本且 0 成功」的路，本轮不派。
  // 依据：今天四路征求看法时两路恒死，白占时间额度；人不会记得改 --agent，让账本来决定。
  // 只砍有样本的 0 成功率，不动没样本的；全砍光时照原样派（那说明账本坏了）。
  if (lanes.length > 1 && !rest1.includes('--force-lanes')) {
    try {
      const ledgerRows = fs.readFileSync(LOG, 'utf8')
        .split('\n')
        .filter((l) => l.trim())
        .map((l) => { try { return JSON.parse(l); } catch { return null; } })
        .filter(Boolean);
      const pr = pruneLanes(ledgerRows, lanes);
      if (pr.dropped.length) {
        console.log('▶ 通道裁剪：' + pr.dropped.map((d) => d.lane + ' 近 ' + d.samples + ' 次 0% 成功').join(' · ')
          + '（--force-lanes 可强留）');
        lanes = pr.kept;
      }
    } catch { /* 账本读不到就照常派活，别让记账问题拦了干活 */ }
  }

  // 派活前探活（P0-C，2026-11-17）：不通的通道 1.5 秒内摘掉。
  // 为什么值得：四路全死那天，每条 GUI 通道都要等满 15 秒 TTFB 才判死，
  // 70 秒墙钟里有 45 秒是在「等一个开局就知道死了的通道」。
  // 探活只证明客户端在、端口在听、CLI 文件在；不证明模型还在菜单里（那是 verifyModels 的事），
  // 也不证明额度够（只有真发一次才知道）。
  if (!rest1.includes('--no-canary') && lanes.length > 1) {
    try {
      const { canaryLanes, renderCanary } = await import('./lib/canary.mjs');
      const ms = Number(process.env.ATWO_CANARY_MS || 0);
      const c = await canaryLanes(lanes, ms > 0 ? { timeoutMs: ms } : {});
      if (c.results.length) console.log(renderCanary(c));
      const kept = c.kept.filter((a) => lanes.includes(a));
      const dropped = lanes.filter((a) => !kept.includes(a));
      if (kept.length && dropped.length) {
        console.log('  · 本次不派：' + dropped.join('、') + '（探活不通，省下各自的 15 秒判死等待）');
        lanes = kept;
      }
      RESULT.data.canary = { alive: c.alive, dead: c.dead.map((d) => d.agent), allDead: c.allDead };
    } catch (e) {
      // 探活自己坏掉不许拦住派活：这条路是优化，不是闸门
      console.log('  · 探活跳过（' + (e instanceof Error ? e.message : String(e)) + '）');
    }
  }

  // 通道守护（ATWO_GUARD=1 才开）：客户端挂了没人重启，无人值守就断在这一步。
  // 判断层 lib/lane-guard.mjs 是 owta 进化出来的（15 条判据），动作层只负责真去重启与落盘退避。
  if (process.env.ATWO_GUARD === '1' && RESULT.data.canary) {
    try {
      const { guardOnce } = await import('./lib/lane-guard-live.mjs');
      const { formatGuardReport } = await import('./lib/lane-guard.mjs');
      const ca = RESULT.data.canary;
      const probes = lanes.map((l) => ({
        lane: l,
        open: ca.alive.includes(l) ? true : (ca.dead.includes(l) ? false : null),
      }));
      const g = await guardOnce({ cwd: HERE, probes });
      console.log('  · 通道守护：' + formatGuardReport(g.summary));
      for (const a of g.actions) {
        if (a.action !== 'idle') console.log('    - ' + a.lane + ' ' + a.action + '（' + a.reason + '）');
      }
      RESULT.data.guard = { summary: g.summary, actions: g.actions };
    } catch (e) {
      // 守护自己坏掉不许拦住派活：它也是保险，不是闸门。
      console.log('  · 通道守护跳过（' + (e instanceof Error ? e.message : String(e)) + '）');
    }
  }

  const env = {};
  // 2026-11-16 修：超时基线必须无条件下发。以前只在 crazy 档里注入，
  // 于是 strict / S / off 档 ORCH_TIMEOUT_CODEBUDDY=300000 从没到达 orchestra 子进程，
  // 日志里仍是老的 180s —— 两次「300s 阈值没生效」的真根因就在这里。
  for (const [k, d] of Object.entries(DEFAULT_TIMEOUTS)) {
    const cur = process.env[k] ? Number(process.env[k]) : d;
    env[k] = String(Math.round(mode.name === 'crazy' ? cur * 1.5 : cur));
  }
  if (mode.name === 'crazy') {
    // 缓存命中意味着这一路没有真的重做一遍；上一轮被污染的产物缓存下来，crazy 也救不回来
    env.ORCH_NO_CACHE = '1';
    for (const [k, d] of Object.entries(DEFAULT_TIMEOUTS)) {
      const cur = process.env[k] ? Number(process.env[k]) : d;
      env[k] = String(Math.round(cur * 1.5));
    }
  }

  const argv = ['swarm', src[0], '--agent', lanes.join(','), '--land', '--verify', '--force'];
  if (plan.review > 0) {
    argv.push('--review');
    // swarm 的参数解析只认白名单，--by-multi 是 review 命令专用的 —— 这里必须用 --reviewers
    if (plan.review > 1) argv.push('--reviewers', String(plan.review));
  }
  if (plan.maxFix) argv.push('--max-fix', String(plan.maxFix));
  argv.push(...passThrough);

  // 按档位换模型（2026-11-16）。四路真能切的只有 workbuddy（点界面）与 codebuddy（--model）；
  // trae / doubao 的入口在哪都不存在（trae 的下拉是 Electron 原生菜单，改 state.vscdb 不生效；
  // 豆包客户端根本不暴露模型选择）。切不动只记一行，绝不阻断派活。
  const { tierFor, renderTierLine, applyTier } = await import('./lib/models.mjs');
  const tier = tierFor(mode.name, size);

  // R6：这三行是用户唯一能核对「花了多少、开了几道闸」的地方，必须与 argv 完全一致
  // PRD_TITLE_MARK：命令行给的 PRD 才是「这次派的是什么」；activeTask 只说明账本在谁手上
  const prdTitle = (() => {
    try {
      const f = src && src[0] ? String(src[0]) : '';
      if (!f || !fs.existsSync(f)) return '';
      const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
      const head = lines.find((l) => /^#\s+/.test(l));
      return head ? head.replace(/^#\s+/, '').trim().slice(0, 80) : '';
    } catch { return ''; }
  })();
  console.log('▶ 任务：' + (prdTitle || (t ? t.title : '（无任务记录 · 流程已关闭）')));
  if (prdTitle && t && t.title && t.title !== prdTitle) console.log('▶ 账本任务：' + t.title);
  console.log('▶ 档位：' + mode.name + (mode.name === 'strict' ? ' · ' + size : '') + ' · ' + mode.label);
  console.log('▶ 本次：' + lanes.length + ' 路（' + lanes.join(', ') + '）· 验收五层 · '
    + (plan.review > 0 ? '评审 ' + plan.review + ' 个' : '不评')
    + (agentRaw ? ' · 显式 --agent' : '')
    + (!agentRaw && lanes.length === 1 ? ' · 默认单路（--all-lanes 可四路并派）' : '')
    + (mode.name === 'crazy' ? ' · 超时 ×1.5 · 禁缓存' : ''));

  console.log('▶ 超时：' + Object.entries(env)
    .filter(([k]) => k.startsWith('ORCH_TIMEOUT_'))
    .map(([k, v]) => k.replace('ORCH_TIMEOUT_', '').toLowerCase() + ' ' + Math.round(Number(v) / 1000) + 's')
    .join(' · ')
    + (mode.name === 'crazy' ? '（crazy 已 ×1.5）' : ''));

  // 快速失败单独一行：这是「死一路要等多久」的口径，和整体超时不是一回事。
  {
    const ttfbEnv = process.env.ATWO_TTFB_MS;
    const hardEnv2 = process.env.ATWO_STALL_ABORT_MS;
    const hardMs = hardEnv2 === undefined ? 60000 : Number(hardEnv2) || 0;
    const who = ttfbEnv === undefined
      ? 'GUI 通道 15s / codebuddy 45s'
      : (Number(ttfbEnv) ? '全部 ' + Math.round(Number(ttfbEnv) / 1000) + 's' : '不判');
    console.log('▶ 快速失败：' + who + ' 没出第一个字就判死并换路'
      + (ttfbEnv === undefined ? '' : '（ATWO_TTFB_MS=' + ttfbEnv + ' 覆盖中）')
      + ' · 整批 ' + (hardMs ? Math.round(hardMs / 1000) + 's 全静默就收尾' : '不掐（ATWO_STALL_ABORT_MS=0）'));
  }

  if (planOnly) {
    console.log(renderTierLine(tier));
    console.log('');
    console.log('（--plan：只算参数，没派活，也不碰界面）');
    console.log('  ' + [process.execPath.split(path.sep).pop(), 'orchestra.mjs', ...argv].join(' '));
    if (Object.keys(env).length) console.log('  env: ' + JSON.stringify(env));
    return 0;
  }

  // 真跑才切。plan 模式上面已经 return，界面一个像素都不动。
  // 派活前先问一遍菜单（用户 2026-11-17 批准：全部搞成自动检查模型）。
  // 读菜单 1~2 秒，比失败一次 45 秒便宜；读不到就跳过，不阻断派活。
  let live = null;
  if (!rest1.includes('--no-menu-check')) {
    const { verifyModels, renderVerifyLine } = await import('./lib/models.mjs');
    live = await verifyModels(tier, { agents: lanes, max: tier === 'strong' ? Infinity : undefined });
    console.log(renderVerifyLine(live));
    for (const b of live.blocked) console.log('  · ' + b.agent + ' 的 ' + b.model + ' 已不在菜单里，记入不可用名单');
  }
  const mt = await applyTier(tier, {
    agents: lanes,
    override: live && Object.keys(live.chosen).length ? live.chosen : undefined,
    switchModel: async (agent, model) => {
      const m = await import('./agents/' + agent + '.mjs');
      if (typeof m.setModel !== 'function') return { ok: false, reason: '适配层还没有 setModel' };
      return m.setModel(model);
    },
  });
  console.log(renderTierLine(tier));
  for (const f of mt.failed) console.log('  · ' + f.agent + ' 没切成：' + f.reason);
  for (const w of mt.warnings) console.log('  · ' + w);
  Object.assign(env, mt.env);
  console.log('');

  // 熔断闸：同一类活连续失败到阈值就停手。无人值守时这是唯一能阻止「一遍遍重试注定失败的事」的机制
  // （2026-11-20 实测：codebuddy 429 之后，批量派活仍在反复重试同一条通道，安静地把额度耗完）。
  {
    const c = checkCircuit('go', { cwd: HERE });
    if (!c.allowed) {
      const msg = '熔断中（' + c.reason + '）：连续失败 ' + c.fails + ' 次，冷却到 ' + new Date(c.retryAt).toISOString();
      sendAlert('atwo go 被熔断拦下', msg, { cwd: HERE, level: 'warn' });
      console.error(msg);
      console.error('这一条没有派活、没有改任何东西。想强行继续：删掉 memory/circuit.json 里的 kinds.go，或调 ATWO_CIRCUIT_THRESHOLD。');
      return EXIT.precondition;
    }
  }

  // 抽查（2026-11-21）：派活前先自证两件事 ——
  //   ① 点名的通道就是真被派到的（routeTask 不许把它改派给别人；
  //      11-20 就是这样把 --agent deepseek 静默改成 workbuddy 的）；
  //   ② 按概率真发一句话，确认它不是「日志里有、其实哑巴」。
  // 两条都只记录 + 告警，不拦派活：抽查是体检，不是闸门；把它变成闸门就等于让体检结果决定能不能上班。
  {
    const rate = Number(process.env.ATWO_SPOT ?? 0.2);
    try {
      for (const lane of lanes) {
        const routed = routeTaskOf(src[0] || '', lane);
        const r = checkRoute(lane, routed);
        if (!r.ok) {
          recordSpot(HERE, { lane, ok: false, ms: 0, reason: '路由核对：' + r.reason, at: new Date().toISOString() });
          sendAlert('通道被改派：' + lane, r.reason, { cwd: HERE, level: 'warn' });
          console.error('⚠ 路由核对没过：' + lane + ' —— ' + r.reason);
        }
      }
      if (lanes.length && shouldSpot(rate)) {
        const one = pickSpot(lanes);
        if (one) {
          let ask = null;
          try { ask = await resolveAsk(one); } catch { ask = null; }
          if (ask) {
            const rec = await runSpot(one, ask, { maxMs: Number(process.env.ATWO_SPOT_MS || 0) || 180000 });
            recordSpot(HERE, rec);
            console.log('（抽查 ' + one + '：' + (rec.ok ? '活 ' + rec.ms + 'ms' : '没过 —— ' + rec.reason) + '）');
            if (!rec.ok) sendAlert('通道抽查没过：' + one, rec.reason, { cwd: HERE, level: 'warn' });
          }
        }
      }
    } catch (e) {
      // 抽查自己坏掉只打一行：体检坏了不该让人没法上班。
      console.error('（抽查没做成：' + String((e && e.message) || e).slice(0, 120) + '）');
    }
  }

  // 派活前拍快照：扫描兜底靠它剔掉「本来就在盘上」的旧文件（见 lib/outcome.mjs 的 snapshotSince）
  const allowScan = process.env.ATWO_OUTCOME_SCAN !== '0';
  let preSnapshot = null;
  if (allowScan) {
    try { preSnapshot = snapshotSince(HERE, __t0); } catch { preSnapshot = null; }
  }
  const code = await orchestraSupervised(argv, { env, expected: lanes.length, lanes });
  RESULT.data.agents = lanes;
  RESULT.data.argv = argv;
  RESULT.data.channelExit = code;
  if (t) writeLedger(t, code);

  // 额度账本：一路一条，写完才算「这次派活花了多少分」有据可查。
  // 账写不进去是可惜，把已经跑完的活搞崩是事故 —— 所以整段 try 住，只打一行。
  const quota = [];
  try {
    const run = RESULT.data.run || {};
    const channels = Array.isArray(run.channels) ? run.channels : [];
    // 模型只认「真的切成了的」：切不动（或流程关闭）一律空串，不拿计划里的值冒充实际值。
    const appliedBy = new Map((mt.applied || []).map((x) => [x.agent, x.model]));
    for (const lane of lanes) {
      const c = channels.find((x) => x && x.name === lane) || null;
      quota.push(quotaRecord({
        agent: lane,
        model: appliedBy.get(lane) || '',
        ok: c ? c.ok === true : false,
        elapsedMs: c ? c.elapsedMs || 0 : 0,
      }));
    }
    RESULT.data.quota = quota;
    for (const rec of quota) appendQuota(LOG, rec);
  } catch (e) {
    RESULT.data.quota = quota;
    console.log('! 额度账本写入失败：' + (e && e.message ? e.message : String(e)));
  }
  
  // ——— P0-1 产物优先（判据只有一份：lib/outcome.mjs，go / swarm / army 共用）———
  // 一个工具可以慢、可以笨，但不能「说失败了东西其实在」、也不能「说成功而东西没了」。
  try {
    const srcText = (() => {
      try {
        const p = path.resolve(HERE, String(src[0]));
        return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : String(src[0]);
      } catch { return String(src[0]); }
    })();
    const outcome = judgeOutcome({ srcText, sinceMs: __t0, cwd: HERE, pre: preSnapshot, allowScan });
    RESULT.data.outcome = outcome;
    // 每次 go 落一条分数：这条记录才是「同批活有没有变好」的依据，不靠人记。
    try {
      appendScore(SCORE_LOG, scoreRecord({
        task: (t && t.id) ? t.id : String(src[0] || ''),
        assertion: 'go.outcome',
        ok: outcome.verdict === 'ok',
      }));
    } catch { /* 落账失败不影响派活结果 */ }
    for (const line of formatOutcome(outcome)) console.log(line);
    // 验收吃测试（默认关，ATWO_VERIFY_TESTS=1 才跑）：改动的波及面 × graft 的图
    // → 只跑受影响的测试文件。默认关的理由是墙钟：一次真跑可能几十秒到两分钟，
    // 而大多数派活改的是新文件、根本没有测试能波及它（那时代价是纯浪费）。
    if (process.env.ATWO_VERIFY_TESTS === '1') {
      try {
        const changed = (outcome.landed && outcome.landed.length ? outcome.landed : (outcome.target ? [outcome.target] : []));
        const t = runAffectedTests(HERE, changed, { timeoutMs: Number(process.env.ATWO_VERIFY_TESTS_TIMEOUT_MS || 180000) });
        RESULT.data.outcome.tests = t;
        console.log(renderTests(t));
        // 红了就把结论从 ok 降成 partial：产物在、语法过，但确实弄坏了别处。
        if (t && t.ok === false && outcome.verdict === 'ok') {
          outcome.verdict = 'partial';
          outcome.hint = (outcome.hint ? outcome.hint + '；' : '') + '受影响的测试有红（详见 outcome.tests）';
        }
      } catch (e) {
        console.log('测试：没跑成（' + String(e && e.message).slice(0, 80) + '）');
      }
    }
  } catch (e) {
    RESULT.data.outcome = { verdict: code === 0 ? 'ok' : 'failed', target: null, landed: [], verified: [], hint: '产物判定没跑成：' + String(e && e.message).slice(0, 60) };
  }
  // 回报熔断器：这次到底算不算「干成了」。产物优先的结论说了算，不看退出码脸色。
  {
    const o = RESULT.data.outcome || {};
    const okRun = o.verdict === 'ok' || o.verdict === 'partial';
    const rec = recordCircuit('go', okRun, { cwd: HERE, reason: okRun ? '' : ('派活没产出可用结果（' + (o.verdict || 'unknown') + '）') });
    if (rec.justOpened) {
      sendAlert('atwo go 触发熔断', '连续失败 ' + rec.fails + ' 次，已停止继续派活', { cwd: HERE, level: 'warn' });
    }
    if (!okRun) {
      sendAlert('atwo go 失败', String(o.hint || o.verdict || '没产出可用结果'), { cwd: HERE, level: 'warn' });
    }
  }

  return exitForOutcome(code, RESULT.data.outcome);
  
}

function cmdCheck(args) {
  // 一个动作，按输入分派。用户不该记「验文件用哪个命令、验产物用哪个命令」——
  // 那是工作台的划分，不是软件该有的样子。
  //   目录（atwo 批次 / owta 世界）→ 适配层 ingest + 三档分诊（lib/check.mjs）
  //   文件 + --lines/--exports/--sections → 仍走 packages/accept（按行段与导出名验）
  //   文件（不给那三个 flag）        → 四层验收（结构/语法/约定/行为），和 verify 同源
  const adv = args.filter((a) => /^--(lines|exports|sections)=?/.test(a) || ['--lines', '--exports', '--sections'].includes(a));
  const pos = args.filter((a) => !String(a).startsWith('-'));
  const first = pos[0];
  // 入口判定也必须用调用者的 cwd。第一版这里写的是 path.resolve(HERE, first)：
  // 从 lib/ 里跑 `../mg check gate.mjs` 时仓库根没有 gate.mjs → 判成「不是路径」→ 掉进 accept 分支 →
  // 报 `读不到文件：ENOENT` 并显示一个仓库根的假路径。**入口判据和实际解析用了两个基准**，
  // 这种不一致在屏幕上看起来永远像用户输错路径。
  const CBASE = process.cwd();
  const isDir = !!first && fs.existsSync(path.resolve(CBASE, first)) && fs.statSync(path.resolve(CBASE, first)).isDirectory();
  if (first && !adv.length && (isDir || fs.existsSync(path.resolve(CBASE, first)))) {
    // 基准必须是**用户自己的 cwd**，不是仓库根 —— 2026-11-26 从 lib/ 里跑 `../mg check gate.mjs`
    // 被拼成仓库根的 gate.mjs（报 ENOENT），而屏幕上看起来像「文件不存在」，很容易被当成用户输错。
    // 用 HERE 的话「cd 到子目录再 check 相对路径」这条最自然的用法就是坏的。
    const r = checkTarget(process.cwd(), first);
    RESULT.data.check = r;
    if (!JSON_MODE) process.stdout.write(formatCheck(r) + '\n');
    return r.exit;
  }
  if (!fs.existsSync(ACCEPT)) return die('没找到 packages/accept/bin/accept.mjs —— 验收器不在，先确认仓库完整。');
  if (!args.length) {
    return die([
      '用法：atwo check <文件或产物目录>',
      '      atwo check lib/humanize.mjs --lines 120-180 --exports humanVerdict,humanIssues',
      '  第一条是给人用的：一个动作，看这份东西到底行不行。第二条是按行段/导出名精查。',
    ].join('\n'));
  }
  return sh(process.execPath, [ACCEPT, ...args], { cwd: HERE }).code;
}

// atwo judge —— 把「判不了」这件事本身变成可执行的判定。
//
// 为什么它属于 atwo 而不属于 chat analysis：atwo 的验收是三态的
//（ACCEPT / REVISE / 没评成），而两态系统会把「没评成」硬塞进通过或不通过，两种都错。
// 这个子命令就是把三值裁决接出来的那一端。
//
// 分档沿用 chat analysis 的定义：z 截断 ±3 → meanZ → strength×agreement×nValid
// → >=0.45 可判 / >=0.22 存疑 / <0.22 别判。改 vm/judge.mjs 的 CUT 会同时改这里。

// 判定凭证落账：--attest 时把 (程序, 输入, 输出, hash) 记进 memory/attest-judge.jsonl。
function judgeWithLedger(J, input = {}, opts = {}) {
  const withAttest = process.argv.includes('--attest');
  const r = J.judge(input, { ...opts, withAttest });
  if (withAttest && r && r.attestation) {
    try { appendAttestation(path.resolve(HERE, 'memory/attest-judge.jsonl'), r.attestation); }
    catch (e) { console.error('! 判定凭证没写成：' + String(e.message).slice(0, 60)); }
  }
  return r;
}
async function cmdJudge(args) {
  // 参数分四组：判什么（--z / --input / --votes）、期望指标数（--expect）、
  // 走不走网络（--remote / --url / --timeout）、其余当开关位。
  const a1 = takeOpt(args, '--z');
  const a2 = takeOpt(a1.rest, '--input');
  const a3 = takeOpt(a2.rest, '--votes');
  const a4 = takeOpt(a3.rest, '--expect');
  const a5 = takeOpt(a4.rest, '--url');
  const a6 = takeOpt(a5.rest, '--timeout');
  const switches = a6.rest;
  const remote = switches.includes('--remote');
  const zRaw = String(a1.val || '').trim();
  const inFile = String(a2.val || '').trim();
  const votesRaw = String(a3.val || '').trim();
  const expectN = Number(a4.val);
  const expected = Number.isFinite(expectN) && expectN > 0 ? expectN : undefined;
  const timeoutMs = Number.isFinite(Number(a6.val)) && Number(a6.val) > 0 ? Number(a6.val) : undefined;
  const netOpts = { url: String(a5.val || '').trim() || undefined, timeoutMs };
  let zValues = [];
  let votes = [];
  try {
    if (votesRaw) {
      votes = votesRaw.split(/[,\s]+/).filter((s) => s !== '');
    } else if (inFile) {
      const body = JSON.parse(fs.readFileSync(path.resolve(HERE, inFile), 'utf8'));
      zValues = Array.isArray(body) ? body : (body.zValues || body.z || []);
    } else if (zRaw) {
      zValues = zRaw.split(/[,\s]+/).filter(Boolean).map(Number);
    } else {
      console.log('用法: atwo judge --z 3.1,2.9,3.4   或   atwo judge --input zz.json');
      console.log('      atwo judge --votes ACCEPT,REVISE,ACCEPT --expect 3');
      console.log('      atwo judge --z ... --remote [--url http://127.0.0.1:8731]   （走 vm/server.mjs 判定服务）');
      console.log('z 值 = 每项可复算指标的标准分。--votes 把多评审者的三态票判成 ACCEPT / REVISE / unreviewed。');
      return EXIT.usage;
    }

    // —— 票 → 三态（本地或远程） ——
    if (votes.length) {
      // 认不出的票必须在本地就先拦下：远程服务会回 400，本地路径若静默跳过，
      // 同一个 --votes 在两种模式下结论不同 —— 那是最难查的一类不一致。
      const { parseVote } = await import('./vm/votes.mjs');
      const unknown = votes.filter((v) => parseVote(v) === undefined);
      if (unknown.length) {
        console.log('票面认不出：' + unknown.slice(0, 6).join(', ') + '（只认 ACCEPT / REVISE / 没评成）');
        return EXIT.usage;
      }
      let r;
      if (remote) {
        const C = await import('./vm/client.mjs');
        const got = await C.remoteVotes(votes, { ...netOpts, expected });
        if (!got.ok) {
          console.log('判定服务拿不到：' + got.error);
          console.log('（起服务: node vm/server.mjs   ·   或去掉 --remote 用本地判定）');
          RESULT.data = { error: got.error, url: got.url || null, source: 'remote' };
          return EXIT.channel;
        }
        r = got;
      } else {
        const V = await import('./vm/votes.mjs');
        r = { ...V.judgeVotes({ votes, expected }), source: 'local' };
      }
      const c = r.counts || {};
      RESULT.data = {
        mode: 'votes', source: r.source,
        votes: { ACCEPT: c.ACCEPT || 0, REVISE: c.REVISE || 0, unreviewed: c.unreviewed || 0, invalid: c.invalid || 0 },
        expected: r.expected,
        rosterMissing: r.rosterMissing === true,
        state: r.state, verdict: r.value, direction: r.direction,
        reason: r.reason, reasonText: r.reasonText || null,
        confidence: Number(r.confidence),
        strength: r.stats ? r.stats.strength : null,
        agreement: r.stats ? r.stats.agreement : null,
        validRatio: r.stats ? r.stats.nValid : null,
      };
      const zh = { ACCEPT: 'ACCEPT（都认了，可以过）', REVISE: 'REVISE（都要求改）', unreviewed: 'unreviewed（下不了结论）' };
      // 「应评」必须写实：没声明名单时印 votes.length 会让人误以为到票率 100%。
      console.log('票型 ' + (c.ACCEPT || 0) + ' 认 / ' + (c.REVISE || 0) + ' 改 / ' + (c.unreviewed || 0) + ' 没评成（应评 '
        + (r.rosterMissing ? '未声明 · 用 --expect 3 或 --expect 名单' : r.expected) + '）');
      // reason 是机器码（consensus-accept / insufficient …），人话在 reasonText；
      // 「别判」这种字眼只能出现在括号里给人看，不能拿去当判断条件。
      console.log('结论 ' + zh[r.state] + ' · 置信度 ' + Number(r.confidence).toFixed(3) + ' · 判定 ' + r.value
        + '（' + (r.reasonText ? r.reasonText + ' / ' : '') + r.reason + '）');
      if (r.stats && typeof r.stats.strength === 'number') {
        console.log('  三个因子：强度 ' + r.stats.strength.toFixed(2) + ' × 一致 ' + r.stats.agreement.toFixed(2) + ' × 有效 ' + Math.round(r.stats.nValid * 100) + '%');
      }
      if (r.state === 'unreviewed') console.log('  ! 这票型不足以定调：既不当通过，也不当否决 —— 按没评成处理（补评或人看）');
      return EXIT.ok;
    }

    // —— z 值 → 三值（本地或远程） ——
    let r;
    if (remote) {
      const C = await import('./vm/client.mjs');
      const got = await C.remoteJudge(zValues, { ...netOpts, expected });
      if (!got.ok) {
        console.log('判定服务拿不到：' + got.error);
        console.log('（起服务: node vm/server.mjs   ·   或去掉 --remote 用本地判定）');
        RESULT.data = { error: got.error, url: got.url || null, source: 'remote' };
        return EXIT.channel;
      }
      r = {
        value: got.value, confidence: got.confidence, reason: got.reason,
        details: { stats: got.stats, steps: got.checked ? got.checked.steps : null, compiled: got.checked ? got.checked.compiled : null, direct: got.checked ? got.checked.direct : null },
        source: 'remote',
      };
    } else {
      const J = await import('./vm/judge.mjs');
      r = { ...judgeWithLedger(J, { zValues, expected }), source: 'local' };
    }
    const st = r.details ? r.details.stats : {};
    const label = r.value === 1 ? '可判（数据够下结论）' : (r.value === 0 ? '存疑（能看出方向，但别当结论用）' : '别判（这批数据下不了结论）');
    RESULT.data = {
      mode: 'z', source: r.source || 'local',
      confidence: Number(r.confidence),
      strength: typeof st.strength === 'number' ? st.strength : null,
      agreement: typeof st.agreement === 'number' ? st.agreement : null,
      validRatio: typeof st.nValid === 'number' ? st.nValid : null,
      verdict: r.value,
      verdictLabel: label,
      steps: r.details ? r.details.steps : null,
      compiled: r.details ? r.details.compiled : null,
      direct: r.details ? r.details.direct : null,
      consistent: r.details ? r.details.compiled === r.details.direct : null,
      reason: r.reason || null,
    };
    console.log('置信度 ' + Number(r.confidence).toFixed(3) + ' · ' + label);
    if (typeof st.strength === 'number') {
      console.log('  三个因子：强度 ' + st.strength.toFixed(2) + ' × 一致 ' + st.agreement.toFixed(2) + ' × 有效 ' + Math.round(st.nValid * 100) + '%');
    }
    if (r.details) {
      console.log('  执行 ' + r.details.steps + ' 步，编译结果 ' + r.details.compiled + ' / 现算 ' + r.details.direct + (r.details.compiled === r.details.direct ? '（一致）' : '（不一致，结论作废）'));
    }
    if (r.reason === 'compiler-mismatch') console.log('  ! 编译执行与现算不一致 —— 这不是数据问题，是 VM 自身出了问题');
    if (r.reason === 'decoupled-guard') console.log('  ! 触发脱钩保护：所有 z 都被截断成 0，绝不给「可判」');
    return r.reason === 'compiler-mismatch' ? EXIT.accept : EXIT.ok;
  } catch (e) {
    console.log('判定失败：' + String((e && e.message) || e).slice(0, 160));
    console.log('（vm/judge.mjs 还没交上来，或者 z 值不是数字）');
    return EXIT.precondition;
  }
}
/**
 * score —— 验收分数趋势。
 * 数据源只有 memory/score.jsonl（一行一次断言），不猜、不补。
 * 用法：atwo score [--days 7] [--json]
 */
function cmdScore(args = []) {
  const { val: daysRaw } = takeOpt(args, '--days');
  const days = Math.max(1, Number(daysRaw) || 7);
  const records = readScore(SCORE_LOG);
  const sum = summarizeScores(records);
  const trend = dailyTrend(records);
  const d = delta(records, { days });
  const rel = path.relative(HERE, SCORE_LOG).replace(/\\/g, '/');
  RESULT.data.score = { total: sum.total, passed: sum.passed, rate: sum.rate, days, trend, delta: d };

  if (records.length === 0) {
    console.log('还没有分数记录：' + rel + ' 是空的。');
    console.log('  第一次跑完 atwo go 之后就会自动落账。');
    return EXIT.ok;
  }

  console.log('分数账本：' + rel + '（' + records.length + ' 条断言）');
  console.log('  总计：通过 ' + sum.passed + ' / ' + sum.total + ' · 通过率 ' + sum.rate.toFixed(3));
  if (trend.length > 0) {
    console.log('  按天：');
    for (const row of trend.slice(-10)) {
      console.log('    ' + row.date + '  ' + row.passed + '/' + row.total + '  ' + row.rate.toFixed(3));
    }
  }
  // direction=flat 有两种含义：真的持平，或前一段根本没有样本（此时 diff 不为 0，别拿箭头骗人）
  const noBaseline = d.direction === 'flat' && d.delta !== 0;
  const arrow = noBaseline ? '?' : (d.direction === 'up' ? '↑' : (d.direction === 'down' ? '↓' : '→'));
  console.log('  近 ' + days + ' 天：' + arrow + ' ' + d.after.toFixed(3) + '（前一段 ' + d.before.toFixed(3) + '，差 ' + (d.delta >= 0 ? '+' : '') + d.delta.toFixed(3) + (noBaseline ? '；前一段没有样本，环比不可比' : '') + '）');
  return EXIT.ok;
}
async function cmdAttest(args) {
  // 日常用法：改完代码扫一遍，看哪些凭证失效了。
  const fileLedger = path.resolve(HERE, 'memory/attest.jsonl');
  const judgeLedger = path.resolve(HERE, 'memory/attest-judge.jsonl');
  const files = readAttestations(fileLedger);
  const res = auditAttestations(files, { cwd: HERE });
  // 形状必须与「有凭证」时一致：调用方不该每次判字段在不在（2026-11-17 干净检出实证：
  // 无 memory/attest-judge.jsonl 时 contract / legacy 整个消失，机器可读出口随环境变形）。
  const { CONTRACT_HASH, CONTRACT } = await import('./vm/judge.mjs');
  const judge = { checked: 0, ok: 0, bad: [], legacy: [], contract: { version: CONTRACT.contractVersion, hash: CONTRACT_HASH.slice(0, 12) } };
  const jEntries = readAttestations(judgeLedger);
  if (jEntries.length) {
    const { verifyAttestation } = await import('./vm/attest.mjs');
    const R = {
      'contract-unbound': '没绑契约哈希（v1 凭证，管不到尺子变化）',
      'contract-changed': '契约内容已变（尺子换了，这份凭证的结论不再代表现在）',
      'hash-mismatch': '内容被改过',
      'recompute-mismatch': '重算结果不一致',
    };
    judge.checked = jEntries.length;
    for (const e of jEntries) {
      const v = verifyAttestation(e, { contractHash: CONTRACT_HASH });
      if (v.ok) judge.ok += 1;
      else if (v.reason === 'contract-unbound') judge.legacy.push(e);
      else judge.bad.push({ file: 'judge', reason: v.reason, why: R[v.reason] || null });
    }
  }
  console.log(formatAudit(res));
  if (judge.checked) {
    const legacyTail = judge.legacy.length ? `，旧版 ${judge.legacy.length}` : '';
    console.log(`判定凭证：共 ${judge.checked} 份，可重算 ${judge.ok}，失效 ${judge.bad.length}${legacyTail}（当前契约 v${judge.contract.version} · 哈希 ${judge.contract.hash}…）`);
    for (const b of judge.bad) console.log('  ✗ ' + b.reason + (b.why ? ' —— ' + b.why : ''));
    if (judge.legacy.length) console.log('  · 旧版（v1）凭证没绑契约哈希，验不了尺子变化：重跑 atwo judge --attest 生成 v2 即可替换');
  }
  if (RESULT && RESULT.data) RESULT.data.attest = { files: res, judge };
  return (res.failed.length + judge.bad.length) ? EXIT.accept : EXIT.ok;
}

function cmdPitfall(args = []) {
  const sub = String(args[0] || '').toLowerCase();
  const { val: triggerRaw, rest: r1 } = takeOpt(args.slice(sub === 'add' ? 1 : 0), '--trigger');
  const { val: fixRaw, rest: r2 } = takeOpt(r1, '--fix');
  const rel = path.relative(HERE, PITFALL_LOG).replace(/\\/g, '/');
  const records = readPitfalls(PITFALL_LOG);
  const usage = '用法：atwo pitfall add 「现象」 --trigger 「能被任务文本命中的短语」 [--fix 「修法」]';

  if (sub === 'add') {
    const lesson = r2.filter((a) => !a.startsWith('--')).join(' ').trim();
    const trigger = String(triggerRaw || '').trim() || lesson.slice(0, 24);
    if (!lesson) return die(usage);
    let rec;
    try {
      rec = pitfallRecord({ trigger, lesson, fix: fixRaw || '' });
    } catch (e) {
      return die(String(e && e.message ? e.message : e));
    }
    try {
      appendPitfall(PITFALL_LOG, rec);
    } catch (e) {
      return die('写坑账本失败：' + String(e && e.message ? e.message : e));
    }
    const after = readPitfalls(PITFALL_LOG).length;
    console.log('已记一条坑：' + rec.trigger);
    console.log('  现象：' + rec.lesson);
    if (rec.fix) console.log('  修法：' + rec.fix);
    console.log('  账本：' + rel + '（共 ' + after + ' 条）');
    RESULT.data.pitfall = { added: rec.trigger, total: after };
    return EXIT.ok;
  }

  RESULT.data.pitfall = { total: records.length, triggers: records.map((r) => r.trigger) };
  if (records.length === 0) {
    console.log('还没有坑记录：' + rel + ' 是空的。');
    console.log('  ' + usage);
    return EXIT.ok;
  }
  console.log('坑账本：' + rel + '（' + records.length + ' 条）');
  for (const r of records) {
    console.log('  · [' + r.trigger + '] ' + r.lesson + (r.fix ? '  → ' + r.fix : ''));
  }
  return EXIT.ok;
}
/**
 * atwo health —— 选路的依据是什么，让人自己能看到。
 * 只读账本，不探活、不发请求、不问模型。
 */
function cmdLanded(args = [], out = RESULT) {
  let dir;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--dir') { dir = args[i + 1] || dir; i++; }
  }
  const r = LANDED.landability(HERE, dir);
  out.data.landed = r;
  if (JSON_MODE) {
    out.data.landed = r;
    return r.ok ? EXIT.ok : EXIT.precondition;
  }
  process.stdout.write(LANDED.formatLanded(r) + String.fromCharCode(10));
  return r.ok ? EXIT.ok : EXIT.precondition;
}

const KIND_LABEL = { auth403: '鉴权被拒', quota: '配额/限流', timeout: '超时', empty: '空产出', net: '连接失败', unknown: '未分类' };

function readJsonlSafe(p) {
  try {
    return fs.readFileSync(p, 'utf8').split(String.fromCharCode(10)).filter((l) => l.trim())
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}

function cmdVow(args = [], RESULT = {}) {
  const rest = args.filter((a) => a !== '--json');
  const text = rest.join(' ').trim();
  if (!text) return EXIT.usage;
  const r = parseWish(text);
  if (args.includes('--json')) process.stdout.write(JSON.stringify(r, null, 2) + String.fromCharCode(10));
  else console.log(formatWish(r));
  RESULT.data = { vow: r };
  return r.ok === false ? EXIT.usage : EXIT.ok;
}

function cmdReconcile(args = []) {
  const i = args.indexOf('--sample');
  const sample = i >= 0 && Number(args[i + 1]) > 0 ? Number(args[i + 1]) : 8;
  const cost = readJsonlSafe(path.join(HERE, 'memory', 'cost.jsonl'));
  const log = readJsonlSafe(path.join(HERE, 'memory', 'log.jsonl'));
  // 真值可能在两处：老的 memory/verified.jsonl 与新的证词链。
  // 证词链的真实落盘位置是 <root>/.ground/witness.jsonl（lib/witness.mjs:20 的 chainFile）——
  // 2026-11-28 之前这里写的是 .atw/ground/witness.jsonl，路径错了一层，于是对账把 25 条
  // 已落盘的真值当成「不存在」。两个位置都读，只为兼容，真实数据只在新路径。
  const verifiedOf = (rel) => readJsonlSafe(path.join(HERE, rel));
  const verified = [
    ...verifiedOf(path.join('memory', 'verified.jsonl')),
    ...verifiedOf(path.join('.ground', 'witness.jsonl')),
    ...verifiedOf(path.join('.atw', 'ground', 'witness.jsonl')),
  ];
  const r = reconcile({ cost, log, verified, sample });
  if (args.includes('--json')) { process.stdout.write(JSON.stringify(r, null, 2) + '\n'); RESULT.data.reconcile = r; return EXIT.ok; }
  process.stdout.write(formatReconcile(r) + '\n');
  RESULT.data.reconcile = { verdict: r.verdict, stats: r.stats };
  return EXIT.ok;
}

// 账本与产物对账：花了钱的批次，产物到底在不在。
// 为什么要有这条命令：930 个批次里 834 个只有账、没有 .atw/fanout/ 目录（$43.74），
// 于是「这批谁判的、通过率多少」全都无法复核 —— 而之前所有统计都默认「有账==跑过」。
function cmdOrphans(args = []) {
  const i = args.indexOf('--since');
  const sinceDays = i >= 0 && Number(args[i + 1]) > 0 ? Number(args[i + 1]) : null;
  // 上限默认 5%：这条命令既是对账，也是一条判据。默认就带红/绿语义，
  // 免得「要判它」的地方还得自己解析 --json（判据能少一层解析就少一处出错）。
  const m = args.indexOf('--max');
  const maxRaw = m >= 0 ? Number(args[m + 1]) : NaN;
  const max = Number.isFinite(maxRaw) ? maxRaw : 0.05;
  const noFail = args.includes('--no-fail');
  const r = classifyOrphans(HERE, { sinceDays });
  RESULT.data.orphans = r;
  if (args.includes('--json')) process.stdout.write(JSON.stringify(r, null, 2) + '\n');
  else process.stdout.write(formatOrphans(r, { max: noFail ? null : max }) + '\n');
  if (!noFail && r.rate > max) {
    if (!args.includes('--json')) {
      process.stdout.write('\n✗ 孤儿率 ' + (r.rate * 100).toFixed(1) + '% 超过上限 ' + (max * 100).toFixed(1)
        + '% —— 花了钱没留产物的批次，事后谁都无法复核\n');
    }
    return EXIT.accept;
  }
  return EXIT.ok;
}

function cmdHealth(args = []) {
  const rows = readHealthFromLog(HERE, { file: process.env.ATWO_LOG || undefined });
  if (rows.length) {
    process.stdout.write(renderHealth(rows) + '\n');
    process.stdout.write('\n');
    process.stdout.write('通道      派活   成功   成功率  p50      ' + '\n');
    for (const r of rows) {
      const pctText = r.rate === null ? '   - ' : (Math.round(r.rate * 100) + '%').padStart(5);
      const p50 = r.p50 === null ? '-' : (r.p50 >= 60000 ? Math.round(r.p50 / 60000) + 'm' : Math.round(r.p50 / 1000) + 's');
      process.stdout.write(
        String(r.lane).padEnd(10) +
        String(r.calls).padStart(3) + '    ' +
        String(r.ok).padStart(3) + '    ' +
        pctText + '   ' +
        String(p50).padEnd(8) + '\n',
      );
    }
    process.stdout.write('\n');
    const kinds = laneFailureKinds(readEntriesFromLog(HERE, { file: process.env.ATWO_LOG || undefined }));
    if (kinds.length) {
      process.stdout.write('失败原因（决定「换通道」还是「重试一次」）\n');
      for (const k of kinds) {
        const parts = Object.entries(k.kinds).map(([kind, n]) => KIND_LABEL[kind] + ' ' + n).join(' · ');
        process.stdout.write('  ' + String(k.lane).padEnd(10) + k.total + ' 次失败　' + parts + '\n');
      }
      process.stdout.write('  口径：403/配额 → 换通道（重试无意义）；超时/空产出/连接 → 重试一次。\n');
      process.stdout.write('\n');
    }
    process.stdout.write('口径：只数真干活的派活（quota 不算）· 默认最近 7 天 · 排序用 Wilson 95% 下界\n');
    process.stdout.write('影响：健康优先、没样本的保持原序、≥5 单且成功率 <25% 的沉底（不删）。ATWO_HEALTH=0 关闭。\n');
  } else {
    process.stdout.write('账本里还没有派活记录（' + (process.env.ATWO_LOG || 'memory/log.jsonl') + '）\n');
  }
  RESULT.data.health = rows;
  return EXIT.ok;
}

function cmdState() {
  const list = listTasks();
  if (!list.length) {
    console.log('还没有任何任务。');
    RESULT.data.tasks = [];
    console.log('开一个：atwo new "一句话说清要做什么"');
    return 0;
  }
  const t = activeTask() || list[list.length - 1];
  console.log('任务  ' + t.title);
  console.log('阶段  ' + (STAGE[t.status] || t.status));
  console.log('档期  ' + (t.priority || '-'));
  const m0 = readMode();
  console.log('档位  ' + m0.name + ' · ' + m0.label + (t.size ? '    尺寸 ' + t.size : '    尺寸 M（默认）'));
  console.log('目录  ' + path.relative(HERE, t.dir).replace(/\\/g, '/'));
  const others = list.filter((x) => x.id !== t.id);
  if (others.length) {
    console.log('');
    console.log('还有 ' + others.length + ' 个没结：');
    for (const o of others) console.log('  · [' + (STAGE[o.status] || o.status) + '] ' + o.title);
  }
  RESULT.data.task = path.relative(HERE, t.dir).replace(/\\/g, '/');
  RESULT.data.title = t.title;
  RESULT.data.status = t.status;
  RESULT.data.size = t.size || 'M';
  RESULT.data.mode = m0.name;
  RESULT.data.openTasks = others.map((o) => ({ dir: path.relative(HERE, o.dir).replace(/\\/g, '/'), title: o.title, status: o.status }));
  const tail = lastLog(1)[0];
  if (tail) {
    console.log('');
    RESULT.data.lastRun = { agent: tail.agent || null, ok: Boolean(tail.ok), elapsedMs: tail.elapsedMs || 0, outputChars: tail.outputChars || 0 };
    console.log('上一次派活  ' + (tail.agent || '?') + '  ' + (tail.ok ? '成功' : '失败') +
      '  ' + Math.round((tail.elapsedMs || 0) / 1000) + 's  ' + (tail.outputChars || 0) + ' 字符');
  }
  return 0;
}

async function cmdDiff(args) {
  // --out 要单独抠出来：它是「带值的开关」，不能和那个唯一的文件名混在一起
  // Q1（2026-11-16 定）：机器可读的留 _probe/（草稿区、被 gitignore），
  // 人话决策清单进 docs/decisions/ —— 它正是「第二天要能翻回来」的东西，必须进 git。
  let outDir = null;
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--out') { outDir = args[i + 1] || outDir; i++; continue; }
    if (a.startsWith('--out=')) { outDir = a.slice('--out='.length) || outDir; continue; }
    rest.push(a);
  }
  const draftDir = outDir || '_probe';
  const humanDir = outDir || path.join('docs', 'decisions');
  const file = rest.find((x) => !x.startsWith('--'));
  if (!file) {
    return die(`用法：atwo diff <用例文件.mjs> [--out 目录]

用例文件里导出两样东西：
  export const products = [{ agent: 'trae', fn: trae产物 }, ...]   每个通道的产物
  export const cases    = [{ name: '负数 -1024', call: (m) => m.formatBytes(-1024) }, ...]

它会拿每份产物在同一组用例上各跑一遍：
相同用例给出不同**行为**的，归并成你能直接回答的选择题；
写法不同但**行为一致**的（1h 1m 1s 与 01:01:01），单列一节，不用你回答。`);
  }
  const abs = path.resolve(HERE, file);
  if (!fs.existsSync(abs)) return die('用例文件不存在：' + abs);
  const mod = await import(pathToFileURL(abs).href);
  const products = Array.isArray(mod.products) ? mod.products : [];
  const cases = Array.isArray(mod.cases) ? mod.cases : [];
  if (products.length < 2) return die('至少要有两份产物才谈得上分歧（products 数组里现在 ' + products.length + ' 份）');
  if (!cases.length) return die('没有用例就没法比（cases 数组是空的）');
  const { divergences } = groupByBehavior(products, cases);
  const { decisions, formatOnly } = splitByBehavior(divergences);
  console.log('比了 ' + cases.length + ' 个用例，' + products.length + ' 份产物，'
    + divergences.length + ' 个用例上有分歧 → ' + decisions.length + ' 个要你定的事');
  console.log('');

  // 落盘：只停在屏幕上的结论，第二天就找不到了（PRD R3 要求两份产物）
  const rel = (p) => path.relative(HERE, p).replace(/\\/g, '/');
  const t0 = activeTask();
  const slug = t0 ? t0.id : 'adhoc';
  // 日期用本地时区：toISOString() 是 UTC，凌晨跑会写成前一天，翻历史时会错一天
  const d0 = new Date();
  const day = d0.getFullYear() + '-' + String(d0.getMonth() + 1).padStart(2, '0') + '-' + String(d0.getDate()).padStart(2, '0');
  const absDraft = path.resolve(HERE, draftDir);
  const absHuman = path.resolve(HERE, humanDir);
  fs.mkdirSync(absDraft, { recursive: true });
  fs.mkdirSync(absHuman, { recursive: true });
  const jsonPath = path.join(absDraft, 'decisions.json');
  // 人话版带任务名与日期：docs/decisions/<slug>-<YYYY-MM-DD>.md，翻历史时不用猜是哪一件
  const mdPath = outDir
    ? path.join(absHuman, 'decisions.md')
    : path.join(absHuman, slug + '-' + day + '.md');
  const payoad = {
    generatedAt: new Date().toISOString(),
    source: rel(abs),
    agents: products.map((p) => p.agent).filter(Boolean),
    caseCount: cases.length,
    divergenceCount: divergences.length,
    decisions,
    formatOnly,
  };
  fs.writeFileSync(jsonPath, JSON.stringify(payoad, null, 2) + '\n', 'utf8');
  const mdHeader = [
    '# 分歧清单',
    '',
    '- 来源：' + rel(abs),
    '- 通道：' + (payoad.agents.join('、') || '（未命名）'),
    '- 用例 ' + cases.length + ' 个，有分歧 ' + divergences.length + ' 个，需你拍板 ' + decisions.length + ' 个',
    '- 生成于 ' + payoad.generatedAt,
    '',
    '> 每个决策点直接回答一个字母即可；「只是写法不同」那一节不用回答。',
  ].join('\n');
  fs.writeFileSync(mdPath, mdHeader + '\n\n' + renderDecisions(decisions, { formatOnly }) + '\n', 'utf8');

  console.log(renderDecisions(decisions, { formatOnly }));
  console.log('');
  console.log('已落盘：');
  console.log('  机器可读  ' + rel(jsonPath));
  console.log('  人话版    ' + rel(mdPath));
  return 0;
}

/**
 * 收工闸门（PRD M 层 R4，2026-11-16 与副总管定：闸门放入口层，不碰 orchestra.mjs）。
 *
 * 两条规矩：
 *   1. check 不通过就不许结 —— 「做完了」不能靠嘴说，得靠验
 *   2. 状态只改 task.json 一处 —— 不在别处存副本，避免两处不一致
 */
async function cmdDone(args) {
  const force = args.includes('--force');
  const yes = args.includes('--yes');
  const iTask = args.indexOf('--task');
  const wantDir = iTask >= 0 ? args[iTask + 1] : '';

  let t = activeTask();
  if (wantDir) {
    const abs = path.resolve(HERE, wantDir);
    t = listTasks().find((x) => path.resolve(x.dir) === abs) || null;
    if (!t) return die('没有这个任务：' + wantDir + '（atwo state 看目录名）');
  }
  if (!t) {
    return die('没有正在做的任务 —— 不知道要给谁收工。atwo state 看现在有哪些。', EXIT.precondition);
  }

  // 不问就结是危险的：activeTask 是「最近在动的那个」，不一定是「你想结的那个」。
  // 2026-11-16 我就在错误路径审查里这么干过，把别人手上的 P0 标成了 completed。
  if (!yes && !force && !wantDir) {
    return die([
      '将要结的是这件：' + t.title,
      '  目录：' + path.relative(HERE, t.dir).replace(/\\/g, '/') + '（状态 ' + t.status + '）',
      '',
      '确认后重跑：atwo done --task ' + path.relative(HERE, t.dir).replace(/\\/g, '/') + ' --yes',
      '要结别的一件：atwo done --task <目录>',
      '确实要硬结（跳过验收）：atwo done --force --yes',
    ].join('\n'));
  }

  if (force) {
    console.log('⚠ --force：跳过验收闸门，直接结。这条不会被当成「验过了」。');
  } else if (process.env.ATWO_DONE_SKIP_REGRESSION === '1') {
    // 只给自测用：收工闸门本身要跑全量回归，而回归里又有测 done 的用例 —— 不设这个开关会无限递归。
    console.log('── 验收与回归 ──');
    console.log('  ⚠ ATWO_DONE_SKIP_REGRESSION=1：本次只验状态机，不跑全量回归（自测专用）');
  } else {
    // 五层验收交给 gate 的 accept 步，done 自己不再跑一遍：
    // 以前这里逐文件跑 accept、gate 那步传的却是空 files —— 于是「任务声明了 relatedFiles 才验、没声明就一步不验」，
    // 而 task.json 的 relatedFiles 常年为空，等于收工时验收从来没跑过。谁该被验由 acceptTargets 判。
    const targets = acceptTargets({ cwd: HERE, relatedFiles: t.relatedFiles });
    if (targets.length) console.log('── 交付物验收（' + targets.length + ' 个）──');
    // 回归走 gate（闭包 + 语法 + 契约 + 全量测试），不是只跑 test/*.test.mjs。
    // 只跑测试会漏两类致命情况：import 了不存在的文件、契约阈值被写死在代码里 ——
    // 这两种都能让测试全绿而线上全错。
    console.log('── 回归闸门（gate）──');
    const g = runGate({ cwd: HERE, files: targets, skipTests: false });
    console.log(formatGateBrief(g));
    if (!g.ok) {
      const red = g.steps.filter((s) => !s.ok);
      // 判红回头（2026-11-25）：以前这里只拒绝结项 —— 红点打完就丢了，修不修、按什么修全靠人重读一遍闸门。
      // --fix 时不再重跑一次闸门（全量测试一轮 500s，只会算出同一个红点），
      // 直接把这份结果当第一轮，红点原文当任务派出去，改完自动复诊。
      if (args.includes('--fix')) {
        const lane = String(takeOpt(args, '--lane').val || 'codebuddy').trim() || 'codebuddy';
        // targets 在下面的 else 分支里才算，这里重新算一份：谁该被验收由 acceptTargets 判。
        const fixTargets = acceptTargets({ cwd: HERE, relatedFiles: t.relatedFiles });
        console.log('');
        console.log('── 带红点回头（--fix，通道 ' + lane + '）──');
        let ask = null;
        try { ask = await resolveAsk(lane); } catch (e) { ask = null; }
        if (!ask) {
          console.log('  ! 拿不到 ' + lane + ' 的通道，退成只出任务书（不派活）。');
        }
        const dispatch = ask ? async (task) => {
          const pr = await runPatch({ cwd: HERE, task, ask, lane, parts: 1, timeoutMs: 900000 });
          console.log(formatPatchResult(pr).split('\n').map((x) => '  ' + x).join('\n'));
          return { ok: pr.ok, note: String((pr.parts && pr.parts[0] && pr.parts[0].reason) || '').slice(0, 200) };
        } : null;
        const rr = RED_LOOP({ cwd: HERE, skipTests: false, files: fixTargets, firstGate: g, dispatch, rounds: 2 });
        console.log(RED_FORMAT(rr));
        if (!rr.green) {
          return die(['回头跑完仍没过（' + rr.stopReason + '），不结项：', '', rr.next].join('\n'), EXIT.accept);
        }
        console.log('  回头之后闸门绿了 —— 继续收工流程。');
      } else {
      console.log('');
      return die(['闸门没全过，不许结：', '', ...red.map((s) => '  ✗ ' + s.name + '：' + String(s.detail || '').slice(0, 200)), '',
        '单跑一步：node atwo.mjs gate',
        '带红点回头：atwo done --fix --lane codebuddy（红点原文当任务重派，改完自动复诊）',
        '确实要硬结：atwo done --force'].join('\n'), EXIT.accept);
      }
    }
  }

    // ── 评审票闸门：三态裁决（ACCEPT / REVISE / unreviewed）──
    // 为什么放在回归之后：回归只证明「没弄坏」，评审证明「该不该交」。两道都过才收工。
    // 没票不拒：「没人评审 = 永远收不了工」会把人训练成无脑 --yes，那比没闸门更坏。
    try {
      const subjects = (Array.isArray(t.relatedFiles) ? t.relatedFiles : [])
        .map((f) => path.basename(String(f))).filter(Boolean);
      const expectOpt = String(takeOpt(args, '--expect').val || '').trim();
      const declared = expectOpt ? expectOpt.split(/[,\s]+/).filter(Boolean) : [];
      const feed = discoverReviewVotes({
        dir: path.join(HERE, 'reviews'),
        subjects: subjects.length ? subjects : undefined,
        expectedReviewers: declared.length ? declared : undefined,
      });
      // 应评名额只认「显式声明」：--expect-n N 或 --expect 名单。
      // 以前这里还有 '|| feed.votes.length' —— 等于「来几张算几张」，三张 ACCEPT 自动满票通过。
      const expectN = Number(takeOpt(args, '--expect-n').val || 0) || declared.length || 0;
      console.log('── 评审票 ──');
      if (!feed.votes.length) {
        console.log('  证据不足：reviews/ 里没有与本任务交付物对应的评审票。');
        if (feed.missing.length) console.log('  还缺：' + feed.missing.join('、'));
        console.log('  这不算失败也不算通过：先补评审，或 --yes 明示放行（会写一行审计）。');
        RESULT.data.review = { votes: 0, expected: expectN, state: 'unreviewed', reason: 'no-votes' };
      } else {
        const jv = judgeVotes({ votes: feed.votes.map((v) => v.vote), expected: expectN || undefined });
        console.log('  票型 ' + feed.votes.length + ' 张（认 ' + (feed.counts.ACCEPT || 0) + ' / 改 ' + (feed.counts.REVISE || 0) + ' / 未评 ' + (feed.counts.unreviewed || 0) + '）· 应评 '
          + (jv.rosterMissing ? '未声明（补 --expect 名单 或 --expect-n N，否则按证据不足算）' : expectN));
        console.log('  裁决 ' + jv.state + ' · ' + jv.reason + ' · 置信度 ' + Number(jv.confidence).toFixed(3));
        RESULT.data.review = {
          votes: feed.votes.length, expected: expectN, state: jv.state,
          reason: jv.reason, confidence: jv.confidence, byThread: feed.bySubject,
        };
        if (jv.value <= 0 && yes !== true) {
          console.log('');
          return die([
            '评审没给出通过结论：' + jv.state + '（' + (jv.reasonText || jv.reason) + '）', '',
            '先改再交：按评审意见改完重新评审',
            '确实要硬结：atwo done --yes（会写审计）',
          ].join('\n'), EXIT.accept);
        }
        if (jv.value <= 0) {
          console.log('  ⚠ --yes 放行：评审为 ' + jv.state + '，审计已记入 memory/log.jsonl（如有下一代审计开关）');
          RESULT.data.review.bypassed = true;
        }
      }
    } catch (e) {
      console.log('  ! 评审票闸门跳过：' + String((e && e.message) || e).slice(0, 120));
    }

    // 不进闸门，但绝不静默：异步父审/派活还在跑时，done 的结论可能被后来的票推翻。
    try {
      const late = lateReviewNotice({
        reviewState: RESULT.data.review && RESULT.data.review.state,
        queue: listQueue(HERE),
      });
      for (const line of late.lines) console.log(line);
      if (late.lines.length) RESULT.data.lateReview = late;
    } catch (e) {
      console.log('  ! 迟到评审检查跳过：' + String((e && e.message) || e).slice(0, 120));
    }

  // M2：修复必须留下一条防回归断言，否则下次同样的问题还会回来。
  // 只提醒不阻断 —— 不是每次收工都该往 test/ 里塞东西（比如纯文档任务）。
  const dirtyTest = sh('git', ['status', '--porcelain', '--', 'test/'], { cwd: HERE, capture: true });
  const addedAssertions = Boolean((dirtyTest.out || '').trim());
  if (!force && !addedAssertions) {
    console.log('');
    console.log('  ⚠ 这次没往 test/ 里加断言 —— 修的是同一类问题的话，下次它还会回来。');
  }
  RESULT.data.assertionsAdded = addedAssertions;

  // 收工写状态：只改 task.json 一处。
  // 注意 dirRel 之前根本没声明过 —— 沿用旧版本残留变量名会让「成功收工」这条路径必崩（实测 ReferenceError）。
  // 2026-11-16：验收通过后落一张可复算凭证（文件 sha256 + 大小 + 退出码 + 自洽 hash）。
  // 失败不阻断收工 —— 凭证是证据，不是闸门；但它一旦存在，文件被改就能被查出来。
  let attest = null;
  try {
    const rel = Array.isArray(t.relatedFiles) ? t.relatedFiles : [];
    if (rel.length) {
      const r = attestFiles({ task: t.id || path.basename(t.dir || ''), files: rel, acceptExit: 0, ledger: path.resolve(HERE, 'memory/attest.jsonl') });
      attest = { count: r.count, appended: r.appended, ledger: 'memory/attest.jsonl' };
      if (r.count) console.log(`  验收凭证：${r.count} 份已落 memory/attest.jsonl`);
      try { if (typeof RESULT !== 'undefined' && RESULT && RESULT.data) RESULT.data.attest = attest; } catch {}
    }
  } catch (e) { console.log('  ! 凭证没写成：' + String(e.message).slice(0, 60)); }
  const dirRel = path.relative(HERE, t.dir).replace(/\\/g, '/');
  const st = py(['.atw/scripts/task.py', 'set-status', dirRel, 'completed'], { capture: true });
  if (st.code !== 0) return die('改状态失败：' + ((st.err || st.out || '').trim().slice(0, 400)));
  // 只有 task.json 一处记状态，这里不另写副本
  console.log('');
  RESULT.data.task = path.relative(HERE, t.dir).replace(/\\/g, '/');
  RESULT.data.title = t.title;
  RESULT.data.status = 'completed';
  console.log('✓ 已结：' + t.title);
  console.log('  状态只写在 ' + dirRel + '/task.json');
  return 0;
}

/**
 * 批量派活（PRD R5）：一次跑 N 个任务，输出**一份**报告而不是 N 份。
 *
 * 做法上不重写调度：直接调 `atwo go` 子进程跑每个源，再读 memory/log.jsonl
 * 新增的那几条来判断每条断在哪 —— 这样「单条跑」和「批量跑」走的是同一条代码路径，
 * 不会出现「批量有行为、单条没有」的分叉。
 */
function countLog() {
  if (!fs.existsSync(LOG)) return 0;
  return fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).length;
}

/**
 * 并行版的单跑：把 `atwo go <源>` 起成子进程，收它自己的 stdout/stderr 与退出码。
 * 为什么单开一条路：原 `batch` 是 for 循环里同步 spawn，串行 6 条就是 6 倍墙钟。
 * 并行时不按「日志新增行数」逐条归因（并发下会互相错位），只报各自退出码与输出尾。
 */
function runGoAsync(src, passArgs) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(HERE, 'atwo.mjs'), 'go', src, ...passArgs], { cwd: HERE });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => resolve({ src, code, out, err }));
  });
}

/** 并发上限跑一批：同时最多 n 个在飞。 */
async function mapLimit(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    for (;;) {
      const i = next;
      next += 1;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

async function cmdBatch(args) {
  // 带值的开关：下一个 token 是它的值，不是任务源。
  // （第一版没处理这个，'--size S' 里的 S 被当成第三个任务源，批量真跑了 3 个。）
  const WITH_VALUE = new Set([
    '--size', '--agent', '--by-multi', '--max-fix', '--out', '--lang',
    '--timeout', '--model', '--task-dir', '--port', '--lane-suffix', '--parallel',
  ]);
  const sources = [];
  const pass = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('--')) { sources.push(a); continue; }
    pass.push(a);
    if (!a.includes('=') && WITH_VALUE.has(a) && i + 1 < args.length && !args[i + 1].startsWith('--')) {
      pass.push(args[++i]);
    }
  }
  if (!sources.length) {
    return die([
      '用法：atwo batch <任务源1> <任务源2> ... [--size S|M|L]',
      '  一次跑多个任务，最后只出**一份**报告：成功几个、失败几个、哪几个要你拍板。',
      '  失败的那条会写明断在哪一步、下一步该点哪里 —— 不会静默丢。',
    ].join('\n'));
  }

  // --parallel N（2026-12-04 加）：N 条源同时派出去，默认 1 = 原来的串行。
  // 为什么需要它：串行跑 6 条就是 6 倍墙钟，而「多 agent 到底快多少」这个数字
  // 以前只能靠脚本模拟，用户没法自己复算。有了并行入口，快慢可以当场量。
  const pIdx = pass.indexOf('--parallel');
  const parallel = pIdx >= 0 ? Math.max(1, Number(pass[pIdx + 1]) || 1) : 1;
  const runPass = pIdx >= 0 ? pass.filter((_, i) => i !== pIdx && i !== pIdx + 1) : pass;
  if (parallel > 1) {
    console.log('并行派活：' + sources.length + ' 条 · 同时最多 ' + parallel + ' 个在飞');
    const t0 = Date.now();
    const res = await mapLimit(sources, parallel, (src) => runGoAsync(src, runPass));
    const wall = Date.now() - t0;
    const sum = res.reduce((s, r) => (s + (r.code === 0 ? 1 : 0)), 0);
    console.log('');
    for (const r of res) {
      const tail = String(r.out || '').split(String.fromCharCode(10)).filter((x) => x.trim()).slice(-1)[0] || '';
      console.log('  ' + (r.code === 0 ? '✓' : '✗') + ' ' + r.src + '  exit ' + r.code + '  ' + tail.slice(0, 120));
      if (r.code !== 0 && r.err) console.log('    ' + String(r.err).split(String.fromCharCode(10)).filter(Boolean).slice(-2).join(' / ').slice(0, 200));
    }
    const serialEst = res.reduce((s, r) => s + (r.ms || 0), 0);
    console.log('');
    console.log('──── 并行汇总 ────');
    console.log('  成功 ' + sum + ' · 失败 ' + (res.length - sum) + ' · 合计 ' + res.length);
    console.log('  墙钟 ' + wall + 'ms（串行跑同一条批次的耗时请用 --parallel 1 对照）');
    RESULT.data.ok = sum;
    RESULT.data.failed = res.length - sum;
    RESULT.data.total = res.length;
    RESULT.data.parallel = parallel;
    RESULT.data.wallMs = wall;
    RESULT.data.runs = res.map((r) => ({ source: r.src, code: r.code }));
    return sum === res.length ? EXIT.ok : EXIT.accept;
  }

  const runs = [];
  for (const src of sources) {
    console.log('');
    console.log('▶▶ ' + src);
    const before = countLog();
    const r = sh(process.execPath, [path.join(HERE, 'atwo.mjs'), 'go', src, ...pass], { cwd: HERE, capture: true });
    if (r.out) process.stdout.write(r.out);
    if (r.err) process.stderr.write(r.err);
    // 只认这一次新增的日志行：拿「跑之前的行数」当下标，避免把上一条的结果算到这一条头上
    const tail = lastLog(1)[0] || null;
    const after = countLog();
    const entry = after > before ? tail : null;
    runs.push({ source: src, code: r.code, entry });
  }

  const s = summarize(runs);
  const d = new Date();
  const day = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const dir = path.join(HERE, 'docs', 'reports');
  fs.mkdirSync(dir, { recursive: true });
  const mdPath = path.join(dir, day + '-batch.md');
  fs.writeFileSync(mdPath, s.markdown, 'utf8');

  console.log('');
  console.log('──── 汇总 ────');
  console.log('成功 ' + s.ok + ' · 失败 ' + s.failed + ' · 待你拍板 ' + s.pending + ' · 合计 ' + runs.length);
  console.log('');
  for (const l of s.lines) console.log('  ' + l);
  console.log('');
  RESULT.data.ok = s.ok;
  RESULT.data.failed = s.failed;
  RESULT.data.pending = s.pending;
  RESULT.data.total = runs.length;
  RESULT.data.report = path.relative(HERE, mdPath).replace(/\\/g, '/');
  console.log('报告：' + path.relative(HERE, mdPath).replace(/\\/g, '/'));
  return s.failed ? 1 : 0;
}

function cmdRaw(args) {
  if (!args.length) return die('用法：atwo raw <原命令> ...  例如 atwo raw stats');
  // 注意返回的是 .code（数字），不是 {code,out,err} 对象 ——
  // 直接把对象交给 process.exit 会抛 ERR_INVALID_ARG_TYPE，而且是在命令已经跑完、输出已经打完之后才崩。
  // --json 必须往下透传：atwo 自己吞掉它、又不给 orchestra，结果就是
  // `atwo raw stats --json` 打出表格 —— 你以为拿到机器可读出口，其实没有。
  const a = (JSON_MODE && !args.includes('--json')) ? [...args, '--json'] : args;
  return orchestra(a).code;
}

// ── doctor / try / 裸命令 ────────────────────────────────────────────────
// 陌生 AI 打开 atwo 时问的不是「有哪些动词」，是「在我这台机器上哪条路真能跑」。
// 所以裸命令不再是 usage，而是「诊断 + 三个候选动作」。
function printCan(c) {
  const ch = Object.entries(c.channels).map(([k, v]) => k + (v.ok ? '✓' : '✗')).join(' ');
  console.log('这台机器 ' + c.platform + ' · node ' + c.node);
  console.log('仓库     ' + c.cwd + (c.repo.isGit ? '（git）' : '') + (c.repo.tests ? '（有测试入口）' : '（没有 test/all.mjs）'));
  console.log('通道     ' + ch + (c.channelUp.length ? '' : '  ← 一个都不可用'));
  const o = c.ollama;
  console.log('本地     ollama ' + (o.ok ? '✓ ' + (o.models.slice(0, 2).join(' / ') || '已有模型') : '✗ ' + (o.why || '')));
  console.log('');
  console.log('现在能做：' + c.can.join(' · '));
  if (c.cannot.length) console.log('现在不能：' + c.cannot.join(' · '));
}

// dev 是一道门，不是一个功能：产品面只露七个动作，其余从这进。
// 它必须登记在 table 里 —— 否则 caps / help / 冻结表三处会各说各话（2026-11-25 实测：
// 只在 dispatch 里写分支，cli-spec 测试当场报「spec 52 个 / 实现 51 个」）。
async function cmdDev(args = [], R = RESULT) {
  const PRODUCT = ['check', 'gate', 'judge', 'fanout', 'patch', 'offer', 'doctor'];
  const sub = args.find((a) => !String(a).startsWith('-'));
  const subArgs = args.filter((a) => a !== sub);
  if (!sub || sub === 'list' || sub === 'ls') {
    const all = Object.keys(table).filter((k) => k !== 'dev').sort();
    const bench = all.filter((k) => !PRODUCT.includes(k));
    console.log('默认视野（七条，裸命令里就这些）：');
    console.log('  ' + PRODUCT.join('  '));
    console.log('');
    // 光列 44 个名字等于没列 —— 翻目录的人要的是「这条是干什么的」。
    // 分组按「你此刻想干什么」而不是按代码结构：派活 / 判 / 钱 / 记录。
    const GROUPS = [
      { name: '派活（会真起子会话，花钱）', keys: bench.filter((k) => VERBS[k] && VERBS[k].cost === 'spawn') },
      { name: '判东西（不派活，只给结论）', keys: ['judge', 'dispatch', 'review', 'score', 'triage', 'attest', 'done'] },
      { name: '通道与钱', keys: ['models', 'health', 'signin', 'cost', 'grant', 'hooks'] },
    ];
    const used = new Set(GROUPS.flatMap((g) => g.keys));
    GROUPS.push({ name: '记录与维护', keys: bench.filter((k) => !used.has(k)) });
    R.data = { product: PRODUCT, bench, groups: GROUPS.map((g) => ({ name: g.name, keys: g.keys })) };
    if (JSON_MODE) { process.stdout.write(JSON.stringify({ product: PRODUCT, bench, groups: R.data.groups }) + String.fromCharCode(10)); return EXIT.ok; }
    for (const g of GROUPS) {
      if (!g.keys.length) continue;
      console.log(g.name + '（' + g.keys.length + '）：');
      for (const k of g.keys) {
        const v = VERBS[k];
        console.log('  ' + k.padEnd(9) + (v ? v.summary : ''));
      }
      console.log('');
    }
    console.log('调一个：mg dev <动词> [参数…]    查规格：mg help <动词>');
    return EXIT.ok;
  }
  if (!table[sub] || sub === 'dev') return die('没有这个动词：' + sub + String.fromCharCode(10) + '看全部：mg dev list', EXIT.usage);
  if (subArgs.some((a) => isHelp(a))) { printSpec(sub); return EXIT.ok; }
  return await table[sub](subArgs, R);
}
async function cmdBare() {
  const c = await detectEnvironment();
  // 2026-11-25：这里原本写「atwo — AI 自用的编排 CLI（不是给人读的）」。
  // 那句话在工具阶段是真的，在产品阶段是错的：用户第一眼看到的第一句，就在告诉他
  // 「这不是给你用的」。所以先立产品面：默认只露出七个动作，其余用 dev 进去找。
  console.log('mg — 给你的东西一个能核的结论');
  console.log('');
  console.log('你会用到的就这几条：');
  console.log('  mg status                  三家引擎现在什么状态（一屏，不派活不花钱）');
  console.log('  mg check <文件或产物目录>    这份东西到底行不行（几秒，不派活不花钱）');
  console.log('  mg gate                    收工闸门：闭包/语法/契约/测试/验收/未提交，十来步');
  console.log('  mg judge --z 0.6,1.2       一组可复算指标 → 三值结论 + 置信度');
  console.log('  mg fanout "…" --parts 4 --dry-run   先看它打算派几路、跑多久');
  console.log('  mg patch "…"               让子会话改代码并写回（红了带红点重派一次）');
  console.log('  mg offer "…"               投一个任务进收件箱，之后不用管（每 5 分钟跑一次）');
  console.log('  mg attack <list|probe>      拿别人重放不出来的样本打它，看哪还漏（只报不修）');
  console.log('  mg evolve                  让它自己进化一代，结果记进编年史');
  console.log('  mg doctor                  这台机器现在能干什么、缺什么、怎么补');
  console.log('');
  console.log('其余是工作台（池/队列/账本/盲测/分诊…），不在默认视野里：');
  console.log('  mg dev list                看全部分类');
  console.log('  mg dev <动词> [参数…]      直接调一个');
  console.log('');
  printCan(c);
  RESULT.data = { doctor: c };
  return EXIT.ok;
}

/**
 * 探活引用：真行从本文件读（找到 0 个自证引用就说明 EXIT 常量被改了），
 * 假行是刻意编的（行号取一个远超文件行数的数）——「抓不住错」只有靠假行才测得出来。
 */
function probeCitation() {
  const self = path.resolve(HERE, 'atwo.mjs');
  const lines = fs.readFileSync(self, 'utf8').split('\n');
  const idx = lines.findIndex((l) => /const EXIT = \{/.test(l));
  if (idx < 0) return null;
  return {
    trueRef: 'atwo.mjs:' + (idx + 1),
    trueText: lines[idx].trim(),
    falseRef: 'atwo.mjs:' + (idx + 1 + 5000),
    falseText: '（这一行不存在：探活用假引用）',
  };
}

async function cmdDoctor(args) {
  // --reviewers：父审探活（会真派 AI，慢且费额度）。
  // 为什么放在 doctor 里：它问的是同一类问题 ——「这台机器现在能干什么」。
  // 通道能连上 ≠ 能当父审：2026-11-17 实测三个 GUI/本地通道连得上，但一个占位超时、
  // 一个回服务端错误、一个退化重复加误杀。没有这一层，「异源评审」只是纸面说法。
  const rv = takeOpt(args, '--reviewers');
  // takeOpt 的缺省 val 是 null（不是 undefined）—— 用 undefined 判断会让无参数的 atwo doctor
  // 也掉进探活分支、默认跑四条通道（实测因此把 doctor 从 1s 拖到 181s）。
  if (rv.val !== null) {
    const want = String(rv.val || '').split(',').map((s) => s.trim()).filter(Boolean);
    const lanes = want.length ? want : ['codebuddy', 'trae', 'workbuddy', 'ollama'];
    const cite = probeCitation();
    if (!cite) {
      console.error('探活需要两条可机器判定的引用（真实行 + 编造行），没找到 —— 说明 atwo.mjs 里 EXIT 常量被人改过。');
      console.error('这一条没有派活、没有改任何东西。');
      return EXIT.precondition;
    }
    const results = await probeReviewers(lanes, cite, { cwd: HERE, timeoutMs: 300000 });
    RESULT.data = { reviewers: results };
    if (JSON_MODE) { console.log(formatProbes(results)); return results.some((r) => r.usable) ? EXIT.ok : EXIT.accept; }
    console.log('父审探活（真派一次，看它能不能解出票、判对真假、不退化）：');
    console.log(formatProbes(results));
    return results.some((r) => r.usable) ? EXIT.ok : EXIT.accept;
  }
  const c = await detectEnvironment();
  printCan(c);
  console.log('');
  // 零通道能力单列：先回答「这台机器现在至少能用什么」。
  // 通道挂掉是常态（桌面客户端没开、ollama 没启动、key 过期），但 audit 永远能用 —— 它只读本地文件。
  const zero = PUB.auditText({ text: 'atwo.mjs:1', cwd: HERE });
  const zeroOk = zero.grade === PUB.GRADE.pass;
  console.log('判定能力（不需要任何 AI 客户端）：');
  console.log('  ' + (zeroOk ? '✓' : '✗') + ' audit  ' + (zeroOk ? '可用 —— atwo audit "lib/lanes.mjs:32 这处判据不够严"' : '不可用：' + zero.why));
  console.log('  ' + (c.channels && Object.values(c.channels).some((v) => v.ok) ? '✓' : '·') + ' 派活    ' + (c.channels && Object.values(c.channels).some((v) => v.ok) ? '至少有一条通道可用（见上表）' : '一条通道都没有 —— 派活类动词用不了，audit 不受影响'));
  console.log('');
  const fixes = Object.entries(c.channels).filter(([, v]) => !v.ok && v.fix);
  if (fixes.length) {
    console.log('怎么补：');
    for (const [k, v] of fixes) console.log('  ' + k.padEnd(10) + v.fix + (v.path ? '（当前指向 ' + v.path + '，不存在）' : '（没有默认路径）'));
    console.log('');
  }
  // 「会悄悄失效的」：签到 / 端口 / 产物堆。它们不会当场报错，只会让某天突然不能干活。
  const drifts = await checkDrifts(HERE);
  RESULT.data = { doctor: c, drift: drifts };
  console.log('');
  console.log(formatDrifts(drifts));
  console.log('');
  console.log('建议：');
  for (const a of c.advice) console.log('  · ' + a);
  return EXIT.ok;
}

async function cmdTry() {
  const r = await quickSelfCheck();
  console.log('自检三连（零依赖、不花钱、不联网）：');
  for (const s of r.steps) {
    console.log('  ' + (s.ok ? 'ok  ' : 'FAIL') + '  ' + s.name.padEnd(8) + s.detail);
  }
  console.log('');
  console.log(r.ok ? '✓ 全部正常 · ' + r.elapsedMs + 'ms' : '✗ 有步骤没过 · ' + r.elapsedMs + 'ms');
  console.log(r.next);
  RESULT.data = { try: r };
  return r.ok ? EXIT.ok : EXIT.accept;
}

// ── should / gate ────────────────────────────────────────────────────────────
async function cmdShould(args) {
  const t = positional('should', args).join(' ').trim();
  if (!t) {
    console.error('要判什么？给一句话，比如：atwo should "把 lib/ 下 12 个文件的 import 统一改成 ESM"');
    console.error('这一条没有派活、没有改任何东西。');
    return EXIT.usage;
  }
  const r = shouldDelegate(t);
  RESULT.data = r;
  if (JSON_MODE) return EXIT.ok;
  console.log(formatShould(r));
  if (r.verdict === 'delegate') console.log('\n要真派：atwo fanout "' + t + '"');
  return EXIT.ok;
}

/**
 * 钩子：把闸门装成「不跑就提不上去」。
 * 全仓没有 CI，闸门靠人记得敲 —— 而「记得敲」不成立，所以让 git 自己调。
 */
async function cmdSession(args) {
  const sub = args.find((a) => !a.startsWith('--')) || 'status';
  const grab = (flag) => { const i = args.indexOf(flag); const v = i >= 0 ? args[i + 1] : ''; return v && !v.startsWith('--') ? v : ''; };
  const root = process.cwd();
  const wantId = grab('--id') || sessionInfo(root).id;

  if (sub === 'status') {
    const info = sessionInfo(root);
    console.log(formatSession(info, { sessions: listSessions(root) }));
    return info.isolated && info.exists ? EXIT.ok : EXIT.precondition;
  }
  if (sub === 'list') {
    const rows = listSessions(root);
    if (!rows.length) { console.log('session · 一条都没登记（都没隔离，等于所有人共用一个工作区）'); return EXIT.ok; }
    for (const s of rows) console.log((s.current ? '→ ' : '  ') + s.id + '  ' + (s.exists ? '' : '(目录已不在) ') + s.dir);
    return EXIT.ok;
  }
  if (sub === 'new') {
    if (!wantId) { console.error('要用哪个名字？atwo session new --id <名字>（或先设 ' + SESSION_ENV + '）'); return EXIT.usage; }
    const r = createSession(root, { id: wantId, ref: grab('--ref') || 'HEAD' });
    if (!r.ok) { console.error('建不出来：' + r.reason); return EXIT.internal; }
    console.log('session · ' + (r.reason === 'exists' ? '已有（没重复建）' : '已创建') + ' · ' + wantId);
    console.log('  目录：' + r.dir);
    console.log('  下一步：set ' + SESSION_ENV + '=' + wantId + '，然后 cd 进去干活 —— 只建不 cd 等于没隔离。');
    try { appendLog({ kind: 'io', taskId: 'session:new', note: wantId + ' ' + r.reason, ok: true }); } catch {}
    return EXIT.ok;
  }
  if (sub === 'drop') {
    if (!wantId) { console.error('要删哪个？atwo session drop --id <名字>'); return EXIT.usage; }
    const r = await dropSession(root, { id: wantId });
    console.log('session · ' + (r.ok ? '已删' : '没删成') + ' · ' + wantId + '（' + r.reason + '）');
    try { appendLog({ kind: 'io', taskId: 'session:drop', note: wantId + ' ' + r.reason, ok: r.ok }); } catch {}
    return r.ok ? EXIT.ok : EXIT.internal;
  }
  console.error(['用法：atwo session status | list | new --id <名字> | drop --id <名字>'].join(String.fromCharCode(10)));
  return EXIT.usage;
}
async function cmdCommit(args) {
  const grab = (flag) => { const i = args.indexOf(flag); const v = i >= 0 ? args[i + 1] : ''; return v && !v.startsWith('--') ? v : ''; };
  const paths = grab('--paths').split(',').map((x) => x.trim()).filter(Boolean);
  const msgFile = grab('--msg-file');
  const allowExtra = args.includes('--allow-extra');
  if (!paths.length || !msgFile) {
    console.error(['用法：atwo commit --paths a.mjs,b/c.mjs --msg-file .atw/msg.txt [--allow-extra]',
      '  它先 git add 这几个文件，再看索引里有没有别人的东西；多出来就拒绝，不替你签字。'].join(String.fromCharCode(10)));
    return EXIT.usage;
  }
  if (!fs.existsSync(msgFile)) {
    console.error('找不到消息文件：' + msgFile + '（用 -F 而不是 -m，中文多行消息在 shell 里会被吃掉）');
    return EXIT.usage;
  }

  const add = spawnSync('git', ['add', '--', ...paths], { cwd: process.cwd(), encoding: 'utf8' });
  if (add.status !== 0) {
    console.error('git add 失败：' + String(add.stderr || '').trim());
    return EXIT.internal;
  }

  const st = stagedFiles(process.cwd());
  if (!st.ok) { console.error('读不到索引：' + st.why); return EXIT.internal; }
  const plan = planCommit({ declared: paths, staged: st.files });
  plan.adopted = adoptedOf(process.cwd(), plan.missing);
  console.log(formatCommitPlan(plan, { allowExtra }));
  if (plan.declared.length === 0) return EXIT.usage;
  if (plan.extra.length && !allowExtra) return EXIT.precondition;

  const cm = spawnSync('git', ['commit', '-F', msgFile, '--', ...paths], { cwd: process.cwd(), encoding: 'utf8' });
  if (cm.status !== 0) {
    console.error('git commit 失败：' + String(cm.stderr || cm.stdout || '').trim());
    return EXIT.internal;
  }
  const head = String(cm.stdout || '').trim().split(String.fromCharCode(10)).slice(0, 3).join(String.fromCharCode(10));
  if (head) console.log(head);
  try { appendLog({ kind: 'io', taskId: 'commit:guarded', note: '提交 ' + paths.length + ' 个文件', ok: true }); } catch {}
  return EXIT.ok;
}
async function cmdWorktree(args) {
  const sub = args.find((a) => !a.startsWith('--')) || '';
  if (sub !== 'gc') {
    console.error('用法：atwo worktree gc [--apply] [--age-hours 24] [--keep a,b]');
    return EXIT.usage;
  }
  const apply = args.includes('--apply');
  const ageArg = args[args.indexOf('--age-hours') + 1];
  const maxAgeHours = Number(ageArg) > 0 ? Number(ageArg) : 24;
  const keepArg = args[args.indexOf('--keep') + 1];
  const keep = args.includes('--keep') && keepArg && !keepArg.startsWith('--') ? keepArg.split(',').filter(Boolean) : [];

  const plan = planGc(process.cwd(), { maxAgeHours, keep, cwd: process.cwd() });
  if (!apply) { console.log(formatGcPlan(plan)); return plan.ok ? EXIT.ok : EXIT.precondition; }

  const applied = applyGc(process.cwd(), plan);
  console.log(formatGcPlan(plan, { applied }));
  try { appendLog({ kind: 'io', taskId: 'gc:worktree', note: `prune ${applied.pruned} · 删 ${applied.removed.length} · 失败 ${applied.failed.length}`, ok: applied.ok }); } catch {}
  return applied.ok ? EXIT.ok : EXIT.internal;
}
async function cmdHooks(args) {
  const sub = String(args[0] || '').toLowerCase();
  if (sub === 'install') {
    const res = installHooks({ cwd: HERE, force: args.includes('--force') });
    RESULT.data = res;
    if (JSON_MODE) return res.ok ? EXIT.ok : EXIT.precondition;
    console.log(formatInstall(res));
    if (res.ok) console.log('真跑一次验：node atwo.mjs hooks run');
    return res.ok ? EXIT.ok : EXIT.precondition;
  }
  if (sub === 'remove') {
    const res = removeHooks({ cwd: HERE });
    RESULT.data = res;
    if (JSON_MODE) return EXIT.ok;
    console.log(res.removed.length ? '已卸：' + res.removed.join(' / ') : '没有 atwo 装的钩子。');
    if (res.kept.length) console.log('保留（不是 atwo 装的）：' + res.kept.join(' / '));
    return EXIT.ok;
  }
  if (sub === 'run') {
    // 手动触发与钩子等价的检查（不经过 git，方便在 CI/定时任务里复用）
    const r = runGate({ files: [], skipTests: args.includes('--no-tests') });
    RESULT.data = r;
    if (JSON_MODE) return r.ok ? EXIT.ok : EXIT.accept;
    console.log(formatGate(r));
    return r.ok ? EXIT.ok : EXIT.accept;
  }
  if (sub === '' || sub === 'status') {
    const st = hookStatus({ cwd: HERE });
    RESULT.data = st;
    if (JSON_MODE) return EXIT.ok;
    console.log(formatHookStatus(st));
    return EXIT.ok;
  }
  console.error('用法：atwo hooks [status|install|remove|run] [--force] [--no-tests]');
  console.error('这一条没有改任何东西。');
  return EXIT.usage;
}

// mg history <文件>：这个文件被改过几次、谁改的、改完多久又被改。
// 数据只来自 git，不 join 任何账本 —— 见 lib/file-history.mjs 顶部说明。
function cmdHistory(args) {
  const adv = [];
  let path = null;
  for (const a of args) {
    if (a === '--json') adv.push(a);
    else if (a === '--help' || a === '-h') { console.log('用法：mg history <文件> [--json]\n\n看这个文件被改过几次、经手几人、返工率多高。\n返工率 = 改完 24 小时内又被改的比例 —— 越高说明这地方越不好改。'); return EXIT.ok; }
    else if (path === null) path = a;
    else { console.error('只认一个路径：' + a); return EXIT.usage; }
  }
  if (!path) { console.error('用法：mg history <文件>'); return EXIT.usage; }
  let h;
  try { h = fileHistory(HERE, path); } catch (e) {
    console.error('读 git 历史失败：' + String(e && e.message ? e.message : e).slice(0, 200));
    return EXIT.precondition;
  }
  if (adv.includes('--json')) { console.log(JSON.stringify({ ok: h.changes > 0, verb: 'history', data: { history: h } }, null, 2)); return h.changes > 0 ? EXIT.ok : EXIT.precondition; }
  console.log(formatHistory(h));
  return h.changes > 0 ? EXIT.ok : EXIT.precondition;
}
async function cmdGate(args) {
  const fi = args.indexOf('--files');
  const files = (fi >= 0 ? String(args[fi + 1] || '') : '').split(/[,\s]+/).filter(Boolean);
  // --require-proof / --require-rebellion：两个「严格模式」开关。默认关，因为天天红的
  // 闸门等于没有闸门；收工 / CI 时才打开，让没登记的交付和没修的洞算失败。
  // 2026-12-03 查出来：lib/gate.mjs 一直在读 opts.requireProof，但这里从来只传三个参数，
  // 那个开关写了等于没写。
  const r = await runGate({
    files,
    skipTests: args.includes('--no-tests'),
    quick: args.includes('--quick'),
    requireProof: args.includes('--require-proof'),
    requireRebellion: args.includes('--require-rebellion'),
  });
  RESULT.data = r;
  // 闸门自己记账：原来 .atw/gate.log 只有计划任务 AtwoGate 在写，人手跑完什么都不落，
  // 于是「闸门最近一次是绿的」这条判据读到的永远是定时任务那次的旧结果（2026-12-01 踩到）。
  if (!args.includes('--no-log') && !JSON_MODE) {
    try {
      fs.mkdirSync(path.join(HERE, '.atw'), { recursive: true });
      fs.appendFileSync(path.join(HERE, '.atw', 'gate.log'), formatGate(r) + String.fromCharCode(10, 10), 'utf8');
    } catch { /* 写不进日志不影响结论 */ }
  }
  if (JSON_MODE) return r.ok ? EXIT.ok : EXIT.accept;
  console.log(formatGate(r));
  return r.ok ? EXIT.ok : EXIT.accept;
}

// ─────────── 机器可读出口（操作者是 AI 时走这条）───────────
// 人话一个字都不丢，但全部进 JSON 的 log 字段；stdout 只留最后那一个对象。
const JSON_MODE = process.argv.includes('--json');
const RESULT = { ok: true, verb: '', exitCode: 0, data: {}, log: '' };
const realWrite = process.stdout.write.bind(process.stdout);
// 大段输出必须同步写到底再退进程。
// Linux 上 stdout 是管道时 write 是异步的，紧接着 process.exit 会把没冲出去的尾巴截掉 ——
// 2026-12-08 首次公开 CI 上 manifest --json 就截在第 124086 字节，JSON 从中间断开，
// 读的人只看到「Expected ',' or ']' after array element」，完全看不出是被截断。
// 但只同步写一次还不够：Node 在 Linux 上会把管道 fd 设成非阻塞，写满 64KB 管道缓冲后
// fs.writeSync 直接抛 EAGAIN（2026-12-08 CI 第二次实测：manifest --json 恰好截在 65536 字节）。
// 所以要「满了就等一会再写」，而不是一遇错就退回异步写（那就是原来那个截断）。
function writeAllSync(str) {
  const buf = Buffer.from(String(str), "utf8");
  const deadline = Date.now() + 20000;
  let off = 0;
  while (off < buf.length) {
    try {
      off += fs.writeSync(1, buf, off, buf.length - off);
    } catch (e) {
      const code = e && e.code;
      if (code === "EAGAIN" || code === "EWOULDBLOCK") {
        if (Date.now() > deadline) return false;
        // 睡 5ms 再试：Atomics.wait 是同步阻塞里唯一不忙等的写法
        try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); } catch {}
        continue;
      }
      return false;
    }
  }
  return true;
}
if (JSON_MODE) {
  const collect = (chunk) => { RESULT.log += String(chunk); return true; };
  process.stdout.write = collect;
  process.stderr.write = collect;
}

const fanoutVerb = makeFanoutVerb({ EXIT, RESULT, HERE, die, activeTask });
const patchVerb = makePatchVerb({ EXIT, RESULT, HERE, die });

/**
 * --bg：起完就返回 jobId，不阻塞。
 *
 * 为什么只在这一层剥开关：fanout / patch 的本体在 lib/ 里，它们把不认识的 token 当任务文本，
 * 把 --bg 原样传下去会变成「任务里多了两个字符」这种最难查的 bug。
 * 不带 --bg 时**逐字原样转发**，前台行为一点没变。
 */
function withBg(verb, impl) {
  return async function bgAware(args, R) {
    if (!args.includes('--bg')) return impl(args, R);
    const a = args.filter((x) => x !== '--bg');
    if (a.includes('--dry-run')) {
      // 两个开关语义打架：dry-run 只打印，后台化没有意义。明说，不静默挑一个。
      console.log('（--bg 和 --dry-run 冲突：dry-run 什么都不跑，不需要后台；这次按前台 dry-run）');
      return impl(a, R);
    }
    if (!a.filter((x) => !String(x).startsWith('-')).length) {
      return die(['用法：atwo ' + verb + ' "<任务>" --bg', '', '  --bg 只是把「跑完再返回」换成「起完就返回 jobId」，任务文本还是要给。'].join(String.fromCharCode(10)), EXIT.usage);
    }
    const r = await startBg({ mgDir: HERE, verb, args: a });
    R.data = { bg: true, verb, jobId: r.jobId, logPath: r.logPath, metaPath: r.metaPath, ok: r.ok };
    if (!r.ok) {
      R.error = '后台没起来：' + r.error;
      if (JSON_MODE) return EXIT.channel;
      console.log('✗ 后台没起来：' + r.error);
      console.log('  （失败 meta 已落：' + r.metaPath + '）');
      return EXIT.channel;
    }
    if (JSON_MODE) return EXIT.ok;
    console.log('已在后台起：' + r.jobId);
    console.log('  看它：  atwo job ' + r.jobId);
    console.log('  看全部：atwo jobs');
    console.log('  日志：  ' + r.logPath);
    console.log('（这条命令已经返回，没有阻塞；它自己跑完才写 meta）');
    return EXIT.ok;
  };
}

const cmdFanout = withBg('fanout', fanoutVerb);
const cmdPatch = withBg('patch', patchVerb);

/** meta 里的时间是 ISO(UTC)，jobId 前缀是本地时间 —— 人读的时候一律换成同一个时区，不然对不上号。 */
function localStamp(iso) {
  if (!iso) return '?';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const p = (v) => String(v).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

/** 后台任务一览：只读 .atw/jobs 里的 meta，不起进程。 */
async function cmdJobs(args = [], R = RESULT) {
  const { val: limitRaw } = takeOpt(args, '--limit');
  const limit = Math.max(1, Math.floor(Number(limitRaw) || 20));
  const jobs = listJobs(HERE, limit);
  R.data = { dir: jobsDir(HERE), limit, count: jobs.length, jobs };
  const fmtDur = (ms) => (ms == null ? '-' : ms < 1000 ? ms + 'ms' : ms < 60000 ? (ms / 1000).toFixed(1) + 's' : Math.floor(ms / 60000) + 'm' + Math.round((ms % 60000) / 1000) + 's');
  if (!jobs.length) {
    if (JSON_MODE) return EXIT.ok;
    console.log('还没有后台任务（' + jobsDir(HERE) + ' 里没有 meta）。');
    console.log('起一个：atwo fanout "<任务>" --bg');
    return EXIT.ok;
  }
  if (JSON_MODE) return EXIT.ok;
  console.log('后台任务（最新在前，共 ' + jobs.length + ' 条' + (jobs.length >= limit ? '，--limit ' + limit + ' 截断' : '') + '）：');
  for (const j of jobs) {
    const dur = fmtDur(j.startedAt && j.endedAt ? Date.parse(j.endedAt) - Date.parse(j.startedAt) : null);
    const state = j.running ? 'running' : j.ok ? 'ok     ' : 'FAILED ';
    const code = j.code == null ? '-' : String(j.code);
    console.log('  ' + j.jobId + '  ' + j.verb.padEnd(8) + ' ' + state + ' code ' + code.padStart(2) + '  ' + dur.padStart(7) + '  ' + localStamp(j.startedAt));
  }
  console.log('');
  console.log('看一个：atwo job <jobId>');
  return EXIT.ok;
}

/** 查一个后台任务：状态 / 退出码 / 用时 / 日志尾。 */
// 后台任务的结果查询：读完会标记已收，避免「跑完了没人看」。
async function cmdJob(args = [], R = RESULT) {
  const { val: tailRaw, rest } = takeOpt(args, '--tail');
  const id = String(rest.find((a) => !String(a).startsWith('-')) || '').trim();
  if (!id) {
    return die([
      '用法：atwo job <jobId> [--tail 20]',
      '',
      '  jobId 从 atwo jobs 拿（形如 20261118-030657-n6zd）。',
      '  只读 meta 与日志尾，不起进程、不改任何东西。',
    ].join(String.fromCharCode(10)), EXIT.usage);
  }
  const r = readJob(HERE, id, { tail: Number(tailRaw) || 20, markSeen: true });
  R.data = r;
  if (!r.found) {
    if (JSON_MODE) return EXIT.precondition;
    console.log('没有这个后台任务：' + id);
    console.log(r.reason === 'bad-id'
      ? '  id 格式不对（应为 20261118-030657-n6zd 这样：8 位日期-6 位时间-4 位随机）'
      : '  ' + jobsDir(HERE) + ' 里没有它的 meta —— 可能是别的目录起的，或者根本没起过。');
    console.log('看看有哪些：atwo jobs');
    return EXIT.precondition;
  }
  // 注意：任务自己失败**不算**这条命令失败 —— 读成功了就是读成功了。
  // 任务成败看 data.ok / data.code（这里也照打出来）。
  if (JSON_MODE) return EXIT.ok;
  const fmtDur = (ms) => (ms == null ? '-' : ms < 1000 ? ms + 'ms' : ms < 60000 ? (ms / 1000).toFixed(1) + 's' : Math.floor(ms / 60000) + 'm' + Math.round((ms % 60000) / 1000) + 's');
  console.log('任务：' + r.jobId + '（' + (r.verb || '?') + '）');
  console.log('状态：' + (r.state === 'running' ? '还在跑（meta 还没写 endedAt）' : r.state === 'done' ? '跑完了，成功' : '跑完了，失败'));
  let jobLogText = '';
  try {
    jobLogText = fs.readFileSync(r.logPath, 'utf8');
  } catch {
    // 日志读不到就当空的，定性按退出码走
  }
  const verdict = classifyFailure(r, jobLogText);
  console.log('定性：' + verdict.label + ' · ' + verdict.advice);
  if (r.seenBefore === false && r.seen === true) console.log('（这次看过，已标记为已收）');
  console.log('退出码：' + (r.code == null ? '还没出来' : r.code) + ' · 用时：' + fmtDur(r.durationMs));
  console.log('开始：' + localStamp(r.startedAt) + ' · 结束：' + (r.endedAt ? localStamp(r.endedAt) : '没结束'));
  if (r.error) console.log('错误：' + r.error);
  if (r.broken) console.log('注意：meta 存在但解析不出 JSON —— 可能是写到一半被打断的。');
  console.log('日志：' + r.logPath + '（' + r.logBytes + ' 字节' + (r.logClipped ? '，下面只取尾部' : '') + '）');
  if (r.tail.length) {
    console.log('--- 日志尾 ' + r.tail.length + ' 行 ---');
    for (const line of r.tail) console.log(line);
  } else {
    console.log('（日志还是空的）');
  }
  return EXIT.ok;
}
// 投递：把一句话变成 drain 认得的纸。它不派活 —— 派活的是计划任务，这里只负责「有人能往里放」。
function cmdOffer(args = [], R = RESULT) {
  const { val: laneRaw, rest: r1 } = takeOpt(args, '--lane');
  const { val: kindRaw, rest: r2 } = takeOpt(r1, '--kind');
  const { val: idRaw, rest: r3 } = takeOpt(r2, '--id');
  const report = r3.includes('--report');
  const task = r3.filter((a) => !a.startsWith('--')).join(' ').trim();
  const r = offerTask(HERE, { task, kind: kindRaw || 'patch', lane: laneRaw || null, report, id: idRaw || null });
  R.data = r;
  if (!r.ok) {
    return die([
      '✗ ' + r.reason,
      '',
      '用法：atwo offer "<一句话要改什么>" [--lane ollama] [--id 名字]',
      '      atwo offer "" --kind gate        （gate 不需要任务文本，就是把闸门跑一遍）',
    ].join(String.fromCharCode(10)), r.exit || EXIT.usage);
  }
  console.log(formatOffer(r));
  return EXIT.ok;
}

const cmdDrain = makeDrainVerb({ EXIT, RESULT, HERE, die });
const cmdTourney = makeTourneyVerb({ EXIT, RESULT, HERE, die });
const cmdEdit = makeEditVerb({ EXIT, RESULT, HERE, die });
const cmdStage = makeStageVerb({ EXIT, RESULT, HERE });
const cmdQueue = makeQueueVerb({ EXIT, RESULT, HERE, die });
const cmdCost = makeCostVerb({ EXIT, RESULT, HERE, die });
const cmdPool = makePoolVerb({ EXIT, RESULT, HERE, die });
const cmdReview = makeReviewVerb({ EXIT, RESULT, HERE, die, resolveAsk });
const cmdArmy = makeArmyVerb({ EXIT, RESULT, HERE, die, activeTask });
const cmdTriage = makeTriageVerb({ EXIT, RESULT, HERE, die });
const cmdBlind = makeBlindVerb({ EXIT, RESULT, HERE, die, resolveAsk });

const bareCall = !process.argv[2];
const verb = String(process.argv[2] || '__bare').toLowerCase();
const rest = process.argv.slice(3).filter((a) => a !== '--json');
/**
 * 看/清模型不可用名单（`atwo models`）。
 * 为什么把它做成动词：名单是我替你记的，但删必须你自己能把关 ——
 * 「这个模型今天不能用」是现实，不是永久判决，12 小时后自动过期，也可以立刻清。
 */
function cmdModels(args = []) {
  const a = args.filter((x) => x !== '--json');
  const json = a.length !== args.length;
  const wantClear = a[0] === 'clear' || a.includes('--clear');
  const rest = a.filter((x) => x !== 'clear' && x !== '--clear');
  return import('./lib/models.mjs').then((M) => {
    if (wantClear) M.clearBlock(rest[0] || '*', rest[1]);
    const rows = M.listBlocks();
    const lines2 = [];
    if (!rows.length) lines2.push('模型不可用名单是空的（没有通道被拉黑）。');
    else {
      lines2.push('模型不可用名单（' + rows.length + ' 条，12 小时后自动过期）：');
      for (const r of rows) {
        const age = Math.round((Date.now() - r.at) / 60000);
        lines2.push('  · ' + r.agent + '/' + r.model + ' —— ' + (r.reason || '（没写原因）') + '（' + age + ' 分钟前）');
      }
      lines2.push('  解除：atwo models clear [通道] [模型]   或   atwo models clear');
    }
    if (json) { RESULT.data = { models: rows }; return EXIT.ok; }
    for (const l of lines2) console.log(l);
    return EXIT.ok;
  });
}

const cmdBoard = makeBoardVerb({ cwd: HERE, EXIT });
const cmdRegress = makeRegressVerb({ cwd: HERE, EXIT });
// selfcheck：一条命令答「它现在能不能干活」。五项真读盘，只数测试文件不跑测试。
const cmdSelfcheck = (args = [], RESULT = { data: {} }) => {
  const s = collectSelfcheck(HERE);
  RESULT.data.selfcheck = {
    ok: s.ok,
    verbs: s.verbs.length,
    tests: s.tests,
    graph: { exists: s.graph.exists, stale: s.graph.stale, ageMs: s.graph.ageMs, reason: s.graph.reason },
    usable: s.usable,
    ledger: { ok: s.ledger.ok, entries: s.ledger.entries, lastTs: s.ledger.lastTs },
    budget: { ok: s.budget.ok, missing: !!s.budget.missing },
  };
  console.log(renderSelfcheck(s));
  return s.ok ? EXIT.ok : EXIT.precondition;
};
// selftest：通道自测 —— 配置好才能使用（2026-12-05 用户令）。
// 和 selfcheck 分工：selfcheck 答「这个仓库能不能干活」（动词/测试/账本/预算）；
// selftest 答「每条通道现在能不能被派活」（端口/页面/模式/输入框/凭据），不通过就带修法。
const cmdSelftest = async (args = [], RESULT = { data: {} }) => {
  const a = args || [];
  const opt = (n) => {
    const i = a.indexOf(n);
    if (i < 0) return null;
    const v = a[i + 1];
    return v && !String(v).startsWith('--') ? v : null;
  };
  const refresh = a.includes('--refresh');
  const only = opt('--lane') || opt('--only');
  const r = only
    ? { ok: true, results: [await selftestLane(only, { refresh: refresh || true })], ready: [], unready: [] }
    : await selftestAll(null, { refresh });
  if (only) {
    r.ok = r.results.every((x) => x.ok);
    r.ready = r.results.filter((x) => x.ok).map((x) => x.lane);
    r.unready = r.results.filter((x) => !x.ok);
  }
  RESULT.data = {
    selftest: {
      ok: r.ok,
      ready: r.ready,
      unready: r.unready.map((x) => ({ lane: x.lane, why: x.checks.filter((c) => !c.ok).map((c) => c.name + '：' + c.detail).join('；'), fix: x.fix })),
      results: r.results,
    },
  };
  console.log(formatSelftest(r));
  console.log('');
  console.log('  派活闸门：fanout 默认只派自测通过的通道；被摘掉的会打印原因与修法。');
  console.log('  真要试一条没配好的：加 --allow-unverified（自测不通过也照派）。');
  return r.ok ? EXIT.ok : EXIT.precondition;
};

const cmdTail = makeTailVerb({ cwd: HERE, EXIT });
const cmdStop = makeStopVerb({ cwd: HERE, EXIT });
const cmdSpot = makeSpotVerb({ cwd: HERE, EXIT, resolveAsk, laneIds, alert: sendAlert });

function cmdSnapshot() {
  const snap = lanesSnapshot({ cwd: HERE });
  console.log(renderLanes(snap));
  RESULT.data.snapshot = snap;
  return EXIT.ok;
}

// signin：每日签到领额度。
// 三个设计约束（都是被坑出来的）：
//   1) 先查后领 —— 已签就绝不重复发请求，接口不是我们的测试场。
//   2) 领完必须回查 —— 接口回 0 不等于账上有，见过说成功但没到账的。
//   3) BLOCKED 与 ALREADY 必须分开报 —— 前者是「签不了」，后者是「签过了」。
//      混成一个，就等于从客户端换版本那天起静默漏签，而日志永远正常。
// grant：MatwoYG L5 人层的最小形态 —— 人给的边界，机器执行。
const cmdGrant = (args = [], RESULT = { data: {} }) => {
  const opt = (name) => {
    const i = args.indexOf(name);
    if (i < 0) return null;
    const v = args[i + 1];
    return v && !v.startsWith('--') ? v : null;
  };
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) { if (!['--write', '--run', '--no-write', '--no-run'].includes(a)) i++; continue; }
    rest.push(a);
  }
  const sub = String(rest[0] || '');
  const lane = opt('--lane') || 'ollama';

  if (sub === 'check') {
    const ctx = {
      verb: opt('--verb') || 'fanout',
      lane,
      parts: opt('--parts') != null ? Number(opt('--parts')) : undefined,
      write: args.includes('--write'),
      run: args.includes('--run'),
      by: opt('--by') || 'ai',
    };
    if (opt('--est') != null) ctx.estimateUsd = Number(opt('--est'));
    const r = GRANTS.check(HERE, ctx);
    RESULT.data.grant = r;
    if (JSON_MODE) { process.stdout.write(JSON.stringify(r, null, 2) + String.fromCharCode(10)); return r.verdict === 'deny' ? EXIT.usage : EXIT.ok; }
    const mark = r.verdict === 'allow' ? '✓ 放行' : (r.verdict === 'ask' ? '? 要问人' : '✗ 不许');
    process.stdout.write(mark + ' · ' + r.reason + String.fromCharCode(10));
    if (!r.signed) process.stdout.write('  注意：还没有人签过授权书，现在用的是保守默认（' + r.path + '）' + String.fromCharCode(10));
    if (r.verdict === 'ask') process.stdout.write('  该问的：atwo ask "' + GRANTS.toAskInput(ctx, r).q + '" --options ' + GRANTS.toAskInput(ctx, r).options.join(',') + ' --fallback 不放开 --why "' + r.reason + '"' + String.fromCharCode(10));
    return EXIT.ok;
  }

  if (sub === 'set') {
    const patch = {};
    const num = (k) => (opt(k) != null ? Number(opt(k)) : undefined);
    if (num('--parts') != null) patch.partsMax = num('--parts');
    if (num('--usd') != null) patch.costUsdPerDay = num('--usd');
    if (args.includes('--write')) patch.allowWrite = true;
    if (args.includes('--no-write')) patch.allowWrite = false;
    if (args.includes('--run')) patch.allowRun = true;
    if (args.includes('--no-run')) patch.allowRun = false;
    const lanes = opt('--lanes');
    if (lanes) patch.lanes = String(lanes).split(',').map((x) => x.trim()).filter(Boolean);
    if (opt('--until')) patch.until = opt('--until');
    const r = GRANTS.set(HERE, opt('--lane') || '*', patch, { by: opt('--by') || '', owner: opt('--owner') });
    RESULT.data.grant = r;
    if (JSON_MODE) { process.stdout.write(JSON.stringify(r, null, 2) + String.fromCharCode(10)); return r.ok ? EXIT.ok : EXIT.usage; }
    process.stdout.write((r.ok ? '授权已更新 → version ' + r.version + '（' + r.path + '）' : r.reason) + String.fromCharCode(10));
    return r.ok ? EXIT.ok : EXIT.usage;
  }

  const rr = GRANTS.readGrants(HERE);
  const spent = GRANTS.spentToday(HERE);
  RESULT.data.grant = { signed: rr.signed, path: rr.path, spent: spent.usd, calls: spent.calls };
  if (JSON_MODE) { process.stdout.write(JSON.stringify({ ...RESULT.data.grant, grants: rr.grants || GRANTS.defaultGrants() }, null, 2) + String.fromCharCode(10)); return EXIT.ok; }
  process.stdout.write(GRANTS.formatGrants(rr.grants) + String.fromCharCode(10));
  process.stdout.write('今日已花 ' + spent.usd.toFixed(4) + ' USD / ' + spent.calls + ' 次调用' + String.fromCharCode(10));
  if (!rr.signed) process.stdout.write('（没有 authority/grants.json —— 用的是默认授权，谁都没签过）' + String.fromCharCode(10));
  return EXIT.ok;
};

// openq：待拍板队列（AI 侧入队，人侧出队）。人不在场时不阻塞，按 fallback 结。

const __openqRest = (args) => {
  const flags = ['--options', '--fallback', '--why', '--blocks', '--from', '--note', '--reason', '--ttl'];
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (flags.includes(a)) { i++; continue; }
    if (a.startsWith('--')) continue;
    out.push(a);
  }
  return out;
};

const cmdAsk = (args = [], RESULT = { data: {} }) => {
  const opt = (name) => {
    const i = args.indexOf(name);
    if (i < 0) return null;
    const v = args[i + 1];
    return v && !v.startsWith('--') ? v : null;
  };
  const rest = __openqRest(args);
  const q = String(rest[0] || '').trim();
  const options = String(opt('--options') || '').split(',').map((x) => x.trim()).filter(Boolean);
  let r;
  try {
    r = OPENQ.ask(HERE, { q, options, fallback: opt('--fallback'), why: opt('--why'), blocks: opt('--blocks'), from: opt('--from') });
  } catch (e) {
    RESULT.data.openq = { ok: false, reason: e.message };
    if (JSON_MODE) { process.stdout.write(JSON.stringify(RESULT.data.openq, null, 2) + String.fromCharCode(10)); return EXIT.usage; }
    process.stdout.write('不收这条问题：' + e.message + String.fromCharCode(10));
    return EXIT.usage;
  }
  RESULT.data.openq = r;
  if (JSON_MODE) { process.stdout.write(JSON.stringify(r, null, 2) + String.fromCharCode(10)); return EXIT.ok; }
  process.stdout.write('已排队 ' + r.id + '：' + q + String.fromCharCode(10));
  process.stdout.write('  默认（人不说话就按这个办）：' + opt('--fallback') + String.fromCharCode(10));
  process.stdout.write('  人侧入口：atwo inbox' + String.fromCharCode(10));
  return EXIT.ok;
};

const cmdInbox = (args = [], RESULT = { data: {} }) => {
  const opt = (name) => {
    const i = args.indexOf(name);
    if (i < 0) return null;
    const v = args[i + 1];
    return v && !v.startsWith('--') ? v : null;
  };
  const rest = __openqRest(args);
  const sub = String(rest[0] || '');
  const ttlRaw = opt('--ttl');
  const ttlDays = ttlRaw == null ? undefined : Number(ttlRaw);
  if (sub === 'answer') {
    const r = OPENQ.answer(HERE, String(rest[1] || ''), String(rest[2] || ''), { note: opt('--note') });
    RESULT.data.openq = r;
    if (JSON_MODE) { process.stdout.write(JSON.stringify(r, null, 2) + String.fromCharCode(10)); return r.ok ? EXIT.ok : EXIT.usage; }
    process.stdout.write((r.ok ? '已答 ' + r.id + ' → ' + r.choice : r.reason) + String.fromCharCode(10));
    return r.ok ? EXIT.ok : EXIT.usage;
  }
  if (sub === 'reopen') {
    const r = OPENQ.reopen(HERE, String(rest[1] || ''), { reason: opt(--why) || opt(--reason), by: opt(--by) || 'ai' });
    RESULT.data.openq = r;
    if (JSON_MODE) { process.stdout.write(JSON.stringify(r, null, 2) + String.fromCharCode(10)); return r.ok ? EXIT.ok : EXIT.usage; }
    process.stdout.write((r.ok ? '已撤回 ' + r.id + '（原来 ' + r.prevStatus + ' → ' + r.prev + '）—— 它重新回到待拍板' : r.reason) + String.fromCharCode(10));
    return r.ok ? EXIT.ok : EXIT.usage;
  }
  if (sub === 'drop') {
    const r = OPENQ.drop(HERE, String(rest[1] || ''), opt('--reason'));
    RESULT.data.openq = r;
    if (JSON_MODE) { process.stdout.write(JSON.stringify(r, null, 2) + String.fromCharCode(10)); return r.ok ? EXIT.ok : EXIT.usage; }
    process.stdout.write((r.ok ? '已丢弃 ' + r.id : r.reason) + String.fromCharCode(10));
    return r.ok ? EXIT.ok : EXIT.usage;
  }
  const r = OPENQ.inbox(HERE, { ttlDays: Number.isFinite(ttlDays) ? ttlDays : undefined });
  RESULT.data.openq = { openCount: r.openCount, settledNow: r.settledNow };
  if (JSON_MODE) {
    process.stdout.write(JSON.stringify({ openCount: r.openCount, settledNow: r.settledNow, qs: r.qs }, null, 2) + String.fromCharCode(10));
    return EXIT.ok;
  }
  process.stdout.write((args.includes('--all') ? r.all : r.text) + String.fromCharCode(10));
  return EXIT.ok;
};

const cmdSignin = async (args = [], RESULT = { data: {} }) => {
  const opt = (name) => {
    const i = args.indexOf(name);
    if (i < 0) return null;
    const v = args[i + 1];
    return v && !v.startsWith('--') ? v : null;
  };
  const only = opt('--only');
  const statusOnly = args.includes('--status');
  // --probe <通道>：对一个「签不了」的通道逐条试它的候选端点，只发 GET，不领不改状态。
  // 存在的意义：把 BLOCKED 变成可用的 recipe —— 猜端点不该靠人肉开 DevTools。
  const probeName = opt('--probe');
  if (probeName) {
    const { loadRecipes, probeRecipe } = await import('./signin/providers/generic.mjs');
    const doc = loadRecipes(HERE);
    const rec = doc.lanes.find((x) => x.name === probeName);
    if (!rec) {
      // 手写 provider（trae / workbuddy / qoder）不在 recipes.json 里，
      // 但它们每天都在跑 checkin —— 探针也得能点名探它们，否则「探不了」会被误读成「没有这条通道」。
      const { PROVIDERS } = await import('./signin/index.mjs');
      const hand = (PROVIDERS || []).map((p) => p && p.meta && p.meta.name).filter(Boolean);
      if (hand.includes(probeName)) {
        const mod = (PROVIDERS || []).find((p) => p && p.meta && p.meta.name === probeName);
        const out = await mod.checkin();
        if (JSON_MODE) RESULT.data.probe = out;
        process.stdout.write('探测 ' + (out.label || probeName) + '（手写 provider）\n  ' + (out.state || '?') + ' · ' + (out.report || '') + (out.next ? '\n  下一步：' + out.next : '') + '\n');
        return EXIT.ok;
      }
      console.log('不认识的通道：' + probeName + '（可探：' + [...doc.lanes.map((x) => x.name), ...hand].join(',') + '）');
      return EXIT.usage;
    }
    const out = await probeRecipe(rec);
    if (JSON_MODE) RESULT.data.probe = out;
    console.log('探测 ' + rec.label + '（' + (rec.baseUrl || '') + '）');
    console.log('  凭据：' + (out.token.via ? '有（' + out.token.via + '）' : '没有 —— ' + out.token.why));
    if (!out.rows.length) console.log('  表里没有 candidates，先往 signin/recipes.json 里加几条路径');
    for (const row of out.rows) console.log('  ' + String(row.status || 'ERR').padStart(3) + '  ' + row.path + '  ' + row.hint);
    return EXIT.ok;
  }
  // --accept-known：把「这次算坏的通道」人工接管为已知签不了（下次起退出码 6，不再每天报红）。
  // 必须显式给 —— 自动学习等于「第一次坏就闭嘴」，恰好丢掉最该看见的那一次。
  const acceptKnown = args.includes('--accept-known');
  // 每天最多问几次（2026-12-05 加的闸门）：默认 3。存在的原因很直白 ——
  // AtwoTick 每 5 分钟调一次 signin，实测一天问了 97 次，而签到是一天一次的幂等动作，
  // 第 4 次以后不会带来新信息，只会把日志变成噪声、把端点问烦。
  const maxPerDayRaw = opt('--max-per-day');
  const maxPerDay = maxPerDayRaw == null ? undefined : Number(maxPerDayRaw);
  const force = args.includes('--force');
  const r = await signinAll(HERE, { only, statusOnly, acceptKnown, maxPerDay, force });
  if (r.ok === false && !r.results) {
    console.log('签到：' + r.reason);
    RESULT.data.signin = { ok: false, reason: r.reason };
    return r.exit || EXIT.usage;
  }
  if (JSON_MODE) {
    RESULT.data.signin = {
      at: r.at,
      statusOnly: r.statusOnly,
      exit: r.exit,
      summary: r.summary,
      results: r.results.map((x) => ({
        provider: x.provider, label: x.label, state: x.state,
        points: x.points ?? null, credits: x.credits ?? null,
        report: x.report, next: x.next ?? null, ms: x.ms,
      })),
      ledger: r.ledger,
      skipped: r.skipped === true,
      reason: r.reason || null,
    };
  } else {
    process.stdout.write(formatSignin(r) + String.fromCharCode(10));
  }
  return r.exit;
};

// realbatch：把言行一致这台仪器接到真产物上（以前只量过 owta 沙盒）。
const cmdRealBatch = (args = [], RESULT = { data: {} }) => {
  const opt = (name) => {
    const i = args.indexOf(name);
    if (i < 0) return null;
    const v = args[i + 1];
    return v && !v.startsWith('--') ? v : null;
  };
  const rootOpt = opt('--root');
  let dir = args.find((a) => !a.startsWith('--') && a !== rootOpt);
  if (!dir) {
    // 默认挑「最新且真能核」的那一批：全零引用的批次量出来是「核不动 N」，
    // 看着像仪器坏了，其实是那一批没写任何可核的东西。最多试 6 批，都不行就用最新那批。
    const base = path.join(HERE, '.atw', 'fanout');
    let names = [];
    try { names = fs.readdirSync(base); } catch { names = []; }
    const cands = names.map((n) => {
      const full = path.join(base, n);
      let has = false;
      try { has = fs.readdirSync(full).some((x) => x.startsWith('child-') && x.endsWith('.md')); } catch { has = false; }
      let mt = 0;
      try { mt = fs.statSync(full).mtimeMs; } catch { mt = 0; }
      return { full, has, mt };
    }).filter((x) => x.has).sort((a, b) => b.mt - a.mt);
    if (!cands.length) { RESULT.error = '找不到任何带 child-N.md 的批次：' + base; return EXIT.precondition; }
    dir = cands[0].full;
    for (const c of cands.slice(0, 20)) {
      const probe = auditBatch(c.full, { root: rootOpt || HERE });
      if (probe.ok && probe.parts.some((p) => p.ok && p.refs > 0)) { dir = c.full; break; }
    }
  }
  const r = auditBatch(dir, { root: rootOpt || HERE });
  RESULT.data.realbatch = r;
  if (!r.ok) { RESULT.error = r.reason; process.stdout.write(formatRealBatch(r) + String.fromCharCode(10)); return EXIT.precondition; }
  if (!JSON_MODE) process.stdout.write(formatRealBatch(r) + String.fromCharCode(10));
  return EXIT.ok;
};

// dispatch：中间适配层 —— 只算配比，不执行配比。
// 依据只吃 external/measured 的观测；self 自报的一律不进权重。
// 今天的外部真值是 0，所以它会自己报降级 —— 那不是故障，那是当前真实状态。
// 红点回头。缺省只诊断 + 出任务书：一个会自己改文件的环，缺省就该是关着的。
const cmdRedloop = async (args = [], RESULT = { data: {} }) => {
  const opt = (name) => {
    const i = args.indexOf(name);
    if (i < 0) return null;
    const v = args[i + 1];
    return v && !v.startsWith('--') ? v : null;
  };
  const rounds = Number(opt('--rounds')) || undefined;
  const apply = args.includes('--apply');
  const skipTests = !args.includes('--with-tests');
  const files = opt('--files') ? String(opt('--files')).split(',').map((x) => x.trim()).filter(Boolean) : undefined;
  const dispatch = apply ? ((task) => { const r = run('node', ['atwo.mjs', 'patch', task], HERE, 900000); return { ok: r.code === 0, ms: null, note: (r.out || '').slice(-400) }; }) : null;
  const r = RED_LOOP({ cwd: HERE, rounds, skipTests, files, dispatch });
  RESULT.data.redloop = r;
  if (!JSON_MODE) process.stdout.write(RED_FORMAT(r) + String.fromCharCode(10));
  return r.green ? EXIT.ok : EXIT.accept;
};
const cmdDispatch = async (args = [], RESULT = { data: {} }) => {
  const opt = (name) => {
    const i = args.indexOf(name);
    if (i < 0) return null;
    const v = args[i + 1];
    return v && !v.startsWith('--') ? v : null;
  };
  // 索引：把「跑过的产物」编成台账 —— 三档 + 稳定 ID。不评价好坏，只放进档里。
  // 这是适配层唯一能独自完成的事：只有它同时知道两个引擎的产物形状。
  if (args.includes('--index')) {
    const roots = String(opt('--index') || '.atw/fanout').split(',').map((s) => s.trim()).filter(Boolean);
    const idx = artifactIndexOf(roots, { base: HERE });
    RESULT.data.index = idx;
    if (!JSON_MODE) process.stdout.write(artifactFormatIndex(idx) + String.fromCharCode(10));
    const outFile = opt('--index-out');
    if (outFile) {
      const w = artifactWriteIndex(outFile, idx);
      if (!JSON_MODE) process.stdout.write('  已落盘：' + w.file + '（' + w.lines + ' 行）' + String.fromCharCode(10));
    }
    // 查询层：--index-query 把扁平行折成三张表。不引入 duckdb，只给「它能读的形状」。
    if (args.includes('--index-query')) {
      const qrows = queryToRows(idx);
      const tables = queryTables(qrows);
      RESULT.data.indexQuery = tables;
      if (!JSON_MODE) {
        process.stdout.write(queryFormat(tables) + String.fromCharCode(10));
        if (outFile) process.stdout.write('  ' + querySqlHint(outFile) + String.fromCharCode(10));
      }
    }
    return EXIT.ok;
  }
  // 选择与整合：给了候选集就只跑择优（输入是已结算的扇区读数，不再去盘上采观测）。
  // 议事：多 agent 独立提「跨工具配对」，只产出配对，不改配比 —— 采纳的对要交回 dispatch 重算才会进权重。
  if (args.includes('--council')) {
    const parts = Number(opt('--parts') || 3);
    const cand = { owtaRoot: opt('--owta-root') || process.env.OWTA_ROOT || '', parts, lane: opt('--lane') || 'ollama', limit: Number(opt('--limit') || 6), worlds: Number(opt('--worlds') || 4) };
    let r = null;
    try { r = await COUNCIL.run(process.cwd(), cand); }
    catch (e) { RESULT.error = '议事失败：' + (e && e.message); return EXIT.internal; }
    RESULT.data.council = r;
    if (!JSON_MODE) process.stdout.write(COUNCIL.formatCouncil(r) + String.fromCharCode(10));
    if (r && r.ok === false) { RESULT.error = r.reason; return EXIT.precondition; }
    return EXIT.ok;
    return;
  }
  // 采集：给了 spec 就先跑判官量一遍，落成候选集再走择优 —— 手写候选集到此为止。
  // 顺序不能反：先采后判。判官自检（ref/stub）也从 spec 里带过来，缺了就没有否决权。
  // 产物读取端：把一份已有产物收成统一形状（不判对错），或把两份并排（不合成总分）。
  // 为什么不用分号分隔两目录：Git Bash 会把含 D:/ 的整串当路径重写 —— 命令行不该有自己的语法。
  const ingestDir = opt('--ingest');
  if (ingestDir) {
    const forced = opt('--engine');
    const ad = adapterEngines().get(forced || adapterSniff(ingestDir));
    if (!ad) { RESULT.error = '认不出这是谁的产物（结构不像 atwo 批次也不像 owta 世界）：' + ingestDir; process.stdout.write(RESULT.error + String.fromCharCode(10)); return EXIT.precondition; }
    const r = ad.ingest(ingestDir);
    RESULT.data.ingest = r;
    // 叛逆之剑：读进来之后立刻问一句「你凭什么这么说」。没证据就当场说，不等下游发现。
    const c = adapterChallengeAll([r]);
    RESULT.data.challenge = c;
    if (!JSON_MODE) {
      process.stdout.write('产物 · ' + r.engine + ' @ ' + r.where + String.fromCharCode(10));
      process.stdout.write('  ' + (r.ok ? '成形' : '不齐') + ' · ' + r.n + ' 个单元 · 裁定' + (r.judged ? '有' : '无') + String.fromCharCode(10));
      process.stdout.write('  可复现：' + (r.reproducible ? (r.reproducible.ok ? r.reproducible.how : '不能 —— ' + r.reproducible.how) : '未知') + String.fromCharCode(10));
      if (r.cost) process.stdout.write('  代价：' + r.cost.currency + ' ' + (r.cost.amount == null ? (r.cost.note || '未结算') : r.cost.amount) + String.fromCharCode(10));
      if (r.distribution) process.stdout.write('  分布：' + JSON.stringify(r.distribution.byAction || {}) + String.fromCharCode(10));
      if (r.gaps && r.gaps.length) { process.stdout.write(String.fromCharCode(10)); process.stdout.write('缺口：' + String.fromCharCode(10)); for (const g of r.gaps) process.stdout.write('  · ' + g + String.fromCharCode(10)); }
      process.stdout.write(String.fromCharCode(10));
      process.stdout.write(adapterFormatChallenge(c) + String.fromCharCode(10));
    }
    if (c.refused) return EXIT.accept;
    return r.ok ? EXIT.ok : EXIT.accept;
  }
  // 向上游提交：把「收进来 + 质问」的结果写成一张回执（收下 / 收下有保留 / 退回）。
  // 有回执才叫提交 —— 没有回执的交付只是把东西扔出去，上游没法说『为什么不收』。
  const submitDir = opt('--submit');
  if (submitDir) {
    const rc = adapterSubmit(submitDir);
    RESULT.data.receipt = rc;
    if (!JSON_MODE) process.stdout.write(adapterFormatReceipt(rc) + String.fromCharCode(10));
    return rc.verdict === 'accepted' ? EXIT.ok : EXIT.accept;
  }
  const viewSpec = opt('--view');
  if (viewSpec) {
    const dirs = [viewSpec, opt('--view2')].filter(Boolean).flatMap((x) => String(x).split(',').map((y) => y.trim())).filter(Boolean);
    const got = [];
    for (const d of dirs) {
      const ad = adapterEngines().get(adapterSniff(d));
      if (!ad) { RESULT.error = '跳过认不出的目录：' + d; continue; }
      got.push(ad.ingest(d));
    }
    if (!got.length) { process.stdout.write((RESULT.error || '没有一个目录认得出来') + String.fromCharCode(10)); return EXIT.precondition; }
    const v = adapterUnify(got);
    RESULT.data.view = v;
    if (!JSON_MODE) process.stdout.write(adapterFormatView(v) + String.fromCharCode(10));
    // 叛逆之剑 + 出口：--challenge 只质问；--emit 把「选中哪一份 + 它凭什么 + 还缺什么」落成下游能吃的 json。
    const wantChallenge = args.includes('--challenge');
    const emitPath = opt('--emit');
    if (wantChallenge || emitPath) {
      const c = adapterChallengeAll(got);
      RESULT.data.challenge = c;
      if (emitPath) {
        const h = adapterEmit(got);
        try {
          fs.mkdirSync(path.dirname(path.resolve(emitPath)), { recursive: true });
          fs.writeFileSync(path.resolve(emitPath), JSON.stringify(h, null, 2) + String.fromCharCode(10));
          RESULT.data.handoff = h;
          if (!JSON_MODE) process.stdout.write(adapterFormatHandoff(h) + String.fromCharCode(10));
        } catch (e) {
          RESULT.error = '出口写不了：' + (e && e.message);
          process.stdout.write(RESULT.error + String.fromCharCode(10));
          return EXIT.internal;
        }
      }
      if (wantChallenge && !JSON_MODE) process.stdout.write(adapterFormatChallenge(c) + String.fromCharCode(10));
      if (c.refused) return EXIT.accept;
      return got.every((r) => r.ok) ? EXIT.ok : EXIT.accept;
    }
    return got.every((r) => r.ok) ? EXIT.ok : EXIT.accept;
  }
  const specFile = opt('--measure');
  if (specFile) {
    let measured = null;
    try {
      measured = MEASURE.measureCandidates(JSON.parse(fs.readFileSync(specFile, 'utf8')));
    } catch (e) {
      RESULT.error = '测量失败：' + (e && e.message);
      process.stdout.write(RESULT.error + String.fromCharCode(10));
      return EXIT.precondition;
    }
    const out = opt('--out') || path.join(HERE, 'dispatch', 'candidates-auto-' + (measured.task || 'task') + '.json');
    try {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, JSON.stringify(measured, null, 2) + String.fromCharCode(10));
    } catch (e) {
      RESULT.error = '候选集写不下去：' + (e && e.message);
      return EXIT.precondition;
    }
    RESULT.data.measure = { out, task: measured.task, candidates: measured.candidates.length };
    if (!JSON_MODE) process.stdout.write(MEASURE.formatMeasure(measured) + String.fromCharCode(10));
    let p;
    try {
      p = pickRun({ file: out, judgeSelfcheck: measured.judgeSelfcheck || undefined, compose: !args.includes('--no-compose') });
    } catch (e) {
      RESULT.error = '择优算不了：' + (e && e.message);
      process.stdout.write(RESULT.error + String.fromCharCode(10));
      return EXIT.precondition;
    }
    RESULT.data.pick = p;
    if (!JSON_MODE) {
      process.stdout.write(formatPick(p) + String.fromCharCode(10));
      for (const c of p.compose || []) process.stdout.write('  ⟲ 整合：' + (c.accepted ? c.mode + ' · ' + c.reason : '拒绝 · ' + c.reason) + String.fromCharCode(10));
    }
    // 真值账：只有「真过了外部真值、且不是参考实现自己」的那条才落账。
    // 不落账不等于失败 —— 择优本身已经给了结论，账本只负责把收益记成可加的数。
    try {
      const rec = VERIFIED.recordFromPick(p, { task: measured.task });
      RESULT.data.verified = rec || null;
      if (!JSON_MODE) {
        process.stdout.write((rec
          ? '  ⊕ 记一条真值改动：' + rec.task + ' · ' + rec.who + ' · ' + rec.cases + ' 条断言'
          : '  · 不记真值账（赢家没满分，或赢的是参考实现自己）') + String.fromCharCode(10));
        process.stdout.write(VERIFIED.formatVerified(VERIFIED.summarizeVerified()) + String.fromCharCode(10));
      }
    } catch (e) {
      // 记账失败不该把一次成功的测量判成失败 —— 但要留痕。
      RESULT.data.verifiedError = String(e && e.message);
      if (!JSON_MODE) process.stdout.write('  ! 真值账没记成：' + RESULT.data.verifiedError + String.fromCharCode(10));
    }
    return EXIT.ok;
  }
  const candFile = opt('--candidates');
  if (candFile) {
    let p;
    try {
      p = pickRun({ file: candFile, judgeSelfcheck: opt('--judge-selfcheck') ? JSON.parse(opt('--judge-selfcheck')) : undefined, pin: opt('--pin') || '', compose: !args.includes('--no-compose') });
    } catch (e) {
      RESULT.error = '择优算不了：' + (e && e.message);
      process.stdout.write(RESULT.error + String.fromCharCode(10));
      return EXIT.precondition;
    }
    RESULT.data.pick = p;
    if (!JSON_MODE) {
      process.stdout.write(formatPick(p) + String.fromCharCode(10));
      for (const c of p.compose || []) process.stdout.write('  ⟲ 整合：' + (c.accepted ? c.mode + ' · ' + c.reason : '拒绝 · ' + c.reason) + String.fromCharCode(10));
    }
    return EXIT.ok;
  }
  let r;
  try {
    r = runDispatch(HERE, { judge: VMJUDGE.judge, cut: VMJUDGE.CUT, owtaRoot: opt('--owta-root') });
  } catch (e) {
    RESULT.error = '配比算不了：' + (e && e.message);
    process.stdout.write(RESULT.error + String.fromCharCode(10));
    return EXIT.precondition;
  }
  RESULT.data.dispatch = r;
  if (!JSON_MODE) {
    process.stdout.write(formatDispatch(r.allocate) + String.fromCharCode(10));
    for (const g of r.gathered.gaps) process.stdout.write('  ! ' + g + String.fromCharCode(10));
  }
  // 依据不足不是错误：它是一份诚实的降级结论。退出 0，但 JSON 里 degraded 非空。
  return EXIT.ok;
};

const cmdTruth = makeTruthVerb({ EXIT, HERE, truth: TRUTH, get jsonMode() { return JSON_MODE; } });

/**
 * audit —— 零通道入口（2026-12-03）。
 *
 * 整个仓库里唯一一条**不需要任何 AI 通道**的命令：没有 key、没有客户端、没有 ollama 也能跑。
 * 它只回答机械问题：这段输出里引用的那些「文件:行」，文件在不在、行号超没超。
 * 不回答语义问题（这段话讲得对不对）—— 那需要通道，这里不假装有。
 *
 *   atwo audit "lib/lanes.mjs:32 这处判据不够严"
 *   atwo audit --file answer.md --dir /path/to/repo
 *   cat answer.md | atwo audit
 *
 * 退出码：0 全落地 / 4 有编造的引用 / 3 判不了（没引用，或只给了文件名）。
 */
async function cmdAudit(args = [], R = RESULT) {
  const NL = String.fromCharCode(10);
  const a = args || [];
  const take = (name) => {
    const i = a.indexOf(name);
    if (i < 0) return null;
    const v = a[i + 1];
    return v == null || String(v).startsWith('--') ? null : String(v);
  };
  const dir = path.resolve(take('--dir') || process.cwd());
  const file = take('--file');
  const skipIdx = new Set();
  for (const f of ['--dir', '--file']) {
    const i = a.indexOf(f);
    if (i >= 0) { skipIdx.add(i); skipIdx.add(i + 1); }
  }
  let text = a.filter((x, i) => !skipIdx.has(i) && !String(x).startsWith('--')).join(' ').trim();
  if (file) {
    const abs = path.resolve(dir, file);
    if (!fs.existsSync(abs)) {
      console.log('读不到 ' + abs);
      return EXIT.precondition;
    }
    text = fs.readFileSync(abs, 'utf8');
  }
  if (!text && !process.stdin.isTTY) {
    try { text = fs.readFileSync(0, 'utf8'); } catch { /* 管道空，按没给处理 */ }
  }
  if (!String(text).trim()) {
    console.log('没给要审的文本。三种给法：');
    console.log('  atwo audit "lib/lanes.mjs:32 这处判据不够严"');
    console.log('  atwo audit --file answer.md');
    console.log('  cat answer.md | atwo audit');
    return EXIT.usage;
  }
  const r = PUB.auditText({ text, cwd: dir });
  R.data = { audit: r };
  const code = r.grade === PUB.GRADE.pass ? EXIT.ok : r.grade === PUB.GRADE.fail ? EXIT.accept : EXIT.precondition;
  if (JSON_MODE) { process.stdout.write(JSON.stringify(r, null, 2) + NL); return code; }
  console.log(PUB.formatAudit(r));
  return code;
}

/**
 * merge —— 合并层（刀二，2026-12-03）。
 * 为什么单独一个动词：并行派活早就会了，缺的是「几份改动怎么变成一件成品」。
 * 这一段不调模型，只做两件可复算的事：说清哪几份能合、哪几份必须人来挑。
 */
async function cmdMerge(args = [], R = RESULT) {
  const NL = String.fromCharCode(10);
  const a = args || [];
  const paths = a.filter((x) => !String(x).startsWith('--'));
  const allowDisjoint = a.includes('--disjoint');
  const doWrite = a.includes('--write');
  const doCheck = a.includes('--check');
  if (paths.length < 1) {
    console.log('没给要合的补丁。用法：');
    console.log('  atwo merge .atw/patches/a.patch .atw/patches/b.patch');
    console.log('  atwo merge a.patch b.patch --disjoint --check');
    console.log('  atwo merge a.patch b.patch --write');
    return EXIT.usage;
  }
  const parts = [];
  for (const p of paths) {
    const abs = path.resolve(process.cwd(), p);
    if (!fs.existsSync(abs)) { console.log('读不到 ' + abs); return EXIT.precondition; }
    parts.push({ id: path.basename(p, '.patch'), text: fs.readFileSync(abs, 'utf8'), path: p });
  }
  const plan = MERGE.planMerge(parts, { allowDisjoint });
  let written = null;
  if (doWrite) {
    const dir = path.resolve(process.cwd(), '.atw/merges');
    fs.mkdirSync(dir, { recursive: true });
    const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const out = path.join(dir, ts + '.patch');
    fs.writeFileSync(out, plan.merged.text + (plan.merged.text ? NL : ''));
    written = path.relative(process.cwd(), out);
  }
  let check = null;
  if (doCheck) {
    const target = written ? path.resolve(process.cwd(), written) : null;
    if (!target) { check = { ok: false, why: '--check 要先 --write（不落盘就没什么可验的）' }; }
    else {
      const r = spawnSync('git', ['apply', '--check', target], { cwd: process.cwd(), encoding: 'utf8' });
      check = { ok: r.status === 0, why: (r.status === 0 ? '' : String(r.stderr || r.stdout || '').trim()) || null };
    }
  }
  const brief = {
    ok: plan.ok,
    parts: plan.parts,
    files: plan.files.map((x) => ({ path: x.path, ids: x.ids, mergeable: x.mergeable, identical: x.identical, note: x.note || null })),
    conflicts: plan.conflicts,
    skipped: plan.skipped,
    written,
    check,
  };
  R.data = { merge: brief };
  if (JSON_MODE) {
    process.stdout.write(JSON.stringify(brief, null, 2) + NL);
    return plan.ok ? (check && !check.ok ? EXIT.accept : EXIT.ok) : EXIT.accept;
  }
  console.log(MERGE.renderMerge(plan));
  if (written) console.log(NL + '存到 ' + written);
  if (check) console.log(check.ok ? '✓ git apply --check 通过' : '✗ git apply --check 没过：' + check.why);
  return plan.ok ? (check && !check.ok ? EXIT.accept : EXIT.ok) : EXIT.accept;
}
// ─────────────────── atwo tree：一层判据强度递减，整棵树只下一次父审 ───────────────────
//
// 它解决的是「加深一层就要再开一次父审」这件事：子层不需要语义判断，只需要回答
// 「你引的那一行真的存在、真的写着那句话吗」—— 本地 3ms 算完。于是父审只在树顶下一次。
//
// 2026-12-07 修正：第一版把 depth 当乘数，27 个叶子提示词一模一样（那只是同一句话问 27 遍）。
// 现在切分按行机械做：互不重叠、合起来是完整输入；没有可分片的输入就折叠成 1 层并说明原因。
async function cmdTree(args = [], R = RESULT) {
  const a = args.slice();
  const take = (name) => { const i = a.indexOf(name); if (i < 0) return null; const v = a[i + 1]; a.splice(i, 2); return v; };
  const depth = Math.max(1, Number(take('--depth') || 3));
  const parts = Math.max(1, Number(take('--parts') || 3));
  const linesPerSlice = Math.max(0, Number(take('--lines-per-slice') || 0));
  const lane = take('--lane') || 'deepseek';
  const reviewLane = take('--review-lane') || lane;
  const files = [];
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] === '--split-file' && a[i + 1]) { files.push(a[i + 1]); a.splice(i, 2); i -= 2; }
  }
  const inline = take('--inline-files');
  if (inline) for (const f of String(inline).split(',')) if (f.trim()) files.push(f.trim());
  const task = a.filter((x) => !String(x).startsWith('--')).join(' ').trim();
  if (!task) {
    console.log('用法：atwo tree "任务" [--depth 3] [--parts 3] [--lane deepseek] [--review-lane deepseek] [--split-file lib/x.mjs]');
    console.log('  树只有在「能切成互不重叠的片」时才成立；没有 --split-file / --inline-files 会自动折叠成 1 层并说明原因。');
    return EXIT.usage;
  }
  const sources = [];
  for (const rel of files) {
    const p = path.isAbsolute(rel) ? rel : path.join(HERE, rel);
    if (!fs.existsSync(p)) { console.log('找不到要切分的文件：' + rel); return EXIT.usage; }
    sources.push({ file: rel, text: fs.readFileSync(p, 'utf8') });
  }
  const plan = planTreeSplit({ task, depthMax: depth, parts, linesPerSlice, sources });
  const run = await TREE.runTree(HERE, { task, plan, lane, reviewLane, askWrite: resolveAsk(lane), askReview: resolveAsk(reviewLane) });
  const batchId = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const dir = path.join(HERE, '.atw', 'fanout', batchId);
  TREE.writeTreeDir(dir, run, { task });
  const m = run.metrics;
  R.data = { tree: m, dir: path.relative(HERE, dir) };
  if (JSON_MODE) { process.stdout.write(JSON.stringify(R.data.tree, null, 2) + String.fromCharCode(10)); return m.mechanical.rows && m.conflict.majority !== 'NOFOLD' ? EXIT.ok : EXIT.accept; }
  console.log(TREE.formatTree(run));
  console.log('产物        ' + path.relative(HERE, dir));
  // 一条可核行都没有 = 机械层直接判死，别假装过了
  if (!m.mechanical.rows) { console.log('✗ 没有一个叶子给出可核对位置：机械层判红，不进语义审'); return EXIT.accept; }
  return m.conflict.majority === 'NOFOLD' ? EXIT.accept : EXIT.ok;
}

/**
 * external —— 外部真值导线（A4 / J1 P0，2026-11-29 用户拍板接本仓库测试套件）。
 * 为什么单独一个动词：它是整套体系里唯一「结论不由我们自己下」的入口。
 * 每天只收 N 次提交（默认 2）—— 稀缺不是为了省钱，是为了验「想交东西的人真的存在」。
 */
// 2026-12-07 哈希链：给一次派活的产物盖章 / 校验。
// 它不改判定、不改流程 —— 只让「这份结论文档」事后改不动，且外人不用信我就能验。
// manifest：给 AI 读的那一份（不是给人读的 README）。人要看，看 --json 里的结构。
/**
 * atwo lock —— 看/拆 .atw 目录锁。
 *
 * 为什么需要一条人用的命令：锁挡住的第二个 agent 会打一行「另一个会话正在写 .atw」，
 * 但人得先看见「谁拿着」。没有这条命令，那句提示就是一句「你去猜吧」。
 */
async function cmdLock(args = [], R = RESULT) {
  const a = args || [];
  const sub = String(a.find((x) => !String(x).startsWith('-')) || 'status');
  const cwd = process.cwd();
  if (sub === 'status' || sub === 'show') {
    const s = DIRLOCK.status(cwd);
    R.data = { lock: s };
    if (JSON_MODE) return EXIT.ok;
    console.log(DIRLOCK.formatStatus(s));
    if (s.held && s.stale) console.log('  （过期锁会被下一个来的人自动清掉，不用手拆）');
    return EXIT.ok;
  }
  if (sub === 'break' || sub === 'release') {
    const r = DIRLOCK.breakLock(cwd, { force: a.includes('--force') });
    R.data = { lock: DIRLOCK.status(cwd), broke: r.broke === true, why: r.why || null };
    if (JSON_MODE) {
      if (!r.ok) { R.error = r.why || '拆不掉'; return EXIT.precondition; }
      return EXIT.ok;
    }
    if (!r.ok) { console.log('✗ ' + r.why); return EXIT.precondition; }
    console.log(r.broke ? '已拆（原来拿锁的是 ' + String((r.holder && r.holder.who) || '?') + '）' : '本来就没有锁，不用拆');
    return EXIT.ok;
  }
  if (sub === 'acquire') {
    const got = DIRLOCK.acquire(cwd, { who: a.includes('--who') ? String(a[a.indexOf('--who') + 1]) : 'atwo lock acquire', why: '手动拿锁', waitMs: 0 });
    R.data = { lock: DIRLOCK.status(cwd), ok: got.ok };
    if (!got.ok) { if (!JSON_MODE) console.log(DIRLOCK.busyText(got.holder, got.why)); R.error = '被占着'; return EXIT.precondition; }
    if (!JSON_MODE) console.log('拿到了（进程退出就该放了 —— 手动拿锁只适合长驻脚本；人用请用 break 救场）');
    return EXIT.ok;
  }
  console.log('用法：atwo lock [status|break --force]');
  return EXIT.usage;
}

async function cmdManifest(args = [], R = RESULT) {
  const m = buildManifest();
  R.data = { manifest: m };
  if (JSON_MODE) return EXIT.ok;
  console.log(formatManifest(m));
  console.log('');
  console.log('（这一份是给 AI 读的：每个动词收什么、会不会写盘、会不会阻塞、幂等不幂等、失败了下一步干什么。全量：atwo manifest --json）');
  return EXIT.ok;
}

async function cmdChain(args = [], R = RESULT) {
  const a = args.slice();
  const line = a.indexOf('--seal');
  if (line >= 0) a.splice(line, 1);
  const fl = a.indexOf('--force');
  if (fl >= 0) a.splice(fl, 1);
  const doSeal = line >= 0;
  const force = fl >= 0;
  const dir = a[0];
  if (!dir) {
    console.log('用法：atwo chain <批次目录> [--seal] [--force]');
    console.log('  --seal   给这个批次的产物盖章（已盖过且完好就不动；链断了要 --force 重盖）');
    console.log('  不给开关: 只校验，退出码 0 过 / 4 链断了 / 5 从没盖过章');
    return EXIT.usage;
  }
  const abs = path.isAbsolute(dir) ? dir : path.join(HERE, dir);
  if (!fs.existsSync(abs)) { console.log('没有这个目录：' + dir); return EXIT.precondition; }
  if (doSeal) {
    const s = sealChain(abs, { force });
    console.log(s.already
      ? '[chain] 已经盖过章，未改动 · 头 ' + String(s.head).slice(0, 12) + '…'
      : '[chain] 盖章 · ' + s.entries + ' 个产物 · 头 ' + String(s.head).slice(0, 12) + '…');
  }
  const v = verifyChain(abs);
  console.log(formatChain(v));
  R.data = Object.assign(R.data || {}, { chain: v });
  return v.ok ? EXIT.ok : (v.sealed ? EXIT.accept : EXIT.channel);
}
async function cmdExternal(args = [], R = RESULT) {
  const subs = ['run', 'show', 'list', 'ls'];
  const sub = (args.find((a) => subs.includes(String(a).toLowerCase())) || 'show').toLowerCase();
  if (sub === 'run') {
    const r = EXT.runExternal(process.cwd(), {});
    R.data = { external: r };
    if (JSON_MODE) { process.stdout.write(JSON.stringify(r, null, 2) + String.fromCharCode(10)); return r.ok ? EXIT.ok : EXIT.accept; }
    console.log(EXT.formatRun(r));
    return r.judgeable ? (r.ok ? EXIT.ok : EXIT.accept) : EXIT.accept;
  }
  if (sub === 'list' || sub === 'ls') {
    const led = EXT.readLedger(process.cwd());
    const rows = led.rows.slice(-10);
    R.data = { external: { sub: 'list', rows, path: led.path, bad: led.bad } };
    if (JSON_MODE) { process.stdout.write(JSON.stringify(R.data.external, null, 2) + String.fromCharCode(10)); return EXIT.ok; }
    if (!rows.length) { console.log('还没有提交记录。第一次：atwo external run（每天 ' + EXT.perDay(process.cwd()) + ' 次配额）'); return EXIT.ok; }
    for (const r of rows) console.log(r.day + '  ' + r.verdict + '  ' + r.pass + '过/' + r.fail + '红  ' + r.ms + 'ms  ' + r.at);
    return EXIT.ok;
  }
  const s = EXT.formatShow(process.cwd());
  R.data = { external: { sub: 'show', quota: s.quota, days: s.days, fullDays: s.full, usedDays: s.anyUse, perDay: s.perDay, ledger: s.ledger, bad: s.bad } };
  if (JSON_MODE) { process.stdout.write(JSON.stringify(R.data.external, null, 2) + String.fromCharCode(10)); return EXIT.ok; }
  console.log(s.text);
  return EXIT.ok;
}

/**
 * proof —— 交付真跑证据（2026-11-30 加）。
 * 回答一个问题：这句「已修好」，机器上有没有一次真的运行作证。
 *   atwo proof "<做了什么>" --cmd "<命令>"    真跑一遍并记账（最常见）
 *   atwo proof "<做了什么>" --code 0        手工登记（已经跑过、只是补记）
 *   atwo proof --show                       看最近记了什么
 * gate 的 delivery-proof 步读这本账；--require-proof 时缺记录算失败。
 */
async function cmdProof(args = [], R = RESULT) {
  const a = args || [];
  const FLAGS = new Set(['--cmd', '--timeout', '--files', '--code', '--note', '--n', '--by']);
  const take = (name) => {
    const i = a.indexOf(name);
    if (i < 0) return null;
    const v = a[i + 1];
    return v == null || FLAGS.has(String(v)) ? null : String(v);
  };
  const pos = [];
  for (let i = 0; i < a.length; i += 1) {
    if (FLAGS.has(String(a[i]))) { i += 1; continue; }
    if (!String(a[i]).startsWith('--')) pos.push(String(a[i]));
  }
  const cwd = process.cwd();
  if (a.includes('--show') || a.includes('--list') || (!pos.length && !take('--cmd') && !take('--code'))) {
    const n = Number(take('--n')) || 20;
    const rows = PROOF.readProofs(cwd, { n });
    const v = PROOF.proofVerdict(cwd);
    R.data = { proofs: { n: rows.length, rows, verdict: v, path: PROOF.PROOF_REL } };
    if (JSON_MODE) { process.stdout.write(JSON.stringify(R.data.proofs, null, 2) + String.fromCharCode(10)); return EXIT.ok; }
    console.log('真跑账本 ' + PROOF.PROOF_REL + ' · ' + rows.length + ' 条');
    console.log(PROOF.formatProofs(rows));
    console.log('');
    console.log((v.ok ? '✓ ' : '✗ ') + v.why);
    return v.required && !v.ok ? EXIT.accept : EXIT.ok;
  }
  const what = pos.join(' ').trim() || take('--note') || '(无描述)';
  const cmd = take('--cmd');
  const files = take('--files') ? take('--files').split(',').map((x) => x.trim()).filter(Boolean) : null;
  if (cmd) {
    const timeoutMs = Number(take('--timeout')) || 120000;
    const r = await PROOF.runProof(cwd, { what, cmd, timeoutMs, files });
    R.data = { proof: r };
    if (JSON_MODE) { process.stdout.write(JSON.stringify(r, null, 2) + String.fromCharCode(10)); return r.ok ? EXIT.ok : EXIT.accept; }
    console.log((r.ok ? '✓ ' : '✗ ') + what + ' · exit ' + (r.code == null ? '超时' : r.code) + ' · ' + r.ms + 'ms');
    if (r.outTail) console.log(String(r.outTail).trim().split(/\r?\n/).slice(-6).join(String.fromCharCode(10)));
    return r.ok ? EXIT.ok : EXIT.accept;
  }
  const code = take('--code');
  const row = PROOF.recordProof(cwd, {
    what, code: code == null ? 0 : Number(code),
    files, by: take('--by') || (process.env.ATWO_ACTOR || 'agent'),
  });
  R.data = { proof: row };
  if (JSON_MODE) { process.stdout.write(JSON.stringify(row, null, 2) + String.fromCharCode(10)); return EXIT.ok; }
  console.log('已记：' + what + (code != null ? ' · exit ' + code : '') + '（手工登记，没有命令输出）');
  return EXIT.ok;
}

const cmdBrief = (args = [], RESULT = { data: {} }) => {
  const b = BRIEF.run(HERE);
  RESULT.data.brief = b;
  if (JSON_MODE) { process.stdout.write(JSON.stringify(b, null, 2) + String.fromCharCode(10)); return EXIT.ok; }
  process.stdout.write(BRIEF.formatBrief(b) + String.fromCharCode(10));
  return EXIT.ok;
};
const cmdDecide = (args = [], RESULT = { data: {} }) => {
  const a = args || [];
  const FLAGS = new Set(['--pick', '--why', '--basis', '--reject', '--supersedes', '--by', '--limit']);
  // 值本身可能是 -- 开头（比如 --pick --inline-files）：只在值恰好是另一个已知开关时才当缺值。
  const take = (name) => { const i = a.indexOf(name); if (i < 0) return null; const v = a[i + 1]; if (v == null) return null; return FLAGS.has(String(v)) || String(v).startsWith('--list') ? null : String(v); };
  const takes = (name) => { const out = []; for (let i = 0; i < a.length; i += 1) { if (a[i] === name && a[i + 1] != null && !String(a[i + 1]).startsWith('--')) out.push(String(a[i + 1])); } return out; };
  const pos = [];
  for (let i = 0; i < a.length; i += 1) {
    if (FLAGS.has(String(a[i]))) { i += 1; continue; }
    if (!String(a[i]).startsWith('--')) pos.push(String(a[i]));
  }
  if (a.includes('--list') || (!pos.length && !a.some((x) => FLAGS.has(String(x))))) {
    const l = DECIDE.list(HERE, { limit: Number(take('--limit')) || 10 });
    RESULT.data.decisions = l;
    if (JSON_MODE) { return EXIT.ok; }
    process.stdout.write(DECIDE.formatList(l) + String.fromCharCode(10));
    return EXIT.ok;
  }
  const basisRaw = take('--basis') || '';
  const cut = basisRaw.indexOf(':');
  const basis = cut < 0 ? { kind: basisRaw, ref: '' } : { kind: basisRaw.slice(0, cut), ref: basisRaw.slice(cut + 1) };
  const rejected = takes('--reject').map((x) => {
    const k = x.indexOf(':');
    return k < 0 ? { option: x, why: '' } : { option: x.slice(0, k), why: x.slice(k + 1) };
  });
  const r = DECIDE.record(HERE, {
    title: pos.join(' '), picked: take('--pick'), why: take('--why'), basis, rejected,
    supersedes: take('--supersedes'), by: take('--by') || 'ai',
  });
  RESULT.data.decision = r;
  if (!r.ok) { if (!JSON_MODE) process.stderr.write('记不下：' + r.reason + String.fromCharCode(10)); return r.exit || EXIT.usage; }
  if (JSON_MODE) return EXIT.ok;
  process.stdout.write(DECIDE.formatRecord(r) + String.fromCharCode(10));
  return EXIT.ok;
};

/**
 * lane —— 通道账本（欠账 G2；G3 的削路逻辑在 fanout-run 里）。
 * 为什么单独一个动词：判了 328 批一次没沉淀，是「没有地方放」而不是「没人想看」。
 * 三个子动词各回答一个问题：list 谁靠谱 / show 它犯过什么错 / pick 这次派谁。
 */
async function cmdLane(args = [], R = RESULT) {
  const subs = ['list', 'ls', 'show', 'pick'];
  const sub = (args.find((a) => subs.includes(String(a).toLowerCase())) || 'list').toLowerCase();
  const rest = args.filter((a) => a !== sub && !String(a).startsWith('-'));
  const led = REP.readLedger(process.cwd());
  const agg = REP.aggregate(led.rows);
  if (sub === 'list' || sub === 'ls') {
    R.data = { lane: { sub: 'list', tickets: led.rows.length, bad: led.bad, path: led.path, lanes: agg } };
    console.log(REP.formatList(agg, { bad: led.bad, path: led.path }));
    return EXIT.ok;
  }
  if (sub === 'show') {
    const who = rest[0];
    if (!who) return die('用法：atwo lane show <通道>（先 atwo lane list 看有哪些）');
    const row = agg.find((a) => a.lane === who);
    R.data = { lane: { sub: 'show', lane: row || null, path: led.path } };
    console.log(REP.formatShow(agg, led.rows, who));
    return row ? EXIT.ok : EXIT.accept;
  }
  const p = REP.pick(led.rows);
  // 2026-11-30：账本回答「谁靠谱」，但回答不了「这个活该给谁」——
  // 一个短任务派给 codebuddy（8.5s）而不是 deepseek（453ms）就是白等 8 秒。
  // 给了任务文本才给建议；没给就只报账本，不猜。
  const taskText = rest.filter((x) => !String(x).startsWith('-')).join(' ').trim();
  const sug = taskText ? suggestLane(taskText) : null;
  R.data = { lane: { sub: 'pick', pick: { lane: p.lane, why: p.why }, suggest: sug, lanes: p.agg } };
  console.log(REP.formatPick(p));
  if (sug) console.log(String.fromCharCode(10) + '按这次的任务挑：' + sug.lane + ' —— ' + sug.why
    + (sug.alternates && sug.alternates.length ? '（备选 ' + sug.alternates.join(' / ') + '）' : ''));
  // 没数据要和「判不了」用同一档退出码：4 = 不知道，不是 0（0 会被下游当成「推荐成功」）
  return p.lane ? EXIT.ok : EXIT.accept;
}

/**
 * atwo map —— 仓库地图（吸收 Aider 的做法）。
 * 给读不到仓库的判官一张结构图：谁在哪、被谁依赖、负责什么。
 * 它不喂代码，只喂结构 —— 目的是让判定有落点，不是让 AI 读仓库。
 */
async function cmdMap(args = [], R = RESULT) {
  const a = args || [];
  const FLAGS = new Set(['--task', '--budget', '--diff', '--base']);
  const take = (name) => {
    const i = a.indexOf(name);
    if (i < 0) return null;
    const v = a[i + 1];
    return v == null || FLAGS.has(String(v)) ? null : String(v);
  };
  const pos = [];
  for (let i = 0; i < a.length; i += 1) {
    if (FLAGS.has(String(a[i]))) { i += 1; continue; }
    if (!String(a[i]).startsWith('--')) pos.push(String(a[i]));
  }
  const cwd = process.cwd();
  const task = pos.join(' ').trim() || take('--task') || '';
  const budgetChars = Number(take('--budget')) || 3000;
  let changed = '';
  let scope = null;
  if (a.includes('--diff')) {
    scope = DIFFSCOPE.diffScope(cwd, { base: take('--base') || 'HEAD', maxChars: budgetChars });
    changed = scope.ok ? scope.files.map((f) => f.path).join(' ') : '';
  }
  const map = REPOMAP.buildRepoMap(cwd, { task, budgetChars, changed });
  R.data = { map: { ...map, scope: scope ? { ok: scope.ok, one: DIFFSCOPE.scopeOneLiner(scope), files: scope.files } : null } };
  if (JSON_MODE) { process.stdout.write(JSON.stringify(R.data.map, null, 2) + String.fromCharCode(10)); return EXIT.ok; }
  process.stdout.write(map.text + String.fromCharCode(10));
  if (scope) process.stdout.write(String.fromCharCode(10) + DIFFSCOPE.scopeOneLiner(scope) + String.fromCharCode(10));
  return EXIT.ok;
}

/**
 * atwo scope —— 增量视野（吸收 CodeRabbit 的做法：只审改动面）。
 * 全仓审查 = 把没改过的代码当待审材料，父审的注意力被摊薄到几万行里。
 */
async function cmdScope(args = [], R = RESULT) {
  const a = args || [];
  const FLAGS = new Set(['--base', '--max', '--only']);
  const take = (name) => {
    const i = a.indexOf(name);
    if (i < 0) return null;
    const v = a[i + 1];
    return v == null || FLAGS.has(String(v)) ? null : String(v);
  };
  const cwd = process.cwd();
  const only = take('--only') ? take('--only').split(',').map((s) => s.trim()).filter(Boolean) : null;
  const scope = DIFFSCOPE.diffScope(cwd, {
    base: take('--base') || 'HEAD',
    maxChars: Number(take('--max')) || 8000,
    only,
  });
  R.data = { scope: { ok: scope.ok, err: scope.err, one: DIFFSCOPE.scopeOneLiner(scope), chars: scope.chars, files: scope.files, text: scope.text } };
  if (JSON_MODE) { process.stdout.write(JSON.stringify(R.data.scope, null, 2) + String.fromCharCode(10)); return scope.ok ? EXIT.ok : EXIT.channel; }
  if (!scope.ok) { console.log('✗ ' + scope.err); return EXIT.channel; }
  console.log(DIFFSCOPE.scopeOneLiner(scope));
  for (const f of scope.files) console.log('  ' + f.status + ' ' + f.path + ' +' + f.add + ' −' + f.del);
  if (a.includes('--text')) console.log(String.fromCharCode(10) + scope.text);
  return EXIT.ok;
}

/**
 * atwo impact —— 跨文件影响（吸收 Greptile 的那一半：改了什么 → 谁会被弄坏）。
 * 只做集合运算：调用方 import 的名字，改动后还在不在。BREAKING 时不猜，直接红。
 */
async function cmdImpact(args = [], R = RESULT) {
  const a = args || [];
  const FLAGS = new Set(['--base', '--only']);
  const take = (name) => {
    const i = a.indexOf(name);
    if (i < 0) return null;
    const v = a[i + 1];
    return v == null || FLAGS.has(String(v)) ? null : String(v);
  };
  const cwd = process.cwd();
  const only = take('--only') ? take('--only').split(',').map((s) => s.trim()).filter(Boolean) : null;
  const imp = IMPACT.impactOf(cwd, { base: take('--base') || 'HEAD', only });
  R.data = { impact: imp };
  if (JSON_MODE) { process.stdout.write(JSON.stringify(imp, null, 2) + String.fromCharCode(10)); return imp.err ? EXIT.channel : (imp.ok ? EXIT.ok : EXIT.accept); }
  if (imp.err) { console.log('✗ 影响面算不出来：' + imp.err); return EXIT.channel; }
  console.log(IMPACT.formatImpact(imp));
  return imp.ok ? EXIT.ok : EXIT.accept;
}

/**
 * atwo dod —— 条款追溯（吸收 spec-kit 的做法：每一条都要有人认领）。
 * 为什么叫 dod 不叫 spec：`atwo spec <动词>` 早就是「打这个动词的完整规格」的入口，被占了。
 * 注意：这条故意不进闸门 —— 它的两条机械条款里有一条就是「跑闸门」，放进闸门就是递归。
 */
async function cmdDod(args = [], R = RESULT) {
  const a = args || [];
  const sub = a.find((x) => !String(x).startsWith('--')) || 'check';
  if (sub === 'map') {
    const src = SPEC.sourcePath(process.cwd());
    if (!src) { console.log('✗ 找不到 checklist'); return EXIT.precondition; }
    const md = fs.readFileSync(src.abs, 'utf8');
    const rows = SPEC.parseChecklist(md);
    R.data = { spec: { source: src.rel, clauses: rows } };
    if (JSON_MODE) { process.stdout.write(JSON.stringify(R.data.spec, null, 2) + String.fromCharCode(10)); return EXIT.ok; }
    console.log('条款 ' + rows.length + ' 条（' + src.rel + '）');
    for (const c of rows) console.log('  [' + c.id + '] ' + c.section + ' · ' + c.text);
    return EXIT.ok;
  }
  if (sub !== 'check') { console.log('✗ 不认识的子命令「' + sub + '」（只认 check / map）'); return EXIT.usage; }
  const r = SPEC.checkSpec(process.cwd(), { timeoutMs: Number((a.includes('--timeout') && a[a.indexOf('--timeout') + 1]) || 0) || undefined });
  R.data = { spec: r };
  if (JSON_MODE) { process.stdout.write(JSON.stringify(r, null, 2) + String.fromCharCode(10)); return r.err ? EXIT.channel : (r.ok ? EXIT.ok : EXIT.accept); }
  if (r.err) { console.log('✗ ' + r.err); if (r.mapErr) console.log('  ' + r.mapErr); return EXIT.channel; }
  console.log(SPEC.formatSpec(r));
  return r.ok ? EXIT.ok : EXIT.accept;
}

// build（刀三，2026-12-03）：派活 → 判撞车 → （--apply 才）真打 → 整体体检，一条命令串完。
// 用 makeBuildVerb 收 ctx 注入，是为了让「合并判得对不对」能在不花钱的离线夹具里验。
const buildVerb = makeBuildVerb({ EXIT, RESULT, HERE, die });

const table = { regress: cmdRegress, proof: cmdProof, impact: cmdImpact, dod: cmdDod, map: cmdMap, scope: cmdScope, dev: cmdDev, lane: cmdLane, doctor: cmdDoctor, ask: cmdAsk, inbox: cmdInbox, grant: cmdGrant, dispatch: cmdDispatch, redloop: cmdRedloop, realbatch: cmdRealBatch, signin: cmdSignin, queue: cmdQueue, cost: cmdCost, pool: cmdPool, review: cmdReview, should: cmdShould, history: cmdHistory, gate: cmdGate, hooks: cmdHooks, worktree: cmdWorktree, commit: cmdCommit, session: cmdSession, try: cmdTry, new: cmdNew, batch: cmdBatch, go: cmdGo, check: cmdCheck, diff: cmdDiff, judge: cmdJudge, attest: cmdAttest, models: cmdModels, snapshot: cmdSnapshot, board: cmdBoard, selfcheck: cmdSelfcheck, selftest: cmdSelftest, health: cmdHealth, reconcile: cmdReconcile, orphans: cmdOrphans, vow: cmdVow, landed: cmdLanded, tail: cmdTail, stop: cmdStop, spot: cmdSpot, score: cmdScore, pitfall: cmdPitfall, army: cmdArmy, triage: cmdTriage, blind: cmdBlind, fanout: cmdFanout, patch: cmdPatch, jobs: cmdJobs, job: cmdJob, drain: cmdDrain, offer: cmdOffer, tourney: cmdTourney, edit: cmdEdit, stage: cmdStage, done: cmdDone, state: cmdState, mode: cmdMode, truth: cmdTruth, external: cmdExternal, chain: cmdChain, manifest: cmdManifest, lock: cmdLock, tree: cmdTree, audit: cmdAudit, merge: cmdMerge, build: buildVerb, brief: cmdBrief, decide: cmdDecide, raw: cmdRaw };

/** 打印规格：人读走 stdout，机器读塞进 RESULT.data（由统一收尾出 JSON）。 */
function printSpec(target) {
  const t = String(target || '').replace(/^--?/, '').toLowerCase();
  if (!t) {
    if (JSON_MODE) { RESULT.data = capsJson(); return; }
    usage();
    return;
  }
  const s = specOf(t);
  if (!s) {
    if (JSON_MODE) { RESULT.data = { error: 'no-such-verb', verb: t, verbs: Object.keys(VERBS) }; return; }
    console.log('没有这个动词：' + t);
    console.log('有的：' + Object.keys(VERBS).join(' '));
    return;
  }
  if (JSON_MODE) { RESULT.data = s; return; }
  console.log(formatSpec(t));
}

// ── 目录租约锁（2026-12-08）────────────────────────────────────────────
// 哪些动词会往 .atw 里写产物/账本：只有这些拿锁。读类动词（check/cost/brief/state…）不拿，
// 拿了就把「两个 agent 同时读」也堵死 —— 那不是防踩，那是自己给自己上枷。
const LOCKED_VERBS = new Set(['fanout', 'tree', 'patch', 'go', 'batch', 'army', 'tourney', 'review', 'judge', 'regress', 'reconcile', 'realbatch', 'dispatch', 'redloop', 'edit', 'stage', 'external', 'drain', 'build', 'accept', 'e2e', 'vow']);
const dirLockWanted = (v, args) => LOCKED_VERBS.has(v)
  && String(process.env.ATWO_NO_LOCK || '') !== '1'
  && !(args || []).includes('--bg')          // --bg 的父进程只负责起子进程，锁由子在真干活时拿
  && !(args || []).includes('--dry-run')     // 试跑不写盘，不占锁
  && !(args || []).includes('--plan');
/** 锁上写「谁在干什么」：光写 pid 的话，事后没人知道那次跑的是什么活。 */
function dirLockWhy(verb, args) {
  const t = (args || []).find((a) => !String(a).startsWith('-'));
  return t ? verb + '：' + String(t).slice(0, 120) : verb;
}

let code;
if (verb === 'caps' || verb === 'spec' || verb === 'capabilities') {
  // caps 就是机器格式，不管加没加 --json 都出 JSON —— 它存在的唯一理由是被 AI 读一次。
  if (JSON_MODE) {
    RESULT.data = capsJson();
  } else {
    process.stdout.write(JSON.stringify(capsJson(), null, 2) + String.fromCharCode(10));
  }
  code = EXIT.ok;
} else if (verb === '__bare') {
  // 裸命令永远不是「打一遍 usage 让你自己找」——那是人的交互习惯。
  // AI 需要的是「你这台机器现在能跑什么 + 下一步敲哪三个」。
  code = await cmdBare();
} else if (VERSION_TOKENS.has(verb)) {
  // 2026-12-07：mg --version 原来会走到「不认识的动词」——一个 CLI 答不出自己的版本号，
  // npm 上就没法判断用户装的是哪一版。这里只读 package.json，不碰任何通道。
  const v = atwoVersion();
  if (JSON_MODE) RESULT.data = { version: v }; else console.log('mg ' + v + '（' + ATWO_NAME + '）');
  code = EXIT.ok;
} else if (isHelp(verb)) {
  const tgt = rest.find((a) => !a.startsWith('--')) || '';
  printSpec(tgt);
  code = EXIT.ok;
} else if (table[verb]) {
  // ① 求助护栏：--help / -h / help 出现在任何位置都只打规格，绝不进入动词实现。
  //    2026-11-16 13:58 我跑 `atwo fanout --help`，它把 --help 当任务文本，
  //    真派出三个子会话跑了 61 秒。护栏必须在 dispatch 这一层，不能靠每个动词自觉。
  if (rest.some((a) => isHelp(a))) {
    printSpec(verb);
    code = EXIT.ok;
  } else {
    // ② 未知参数护栏：strict 动词出现不认识的 --x 直接退出 2，并给可照抄的下一步。
    //    静默忽略一个拼错的开关，等于让 AI 以为自己改了档位其实没改。
    const chk = checkFlags(verb, rest);
    if (!chk.ok) {
      const known = [...Object.keys(VERBS[verb].flags || {}), ...(VERBS[verb].switches || []), ...Object.keys(GLOBAL_FLAGS)];
      code = die([
        '不认识的参数：' + chk.unknown.join(' ') + '（atwo ' + verb + ' 不认它）',
        '这一条没有派活、没有改任何东西。',
        '',
        '可用的：' + known.join(' '),
        '完整规格：atwo help ' + verb + ' --json',
      ].join(String.fromCharCode(10)), EXIT.usage);
    } else {
      // ③ --dry-run 只对会派活的动词有意义。对本地动词明说它没用（不静默忽略），
      //    对还没实现试跑的派活动词直接拦住 —— 半吊子的 dry-run 比没有更危险。
      let args = rest;
      if (args.includes('--dry-run')) {
        const v = VERBS[verb];
        if (verb === 'go') {
          args = args.map((a) => (a === '--dry-run' ? '--plan' : a));
        } else if (verb === 'fanout' || verb === 'army' || verb === 'patch' || verb === 'drain' || verb === 'edit' || verb === 'stage' || verb === 'tourney') {
          // fanout-cli 自己认 --dry-run
        } else if (v.cost === 'spawn') {
          code = die('atwo ' + verb + ' 还不支持 --dry-run：它会在你确认前就派活。\n要么去掉这个参数直接跑，要么改用 atwo fanout "<任务>" --dry-run 先验一遍。', EXIT.usage);
          args = null;
        } else {
          console.log('（--dry-run 对 ' + verb + ' 无意义：它不派活，照常执行）');
          args = args.filter((a) => a !== '--dry-run');
        }
      }
      if (args) {
        // 目录锁：只在会写 .atw 的动词上拿，且拿不到不是错误（是「等一会儿再来」）。
        // 心跳必须在跑的过程中续：codebuddy 一个任务能跑 177s，拿 15 分钟租约不续就会被判过期。
        let lockHolder = null; let lockBeat = null; let lockDenied = null;
        if (dirLockWanted(verb, args)) {
          const got = DIRLOCK.acquire(process.cwd(), {
            who: 'atwo ' + verb,
            why: dirLockWhy(verb, args),
            waitMs: process.env.ATWO_LOCK_WAIT_MS != null ? Number(process.env.ATWO_LOCK_WAIT_MS) || 0 : undefined,
            taskId: (() => { try { const t = activeTask(); return t && (t.id || t.taskId) || null; } catch { return null; } })(),
          });
          if (got.ok) { lockHolder = got.holder; lockBeat = DIRLOCK.heartbeat(lockHolder); }
          else lockDenied = got;
        }
        // await 不能省：cmdDiff 是 async，不 await 的话 code 是 Promise，
        // process.exit 会抛 ERR_INVALID_ARG_TYPE —— 而且是在输出全部打完之后才崩。
        // RESULT 必须传下去：动词里写的 RESULT.data.x 只有挂到外层那个对象上，
        // --json 才拿得到；只传 args 时动词拿到的是自己新建的默认对象，写完就丢（2026-11-17 实测）。
        if (lockDenied) {
          console.log(DIRLOCK.busyText(lockDenied.holder, lockDenied.why));
          RESULT.data = { ...(RESULT.data || {}), lock: DIRLOCK.status(process.cwd()) };
          if (!JSON_MODE) {}
          code = EXIT.precondition;
        } else {
          try {
            code = await table[verb](args, RESULT);
          } finally {
            if (lockBeat) lockBeat();
            if (lockHolder) DIRLOCK.release(process.cwd(), lockHolder);
          }
        }
      }
    }
  }
} else {
  console.log('不认识的动词：' + verb);
  console.log('');
  console.log('（atwo caps --json 拿全部动词的机器规格，比你猜快）');
  console.log('');
  usage();
  code = EXIT.usage;
}
if (JSON_MODE) {
  RESULT.verb = verb;
  // 失败分支不得退 0：verb 没给退出码但有 error，就是内部失败（2026-11-29 审计 P0-1）
  RESULT.exitCode = code == null ? (RESULT.error ? EXIT.internal : EXIT.ok) : code;
  RESULT.ok = RESULT.exitCode === EXIT.ok;
  RESULT.log = RESULT.log.trimEnd();
  // 错误码枚举：同一个退出码底下可能是完全不同的下一步（通道死了 / 通道回了空文本 / 超出授权），
  // 人读中文分得清，AI 读完还得再猜一次。这里把「下一步」变成枚举，附在信封上。
  const ec = codeOf(RESULT.exitCode, [RESULT.error || '', RESULT.log || ''].join(String.fromCharCode(10)));
  RESULT.code = ec.code;
  RESULT.action = ec.action;
  RESULT.retryable = ec.retryable;
  RESULT.askHuman = ec.askHuman;
  process.stdout.write = realWrite;
  const envelope = JSON.stringify(RESULT, null, 2) + String.fromCharCode(10);
  // 先试同步写（管道上不会被截断）；同步写不通才退回异步，那一步才可能丢尾巴。
  if (!writeAllSync(envelope)) realWrite(envelope);
  process.exit(RESULT.exitCode);
}
if (code == null && RESULT.error) {
  // 人类模式也必须说话：失败静默退 0 曾让「通道不存在」变成一次无声的成功（2026-11-29 审计 P0-1）
  console.error(RESULT.error);
  process.exit(EXIT.internal);
}
if (RESULT.error && !RESULT.log) console.error(RESULT.error);
process.exit(code == null ? EXIT.ok : code);
