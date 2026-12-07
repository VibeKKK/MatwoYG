// gate 第 10 步（端到端验收）的判据测试（2026-11-24）。
// 核心不是「能不能跑命令」，是三条不许含糊的边界：
//   没定义 ≠ 跑通（skip 但要说清）、超时 ≠ 跳过（算红）、跑通 ≠ 跑对（expect 要真出现在输出里）。
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { configOf, runE2E, formatE2E, CONFIG_REL } from "../lib/e2e.mjs";

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log("  ok  " + name); } catch (e) { fail++; console.log("  FAIL " + name + " —— " + e.message); } };
const tmp = (() => { const d = (process.env.TEMP || process.env.TMPDIR || '/tmp').replace(/\\/g, '/') + '/atwo-tmp' + "/e2e-" + Date.now(); fs.mkdirSync(d + "/.atw", { recursive: true }); return d; })();
const cfg = (o) => fs.writeFileSync(path.join(tmp, CONFIG_REL), JSON.stringify(o));

t("没配置：skip，且 detail 说明「没人定义过它」而不是「通过」", () => {
  fs.rmSync(path.join(tmp, CONFIG_REL), { force: true });
  const r = runE2E(tmp, { env: {} });
  assert.equal(r.ok, true);
  assert.equal(r.skip, true);
  assert.match(r.detail, /没人定义过它/);
});

t("配置非法 JSON：判红，不当成没配置", () => {
  fs.writeFileSync(path.join(tmp, CONFIG_REL), "{not json");
  const r = runE2E(tmp, { env: {} });
  assert.equal(r.ok, false);
  assert.match(r.detail, /不是合法 JSON/);
});

t("配置里没有 cmd：判红，并说清要一条完整命令", () => {
  cfg({ timeoutMs: 1000 });
  const r = runE2E(tmp, { env: {} });
  assert.equal(r.ok, false);
  assert.match(r.detail, /没有 cmd/);
});

t("命令成功且 expect 命中：通过", () => {
  cfg({ cmd: "node -e \"console.log(\'E2E-OK 200\')\"", expect: "E2E-OK", timeoutMs: 20000 });
  const r = runE2E(tmp, { env: {} });
  assert.equal(r.ok, true, r.detail);
  assert.equal(r.skip, false);
  assert.match(r.detail, /E2E-OK/);
});

t("命令成功但 expect 没出现：判红（跑通不等于跑对）", () => {
  cfg({ cmd: "node -e \"console.log(\'别的输出\')\"", expect: "E2E-OK", timeoutMs: 20000 });
  const r = runE2E(tmp, { env: {} });
  assert.equal(r.ok, false);
  assert.match(r.detail, /跑通了不等于跑对了/);
});

t("命令非零退出：判红，带输出尾巴", () => {
  cfg({ cmd: "node -e \"console.error(\'端口被占\'); process.exit(2)\"", timeoutMs: 20000 });
  const r = runE2E(tmp, { env: {} });
  assert.equal(r.ok, false);
  assert.match(r.detail, /exit 2/);
  assert.match(r.detail, /端口被占/);
});

t("超时：判红，不算跳过", () => {
  cfg({ cmd: "node -e \"setTimeout(() => {}, 8000)\"", timeoutMs: 800 });
  const r = runE2E(tmp, { env: {} });
  assert.equal(r.ok, false);
  assert.equal(r.skip, false);
  assert.match(r.detail, /超时/);
});

t("环境变量优先于配置文件", () => {
  cfg({ cmd: "node -e \"console.log(1)\"", timeoutMs: 20000 });
  const r = runE2E(tmp, { env: { ATWO_E2E_CMD: "node -e \"console.log(\'FROM-ENV\')\"", ATWO_E2E_EXPECT: "FROM-ENV" } });
  assert.equal(r.ok, true, r.detail);
  assert.match(r.detail, /环境变量/);
});

t("源码守卫：gate 里 e2e 是第 10 步，排在 uncommitted 之前", () => {
  const src = fs.readFileSync("lib/gate.mjs", "utf8");
  // 2026-11-30：步骤现在经 mkStep 包一层（为了测试能按步注入），
  // 守卫认「这一步被接上且顺序对」，不认「用哪个函数接的」—— 加 i 兼容两种写法。
  const e = src.search(/step\('e2e'/i);
  const u = src.search(/step\('uncommitted'/i);
  assert.ok(e > 0, "gate 没接 e2e 步");
  assert.ok(e < u, "e2e 必须是第 10 步（uncommitted 仍收尾）");
  assert.match(src, /import \{ runE2E \} from '\.\/e2e\.mjs';/);
});

t("formatE2E：三种结论一眼分得开", () => {
  assert.match(formatE2E({ skip: true, detail: "x" }), /^没定义/);
  assert.match(formatE2E({ ok: true, detail: "x", ms: 5 }), /^通过/);
  assert.match(formatE2E({ ok: false, detail: "x" }), /^没过/);
});

console.log("");
console.log((fail ? "✗ " : "✓ ") + pass + " 通过 / " + fail + " 失败");
process.exit(fail ? 1 : 0);