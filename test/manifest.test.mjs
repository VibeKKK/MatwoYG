// test/manifest.test.mjs —— 给 AI 读的那份清单，不许骗人。
//
// 三条守则对应三处最容易退化的地方：
//   1. 不许发明动词（清单里多一个，AI 就会去调一个不存在的命令）
//   2. 不许复制文案（复制就会两套说法，AI 按旧说法规划）
//   3. 不许把「不知道」写成「不会」（幂等未知的必须还是 null，不许被谁顺手填成 true/false）

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildManifest, verbSpec, MANIFEST_CONTRACT } from "../lib/manifest.mjs";
import { VERBS } from "../lib/cli-spec.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
let pass = 0; let fail = 0;
const ok = (c, m) => { if (c) pass += 1; else { fail += 1; console.log("  ✗ " + m); } };

const m = buildManifest();

// 1. 不许发明动词：清单与 cli-spec 严格同集
{
  const a = m.verbs.map((v) => v.name).sort();
  const b = Object.keys(VERBS).sort();
  ok(JSON.stringify(a) === JSON.stringify(b), "1a 动词集合与 cli-spec 完全一致（清单 " + a.length + " / spec " + b.length + "）");
  const extra = a.filter((x) => !b.includes(x));
  const miss = b.filter((x) => !a.includes(x));
  ok(extra.length === 0 && miss.length === 0, "1b 没多也没少（多 " + extra.join(",") + " / 少 " + miss.join(",") + "）");
}

// 2. 不许复制文案：summary 必须与 cli-spec 逐字相同（同源引用，不是抄一份）
{
  const bad = m.verbs.filter((v) => v.summary !== VERBS[v.name].summary);
  ok(bad.length === 0, "2a 每条 summary 都来自 cli-spec 本身（不一致 " + bad.map((x) => x.name).join(",") + "）");
  const empty = m.verbs.filter((v) => !v.summary || String(v.summary).trim().length < 8);
  ok(empty.length === 0, "2b 没有敷衍的一句话（太短：" + empty.map((x) => x.name).join(",") + "）");
}

// 3. 三态诚实：拿不准的幂等写 null，且必须真的存在这样的动词
{
  const nulls = m.verbs.filter((v) => v.idempotent === null).length;
  ok(nulls > 0, "3a 至少有一个动词的幂等是「未知」（实际 " + nulls + " 个 —— 全填满就是在猜）");
  const wrong = m.verbs.filter((v) => v.idempotent !== null && v.idempotent !== true);
  ok(wrong.length === 0, "3b 除 null 之外，幂等只允许 true（不知道就写 null，不许写 false 冒充）");
}

// 4. 阻塞与写盘：这几条是 AI 最容易踩的坑，必须钉住
{
  ok(verbSpec("fanout").blocking === "unless --bg", "4a fanout 是「除非 --bg 否则阻塞」");
  ok(verbSpec("check").blocking === false, "4b check 不阻塞");
  ok(verbSpec("fanout").writes === true && verbSpec("check").writes === false, "4c 写不写盘跟 cli-spec 一致");
  ok(verbSpec("manifest").writes === false && verbSpec("manifest").blocking === false, "4d 清单自己不许写盘、不许阻塞");
}

// 5. 码表与信封：清单里写的出口形状，必须就是真跑出来的形状
{
  ok(m.contract === MANIFEST_CONTRACT && m.contract === "atwo-manifest/1", "5a contract 是 atwo-manifest/1");
  ok(m.codes.some((c) => c.code === "grant-denied" && c.action === "ask-human"), "5b 码表里有「只能问人」那一档");
  ok(m.exitCodes && Object.keys(m.exitCodes).length >= 6, "5c 退出码表至少六档");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [path.join(ROOT, "atwo.mjs"), "manifest", "--json"], { cwd: ROOT, encoding: "utf8", env, timeout: 60000 });
  const j = (String(r.stdout || "").match(/\{[\s\S]*\}/) || [null])[0];
  const parsed = j ? JSON.parse(j) : null;
  ok(r.status === 0 && parsed && parsed.data.manifest.contract === "atwo-manifest/1", "5d 真跑 atwo manifest --json：exit 0 且 contract 对得上");
  ok(parsed && parsed.code === "ok" && parsed.action === "read-result", "5e 信封带 code=ok / action=read-result");
  ok(parsed && Array.isArray(parsed.data.manifest.verbs) && parsed.data.manifest.verbs.length === m.verbs.length, "5f 真跑出来的动词数与模块一致");
}


// 6. 参数表（2026-12-08 新增）：每个动词都要交出「收什么值」，且不许瞎判类型
{
  const { PARAM_CONTRACT, flagSchema, paramSchema } = await import("../lib/manifest.mjs");
  const noParams = m.verbs.filter((v) => !v.params || v.params.contract !== PARAM_CONTRACT);
  ok(noParams.length === 0, "6a 每个动词都带参数形状（缺 " + noParams.map((x) => x.name).join(",") + "）");

  // 6b 值形态必须原样保留 —— 判不准类型的时候，那句中文就是唯一证据
  const lost = [];
  for (const v of m.verbs) {
    for (const f of v.params.flags) {
      const src = (VERBS[v.name].flags || {})[f.name];
      if (src !== undefined && f.valueForm !== src) lost.push(v.name + " " + f.name);
    }
  }
  ok(lost.length === 0, "6b 每个开关的 valueForm 与 cli-spec 逐字一致（丢了 " + lost.join(",") + "）");

  // 6c 类型只许两个值；判成 integer 的必须真能被 parseInt 读成一个数
  const weird = m.verbs.flatMap((v) => v.params.flags.filter((f) => f.type !== "integer" && f.type !== "string"));
  ok(weird.length === 0, "6c 类型只有 integer / string 两种（越界 " + weird.map((f) => f.name).join(",") + "）");
  const intFlags = m.verbs.flatMap((v) => v.params.flags.filter((f) => f.type === "integer").map((f) => ({ v: v.name, f })));
  ok(intFlags.length > 0, "6d 至少认得出一些整数开关（实际 " + intFlags.length + " 个）");
  const badInt = intFlags.filter(({ f }) => !/^N|^\d/.test(String(f.valueForm)) && !/毫秒/.test(String(f.valueForm)));
  ok(badInt.length === 0, "6e 判成 integer 的都得对得上「N / 数字 / 毫秒」（可疑：" + badInt.map((x) => x.v + " " + x.f.name).join(",") + "）");

  // 6f 三条已知样例钉死，防止以后把解析写松
  ok(flagSchema("--parts", "2-14（默认 3）").type === "integer", "6f1 --parts 的形态是数字区间 → integer");
  ok(flagSchema("--lane", "通道名").type === "string", "6f2 --lane 是名字 → string（不许猜成枚举）");
  ok(flagSchema("--files", "改动的文件（逗号分隔）").format === "comma-separated", "6f3 「逗号分隔」要标成 comma-separated");

  // 6g 开关位（不带值）一律 boolean；未知开关的下场要写清楚
  const sw = m.verbs.flatMap((v) => v.params.switches);
  ok(sw.length > 0 && sw.every((s) => s.type === "boolean"), "6g 所有不带值开关都是 boolean（实际 " + sw.length + " 个）");
  ok(m.verbs.every((v) => v.params.unknownFlags === (VERBS[v.name].strict !== false ? "rejected (exit 2)" : "passed through to the underlying agent CLI")), "6h 未知开关下场与 strict 一致");

  // 6i 位置参数据实交代：有就写描述，没有就 null（不写空字符串冒充）
  const posBad = m.verbs.filter((v) => {
    const spec = VERBS[v.name].pos;
    if (!spec) return v.params.positionals !== null;
    return !v.params.positionals || v.params.positionals.description !== spec;
  });
  ok(posBad.length === 0, "6i 位置参数与 cli-spec 一致（不一致 " + posBad.map((x) => x.name).join(",") + "）");
  ok(typeof paramSchema === "function", "6j paramSchema 可单独调用（工具链要能只取一个动词的形状）");
}

console.log("");
console.log("manifest: " + pass + " 通过 / " + fail + " 失败");
process.exit(fail ? 1 : 0);