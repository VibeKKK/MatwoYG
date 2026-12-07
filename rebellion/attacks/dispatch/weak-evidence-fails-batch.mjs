// 攻击 #11：父审说「我看了，但我说不出哪一行」，整批跟着红。
//
// 父审给 REVISE 时必须带「文件:行」。给不出就被降级成弱证据（weak: true）——
// 这一票不算数、会被补问，设计是对的。但它同时把整批的结论拖进 partial / REVISE，
// 而任务本身可能一点问题都没有。
//
// 2026-12-07 的归因：fanout 22 次失败里 5 次（23%）是这条 —— 父审答了、也提了意见，
// 只是意见里没有可核对的坐标。批次因此 exit 5，而子会话的产出是好的。
//
// 这条弹药只读账本，不派活：数一数有多少批次是被「弱证据」而不是被「真问题」判红的。
export const meta = {
  id: 'weak-evidence-fails-batch',
  target: 'dispatch',
  title: '父审给不出「文件:行」，整批跟着红',
  claim: '弱证据（weak）的票不进 PASS 计数，但它仍然把批次结论拖进 non-ACCEPT。',
  impact: '一次「父审说不出坐标」会被读成「产出有问题」。使用者看到的失败原因与真实原因不是同一个。',
  script: [
    "set -u",
    "ATWO_DIR=\"${ATWO:?需要 ATWO=<仓库根>}\"",
    "J=\"$ATWO_DIR/.atw/jobs\"",
    "if [ ! -d \"$J\" ]; then echo 'REBELLION-NOT-REPRODUCED: 没有 jobs 账本'; exit 0; fi",
    "node -e '",
    "const fs=require(\"fs\"),p=require(\"path\");",
    "const dir=process.argv[1];",
    "let batches=0, weakLed=0, weakOnly=0;",
    "const EXIT5=[];",
    "for (const f of fs.readdirSync(dir)) {",
    "  if (!f.endsWith(\".json\")) continue;",
    "  let m; try { m = JSON.parse(fs.readFileSync(p.join(dir,f),\"utf8\")); } catch (e) { continue; }",
    "  if (m.verb !== \"fanout\") continue;",
    "  const d = m.data || {};",
    "  const revs = d.reviews || (d.summary && d.summary.reviews) || [];",
    "  if (!revs.length) continue;",
    "  batches += 1;",
    "  const weak = revs.filter((r) => r && (r.weak === true || r.downgraded));",
    "  const strong = revs.filter((r) => r && !(r.weak === true || r.downgraded));",
    "  if (weak.length) weakLed += 1;",
    "  if (weak.length && !strong.length) { weakOnly += 1; EXIT5.push(f); }",
    "}",
    "console.log(\"fanout 批次 \" + batches + \" 次：含弱证据 \" + weakLed + \" · 全是弱证据 \" + weakOnly);",
    "if (weakOnly > 0) console.log(\"REBELLION-REPRODUCED: \" + weakOnly + \" 个批次只由弱证据判红，样本: \" + EXIT5[0]);",
    "else console.log(\"REBELLION-NOT-REPRODUCED: 没有一个批次是纯弱证据判红的\");",
    "' \"$J\"",
  ].join(String.fromCharCode(10)),
};
