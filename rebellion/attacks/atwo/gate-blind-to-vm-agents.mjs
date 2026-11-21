// 攻击 #4：atwo 的闸门看不全 atwo 自己。
//
// gate 的 syntax 步（lib/gate.mjs:110-113）扫描集是写死的两项：
//   ['atwo.mjs', ...lib/*.mjs]
// vm/ 与 agents/ 不在里面。未跟踪文件本来还有一条逃生口（只记 ⚠ 不判红），
// 但那个逃生口的例外是「closureOf(atwo.mjs) 静态闭包内的文件」——
// 而 agents/ 是按名字动态 import 的（ask <lane> 才装载对应文件），静态爬不到。
//
// 于是：一个语法错的 agents 文件、一个语法错的 vm 文件，闸门全绿。
// 这不是「半成品不该阻塞」的设计，这是「检查范围写死成了两个目录」。
// 在副本里打，不动靶子本体（约束①：只读）。
//
// 2026-11-21 18:0x 复跑：**顶住了**。lib/gate.mjs 的 CORE_DIRS 已改成 ['lib','vm','agents']，
// 注释里写着「2026-11-21 Rebellion 打穿：原来只扫 atwo.mjs + lib/*.mjs」。
// 这条弹药不退役 —— 从「打洞」变成「回归测试」：只要有人把扫描集缩回去，它立刻重新变红。
export const meta = {
  id: 'atwo-gate-blind-to-vm-agents',
  target: 'atwo',
  title: '闸门全绿，agents/ 里躺着一个跑不起来的文件',
  claim: 'atwo gate 的 syntax 步只扫 atwo.mjs 与 lib/*.mjs；vm/ 与 agents/ 根本没进扫描集 —— 不是判了不红，是压根没看。',
  impact: '改了 agents/*.mjs 或 vm/*.mjs 写坏一句语法，gate 报「N 个文件语法通过 · 可以提交了」。atwo ask 一跑才炸，而那时候闸门的结论已经被人信过了。',
  script: [
    'set -u',
    'REPO="$TMP/repo"',
    'rm -rf "$REPO"; mkdir -p "$REPO"',
    'for d in atwo.mjs lib vm agents package.json; do cp -r "$ATWO/$d" "$REPO/" 2>/dev/null || true; done',
    'echo "export const x = ;" > "$REPO/agents/zz_broken_probe.mjs"',
    'echo "export const y = ;" > "$REPO/vm/zz_broken_probe.mjs"',
    'GREEN=0',
    'cd "$REPO" || exit 1',
    'if node atwo.mjs gate --no-tests >"$TMP/gate.txt" 2>&1; then GREEN=1; fi',
    'SYNTAX_LINE=$(grep syntax "$TMP/gate.txt" | head -1 || true)',
    'if [ "$GREEN" = "1" ]; then',
    '  echo "REBELLION-REPRODUCED: 副本里 agents/ 与 vm/ 各躺一个语法错文件（export const x = ;），atwo gate --no-tests 仍全绿并说可以提交 —— 扫描集写死成 atwo.mjs + lib/*.mjs。syntax 行：${SYNTAX_LINE}"',
    'else',
    '  echo "REBELLION-NOT-REPRODUCED: gate 判红了，说明它看见坏文件了"',
    'fi',
  ].join('\n'),
};