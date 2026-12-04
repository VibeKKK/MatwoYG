# proxy-agent 复刻读数

参考 **43/43** · 我们 **4/43**（2026-12-04）

已过 4 条（参数契约段）：
- should throw error when no uri is provided
- using auth in combination with token should throw
- should accept string, URL and object as options
- ProxyAgent forwards connectTimeout to the proxy connector（真等满 1000ms）

未跑 39 条：需 dispatch() 真实现（直连分支 → proxyTunnel → undici:proxy:connected 诊断通道）。
