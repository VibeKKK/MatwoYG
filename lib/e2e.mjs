// lib/e2e.mjs —— 端到端验收（gate 第 10 步）。
//
// 为什么单独一步：前九步全是「零件级」检查（闭包、语法、导出、契约、VM、污染、测试、验收、未提交）。
// 它们能证明每个零件都好，但证明不了零件接成了能跑的东西 —— 2026-11-24 的教训：
// 一台仪器可以九个零件全绿，而入口根本没接上线。
//
// 三条纪律：
//   ① 没有配置就 skip，不假装通过，也不判红 —— 但 detail 必须说清「没人定义过它」，
//      因为「没定义」和「跑通了」在报表上长得一样，是这类闸门最常见的自欺。
//   ② 命令必须由人给（.atw/e2e.json 或 ATWO_E2E_CMD），代码不猜这个仓库该怎么端到端验收。
//   ③ 超时算失败，不算跳过：起不来的服务不是「没这回事」。
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

export const E2E_CONTRACT = 'atwo-e2e/1';
export const DEFAULT_TIMEOUT_MS = 180000;
export const CONFIG_REL = ".atw/e2e.json";

/** 读配置。返回 null 表示这个仓库没定义端到端验收。 */
export function configOf(cwd, env = process.env) {
  const envCmd = String(env.ATWO_E2E_CMD || "").trim();
  if (envCmd) {
    return { cmd: envCmd, timeoutMs: Number(env.ATWO_E2E_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS, expect: String(env.ATWO_E2E_EXPECT || "").trim(), from: "env" };
  }
  const p = path.resolve(cwd, CONFIG_REL);
  if (!fs.existsSync(p)) return null;
  let j;
  try { j = JSON.parse(fs.readFileSync(p, "utf8")); } catch (e) { return { bad: "配置不是合法 JSON：" + String(e && e.message).slice(0, 120), from: "file" }; }
  const cmd = String((j && j.cmd) || "").trim();
  if (!cmd) return { bad: CONFIG_REL + " 里没有 cmd —— 端到端验收必须是一条能跑的完整命令", from: "file" };
  return { cmd, timeoutMs: Number(j.timeoutMs) || DEFAULT_TIMEOUT_MS, expect: String(j.expect || "").trim(), from: "file" };
}

export function runE2E(cwd, opts = {}) {
  const t0 = Date.now();
  const c = opts.config !== undefined ? opts.config : configOf(cwd, opts.env || process.env);
  if (!c) {
    return { ok: true, skip: true, ms: 0, cmd: null, detail: "没有定义端到端验收（" + CONFIG_REL + " 或 ATWO_E2E_CMD）—— 这一步只能证明「没人定义过它」" };
  }
  if (c.bad) return { ok: false, skip: false, ms: 0, cmd: null, detail: c.bad };
  const r = spawnSync(c.cmd, { cwd: opts.cwd || cwd, shell: true, encoding: "utf8", timeout: c.timeoutMs, maxBuffer: 8 << 20 });
  const ms = Date.now() - t0;
  const out = String(r.stdout || "") + String(r.stderr || "");
  const tail = out.trim().split(String.fromCharCode(10)).slice(-6).join(" / ").slice(0, 400);
  if (r.error && r.error.code === "ETIMEDOUT") return { ok: false, skip: false, ms, cmd: c.cmd, detail: "超时（" + c.timeoutMs + "ms 没跑完）—— 起不来的服务不算「没这回事」" };
  if (r.status !== 0) return { ok: false, skip: false, ms, cmd: c.cmd, detail: "命令自己失败了 exit " + r.status + (tail ? "：" + tail : "") };
  if (c.expect && !out.includes(c.expect)) return { ok: false, skip: false, ms, cmd: c.cmd, detail: "命令成功了但输出里没有期望的「" + c.expect + "」—— 跑通了不等于跑对了" + (tail ? "：" + tail : "") };
  return { ok: true, skip: false, ms, cmd: c.cmd, detail: (c.expect ? "输出里出现了「" + c.expect + "」" : "命令成功") + (c.from === "env" ? "（来自环境变量）" : "") };
}

export function formatE2E(r) {
  if (!r) return "（没跑）";
  return (r.skip ? "没定义：" : r.ok ? "通过：" : "没过：") + String(r.detail || "") + (r.ms ? " · " + r.ms + "ms" : "");
}