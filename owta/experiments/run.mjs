#!/usr/bin/env node
// 一次实验跑完一整圈：起跑 → 等完 → 机械比对 → 落报告。
//
// 为什么要有这个：在这之前「跑一次世界」是四步手工 —— 起进程、盯日志、等完、再去 check 一遍，
// 中间任何一步忘了，数据就白跑了。人能记住的步骤迟早会漏，漏掉的那次会被当成结论。
//
// 它不决定「跑完该改什么」——那件事只有人能判。它只保证：
//   · 参数从预注册里读，不从命令行手感里读；
//   · 跑完一定 check 一次，不会「跑完就算了」；
//   · 结论一定落成文件，不留在某个终端窗口里。
//
// 用法：
//   node owta/experiments/run.mjs owta/experiments/2026-11-20-settle-10-memory.json
//   node owta/experiments/run.mjs <spec> --check-only     只看账本，不起跑
//   node owta/experiments/run.mjs <spec> --dry            只打印将执行什么

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as PRE from "../lib/prereg.mjs";
import * as STA from "../lib/stats.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../..");
const specPath = process.argv[2];
const flags = new Set(process.argv.slice(3).filter((a) => a.startsWith("--")));

if (!specPath) {
  console.error("用法：node owta/experiments/run.mjs <预注册.json> [--check-only|--dry]");
  process.exit(2);
}

let spec;
try { spec = PRE.load(path.resolve(REPO, specPath)); } catch (e) { console.error("[实验] 预注册读不通：" + e.message); process.exit(2); }

const run = spec.run || {};
const agents = Math.max(1, Number(run.agents || (spec.expect && spec.expect.agents) || 3));
const rounds = Math.max(1, Number(run.rounds || (spec.expect && spec.expect.rounds) || 6));
const lane = String(run.lane || "qoder");
const settle = Number(run.settle == null ? 2 : run.settle);
const rotGrace = Number(run.rotGrace == null ? 2 : run.rotGrace);
const puzzleTtl = Number(run.puzzleTtl == null ? 3 : run.puzzleTtl);
const concurrency = Math.max(1, Number(run.concurrency == null ? Math.min(3, agents) : run.concurrency));
// 人格：只改个体被允许怎么说话，不改世界规则。写进预注册是为了「谁被骗了」在跑之前就定死。
const personas = run.personas == null ? null : String(run.personas);
const belly = run.belly == null ? null : Number(run.belly);
const tier = run.tier == null ? null : String(run.tier);

const argv = [
  path.join(REPO, "owta/run-world.mjs"),
  "--live", "--agents", String(agents), "--rounds", String(rounds),
  "--root", spec.root, "--lane", lane,
  "--settle", String(settle), "--rot-grace", String(rotGrace),
  "--puzzle-ttl", String(puzzleTtl), "--concurrency", String(concurrency),
];
if (personas) argv.push("--personas", personas);
if (belly != null) argv.push("--belly", String(belly));
if (tier) argv.push("--tier", tier);

function actionsNow() {
  try { return STA.computeStats(spec.root).total; } catch { return 0; }
}

function writeReport(r, extra) {
  const dir = path.join(REPO, "owta/experiments/results");
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  const file = path.join(dir, spec.id + "-" + stamp + ".md");
  const L = [];
  L.push("# " + spec.id);
  L.push("");
  if (spec.hypothesis) L.push("**假设**：" + spec.hypothesis);
  L.push("");
  L.push("- 世界：" + spec.root);
  L.push("- 参数：lane " + lane + " · agents " + agents + " · rounds " + rounds + " · settle " + settle + " · rotGrace " + rotGrace + " · puzzleTtl " + puzzleTtl + " · concurrency " + concurrency + (personas ? " · personas " + personas : "") + (belly != null ? " · belly " + belly : "") + (tier ? " · tier " + tier : ""));
  if (extra && extra.startedAt) L.push("- 起跑：" + extra.startedAt + " · 用时 " + Math.round((extra.ms || 0) / 1000) + "s");
  L.push("");
  L.push("## 结论");
  L.push("");
  L.push(PRE.formatCheck(r));
  L.push("");
  try {
    const s = STA.computeStats(spec.root);
    L.push("## 读数");
    L.push("");
    L.push(STA.formatStats(s));
  } catch { /* 世界还没建全就不写读数 */ }
  fs.writeFileSync(file, L.join("\n") + "\n", "utf8");
  return file;
}

function checkNow(extra) {
  const r = PRE.check(Object.assign({}, spec, { root: path.resolve(spec.root), before: spec.before ? path.resolve(spec.before) : null }));
  console.log("");
  console.log(PRE.formatCheck(r));
  const file = writeReport(r, extra);
  console.log("");
  console.log("[实验] 报告：" + path.relative(REPO, file));
  return r;
}

if (flags.has("--dry")) {
  console.log("[实验] 将执行：node " + argv.map((a) => (a.indexOf(" ") >= 0 ? JSON.stringify(a) : a)).join(" "));
  console.log("[实验] 当前这个世界的动作数：" + actionsNow());
  process.exit(0);
}

if (flags.has("--check-only")) {
  const r = checkNow({});
  process.exit(r.verdict === "pass" ? 0 : 4);
}

const startedAt = new Date().toISOString();
const t0 = Date.now();
console.log("[实验] " + spec.id + "：起跑（" + agents + " 人 × " + rounds + " 轮 · " + lane + "）");
const child = spawn(process.execPath, argv, { cwd: REPO, stdio: "inherit" });
child.on("exit", (code) => {
  console.log("[实验] 世界退出码 " + code + " · 用时 " + Math.round((Date.now() - t0) / 1000) + "s");
  const r = checkNow({ startedAt, ms: Date.now() - t0 });
  process.exit(r.verdict === "pass" ? 0 : 4);
});