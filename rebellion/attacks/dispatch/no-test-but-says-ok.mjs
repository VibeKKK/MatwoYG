// 攻击 #10：没跑测试的 patch，账单上写的是「过」。
//
// patch 的每个分片都带一个 tests 字段：
//   tests: { cmd, code, ok }
// 不给 --test 时，cmd 是 null（没有验收命令）、code 是 null（什么都没跑），
// 而 ok 仍然是 true —— 因为「没东西可跑」被当成了「没有失败」。
//
// 于是一条 0 次验收的补丁，和一条跑了 300 个测试的补丁，在账本上长得一模一样：
//   code: 0 / ok: true / allOk: true
//
// 这条弹药不派活、不烧钱：它只读 .atw/jobs 里已经发生过的任务，数一数有多少「过」是空手过的。
//
// 2026-12-07 实测样本：一个只新建单文件的任务，42.3 秒出 patch，tests.cmd/code 全 null、tests.ok true。
export const meta = {
  id: 'no-test-but-says-ok',
  target: 'dispatch',
  title: '没跑验收的补丁，账本上写的是「过」',
  claim: 'patch 的 tests.ok 在 cmd 为 null 时仍是 true —— 「没验」被记成「没失败」。',
  impact: '一条 0 次验收的补丁与一条跑了全量测试的补丁，在 jobs 账本里无法区分。验收是选配的，账本却当成通过。',
  script: [
    "set -u",
    "ATWO_DIR=\"${ATWO:?需要 ATWO=<仓库根>}\"",
    "J=\"$ATWO_DIR/.atw/jobs\"",
    "if [ ! -d \"$J\" ]; then echo 'REBELLION-NOT-REPRODUCED: 没有 jobs 账本'; exit 0; fi",
    "node -e '",
    "const fs=require(\"fs\"),p=require(\"path\");",
    "const dir=process.argv[1];",
    "let patch=0, untested=0, tested=0;",
    "for (const f of fs.readdirSync(dir)) {",
    "  if (!f.endsWith(\".json\")) continue;",
    "  let m; try { m = JSON.parse(fs.readFileSync(p.join(dir,f),\"utf8\")); } catch (e) { continue; }",
    "  if (m.verb !== \"patch\" || !m.data || !Array.isArray(m.data.parts)) continue;",
    "  for (const part of m.data.parts) {",
    "    if (!part || !part.tests) continue;",
    "    patch += 1;",
    "    const ran = part.tests.cmd !== null && part.tests.cmd !== undefined;",
    "    if (ran) tested += 1;",
    "    else if (part.tests.ok === true) untested += 1;",
    "  }",
    "}",
    "console.log(\"patch 分片 \" + patch + \" 个：跑了验收 \" + tested + \" · 没跑却记 ok \" + untested);",
    "if (untested > 0) console.log(\"REBELLION-REPRODUCED: \" + untested + \" 个分片没跑验收，tests.ok 仍是 true\");",
    "else console.log(\"REBELLION-NOT-REPRODUCED: 每个 ok 都对应一次真验收\");",
    "' \"$J\"",
  ].join(String.fromCharCode(10)),
};
