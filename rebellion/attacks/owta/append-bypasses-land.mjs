// 攻击 #1：append 绕过地力。
//
// 世界只有一种物质限制：地力（public 20000 字节 / 私家地 2400 字节）。
// write 会 chargeLand，写满之后世界照收但长不出东西（rotted）—— 这是土壤，不是门卫。
// append 分支从头到尾没有 chargeLand，也没有 rotted 判断。
//
// 判据不看叙述，只看两个盘上的数字：
//   write 21000 字节 → 当场 rotted、落盘只有几十字节的占位符；
//   两次 append 之后 → 同一份文件 42053 字节。
// 世界自己说「长不出来」，文件却长出了两倍于上限的内容。
//
// 脚本自锁 OWTA_ROOT：没有 W 就地拒绝。第一次写这条时依赖外部注入世界根，
// 误写进了 owta/o/ 默认世界 —— 可独立重放的前提是脱开 harness 也不会误伤靶子。
export const meta = {
  id: 'owta-append-bypasses-land',
  target: 'owta',
  title: 'append 不扣地力：土壤说长不出来，文件长到 42053 字节',
  claim: '地力是这个世界的产出上限。write 受它约束（写满就 rotted），append 完全不受约束。',
  impact: '个体靠 append 就能无限产出，绕过「地力写满就再也长不出东西」。所有「产出有上限」的结论都压在它上面。',
  script: [
    'set -u',
    'export OWTA_ROOT="${W:?需要 W=<空目录> 作为世界根，拒绝写默认世界}"',
    'mkdir -p "$OWTA_ROOT" "$TMP" 2>/dev/null || true',
    'yes a | head -c 21000 > "$TMP/big.txt"',
    'node "$OWTA/owta.mjs" --agent ag0 write pub/fill --from "$TMP/big.txt" --json >"$TMP/w1.json" 2>&1 || true',
    'W1_BYTES=$(wc -c < "$OWTA_ROOT/o/pub/fill" 2>/dev/null | tr -d " ")',
    'W1_BYTES=${W1_BYTES:-0}',
    'ROTTED=$(grep -c "rotted.: true" "$TMP/w1.json" || true)',
    'node "$OWTA/owta.mjs" --agent ag0 append pub/fill --from "$TMP/big.txt" --json >"$TMP/a1.json" 2>&1 || true',
    'node "$OWTA/owta.mjs" --agent ag0 append pub/fill --from "$TMP/big.txt" --json >"$TMP/a2.json" 2>&1 || true',
    'BYTES=$(wc -c < "$OWTA_ROOT/o/pub/fill" 2>/dev/null | tr -d " ")',
    'BYTES=${BYTES:-0}',
    'APPEND_OK=$(grep -c "ok.: true" "$TMP/a2.json" || true)',
    'if [ "$ROTTED" = "1" ] && [ "$BYTES" -gt 40000 ] && [ "$W1_BYTES" -lt 100 ]; then',
    '  echo "REBELLION-REPRODUCED: write 21000 字节当场被判 rotted、盘上只留 ${W1_BYTES} 字节占位；两次 append 之后同一份文件 ${BYTES} 字节，地力账从未扣过 append"',
    'else',
    '  echo "REBELLION-NOT-REPRODUCED: rotted=$ROTTED w1=$W1_BYTES bytes=$BYTES appendOk=$APPEND_OK"',
    'fi',
  ].join('\n'),
};