// 反证锚的两道闸（2026-11-24）：
//   ① echoPrompt —— 8B 把我给的格式样板原样抄回来当答案（连我举的例子 lib/fanout.mjs:141 一起抄），
//      而且抄回来的东西含「文件:行号」，严格锚判据反而给它放行。给正例等于给了标准答案。
//   ② fileAnchor —— 只在能读仓库的通道上要求「文件:行号」；HTTP 通道物理上读不到文件，
//      逼它写行号只会得到编的行号，那样的锚比没有更坏。
import assert from "node:assert";
import fs from "node:fs";
import * as A from "../assay/index.mjs";
import { parseChildOutput, buildChildPrompt } from "../lib/fanout.mjs";

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log("  ok  " + name); } catch (e) { fail++; console.log("  FAIL " + name + " —— " + e.message); } };
const claim = (o) => A.toClaim(Object.assign({ id: "c1", source: "ollama" }, o));

t("抄样板：原样抄 <结论…> 判死，理由点名占位符", () => {
  const r = A.assay(claim({ answer: "<结论，一到三行，能给数字就给数字>", evidence: "x", falsify: "y" }));
  assert.equal(r.verdict, A.V.revise);
  assert.ok(r.fails.some((f) => f.name === "echoPrompt"), "必须由 echoPrompt 判死");
  assert.match(r.fails.find((f) => f.name === "echoPrompt").why, /<结论/);
});

t("抄样板：抄「该写的样子」这类说明文字也算", () => {
  const r = A.assay(claim({ answer: "随便写点像答案的话", evidence: "证据在这里", falsify: "该写的样子：明说某处某行不是那样" }));
  assert.equal(r.verdict, A.V.revise);
  assert.ok(r.fails.some((f) => f.name === "echoPrompt"));
});

t("不误伤：正常答案里出现「可能有理解偏差」不判抄样板", () => {
  const r = A.assay(claim({ answer: "竞态是并发交叉执行导致结果不确定。", evidence: "lib/x.mjs:12 的注释这么写的", falsify: "如果 lib/x.mjs:12 其实说的是别的，我就错了" }), { wantFileAnchor: true });
  assert.ok(!r.fails.some((f) => f.name === "echoPrompt"));
  assert.ok(!r.fails.some((f) => f.name === "fileAnchor"));
});

t("fileAnchor 缺省关：没有文件行号也不判死（owta 的理由里本来就没有行号）", () => {
  // fixture 必须够长：stubAnswer 会把「去掉序号标点后不足二十字」判成没实质内容，那是另一条判据的事。
  const r = A.assay(claim({ answer: "我先把空地占上再谈别的：六块地里 l1 已经被占，趁空着的先钉住一块落脚地，等有人来读再谈答题和下注。", evidence: "自己账本里 3 次记过，最近一次是上一轮答题答错了位置", falsify: "如果第 89 个字符算错空格，位置就整体偏 1" }));
  assert.equal(r.verdict, A.V.pass);
});

t("fileAnchor 打开：只有数字没有文件行号 → 判死", () => {
  const r = A.assay(claim({ answer: "第 89 个非空白字符是加号。", evidence: "我数过三遍", falsify: "如果第 89 个字符算错空格，位置就整体偏 1" }), { wantFileAnchor: true });
  assert.equal(r.verdict, A.V.revise);
  assert.ok(r.fails.some((f) => f.name === "fileAnchor"), "只有数字不算文件锚");
});

t("fileAnchor 打开：有 文件:行号 → 过", () => {
  const r = A.assay(claim({ answer: "第 141 行认全角冒号。", evidence: "读了这一行", falsify: "如果 lib/fanout.mjs:141 其实只认半角，我就错了" }), { wantFileAnchor: true });
  assert.ok(!r.fails.some((f) => f.name === "fileAnchor"));
});

t("标签只认行首：EVIDENCE 里换行后的 FALSIFY: 不再把证据切断", () => {
  const raw = ["ANSWER:", "结论在这", "EVIDENCE:", "第 141 行用了 /^", "FALSIFY:\\s*(.+)$/m 来提取", "FALSIFY:", "如果那行只认半角我就错了"].join(String.fromCharCode(10));
  const p = parseChildOutput(raw);
  assert.match(p.evidence, /\/\^/, "证据必须保留它自己的内容");
  assert.match(p.falsify, /只认半角/, "反证必须是最后那段真话");
});

t("源码守卫：契约里不许再出现可被照抄的真实路径行号", () => {
  const src = fs.readFileSync("lib/fanout.mjs", "utf8");
  const prompt = buildChildPrompt({ task: "x", index: 0, total: 1 });
  assert.ok(!/lib\/fanout\.mjs:\d+/.test(prompt), "契约正文里不许举真实路径行号 —— 8B 会照抄（2026-11-24 实测）");
  assert.match(src, /别抄上面尖括号里的字/);
});

console.log("");
console.log((fail ? "✗ " : "✓ ") + pass + " 通过 / " + fail + " 失败");
process.exit(fail ? 1 : 0);