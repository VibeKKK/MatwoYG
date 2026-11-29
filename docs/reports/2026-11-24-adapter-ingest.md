# 中间适配层 · 产物读取端（ingest / view）

日期：2026-11-24 · 归属：rank2（本工作区）
接续：`docs/reports/2026-11-23-middle-adapter.md`（配比 / 择优 / 整合三条轴）

## 用户两次纠正，改了这一层的性质

- User said (m19868)：「不不收 atwo和owta的永远是中间适配层」
- User said (m19879)：「中间适配层是适配这两个引擎的」

我上一轮的说法是「owta 扩 → atwo 收」，被否掉了两次。纠正后定下的三句话：

1. **atwo 和 owta 都不收。** 它们各自产出各自的东西，谁也不比谁高一级。
2. **适配层存在的理由是适配，不是裁决。** 它把两个形状迥异的引擎接到同一个插座，
   让上层用同一套代码消费，但不替任何一个下结论。
3. **所以「收」这个词要换成两个不同的动作**：收形状（适配层做）/ 下结论（引擎自己做，适配层只转述）。

我此前把 `should`（路由判据）住在 atwo 仓库里 = 让被路由的一方兼任路由器，语义错但不影响功能
（判据已过 160+ 测试），所以判据库留在 `lib/should.mjs`，路由的对外入口改由这一层提供。

## 这一轮补的是「读得进来」

上一版只做了三条轴：配比 `allocate`、择优 `rankCandidates`、整合 `tryCompose`。
它们全都假设**已经有两份可比读数在手上**。而实际上没人能把一份 atwo 批次或一个 owta 世界
读成「同一张表上的一行」—— 这就是缺口。补的是两端：

| 动词 | 做什么 | 硬约束 |
|---|---|---|
| `describe()` | 它擅长什么、花什么货币、并行的是什么 | 只描述，不评价 |
| `ingest(where)` | 把一份已有产物收成同一个形状 | 认不出就报错，不猜 |
| `reproduce(where)` | 这份产物能不能重算出同样的东西 | 没记 seed/快照就说不能 |
| `gaps` | 适配过程中发现它缺什么 | **不替它补**，只如实报 |

`lib/adapter.mjs` 里两个实现：`atwoAdapter()` / `owtaAdapter()`，加 `engines()` / `sniff(where)`。
`sniff` 只按结构认，不看名字：有 `ledger/history.log` 或 `o/ledger/history.log` → owta；
有 `MERGED.md` / `SNAPSHOT.json` / `child-N.md` → atwo。

`unify(results)` + `formatView(v)` 在同一个文件里 —— 它俩是同一件事的两端：收进来，摆开。

## 三个真发现（全部来自读真实产物，不是设计出来的）

### 1. atwo 的机读裁定不在磁盘上

`.atw/fanout/<ts>/` 里是 `FANOUT.md HANDOFF.md MERGED.md REVIEW-RAW.md SNAPSHOT.json child-N.md snap/`。
父审结论只在 `MERGED.md`（散文），**机读裁定只在 `atwo fanout --json` 的 stdout**。
所以 `units[].outcome` 只能是 `'unknown'`、`judged: false` —— 这不是适配层偷懒，是磁盘上真的没有。
适配层把它写成一条 gap：

> MERGED.md 是散文，机读裁定只在 atwo fanout --json 的 stdout，没落盘 —— 所以 units[].outcome 只能是 unknown

### 2. owta 的 seed 从来没落盘 → 已修

`run-world.mjs` 一直是 `const seed = Number(arg('seed', 20261119))` —— **有值，但没写下来**。
于是「同参数跑两次该得同一个分布」这句可复现性主张，第三方永远没法验（他连种子是多少都不知道）。

适配层一读就报这个 gap，然后上游真修了（`owta/run-world.mjs` 开跑前落盘）：

```js
fs.writeFileSync(path.join(root, '.swarm', 'seed.json'), JSON.stringify({ seed, agents: nAgents, rounds, lane: arg('lane', 'fake'), at: new Date().toISOString() }) + '');
fs.writeFileSync(path.join(root, '.swarm', 'seed'), String(seed) + '');
```

真跑验证：`--agents 2 --rounds 3 --seed 777001` → `atwo dispatch --ingest D:/tmp-flaky/mw-seed-probe`
从「可复现：不能 —— 没记 seed」变成「可复现：seed 777001」。**gap 驱动的闭环，不是抱怨驱动。**

### 3. owta 自己的 `.swarm` 有两处落点

`debt.mjs` / `economy.mjs` / `harvest.mjs` 用 `<root>/.swarm`，而 `economy.mjs:164` 的 `judge-paid.json`
用 `worldRoot(root)/.swarm`（= `<root>/o/.swarm`）。历史遗留不一致。
适配层不去统一它（那是 owta 的事），而是**两处都探**并在注释里写明为什么。

## 归一不合成（这一条是纪律，不是实现细节）

`unify` 输出六条轴，但**绝不合成一个总分**。理由：合成那个分等于替两个引擎下结论，
而它们都不收，适配层更不该收。测试里有一条源码守卫直接扫这个：

```js
for (const banned of ['"score"', '"total"', '"verdict"', '"overall"']) {
  assert.ok(!flat.includes(banned), '归一结果里不许出现 ' + banned);
}
```

六条轴里第一条 `kind: 'engine'`（引擎固有属性，不依赖有没有产物），其余五条 `kind: 'product'`
（这份产物的读数）。只有一边时，product 类是 `—`，engine 类照常显示 —— 「引擎是什么」不因为
这次没产物就变成空。

## 命令

```
atwo dispatch --ingest <目录> [--engine atwo|owta]     # 收一份产物，摊开缺口
atwo dispatch --view <目录A> [--view2 <目录B>]         # 并排，不合成
```

为什么不用分号分隔两目录：**Git Bash 会把含 `D:/` 的整串当路径重写**，第二段会坏。
实测 `--view "a;D:/y"` 传到 node 时变成 `D;Y:\` 之类的东西。命令行不该有自己的语法。

真跑输出（左 atwo 批次、右 owta 世界）：

```
中间适配层 · 并排（不合成结论）
  引擎：atwo @ ...\.atw\fanout\20261124-001704   |   owta @ D:\tmp-flaky\mw-seed-probe\o

  并行的是什么        atwo: 单元（N 份互不相同的产物）      owta: 尝试（同一问题 N 遍）
  规模            atwo: 2 份子产物                owta: 6 次动作
  判没判           atwo: 无（裁定只在散文/内存里）     owta: 无（行为只有分布，没有对错）
  能不能重算         atwo: head 8454d235 (脏 57)  owta: seed 777001
  花什么           atwo: usd（看 memory/cost.jsonl）owta: 墙钟（6 次动作 / 3 个体 / 0 份产物）
  能不能用          atwo: 产物齐                   owta: 账本有记录

  缺口（适配层看到但不去补的）：
    · atwo：MERGED.md 是散文，机读裁定只在 atwo fanout --json 的 stdout，没落盘

  这里没有合成结论 —— 两个引擎各自的判断原样转述，要不要用由调用者定
```

## 验收

```
test/adapter.test.mjs   → 13/13
test/dispatch.test.mjs  → 37/37（未受影响）
test/should_owta.test.mjs → 13/13
atwo gate --no-tests    → 十步全绿 17686ms（closure 142 文件）
```

## 留下的洞

1. **atwo 侧 `judged` 永远是 false** —— 要动的是产物契约（父审结论落一份机读 JSON），不是适配层。
2. **`measure.mjs` 仍未写**（上一份报告就留着的洞）：候选集还是手写的。现在有了 `ingest`，
   它正好是「跑判官 → 填四扇区 → 落 JSON」的输入侧，但「填四扇区」的判据还没固化。
3. **`--view` 只支持两份**。三份以上（比如两个 owta 世界 + 一个 atwo 批次）现在要调两次。
4. 这一层还没被任何真实流水线用过 —— **owta→atwo 连一次完整对照实验都没跑过。**
   这才是它最该被质疑的地方：能读 ≠ 读过真东西。