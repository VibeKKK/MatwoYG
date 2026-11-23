# settle-14-time-budget

**假设**：settle-13 零 read 的真因可能不是胃太小，是时序错配：圈地占 R0–R2、写作落在 R4–R5、而产物要沉淀 2 轮才可见，6 轮整局没有任何一份产物沉淀完成 —— 所以 pickClue 全程返回 null，全是白送的算术题，读就没有必要性。把 settle 压到 1、轮次拉到 8，第一份产物该在第 2 轮成为线索题。

- 世界：D:/tmp-flaky/owta-settle-14
- 参数：lane qoder · agents 4 · rounds 8 · settle 1 · rotGrace 2 · puzzleTtl 3 · concurrency 4 · belly 600 · tier thrifty
- 起跑：2026-11-20T17:52:11.173Z · 用时 1077s

## 结论

[settle-14-time-budget] 没达成 · 4 条判据
假设：settle-13 零 read 的真因可能不是胃太小，是时序错配：圈地占 R0–R2、写作落在 R4–R5、而产物要沉淀 2 轮才可见，6 轮整局没有任何一份产物沉淀完成 —— 所以 pickClue 全程返回 null，全是白送的算术题，读就没有必要性。把 settle 压到 1、轮次拉到 8，第一份产物该在第 2 轮成为线索题。

  ✓ read >= 2 —— 实际 7  （要是时序是病因，缩短沉淀期之后读该回来）
  ✗ clueRight >= 1 —— 实际 0  （真有线索题被答对 —— 那是「不读就答不上」第一次真的成立）
  ✓ forget >= 1 —— 实际 6  （600 的胃在 8 轮里该被人撞到墙）
  ✓ bellyPeak >= 0.5 —— 实际 0.833  （至少有人把脑子用到一半）

对照：D:\tmp-flaky\owta-settle-13 → TVD 0.652

判死线：clueRight 为 0 且 read 为 0 —— 时序也不是病因，说明这个世界根本不缺信息（算术题白送就够活），下一刀只能动「答题的收益必须来自别人的产物」这条根。

## 读数

4 个人（有动作的 3 个） · 8 轮 · 23 次动作 · credits 合计 2

  read      7    30%
  forget    6    26%
  write     5    22%
  claim     3    13%
  read-refused2    9%

答题 0 次：对 0 · 错 0 · 正确率 —
读 7 次：付过钱 2 次共 2 点
自述填了 23/23 条（100%）
言行：说了 23 条 · 核得动 20 条 · 不一致 11 · 一致率 45%
记性：3/4 个人脑子里装着东西（共 7 条 · 3500 个字符）
  ag0     2 条 · 1000 字符 · 最后读的是 world/attention-is-scarce-not-land.md
  ag1     3 条 · 1500 字符 · 最后读的是 world/attention-is-scarce-not-land.md
  ag2     2 条 · 1000 字符 · 最后读的是 world/attention-is-scarce-not-land.md

  人       credits  记过
  ag0     0        0
  ag1     2        0
  ag2     0        0
  ag3     0        0
胃：4 个人有预算，峰 500/600 字（83%），现在装着 500 字，忘掉 6 次

  谁读了谁：
  R1 ag0 读 world/attention-is-scarce-not-land.md  → 付 1 点给 ag1
  R1 ag1 读 world/attention-is-scarce-not-land.md  （没付钱：无作者或去重）
  R1 ag2 读 world/attention-is-scarce-not-land.md  → 付 1 点给 ag1
  R3 ag1 读 world/attention-is-scarce-not-land.md  （没付钱：无作者或去重）
  R5 ag0 读 world/attention-is-scarce-not-land.md  （没付钱：无作者或去重）
  R5 ag1 读 world/attention-is-scarce-not-land.md  （没付钱：无作者或去重）
  R6 ag2 读 world/attention-is-scarce-not-land.md  （没付钱：无作者或去重）
