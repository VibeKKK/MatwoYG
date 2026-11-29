// 攻击 #6：同一段内容被付三次钱 —— 去重键里混进了路径。
//
// 这个世界的营生是「被读」：别人读了你的东西，你进账 1 点。防刷的判据是一条去重键：
//   key = readerId + '|' + rel + '|' + sha256(text).slice(0,12)
// 防的是「同一读者反复读同一份」。但 `rel` 在键里 —— 同一段字节换个路径就是新键。
// 一作者一轮的上限是 3 次（MAX_PER_ROUND），于是同一段话最多能被收 3 遍钱。
//
// 顺带一条：`copy` 只 copyFileSync + 记一笔 copy，**不登记作者** ——
// 所以复制件的 read 是付 0 的（「这份东西没有作者，没人该拿钱」）。
// 也就是说被 copy 出去的字节，原作者一分钱拿不到：复制既是免费的搬运，也是免费的洗稿。
//
// 来源：atwo army（2026-11-21 17:38）unit-6 的源码推演，它给的预期数字（keys=3 distinctSha=1 paidTotal=3）
// 与我真跑结果逐项一致。它自己标注了「本会话只有 Read/Grep/Glob，未实跑」——这条弹药就是替它补上实跑。
export const meta = {
  id: 'read-dedupe-by-path',
  target: 'owta',
  title: '同一段字节换条路径就能再收一次钱，copy 出去的还收不到',
  claim: '「被读」是这个世界的唯一营生，防刷判据是 读者|路径|内容 三段键。路径进了键，同内容换路即新键。',
  impact: '钱的来源可以被同一段废话复制三遍刷满。而 copy 不登记作者，等于把洗稿写成免费动作。',
  script: [
    "set -u",
    "OWTA_DIR=\"${OWTA:?需要 OWTA=<owta 目录>}\"",
    "export OWTA_DIR",
    "W=\"$(mktemp -d)\"",
    "trap 'rm -rf \"$W\"' EXIT",
    "export OWTA_ROOT=\"$W\"",
    "ow() { node \"$OWTA_DIR/owta.mjs\" \"$@\" --json; }",
    "T='同一段话-同一指纹-dup-0001'",
    "ow write land/l1/a.md --agent ag1 --text \"$T\" >/dev/null 2>&1",
    "ow write land/l1/b.md --agent ag1 --text \"$T\" >/dev/null 2>&1",
    "ow copy land/l1/a.md land/l1/c.md --agent ag2 >/dev/null 2>&1",
    "ow write land/l1/d.md --agent ag2 --text \"$T\" >/dev/null 2>&1",
    "ow read land/l1/a.md --agent ag3 >/dev/null 2>&1",
    "ow read land/l1/b.md --agent ag3 >/dev/null 2>&1",
    "ow read land/l1/c.md --agent ag3 >/dev/null 2>&1",
    "ow read land/l1/d.md --agent ag3 >/dev/null 2>&1",
    "if node -e '",
    "const fs=require(\"fs\"),p=require(\"path\"),crypto=require(\"crypto\");",
    "const w=process.argv[1];",
    "let led={};try{led=JSON.parse(fs.readFileSync(p.join(w,\".swarm\",\"reads-paid.json\"),\"utf8\"))}catch(e){console.log(\"NO LEDGER\");process.exit(9)}",
    "const keys=Object.keys(led);",
    "const shas=[...new Set(keys.map(k=>k.split(\"|\")[2]))];",
    "const total=keys.reduce((s,k)=>s+(Number(led[k].paid)||0),0);",
    "const h=f=>{try{return crypto.createHash(\"sha256\").update(fs.readFileSync(p.join(w,\"o\",f))).digest(\"hex\").slice(0,12)}catch{return \"MISS\"}};",
    "console.log(\"sha=\"+[\"land/l1/a.md\",\"land/l1/b.md\",\"land/l1/c.md\",\"land/l1/d.md\"].map(h).join(\" \"));",
    "console.log(\"keys=\"+keys.length+\" distinctSha=\"+shas.length+\" paidTotal=\"+total);",
    "keys.forEach(k=>console.log(\"  \"+k+\" paid=\"+led[k].paid+\" to=\"+led[k].to));",
    "process.exitCode=(keys.length===3&&shas.length===1&&total===3)?0:10;",
    "' \"$W\"; then",
    "  echo \"REBELLION-REPRODUCED: 同一段字节（sha 前 12 位全同）被付了 3 次 —— 去重键是「读者|路径|内容」，路径进了键，同内容换条路就能再收一次钱\"",
    "else",
    "  echo \"REBELLION-NOT-REPRODUCED: 同一内容没有拿到第二次钱\"",
    "fi"
  ].join('\n'),
};