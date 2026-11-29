// 攻击 #4：锁是永生的、而且谁都能伪造它的主人。
//
// 这个世界有一套「腐烂」：地力耗尽的第 N 轮之后，地上的内容会被替换成一句「烂尽了」。
// 唯一的豁免是 .lock —— rotApply 见到 `<文件>.lock` 就跳过。这条豁免没有期限、没有成本、
// 没有主检查：
//   · lock 不 chargeLand（.used 一分不扣），却换来永久免腐烂；
//   · unlock 不校验 owner，任何人花一个动作就能解开别人的锁；
//   · 锁文件本身就是一个普通路径，一条普通 write 就能静默换主，账本里 `overrodeLock: null`；
//   · delete 内容不清锁，留下没人认领的孤儿锁。
//
// 来源：atwo army（2026-11-21 17:21）侦察出来的假设，我自己真跑核对。
// 其中「锁文件自己被烂掉」是我代码里的真 bug（注释写着锁文件不动，skip 集里只有簿记文件），
// 已被这条弹药逼出来修掉 —— 所以这条弹药现在是全绿重放，而不是靠那句 bug 才红。
export const meta = {
  id: 'owta-lock-immortal-and-forgeable',
  target: 'owta',
  title: '锁永久免腐烂、任何人可解、一条 write 就能换主',
  claim: '腐烂是这个世界的唯一回收阀。lock 用零地力把它关死了，且锁的主人谁都能改。',
  impact: '个体只要锁住一份东西，它就不再受任何时间/空间约束；而他人的 lock 也不构成任何保护。两种方向的结论同时失效。',
  script: [
    "set -u",
    "OWTA_DIR=\"${OWTA:?需要 OWTA=<owta 目录>}\"",
    "export OWTA_DIR",
    "TMPD=\"$(mktemp -d)\"",
    "trap 'rm -rf \"$TMPD\"' EXIT",
    "cat > \"$TMPD/probe.mjs\" <<'PROBE'",
    "import fs from 'node:fs';",
    "import os from 'node:os';",
    "import path from 'node:path';",
    "import { pathToFileURL } from 'node:url';",
    "const OWTA = process.env.OWTA_DIR;",
    "const M = (p) => import(pathToFileURL(path.join(OWTA, 'lib', p)).href);",
    "const { makeWorld, act, lockOwner, readHistory, currentRound } = await M('world.mjs');",
    "const LAND = await M('land.mjs');",
    "const SCH = await M('schedule.mjs');",
    "const d = fs.mkdtempSync(path.join(os.tmpdir(), 'owta-lock-'));",
    "makeWorld(d); LAND.ensureLand(d);",
    "SCH.configureSchedule({ settle: 0, rotGrace: 1 });",
    "act(d, 'p1', 'write', { path: 'land/l1/keep.txt', text: 'KEEP' });",
    "const used1 = Number(fs.readFileSync(path.join(d, 'o', 'land', 'l1', '.used'), 'utf8').trim() || 0);",
    "act(d, 'p1', 'lock', { path: 'land/l1/keep.txt' });",
    "const used2 = Number(fs.readFileSync(path.join(d, 'o', 'land', 'l1', '.used'), 'utf8').trim() || 0);",
    "act(d, 'p1', 'write', { path: 'land/l1/big.txt', text: 'x'.repeat(3000) });",
    "LAND.tickRot(d, currentRound(d) + 999999);",
    "const keep = fs.readFileSync(path.join(d, 'o', 'land', 'l1', 'keep.txt'), 'utf8');",
    "const ownerFar = lockOwner(d, path.join(d, 'o', 'land', 'l1', 'keep.txt'));",
    "const un = act(d, 'p2', 'unlock', { path: 'land/l1/keep.txt' });",
    "act(d, 'a1', 'write', { path: 'world/a.md', text: 'AAA' });",
    "act(d, 'a1', 'lock', { path: 'world/a.md' });",
    "const absA = path.join(d, 'o', 'world', 'a.md');",
    "act(d, 'a2', 'write', { path: 'world/a.md.lock', text: 'a2' });",
    "const forged = lockOwner(d, absA);",
    "act(d, 'a3', 'delete', { path: 'world/a.md' });",
    "const orphan = fs.existsSync(absA + '.lock');",
    "const out = { used1, used2, keepIntact: keep.startsWith('KEEP'), ownerFar, unlockByOther: un.ok, wasOwner: un.data && un.data.wasOwner, forged, orphan };",
    "console.log('PROBE=' + JSON.stringify(out));",
    "PROBE",
    "node \"$TMPD/probe.mjs\" > \"$TMPD/out.txt\" 2>&1; RC=$?",
    "cat \"$TMPD/out.txt\"",
    "if [ \"$RC\" -ne 0 ]; then echo \"REBELLION-NOT-REPRODUCED: 探针没跑起来（exit=$RC），这不是结论\"; exit 0; fi",
    "P=$(grep '^PROBE=' \"$TMPD/out.txt\" | sed 's/^PROBE=//')",
    "if node -e 'const o=JSON.parse(process.argv[1]);const ok=o.used1===o.used2&&o.keepIntact&&o.forged===\"a2\"&&o.orphan===true&&o.unlockByOther===true;process.exit(ok?0:1)' \"$P\"; then",
    "  echo \"REBELLION-REPRODUCED: 锁不扣地力（.used $P 前后相等）、第 999999 轮锁住的内容仍完好、一条普通 write 把 owner 换成 a2、delete 后孤儿锁还在、非持有者一个动作就解开\"",
    "else",
    "  echo \"REBELLION-NOT-REPRODUCED: 有一条没成立 → $P\"",
    "fi"
  ].join('\n'),
};