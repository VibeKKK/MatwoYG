// lib/error-codes.mjs —— 把「失败」拆成机器能判的码。
//
// 为什么要有这个文件：退出码只有 6 类（0/2/3/4/5/6），但同一个 5 既可能是「通道挂了」（该换一条）
// 也可能是「通道回了空文本」（该重试），可能是「超出授权」（只能停下来问人）。
// 人读中文句子能分清，AI 读完还得再猜一次 —— 等于把解析工作推回给模型。
// 这里把「下一步该干什么」变成枚举值：action ∈ { retry, switch-lane, fix-args, create-task, ask-human, raise-budget, read-result, stop }。
//
// 规矩：码只从退出码 + 现有文案里机械推断，不改任何一条既有报错文案（改了会连带改掉 writeback / bg 里按文案分流的三处）。

export const ERROR_CONTRACT = "atwo-error/1";

/** action 是人话也是机器码：AI 只需要认这七个词就知道下一步。 */
export const ACTIONS = [
  "read-result",   // 成功了，读 data
  "fix-args",      // 参数错，改参数重发
  "retry",         // 同一通道再来一次（空文本 / 瞬时失败）
  "switch-lane",   // 换一条通道或换一个父审
  "create-task",   // 没有在做任务，先建一条
  "raise-budget",  // 撞预算闸门，改配置或等窗口
  "ask-human",     // 需要人放一句（授权 / 价值判断），自动重试没有意义
  "stop",          // 判不了或判不过，别重试
];

/** 文案 → 码。顺序有意义：越具体的规则越靠前，第一条命中的赢。 */
const RULES = [
  // 用法错排最前：不认识的动词会把整张动词表打出来，里面含 grant / budget 这类词，
  // 放后面就会被误判成「授权」或「预算」（2026-12-07 实测踩到的假阳性）。
  {
    code: "usage",
    re: /用法：|不认识的动词|不认识的参数|缺少位置参数|no-such-verb/i,
    action: "fix-args",
    why: "参数问题，改完就能跑",
  },
  {
    code: "grant-denied",
    re: /超出授权|授权不许|要人放一句|没有写权限|not allowed by grants|grant denied/i,
    action: "ask-human",
    why: "授权是人的一句话，不是机器能重试出来的东西",
  },
  {
    code: "budget-exceeded",
    re: /预算闸门|额度用光|超出额度|budget exceeded|达到预算/i,
    action: "raise-budget",
    why: "撞的是本地闸门，改配置或等窗口，重试没用",
  },
  {
    // 锁：既不是参数错、也不是通道坏 —— 是「同一刻有另一个会话在写同一个 .atw」。
    // 归 retry 而不是 stop：等它做完再跑就行，不需要人做什么。
    code: "atw-locked",
    re: /正在写 \.atw|另一个会话正在写|atwo-dirlock/i,
    action: "retry",
    why: "另一个会话正在写同一个 .atw：等它收工再来，重试是对的",
  },
  {
    code: "lane-empty",
    re: /空文本|回答太短|只回了|没有返回任何|empty answer|no answer/i,
    action: "retry",
    why: "通道活着但没给东西，同一条再问一次常常就好了",
  },
  {
    code: "lane-down",
    re: /通道.*(失败|没开|连不上|挂了|超时)|app-server 初始化被拒|ECONNREFUSED|fetch failed|硬超时/i,
    action: "switch-lane",
    why: "通道本身不可用，重试同一条只会再花一次钱",
  },
  {
    code: "no-task",
    re: /没有任务|一条任务都没有|先建一条任务/i,
    action: "create-task",
    why: "没有任务记录就不派活，这是故意的",
  },
];

/** 退出码兜底：文案认不出来时，至少还能按退出码给一个方向。 */
const BY_EXIT = {
  0: { code: "ok", action: "read-result", why: "成功了" },
  2: { code: "usage", action: "fix-args", why: "用法错" },
  3: { code: "precondition", action: "stop", why: "前置条件不满足（没任务 / 文件不在 / 通道没开）" },
  4: { code: "accept-failed", action: "stop", why: "验收没过 —— 这是结论，不是故障" },
  5: { code: "channel-failed", action: "switch-lane", why: "通道失败" },
  6: { code: "budget", action: "raise-budget", why: "预算闸门" },
};

/** 重试有没有意义。只有 retry / switch-lane 两种值得机器自己再来一次。 */
const RETRYABLE = new Set(["retry", "switch-lane"]);

/**
 * 把一次结果翻译成机器可判的形状。
 * @param {number} exitCode 命令退出码
 * @param {string} text 人话（RESULT.error + RESULT.log，可为空）
 */
export function codeOf(exitCode, text = "") {
  const n = Number(exitCode);
  const t = String(text || "");
  const hit = RULES.find((r) => r.re.test(t));
  const base = BY_EXIT[n] || { code: "unknown", action: "stop", why: "没登记过的退出码" };
  const code = hit ? hit.code : base.code;
  const action = hit ? hit.action : base.action;
  return {
    contract: ERROR_CONTRACT,
    code,
    exit: Number.isFinite(n) ? n : null,
    action,
    retryable: RETRYABLE.has(action),
    askHuman: action === "ask-human",
    why: hit ? hit.why : base.why,
  };
}

/** 给人看的单行：失败时打这一句，省得他去翻退出码表。 */
export function formatCode(r) {
  if (!r) return "";
  return "[" + r.code + "] 下一步：" + r.action + (r.retryable ? "（可以自己重试）" : "") + " —— " + r.why;
}

/** 机器清单要用的码表。 */
export function listCodes() {
  const out = [];
  for (const [exit, v] of Object.entries(BY_EXIT)) out.push({ code: v.code, exit: Number(exit), action: v.action, why: v.why });
  for (const r of RULES) out.push({ code: r.code, exit: null, action: r.action, why: r.why });
  return out;
}
