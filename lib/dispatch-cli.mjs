/**
 * 中间适配层的命令行侧：读表、采观测、算配比、打印。
 *
 * 采集这一层刻意做得「穷」：只认账本里 source=measured 的调用，不猜、不补、不估算。
 * 采不到就报 evidence-none，而不是回一份等权然后装作这是结论。
 */
import fs from 'node:fs';
import path from 'node:path';
import { allocate, killCheck, formatDispatch, arbitrate, formatPick, DISPATCH_CONTRACT, CANDIDATE_CONTRACT } from './dispatch.mjs';
import { auditBatch } from './real-batch.mjs';
import { isUsableMeasure } from './taskcost.mjs';
import * as W from './witness.mjs';

export function tablePath(root) { return path.join(root, 'dispatch', 'weights.json'); }

export function readTable(root) {
  const p = tablePath(root);
  const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (raw.contract !== DISPATCH_CONTRACT) throw new Error('配比表契约不符：' + raw.contract);
  return raw;
}

function readJsonl(p) {
  try {
    return fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    }).filter(Boolean);
  } catch { return []; }
}

/**
 * 采观测。两边各读各的账，谁也不替谁说话。
 * 返回 { observations, sources, gaps } —— gaps 必须原样打给人看，否则「没数据」会被读成「打平」。
 */
// 真值来源：只有「产物里能被机械核对且真对上了」的断言才算一次通过真值。
// 这是当前唯一能机械化拿到的真值代理，不是 Ground —— 名字里写清楚，别让人以为外部真值已经接上了。
// 批次目录名是 20261123-145040，成本账的 taskId 是 fanout-20261123145040：归一成纯数字才能对账。
function normStamp(s) { return String(s || '').replace(/[^0-9]/g, ''); }

export function collectTruth(root, opts = {}) {
  const base = path.join(root, '.atw', 'fanout');
  const truth = new Map();
  const seen = new Set(); // 扫到过的批次（哪怕一条断言都核不动）—— 用来区分「对不上账」和「这批没真值」
  let scanned = 0;
  let noAnchor = 0; // 扫到但一条可核断言都没有的批次（A1「强制」之后这是契约违规，不是运气）
  if (!fs.existsSync(base)) return { truth, seen, scanned, noAnchor, note: '没有 .atw/fanout，真值代理为空' };
  const dirs = fs.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  for (const name of dirs) {
    const full = path.join(base, name);
    let r = null;
    try { r = auditBatch(full, { root }); } catch { continue; }
    scanned += 1;
    const key0 = normStamp(name);
    seen.add(key0);
    const tot = r && r.totals;
    // 「有东西可核」= 有能对上账的自述断言，或至少有一条落地的「文件:行」引用。
    // 后者是 A1 之后的新口径：引用本身就是可核事实，不该被算成「什么都没有」。
    if (!tot || (!(tot.checked > 0) && !(Number(tot.citationsOk) > 0))) { noAnchor += 1; continue; }
    const key = key0;
    const prev = truth.get(key) || { consistent: 0, checked: 0, citations: 0, citationsOk: 0, batches: [] };
    prev.consistent += Number(tot.consistent) || 0;
    prev.checked += Number(tot.checked) || 0;
    // A1（2026-11-29 用户拍板「强制」）：引用不是装饰 —— 这一批没有任何可核引用，真值一律记 0。
    prev.citations += Number(tot.citations) || 0;
    prev.citationsOk += Number(tot.citationsOk) || 0;
    prev.batches.push(name);
    truth.set(key, prev);
  }
  return { truth, seen, scanned, noAnchor, note: null };
}

export function gather(root, opts = {}) {
  const observations = [];
  const sources = [];
  const gaps = [];

  // atwo 侧：成本账。族用 kind（fanout-child / fanout-review / patch-child …）。
  const cost = readJsonl(path.join(root, 'memory', 'cost.jsonl'));
  const measured = cost.filter((c) => isUsableMeasure(c));
  const t = collectTruth(root, opts);
  if (t.truth.size) {
    sources.push('atwo:.atw/fanout(真值代理 ' + t.truth.size + ' 批可核 / 扫了 ' + t.scanned + ')');
  } else if (t.scanned) {
    gaps.push('扫了 ' + t.scanned + ' 批产物，没有一批的断言能被机械核对（其中 ' + Number(t.noAnchor || 0) + ' 批连一条「文件:行」都没有）—— verified 拿不到；A1 已把引用改成契约强制（lib/fanout.mjs 的子会话格式段）');
  }
  let paired = 0;
  let truthless = 0;
  let unlinked = 0;
  if (measured.length) {
    sources.push('atwo:memory/cost.jsonl(measured ' + measured.length + '/' + cost.length + ')');
    for (const c of measured) {
      const key = normStamp(c.taskId);
      const hit = t.truth.get(key) || null;
      if (hit) paired += 1;
      else if (t.seen.has(key)) truthless += 1; // 批次在盘上，但产物里没有一条断言能核
      else unlinked += 1; // 连批次都找不到 —— 账记在别处（army / patch / 历史 UTC 批次号）
      observations.push({
        family: String(c.kind || 'unknown'),
        tool: 'atwo',
        task: String(c.taskId || ''),
        wallMs: Number(c.ms) || 0,
        tokens: (Number(c.tokensIn) || 0) + (Number(c.tokensOut) || 0),
        // 真值只认「产物里核对上了的断言数」，且只按批次归属到整批，不拆到单次调用。
        // A1 之后多一道门：这一批连一条「文件:行号」都没有，就把真值按 0 算，不拿它去加权重。
        verified: hit && Number(hit.citationsOk) > 0 ? Number(hit.consistent) || 0 : 0,
        source: hit ? 'external' : 'measured',
      });
    }
    if (truthless) gaps.push('有 ' + truthless + ' 条成本记录对应的批次在盘上，但产物里一条断言都核不动 —— 有代价、没真值');
    if (unlinked) gaps.push('有 ' + unlinked + ' 条成本记录的批次号在 .atw/fanout 里找不到（army/patch 或改造前的 UTC 批次号）');
    if (paired) gaps.push('真值代理是「产物自报且能被机械核对」的断言数（' + paired + ' 条成本记录配上批次）—— 不是 Ground 外部真值');
  } else {
    gaps.push('atwo 账本里没有 source=measured 的记录（' + cost.length + ' 条全为 estimated/unknown）');
  }

  // owta 侧：世界目录里每轮的行动记录。只用外部指定 root，不去猜哪个世界。
  const owtaRoot = opts.owtaRoot || process.env.OWTA_ROOT || null;
  if (!owtaRoot) {
    gaps.push('没有指定 owta 世界（--owta-root 或 OWTA_ROOT）—— owta 侧零观测');
  } else {
    // owta 侧的代价账：每轮一条（墙钟 + 动作数 + clueRight）。
    // clueRight 是世界侧唯一硬的真值代理（答案就在文件里，答对可机械核对）。
    const costLog = path.join(owtaRoot, 'o', 'ledger', 'cost.jsonl'); // 世界内容在 <root>/o 下
    const rounds = readJsonl(costLog);
    if (rounds.length) {
      const world = path.basename(path.resolve(owtaRoot));
      sources.push('owta:' + costLog + '(' + rounds.length + ' 轮)');
      for (const r of rounds) {
        observations.push({
          family: 'world',
          tool: 'owta',
          // 任务键带世界名：两个不同世界跑的不是同一件事，直接配对等于把两次不同的实验当 A/B。
          task: world + '#r' + (Number(r.round) || 0),
          wallMs: Number(r.wallMs) || 0,
          tokens: 0, // owta 侧不采 token —— 如实填 0，并在降级里点名
          verified: Number(r.clueRight) || 0,
          source: 'external',
        });
      }
      gaps.push('owta 侧 token 未采（记 0）—— 它的单位代价只算墙钟，跨工具比时对 owta 不利');
    } else {
      gaps.push('owta 世界没有 ledger/cost.jsonl（' + costLog + '）—— 先跑一轮 run-world 才会记');
    }
    const hist = path.join(owtaRoot, 'o', 'ledger', 'history.log');
    if (!readJsonl(hist).length) gaps.push('owta 世界账本读不到：' + hist);
  }

  return { observations, sources, gaps };
}

/**
 * 读候选集（选择与整合的输入）。候选由「测量」这一步产出，本层只读不造。
 * 契约不符直接抛 —— 静默兼容会让「格式悄悄变了」变成「结论悄悄变了」。
 *
 * 一份候选长这样（字段可以缺，缺 = unknown，不许被读成通过）：
 *   { who:'atwo'|'owta', file:'lib/x.mjs',
 *     mech:{compile:true,test:true,ext:true},
 *     tri:{value:1,confidence:0.99},
 *     meter:{verified:6,wallMs:12000,tokens:9000,bytes:1616,deps:2},
 *     attest:{hash:'…',ok:true} }
 */
export function readCandidates(file) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (raw.contract !== CANDIDATE_CONTRACT) throw new Error('候选集契约不符：' + raw.contract + '（要 ' + CANDIDATE_CONTRACT + '）');
  if (!Array.isArray(raw.candidates)) throw new Error('候选集缺 candidates 数组');
  return raw;
}

/** 选择与整合：择优 + 两两整合建议。judgeSelfcheck 没给就不许用外部判官行使否决权。 */
export function pickRun(opts = {}) {
  const raw = readCandidates(opts.file);
  // 门槛只从契约读；读不到就用 pick 自带的（候选文件是人写的，可 diff），再不济才用内置默认。
  let minGap = raw.judgeMinGap;
  if (!Number.isFinite(Number(minGap))) {
    try {
      const root = opts.root || process.cwd();
      const c = JSON.parse(fs.readFileSync(path.join(root, 'vm', 'oracle-contract.json'), 'utf8'));
      minGap = c && c.dispatch ? c.dispatch.judgeMinGap : undefined;
    } catch { minGap = undefined; }
  }
  const res = arbitrate(raw.candidates, {
    judgeSelfcheck: opts.judgeSelfcheck || raw.judgeSelfcheck,
    minGap: Number.isFinite(Number(minGap)) ? Number(minGap) : undefined,
    compose: opts.compose !== false,
  });
  // 采纳即落证词链（2026-11-30 第 22 轮）：只说「采纳了」而不留证，等于没有出处。
  // --pin 给了外部判官来源 → by:'external'；否则 by:'ai'（自证与外部认证必须分得开）。
  try {
    const pick = res && res.pick;
    if (pick) {
      const pin = String((opts.pin !== undefined && opts.pin !== null) ? opts.pin : '') || '';
      const WROOT = (typeof root !== 'undefined' && root) ? root : process.cwd();
      W.verify(WROOT);
      W.append(WROOT, {
        by: pin ? 'external' : 'ai',
        t: 'atwo.dispatch.adopted',
        v: {
          key: pin,
          task: String(pick || ''),
          unit: String((res && res.file) || ''),
          cases: Number(res.ordered[0].verified) || 0,
          cost: Number(res.ordered[0].unit) || 0,
          pin,
        },
      });
    }
  } catch (e) {
    // 记账失败不影响采纳本身，但必须说出来
    try { console.error('! 证词链写入失败（采纳仍然有效）：' + (e && e.message ? e.message : e)); } catch {}
  }
  return res;
}

export { formatPick };

export function run(root, opts = {}) {
  const table = readTable(root);
  const g = gather(root, opts);
  const r = allocate(g.observations, { judge: opts.judge, cut: opts.cut, minPairs: opts.minPairs });
  const k = opts.rows ? killCheck(opts.rows, { minGain: opts.minGain }) : null;
  return { ok: true, contract: DISPATCH_CONTRACT, table: { version: table.version, families: table.families }, gathered: g, allocate: r, kill: k };
}

export { formatDispatch };