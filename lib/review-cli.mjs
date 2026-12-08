// atwo review —— 对已有的 fanout 目录补做一次父审，可以排进队列用 GUI 通道慢慢跑。
//
// 为什么需要它：GUI 通道（trae/workbuddy/doubao）单窗口独占、一次 28–190s，放在前台会把整条流水线拖住。
// 有它就能「先收产物、立刻继续干活」，把父审当后台作业交给 supervisor（或 atwo pool）去做。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parseChildOutput, buildReviewPrompt, parseReview, VERDICT } from './fanout.mjs';
import { preGateAll, collectRefs } from './pregate.mjs';

// lanes.mjs 会静态拉进各通道的 ask 实现。review 只在真要派父审时用得上它，
// 所以这里懒加载一次并缓存：false 表示这台机器没有 lanes（老版本/裁剪部署），
// 此时退回「只有一条通道」的老行为，绝不假装能换人。
let __lanesCache = null;
async function loadLanes() {
  if (__lanesCache !== null) return __lanesCache || null;
  try { __lanesCache = await import('./lanes.mjs'); } catch { __lanesCache = false; }
  return __lanesCache || null;
}

const GUI_REVIEW_LANES = new Set(['trae', 'workbuddy', 'doubao']);

/**
 * 父审该等多久 —— 与 lib/fanout-run.mjs 的 reviewTimeoutFor 同一套语义。
 * 不直接 import 它：那个模块为跑派活静态拉进 assay/sandbox/snapshot/graph-facts，
 * 只借一个纯函数不值当。代价是两份实现要一起改，所以 test/review_fallback.test.mjs
 * 里有一条守卫：同一组输入，两份实现必须给出同一个数。
 */
export function reviewTimeoutForLane({ lane, source, timeoutMs = 180000, guiFloorMs = Number(process.env.ATWO_GUI_REVIEW_TIMEOUT_MS || 0) || 300000, staticCapMs = Number(process.env.ATWO_STATIC_REVIEW_TIMEOUT_MS || 0) || 90000 } = {}) {
  if (!GUI_REVIEW_LANES.has(lane)) return timeoutMs;
  if (source === 'static') return Math.max(30000, staticCapMs);
  return Math.max(timeoutMs, guiFloorMs);
}

/**
 * 这次补审按什么顺序试通道。
 * 为什么要有链：review 恰恰是专门排给 GUI 慢通道的命令（默认 --timeout 300000），
 * 单窗口独占、一次 28–190s，一条挂掉就整份没结论（review-cli 原先只有一个 ask + 一个 catch）。
 * 只试 3 条：换人是兜底，不是把每条都烧一遍。
 */
export function buildReviewCandidates({ lane, lanes, explicit } = {}) {
  if (Array.isArray(explicit) && explicit.length) return explicit.slice();
  const out = [];
  const push = (l) => { if (l && !out.includes(l)) out.push(l); };
  push(lane);
  if (lane === 'injected' || !lanes) return out;
  const { REVIEW_ORDER = [], laneDef = () => null, laneReady = () => false, isGuiLane = () => false, noGuiWanted = () => false } = lanes;
  // 降级模式（ATWO_NO_GUI=1）：换人链里不排 GUI 通道 —— 没有桌面客户端时它只会白等到超时。
  const killGui = noGuiWanted();
  const order = REVIEW_ORDER.filter((l) => laneDef(l) && (laneDef(l).roles || []).includes('review') && (!killGui || !isGuiLane(l)));
  for (const l of order) {
    if (out.length >= 3) break;
    if (laneReady(l)) push(l);
  }
  return out.length ? out : [lane];
}

/** GUI 通道常不吐 JSON，但会用中文写「child-1 可以收 / child-2 退回」——先宽松捞一遍。 */
export function parseReviewLoose(text, ids) {
  const out = [];
  const s = String(text || '');
  const seen = new Set();
  for (const id of ids) {
    const n = String(id).replace(/^child-/, '');
    const re = new RegExp('(?:' + id + '|child[\\s#-]*' + n + '|第\\s*' + n + '\\s*份)[^\\n]{0,120}?(PASS|ACCEPT|通过|可以收|没问题|REVISE|退回|打回|重做|不能收)', 'i');
    const m = s.match(re);
    if (!m) continue;
    const v = /^(?:PASS|ACCEPT|通过|可以收|没问题)$/i.test(m[1]) ? VERDICT.pass : VERDICT.revise;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, verdict: v, reason: '（从正文里捞出来的，非 JSON 契约）：' + s.slice(Math.max(0, m.index), m.index + 120).replace(/\s+/g, ' '), loose: true });
  }
  return out;
}

/** 从一个 fanout 目录里读回所有 child-*.md（按 id 排序），解析成父审需要的形状。 */
export function readChildren(dir) {
  const abs = path.resolve(dir);
  if (!fs.existsSync(abs)) return { ok: false, reason: 'no-dir: ' + abs, children: [] };
  const ids = fs.readdirSync(abs)
    .filter((n) => /^child-\d+\.md$/.test(n))
    .sort((a, b) => Number(a.match(/(\d+)/)[1]) - Number(b.match(/(\d+)/)[1]));
  if (!ids.length) return { ok: false, reason: 'no-child-artifacts', children: [] };
  const children = ids.map((n) => {
    const o = parseChildOutput(fs.readFileSync(path.join(abs, n), 'utf8'));
    return { id: n.replace(/\.md$/, ''), answer: o.answer, evidence: o.evidence, raw: n };
  });
  return { ok: true, children, dir: abs };
}

/** 纯逻辑：拿现成产物跑一遍机械闸门 + 父审，返回票与要落盘的内容。ask 可注入（测试用）。 */
export async function reviewDir(dir, { ask, lane = 'codebuddy', askFor = null, candidates = null, allowLaneFallback = false, cwd, task = '', note = null, timeoutMs = 300000, perCall = 0, canRead = true, voteRetry = true } = {}) {
  const read = readChildren(dir);
  if (!read.ok) return { ok: false, reason: read.reason, votes: [] };
  if (typeof ask !== 'function') return { ok: false, reason: 'no-ask', votes: [] };
  const rawDir = path.resolve('.'); // 引用核对用当前仓库
  const lanes = await loadLanes();
  let activeLane = lane;   // 换到哪条通道，后面的分片就接着用它 —— 别每片都把死掉的通道再试一遍
  // 默认只在「调用方明确要换人」时才去碰其它通道（allowLaneFallback / 显式 candidates）。
  // 这不是洁癖：注入假 ask 的测试如果用默认值就会静默落到真通道上 —— 2026-11-28 实测过，
  // 一条本该抛错的假 ask 触发了一次真实的 codebuddy 调用（花了额度，还让测试看到真回答）。
  const chain = buildReviewCandidates({ lane: activeLane, lanes: allowLaneFallback ? lanes : null, explicit: candidates });
  const reviewFallbacks = [];
  const askOf = (cand) => {
    if (cand === lane) return ask;
    if (askFor && typeof askFor[cand] === 'function') return askFor[cand];
    if (lanes && typeof lanes.resolveAsk === 'function') return lanes.resolveAsk(cand); // 起不来会抛，交给链记一笔
    throw new Error('没有这个通道的 ask：' + cand);
  };
  const chainNow = () => [activeLane, ...chain.filter((l) => l !== activeLane)];
  const kids = read.children.map((c) => ({ id: c.id, answer: c.answer, evidence: c.evidence }));
  const mech = preGateAll(kids, { cwd: cwd || rawDir });
  const mechVotes = (mech.reviews || []).filter((r) => r && r.verdict && r.verdict !== VERDICT.none);
  // 全被判死了就别调父审（省钱也省时间），但这件事必须说出来 —— 原先只说「父审没回内容」，
  // 让人以为 GUI 通道哑了（2026-11-17 实测：两份都被机械闸门判 REVISE，父审根本没被调用）。
  const skippedLlm = mechVotes.length === read.children.length;
  const already = new Set(mechVotes.map((r) => r.id));
  const need = kids.filter((k) => !already.has(k.id));
  let llmVotes = [];
  let reviewed = 0;
  let rawText = '';
  let voteRetryInfo = null;
  if (need.length) {
    // 一次送几份？默认全送（CLI 通道一次能吃多份，省一次往返）。GUI 通道一份一送：
    // workbuddy 送两份时 303 秒零回答（2026-11-17 实测），送一份 22 秒就回。
    const size = perCall > 0 ? perCall : need.length;
    const chunks = [];
    for (let i = 0; i < need.length; i += size) chunks.push(need.slice(i, i + size));
    const raws = [];
    const reviewChunk = async (slice) => {
      const refsText = collectRefs(slice, { cwd: cwd || rawDir }).text;
      const ids = slice.map((k) => k.id);
      const tries = [];
      let lastErr = null;
      for (const cand of chainNow()) {
        let askCand;
        try { askCand = askOf(cand); } catch (e) {
          tries.push({ lane: cand, why: '通道起不来：' + String((e && e.message) || e).slice(0, 80) });
          lastErr = tries[tries.length - 1].why;
          continue;
        }
        // 提示词按「这一条通道读不读得到仓库」现建：换人之后措辞必须跟着换，不能沿用上一条的。
        const canReadCand = cand === lane ? canRead : (lanes && lanes.laneCanRead ? lanes.laneCanRead(cand) : canRead);
        const prompt = buildReviewPrompt(task || '（补审：原始任务没写在目录里）', slice, note, refsText, '', { canRead: canReadCand });
        // 每条候选用自己的超时：拿上一条的超时去等另一家，等于换个名字继续超时。
        const tmo = cand === lane ? timeoutMs : (reviewTimeoutForLane({ lane: cand, source: 'static', timeoutMs }) || timeoutMs);
        let text = '';
        let errMsg = '';
        try {
          const res = await askCand(prompt, { timeoutMs: tmo });
          text = String((res && (res.text || res.out || res.addedText)) || '');
          if (res && res.ok === false) errMsg = res.err || res.error || '通道返回 ok:false 且没给 err';
        } catch (e) {
          errMsg = '（调用失败：' + ((e && e.message) || e) + '）';
        }
        if (!errMsg && text.trim().length >= 8) {
          if (cand !== activeLane) {
            reviewFallbacks.push({ from: activeLane, to: cand, tried: tries.slice() });
            activeLane = cand;
          }
          return { slice, text, err: null, lane: cand, tries };
        }
        lastErr = errMsg || ('父审回了 ' + text.trim().length + ' 字，不够一条结论');
        tries.push({ lane: cand, why: String(lastErr).slice(0, 120) });
      }
      // 链全试完：把「试过谁、为什么」写进 err —— 否则事后看起来像「没派活」。
      const why = tries.length > 1
        ? '父审换人链全部失败：' + tries.map((t) => t.lane + '（' + t.why + '）').join('；')
        : (lastErr || '父审没给结论');
      return { slice, text: '', err: why, lane: null, tries };
    };
    for (const slice of chunks) {
      const o = await reviewChunk(slice);
      const text = o.err ? ('（' + o.err + '）') : o.text;
      let got = parseReview(text, slice.map((k) => k.id));
      // 严格解析「解出了票但全是 unreviewed」也算没解出来 —— 否则宽松解析永远不会被尝试
      // （GUI 通道常见：答了一大段中文，JSON 契约一个字都没给）。
      const decisive = got.filter((v) => v.verdict && v.verdict !== 'unreviewed');
      if (!decisive.length && text.trim()) {
        const loose = parseReviewLoose(text, slice.map((k) => k.id));
        if (loose.length) got = loose;
      }
      // 只收「原文里真点了名」的票：解析会把不认识的 id 按位置顶上去，
      // 把「它又给了一遍 child-1」错认成 child-2 的结论 —— 给错票比漏票更坏。
      got = got.filter((v) => String(text).includes(String(v.id)));
      llmVotes.push(...got);
      raws.push('### 第 ' + (chunks.indexOf(slice) + 1) + '/' + chunks.length + ' 片（' + slice.map((k) => k.id).join(',') + '）\n' + text);
    }
    // 漏票补问一次（2026-11-28）：父审只回了一半的票，别把剩下那份记成「没人审」。
    // 只补一次、只补漏掉的那几份；一份都没给时不补 —— 那不是「漏」，是这条通道不按契约答，
    // 再问一遍只会把同样的钱再花一次。
    voteRetryInfo = null;
    if (voteRetry) {
      const realIds = new Set(llmVotes.filter((v) => v.verdict && v.verdict !== 'unreviewed').map((v) => v.id));
      const missing = need.filter((k) => !realIds.has(k.id));
      if (missing.length && missing.length < need.length) {
        const o = await reviewChunk(missing);
        const text = o.err ? ('（' + o.err + '）') : o.text;
        let got = parseReview(text, missing.map((k) => k.id)).filter((v) => String(text).includes(String(v.id)));
        const decisive = got.filter((v) => v.verdict && v.verdict !== 'unreviewed');
        if (!decisive.length && text.trim()) {
          const loose = parseReviewLoose(text, missing.map((k) => k.id));
          if (loose.length) got = loose.filter((v) => String(text).includes(String(v.id)));
        }
        if (got.length) {
          llmVotes = llmVotes.filter((v) => !missing.some((k) => k.id === v.id));
          llmVotes.push(...got);
        }
        voteRetryInfo = {
          asked: missing.map((k) => k.id),
          got: got.filter((v) => v.verdict && v.verdict !== 'unreviewed').length,
          lane: o.lane,
          err: o.err || null,
        };
        raws.push('### 补问（漏票：' + missing.map((k) => k.id).join(',') + '）\n' + text);
      }
    }
    reviewed = llmVotes.length;
    rawText = raws.join('\n\n');
  }
  const votes = [...mechVotes, ...llmVotes];
  const body = votes.map((v) => '- ' + v.id + '  ' + v.verdict + (v.reason ? ' —— ' + v.reason : '')).join('\n');
  return {
    ok: true,
    votes,
    mechCount: mechVotes.length,
    llmCount: llmVotes.length,
    skippedLlm,
    rawText,
    lane: activeLane,
    reviewFallbacks,
    voteRetry: voteRetryInfo,
    digest: createHash('sha256').update(JSON.stringify(votes)).digest('hex').slice(0, 16),
    markdown: '# 异步父审\n\n机械闸门 ' + mechVotes.length + ' 票 · 父审 ' + llmVotes.length + ' 票（' + reviewed + '/' + need.length + '）\n\n' + body + '\n',
  };
}

export function makeReviewVerb({ EXIT, RESULT, HERE, die, resolveAsk }) {
  return async function cmdReview(argv) {
    const opt = (n) => {
      const i = argv.indexOf(n);
      if (i < 0) return null;
      const v = argv[i + 1];
      return v && !String(v).startsWith('--') ? v : '';
    };
    const dir = opt('--dir') || opt('--fanout');
    if (!dir) die('用法：atwo review --dir .atw/fanout/<时间戳> [--lane workbuddy] [--task "原任务"]', EXIT.usage);
    const lane = opt('--lane') || 'codebuddy';
    const task = opt('--task') || '';
    const timeoutMs = Number(opt('--timeout')) || 300000;
    // 想要的通道起不来时不再直接退（原先 die channel）：把它当成「换人链第一条失败」，
    // 交给 reviewDir 去 REVIEW_ORDER 里找真能起的那条（2026-11-28）。
    let ask;
    let laneWantedErr = '';
    try {
      ask = resolveAsk(lane);
    } catch (e) {
      laneWantedErr = '这个通道起不来：' + ((e && e.message) || e);
      ask = async () => { throw new Error(laneWantedErr); };
    }
    // GUI 通道（trae/workbuddy/doubao）一份一送：多份提示它们答不出来（实测 workbuddy 303s 零回答）。
    let perCall = 0;
    let laneIsGui = false;
    let canRead = true;
    try {
      const { LANE_DEFS, laneCanRead } = await import('./lanes.mjs');
      const def = LANE_DEFS[lane];
      if (def && def.kind === 'gui') { perCall = 1; laneIsGui = true; }
      // 读不到仓库的通道：提示词改成「只凭内联原文判」，否则它会去 Read 一个看不见的路径。
      canRead = laneCanRead(lane);
    } catch { /* lanes 不可用时按 CLI 处理 */ }
    const r = await reviewDir(dir, { ask, lane, allowLaneFallback: true, cwd: HERE, task, timeoutMs, perCall, canRead });
    if (!r.ok) die('补审没做成：' + r.reason, EXIT.precondition);
    const outMd = path.join(path.resolve(dir), 'REVIEW-ASYNC.md');
    // GUI 通道的文件工具读的是它自己的工作区，不是本仓库：2026-11-17 实测 workbuddy 的
    // 理由是「Read(lib/split.mjs) = File does not exist.、ls -la 仅有 . 与 ..、find 全树无文件」。
    // 那是它核不了，不是产物错 —— 这句话必须跟结论一起落盘，否则读报告的人会把「核不了」当「抓到了」。
    // 2026-11-19 起提示词不再要求它 Read：内联原文已经递过去了，措辞也换成「你没有工具，只凭原文判」。
    // 所以如果它的理由仍然是「文件不存在 / find 全树无文件」，那不是通道限制，是它没照提示词走。
    const guiNote = laneIsGui
      ? '> 注意：' + lane + ' 是 GUI 通道，读不到本仓库 —— 本轮提示词已内联被引行原文，且没有要求它读文件。\n'
        + '> 它的理由是「文件不存在 / ls 只有 . 与 .. / find 全树无文件」时，说明它在按旧方式核（或没读提示词），\n'
        + '> 这种理由只能算「核不了」，不是「产物错」。要确定性核对：CLI 通道（codebuddy，cwd=仓库）或机械闸门。\n\n'
      : '';
    fs.writeFileSync(outMd, guiNote + r.markdown, 'utf8');
    fs.writeFileSync(path.join(path.resolve(dir), 'REVIEW-ASYNC.json'), JSON.stringify({
      lane: r.lane || lane,
      laneWanted: lane,
      laneWantedErr: laneWantedErr || null,
      reviewFallbacks: r.reviewFallbacks || [],
      voteRetry: r.voteRetry || null,
      digest: r.digest,
      votes: r.votes,
    }, null, 2) + '\n', 'utf8');
    // 父审原文必须落盘：workbuddy/glm 那类通道经常「答了但没按契约」，不存原文就只剩「0 票」这个现象，
    // 事后分不清是没给票、解析丢票、还是调用失败（2026-11-17 实测踩过）。
    if (r.rawText) fs.writeFileSync(path.join(path.resolve(dir), 'REVIEW-ASYNC-RAW.md'), '# 父审原文（' + lane + '，' + r.rawText.length + ' 字）\n\n' + r.rawText + '\n', 'utf8');
    RESULT.data = { lane: r.lane || lane, laneWanted: lane, reviewFallbacks: r.reviewFallbacks || [], voteRetry: r.voteRetry || null, digest: r.digest, votes: r.votes, mech: r.mechCount, llm: r.llmCount, wrote: outMd };
    const fbNote = (r.reviewFallbacks && r.reviewFallbacks.length)
      ? '，换人：' + r.reviewFallbacks.map((f) => f.from + '→' + f.to).join('·')
      : '';
    console.log('补审完成（' + (r.lane || lane) + fbNote + '）· 机械 ' + r.mechCount + ' 票 · 父审 ' + r.llmCount + ' 票' + (r.rawText ? '（原文 ' + r.rawText.length + ' 字已落盘 REVIEW-ASYNC-RAW.md）' : (r.skippedLlm ? '（机械闸门已全判，父审没被调用）' : '（父审没回内容）')));
    for (const v of r.votes) console.log('  ' + v.id + '  ' + v.verdict + (v.reason ? ' —— ' + String(v.reason).slice(0, 120) : ''));
    console.log('写入：' + outMd);
    return r.votes.some((v) => v.verdict === VERDICT.revise) ? EXIT.accept : EXIT.ok;
  };
}