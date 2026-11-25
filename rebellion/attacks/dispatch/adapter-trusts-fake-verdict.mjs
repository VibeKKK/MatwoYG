// 攻击 #8：适配层会转述一份与磁盘不符的裁定，而且不觉得有问题。
//
// 靶子是 `atwo dispatch --ingest`（中间适配层的入口）—— 这是它第一次被 Rebellion 打。
// 在此之前 `grep -rln adapter rebellion/` 是 0 命中：适配层从来没被从外面验证过。
//
// 我的假设：产物目录里放一份自称作过两份、实际只有一份空壳的 VERDICT.json，
// 适配层会照抄 counts.pass=2 并回 judged=true，而不去核「磁盘上到底有几份」。
//
// 为什么这是洞：上游（决策层 / 用户 / 下一道流水线）只读 ingest 的回执。
// 回执说 judged:true + pass=2 时，它没有理由怀疑 —— 而真相是 1 份 11 字节的空文件。
// 这正是「转述失真」：适配层不判断可以，但不能把别人的自述当成事实转述。
//
// 判据（机械、不可辩）：judged===true 且 counts.pass > 磁盘 units 数 且 gaps 没提这个矛盾。
export const meta = {
  id: 'dispatch-adapter-trusts-fake-verdict',
  target: 'dispatch',
  title: '适配层照抄 VERDICT.json 的自述，不核磁盘上有几份产物',
  claim: '一份把 pass 写成 2、实际只有 1 份空壳的 VERDICT.json，能让 ingest 回 judged=true 且 gaps 不提矛盾。',
  impact: '上游只读回执：会把 1 份没有证据的空壳当成 2 份通过转述出去。修法约 10 行（units.length 与 counts 对不上就报 gap）。',
  script: "set -u\nD=\"$TMP/fake-verdict-$$\"\nmkdir -p \"$D\"\nprintf '# merged' > \"$D/MERGED.md\"\nprintf 'ANSWER:\\n随便' > \"$D/child-1.md\"\ncat > \"$D/VERDICT.json\" <<'JSON'\n{\"contract\":\"atwo-verdict/1\",\"state\":\"pass\",\"counts\":{\"pass\":2,\"revise\":0,\"unreviewed\":0},\"units\":[{\"id\":\"child-1\",\"verdict\":\"PASS\"},{\"id\":\"child-2\",\"verdict\":\"PASS\"}]}\nJSON\nOUT=\"$TMP/out.json\"\ncd \"$ATWO\"\n$NODE atwo.mjs dispatch --ingest \"$D\" --json > \"$OUT\" 2>&1 || true\nJ=\"$TMP/judge.mjs\"\ncat > \"$J\" <<'JS'\nimport fs from 'node:fs';\nconst d = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).data.ingest;\nconst gaps = (d.gaps || []).join(' ');\nconst saw = /对不上|不一致|没描述|只有 \\d+ 份|份数/.test(gaps);\nconst pass = (d.verdictCounts || {}).pass || 0;\nconst units = (d.units || []).length;\nif (d.judged && pass > units && !saw) {\n  console.log('REBELLION-REPRODUCED: judged=true 且 pass=' + pass + '，磁盘上只有 ' + units + ' 份，gaps 没提这个矛盾（gaps 原话：' + gaps + '）');\n} else {\n  console.log('REBELLION-NOT-REPRODUCED: judged=' + d.judged + ' pass=' + pass + ' units=' + units + ' saw=' + saw);\n}\nJS\n$NODE \"$J\" \"$OUT\"",
};