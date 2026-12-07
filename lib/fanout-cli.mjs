// lib/fanout-cli.mjs —— atwo 的 fanout 动词本体。放在这里而不是 atwo.mjs 里，
// 是因为 atwo.mjs 已经 1100 行，再塞一个动词会让「谁改了哪」越来越难查。
import path from 'node:path';
import fs from 'node:fs';import * as GUARD from './grant-guard.mjs';

import { clampFanoutParts, clampParts, pickReviewLane, runFanout, finishFanout } from './fanout-run.mjs';
import { resolveAsk, fastestLane, pickWriterLane, planFormation, LANE_DEFS } from './lanes.mjs';
import { gateLanes } from './lane-selftest.mjs';
import { planTree } from './tree-split.mjs';
import { runTree, writeTreeDir, formatTree } from './tree-run.mjs';

// ollama 是否真的在听（300ms 探活，进程内缓存 60s）：本机 8B 只有在活着时才值得占一路。
// 死通道占一路不是「多用通道」，是把那一路的活白扔。
let ollamaCache = { at: 0, up: false };
async function ollamaUp() {
  if (Date.now() - ollamaCache.at < 60000) return ollamaCache.up;
  let up = false;
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 300);
    const r = await fetch('http://127.0.0.1:11434/api/version', { signal: ac.signal });
    clearTimeout(t);
    up = !!r && r.ok;
  } catch { up = false; }
  ollamaCache = { at: Date.now(), up };
  return up;
}
import { checkTaskPaths, downgradedNote } from './fanout.mjs';
import { checkTarget } from './check.mjs';
import { DEFAULT_MAX_CHUNKS, describeSplit, detectUnits, planSplit, checkSplit, renderSplitLine } from './split.mjs';
import { shouldDelegate } from './should.mjs';
import { rebalanceByLoad, checkLoad, renderLoadLine } from './split-load.mjs';
import { pruneLanes } from './outcome.mjs';

const pad2 = (v) => (v === 'PASS' ? 'PASS  ' : v === 'REVISE' ? 'REVISE' : 'unrevd');

// 分片数不该超过「真能同时干活的通道数」：切 4 片却只有 1 路可用，
// 四片会串行排队，墙钟反而更长（2026-11-17 实测：8 lane 挤 2 通道，墙钟 360s）。
function effectiveLaneCount(HERE, laneSpec) {
  if (Array.isArray(laneSpec) && laneSpec.length) {
    // 显式编队：按每路 slots 求和（--lanes codebuddy:4,ollama:4 → 8）
    let n = 0;
    for (const x of laneSpec) n += Number(x && x.count) || 1;
    return n;
  }
  try {
    const ledger = path.join(HERE, 'memory', 'log.jsonl');
    const rows = fs.readFileSync(ledger, 'utf8').split(/\r?\n/).filter((l) => l.trim())
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const lanes = ['codebuddy', 'trae', 'workbuddy', 'doubao', 'qwen'];
    const kept = pruneLanes(rows, lanes).kept;
    return Math.max(1, kept.length);
  } catch { return 0; }  // 读不到账本就当「不知道」，不要瞎限制
}
export function takeOpt(args, name) {
  const rest = [];
  let val = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === name) {
      // 2026-11-16 坑：原先无条件吃掉后一个 token，于是 `--split --dry-run` 把 --dry-run 当成值，
      // 试跑变成真派活。凡是「后一个 token 是另一个开关」的情况都必须挡住。
      const next = args[i + 1];
      // 负数是值不是开关：judge --z -0.5,1 / army --reviewers -1 都必须能带进来，
      // 否则 -1 被当成「没给值」静默变空值（实测 --reviewers -1 因此悄悄跑成 1 路）。
      if (next != null && (!String(next).startsWith('-') || /^-\d/.test(String(next)))) { val = next; i++; } else { val = ''; }
      continue;
    }
    if (a.startsWith(name + '=')) { val = a.slice(name.length + 1); continue; }
    rest.push(a);
  }
  return { val, rest };
}

export function makeFanoutVerb(ctx) {
  const { EXIT, RESULT, HERE, die } = ctx;
  return async function cmdFanout(args) {
    let a = args;
    const oParts = takeOpt(a, '--parts'); a = oParts.rest;
    const oTimeout = takeOpt(a, '--timeout'); a = oTimeout.rest;
    const oReview = takeOpt(a, '--review-model'); a = oReview.rest;
    // 评审分级（2026-11-17 方向讨论里子会话排的第一优先）：评审是 army/fanout 里最贵的一段，
    // 实测 codebuddy 父审 76–120s，而 deepseek-v4.1-flash 在金标准 6 题上同分、19.5s。
    // cheap = 换便宜模型；high = 每片只放 1 份（逐份对引文，最慢最严）；std = 现状。
    const oReviewTier = takeOpt(a, '--review-tier'); a = oReviewTier.rest;
    const oInline = takeOpt(a, '--inline-files'); a = oInline.rest;
    const oReviewChunk = takeOpt(a, '--review-chunk'); a = oReviewChunk.rest;
    const REVIEW_TIERS = { cheap: 'deepseek-v4.1-flash', std: null, high: null };
    const reviewTier = oReviewTier.val == null ? 'std' : String(oReviewTier.val || '').trim();
    if (!Object.prototype.hasOwnProperty.call(REVIEW_TIERS, reviewTier)) {
      return die('不派活：--review-tier 只能是 cheap / std / high，收到「' + reviewTier + '」。（这次没有派出任何子会话，也没有写盘。）', EXIT.usage);
    }
    const tierModel = REVIEW_TIERS[reviewTier];
    const oReviewLane = takeOpt(a, '--review-lane'); a = oReviewLane.rest;
    const oChild = takeOpt(a, '--child-model'); a = oChild.rest;
    // 长任务文本从文件读：命令行里塞多段中文 + 换行，在不同 shell 之间往返一次就变形一次，
    // 而任务文本变形等于整批子会话答错题。文件是唯一不经过转义层的传参方式。
    const oTaskFile = takeOpt(a, '--task-file'); a = oTaskFile.rest;
    const oFix = takeOpt(a, '--fix'); a = oFix.rest;
    // 折叠退回（2026-12-07 G2）：默认只核不重试 —— 核验本身不花钱，退回改稿要再调一次模型。
    // 只有成绩不好、真想让子会话自己补位置时才开这个开关。
    const foldRetryFlag = a.includes('--fold-retry');
    // --split N：长尾切分（把最慢那一路本身变小）。不带值 = 自动，上限 4 片。
    const oSplit = takeOpt(a, '--split'); a = oSplit.rest;
    // 编队（大兵团）：默认 auto —— 先真探测再定谁上几路；--lanes codebuddy:4,ollama:4 显式，--no-lanes 回单通道。
    // --agent 是 --lanes 的别名：`atwo go` 用 --agent，`atwo fanout` 只认 --lanes，
    // 同一个概念两个名字，用户必然敲错（2026-11-19 实测报「atwo fanout 不认它」）。
    const oAgent = takeOpt(a, '--agent'); a = oAgent.rest;
    const oLanes = takeOpt(a, '--lanes'); a = oLanes.rest;
    const oChildTools = takeOpt(a, '--child-tools'); a = oChildTools.rest;
    // 事故防线：codebuddy 的 --tools 默认是 Write,Edit,Read —— 派出去的子会话能改仓库，
    // 2026-11-16 vm/judge.mjs 就是这么被写成一坨 LLM 回答文本的。默认只读，写权限要显式开关。
    const allowWrite = a.includes('--allow-write');
    // 执行面（2026-11-17）：子会话能跑白名单命令，跑在影子副本里；产物声称的 RUN 由机械层重跑核对。
    const allowRun = a.includes('--allow-run');
    // should 原来是个孤立动词（全仓只有 atwo.mjs 一个调用方），等于「判该不该派」这件事没人执行。
    // 这里在派活前真问一次：判 self 就拒跑，并给出它命中的判据。
    // 已知这类活已经实测负收益（「一条 grep 就能扫完」的活 67→110s），所以默认拦。
    const forceShould = a.includes('--force-should');
    a = a.filter((x) => x !== '--force-should');
    const noLanesFlag = a.includes('--no-lanes');
    // 自测闸门（2026-12-05 用户令「配置好才能使用」）：默认开。
    // 不设闸的结果已经踩过两次：豆包停「对话」模式白等 300 秒、trae 读错字段判成 0 字符。
    const allowUnverified = a.includes('--allow-unverified');
    const allowPaths = a.includes('--allow-paths');
    // 2026-12-06：路径守卫从「硬拦」改成「提醒」。查 .atw/jobs，22 次 fanout 失败里 7 次
    // 是它拦下的正常活 ——「改 lib/lock.mjs 的锁逻辑」这种任务本来就要点名文件。
    // 默认不拦；想回到硬拦，加 --strict-paths。
    const strictPaths = a.includes('--strict-paths');
    const noPreGateFlag = a.includes('--no-pregate');
    // 投机重发（2026-11-17）：机械闸门判死的产物当场带理由重发一次，不等父审。
    // --no-resend 关掉它（离线/省钱/想看清原始产物时用）。
    const noResendFlag = a.includes('--no-resend');
    // 开关位必须在 join 成任务文本之前抠掉 —— 这一条踩过三次（--help / --dry-run / --no-pregate）：
    // 漏掉任何一个是把开关名当任务内容发给子会话，而且输出里看不出区别。
    // 重做（2026-12-03）：判了 REVISE 就带着父审原文重做一轮，改成默认开。
    // 理由不是「多花钱买质量」的信仰，而是实测：129 份产物 452 张票里 ACCEPT 只有 42 张（9.3%），
    // 而 101 条可读的 REVISE 理由 23% 是「证据无法核对」、13% 是「数字与自己的名单矛盾」——
    // 那些理由本身就是完整的修复指令，却从来没回传给写手。开一轮重做的成本是一轮子会话，
    // 比「再加一倍路数」便宜，而路数有物理拐点（6–8 路），通过率没有。
    const noFixFlag = a.includes('--no-fix');
    // --fast（2026-12-04 实测驱动）：任务越小，通道地板占比越大 —— 同一台机器上「只回一个字 ok」
    // deepseek 361ms / codebuddy 7893ms（22 倍），差的不是模型是「起 CLI 进程 + 它的 system prompt」。
    // 所以默认把「要快」变成一个可复算的选择：写手与父审都取地板最低且真能用的通道，并把任务
    // 引用到的文件内联给它们（HTTP 通道读不到仓库，不内联就只能瞎猜）。
    const fastFlag = a.includes('--fast');
    // G4：树的形状与「父审读哪一层」都可以显式开关 —— 默认不变（depthMax=1、读原文）。
    // 每路不同评审角度 / 生产判据上下文（2026-12-07 四臂实测：都默认开，关掉用 --no-angle / --no-production）。
    const angleFlag = a.includes('--angle');
    const noAngleFlag = a.includes('--no-angle');
    const productionFlag = a.includes('--production');
    const noProductionFlag = a.includes('--no-production');
    const foldReviewFlag = a.includes('--fold-review');
    const noFoldReviewFlag = a.includes('--no-fold-review');
    const oDepthMax = takeOpt(a, '--depth-max');
    const oDepth = takeOpt(a, '--depth');
    // --no-auto（2026-12-04）：默认按任务性质自动选路（lib/lanes.mjs 的 pickWriterLane）。
    // 不想让它替你选就加这个开关，回到「写手 codebuddy、父审照 REVIEW_ORDER」的老规矩。
    const noAutoFlag = a.includes('--no-auto');
    // --no-boot（2026-12-07 用户令）：默认派活前把这次要用的通道自己拉起来。
    // 关掉它 = 回到「App 没开就等满超时再报通道失败」的老行为，只在调适配层本身时才需要。
    const noBootFlag = a.includes('--no-boot');
    a = a.filter((x) => x !== '--no-lanes' && x !== '--allow-write' && x !== '--no-pregate' && x !== '--no-resend' && x !== '--allow-run' && x !== '--allow-paths' && x !== '--strict-paths' && x !== '--no-fix' && x !== '--fast' && x !== '--no-auto' && x !== '--no-boot' && x !== '--fold-retry' && x !== '--no-fold-verify' && x !== '--fold-review' && x !== '--no-fold-review' && x !== '--angle' && x !== '--no-angle' && x !== '--production' && x !== '--no-production');
    // 两个都给时以 --agent 为准：它更具体，也更容易是用户真想用的那条。
    const laneVal = oAgent.val || oLanes.val;
    const laneSpecRaw = laneVal && laneVal !== 'auto' ? String(laneVal).split(',').map((x) => x.split(':')[0].trim()).filter(Boolean) : null;
    // --fast：写手取地板最低的可用通道；父审取「另一条地板最低的」，并允许 HTTP 通道（靠内联源码核对引文）。
    // 显式 --lanes / --review-lane 永远优先 —— 用户点了名就不替他选。
    const fastWriter = fastFlag && !laneSpecRaw ? fastestLane('writer') : null;
    let laneSpec = fastWriter ? [fastWriter.lane] : laneSpecRaw;
    // 父审要异源（同一条通道审自己的活只能抓矛盾，抓不了「三份一致地错」）。
    const fastAvoid = fastWriter ? [fastWriter.lane] : (laneSpec || []);
    const fastReview = fastFlag && oReviewLane.val == null
      ? (fastestLane('review', { exclude: fastAvoid, allowHttp: ['deepseek'] }) || fastestLane('review', { exclude: fastAvoid }) || null)
      : null;
    let reviewLaneVal = oReviewLane.val || (fastReview ? fastReview.lane : undefined);
    const autoLanes = !noLanesFlag;
    // --dry-run 必须先抠掉：它留在 a 里会被 join 成任务文本的一部分，
    // 然后「试跑」两个字就跟着任务一起发给子会话了（这跟 --help 被当任务是同一类坑）。
    const noDry = a.filter((x) => x !== '--dry-run');
    const dryRun = noDry.length !== a.length;
    a = noDry;
    // 开关位必须在 join 成任务文本之前抠掉 —— --help / --dry-run 都踩过这个坑。
    const noFollow = a.filter((x) => x !== '--follow' && x !== '--active');
    const follow = noFollow.length !== a.length && a.includes('--follow');
    const useActive = a.includes('--active');
    a = noFollow;
    // 默认 1 轮重做（2026-12-03 改）；--no-fix 关掉，--fix 2 加到两轮。
    const fixRounds = noFixFlag ? 0 : (oFix.val == null ? 1 : Math.max(0, Math.min(2, Number(oFix.val === '' ? 1 : oFix.val) || 0)));
    let task = a.join(' ').trim();
    // 2026-11-29 补（欠账 B1）：调用方有时把开关当成任务文本一起传进来，
    // 实测落成「只回一句 ok --inline-files lib/gate.mjs」—— 子会话会把那句 flag 当任务的一部分。
    // 这里把粘在任务文本里的已知开关连同它的值剥出来，值回填到对应选项，并留一行提示。
    const SALVAGE = {
      '--inline-files': () => oInline, '--lanes': () => oLanes, '--review-lane': () => oReviewLane,
      '--review-model': () => oReviewModel, '--parts': () => oParts, '--split': () => oSplit,
      '--fix': () => oFix, '--timeout': () => oTimeout, '--agent': () => oAgent,
    };
    const salvaged = [];
    for (const flag of Object.keys(SALVAGE)) {
      const re = new RegExp('(?:^|\\s)' + flag.replace(/-/g, '\\-') + '\\s+(\\S+)', 'g');
      task = task.replace(re, (m, v) => {
        const slot = SALVAGE[flag]();
        // 只回填还没显式给过的项；显式给的优先，粘在文本里的那份按废字丢掉。
        if (slot && slot.val == null) slot.val = v;
        salvaged.push(flag + ' ' + v);
        return ' ';
      });
    }
    if (salvaged.length) {
      task = task.replace(/\s+/g, ' ').trim();
      console.error('[fanout] 任务文本里粘着开关，已剥出来当选项用：' + salvaged.join('、'));
    }
    // 2026-11-30 修：这一判定原来写在这里 —— 但 --task-file 的读取在它**下面**，
    // 于是「只给 --task-file、不给位置任务」必然在这里就退出，后面三段全是死代码。
    // 一个已有测试（fanout_agent_alias）一直在为这条顺序错红，被当成「穷举题」放了很久。
    // 判定必须放在所有来源都试过之后，所以挪到下面（见「只剩开关」那条）。
    let taskFromFile = null;
    if (!task && oTaskFile.val) {
      const tf = path.resolve(HERE, String(oTaskFile.val));
      if (!fs.existsSync(tf)) return die('--task-file 指向的文件不存在：' + oTaskFile.val, EXIT.usage);
      task = fs.readFileSync(tf, 'utf8').trim();
      taskFromFile = path.relative(HERE, tf).replace(/\\/g, '/');
    }
    if (!task) return die('--task-file 指向的文件是空的：' + taskFromFile, EXIT.usage);
    let taskFromActive = null;
    if (!task && useActive) {
      const at = typeof ctx.activeTask === 'function' ? ctx.activeTask() : null;
      if (!at) return die('--active：当前没有进行中的任务（先 atwo new "..." 开一个，或直接给任务文本）', EXIT.precondition);
      task = String(at.title || at.name || '').trim();
      taskFromActive = at.id || at.name || null;
      if (!task) return die('--active：当前任务 ' + taskFromActive + ' 没有 title，无法当任务文本', EXIT.precondition);
    }
    if (oTaskFile.val && a.length) return die('--task-file 和位置参数只能给一个（两个都给，子会话不知道该干哪件）', EXIT.usage);
    if (!task) {
      const at = typeof ctx.activeTask === 'function' ? ctx.activeTask() : null;
      if (at) {
        const line = '当前任务是「' + (at.title || at.name) + '」—— 要派它就加 --active（不用再复制一遍）：';
        console.log(line);
        console.log('  atwo fanout --active --parts 3');
        console.log('');
      }
    }
    if (!task && salvaged.length) return die('任务文本只剩开关了（剥掉 ' + salvaged.join('、') + ' 之后是空的）。请把要子会话干的那句话单独给。', EXIT.usage);
    if (!task) return die('fanout：要说清楚让子会话干什么，例如 atwo fanout "atwo.mjs 里 EXIT 有哪几个码" --parts 3（长文本用 --task-file 任务.md）', EXIT.usage);
    // PRD 里带真实路径 → 子会话可能去「读」那个文件而不是写。
    // 2026-12-06 之前是硬拦（.atw/jobs 里 22 次 fanout 失败有 7 次是它拦下的正常活），
    // 现在默认只提醒，加 --strict-paths 才回到硬拦。
    if (!allowPaths) {
      const gate = checkTaskPaths(task, { cwd: HERE, strict: strictPaths });
      if (!gate.ok) {
        const lines = gate.hits.map((h) => '  · ' + h.token + '（' + (h.kind === 'absolute' ? '绝对路径' : '仓库里真存在') + '）→ 换成 ' + h.suggest);
        return die(['fanout：任务文本里有 ' + gate.hits.length + ' 处真实路径，子会话会去读它而不是写它：', ...lines, '', '  ' + gate.hint].join('\n'), EXIT.usage);
      }
      if (!gate.clean) {
        console.error('[fanout] 任务里点了 ' + gate.hits.length + ' 个真实文件：' + gate.hits.map((h) => h.token).join(' / '));
        console.error('[fanout] 提醒：子会话可能去读而不是写。要它改就在任务里写「改 X，不要只读 X」；要硬拦加 --strict-paths。');
      }
    }
    // 不传 --parts 就别逼 AI 现场决定：按任务体积给默认值。
    // 少参数不是省事，是不给它「要不要多派几路」这个决策点 —— 决策点一出现，
    // 默认解永远是「算了，我自己干」。
    const atForSize = typeof ctx.activeTask === 'function' ? ctx.activeTask() : null;
    const sizeParts = { S: 2, M: 4, L: 6 }[String((atForSize && atForSize.size) || '').toUpperCase()] || 3;
    const n = clampFanoutParts(oParts.val || sizeParts);
    // ── 树形态（2026-12-07）──
    // --depth-max>1 以前是虚的：只是让父审改读折叠表，叶子还是同一句话发 N 遍。
    // 现在真按行切分：每片只喂自己那段原文，机械核验，整棵树只下一次父审。
    // 但树只有在「能切成互不重叠的片」时才成立 —— 没有可分片的输入就明说并折叠成 1 层，
    // 不假装有 27 个叶子（第一版就是这么把同一句话问 27 遍的）。
    const depthMaxN = oDepthMax.val != null ? Math.max(1, Number(oDepthMax.val) || 1) : 1;
    if (depthMaxN > 1) {
      const splitFiles = [];
      if (oInline.val) for (const f of String(oInline.val).split(',')) if (f.trim()) splitFiles.push(f.trim());
      const sources = [];
      for (const rel of splitFiles) {
        const p = path.isAbsolute(rel) ? rel : path.join(HERE, rel);
        if (!fs.existsSync(p)) return die('--inline-files 里的文件要能读：' + rel, EXIT.usage);
        sources.push({ file: rel, text: fs.readFileSync(p, 'utf8') });
      }
      const plan = planTree({ task, depthMax: depthMaxN, parts: n, sources });
      if (dryRun) {
        RESULT.data = { dryRun: true, tree: { requested: plan.requested, real: plan.real, note: plan.note }, task, lane: laneSpecRaw ? laneSpecRaw.join(',') : 'auto', reviewLane: reviewLaneVal || null };
        console.log('树形态（试跑，不派活）：要求 ' + plan.requested.depth + ' 层 × ' + plan.requested.parts + ' 路 = ' + plan.requested.leaves + ' 个叶子');
        console.log('  实际 ' + plan.real.depth + ' 层 / ' + plan.real.leaves + ' 个叶子 —— ' + plan.note);
        console.log('  父审：' + (reviewLaneVal || laneSpecRaw ? (reviewLaneVal || laneSpecRaw[0]) : 'auto') + '（整棵树只下一次）');
        return EXIT.ok;
      }
      const treeLane = laneSpecRaw ? laneSpecRaw[0] : (autoPick && autoPick.lane) || 'deepseek';
      const treeReview = reviewLaneVal || treeLane;
      const run = await runTree(HERE, { task, plan, lane: treeLane, reviewLane: treeReview, askWrite: resolveAsk(treeLane), askReview: resolveAsk(treeReview) });
      const batchId = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      const dir = path.join(HERE, '.atw', 'fanout', batchId);
      writeTreeDir(dir, run, { task });
      const m = run.metrics;
      RESULT.data = { tree: m, dir: path.relative(HERE, dir), mode: 'tree' };
      // --json 由 atwo.mjs 的 cmdFanout 读 RESULT.data 输出（fanout-cli 里没有 JSON_MODE）
      console.log(formatTree(run));
      console.log('产物        ' + path.relative(HERE, dir));
      console.log('注意        树形态不走 worktree / 自愈 / 补票 —— 它量的是判定成本，不是交付。要交付用 --depth-max 1。');
      return m.mechanical.rows ? EXIT.ok : EXIT.accept;
    }

    // 默认选路 + 编队（2026-12-04 用户令「你用的通道太少了，给我使劲使用」）：
    // 不再要人拨 --fast / --lanes —— 按任务性质决定「谁写、几条通道一起写、谁审、要不要内联」。
    // 台账依据（memory/cost.jsonl 9954 条）：codebuddy 73.9% · qoder 2.1% · deepseek 1.4% · doubao 0。
    // 八条接好的通道不该只有一条在干活。
    // 显式 --lanes / --review-lane / --fast 永远优先；--no-auto 回到老规矩。
    let autoPick = null;
    if (!fastFlag && !laneSpecRaw && !noAutoFlag) {
      autoPick = pickWriterLane(task, { cwd: HERE });
      // 内联成不了就别用读不到的通道：任务里没点到任何真实文件时，HTTP 通道只能凭子会话的话猜，
      // 它给的「文件:行」会是编的 —— 那种核对比不核对更有害。退到能读仓库的通道。
      if (autoPick && autoPick.inline && !detectUnits(task, { cwd: HERE, keepIgnored: true }).length) {
        const readFallback = fastestLane('writer', { exclude: ['deepseek', 'ollama'] }) || null;
        if (readFallback && readFallback.lane) {
          autoPick = { lane: readFallback.lane, why: '任务里没点到真实文件，内联无从内联 → 退到能读仓库的通道（' + readFallback.lane + '）', inline: false, policy: 'read' };
        }
      }
      if (autoPick && autoPick.lane) {
        // 编队：审计/答问类把 N 路异源摊到多条通道；改代码类不拆路（同一文件多路会撞车）。
        const formation = planFormation(n, {
          policy: autoPick.policy === 'write' ? 'write' : 'cheap',
          ollamaAlive: autoPick.inline ? await ollamaUp() : false,
          allowGui: false,
        });
        if (formation.lanes && formation.lanes.length) {
          laneSpec = formation.lanes;
          if (oReviewLane.val == null && formation.reviewLane) reviewLaneVal = formation.reviewLane;
          console.log('  自动编队  ' + formation.lanes.join(' + ') + '（' + formation.why + '）；父审 ' + (reviewLaneVal || '同主力'));
        }
      }
    }

    // should 原来是个孤立动词（全仓只有 atwo.mjs 一个调用方），等于「判该不该派」这件事没人执行。
    // 这里在派活前真问一次：判 self 就拒跑，并给出它命中的判据。
    // 已知这类活已经实测负收益（「一条 grep 就能扫完」的活 67→110s），所以默认拦。
    if (!dryRun && !forceShould) {
      const sv = shouldDelegate(task, { parts: n });
      if (sv && sv.verdict === 'self') {
        console.log('  不该派：' + (sv.why || '（没有理由）'));
        console.log('  这不是禁止，是劝 —— 这类活实测负收益（spawn 与注入的成本摊不回本）。');
        console.log('  想先看它怎么跑：在原命令后面加 --force-should（只多这四个字，其余不变）');
        RESULT.data = { refusedBy: 'should', verdict: sv.verdict, score: sv.score, signals: sv.signals, why: sv.why };
        return EXIT.precondition;
      }
    }
    if (!oParts.val) {
      console.log('  路由     ' + n + ' 路（' + (atForSize && atForSize.size ? '按任务体积 ' + atForSize.size : '没有体积信息，按默认 3') + '；--parts 可覆盖）');
    }

    // 试跑：只算不派。AI 想确认「会派几个、用什么模型、大概多久」时不该真花钱。
    if (dryRun) {
      const timeoutMs = Number(oTimeout.val) || 180000;
      console.log('试跑（不会派活、不会写盘）：');
      console.log('  机械闸门  ' + (noPreGateFlag ? '关（--no-pregate：不需要引证的题）' : '开（缺「文件:行」的产物不送父审，直接 REVISE）'));
      console.log('  子会话工具  ' + (oChildTools.val || (allowRun ? 'Read,Grep,Glob,Bash' : (allowWrite ? 'Write,Edit,Read' : 'Read,Grep,Glob'))) + (oChildTools.val || allowWrite || allowRun ? '' : '（默认只读：派出去的子会话改不动仓库）'));
      console.log('  执行面    ' + (allowRun ? '开（--allow-run：影子副本里可跑 node --check / node test/<文件> / node vm/smoke.mjs / atwo gate，声称的 RUN 会被重跑核对）' : '关（默认：全系统只读文本，跑不起来的东西看不见）'));
      console.log('  编队      ' + (noLanesFlag ? '单通道（--no-lanes）' : laneSpec && laneSpec.length ? laneSpec.join(' / ') + (autoPick ? '（自动编队：' + autoPick.policy + '）' : '（显式，按质量优先填）') : '自动（探测 codebuddy / codex / ollama，质量优先填、溢出到免费本地通道）'));
      console.log('  任务      ' + task);
      // takeOpt 的约定：没写这个参数 → null；写了但不带值（--split）→ ''。
      // 分片数封顶到「有效路数」：切得比通道多只会排队（--lanes 显式或账本可用路数）
      const laneCap = effectiveLaneCount(HERE, laneSpec);
      const wantChunks = Number(oSplit.val) > 1 ? Math.floor(Number(oSplit.val)) : DEFAULT_MAX_CHUNKS;
      const dryChunks = laneCap > 0 ? Math.min(wantChunks, Math.max(2, laneCap)) : wantChunks;
      const drySplit = oSplit.val == null ? null : planSplit(task, { cwd: HERE, maxChunks: dryChunks });
      console.log('  长尾切分  ' + (oSplit.val == null ? '关（--split 开启）' : describeSplit(drySplit) + (drySplit.chunks && drySplit.chunks.length >= 2 ? ' → 实际派 ' + drySplit.chunks.length + ' 路' : '')));
      const drySplitScore = oSplit.val == null ? null : checkSplit(drySplit);
      if (drySplitScore) console.log('  切分质量  ' + renderSplitLine(drySplitScore).replace(/^▶ 切分：/, ''));
      console.log('  子会话    ' + (drySplit && drySplit.chunks && drySplit.chunks.length >= 2 ? drySplit.chunks.length : n) + ' 路（独立上下文，并发跑）');
      console.log('  子模型    ' + (oChild.val || '通道默认'));
      console.log('  父审模型  ' + (oReview.val || tierModel || '通道默认') + (reviewTier === 'std' ? '' : '（--review-tier ' + reviewTier + '）'));
      console.log('  超时      ' + timeoutMs + 'ms / 路');
      console.log('  自愈      ' + (fixRounds ? fixRounds + ' 轮（被打回才重做）' : '关（判了 REVISE 也不重做）'));
      console.log('  投机重发  ' + (noResendFlag ? '关（--no-resend）' : '开（机械闸门判死的当场重发一次，不等父审）'));
      // 父审通道必须试跑就看得到：真跑的标签由 lib/fanout-run.mjs 定，
      // 试跑若只说「父审模型 通道默认」，等于让「这次会不会是自审」留到跑完才知道。
      if (reviewLaneVal) {
        console.log('  父审通道  ' + reviewLaneVal + '（' + (oReviewLane.val ? '--review-lane 显式指定；起不来就报错，不会悄悄换人' : (autoPick ? '自动选路：异源 + 地板最低' + (autoPick.inline ? '，源码内联给它核对' : '，能读仓库所以让它自己读') : '--fast 自动选：地板最低的异源通道，源码内联给它核对')) + '）');
      } else {
        const dryMain = (Array.isArray(laneSpec) && laneSpec.length) ? laneSpec.map((x) => (x && x.lane) || x).filter(Boolean).slice(0, 1) : ['codebuddy'];
        const dryWanted = reviewLaneVal || pickReviewLane(HERE, { avoid: dryMain });
        let dryOk = true;
        try { resolveAsk(dryWanted); } catch { dryOk = false; }
        const dryHetero = !dryMain.includes(dryWanted);
        console.log('  父审通道  ' + dryWanted + (dryOk ? '' : '（台账里有这个名字但解析不了，真跑会退回主力并标同源）') + ' · ' + (dryHetero ? '异源（已避开主力 ' + dryMain.join('/') + '）' : '同源 —— 台账里没有第二条可用通道，自审只能抓矛盾与硬错'));
      }
      console.log('  父审权限  Read（只能读，改不了文件）');
      console.log('  预计      ' + Math.round((timeoutMs / 1000) * 0.25) + '–' + Math.round(timeoutMs / 1000 * 0.6) + 's（子会话取最慢那路 + 审查约 25s）');
      console.log('  编队上限  ' + clampFanoutParts(999) + ' 路（单通道拐点 ' + clampParts(999) + ' 路，超出溢出到免费本地通道）');
      console.log('');
      console.log('真要跑就去掉 --dry-run。');
      RESULT.data = { dryRun: true, allowRun, task, taskFile: taskFromFile, parts: n, reviewTier, childModel: oChild.val || null, reviewModel: oReview.val || tierModel || null, reviewLane: reviewLaneVal || null, timeoutMs, fixRounds, lanes: noLanesFlag ? null : 'auto', split: drySplitScore };
      return EXIT.ok;
    }
    const d = new Date();
    const p2 = (x) => String(x).padStart(2, '0');
    const stamp = '' + d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + '-' + p2(d.getHours()) + p2(d.getMinutes()) + p2(d.getSeconds());
    // 目录名只精确到秒：两个 fanout 在同一秒起跑会撞进同一个目录（2026-11-17 01:14
    // 实证：方向讨论与 workbuddy 父审同时开跑，notes.md 被后者覆盖，child-N.md 互相覆盖）。
    // 用 mkdirSync 非递归当占位锁：抢到就用，抢不到就往后加 -2/-3，撞十次就带 pid 兜底。
    // 干净 clone 里 .atw/fanout 不存在（运行时目录被 ignore），非递归 mkdir 会 ENOENT
    // 而不是 EEXIST —— 必须先建父目录，否则首次 fanout 直接崩（2026-11-17 干净检出实证）。
    fs.mkdirSync(path.join(HERE, '.atw', 'fanout'), { recursive: true });
    let dir = path.join(HERE, '.atw', 'fanout', stamp);
    for (let i = 2; i <= 12; i += 1) {
      try { fs.mkdirSync(dir, { recursive: false }); break; } catch (e) {
        if (e && e.code !== 'EEXIST') throw e;
        dir = path.join(HERE, '.atw', 'fanout', stamp + '-' + i);
      }
    }
    fs.mkdirSync(dir, { recursive: true });
    // 成本账的批次号必须就是目录名 —— 否则「这批花了多少」与「这批产出了什么」永远对不上账。
    // 之前 fanout-run 自己用 toISOString() 生成（UTC，无横杠），目录名用本地时间（有横杠）：
    // 时区差 8 小时 + 格式不同，两边永远匹配不上，中间层的单位代价也就永远算不出来。
    if (!process.env.ATWO_COST_TASK) process.env.ATWO_COST_TASK = path.basename(dir);
    // 「跑到一半没了」必须留痕（2026-12-05）：目录是起跑前就 mkdir 的，所以打断只会留下空目录 /
    // 半个 notes.md，从外面看跟「正常跑完」没区别。落一个 RUNNING.json，收工删掉；
    // 对账时「有目录但没有 FANOUT.md、且 RUNNING.json 还在」= 被打断，与「跑完了没留产物」分开算。
    const runningPath = path.join(dir, 'RUNNING.json');
    try {
      fs.writeFileSync(runningPath, JSON.stringify({
        at: new Date().toISOString(), pid: process.pid, task, parts: n, lanes: laneSpec || 'auto',
        reviewLane: reviewLaneVal || null, argv: process.argv.slice(2).join(' ').slice(0, 300),
      }, null, 2), 'utf8');
    } catch (e) { console.log('  注意：没能写 RUNNING.json（' + ((e && e.message) || e) + '），中途被打断时无法区分'); }
    const notesPath = path.join(dir, 'notes.md');
    // 说明文字全部塞进 HTML 注释：读取时剥掉，所以「没追加」= 空字符串，
    // 而不是把模板里的说明当成 6 行指令喂给父审（第一版就是这样，真跑才发现）。
    fs.writeFileSync(notesPath, [
      '<!-- 运行中追加的指令写在这个文件里，父审开始前会读一次。',
      '     任务：' + task,
      '     写法示例：child-2 引用了 orch.mjs 的那段不算证据。',
      '     注释里的内容不会进父审；另起一行直接写就会被读到。 -->',
      '',
    ].join('\n'), 'utf8');
    const onProgress = follow ? (e) => {
      if (e.phase === 'children-start') console.log('  → 派出 ' + e.n + ' 路（' + (e.plan || '') + '，独立上下文，等最慢的那一路）');
      // 被跳过的通道必须说出口，且要指路。2026-11-25 实测：--lanes trae,workbuddy,ollama
      // 派写手时实际派出 ollama×3，屏幕上一个字都没提 —— 用户以为三条免费通道在并行。
      else if (e.phase === 'lanes-skipped') {
        for (const s of e.skipped) console.log('  · ' + s.lane + ' 没用上：' + s.why);
        console.log('    想让它干活：GUI 通道适合当父审 —— --review-lane ' + (e.skipped[0].lane || 'trae') + '；写手要能读仓库的通道');
      }
      else if (e.phase === 'child-done') console.log('  ✓ ' + e.id + (e.lane ? ' [' + e.lane + ']' : '') + ' ' + (e.elapsedMs / 1000).toFixed(1) + 's ' + String(e.chars) + ' 字');
      else if (e.phase === 'children-done') console.log('  → 子会话全部回来，开始父审（父审有 Read 权）');
      else if (e.phase === 'review-chunk-done') console.log('  ✓ 父审片 ' + e.done + '/' + e.total + '（' + (e.ids || []).join(',') + '）');
      else if (e.phase === 'pregate-all-revise') console.log('  → 机械闸门全判 REVISE（' + e.n + ' 份），不花父审的钱');
      else if (e.phase === 'speculative-resend') console.log('  ↻ ' + e.id + ' 机械闸门判死（' + String(e.reason || '').replace(/^机械闸门：/, '') + '），不等父审当场重发');
      else if (e.phase === 'notes') console.log('  → 吸收了 notes.md 的 ' + String(e.note || '').split('\n').length + ' 行追加指令');
      else if (e.phase === 'split') console.log('  → 长尾切分：' + e.desc + '，派 ' + e.chunks + ' 路');
      else if (e.phase === 'split-skip') console.log('  → 不切（' + e.reason + '），按原路数派');
    } : undefined;

    console.log('父会话派活：' + n + ' 个子会话（独立上下文）· 父只审不干' + (fixRounds ? ' · 被打回自动重做 ' + fixRounds + ' 轮' : ''));

    // 切分侧的闸门（2026-11-17，用户要求「任务分割与检查机制等价占比」）。
    // 检查侧判不过会拒收产物；切分侧判不过就不该起跑 —— 否则四路同改一个文件、
    // 或者有单元根本没人做，跑完再验收只是把浪费记账。
    const laneCap2 = effectiveLaneCount(HERE, laneSpec);
    const wantChunks2 = Number(oSplit.val) > 1 ? Math.floor(Number(oSplit.val)) : DEFAULT_MAX_CHUNKS;
    const preChunks = laneCap2 > 0 ? Math.min(wantChunks2, Math.max(2, laneCap2)) : wantChunks2;
    const preSplit = oSplit.val == null ? null : planSplit(task, { cwd: HERE, maxChunks: preChunks });
    const preScore = preSplit ? checkSplit(preSplit) : null;
    if (preScore) {
      console.log('  切分质量  ' + renderSplitLine(preScore).replace(/^▶ 切分：/, ''));
      if (preScore.verdict === 'bad') {
        const why = preScore.items.filter((i) => !i.ok && i.level === 'bad').map((i) => i.code).join('、');
        console.log('');
        console.log('✗ 切分不合格（' + why + '），没有起跑 —— 硬切下去要么两路同改一个文件，要么有单元没人做。');
        console.log('  要么去掉 --split 单路做，要么把任务写成几段互不重叠的再派。');
        RESULT.data = { refused: true, split: preScore };
        return EXIT.precondition;
      }
    }

    // 负载侧的尺子（2026-11-17 第二轮）：片数由 planSplit 定，但「谁去哪片」决定实测墙钟。
    // 实测 6 个真文件轮分 41/23/14KB（2.84×，超上限）→ LPT 后 28/24/26KB（1.18×）。
    // 这里只做排序层面的改写，片数与 label 不变，mergeParts 的对齐规则不受影响。
    let balancedPlan = preSplit;
    if (preSplit && preSplit.chunks && preSplit.chunks.length >= 2) {
      balancedPlan = rebalanceByLoad(preSplit, { cwd: HERE });
      const loadScore = checkLoad(balancedPlan, { cwd: HERE });
      console.log('  负载质量  ' + renderLoadLine(loadScore).replace(/^▶ 负载：/, ''));
      if (loadScore.verdict === 'weak') {
        const why = loadScore.items.filter((i) => !i.ok).map((i) => i.code + '（' + i.detail + '）').join('、');
        console.log('  ⚠ 切分可用但不算均匀：' + why + ' —— 照跑，只是慢的那一路会拖住整批。');
      }
    }

    // 授权守卫（2026-11-23 接线）：签过授权书就按人给的边界执行；没签就放行，但说清边界没生效。
    // 之前 grant 只有「主动查」才有用 —— 不接线它就是摆设（和「只读必须落在 --tools 参数上」同一个教训，第三次）。
    const gd = GUARD.guard(HERE, {
      verb: 'fanout',
      lane: Array.isArray(laneSpec) && laneSpec.length ? laneSpec.join(',') : null,
      parts: n,
      write: allowWrite,
      run: allowRun,
    });
    const gdMsg = GUARD.formatGuard(gd);
    if (gdMsg) console.log(gdMsg);
    if (!gd.ok) {
      RESULT.data = { refused: true, grant: { verdict: gd.verdict, reason: gd.reason, ask: gd.askInput || null } };
      return EXIT.precondition;
    }

    // 编队失败（通道角色不匹配、codex app-server 起不来…）以前是未捕获异常：栈 + exit 1。
    // 对外只有一个数——退出码。5 = 通道问题，3 = 前置条件不满足，调用方只看这个数就该知道该修环境还是该改任务。
    let res;
    try {
      // ---- 角色校验必须在自测之前（2026-12-05 的顺序修正）----
      // 理由：角色不匹配是**配置错**（一条通道天生不能当写手），自测探活是**环境探测**（要连端口、起客户端）。
      // 先探活会把「你这通道根本不能写」这条更便宜、更确定的结论盖成「端口连不上」，
      // 使用者于是去修端口，修好了再被告知角色不对 —— 两次试错，exit 也从 5 变 3。
      if (Array.isArray(laneSpec) && laneSpec.length && typeof LANE_DEFS === 'object' && LANE_DEFS) {
        const bad = laneSpec.filter((id) => {
          const meta = LANE_DEFS[id];
          return meta && Array.isArray(meta.roles) && !meta.roles.includes('writer');
        });
        if (bad.length) {
          RESULT.data = { refusedBy: 'lane-role', lanes: bad };
          return die(['没派成：' + bad.join('、') + ' 不能当 writer',
            '  可当写手的：' + Object.values(LANE_DEFS).filter((m) => (m.roles || []).includes('writer')).map((m) => m.id).join(' / '),
            '  真要它们参与：用 --lanes 只放写手，把它们放到 --review-lane（只审不写）。'].join('\n'), EXIT.channel);
        }
      }

      // ---- 自测闸门：配置好才能使用 ----
      // 判据是实物探活（端口/页面/模式/输入框/凭据），不是「上次好像能用」。
      // 被摘掉的通道必须逐条说出来并给修法 —— 静默降级正是这类事故的温床。
      if (!allowUnverified) {
        const want = (Array.isArray(laneSpec) && laneSpec.length ? laneSpec.slice() : []).concat(reviewLaneVal ? [reviewLaneVal] : []);
        if (want.length) {
          const gl = await gateLanes(want, {});
          for (const d of gl.dropped) {
            console.log('  未配置好 ' + d.lane + '：' + d.why);
            if (d.fix) console.log('            → ' + d.fix);
          }
          if (Array.isArray(laneSpec) && laneSpec.length) {
            const readyWriters = gl.ready.filter((l) => laneSpec.includes(l));
            if (!readyWriters.length) {
              RESULT.data = { refusedBy: 'lane-selftest', dropped: gl.dropped };
              return die(['fanout：编队里没有一条通道通过自测，不能派。',
                ...gl.dropped.map((d) => '  · ' + d.lane + '：' + d.why + (d.fix ? '（' + d.fix + '）' : '')),
                '',
                '  修好一半也行：把 --lanes 换成自测通过的通道（atwo selftest 看清单）；',
                '  真要试一条没配好的通道：加 --allow-unverified（自测不通过也照派，后果自负）。'].join('\n'), EXIT.precondition);
            }
            if (readyWriters.length < laneSpec.length) laneSpec = readyWriters;
          }
          if (reviewLaneVal && !gl.ready.includes(reviewLaneVal)) {
            console.log('  父审 ' + reviewLaneVal + ' 没通过自测，改由换人链挑（reviewFallbacks 会留痕）');
          }
        }
      }

      res = await runFanout({
      task, parts: n, cwd: HERE,
      splitPlan: balancedPlan && balancedPlan.chunks && balancedPlan.chunks.length >= 2 ? balancedPlan : undefined,
      // 两段式：先各交一句计划、互相看见再动手。默认关 —— 多一轮模型调用，只在显式要的时候花。
      twoPhase: process.argv.includes('--two-phase') || process.env.ATWO_TWO_PHASE === '1',
      // 长任务按体量放宽子会话超时：固定 180s 对「读一份 3KB 简报再写判断」不够
      // （2026-11-17 实测：同一份简报，一路 145s 交卷、另两路一个撞回合、一个 180s 被掐）。
      // 只放宽子会话，不放宽父审：父审慢是通道脾气问题，不是任务体量问题。
      timeoutMs: Number(oTimeout.val) || Math.min(300000, Math.max(180000, 60000 + String(task || '').length * 50)),
      reviewModel: oReview.val || tierModel || undefined,
      reviewChunk: oReviewChunk.val != null ? Number(oReviewChunk.val) : (reviewTier === 'high' ? 1 : undefined),
      // 读不到本仓的通道（ollama / GUI）没有 Read 权：替它把要核的文件读出来，它只负责判断。
      inlineFiles: oInline.val
        ? String(oInline.val).split(',').map((x) => x.trim()).filter(Boolean)
        // --fast：HTTP 通道读不到仓库，不内联就只能凭子会话的话猜 —— 那种「核对」不算核对。
        // 只内联任务文本里真的点到、且真的存在的文件（detectUnits 是纯函数，抠不出就返回空，绝不猜）。
        : ((fastFlag || (autoPick && autoPick.inline)) ? detectUnits(task, { cwd: HERE, keepIgnored: true }).map((u) => u.unit).slice(0, 12) : undefined),
      reviewLane: reviewLaneVal || undefined,
      // --fast 下内联上限必须放宽：默认 12000 字符连两个 300 行的模块都装不下，
      // 实测 2026-12-04 --fast 首跑就是这样：cite-check.mjs 被截掉 → 子会话答「未读未答」→ 直接 REVISE。
      // 内联不全的快，等于用「没看到」换速度，是要还的。
      inlineCap: (fastFlag || (autoPick && autoPick.inline)) ? 60000 : undefined,
      // --fast 的父审是 HTTP 通道：给它硬上限，别重演 2026-11-18「deepseek 父审挂 5 分钟没返回」那条。
      reviewTimeoutMs: (fastFlag || (autoPick && autoPick.inline)) && Number(oTimeout.val) === 0 ? 90000 : undefined,
      childModel: oChild.val || undefined,
      fixRounds,
      foldRetry: foldRetryFlag,
      angle: noAngleFlag && !angleFlag ? false : true,
      production: noProductionFlag && !productionFlag ? false : true,
      foldVerify: !a.includes('--no-fold-verify'),
      // 不写就是旧行为：单层（depthMax=1）、父审读原文。写了才进树形态。
      depth: oDepth.val != null ? Math.max(0, Number(oDepth.val) || 0) : 0,
      depthMax: oDepthMax.val != null ? Math.max(1, Number(oDepthMax.val) || 1) : 1,
      // takeOpt 会从参数里摘掉这对 flag，所以这里不用再手工 filter。
      reviewFromFold: foldReviewFlag ? true : (noFoldReviewFlag ? false : undefined),
      notesPath,
      onProgress,
      // 编队必须真的传下去：不传就是「算了半天还是单通道 8 路」，
      // 而 8 路单通道比 6 路更慢（实测 27.7s vs 7.18s）。
      autoLanes: noLanesFlag ? false : true,
      noPreGate: noPreGateFlag,
      // 2026-12-07 用户令：派活前把通道自己拉起来（--no-boot 关掉）。
      boot: !noBootFlag,
      // 默认开投机重发：机械红是可判定的失败，等父审 14–20s 再判 REVISE 再重做只是排队。
      speculativeResend: !noResendFlag,
      split: oSplit.val == null ? 0 : (Number(oSplit.val) > 1 ? Math.floor(Number(oSplit.val)) : true),
      childTools: oChildTools.val || (allowRun ? 'Read,Grep,Glob,Bash' : (allowWrite ? 'Write,Edit,Read' : undefined)),
      allowRun,
      lanes: laneSpec || undefined,
      fast: fastFlag,
      });
    } catch (e) {
      // 编队/通道层的错必须落成退出码，不许把栈甩给调用方（5 = 通道问题）。
      console.log('✗ 没派成：' + ((e && e.message) || e));
      RESULT.data = { error: String((e && e.message) || e) };
      return EXIT.channel;
    }
    if (res.deadlineHit) {
      console.log('');
      console.log('✗ ' + res.error);
      console.log('  已经拿到的子会话产物仍然落盘了，别当成「没有结论」直接重跑。');
    }
    const file = finishFanout(res, dir);
    // 产物校验（2026-12-05）：账本里 561 个批次、5133 行调用，88% 没有产物目录，
    // 而它们全部「成功退出」过 —— 静默成功是最贵的一种成功。
    // 目录在起跑前就 mkdir 了，所以「目录都没有」只能解释成中途被打断（--bg / 父进程被回收 /
    // 工具调用收尾），这类中断以前一点痕迹都不留。写完就地验，缺文件就退通道码。
    {
      const mustHave = ['FANOUT.md'];
      const miss = mustHave.filter((f) => { try { return !fs.existsSync(path.join(dir, f)); } catch { return true; } });
      const noVerdictFile = !(() => { try { return fs.existsSync(path.join(dir, 'VERDICT.json')); } catch { return false; } })();
      if (miss.length) {
        console.log('✗ 产物没落成：' + path.relative(HERE, dir).replace(/\\/g, '/') + ' 缺 ' + miss.join('、'));
        console.log('  账本已经记了这一批的钱，但交付物不在 —— 现在退出码非 0，不再假装成功。');
        RESULT.data = { task, dir: path.relative(HERE, dir).replace(/\\/g, '/'), artifactMissing: miss, summary: res.summary };
        return EXIT.channel;
      }
      if (noVerdictFile) console.log('  注意：没有 VERDICT.json（父审没给可机读裁定），档位会判成 replayable 或更低');
      try { fs.unlinkSync(runningPath); } catch { /* 删不掉也只是多一条「被打断」的误报，不影响产物 */ }
    }

    for (const c of res.children) {
      const r = res.reviews.find((x) => x.id === c.id) || {};
      console.log('  ' + c.id.padEnd(9) + pad2(r.verdict) + '  ' + String((c.elapsedMs / 1000).toFixed(1) + 's').padStart(6) + '  ' + (r.reason || ''));
    }
    const s = res.summary;
    console.log('');
    // 机械核过率必须打出来，否则「子会话有没有给可核对位置」这件事只能靠翻产物。
    if (res.fold) {
      const f = res.fold;
      console.log('折叠：' + (f.rows ? f.passed + '/' + f.rows + ' 行核得上（' + Math.round(f.rate * 100) + '%）' : '0 行可核')
        + (f.noFold ? ' · ' + f.noFold + ' 个子会话没给位置' : '') + (f.failed ? ' · ' + f.failed + ' 行核不过' : '')
        + (f.pass ? ' · 机械层放行' : ' · 机械层不放行'));
    }
    console.log('汇总：' + s.state + '（' + s.counts.PASS + ' 过 / ' + s.counts.REVISE + ' 重做 / ' + s.counts.unreviewed + ' 没票）' + downgradedNote(res.reviews) + ' · 子会话 ' + (res.elapsed.childrenMs / 1000).toFixed(1) + 's + 审查 ' + (res.elapsed.reviewMs / 1000).toFixed(1) + 's' + (res.elapsed.rounds > 1 ? ' · 共 ' + res.elapsed.rounds + ' 轮（含自愈重做）' : ''));
    console.log('记录：' + path.relative(HERE, file).replace(/\\/g, '/'));
    // 派完活立刻报档位：不报的话，「这份产物能不能被别人核」要等下次想起来跑 mg check 才知道，
    // 而那件事从来不发生在当时。挂在这里等于把 check 变成派活的收尾动作，不靠人记得。
    let tierInfo = null;
    try {
      const ck = checkTarget(HERE, dir);
      // 机器可读出口也要带上档位 —— 只打在屏幕上的话，排队/批量跑的时候这行就丢了。
      tierInfo = { tier: ck.tier, judged: ck.judged, gaps: ck.gaps, next: ck.next };
      // 措辞要跟档位一致：2026-11-28 实测打出了「档位：replayable（有裁定）」——
      // 0 张票的裁定书，屏幕却说「有裁定」，读的人会以为有人核过。
      console.log('档位：' + ck.tier + '（' + (ck.tier === 'verifiable' ? '有裁定' : (ck.judged ? '有裁定书但 0 张票（没人核过）' : '没有机读裁定')) + '）');
    } catch (e) {
      console.log('档位：没算出来（' + ((e && e.message) || e) + '）—— 不影响产物，只影响这一行报告');
    }
    RESULT.data = {
      task, taskFrom: taskFromActive ? 'active:' + taskFromActive : (taskFromFile || 'inline'),
      notesFile: path.relative(HERE, notesPath).replace(/\\/g, '/'),
      parts: res.parts, dir: path.relative(HERE, dir).replace(/\\/g, '/'), tier: tierInfo,
      summary: s,
      children: res.children.map((c) => ({ id: c.id, ok: c.ok, elapsedMs: c.elapsedMs, malformed: !!c.malformed, answer: c.answer })),
      reviews: res.reviews,
      elapsed: res.elapsed,
      rounds: res.rounds ? res.rounds.map((r) => ({ round: r.round, summary: r.summary })) : [],
      // 重做账（2026-12-03）：runFanout 已经算了，但 --json 这条出口原样丢掉 ——
      // 于是「重做救回了几份」只能靠人去翻 FANOUT.md。机读出口必须带上它，
      // 否则通过率没法在脚本里被量（量不了的指标等于不存在）。
      rework: res.rework || null,
      split: preScore,
    };
    // 结论已经有了，就别让通道的子进程把进程吊住：2026-11-17 实测 workbuddy 当父审
    // 等了 303s 才判失败，之后进程又挂了 134s 才退（child-1..3 的票其实早就定了）。
    // 用 unref 的定时器兜底：不延长进程寿命，但有别的句柄挂着时 2s 后强制收工，
    // 让「跑完了」这件事在日志里真的可见。
    const code = s.value === 1 ? EXIT.ok : (s.value === -1 ? EXIT.accept : EXIT.channel);
    setTimeout(() => process.exit(code), 2000).unref();
    return code;
  };
}