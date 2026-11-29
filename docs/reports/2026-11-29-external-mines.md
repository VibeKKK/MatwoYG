# 外部矿源可用性矩阵（2026-11-29 实测）

这份文件回答一个问题：**`_external/` 里这些真实库，哪个能当矿脉（外部真值源）？**

判据不是「有没有测试」，而是四条同时成立：

1. `seam` 能认出可替换单元（有测试、当前全绿、能切题）；
2. 单元能 `carve`（能造 0 分空壳）；
3. 测试在**隔离目录**里自足（不读仓库其它文件、不需要构建产物）；
4. 判官能在**裸 node** 下跑出分数（不需要 devDependencies）。

## 矩阵

| 库 | seam | carve | 自足 | 裸 node 可判 | 结论 |
|---|---|---|---|---|---|
| `undici` | 8（可挖 4） | ✗ 单元是 CJS（`module.exports = class`），carve 只造 ESM 桩 | — | ✓（`node --test`） | **差一个 CJS 支持** |
| `nanoid` 5.1.6 | 1（`index:34`） | ✓（34 例题面真切出来了） | ✗ 现实现只拿 0/34（读仓库其它文件） | ✓ | **差自足性** |
| `esre` 5.0.0 | 0 | — | — | ✗ 需要 `ava` | 判官缺席 |
| `plimit` 7.3.3 | 0 | — | — | ✗ 需要 `ava` | 判官缺席 |
| `ms` 2.1.3 | 0 | — | — | ✗ 需要 `mocha` + `expect.js` | 判官缺席 |
| `mitt` 3.0.1 | 0 | — | — | ✗ TS + `uvu` | 判官缺席 |
| `dlv` 1.1.3 | 0 | — | — | ✗ 源码是 ESM（`export default`），测试是 CJS `require('.')`，`main` 指向 `dist/`（构建产物不在源码包） | **打包形态不匹配** |

## 硬约束（决定下一步方向）

- 本机 node 是裸运行时：`C:\Users\kkk\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe`，
  同目录**只有 `node.exe`，没有 npm**。`npm i` 直接 `No such file or directory`。
- 所以「下载一个库就能挖」在当前环境里不成立：npm 包的测试几乎都靠 devDependencies。
- 能挖的外部矿必须满足：**测试零依赖 + 单元单文件自足 + 判官能在裸 node 下跑**。

## 今天为此做的工具改动（已落地、已验）

`quarry/lib/seam.mjs`
- 根级包布局（`package.json` main > `index.js` > `index.mjs`）；
- 测试按 **basename 反查**（不再依赖 `test/<stem>.test.js` 命名），undici 的 `test/util/date.js` 也能认；
- 第三种判官：纯 `assert` 测试按退出码二分，标 `weak: true`（不能用来否决）；
- `selfContained` 判据：测试除单元与其依赖闭包外不许 import 别的仓库文件；
- `exportsOf` 补 `export { a, b as c }` 与 `export default class X`；
- `importOfTest` 认 `require('.')` / `require('./')` 这种包根自引用。

`quarry/lib/paths.mjs`
- 重写导入时写死的 `'lib/'` → 按单元目录（`lib` / `src` / 根级）；
- `rewriteTestImports` 支持 `require('.')` → `require('./<unit>')`。

`seam` 新增 `verifyWithRewrite`：原样跑不绿时，把测试重写到临时文件再验一次
（给「测试写 `require('.')`、main 指向构建产物」的包留一条路）。

## 读数（可比）

| 仓库 | 改前 | 改后 | 可挖（自洽 + 强判官 + ≥3 例） |
|---|---|---|---|
| MG 自身 | 41 | **107** | **59** |
| `_external/undici` | 0 | **8** | **4**（`llhttp-wasm:74`、`sqlite-cache-store:17`） |
| `_external/nanoid` | 0 | **1** | 1（`index:34`，但自足性未过） |

`quarry/test/fidelity.test.mjs` 32 通过 / 0 失败（无回归）。

## 下一步（按可行性排序）

1. **给 `carve` 加 CJS 支持**（stub 用 `module.exports`、`rewriteTest` 认 `require`、`cases-*.mjs` 用 `createRequire`）
   → 直接解锁 undici 的 4 个可挖 seam，其中 `llhttp-wasm` 是 **74 例强判官**，且 undici 已在 `_external/`
   （vendored、已 pin），不需要网。**这是唯一不依赖 npm 的高价值路径。**
2. 拿到带 npm 的 Node（系统安装版 / nvm / volta）→ `ava`、`mocha` 装上，`esre`、`plimit`、`ms` 立刻可用。
3. 找「测试零依赖 + 单文件」的库（老式 `assert` 脚本、CJS 源码同时提供可跑测试）。
