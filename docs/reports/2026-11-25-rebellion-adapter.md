# Rebellion 第一次打到适配层：转述失真

> 2026-11-25 · 一条新弹药 + 一个真洞 + 一处修复。退出码从 4（有洞）转成 0（顶住）。

## 一、为什么现在才打

`grep -rln adapter rebellion/` 在这条弹药之前是 **0 命中**。Rebellion 打的一直是各引擎的 CLI 与账本 —— 也就是说：

**中间适配层从来没有被从外面验证过。** 它自己不带引擎、不产生结论、只转述；越是这样「只做转述」的层越容易躲开验证 —— 因为它看起来什么都没做。

## 二、弹药：`dispatch-adapter-trusts-fake-verdict`

造一个产物目录：`child-1.md` 只有 11 字节（`ANSWER: 随便`），`MERGED.md` 一行，然后放一份**自称作过两份**的 `VERDICT.json`：

```json
{"contract":"atwo-verdict/1","state":"pass","counts":{"pass":2,"revise":0,"unreviewed":0},
 "units":[{"id":"child-1","verdict":"PASS"},{"id":"child-2","verdict":"PASS"}]}
```

跑 `atwo dispatch --ingest <dir> --json`。

### 打穿时的读数（490ms，退出码 4）

```
judged: true
units:  [ child-1 ]          ← 磁盘上只有 1 份
verdictCounts: { pass: 2 }   ← 照抄了别人的自述
gaps: ['没有 SNAPSHOT.json …']   ← 完全没提这个矛盾
```

**这才是真洞**：上游（决策层 / 下一道流水线 / 人）只读回执。回执说 `judged:true` + `pass:2`，它没有理由怀疑 —— 而真相是 1 份 11 字节的空壳。

适配层不判断可以，但**不能把别人的自述当成事实转述**。

## 三、修法（`lib/adapter.mjs`，10 行）

读完 `VERDICT.json` 后核一致性，对不上就报 gap：

```js
const claimed = ['pass','revise','unreviewed','none'].reduce((n,k) => n + (Number(c[k])||0), 0);
const onDisk = units.length;
if (claimed && claimed !== onDisk) {
  gaps.push('裁定自述 ' + claimed + ' 份（units 里 ' + declared + ' 条），磁盘上只有 ' + onDisk + ' 份 —— 对不上 …');
}
```

## 四、修完重跑（457ms，退出码 0）

```
顶住了  judged=true pass=2 units=1 saw=true
gaps: 裁定自述 2 份（units 里 2 条），磁盘上只有 1 份 —— 对不上 —— 这份裁定没描述这个目录的现状，它的通过数不能当事实转述
```

弹药判据只看「有没有指出数量矛盾」，不绑固定措辞（第一版正则只认「对不上/不一致/缺/少/份数」，修完的 gap 写的是「没描述」，于是明明修好了仍判 hole —— 判据别绑措辞，绑事实）。

## 五、分类学同步

`rebellion/lib/taxonomy.mjs` 加映射 `dispatch/adapter-trusts-fake-verdict → blindspot`。归 blindspot 不归 integrity：**坏的不是账本，是「上游以为已经验过了」这件事**。

跑 `rebellion taxonomy`：闸门盲区从此是 **3 发 · 顶住 3**（此前 2 发）。全表：数据完整性 1 打穿 1 / 计费 2 打穿 1 没跑 1 / 身份 2 打穿 2 / 闸门盲区 3 顶住 3 / 未分类 0。

## 六、验收

```
node rebellion/rebellion.mjs probe --target dispatch  → 0 条打穿 · 1 条顶住 · 退出码 0
node rebellion/test/all.mjs                          → 全绿 28 项
node --test test/adapter.test.mjs                    → 13/13
node --test test/adapter_sword.test.mjs              → 13/13
node --test test/verdict_landed.test.mjs             → 5/5
```

## 七、诚实边界

1. **这条只证明「适配层现在会指出数量矛盾」**，不证明它挡住了所有转述失真。比如：假 VERDICT 里数量对得上、但 units 里的 verdict 与产物内容矛盾（说 PASS 却一个字都没答）—— 这一层仍然会照转。
2. **弹药判据依赖措辞关键词**，虽然放宽了，仍是文本匹配。更硬的做法是让 dispatch 回一个结构化的 `consistency` 字段，弹药直接读它 —— 那是下一轮的事。
3. **`--id` 过滤对这个新弹药无效**：`listAmmo` 返回的 `id` 是文件名，而 `--id` 比的是它，`meta.id` 里的 `dispatch-` 前缀反而对不上。绕法是 `--target dispatch`。**这是既有小 bug，没修**（修它要动 `loadAmmo` 的调用顺序）。
