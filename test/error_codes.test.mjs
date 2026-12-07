// test/error_codes.test.mjs —— 失败可以被机器判。
//
// 这个文件守的不是「码表存在」，而是：同一个退出码底下的不同成因，不许被压成同一个答案。
// 判错方向的代价是实打实的：把「超出授权」当成「通道挂了」→ AI 会一直重试一件人才能放行的事；
// 把「通道回了空文本」当成「结论不过」→ 一次瞬时抖动被记成一次失败。

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { codeOf, ACTIONS, ERROR_CONTRACT, listCodes } from "../lib/error-codes.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
let pass = 0; let fail = 0;
const ok = (c, m) => { if (c) pass += 1; else { fail += 1; console.log("  ✗ " + m); } };

// 1. 授权：只能问人，重试没有意义
{
  const r = codeOf(5, "? 停下：超出授权，要人放一句 —— 要派 9 路，授权只到 4 路");
  ok(r.code === "grant-denied", "1a 超出授权 → grant-denied（实际 " + r.code + "）");
  ok(r.action === "ask-human" && r.askHuman === true, "1b 下一步是问人，不是重试");
  ok(r.retryable === false, "1c 不许机器自己重试一件人才能放行的事");
}

// 2. 空回答：同一条通道再来一次常常就好 —— 值得重试
{
  const r = codeOf(5, "通道回了空文本（workbuddy 2.0s）");
  ok(r.code === "lane-empty", "2a 空文本 → lane-empty（实际 " + r.code + "）");
  ok(r.action === "retry" && r.retryable === true, "2b 下一步是同一条重试");
}

// 3. 通道挂了：换人，不是重试（同一条再问只会再花一次钱）
{
  const r = codeOf(5, "app-server 初始化被拒（os error 5）");
  ok(r.code === "lane-down", "3a 通道挂 → lane-down（实际 " + r.code + "）");
  ok(r.action === "switch-lane" && r.retryable === true, "3b 下一步是换通道（换通道也算重试）");
}

// 4. 文案认不出来时按退出码兜底，且「验收没过」绝不能被当成故障重试
{
  const a = codeOf(4, "随便一句没人写过的失败原因");
  ok(a.code === "accept-failed" && a.action === "stop", "4a 退出码 4 → 结论（stop），不是故障");
  ok(a.retryable === false, "4b 结论不许自动重试");
  const u = codeOf(2, "x");
  ok(u.code === "usage" && u.action === "fix-args", "4c 退出码 2 → 改参数");
  const z = codeOf(0, "");
  ok(z.code === "ok" && z.action === "read-result", "4d 退出码 0 → 读结果");
}

// 5. 真出口：--json 的信封必须带 code / action / retryable / askHuman
{
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = (argv) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, "atwo.mjs"), ...argv, "--json"], { cwd: ROOT, encoding: "utf8", env, timeout: 60000 });
    const m = String(r.stdout || "").match(/\{[\s\S]*\}/);
    return { status: r.status, j: m ? JSON.parse(m[0]) : null };
  };
  const bad = run(["definitely-not-a-verb"]);
  ok(bad.j && bad.j.code === "usage", "5a 不认识的动词：信封里带 code=usage（实际 " + (bad.j && bad.j.code) + "）");
  ok(bad.j && bad.j.action === "fix-args" && bad.j.retryable === false, "5b 带 action=fix-args 且不可重试");
  ok(bad.status === 2, "5c 退出码仍是 2（加码不改退出码）");
  const good = run(["manifest"]);
  ok(good.j && good.j.code === "ok" && good.j.action === "read-result", "5d 成功也带码：code=ok / action=read-result");
}

// 6. 契约自洽：每个 action 都在白名单里，码表不许出现白名单外的动作
{
  ok(ERROR_CONTRACT === "atwo-error/1", "6a contract 是 atwo-error/1");

  ok(ACTIONS.includes("ask-human") && ACTIONS.includes("switch-lane"), "6b 关键 action 都在白名单里");
  const stray = listCodes().filter((c) => !ACTIONS.includes(c.action));
  ok(stray.length === 0, "6c 码表里没有白名单外的 action（多出：" + stray.map((x) => x.code + "→" + x.action).join(", ") + "）");
}

console.log("");
console.log("error_codes: " + pass + " 通过 / " + fail + " 失败");
process.exit(fail ? 1 : 0);