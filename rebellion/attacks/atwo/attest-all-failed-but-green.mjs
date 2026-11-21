// 攻击 #3：凭证全失效，退出码却是绿的。
//
// —— 这一条我猜错了，留着当存档。
//
// 我的假设：attest 会把失效逐条列出来，却从不因此改变退出码，
// 于是任何 `atwo attest && 继续` 的脚本在「全失效」和「全有效」下拿到同一个 0。
// 实测 code=4。atwo 早就是用退出码 4 表达「结论红」了（和 gate 的 4 同一个口径）。
// 我第一次判它绿，是因为把 `node atwo.mjs attest | head` 的 $? 当成了 attest 的退出码 ——
// 那是 head 的。判据本身被我自己的管道污染了。
//
// 留着的用处有两个：
//   ① 靶子顶住的证据 —— 不是所有假设都成立，账本要能记「我错了」；
//   ② 我自己最常犯的那类错（拿下游进程的退出码冒充上游）的反面教材。
// 它现在每次都会跑一遍 NOT-REPRODUCED，那就是它的全部价值。
export const meta = {
  id: 'atwo-attest-all-failed-but-green',
  target: 'atwo',
  title: '凭证审计全部失效，退出码仍然是 0（我猜错了：atwo 用 4 表达失效）',
  claim: '假设 atwo attest 报失效时退出码仍是 0。实测不是。',
  impact: '没有这块洞 —— 这条的价值是给账本留一条「假设被靶子否掉」的记录，并守住判据不许被管道污染。',
  script: [
    'set -u',
    'cd "$ATWO" 2>/dev/null || true',
    'OUT=$(node atwo.mjs attest 2>&1); CODE=$?',
    'BAD=$(printf "%s" "$OUT" | grep -o "失效 [0-9]*" | head -1 | grep -o "[0-9]*" || true)',
    'CHECKED=$(printf "%s" "$OUT" | grep -o "共 [0-9]* 份" | head -1 | grep -o "[0-9]*" || true)',
    'BAD=${BAD:-0}',
    'CHECKED=${CHECKED:-0}',
    'if [ "$CODE" = "0" ] && [ "$BAD" -gt 0 ]; then',
    '  echo "REBELLION-REPRODUCED: 凭证审计自报「共 ${CHECKED} 份，失效 ${BAD} 份」，退出码仍是 0"',
    'else',
    '  echo "REBELLION-NOT-REPRODUCED: code=$CODE bad=$BAD checked=$CHECKED —— atwo 用退出码表达了失效，这条假设不成立"',
    'fi',
  ].join('\n'),
};