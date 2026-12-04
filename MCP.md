# 接进 Claude Desktop / Cursor（MCP）

MG 的判定侧有一个 MCP server：零依赖、stdio JSON-RPC 2.0、不联网。

它做的事只有一件：**把「这份东西到底行不行」变成一个 AI 可以直接调的工具**，而不是让 AI 拼 bash 字符串。

## 手动试一下

```bash
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"probe","version":"1"}}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | node lib/mcp-server.mjs
```

第一行会回 `serverInfo`，第二行会列出工具。

## Claude Desktop 配置

配置文件位置：

- Windows：`%APPDATA%\Claude\claude_desktop_config.json`
- macOS：`~/Library/Application Support/Claude/claude_desktop_config.json`

加一个 server（把路径换成你 clone 下来的位置）：

```json
{
  "mcpServers": {
    "mg": {
      "command": "node",
      "args": ["D:/ai project/ai team work/lib/mcp-server.mjs"]
    }
  }
}
```

重启 Claude Desktop，工具列表里会出现四个。

Cursor 同理，配置文件在 `.cursor/mcp.json`。

## 为什么默认只给四个工具

全暴露是 56 个工具，`tools/list` 响应 40,310 字节 ≈ 13–18K token。客户端一挂上就先亏掉半个上下文 —— 对「给 AI 用」的东西来说，这比任何功能缺陷都致命。

所以默认 **core 剖面**只暴露判定链的四个必经动作，其余 52 个从 `atwo_call` 代理进门：

```json
{ "name": "atwo_call", "arguments": { "verb": "audit", "args": ["我改了 lib/x.mjs:32"] } }
```

要全量：环境变量 `ATWO_MCP_PROFILE=full`，或启动时加 `--full`。

## 四个工具各干什么

| 工具 | 一句话 | 花钱 |
|---|---|---|
| `atwo_check` | 这份东西到底行不行（形状 / 语法 / 闭包 / 判定） | 不花 |
| `atwo_gate` | 一条命令跑完十来步确定性检查 | 不花 |
| `atwo_judge` | 这组证据够不够下结论（可判 / 存疑 / 别判） | 不花 |
| `atwo_proof` | 有没有「真跑过」的证据 | 不花 |

四个都不派 AI、不烧 token、不联网。

## 返回结构与退出码

每个工具返回：

```json
{ "ok": true, "verb": "check", "exitCode": 0, "exitMeaning": "过", "data": { ... }, "log": "..." }
```

**`exitCode` 4 表示「跑成了，但结论是红的」** —— 不是失败，是判定为不过。这个区分很重要：失败意味着不知道，4 意味着知道而且不好。

## 参数

四个工具都收同一组参数：

- `args`：字符串数组，原样传给该动词（结尾自动补 `--json`）
- `cwd`：工作目录，默认是 `lib/mcp-server.mjs` 的上一级
- `timeoutMs`：超时，默认 120000（派 AI 的动词 900000）

## 边界

- 这个 server 只暴露**判定侧**，不暴露派活（fanout / army / patch 那些会真派 AI、真花钱）
- 要派活请直接用 CLI，或在 `ATWO_MCP_PROFILE=full` 下自己承担后果
- 它不缓存、不记账、不重试 —— 每次调用就是一次 `node atwo.mjs <verb> --json`
