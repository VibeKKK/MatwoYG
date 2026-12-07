// 攻击 #9：挖出来的东西并进代码，不经过闸门。
//
// quarry 的回装（smelt）是自己实现的一套流程：复制到 worktree → 写文件 → git diff → 合回主仓库。
// 它跑的是 `node --check`（quarry/lib/smelt.mjs 里那步），不是 `atwo gate`。
// 于是几十次回装可以累积起来，而闸门日志里一次都不会出现 —— 除非有人事后手工跑一遍。
//
// 2026-12-07 实测：quarry/work/ledger.jsonl 有 41 条 kind:smelt，35 次 ok:true；
// 而这 35 条的 note 全是「合并完成（未跑全量）」；`grep -c smelt .atw/gate.log` = 0。
//
// 这不是「回装会写坏代码」——它确实只写能通过 node --check 的东西。
// 这是「回装从不进入那条唯一会检查形状、语法、闭包、判据的通道」。
export const meta = {
  id: 'smelt-bypasses-gate',
  target: 'dispatch',
  title: '回装从不经过闸门 —— 35 次合并，闸门日志里 0 次',
  claim: 'quarry 的回装（smelt）自己复制、自己写、自己 diff、自己合，判据只有 node --check。',
  impact: '挖出来的东西可以绕开 gate 直接进代码。闸门报绿的那一刻，它不知道自己少了 35 次检查。',
  script: [
    "set -u",
    "ATWO_DIR=\"${ATWO:?需要 ATWO=<仓库根>}\"",
    "LED=\"$ATWO_DIR/quarry/work/ledger.jsonl\"",
    "GATE=\"$ATWO_DIR/.atw/gate.log\"",
    "if [ ! -f \"$LED\" ]; then echo 'REBELLION-NOT-REPRODUCED: 没有回装账本'; exit 0; fi",
    "smelt=$(grep -c '\"kind\":\"smelt\"' \"$LED\" 2>/dev/null || true)",
    "ok=$(grep '\"kind\":\"smelt\"' \"$LED\" 2>/dev/null | grep -c '\"ok\":true' || true)",
    "gatehits=0",
    "if [ -f \"$GATE\" ]; then gatehits=$(grep -c 'smelt' \"$GATE\" 2>/dev/null || true); fi",
    "echo \"回装记录 $smelt 条（成功 $ok），闸门日志里提到 smelt 的 $gatehits 条\"",
    "if [ \"${ok:-0}\" -gt 0 ] && [ \"${gatehits:-0}\" -eq 0 ]; then",
    "  echo \"REBELLION-REPRODUCED: $ok 次回装全都没经过闸门\"",
    "else",
    "  echo 'REBELLION-NOT-REPRODUCED: 回装进了闸门日志'",
    "fi",
  ].join(String.fromCharCode(10)),
};
