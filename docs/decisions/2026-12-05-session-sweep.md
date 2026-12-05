# 会话清扫：三个 GUI 客户端都能一条命令清干净

- 日期：2026-12-05
- 起点：用户 m06853「你每次派活他的会话都没删除你记得吗」—— 违反 2026-11-14 的规程（一次使用 = 一条会话，完工统一清）。
- 结论：`node tools/session-sweep.mjs trae|workbuddy|doubao [--dry] [--keep 正则]` 三个客户端都通。

## 三条通道各自的办法

| 客户端 | 怎么删 | 不能怎么做 |
|---|---|---|
| Trae | 行内「…」`[data-testid=chat-icon-more]` → `[data-testid=session-delete-action]` → 确认框内「删除」 | 右键（新版不出菜单）；真鼠标点「…」（被侧面 sash 盖住，只有 DOM `.click()` 能点开） |
| WorkBuddy | `tools/wb-clean.mjs --soft <id> --yes`（写 sqlite `deleted_at`，不碰 UI） | 一次链式跑 purge-empty/purge-orphans/vacuum（worker 崩溃 exit 3221226091） |
| 豆包 | 真鼠标 hover 行 → 点 `[data-testid=chat_list_item_more_button]` → 菜单「删除」→ 弹层「删除」 | DOM `mouseover` 不触发 CSS `:hover`，按钮不渲染；⚠ 只点一次「删除」不够，还有二次确认 |

## 2026-12-05 实清结果

- Trae：6 → 0（三轮分别删 1 / 16 / 32 条）
- WorkBuddy：软删 15 条；`--purge-empty` 15 个空目录、`--purge-orphans` 14 个孤儿目录释放 14.6 MB；`workspace/sessions` 17 MB → 209 KB
- 豆包：20 → 1（保留「主对话」），删 19 条，逐条验证链接数递减

## 判成功的判据

- Trae：不能比条数（删完立刻补一条空会话，`rows.length` 恒为 6）→ 比「同标题出现次数」
- 豆包 / WorkBuddy：比会话计数

## 还没做

- 这条命令还没接进「派活流程」，仍是手动执行 → 下一步：`atwo fanout` 收尾时打印提醒，或加 `atwo sweep` 子命令
- doubao 每次 ask 会新建一条会话（实测 chat id 每次都变），这是垃圾产生的源头，未改
