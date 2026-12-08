// lib/lanes.mjs —— 编队层：把「谁去干这一路」从代码里抽出来，变成可探测、可编排的表。
//
// 编队的三条硬约束（实测得来，不是设计偏好）：
//   1) 能真并行的只有 CLI/HTTP 通道；GUI 通道（trae/workbuddy/doubao）单窗口独占，parallel=1。
//   2) 通道质量不同：给一件机械活开 6 路本地 8B，比开 3 路云端慢；给一件要判断的活开本地，等于没审。
//   3) 通道可用性会变（服务没跑 / CLI 起不来 / 额度耗尽）→ 必须真探测，不能按「配置里有」就当能用。
import fs from 'node:fs';
import path from 'node:path';
import { rankByHealth } from './lane-health.mjs';
import { askCodeBuddy } from '../agents/codebuddy.mjs';
import { askQoder, probeQoder } from '../agents/qoder.mjs';
import { askOllama, probeOllama } from '../agents/ollama.mjs';
import { askDeepSeek, probeDeepSeek } from '../agents/deepseek.mjs';
import { askCodex, probeCodex } from '../agents/codex.mjs';

/**
 * parallel 来自实测：codebuddy 12 路时单路由 4.85s 涨到 11.05s、吞吐停在 0.96/s，所以取 6。
 * role：writer 可以出产物，review 只适合当评审（GUI 通道写文件容易和父会话抢同一窗口）。
 */
/**
 * GUI 通道的 ask 用**懒加载**包一层：import 时不碰 CDP，第一次调用才连。
 * 为什么必须接上来（2026-11-16）：父审一直是 codebuddy —— 主力也是 codebuddy，
 * 等于自己审自己。异源评审是这套系统唯一能拿到「不同厂商的语料」的地方，
 * 通道在编队表里却 ask=null，等于把这条路堵死了。
 * 返回形状与 codebuddy 对齐（{addedText, ...}），所以父审不需要知道对面是谁。
 */
/**
 * 占位回答：GUI 通道（Trae 尤其）会在答案还没出来时先把界面上那句「思考中」当答案返回。
 * 2026-11-17 实测：父审通道给 trae，REVIEW-RAW.md 全文 9 字节 = 「思考中」，
 * 于是两条票被记成「父会话没有对这条给票」—— 真正原因是通道没答完，不是父审漏答。
 * 这种「看起来像答案的界面文案」必须在这里拦掉：宁可报通道失败，也不能让它冒充判定。
 */
const PLACEHOLDER_RE = /^(?:思考中|正在思考|正在生成|生成中|Thinking|Analyzing|…|\.{2,})$/i;
export function looksPlaceholder(text) {
  const s = String(text == null ? '' : text).replace(/[\s\u200b~]+/g, '').trim();
  return s === '' || PLACEHOLDER_RE.test(s);
}

/**
 * 通道错误文案：GUI 通道把「服务端出错」当正常回答返回。
 * 2026-11-17 实测 WorkBuddy 当父审，整份输出是「抱歉，发生未知错误暂无响应。您可以稍后再试，
 * 或尝试新建任务、切换模型。 / Kimi-K3.1-Pro」—— 解析器当成「没给票」，于是两条票被记成
 * 「父会话没有对这条给票」。真正原因是通道没答，必须报通道失败。
 * 只认短文本 + 开头短语：长回答里出现「抱歉」是正常表达，不能一刀切。
 */
/**
 * 未完成：GUI 通道会先把半截答案吐出来，尾巴上挂着界面状态。
 * 2026-11-17 实测 WorkBuddy 当父审，正文是「读取 reviewer-ledger.mjs / [ / 生成回复中 / 已消耗 6.22」
 * —— JSON 数组只写了开头就断了，解析器得到 0 条票。这不是它不会审，是我们读得太早。
 */
const INCOMPLETE_RE = /(?:生成回复中|正在生成|正在搜索|正在读取|已消耗\s*[\d.]+)/;
export function looksIncomplete(text) {
  const s = String(text == null ? '' : text);
  if (!s) return false;
  if (INCOMPLETE_RE.test(s)) return true;
  // 括号不闭合也是「还在写」的强信号（只判数量，不解析内容）
  const opens = (s.match(/[\[{]/g) || []).length;
  const closes = (s.match(/[\]}]/g) || []).length;
  return opens > closes;
}

/**
 * 只回了过程状态：GUI 通道在「思考 + 搜代码」阶段会把界面行当正文吐出来。
 * 2026-11-17 实测 WorkBuddy 当父审，两次都只回：
 *   「正在搜索代码 EXIT / 已消耗 5.56 / 我嘞个豆，这题有点东西」
 * 里面一处判定都没有。把它当答案 → parseReview 得 0 票 → 记账成「父审弃权」，
 * 实际是「我们读得太早」。判据：剥掉状态行与纯数字后剩不下实质内容，且不含任何判定词。
 */
const STATUS_LINE_RE = /^(?:正在|已消耗|已思考|已读取|正在读取|正在搜索|搜索|读取|让我|我嘞|稍等|思考|Thinking|Analyzing)/i;
const VERDICT_WORD_RE = /(?:PASS|REVISE|ACCEPT|通过|退回|打回|重做|不能收|可以收|没问题)/i;
export function looksStatusOnly(text) {
  const s = String(text == null ? '' : text);
  if (!s.trim()) return false;
  if (VERDICT_WORD_RE.test(s)) return false;
  const lines = s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // 2026-11-29 实测（对听话的模型罚款，第 2 例）：探活 prompt 是「只回两个字：收到」，
  // 通道照办回了「收到」—— 剥掉状态行后剩 2 字 < 12，被判成「只回了过程状态」，
  // 于是 spot 里 workbuddy / doubao 永远是 0% 活率，而它们其实答得好好的。
  // 判据本该判的是「整段都是界面过程行」，不是「答案很短」：
  // 没有任何一行像过程状态 → 这只是一条短回答，放行。
  // 判据锚在「有没有界面状态行」上，而不是「长度够不够」：
  //   · 一条状态行都没有 → 这段文字不是界面行，只是一条短回答（「收到」「ok」「1」都算），放行；
  //   · 有状态行时，纯数字行当作进度数字（「已消耗 / 5.56」）一起剥掉，剥完剩下不到 12 字才算「只回过程状态」。
  // 纯数字行不能单独当证据：问「1+1」答「2」是正确答案，把它判成过程状态就是又一次罚款。
  const isStatusLine = (l) => STATUS_LINE_RE.test(l);
  const isNumLine = (l) => /^\d+(?:\.\d+)?$/.test(l);
  if (!lines.some(isStatusLine)) return false;
  const rest = lines.filter((l) => !isStatusLine(l) && !isNumLine(l));
  return rest.join('').length < 12;
}

const CHANNEL_ERROR_RE = /^(?:抱歉|对不起|很抱歉|发生未知错误|未知错误|服务繁忙|服务器繁忙|请求失败|网络异常|网络错误|no response|unknown error)/i;
export function looksChannelError(text) {
  const s = String(text == null ? '' : text).trim();
  if (!s) return false;
  if (s.length > 120) return false;   // 120 字以上的「抱歉…」是正常表达（真评审常这么开头），不是通道错误
  return CHANNEL_ERROR_RE.test(s);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 把「通道为什么没干活」分成几类，因为不同类型的正确反应完全相反：
 *   auth403 / quota —— 再试一百次也不会好，换通道；重试只会烧时间并污染健康度
 *   timeout       —— 换更小的活或加时限后重试一次（agent 慢不等于它坏了）
 *   empty         —— 回了但没内容：可能是读太早（GUI 还在生成），重试一次并等更久
 *   net           —— 连接层失败：重试一次，仍失败才记死
 * 这条分级的价值：以前一律当「失败」，于是 403 也被 `looksBroken` 记进健康度，
 * 把「配额用尽」误读成「这个通道能力差」——账本从此撒谎。
 */
export function classifyChannelError(input) {
  const s = String(input == null ? '' : input).trim();
  if (!s) return { kind: 'empty', retryable: true, maxRetries: 1, why: '通道没有返回任何内容（可能读得太早）' };
  // 先排除「这是正常回答」：真评审里常出现 withHardTimeout / 超时 这些词，
  // 按关键词硬判会把一条 PASS 判成「通道超时」，然后我们重试到天荒地老。
  if (VERDICT_WORD_RE.test(s)) return { kind: 'unknown', retryable: false, maxRetries: 0, why: '带判定词，是正常回答' };
  if (/\b(?:403|401)\b|forbidden|unauthor|permission denied|no access|不(?:可用|被允许)|没有权限/i.test(s)) {
    return { kind: 'auth403', retryable: false, maxRetries: 0, why: '鉴权或权限被拒，重试无意义' };
  }
  if (/RISK_DEPENDENCY_UNAVAILABLE|\b429\b|quota|exceeded|额度|配额|用尽|限流|rate.?limit|too many requests/i.test(s)) {
    return { kind: 'quota', retryable: false, maxRetries: 0, why: '配额或限流，换通道而不是重试' };
  }
  if (/超时|timeout|timed out|没有返回|未返回|ETIMEDOUT/i.test(s)) {
    return { kind: 'timeout', retryable: true, maxRetries: 1, why: '超时：通道可能只是慢，缩小题或加时限后重试一次' };
  }
  if (/fetch failed|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket hang up|网络|network/i.test(s)) {
    return { kind: 'net', retryable: true, maxRetries: 1, why: '连接层失败，重试一次' };
  }
  if (looksChannelError(s) || looksStatusOnly(s)) {
    return { kind: 'empty', retryable: true, maxRetries: 1, why: '回了套话或过程状态，没有实质内容' };
  }
  return { kind: 'unknown', retryable: false, maxRetries: 0, why: '不像通道错误（可能是正常回答）' };
}

/** 一次失败之后该做什么：换通道 / 重试一次 / 原样接受。 */
export function nextLaneAction(failure) {
  const c = failure && failure.kind ? failure : classifyChannelError(failure);
  if (c.kind === 'unknown') return { action: 'accept', why: '不是通道错误，按答案处理' };
  if (!c.retryable) return { action: 'switch', why: c.why };
  return { action: 'retry', retries: c.maxRetries, why: c.why };
}

/**
 * 硬超时：适配层不认 timeoutMs 时，这一层负责到点就认输。
 * 为什么必须在外面兜：2026-11-17 实测 workbuddy 探活 120s 不返回，
 * 而 probeReviewer 传下去的 timeoutMs 只到适配层 —— 它不理会就等于没有超时。
 */
export function withHardTimeout(promise, ms, label = '通道') {
  const limit = Number(ms);
  if (!(limit > 0)) return promise;
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, addedText: '', err: label + ' 在 ' + limit + 'ms 内没有返回（硬超时）' });
    }, limit);
    Promise.resolve(promise).then((v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(v);
    }).catch((e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, addedText: '', err: label + ' 抛错：' + String(e && e.message || e) });
    });
  });
}
const lazyAsk = (loader, name = '通道') => async (prompt, opts = {}) => {
  const fn = await loader();
  const once = async () => {
    const r = await fn(prompt, opts);
    return r && typeof r === 'object' ? r : { addedText: String(r == null ? '' : r) };
  };
  const limit = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : Number(process.env.ATWO_LANE_TIMEOUT_MS || 180000);
  let out = await withHardTimeout(once(), limit, name);
  // 硬超时不是「占位」——它已经明确失败了，别再等 15s 重试一次（那是双重浪费）。
  if (out && out.ok === false && /硬超时/.test(String(out.err || ''))) return out;
  // 占位只重试一次：GUI 通道常常「先答一句思考中、稍后才把答案吐出来」。
  // 重试一次能救回大多数情况；再拿不到就是通道真坏了，报失败比编一个判定强。
  // 重试时把静默窗口拉长：GUI 通道「思考中」的停顿常超过适配层默认的 3.5s，
  // 太短会把过程状态当成「答案已稳定」提前交卷（2026-11-17 实测两次都这样）。
  const guiOpts = { ...opts, settleMs: Math.max(Number(opts.settleMs) || 0, Number(process.env.ATWO_LANE_SETTLE_MS || 12000)) };
  const onceGui = async () => {
    const r = await fn(prompt, guiOpts);
    return r && typeof r === 'object' ? r : { addedText: String(r == null ? '' : r) };
  };
  if (looksPlaceholder(out.addedText) || looksIncomplete(out.addedText)) {
    // GUI 通道（尤其 WorkBuddy）会把半截答案连着「生成回复中」一起返回。
    // 默认等到 15s：实测它写完一段还要再花几秒收尾，6s 不够。
    await sleep(Number(process.env.ATWO_LANE_PLACEHOLDER_WAIT_MS || 15000));
    out = await withHardTimeout(onceGui(), limit, name);
  }
  // 只回了过程状态 → 再给它一次机会（换长静默窗口重问），两次都不给结论就如实报失败。
  if (looksStatusOnly(out.addedText)) {
    await sleep(Number(process.env.ATWO_LANE_PLACEHOLDER_WAIT_MS || 15000));
    out = await withHardTimeout(onceGui(), limit, name);
    if (looksStatusOnly(out.addedText)) {
      return {
        ...out, ok: false,
        err: '通道只回了过程状态（' + String(out.addedText || '').replace(/\s+/g, ' ').trim().slice(0, 60) + '），没有给出结论',
      };
    }
  }
  if (looksPlaceholder(out.addedText)) {
    return {
      ...out, ok: false,
      err: '通道返回的是界面占位文案（' + String(out.addedText || '').trim() + '），不是答案',
    };
  }
  // 通道失败原因必须能被上层看到：各适配层的字段名不统一（codex 用 error，其他人用 err），
  // 不归一就会出现「通道返回 ok:false 且没给 err」——排障时等于什么都没说。
  // 2026-11-18 实测：codex 明明返回「codex CLI 不存在：…」，父审退回行却只写「没给 err」。
  if (out && out.ok === false && !out.err && out.error) out = { ...out, err: String(out.error) };

  if (looksChannelError(out.addedText)) {
    return {
      ...out, ok: false,
      err: '通道返回的是错误文案（' + String(out.addedText || '').trim().slice(0, 80) + '），不是答案',
    };
  }
  return out;
};
const askTraeLane = lazyAsk(async () => (await import('../agents/trae.mjs')).askTrae, 'trae');
const askWorkbuddyLane = lazyAsk(async () => (await import('../agents/workbuddy.mjs')).ask, 'workbuddy');
const askDoubaoLane = lazyAsk(async () => {
  const m = await import('../agents/doubao.mjs');
  return m.ask || m.askDoubao;
});
// 千问办公（2026-12-05 新接）：任务型 GUI，CDP 9234，实测「只回两个字：丙丁」16.3s /「1+1」10.8s。
const askQwenLane = lazyAsk(async () => (await import('../agents/qwen.mjs')).ask, 'qwen');

// canRead = 这个通道能不能读到**本仓库**的文件。
// 只有 CLI 通道（子进程跑在仓库根下，有 Read 工具）是真的能读。
// GUI 通道虽然也有「读文件」动作，但读的是它自己那个工作区 —— 2026-11-19 实测：
// 把本仓库路径递给 workbuddy 父审，它读不到，回「请提供文件内容」或凭印象认可。
// HTTP 通道（ollama / deepseek）根本没有工具。
// 这个字段只影响父审提示词怎么写「核对」那一段，不影响能不能被派活。
export const LANE_DEFS = {
  codebuddy: { id: 'codebuddy', kind: 'cli', parallel: 6, quality: 3, cost: 'quota', roles: ['writer', 'review'], canRead: true, ask: askCodeBuddy },
  codex: { id: 'codex', kind: 'cli', parallel: 6, quality: 3, cost: 'quota', roles: ['writer', 'review'], canRead: true, ask: askCodex },
  // 2026-12-02 纠正：trae 的「能读」指我能读到它的答案（p.markdown-p），不是它能读我们的仓库。
  // GUI 的 Read 工具在它自己的工作区里，读不到本仓 → canRead 必须 false（test/review_no_read 早就这么断言）。
  trae: { id: 'trae', kind: 'gui', parallel: 1, quality: 2, cost: 'free', roles: ['review'], canRead: false, ask: askTraeLane },
  workbuddy: { id: 'workbuddy', kind: 'gui', parallel: 1, quality: 2, cost: 'free', roles: ['review'], canRead: false, ask: askWorkbuddyLane },
  // 2026-12-04 实测（同一问题「只回四个字：能听到吗」）：doubao 7.6s / workbuddy 13.9s /
  // trae 46.2s（且会「换模型失败 → 45s 无回合 → 自动开新对话重发」）。codebuddy 对照 6.5s。
  // 即「GUI 慢」这个印象只对 trae 成立，doubao 与 codebuddy 差 1.1 秒。
  // doubao quality 2 → 2.5：短板只剩 canRead=false，而父审侧已有内联原文 + 仓库地图兜住。
  doubao: { id: 'doubao', kind: 'gui', parallel: 1, quality: 2.5, cost: 'free', roles: ['review'], canRead: false, ask: askDoubaoLane },
  // 千问办公（QwenWorkCN）2026-12-05 接上：GUI、单窗口、不能读本仓库。
  // 它和豆包/WorkBuddy 一样是「免费的第二意见」，只能当父审，不能当写手（GUI 写文件会跟同一窗口抢）。
  qwen: { id: 'qwen', kind: 'gui', parallel: 1, quality: 2.5, cost: 'free', roles: ['review'], canRead: false, ask: askQwenLane },
  ollama: { id: 'ollama', kind: 'http', parallel: 4, quality: 1, cost: 'free', roles: ['writer', 'review'], canRead: false, ask: askOllama },
  // 第二父审（2026-11-17）：官方 API，不受 GUI 菜单/端口/会话条数影响，且天然异源。
  // 2026-11-18 实测：deepseek 当父审时整跑挂住 5 分钟以上没返回（capMs 也没兜住）—— 未查明前不加进 REVIEW_ORDER 首选。
  deepseek: { id: 'deepseek', kind: 'http', parallel: 4, quality: 3, cost: 'api', roles: ['writer', 'review'], canRead: false, ask: askDeepSeek },
  // 2026-11-19 新接：Qoder CLI CN。形态跟 codebuddy 一样（-p / --permission-mode / --tools），
  // 所以能给 writer 角色；未登录时探活 false，绝不冒充可用。
  // 2026-11-20：qoder（Qwen Work CN 的 qoderclicn.exe）是免费通道 —— cost 记 free。
  // 写成 quota 会让 budget.check() 把它当有限额的通道拦下来，白限自己的速（用户已确认免费）。
  qoder: { id: 'qoder', kind: 'cli', parallel: 3, quality: 3, cost: 'free', roles: ['writer', 'review'], canRead: true, ask: askQoder },
};

/**
 * 这条通道能不能读到本仓库。未知通道按「读不到」算 —— 宁可让它按内联原文判，
 * 也不要它凭空去 Read 一个它看不见的路径。
 */
/**
 * 通道标识 = 通道 或 通道:模型。
 *
 * 为什么要带模型（2026-11-24）：这台机器上真正具备「能读源码 + 能说出位置」的只有 GUI 三通道，
 * 而 GUI 每个窗口可以钉不同模型 —— 不把模型写进标识，多开就只是「同一个模型的多个副本」，
 * 一致不等于可信（国产模型训练语料高度重叠）。异源要能落到具体模型上，不能只落在厂商名上。
 *
 * 冒号后面没写模型时 model 为 null（表示用这个通道的默认模型），不是空字符串。
 */
export function parseLane(spec) {
  const raw = String(spec == null ? '' : spec).trim();
  const i = raw.indexOf(':');
  if (i < 0) return { channel: raw, model: null, spec: raw };
  const channel = raw.slice(0, i).trim();
  const model = raw.slice(i + 1).trim();
  return { channel, model: model || null, spec: raw };
}

/** 把 通道:模型 归一成 LANE_DEFS 里的真通道名（含别名）；认不出返回 null。 */
export function normalizeChannel(spec) {
  const { channel } = parseLane(spec);
  return resolveLaneId(channel);
}

/** 取通道定义。接受 通道 或 通道:模型；认不出返回 null（不猜、不退回默认通道）。 */
export function laneDef(spec) {
  const id = normalizeChannel(spec);
  return id ? LANE_DEFS[id] : null;
}

export function laneCanRead(id) {
  const def = laneDef(id);
  return !!(def && def.canRead === true);
}

/**
 * 按 id 取 ask。取不到就抛（调用方必须看见），不静默退回 codebuddy ——
 * 静默退回正好制造「以为异源、其实同源」这种最难查的假象。
 */
/**
 * sync 判「这条通道在静态层面值不值得一试」——只排掉**明知不可用**的，不做真探活（探活贵）。
 * 2026-11-18 实测：静态挑选默认落到 codex，而本机 codex app-server 初始化被拒（os error 5），
 * 每次干净 clone 的第一次 fanout 都要白等 5s 才退回主力。
 * GUI 通道不探（探活要碰用户窗口，成本远大于收益）→ 一律 true，起不来由退回机制兜。
 */
export function laneReady(spec, role = 'review') {
  const id = normalizeChannel(spec);
  const def = id ? LANE_DEFS[id] : null;
  if (!def) return false;
  if (id === 'codex') {
    const p = probeCodex();
    return !!p.available && String(process.env.CODEX_LANE || '') === '1';
  }
  // ollama 要 HTTP 探活才能判，sync 层不赌它：8B 当父审编过引文（2026-11-17 实测）。
  if (id === 'ollama') return false;
  // HTTP 直连通道没有 Read 工具。**当父审**要核对「文件:行」，它物理上读不到源码，
  // 只能凭我们递过去的片段猜 —— 给不出可核对理由的父审等于没审（还会把结论拖进 unreviewed）。
  // 2026-11-18 实测：deepseek 当父审时整跑挂住 5 分钟以上，没有返回（capMs 也没兜住）。
  //
  // 2026-11-29 修：上面这条只否掉了「父审」，不该连「写手」一起否。
  // 写手不需要 Read —— 它只输出文字；要给它看源码就走 --inline-files 内联。
  // 证据：`atwo spot --all` 实测 deepseek 5/5 活、中位 453ms（8 条通道里最快，codebuddy 是 8.5s）。
  // 一刀切把 role 判死 = 放着最快的通道不用，然后 codebuddy 吃满 81.7% 的调用。
  // 默认 role 取 'review'（最严），要放开必须显式说 'writer' —— 不指明角色的调用点按老口径处理。
  if (def.kind === 'http') return role === 'writer';
  return true;
}

export function resolveAsk(laneId) {
  const { channel, model } = parseLane(laneId);
  const id = String(channel || '').trim();
  if (!id) throw new Error('resolveAsk：没有通道 id');
  const def = LANE_DEFS[id];
  if (!def) throw new Error('resolveAsk：没有这个通道 ' + JSON.stringify(id) + '（可选 ' + Object.keys(LANE_DEFS).join(' / ') + '）');
  if (typeof def.ask !== 'function') throw new Error('resolveAsk：通道 ' + id + ' 没有 ask 实现');
  // 通道:模型 时把模型钉进 opts —— 适配层认 opts.model 就用它，不认也不影响这次调用。
  // 钉模型不等于它一定听：真钉住要在 GUI 里切一次菜单，这里只负责「告诉它用哪个」。
  if (!model) return def.ask;
  return (prompt, opts = {}) => def.ask(prompt, { ...opts, model: opts.model == null ? model : opts.model });
}

/** 写手优先级：高质量的在前，免费的本地通道作为溢出兜底（它慢且笨，但不消耗额度）。 */
const WRITER_ORDER = ['codebuddy', 'qoder', 'deepseek', 'codex', 'ollama']; // deepseek 是 HTTP 直连通道，roles 里写了 writer 却不在写手顺序里 —— 多通道并行一直是假的
// 2026-12-04：doubao 提到 workbuddy/trae 之前 —— 同一问题实测 7.6s vs 13.9s vs 46.2s，
// 且 trae 会「换模型失败 → 45s 无回合 → 自动开新对话重发」，它才是真正不适合作父审的那个。
// 2026-12-05：qwen 插在 doubao 之后 —— 同一台机器上它比 workbuddy(12.0s)/trae(14.6s) 快，
// 但比 doubao(9.3s) 略慢，排在同源家族里的第二位。
export const REVIEW_ORDER = ['codebuddy', 'codex', 'qoder', 'deepseek', 'doubao', 'qwen', 'workbuddy', 'trae', 'ollama'];

// 档位默认（--size L / crazy / --all-lanes）该派哪几路。
// 2026-11-20：qoder 是免费且能读能写的 CLI，漏在档位外等于白扔一个免费并发。
// trae/workbuddy/doubao 是 GUI 且 canRead=false，留在名单里是沿用旧档位口径（当观测点），不指望它们真写字。
export const AUTO_LANES = ['codebuddy', 'qoder', 'trae', 'workbuddy', 'doubao', 'qwen'];

/**
 * 单次调用地板延迟（ms）—— 测量条件：同一台机器、同一个「只回一个字 ok」的提示词。
 * 2026-12-04 实测：deepseek 361ms / codebuddy 7893ms（22 倍）。差的不是模型速度，是
 * 「起一个 CLI 进程 + 它自带的 system prompt」这笔固定税：任务越小，地板占比越大。
 * trae/workbuddy/doubao 是此前的 spot 实测（14.6s / 12.0s / 9.3s），qoder/codex 是区间估计，
 * 只有前两条是今天亲手量的 —— 用的时候按 FLOOR_MEASURED 区分，不要把估的当量的。
 */
export const FLOOR_MS = { deepseek: 361, ollama: 200, qoder: 3000, codex: 6000, codebuddy: 7893, doubao: 9300, qwen: 11000, workbuddy: 12000, trae: 14600 };
// qwen 是今天亲手量的（10.8s / 16.3s 两次，取较慢的那次当保守值），不是估的。
export const FLOOR_MEASURED = new Set(['deepseek', 'codebuddy', 'qwen']);

/**
 * 挑「地板最低 + 真能用」的通道。
 * 为什么不是挑最快的就行：地板低但干不了活（ollama 连不上 / qoder 登录挂了）等于把活扔进黑洞，
 * 所以先过 laneReady（真探活），再按地板排序；quality 只做下限过滤，不做主要排序键。
 */
export function fastestLane(role = 'writer', opts = {}) {
  const exclude = new Set(opts.exclude || []);
  const minQuality = Number(opts.minQuality) || 0;
  const pool = Object.values(LANE_DEFS)
    .filter((d) => d && d.id && !exclude.has(d.id))
    .filter((d) => (d.roles || []).includes(role))
    .filter((d) => (d.quality || 0) >= minQuality)
    // allowHttp：HTTP 通道（deepseek）当父审时物理上读不到仓库，只有把源码内联给它才能核对
    // 「文件:行」。2026-12-04 实测：内联三文件全文后它 7.3s 给出 16/16 条真缺陷、引文全部可核；
    // 8.4s 并发出 6 份、也全部可核。所以「http 不能当父审」这条对「内联 + 机器核引文」的模式不成立，
    // 但必须是显式开关 —— 默认口径不动，否则没内联的路径会被它猜着审。
    // allowHttp 只放行**实测过「内联之后能给出可核引文」**的 http 通道，不是一个真值就放行整类：
    // 2026-12-04 实测 deepseek 内联三文件后 7.3s 出 16/16 且引文全部可核；ollama 的 8B 历史上编过引文
    // （2026-11-17）且此刻连不上 —— 把「http 都能当父审」写进代码等于让它稳定选中一条干不了活的通道。
    .filter((d) => laneReady(d.id, role) || (opts.allowHttp && d.kind === 'http' && (opts.allowHttp === true ? d.id === 'deepseek' : (Array.isArray(opts.allowHttp) && opts.allowHttp.includes(d.id)))))
    .sort((a, b) => (FLOOR_MS[a.id] || 30000) - (FLOOR_MS[b.id] || 30000));
  const pick = pool[0] || null;
  return pick ? { lane: pick.id, floorMs: FLOOR_MS[pick.id] || null, measured: FLOOR_MEASURED.has(pick.id), pool: pool.map((d) => d.id) } : null;
}

/**
 * 按任务挑通道（2026-11-30）。
 *
 * 默认不是「谁最强」而是「谁最快且够用」：实测单请求中位延迟 deepseek 453ms、qoder 3.0s、
 * codebuddy 8.5s —— 差 19 倍。但 codebuddy 能读仓库、deepseek 不能，
 * 所以要读文件的活必须给 canRead 的通道，省下的钱会变成返工还回去。
 *
 * 判据只有两条：任务里提到文件/代码吗？任务短到一句话能说完吗？
 * 返回 { lane, why, alternates } —— 不确定就返回 null 让调用方按老规矩办，不猜。
 */
const NEED_READ_RE = /(^|[\s'"\x60(])([\w.-]+\/)+[\w.-]+|\.(mjs|js|cjs|ts|tsx|py|go|rs|md|json|ya?ml)\b|读一下|看一下|这个文件|这段代码|仓库|diff|review/i;

export function suggestLane(task, opts = {}) {
  const t = String(task == null ? '' : task);
  if (!t.trim()) return null;
  const needRead = opts.needRead === true || (opts.needRead !== false && NEED_READ_RE.test(t));
  const short = t.length <= 240;
  const pick = (id, why) => {
    const ready = LANE_DEFS[id] && laneReady(id, 'writer');
    return ready ? { lane: id, why, alternates: WRITER_ORDER.filter((x) => x !== id && LANE_DEFS[x] && laneReady(x, 'writer')).slice(0, 3) } : null;
  };
  if (needRead) {
    const r = pick('codebuddy', '任务里提到了文件/代码，只有能读仓库的通道才不会瞎猜');
    if (r) return r;
    return pick('qoder', 'codebuddy 起不来，退到另一条能读仓库的免费通道');
  }
  if (short) {
    const r = pick('deepseek', '短任务且不需要读文件 —— 实测中位 453ms，比 codebuddy 快 19 倍');
    if (r) return r;
  }
  return pick('codebuddy', '默认走能读能写的高质量通道');
}

/**
 * 编队（2026-12-04 用户令）：「你用的通道太少了，给我使劲使用」。
 *
 * 以前默认只派一条通道 N 路 —— 用户花了钱接的八条通道，用起来像只有一条。
 * 这里把「N 路活分给几条通道」也做成默认值：
 *   审计/答问类（policy='cheap'）：deepseek → ollama（活着才算）→ qoder → codebuddy → GUI 三通道，
 *     按路数逐条加入，异源优先；父审取 qoder（实测重做率 22.2%，全通道最好）。
 *   改代码类（policy='write'）：仍然单通道 —— 多路改同一个文件会互相撞车，那不是并行是打架。
 *
 * ollama 与 GUI 三通道都要调用方告诉我们「此刻真能用」：
 *   ollama：HTTP 探活（8B，质量档 1，只在多路时占一路，靠父审兜）。
 *   GUI：读不到本仓库，只有把源码内联时才有意义 —— 由 allowGui 控制，默认不开。
 * 返回 { lanes, reviewLane, why }；lanes 直接喂给 atwo fanout 的 --lanes。
 */
/**
 * 「没有桌面客户端」的降级模式（2026-12-08）。
 *
 * 四条 GUI 通道（trae / workbuddy / doubao / qwen）走 CDP 往聊天框打字 —— 客户端没开、没登录，
 * 或者人在别的机器上，它们就是四条死路。这时候要能一条命令说「今天只用 HTTP/CLI 通道」，
 * 而不是让自动编队每次都先撞一遍超时再换人。
 */
export function noGuiWanted(opts = {}) {
  if (opts.noGui === true) return true;
  if (opts.noGui === false) return false;
  return String(process.env.ATWO_NO_GUI || '') === '1';
}

export function isGuiLane(id) {
  const def = LANE_DEFS[id];
  return !!(def && def.kind === 'gui');
}

export function planFormation(parts, opts = {}) {
  const n = Math.max(1, Math.floor(Number(parts) || 1));
  const policy = String(opts.policy || 'cheap');
  // laneReady 对 ollama 恒 false（sync 层不赌 HTTP 探活），所以它只能由调用方用 ollamaAlive 显式放行；
  // 其余通道照旧走 laneReady（codex 还受 CODEX_LANE 门控）。
  const killGui = noGuiWanted(opts);
  const ready = (id, role) => {
    const def = LANE_DEFS[id];
    if (!def || !(def.roles || []).includes(role)) return false;
    if (killGui && def.kind === 'gui') return false;   // 降级模式：客户端不在，别指望它
    if (id === 'ollama') return opts.ollamaAlive === true;
    return laneReady(id, role);
  };
  const reviewOf = (writers) => {
    // 判官优先级不按地板，按实测重做率（越低越严）：qoder 22.2% → codebuddy 52.9% → deepseek 69%
    for (const id of ['qoder', 'codebuddy', 'deepseek']) {
      if (writers.includes(id)) continue;
      if (ready(id, 'review') || (id === 'deepseek' && opts.allowHttpReview !== false)) return id;
    }
    if (killGui) return writers[0] || null;   // 降级模式：不落到 trae，宁可让写手自己审
    return ready('trae', 'review') ? 'trae' : (writers[0] || null);
  };
  if (policy === 'write') {
    const writers = ready('codebuddy', 'writer') ? ['codebuddy'] : (ready('qoder', 'writer') ? ['qoder'] : []);
    return { lanes: writers, reviewLane: writers.length ? reviewOf(writers) : null, why: '改文件的活不拆路：多路改同一个文件会互相撞车' };
  }
  const writers = [];
  const add = (id) => { if (id && !writers.includes(id) && ready(id, 'writer')) writers.push(id); };
  add('deepseek');
  if (opts.ollamaAlive && n > writers.length) add('ollama');
  if (n > writers.length) add('qoder');
  if (n > writers.length) add('codebuddy');
  // GUI 三通道 roles 只有 review，add() 会自己拒掉 —— 它们本来就不能当写手，别在这里制造「多派了几路」的错觉。
  if (!writers.length) return { lanes: [], reviewLane: null, why: '一条写手都不可用' };
  const reviewLane = reviewOf(writers);
  return {
    lanes: writers,
    reviewLane,
    why: '审计/答问类按路数异源摊开（' + writers.join(' + ') + '），父审 ' + (reviewLane || '同主力'),
  };
}

/**
 * 默认选路（2026-12-04）：把「什么活派谁」做成默认值，而不是等人拨 --fast。
 *
 * 为什么需要它（台账事实，memory/cost.jsonl 9948 条调用）：
 *   codebuddy 73.9% · injected 16.6% · trae 3.1% · qoder 2.1% · ollama 1.9% · deepseek 1.4%
 * 一条开通了 8 条通道的机器，九成的活压在一条最贵的通道上。根因不是「别的不能用」，
 * 而是默认顺序按 quality 排、codebuddy 永远第一 —— 便宜够用的活也跟着落到了 7.9 秒的地板上。
 *
 * 判据只有两条，宁可保守：
 *  1) 任务要**改文件**（改/修/实现/重构/patch/fix…）→ 必须 canRead（要 Read/Write 工具）：
 *     codebuddy 优先，qoder 退路；两条都不能用就返回 null，让调用方按老规矩办（不猜）。
 *  2) 其余（审 / 答 / 找错 / 说明）→ 取地板最低且真能用的通道（deepseek 361ms）。
 *     但它读不到仓库，所以 inline=true 是硬要求：调用方必须把源码内联给它，否则它的「核对」是猜。
 *
 * 返回 { lane, why, inline, policy }；返回 null 表示「这活我不知道该派谁」。
 */
const WRITE_INTENT_RE = /(改一?下|改成|修改|修复|实现|新增|重构|替换|写成|写一?个|写个|落盘|补上|加上|\bpatch\b|\bfix\b|implement|refactor|rewrite|migrate)/i;

export function pickWriterLane(task, opts = {}) {
  const t = String(task == null ? '' : task);
  const wantWrite = opts.wantWrite === true || (opts.wantWrite !== false && WRITE_INTENT_RE.test(t));
  const readyWriter = (id) => !!LANE_DEFS[id] && (LANE_DEFS[id].roles || []).includes('writer') && laneReady(id, 'writer');
  const floor = (id) => (FLOOR_MS[id] == null ? '?' : FLOOR_MS[id] + 'ms');
  if (wantWrite) {
    const id = ['codebuddy', 'qoder'].filter(readyWriter)[0];
    if (!id) return null;
    return { lane: id, why: '任务要改文件，只有能读能写的 CLI 通道够用（' + id + ' 地板 ' + floor(id) + '）', inline: false, policy: 'write' };
  }
  const id = ['deepseek', 'qoder', 'codebuddy'].filter(readyWriter)
    .sort((x, y) => (FLOOR_MS[x] || 30000) - (FLOOR_MS[y] || 30000))[0];
  if (!id) return null;
  return {
    lane: id,
    why: '不需要改文件 → 取地板最低的通道（' + id + ' ' + floor(id) + '），读不到仓库就把源码内联给它核对',
    inline: !laneCanRead(id),
    policy: 'cheap',
  };
}

/** 免费通道（cost === free）：不计预算，也不该被预算闸门拦。 */
export function freeLaneIds() {
  return Object.entries(LANE_DEFS).filter(([, d]) => d && d.cost === 'free').map(([id]) => id);
}

/**
 * 通道别名：用户嘴里的叫法落到通道表里只有一个真身。
 * 2026-11-20 用户原话「qoder 是免费，还有一个千问也是一样的」——当时 qwen 只是 qoder 的别名。
 * 2026-12-05 起 qwen 自立成一条真通道（千问办公 GUI，CDP 9234），别名改指向它自己；
 * 把 'qwen' 留成 'qoder' 的别名会让这条新通道永远取不到（resolveLaneId 先查别名）。
 */
export const LANE_ALIAS = Object.freeze({ qwenwork: 'qwen', '千问': 'qwen', '千问办公': 'qwen', qodercli: 'qoder' });

/** 把用户写的通道名归一成 LANE_DEFS 里的真名；不认识的返回 null（不猜）。 */
export function resolveLaneId(id) {
  const raw = String(id || '').trim();
  if (!raw) return null;
  if (LANE_DEFS[raw]) return raw;
  const alias = LANE_ALIAS[raw] || LANE_ALIAS[raw.toLowerCase()];
  if (alias && LANE_DEFS[alias]) return alias;
  // 大小写不敏感兜底：写 Ollama 就够了，不该因为首字母大写被判成「未知通道」。
  // 别名表只登记真别名（本地/本机之类），本体全小写不在表里，所以上面那条接不住。
  const low = raw.toLowerCase();
  const ci = Object.keys(LANE_DEFS).find((k) => k.toLowerCase() === low);
  return ci || null;
}
export function laneIds() {
  return Object.keys(LANE_DEFS);
}

/** 真探测：不可用的通道必须能被编队自动跳过，而不是派出去再失败。 */
export async function probeLanes(opts = {}) {
  const { only } = opts;
  const out = [];
  for (const id of laneIds()) {
    if (only && !only.includes(id)) continue;
    const def = LANE_DEFS[id];
    if (id === 'ollama') {
      const p = await probeOllama(opts.timeoutMs || 4000);
      out.push({ ...p, parallel: def.parallel, quality: def.quality, roles: def.roles, ready: p.available && p.hasModel !== false });
      continue;
    }
    if (id === 'codex') {
      // 本机 codex 已知跑不起来（app-server 初始化被拒，os error 5，2026-11-16 两次实测）。
      // 默认判不可用，避免编队把活派给一个必然失败的通道；换机器时用 CODEX_LANE=1 打开并真跑一次验。
      const p = probeCodex();
      const forced = String(process.env.CODEX_LANE || '') === '1';
      out.push({
        ...p,
        parallel: def.parallel,
        quality: def.quality,
        roles: def.roles,
        ready: !!p.available && forced,
        unverified: true,
        reason: p.available && !forced ? '本机 codex app-server 起不来（os error 5）；要启用设 CODEX_LANE=1 并先 atwo doctor 深探' : p.reason || '',
      });
      continue;
    }
    if (id === 'qoder') {
      // 2026-11-19 新接：未登录时秒回 `Not logged in`，登录后才真调模型。
      // 所以探活本身要限时，不能跟着默认 5 分钟走。
      const p = await probeQoder();
      out.push({
        lane: id, available: p.available, ready: !!p.available,
        reason: p.why || '',
        parallel: def.parallel, quality: def.quality, roles: def.roles,
      });
      continue;
    }
    if (def.kind === 'gui') {
      // GUI 通道要靠 CDP/窗口探测，成本高且会打扰用户窗口 —— 标 unknown，不主动探，编队时默认不当写手。
      out.push({ lane: id, available: null, ready: false, reason: '未探测（GUI 通道需要客户端在跑；默认不当写手）', parallel: def.parallel, quality: def.quality, roles: def.roles });
      continue;
    }
    out.push({ lane: id, available: true, ready: true, parallel: def.parallel, quality: def.quality, roles: def.roles });
  }
  return out;
}

/**
 * 通道轮转计数：读 .atw/lane-rotate.json 的 { n }。
 * 读不到 / 解析失败 / n 不是有限数字 → 一律当 0，不抛错（轮转是锦上添花，不能挡住派活）。
 */
export function readRotate(cwd) {
  try {
    const file = path.join(cwd || process.cwd(), '.atw', 'lane-rotate.json');
    const obj = JSON.parse(fs.readFileSync(file, 'utf8'));
    const n = obj && obj.n;
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

/** 轮转计数 +1，tmp + rename 原子落盘；失败静默返回 null，不打断派活。 */
export function bumpRotate(cwd) {
  try {
    const dir = path.join(cwd || process.cwd(), '.atw');
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, 'lane-rotate.json');
    const tmp = dest + '.' + process.pid + '.tmp';
    const next = readRotate(cwd) + 1;
    fs.writeFileSync(tmp, JSON.stringify({ n: next }), 'utf8');
    fs.renameSync(tmp, dest);
    return next;
  } catch {
    return null;
  }
}

/**
 * 把 N 路活分给可用通道。返回 [{lane, count}] 或抛错（一路都派不出去时要说清为什么）。
 * parts 超过所有通道 parallel 之和时按上限截断 —— 多出来的路不会更快的实测曲线见 LANE_DEFS 注释。
 */
export function planLanes(parts, opts = {}) {
  const n = Math.max(1, Math.floor(Number(parts) || 1));
  const role = opts.role || 'writer';
  let order = role === 'review' ? REVIEW_ORDER : WRITER_ORDER;
  // 通道轮转偏移：默认关闭（行为与现在逐字节一致）。设 ATWO_LANE_ROTATE=1 且用户没显式点名 --lanes 时，
  // 从上次落点继续往后排，让 qoder 这类免费通道也有轮到的时候；显式点名就按用户给的来，不轮转。
  if (process.env.ATWO_LANE_ROTATE === '1' && !(opts.lanes && opts.lanes.length)) {
    const k = readRotate(opts.cwd) % order.length;
    order = [...order.slice(k), ...order.slice(0, k)];
    bumpRotate(opts.cwd);
  }
  // 用户给的可能是 通道:模型。匹配一律按归一后的通道名，输出一律回原样 spec ——
  // 否则 workbuddy:deepseek-v4 会在 includes(workbuddy) 这一步被漏掉，变成「给了通道却说没有可用通道」。
  const specByChannel = new Map();
  if (opts.lanes && opts.lanes.length) {
    for (const raw of opts.lanes) {
      const ch = normalizeChannel(raw);
      if (ch) specByChannel.set(ch, String(raw).trim());
    }
  }
  const wanted = opts.lanes && opts.lanes.length ? [...specByChannel.keys()] : order;
  const probes = opts.probes || null;

  // 先校验用户给的名字：写错通道名不能被「过滤后什么都不剩」吞掉，那会变成
  // 一句含糊的「没有可用通道」，让人以为是服务没起。
  if (opts.lanes && opts.lanes.length) {
    for (const raw of opts.lanes) {
      // 模型名写错不拦（通道侧的菜单里有没有这个模型，只有连上去才知道）；通道名写错必须拦。
      if (!normalizeChannel(raw)) throw new Error('未知通道：' + raw + '（可用：' + laneIds().join(' / ') + '；要指定模型写成 通道:模型）');
    }
  }

  const explicit = !!(opts.lanes && opts.lanes.length);
  const usable = [];
  // 显式点名、但角色对不上的通道：不能静默跳过。
  // 2026-11-25 实测：`--lanes trae,workbuddy,ollama` 派写手，实际派出「ollama×3」——
  // trae/workbuddy 只有 review 角色，被 if(!roles.includes) 直接 continue，屏幕上一点痕迹都没有。
  // 用户以为在用三条免费通道，实际只用了 ollama。**静默降级比报错难查十倍**：
  // 报错会让人改命令，静默会让人一直以为派活成功了。
  const skipped = [];
  for (const id of order) {
    if (!wanted.includes(id)) continue;
    const def = LANE_DEFS[id];
    if (!def) throw new Error('未知通道：' + id + '（可用：' + laneIds().join(' / ') + '）');
    if (!def.roles.includes(role)) {
      if (explicit) skipped.push({ lane: id, why: "它的角色是 " + def.roles.join("+") + "，不能当 " + role });
      continue;
    }
    if (probes) {
      const p = probes.find((x) => x.lane === id);
      // 探测说不行就跳过，别派了再失败。但用户显式点名的通道要放行：
      // GUI 三条（trae / workbuddy / doubao）默认不探测、ready 恒为 false，
      // 不放行等于「显式指定也永远派不出去」，这三条通道形同不存在（2026-11-17 查实）。
      //
      // 2026-11-20：**没被探测到的通道按「不能算可用」处理**（原实现是 p 不存在就放行）。
      // 理由：`probes` 是当时的真相，没探到的东西不能凭空算能用 —— 否则每加一条通道，
      // 所有拿固定 probes 的回归测试都会被这条新通道悄悄污染（qoder 加进 WRITER_ORDER 当天就发生了：
      // test/lanes.test.mjs 3 红、test/lanes_plan.test.mjs 5 红，全是因为 qoder 没出现在 fixture 里却被派活）。
      if (!explicit && (!p || p.ready === false)) continue;
    }
    // lane 始终保持通道名（placed / rankByHealth 都拿它当 key）；spec 才是用户写的原样（可能带 :模型）。
    usable.push({ lane: id, spec: specByChannel.get(id) || null, parallel: def.parallel, quality: def.quality, cost: def.cost });
  }
  // 健康度来自账本（最近 7 天真干活的成败），不探活、不发请求。
  // 口径：健康的排前面、没有样本的保持原序、明显不行的沉底但**不删**
  // （删了就没法解释「为什么这一路没被用」，也可能只是样本过期）。
  if (opts.health && opts.health.length && usable.length > 1) {
    const ranked = new Set(rankByHealth(usable, opts.health, { minCalls: opts.healthMinCalls || 5, minRate: opts.healthMinRate || 0.25 }).map((u) => u.lane));
    usable.sort((a, b) => {
      const ia = [...ranked].indexOf(a.lane);
      const ib = [...ranked].indexOf(b.lane);
      return ia - ib;
    });
  }
  if (!usable.length) {
    // 显式指定了通道但角色不匹配时，别报「没有可用通道」—— 那会被读成「服务没起」。
    // 2026-11-17 实测：--lanes workbuddy 直接抛栈、退出码 1，看不出 workbuddy 本来只能当评审。
    if (opts.lanes && opts.lanes.length) {
      const wrong = opts.lanes.filter((id) => LANE_DEFS[id] && !LANE_DEFS[id].roles.includes(role));
      if (wrong.length) {
        const can = laneIds().filter((id) => (LANE_DEFS[id].roles || []).includes(role));
        throw new Error(wrong.join(' / ') + ' 不能当 ' + role + '（它的角色：' + wrong.map((id) => id + '=' + LANE_DEFS[id].roles.join('+')).join('、') + '）；能当 ' + role + ' 的：' + can.join(' / '));
      }
    }
    const why = (probes || []).filter((p) => p.ready === false && p.reason).map((p) => p.lane + '：' + p.reason);
    throw new Error('没有可用通道（role=' + role + '）' + (why.length ? '；' + why.join('；') : ''));
  }

  // 填充策略分两种，因为「没有探测信息」和「探测说都行」是两件事：
  // - 有探测：异源优先 —— 先给每条 ready 通道各一路，剩下的按并行上限填。
  //   原实现一律「填满第一条」，而 codebuddy parallel=6，于是 planLanes(4) 返回 codebuddy×4，
  //   deepseek 明明 ready 却闲置。这就是「多通道并行一直是假的」的机制级原因（2026-11-17 查实）。
  // - 没探测：保持「填满第一条」的老行为。不知道别人能不能用就先把活摊出去，
  //   等于把失败概率乘以路数（codex 在本机必挂，摊到它就是把整批拖死）。
  // 2026-11-29：无探测时也不再「填满第一条」。
  // 证据：memory/cost.jsonl 3761 次调用里 codebuddy 占 3074 次（81.7%），qoder 只有 3 次、
  // trae 15 次、workbuddy 6 次、doubao 0 次 —— 用户原话「大部分通道没见你用过，我积分一大堆呢」。
  // 机制原因就在这一段：没探测时按 usable 顺序填满第一条，而 codebuddy parallel=6 吃满所有路。
  // 口径（保守）：只用 laneReady 排掉「明知必挂」的（codex 需 CODEX_LANE=1、http 通道恒 false），
  // 再在**最高质量档**里异源均摊；低质量档（ollama 8B，quality 1）不主动开 —— 那条测试说的是
  // 「别为了免费去开本地小模型」，qoder 是 quality 3 且免费，不在此列。
  const statPool = (() => {
    if (probes) return usable;
    // 显式点名 = 用户已经说了要哪几条，不许再按质量档筛掉他点的通道（2026-11-29 实测：
    // --lanes codebuddy,ollama 被筛成 codebuddy×4，ollama 一路没拿到）。
    if (explicit) return usable;
    // 写手路径要显式说 role='writer'：HTTP 通道当写手能用（deepseek 453ms 是全通道最快），
    // 当父审不行（读不到源码，给不出可核对引文）—— 见 laneReady 的注释。
    const stat = usable.filter((u) => laneReady(u.lane, role));
    if (!stat.length) return usable; // 静态全判不可用：退回老行为，别把活派死
    const topQ = Math.max(...stat.map((u) => u.quality));
    const top = stat.filter((u) => u.quality === topQ);
    return top.length ? top : stat;
  })();
  const fill = statPool.length ? statPool : usable;
  const plan = [];
  const capacity = fill.reduce((s, u) => s + u.parallel, 0);
  const want = Math.min(n, capacity);
  const placed = new Map();
  if (!probes && fill === usable && usable.length === 1) {
    // 只剩一条通道时填满它（老行为），否则下面的异源分支会把它当多通道处理。
    let left = want;
    for (const u of fill) {
      if (left <= 0) break;
      const take = Math.min(left, u.parallel);
      placed.set(u.lane, take);
      left -= take;
    }
  } else {
    let left = want;
    for (const u of fill) {
      if (left <= 0) break;
      placed.set(u.lane, 1);
      left -= 1;
    }
    while (left > 0) {
      // 每轮挑一条还能装的路。挑法（2026-11-29 改）：**免费通道先吃满**，其次才看剩余容量。
      // 理由：免费额度当天不用就作废（trae 100/天、qoder 每轮 +100），付费配额却是恒定的钱包；
      // 老口径「按剩余容量挑」会让 parallel=6 的 codebuddy 一路吃到底，免费通道只拿到 1 路。
      // 只在**同一质量档**之间比（fill 已经按 quality 筛过），所以不会为了免费去开 8B 小模型。
      let best = null;
      for (const u of fill) {
        const have = placed.get(u.lane) || 0;
        if (have >= u.parallel) continue;
        if (!best) { best = u; continue; }
        // 显式点名时也听用户的：回到「按剩余容量挑」的均摊，而不是免费优先。
        if (explicit) { if (u.parallel - have > best.parallel - (placed.get(best.lane) || 0)) best = u; continue; }
        const uFree = u.cost === 'free' ? 1 : 0;
        const bFree = best.cost === 'free' ? 1 : 0;
        const uRoom = u.parallel - have;
        const bRoom = best.parallel - (placed.get(best.lane) || 0);
        if (uFree > bFree || (uFree === bFree && uRoom > bRoom)) best = u;
      }
      if (!best) break;
      placed.set(best.lane, (placed.get(best.lane) || 0) + 1);
      left -= 1;
    }
  }
  let total = 0;
  for (const u of usable) {
    const c = placed.get(u.lane) || 0;
    if (c > 0) { plan.push({ lane: u.spec || u.lane, channel: u.lane, count: c, quality: u.quality, cost: u.cost }); total += c; }
  }
  // unassigned 是「因为并行上限装不下的路」，不是「内部还剩多少」—— 调用方要用它判断要不要降级。
  return { plan, unassigned: Math.max(0, n - total), skipped };
}

/** 按计划把 children（每路的 prompt）分派到具体通道；lane 内并行，lane 间并行。 */
export async function dispatchLanes(planned, children, opts = {}) {
  const { cwd, timeoutMs, model, onProgress } = opts;
  const jobs = [];
  let k = 0;
  for (const p of planned) {
    for (let i = 0; i < p.count && k < children.length; i += 1) {
      jobs.push({ lane: p.lane, child: children[k], index: k });
      k += 1;
    }
  }
  // 计划比 children 多时按 children 截断；比 children 少时剩下的仍走首选通道（宁可派出，不要静默丢活）
  while (k < children.length) {
    jobs.push({ lane: planned[0].lane, child: children[k], index: k });
    k += 1;
  }
  const results = await Promise.all(jobs.map(async (j) => {
    // lane 可能写成 通道:模型 —— 取定义与 ask 都要按通道名解析，model 由 resolveAsk 注入。
    const def = laneDef(j.lane);
    if (!def) throw new Error('通道 ' + j.lane + ' 不存在（写成 通道:模型 时会在这里暴露）');
    const { model: specModel } = parseLane(j.lane);
    // opts.asks 只为测试注入：验证「哪一路落到哪个通道」不需要真起 10 个进程。
    const ask = (opts.asks && opts.asks[j.lane]) || resolveAsk(j.lane);
    if (!ask) throw new Error('通道 ' + j.lane + ' 没有 ask 实现（GUI 通道请走 orchestra）');
    if (onProgress) onProgress({ phase: 'lane-start', lane: j.lane, index: j.index });
    const r = await ask(j.child.prompt, { cwd, timeoutMs, model: j.child.model || specModel || model });
    if (onProgress) onProgress({ phase: 'lane-done', lane: j.lane, index: j.index, ok: !!(r && r.ok) });
    return { ...r, lane: j.lane, index: j.index };
  }));
  return results.sort((a, b) => a.index - b.index);
}

/** 一行摘要，给 --json 与父审用：每个通道给了几路、谁没上。 */
export function describePlan(planned) {
  return planned.map((p) => p.lane + '×' + p.count).join(' + ');
}