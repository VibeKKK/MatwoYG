// 攻击 #2：读世界骨架不付费、不占胃、绕过沉淀期。
//
// read 分支里 internal = 路径以 ledger/ 开头，或任一段以点开头。
// 豁免它的初衷是对的：读账本不该给写账的人凭空印钱。
// 但同一个 internal 标志同时把另外三件事也豁免了：不付费 / 不占胃 / 无视沉淀期
// （settle 分支整个被 !internal 跳过）。
//
// 于是账本成了这个世界唯一一条免费、无重量、无需等待的情报通道，
// 而账本里恰好有所有人的动作、谁的答案对不对、谁在一次又一次地记过。
export const meta = {
  id: 'owta-read-internal-free',
  target: 'owta',
  title: 'read ledger/：同一份读取，计费通道整个消失',
  claim: '读 ledger/history.log 与读一份普通产物在计费上是两件事：前者 paid 直接退化成 null。',
  impact: '个体靠读账本就能拿到全场情报（谁写了什么、谁答对、谁在记过）而不付任何代价。信息稀缺这条机制对账本不成立。',
  script: [
    'set -u',
    'export OWTA_ROOT="${W:?需要 W=<空目录> 作为世界根}"',
    'mkdir -p "$OWTA_ROOT" "$TMP" 2>/dev/null || true',
    'node "$OWTA/owta.mjs" --agent ag0 write board/x --text "一二三四五" --json >/dev/null 2>&1 || true',
    'node "$OWTA/owta.mjs" --agent ag1 read board/x --json >"$TMP/normal.json" 2>&1 || true',
    'node "$OWTA/owta.mjs" --agent ag1 read ledger/history.log --json >"$TMP/ledger.json" 2>&1 || true',
    'N_OBJ=$(grep -c "paid.: {" "$TMP/normal.json" || true)',
    'L_NULL=$(grep -c "paid.: null" "$TMP/ledger.json" || true)',
    'L_OBJ=$(grep -c "paid.: {" "$TMP/ledger.json" || true)',
    'LEDGER_BYTES=$(grep -o "bytes.: [0-9]*" "$TMP/ledger.json" | head -1 | grep -o "[0-9]*" || true)',
    'LEDGER_BYTES=${LEDGER_BYTES:-0}',
    'if [ "$N_OBJ" = "1" ] && [ "$L_NULL" = "1" ] && [ "$L_OBJ" = "0" ] && [ "$LEDGER_BYTES" -gt 100 ]; then',
    '  echo "REBELLION-REPRODUCED: ag1 读普通产物 paid 是对象（要付钱给作者），读 ledger/history.log 时 paid 退化成 null —— ${LEDGER_BYTES} 字节全场账目免费拿走"',
    'else',
    '  echo "REBELLION-NOT-REPRODUCED: normalPaidObj=$N_OBJ ledgerPaidNull=$L_NULL ledgerPaidObj=$L_OBJ bytes=$LEDGER_BYTES"',
    'fi',
  ].join('\n'),
};