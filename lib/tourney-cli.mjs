// lib/tourney-cli.mjs —— atwo tourney：同一件事派 N 路竞争，先过验收的赢。
//
// 为什么单开动词而不复用 patch --parts：
//   patch 的 parts 是**串行**的（一路一路试，每路各建一份副本），语义是「多给你几次机会」；
//   tourney 的 arms 是**并行**的，语义是「同时开几路抢，先过的赢」。
//   混在一个动词里，没人记得住默认是串行还是并行 —— 这正是 patch 注释里那条老教训。
import { runTourney, formatTourney, formatLaneStats, laneStats, readLedger, clampArms, MAX_ARMS, TOURNEY_CONTRACT } from './tourney.mjs';
import { takeOpt } from './fanout-cli.mjs';

const LANE_ALIAS = { 'DeepSeek': 'deepseek', 'CodeBuddy': 'codebuddy', 'Qoder': 'qoder', 'Codex': 'codex', 'Ollama': 'ollama' };

async function askOf(lane) {
  if (lane === 'codebuddy') return (await import('../agents/codebuddy.mjs')).askCodeBuddy;
  if (lane === 'codex') return (await import('../agents/codex.mjs')).askCodex;
  if (lane === 'qoder') return (await import('../agents/qoder.mjs')).askQoder;
  if (lane === 'deepseek') return (await import('../agents/deepseek.mjs')).askDeepSeek;
  if (lane === 'ollama') return (await import('../agents/ollama.mjs')).askOllama;
  return null;
}

export function makeTourneyVerb(ctx) {
  const { EXIT, RESULT, HERE, die } = ctx;
  return async function cmdTourney(args) {
    let a = args.slice();
    const take = (k) => { const o = takeOpt(a, k); a = o.rest; return o.val; };
    const oArms = take('--arms');
    const oParts = take('--parts');
    const oTimeout = take('--timeout');
    const oTest = take('--tests') || take('--test');
    const oLanes = take('--lanes');
    const oModel = take('--model');
    const oTurns = take('--max-turns');
    let stats = false;
    let dry = false;
    let awaitAll = false;
    const switches = [];
    a = a.filter((x) => {
      if (x === '--stats') { stats = true; return false; }
      if (x === '--dry-run') { dry = true; return false; }
      if (x === '--await-all') { awaitAll = true; return false; }
      if (x === '--follow') { switches.push(x); return false; }
      return true;
    });

    // 通道脾气：这是只看账本，不派活、不花钱。
    if (stats) {
      const rows = readLedger(HERE);
      const st = laneStats(HERE);
      console.log(formatLaneStats(st));
      console.log('');
      console.log('  账本：' + rows.length + ' 次锦标赛 · .atw/tourney.jsonl（每次追加，不覆盖）');
      RESULT.data = { contract: TOURNEY_CONTRACT, stats: st, runs: rows.length };
      return EXIT.ok;
    }

    const task = a.join(' ').trim();
    if (!task) {
      return die([
        '用法：atwo tourney "要改成什么" [--tests "node test/x.test.mjs"] [--arms 2-3] [--lanes codebuddy,ollama]',
        '',
        '  同一个任务派 N 路**同时**抢，先过验收（node --check + --tests）的赢，',
        '  其余整份丢掉。每路各在自己的 git worktree 副本里写，主仓库零改动。',
        '  赢家的 patch 只存档，合：git apply <patch>',
        '',
        '  atwo tourney --stats          看每个通道「一次就过」的比例（账本，不派活）',
        '  atwo tourney "..." --dry-run  只打印将派什么',
        '',
        '  与 atwo patch 的区别：patch 的 --parts 是串行（多给几次机会），',
        '  tourney 的 --arms 是并行（几路同时抢，先过先赢）—— 只有并行才省墙钟。',
      ].join(String.fromCharCode(10)), EXIT.usage);
    }

    const arms = clampArms(oArms || oParts || 2);
    const testCmd = oTest ? String(oTest) : null;

    // 通道选择：默认**不同通道**（物种竞争），不是同一通道多开几路（纯冗余）。
    // 冗余也有用（提高一次过率），但它量的不是「谁更靠谱」，所以必须显式 --lanes 才做。
    const { LANE_DEFS } = await import('./lanes.mjs').catch(() => ({ LANE_DEFS: null }));
    const writers = LANE_DEFS ? Object.keys(LANE_DEFS).filter((k) => (LANE_DEFS[k].roles || []).includes('writer')) : ['codebuddy'];
    const ORDER = ['codebuddy', 'qoder', 'deepseek', 'codex', 'ollama'];
    let lanes;
    if (oLanes) {
      lanes = String(oLanes).split(',').map((s) => s.trim()).filter(Boolean).map((s) => LANE_ALIAS[s] || s);
      const bad = lanes.filter((l) => !writers.includes(l));
      if (bad.length) return die('不派活：' + bad.join(' / ') + ' 不能当写手（能写的：' + writers.join(' / ') + '）。这次没有建副本，也没有写盘。', EXIT.usage);
    } else {
      lanes = ORDER.filter((l) => writers.includes(l)).slice(0, arms);
      while (lanes.length < arms) lanes.push(lanes[lanes.length - 1] || 'codebuddy');
    }
    lanes = lanes.slice(0, arms);
    while (lanes.length < arms) lanes.push(lanes[lanes.length - 1]);

    if (dry) {
      console.log([
        '将派 ' + arms + ' 路**同时**抢同一件事 · 验收 ' + (testCmd || '（只做 node --check）'),
        lanes.map((l, i) => '  第 ' + (i + 1) + ' 路：' + l).join(String.fromCharCode(10)),
        '  工作目录：' + arms + ' 份临时 git worktree（主仓库 ' + HERE + ' 不动）',
        '  冠军判定：第一份过了 node --check' + (testCmd ? ' 与 ' + testCmd : '') + ' 的',
        '  任务：' + task.slice(0, 200),
        '（dry-run：没有建副本、没有派活、没有写盘）',
      ].join(String.fromCharCode(10)));
      RESULT.data = { contract: TOURNEY_CONTRACT, dryRun: true, arms, lanes, testCmd };
      return EXIT.ok;
    }

    const armDefs = [];
    for (const lane of lanes) {
      let ask;
      try { ask = await askOf(lane); } catch (err) { return die('通道 ' + lane + ' 加载失败：' + (err && err.message), EXIT.channel); }
      if (typeof ask !== 'function') return die('通道 ' + lane + ' 没有可用的 ask', EXIT.channel);
      armDefs.push({ lane, ask, model: oModel ? String(oModel) : null });
    }

    let r;
    try {
      r = await runTourney({
        cwd: HERE, task, armDefs, testCmd,
        maxTurns: Number(oTurns) || 24,
        timeoutMs: Math.max(60000, Number(oTimeout) || 600000),
        awaitAll,
        onProgress: (ev) => {
          if (ev.phase === 'worktree') console.log('· 第 ' + ev.index + ' 路副本就绪（叠了 ' + ((ev.overlay && ev.overlay.copied) || 0) + ' 个未提交改动）');
        },
      });
    } catch (err) {
      return die('✗ 没成：' + (err && err.message), EXIT.channel);
    }

    console.log(formatTourney(r));
    RESULT.data = {
      contract: TOURNEY_CONTRACT, taskKey: r.taskKey, arms: r.arms,
      winner: r.winner, losers: r.losers, wallMs: r.wallMs, serialMs: r.serialMs, saving: r.saving,
      stillRunning: r.stillRunning, passRate: r.passRate,
    };
    if (r.winner) return EXIT.ok;
    // 全败：全路都是通道错 → 5（不是活干砸了，是门打不开）；否则 4（活干砸了）
    const allChannel = r.losers.length > 0 && r.losers.every((l) => /exception|channel|通道/i.test(String(l.reason)));
    return allChannel ? EXIT.channel : EXIT.accept;
  };
}
