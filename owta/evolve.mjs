#!/usr/bin/env node
// owta/evolve.mjs —— 让一个族群为了一个需求进化。
//
//   node owta/evolve.mjs --demand owta/demo/demand.json --gens 5 --pop 4 --lane codebuddy
//
// 三个数决定这次进化算不算数：
//   ascend  末代最好成绩 - 首代最好成绩（必须 > 0）
//   diverge 末代族群分化度（跌到 0.4 以下 = 塌缩成同一个模子 = 训化，不是进化）
//   beat    末代最好成绩 >= demand.baseline（用户的最低要求）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evolve, loadDemand, buildMutatePrompt, extractEdits, applyEdits } from './lib/evolve.mjs';
import { resolveAsk, laneIds } from '../lib/lanes.mjs';
import { laneAt } from './lib/mine.mjs';
import { judgeDifficulty, formatDifficulty, withSample } from './lib/difficulty.mjs';
import { candidateFromBest, writeCandidateSet } from './lib/mg-candidates.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 2026-11-20 真 bug：这里原本是 process.cwd() —— 在仓库根跑进化，会把 CHRONICLE.md、
// .arena/lineage.jsonl、.arena/history/、.arena/best.mjs 全写到仓库根，污染仓库（实测发生）。
// 世界根必须跟着 owta 目录走（owta.mjs 的 WORLD 也是 HERE），否则同一台机器上有两个 .arena。
const ROOT = process.env.OWTA_ROOT || HERE;

function argOf(argv, name, dflt) {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
}

const argv = process.argv.slice(2);
// --json 时 stdout 只留机器可读的那一份；人看的进度改走 stderr。
// 否则 JSON.parse(stdout) 会被「[代 0] 最好…」这行直接炸掉（实测）。
if (argv.includes('--json')) {
  const logToStderr = (...a) => process.stderr.write(a.map(String).join(' ') + String.fromCharCode(10));
  console.log = logToStderr;
}
const demandPath = argOf(argv, 'demand', path.join(HERE, 'demo', 'demand.json'));
const gens = Number(argOf(argv, 'gens', 5));
const pop = Number(argOf(argv, 'pop', 4));
// 多通道分工（2026-11-25）：--lane deepseek,qoder 让不同个体用不同脑子。
// 为什么有用：同一通道的变异会一起卡在同一个局部最优（diverge 上不去），
// 异源变异才有机会跳出；成本不变（还是 pop 次调用），只是换了谁来回。
const lanes = String(argOf(argv, 'lane', 'codebuddy')).split(',').map((s) => s.trim()).filter(Boolean);
const lane = lanes[0];
const dry = argv.includes('--dry');

// 2026-11-19 真 bug：这里原本是 loadDemand(path.dirname(demandPath)) —— 传目录进去就会读回
// 默认的 demand.json，于是 `--demand x/demand-patch.json` 静默变成 `--demand x/demand.json`，整轮实验跑的是另一道题（实测白跑 113s，两代种子分数对不上才发现）。文件路径原样传。
const demand = loadDemand(demandPath);
const L = String.fromCharCode(10);

if (dry) {
  console.log('需求：' + demand.task);
  console.log('判分：' + demand.judge.cmd + '（' + demand.judge.cases + ' 例）');
  console.log('基线：' + demand.baseline);
  console.log('通道：' + lanes.join(' + ') + '（可用：' + laneIds().join(',') + '）');
  console.log('代数：' + gens + ' · 族群：' + pop);
  if (argv.includes('--probe')) console.log('模式：难度探针（真跑 2 代 × 2 个体 · 4 次调用 · 只回答「值不值得开长跑」）');
  process.exit(0);
}

// 每个通道各解析一次；解析不出来的从分工里剔掉，但至少要剩一个，否则不跑。
const askByLane = new Map();
const deadLanes = [];
for (const l of lanes) {
  const a = resolveAsk(l);
  if (a) askByLane.set(l, a); else deadLanes.push(l);
}
const liveLanes = lanes.filter((l) => askByLane.has(l));
if (!liveLanes.length) { console.error('通道 ' + lanes.join(',') + ' 全都不可用'); process.exit(2); }
if (deadLanes.length) console.log('! 这些通道不可用，已从分工里剔除：' + deadLanes.join(',') + '（剩 ' + liveLanes.join(' + ') + '）');
// 个体 i 用哪个通道：轮流发；死通道已剔掉，所以不会叫到不存在的脑子。
const laneOf = (i) => laneAt(liveLanes, i);

// 初始族群：同一份种子 + 六种性情。性情不改代码，只改「怎么想问题」。
const GENE_SETS = [
  { aggression: 0.8, caution: 0.2, curiosity: 0.5, loyalty: 0.5, greed: 0.6, patience: 0.4 },
  { aggression: 0.2, caution: 0.9, curiosity: 0.4, loyalty: 0.7, greed: 0.2, patience: 0.8 },
  { aggression: 0.5, caution: 0.5, curiosity: 0.95, loyalty: 0.4, greed: 0.5, patience: 0.5 },
  { aggression: 0.6, caution: 0.5, curiosity: 0.6, loyalty: 0.9, greed: 0.3, patience: 0.6 },
];

// 难度探针：先用 2 代 × 2 个体（4 次调用）问一个便宜的问题 ——
// 这道题值不值得开长跑？判错的代价是白烧 14 小时。
// 四种判定，只有一种该开长跑，其余三种都在说「别跑了」。
const probe = argv.includes('--probe');
// 探针的默认规模是 2 代 × 2 个体（4 次调用，最便宜的可用样本）。
// 但 4 次的噪声不小：2026-11-20 实测，metrics 题历史上 8 代 × 4 能爬到满分，
// 探针 2 代就报 stuckTried —— 结论方向没错，置信度不够。
// 所以显式给 --gens/--pop 时按给的跑（要更可靠就用 `--probe --gens 3 --pop 4`，12 次），
// 不给才退回 2×2，并且结果里必须写明样本量。
const gensGiven = argv.indexOf('--gens') >= 0;
const popGiven = argv.indexOf('--pop') >= 0;
const realGens = probe ? (gensGiven ? gens : 2) : gens;
const realPop = probe ? (popGiven ? pop : 2) : pop;

const t0 = Date.now();
let pendingTokens = 0;
const res = await evolve({
  root: ROOT,
  // 记账要用真通道名：不传的话 cost.jsonl 里全是 unknown，按赛道算钱就成了空话。
  lane,
  // 多通道分工：记账按「个体 i 实际用的通道」落，成本表才不撒谎。
  laneOf,
  demand,
  gens: realGens,
  pop: realPop,
  genesOf: (i) => GENE_SETS[i % GENE_SETS.length],
  // 探针就是在问「这道题难不难」，经验库说「以前解过」就直接跳过 —— 那不是被测过，那是没测。
  // --no-bank：显式关经验库（融合实验的 off 臂用）。原先只有探针能关，
  // 但报错文案里写着「请带 --no-bank 重跑」—— 说了却没人解析，等于骗人。
  useBank: probe || argv.includes('--no-bank') ? false : true,
  // 记账只在 evolve 内部做，token 从这儿递过去：一次 mutate 可能含多次调用，取完清零。
  takeTokens: () => { const n = pendingTokens; pendingTokens = 0; return n; },
  mutate: async (parentText, feedback, genes, _i, tried) => {
    const prompt = buildMutatePrompt(demand, parentText, feedback, genes, tried);
    // 调试用：把真正发给模型的那段存下来。不然「通没通」只能靠猜，
    // 而「猜通了」和「通了」差着一整轮额度（2026-11-20）。
    if (process.env.OWTA_DEBUG_PROMPT) {
      try {
        const fs = await import('node:fs');
        fs.writeFileSync(String(process.env.OWTA_DEBUG_PROMPT), prompt, 'utf8');
      } catch { /* 调试写盘失败不影响进化 */ }
    }
    // 这个个体用哪个通道（多通道分工时轮流发），失败就退回第一个活着的。
    const myLane = laneOf(_i);
    const myAsk = askByLane.get(myLane) || askByLane.get(liveLanes[0]);
    const r = await myAsk(prompt, { maxTurns: 6 });
    // usage{in,out} 一直没被取，代价就成了 0（实测 365 次调用全记 0 tokens）。
    if (r && r.usage) pendingTokens += (Number(r.usage.in) || 0) + (Number(r.usage.out) || 0);
    // 通道返回的是 {ok, addedText, err} 对象。直接 String() 会得到 '[object Object]'，
    // 然后被当成源码写盘、判 0 分，看起来像「进化失败」其实是我们没取对字段（2026-11-19 踩）。
    if (!r) throw new Error('通道没返回任何东西');
    if (r.ok === false) throw new Error('通道失败：' + (r.err || r.error || '没给原因'));
    const text = r.addedText != null ? r.addedText : (typeof r === 'string' ? r : '');
    if (!text || /^\[object Object\]$/.test(String(text).trim())) throw new Error('通道回话取不出文本');
    if (demand.mutation === 'patch') {
      const edits = extractEdits(text);
      if (!edits) throw new Error('模型没回出 JSON 替换数组');
      const out = applyEdits(parentText, edits);
      const bad = out.applied.filter((a) => !a.ok);
      if (bad.length) throw new Error('替换没装上：' + bad.map((b) => b.why).join('；'));
      if (!out.changed) throw new Error('替换后和父代一模一样（等于没变）');
      return out.text;
    }
    return text;
  },
  onRound: (r) => {
    console.log('[代 ' + r.gen + '] 最好 ' + r.best + ' 中位 ' + r.median + ' 分化 ' + r.diverge + ' 存活 ' + r.survivors.join(',') + (r.stopReason ? '  ← ' + r.stopReason : ''));
  },
});

const secs = ((Date.now() - t0) / 1000).toFixed(1);
console.log('---');
for (const r of res.rounds) console.log('gen ' + r.gen + ' best=' + r.best + ' mean=' + r.mean + ' diverge=' + r.diverge);
console.log('---');
console.log('ascend   ' + res.ascend + '   （>0 才算真的在变强）');
// 梯度：这题值不值得挖。没有 demand.gradient 就报 unknown，不猜 —— 猜一个 verdict 比不报更糟。
try {
  const g = res.gradient || { verdict: 'unknown', gap: null, why: '这道题没有 gradient 数据' };
  console.log('gradient ' + g.verdict + '   ' + (g.why || '') + (g.gap == null ? '' : '（gap ' + g.gap + '）'));
} catch { /* 打不出来不影响主流程 */ }
console.log('diverge  ' + (res.last ? res.last.diverge : '—（这次没跑，经验库直接命中）') + '   （<0.4 就是塌缩，训化不是进化）');
console.log('collapsed ' + res.collapsed);
console.log('beat      ' + res.beatDemand + '   基线 ' + res.baseline);
console.log('耗时 ' + secs + 's · 谱系 ' + res.lineageFile);
// 2026-11-19：产物不再只有 best.mjs。
if (res.factory && res.factory.checked) {
  console.log('出厂   ' + res.factory.passed + ' 过 / ' + res.factory.failed + ' 不过 / ' + res.factory.checked + ' 件送检（满分不等于能用，两个数不一样就是假满分）');
} else if (res.factory && res.factory.skipped) {
  console.log('出厂   没做 —— 这台机器上没有 atwo，owta 单独跑得动，但没人替它验货');
}
console.log('编年史 ' + res.chronicle + '  （' + res.gens + ' 代 · ' + res.rosterSize + ' 份产物，失败者也全在里面）');
console.log('存稿   ' + path.join(ROOT, '.arena', 'history') + '  （每代每人一份，拿 0 分的也在）');
if (res.bestEver && res.bestEver.text) {
  const out = path.join(ROOT, '.arena', 'best.mjs');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, res.bestEver.text, 'utf8');
  console.log('最好产物 ' + out + '（' + res.bestEver.score + ' 分 · 第 ' + res.bestEver.gen + ' 代 · ' + res.bestEver.id + '）');
}
// 探针的活儿到这儿才开始：它要回答的不是「进化了没有」，是「这题值不值得再烧」。
if (probe) {
  if (res.fromBank) {
    console.log('---');
    console.log('难度探针：经验库命中（这道题以前解过），没真跑 —— 探针不认缓存，请带 --no-bank 重跑。');
    process.exit(6);
  }
  const g0 = res.rounds[0] || {};
  const g1 = res.rounds[1] || {};
  // 判定本身在 lib/difficulty.mjs 里 —— 它是纯函数才测得了，散在这里就只能靠真跑四分钟验一次。
  const d = judgeDifficulty(g0.best, g1.best, demand.baseline, res.mutation);
  console.log('---');
  console.log('难度探针：' + realGens + ' 代 × ' + realPop + ' 个体（' + (realGens - 1) * realPop + ' 次调用）· 耗时 ' + secs + 's · ' + g0.best + ' → ' + g1.best + '（需求线 ' + demand.baseline + '）');
  console.log(formatDifficulty(withSample(d, (realGens - 1) * realPop)));
  process.exit(d.verdict === 'fits' ? 0 : 3);
}

// --- MG 接线：把这一轮吐成 atwo 的候选契约，省掉「人手工 cp 最好产物」那一步 ---
const candOut = argOf(argv, 'candidates-out', '');
if (candOut || argv.includes('--json')) {
  const cases = Number(demand.judge && demand.judge.cases) || 1;
  const unit = (demand.judge && demand.judge.file) || '';
  const task = demand.task || path.basename(path.dirname(demandPath));
  const cands = [];
  if (res.bestEver && res.bestEver.text) {
    const c = candidateFromBest({ best: res.bestEver, cases, unit, wallMs: secs * 1000, tokens: res.tokens });
    // 产物落盘：不在 .arena 里留一份「会过期的最好产物」，直接落到候选集旁边。
    // task 是给人读的一句话，不能直接当文件名（实测：路径里塞进整个中文 prompt，mkdir 报 ENOENT）。
    const slug = String(task).replace(/[^\w\u4e00-\u9fa5-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'mine';
    const stem = candOut ? candOut.replace(/\.[^.]+$/, '') : path.join(ROOT, '.arena', 'cand-owta-' + slug);
    c.file = stem + '.mjs';
    fs.mkdirSync(path.dirname(c.file), { recursive: true });
    fs.writeFileSync(c.file, res.bestEver.text, 'utf8');
    cands.push(c);
  }
  const doc = {
    contract: 'atwo-candidates/1',
    task,
    unit,
    // 判官自检从三处取：demand 自己写的 > 命令行给的 > 没有（没有就不给外部判官否决权，如实降级）
    judgeSelfcheck: demand.judgeSelfcheck
      || (argOf(argv, 'judge-ref', '') !== '' && argOf(argv, 'judge-stub', '') !== ''
        ? { ref: Number(argOf(argv, 'judge-ref', 0)), stub: Number(argOf(argv, 'judge-stub', 0)) }
        : null),
    candidates: cands,
  };
  if (candOut) writeCandidateSet({ file: candOut, task, unit, judgeSelfcheck: doc.judgeSelfcheck, candidates: cands });

  // --- 真值登记：只有「满分 + 有外部指纹」才进证词链，且只有带 pin 才敢标 external ---
  const best = cands[0];
  if (best && best.judge && best.judge.total > 0 && best.judge.passed >= best.judge.total) {
    try {
      const W = await import('../lib/witness.mjs');
      const mgRoot = path.join(HERE, '..');           // atwo 侧仓根：证词链跟着仓库走
      const pin = argOf(argv, 'pin', '');
      const v = W.verify(mgRoot);
      if (!v.ok) {
        console.log('证词链是断的（第 ' + v.brokenAt + ' 条：' + v.why + '）—— 不写，先修链');
      } else {
        const ev = W.append(mgRoot, {
          by: pin ? 'external' : 'ai',
          t: 'owta.mine.verified',
          v: {
            // taskId 是给 reconcile 用的桥：mine.mjs 会往 cost.jsonl 里写一行
            // taskId='mine:<unit>' 的成本，两边对上才知道「这条真值花了多少」。
            taskId: 'mine:' + unit,
            key: 'mine:' + task,
            task,
            unit,
            cases: best.judge.passed,
            total: best.judge.total,
            judge: String((demand.judge && demand.judge.cmd) || ''),
            artifact: best.attest.hash,
            lane: lane,
            pin: pin || null,
          },
        });
        console.log('证词链 +1（seq ' + ev.seq + ' · by ' + ev.by + '）' + (pin ? ' ← 带外部指纹' : ' ← 没有 --pin，只能记成 ai，不算真值'));
      }
    } catch (e) {
      // 登记失败不许掀翻整轮：进化本身已经跑完了。
      console.log('证词链没写成：' + String(e && e.message ? e.message : e));
    }
  }
  if (argv.includes('--json')) {
    // 走真 stdout：上面把 console.log 改到了 stderr，机器读的那一份不能跟着走错。
    process.stdout.write(JSON.stringify({ ...doc, lineage: res.lineageFile, gens: res.gens, ascend: res.ascend, beat: res.beatDemand, tokens: res.tokens }, null, 2) + String.fromCharCode(10));
  } else if (candOut) {
    console.log('候选集 ' + candOut + '（' + cands.length + ' 份 · 可直接喂 atwo dispatch --candidates）');
  }
}

process.exit(res.beatDemand ? 0 : 1);
