// lib/manifest.mjs —— 一份给 AI 读的机器清单。
//
// 为什么不是让人读 README：AI 要规划一次调用，需要知道的是「这个动词收什么、会不会写盘、
// 会不会阻塞几分钟、能不能重放、失败了我该干什么」。这些在 help 文案里全是散文。
// 这份清单只做一件事：把 cli-spec 里已有的结构 + 几条人工判断（阻塞 / 幂等）摊成 JSON。
//
// 三条纪律：
//   1. 不许猜。拿不准的字段写 null（「未知」），不写 false 冒充「不会」。
//   2. 不复制文案。summary 直接引用 cli-spec，改了那边这里跟着变，不会两套说法。
//   3. 不发明动词。VERBS 里没有的，这里一个都不多给。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { VERBS, EXIT_CODES } from "./cli-spec.mjs";
import { ERROR_CONTRACT, listCodes } from "./error-codes.mjs";

export const MANIFEST_CONTRACT = "atwo-manifest/1";
/** 参数表单独一个契约版本：以后要改「怎么描述一个开关」，清单本身不必跟着跳版本。 */
export const PARAM_CONTRACT = "atwo-paramschema/1";
const HERE = path.dirname(fileURLToPath(import.meta.url));

/** 会阻塞到跑完的动词（--bg 能拆掉的那几个单独标）。 */
const BLOCKING = new Set([
  "fanout", "patch", "go", "batch", "army", "tourney", "dispatch", "redloop",
  "gate", "test", "accept", "e2e", "signin", "tree", "review", "judge", "attest",
  "regress", "realbatch", "reconcile", "external", "score", "audit",
]);
/** 这几个给了 --bg 就先返回 jobId，不阻塞。 */
const UNLESS_BG = new Set(["fanout", "patch"]);

/** 只读、同参数跑几遍结果一样的动词。不在表里的写 null（未知）。 */
const IDEMPOTENT = new Set([
  "check", "gate", "audit", "map", "scope", "doctor", "caps", "manifest", "version",
  "health", "selftest", "lane", "models", "truth", "history", "jobs", "job", "tail",
  "state", "mode", "brief", "decide", "pool", "inbox", "landed", "diff", "spot",
  "external", "chain", "raw", "orphans", "dod", "impact", "vow", "should",
  "triage", "blind", "hooks", "stop", "score", "cost",
]);

function version() {
  try {
    const pj = JSON.parse(fs.readFileSync(path.join(HERE, "..", "package.json"), "utf8"));
    return pj.version || null;
  } catch { return null; }
}

/**
 * 一个开关「收什么值」（2026-12-08）。
 *
 * cli-spec 里的值形态是写给人看的一句话（"每层几路（默认 3）"），直接扔给 AI 又要它自己猜类型。
 * 这里只做**保守判定**：形态开门见山写 N 或写「毫秒」的才认成整数，其余一律 string ——
 * 命令行本来就只收字符串，把不确定的东西硬判成 integer，比不判更糟。
 * valueForm 原样保留：判不准的时候，那句话本身就是证据。
 */
export function flagSchema(name, form) {
  const s = String(form == null ? "" : form);
  const intish = /^N(（|$)/.test(s) || /毫秒/.test(s) || /^\d+(?:[-~]\d+)?[（(]/.test(s);
  return {
    name,
    type: intish ? "integer" : "string",
    valueForm: form == null ? null : form,
    format: /逗号分隔/.test(s) ? "comma-separated" : null,
    required: /必填/.test(s),
    repeatable: /可重复|可多次|可给多次/.test(s),
  };
}

/** 一个动词的完整入参形状；位置参数与不带值开关也在这里交代清楚。 */
export function paramSchema(v) {
  return {
    contract: PARAM_CONTRACT,
    positionals: v.pos ? { type: "string", description: v.pos } : null,
    flags: Object.entries(v.flags || {}).map(([name, form]) => flagSchema(name, form)),
    switches: (v.switches || []).map((name) => ({ name, type: "boolean" })),
    unknownFlags: v.strict !== false ? "rejected (exit 2)" : "passed through to the underlying agent CLI",
  };
}

/** 一个动词的机器规格。未知字段一律 null，不冒充。 */
export function verbSpec(name) {
  const v = VERBS[name];
  if (!v) return null;
  return {
    name,
    summary: v.summary,
    pos: v.pos || null,
    flags: v.flags || {},
    switches: v.switches || [],
    strict: v.strict !== false,
    cost: v.cost || "none",
    writes: v.writes === true,
    blocking: BLOCKING.has(name) ? (UNLESS_BG.has(name) ? "unless --bg" : true) : false,
    idempotent: IDEMPOTENT.has(name) ? true : null,
    example: (v.examples && v.examples[0]) || null,
    notes: v.notes || [],
    params: paramSchema(v),
  };
}

/** 整份清单。AI 一次读完就能规划，不用再问人。 */
export function buildManifest() {
  const verbs = Object.keys(VERBS).map(verbSpec).filter(Boolean);
  return {
    contract: MANIFEST_CONTRACT,
    product: "atwo",
    version: version(),
    at: new Date().toISOString(),
    entry: {
      cli: "node atwo.mjs <verb> [args] --json",
      envelope: "{ ok, verb, exitCode, code, action, retryable, askHuman, data, log }",
      errorContract: ERROR_CONTRACT,
    },
    exitCodes: EXIT_CODES,
    codes: listCodes(),
    actions: ["read-result", "fix-args", "retry", "switch-lane", "create-task", "raise-budget", "ask-human", "stop"],
    contracts: {
      verdict: "mg-verdict/1 —— 判定统一形状（pass / fail / unknown，unknown 不进分母）",
      fold: "atwo-fold/1 —— 折叠核验（每条 claim 一句 文件:行 + 原文片段，核不上作废）",
      chain: "atwo-chain/1 —— 产物哈希链（改一字节断链并点名是哪个产物）",
    },
    verbs,
  };
}

/** 人读摘要：只说规模与风险面，细节让他去 --json。 */
export function formatManifest(m) {
  const n = m.verbs.length;
  const w = m.verbs.filter((v) => v.writes).length;
  const b = m.verbs.filter((v) => v.blocking).length;
  const u = m.verbs.filter((v) => v.idempotent === null).length;
  const NL = String.fromCharCode(10);
  return [
    "atwo 机器清单 " + m.contract + (m.version ? " · v" + m.version : ""),
    "动词 " + n + " 个 · 会写盘 " + w + " · 会阻塞 " + b + " · 幂等未知 " + u,
    "出口：任何动词加 --json → { ok, verb, exitCode, code, action, retryable, askHuman, data, log }",
    "下一步看 code：共 " + m.codes.length + " 个码，" + m.actions.length + " 种 action —— atwo manifest --json 拿全量",
  ].join(NL);
}
