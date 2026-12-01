#!/usr/bin/env node
// tools/mcp-size.mjs —— MCP 自重量：tools/list 到底占多少字节。
//
// 为什么单独做一个工具：这不是审美指标，是「给 AI 用」这个定位的成本线。
// 2026-11-30 实测全量 56 工具 = 41,976 字节 ≈ 13–18K token，客户端挂上先亏半个上下文；
// core 剖面 = 3,133 字节 ≈ 1.1K。这条线必须能被随手量、能被闸门判红，否则会慢慢长回去。
//
// 用法：node tools/mcp-size.mjs [--full] [--limit 6000] [--json]
// 退出码：0 = 在预算内；4 = 超预算（跑成了，但结论是红的）

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const full = argv.includes('--full');
const json = argv.includes('--json');
const li = argv.indexOf('--limit');
const limit = li >= 0 ? Number(argv[li + 1]) || 6000 : 6000;

const msgs = [
  JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'mcp-size', version: '1' } } }),
  JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
].join('\n') + '\n';

const r = spawnSync(process.execPath, [path.join(ROOT, 'lib/mcp-server.mjs')].concat(full ? ['--full'] : []), {
  input: msgs, encoding: 'utf8', cwd: ROOT, timeout: 60000,
});
if (r.error) { console.error('起不来：' + r.error.message); process.exit(5); }
const lines = String(r.stdout || '').trim().split('\n');
if (lines.length < 2) { console.error('没拿到 tools/list：' + String(r.stderr || '').slice(-200)); process.exit(5); }

let tools;
let bytes;
try {
  tools = JSON.parse(lines[1]).result.tools;
  bytes = Buffer.byteLength(lines[1], 'utf8');
} catch (e) {
  console.error('解析失败：' + e.message);
  process.exit(5);
}

const approxTokens = Math.round(bytes / 3.6); // 英文 schema 为主，粗估 3.6 B/token
const ok = bytes <= limit;
const out = {
  profile: full ? 'full' : 'core',
  tools: tools.length,
  bytes,
  approxTokens,
  limit,
  ok,
  names: tools.map((t) => t.name),
};
if (json) {
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
} else {
  process.stdout.write((ok ? '✓ ' : '✗ ') + 'MCP ' + out.profile + ' 剖面：' + out.tools + ' 个工具 / '
    + bytes + ' 字节 ≈ ' + approxTokens + ' token（上限 ' + limit + '）\n');
  if (!ok) process.stdout.write('  超了 ' + (bytes - limit) + ' 字节 —— 新动词请走 atwo_call 代理，别再加进 tools/list\n');
}
process.exit(ok ? 0 : 4);
