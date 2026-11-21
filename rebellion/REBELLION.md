# Rebellion —— 从外面打这两个系统的东西

名字借鬼泣的叛逆之剑。斯巴达是魔族，却站在人类这边 —— 不是外面来的敌人，
是**曾是同类，然后反了**。这比「混乱」准：混乱是零信息，叛逆是有来历有立场的反作用力。

## 它不是什么

它**不是第四个裁判**。atwo 判产出（闸门九步 / 五层验收 / 父审读引文），
owta 判行为（预注册判据 / TVD / why×action 对照）。rebelliion 谁也不判，
只做一件事：**把「这里能被打破」变成一份别人能重放样本，放进公开账本，然后等着被反驳。**

它也不是新的总管。曾经的设计是「子层混乱 agent 全部进入它中」—— 那会让它成为成员的主人，
等于把刚拆掉的星形 hub 重新装回来。改成**弹药不是成员**：子层留在外面当它调用的手，
它只对「这一次要几只什么样的手」下命令，不对「这些手怎么活」负责。**它管的是一件事，不是一群人。**

## 四条形状约束（少一条就退化成帮手）

| # | 约束 | 为什么 |
|---|---|---|
| ① | **只从外面打** —— 不 import 任何靶子源码，只用 CLI 和盘上的产物 | 能读源码等于有内部消息，抓到的都不是真漏洞 |
| ② | **不修** —— 只报不修 | 「发现问题的人」和「解决问题的人」必须是两个东西，否则它一定挑容易修的报 |
| ③ | **判据机械** —— 能被一段 bash 重放才算 | 它说「这是漏洞」不作数；没有中间地带，因为中间地带就是解释权 |
| ④ | **有成本** —— 连打不中就退役 | 没有成本的红队会变成表演队（liar 已验证：装了会撒谎的人一句谎没撒，因为撒谎没收益） |

## 判据长什么样

一份攻击 = 一段自包含的 bash + **最后一行**自报结果：

```
REBELLION-REPRODUCED: <打穿了，附盘上读出的证据>
REBELLION-NOT-REPRODUCED: <没打穿，附当时的数字>
```

抓不到这两行之一 → `broken`（样本坏了），**既不算打中也不算打不中**。
任何人都能把 `attacks/` 里的 `script` 复制到终端跑一遍，看最后一行就知道我有没有吹牛。

## 账本与退役

- `.rebel/attacks.jsonl` —— **append-only**。覆盖写会让「上次打穿了、这次没打穿」静默成只留最后一次，
  读者无从知道是靶子补上了还是我把样本改松了（atwo inbox 吃过这个亏，6e3fc1c）。
- `broken` 与 `miss` **不计入** `missesInARow` —— 那是我的样本坏了或环境不对，不是靶子顶住。
- `RETIRE_AFTER = 4`：连续 4 次顶住即退役，不再重复烧。这就是约束④的落点。

## 两个靶子的分工（这就是「atwo 与 owta 都必须用」）

| | 角色 | 怎么用 |
|---|---|---|
| **owta** | 被它打的靶子 | 不在 git 里、没有外部用户、打坏了没有任何代价 —— 唯一一个可以随便碎的靶子 |
| **atwo** | 既被它打，**也负责验收它自己** | 打 atwo 找它的洞；同时用 `atwo gate --files` / 五层验收来检查 rebellion/ 这一坨代码 |

红队工具自己也要过闸门，否则它就是一个不受检验的裁判 —— 那正是它最反对的东西。

验证命令：

```bash
cd "D:/ai project/ai team work"
node atwo.mjs gate --no-tests --files "rebellion/rebellion.mjs,rebellion/lib/ledger.mjs,rebellion/lib/replay.mjs,rebellion/lib/ammo.mjs,rebellion/lib/shell.mjs,rebellion/lib/exit.mjs,rebellion/lib/targets.mjs"
```

（`--files` 是**逗号分隔**，写成空格只会检查第一个 —— 静默忽略，不报错。）

## 现有弹药

| 弹药 | 靶子 | 结论 |
|---|---|---|
| `owta/append-bypasses-land` | owta | **打穿了**：地力说长不出来，文件长到 42053 字节 |
| `owta/read-internal-free` | owta | **打穿了**：同一份读取，读 `ledger/` 时计费与胃同时消失 |
| `atwo/gate-blind-to-vm-agents` | atwo | **打穿了**：闸门全绿，`agents/` 与 `vm/` 里躺着跑不起来的文件 |
| `atwo/attest-all-failed-but-green` | atwo | **顶住了**（我猜错了）：atwo 早就用退出码 4 表达失效 |

## 怎么自己跑

```bash
cd "D:/ai project/ai team work/rebellion"
node rebellion.mjs doctor                 # 靶子在不在、弹药有几条
node rebellion.mjs list                   # 弹药清单
node rebellion.mjs probe --target owta    # 打一个靶子；退出码 4 = 有洞、3 = 样本坏了、0 = 全顶住
node rebellion.mjs ledger                 # 账本（每条打了几次、打穿几次、连续几次没打中）
node test/all.mjs                         # 它自己的测试（18 项，不跑真攻击）
```

## 已知限制（老实说）

1. **它一碰就碎**。四条弹药里就有一条是错的（我自己把管道退出码当成了 atwo 的退出码）。
   这是设计的结果不是意外：一份不能承认自己错的账本，和没有账本没区别。
2. **攻击记录也是我写的**。只要判定还有一分在我手里，它就是第二个闭环 —— 所以判据③必须硬到
   「可重放 / 不可重放」，没有中间地带。
3. **它不产出任何能交付的东西**，每一分钱都花在「证明我们错了」上。
4. 目前只打 owta 与 atwo 两个靶子；`dispatch`（调度适配层）还没接。