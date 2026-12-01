#!/usr/bin/env node
// lib/mcp-server.mjs —— 把 atwo 的动词表暴露成 MCP 工具（stdio JSON-RPC 2.0，零依赖）
//
// 为什么要有它：atwo 的入口是 CLI，AI 每次调用都要拼 bash 字符串，转义已经坑过三次。
// MCP 让 AI 直接给结构化参数，不经过 shell，根因消失。
//
// 单一真源：工具列表由 lib/cli-spec.mjs 的 VERBS 生成。
//
// 剖面（2026-11-30 加）：
//   全暴露 = 56 个工具 / tools/list 40,310 字节 ≈ 13-18K token。客户端挂上先亏半个上下文 ——
//   对「给 AI 用」的产品来说，这比任何功能缺陷都致命。
//   默认 core：4 个真高频动词 + atwo_call 代理，其余 52 个从代理进门。
//   要全量：ATWO_MCP_PROFILE=full 或 --full。

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERBS, EXIT_CODES } from './cli-spec.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const ATWO = path.join(ROOT, 'atwo.mjs');

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'atwo', version: '1.1.0' };

/** 会真派 AI / 跑很久的动词给更长默认超时。 */
const LONG_VERBS = new Set(['go', 'army', 'batch', 'fanout', 'review', 'triage', 'doctor', 'raw']);
const SHORT_TIMEOUT_MS = 120000;
const LONG_TIMEOUT_MS = 900000;

const COST_NOTE = {
  none: '不花钱',
  io: '只读写本地，不派 AI',
  spawn: '会真派 AI，按次花额度',
};

/** core 剖面暴露的四个动词：判定链的四个必经动作。 */
const CORE_VERBS = ['check', 'gate', 'judge', 'proof'];

const PROFILE = (() => {
  const argv = process.argv.slice(2);
  if (argv.includes('--full')) return 'full';
  if (argv.includes('--core')) return 'core';
  return String(process.env.ATWO_MCP_PROFILE || '').toLowerCase() === 'full' ? 'full' : 'core';
})();

function timeoutFor(verb) {
  return LONG_VERBS.has(verb) ? LONG_TIMEOUT_MS : SHORT_TIMEOUT_MS;
}

/** 所有工具共用的参数表：不逐词复制，省字节。 */
function sharedProps() {
  return {
    args: { type: 'array', items: { type: 'string' }, description: '原样传给该动词的参数（结尾自动补 --json）' },
    cwd: { type: 'string', description: '工作目录，默认仓库根 ' + ROOT },
    timeoutMs: { type: 'number', description: '超时毫秒，默认见该动词（派 AI 的 900000，其余 120000）' },
  };
}

/** full 剖面：每个动词一份完整规格（720 B/个，只有 --full 才付这个价）。 */
function buildAllTools() {
  return Object.entries(VERBS).map(([verb, spec]) => {
    const bits = [spec.summary];
    bits.push('成本：' + (COST_NOTE[spec.cost] ?? spec.cost) + (spec.writes ? ' · 会改仓库里的文件' : ''));
    if (spec.pos) bits.push('位置参数：' + spec.pos);
    const flags = Object.keys(spec.flags || {});
    if (flags.length) bits.push('带值开关：' + flags.join(' '));
    const switches = spec.switches || [];
    if (switches.length) bits.push('开关位：' + switches.join(' '));
    return {
      name: 'atwo_' + verb,
      description: bits.join('\n'),
      inputSchema: { type: 'object', additionalProperties: false, properties: sharedProps() },
    };
  });
}

/** core 剖面：一句摘要 + 成本标签，目标 ≤ 90 字节/个。 */
function shortSummary(spec) {
  const one = String(spec.summary || '').split(/[。；\n]/)[0].trim();
  const cut = one.length > 52 ? one.slice(0, 52) + '…' : one;
  // 必须带「成本：」前缀：宿主侧的自检与读描述的人，都靠这个词判断要不要调。
  // 原来写成「（只读写本地，不派 AI）」，语义一样但少了锚词，测试与人都抓不到。
  return cut + ' 成本：' + (COST_NOTE[spec.cost] ?? spec.cost);
}

function buildCoreTools() {
  const core = CORE_VERBS.filter((v) => VERBS[v]).map((verb) => ({
    name: 'atwo_' + verb,
    description: shortSummary(VERBS[verb]),
    inputSchema: { type: 'object', additionalProperties: false, properties: sharedProps() },
  }));
  const total = Object.keys(VERBS).length;
  core.push({
    name: 'atwo_call',
    description: '转发器：调任意 atwo 动词（共 ' + total + ' 个，不逐个列举以免撑爆上下文）。成本：按被调的那个动词算（check/judge/proof 只读本地，fanout/patch/army 会派 AI）。动词清单用 atwo_call {verb:"dev", args:["list"]}；常被藏起来的：state/brief/lane/fanout/patch/army/doctor/score/reconcile。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['verb'],
      properties: Object.assign({
        verb: { type: 'string', description: '动词名，例如 fanout / lane / state / patch / dev' },
      }, sharedProps()),
    },
  });
  return core;
}

const TOOLS = PROFILE === 'full' ? buildAllTools() : buildCoreTools();

function callTool(name, input) {
  // atwo_call 是代理：core 剖面下 52 个动词靠它进门，不必都写进 tools/list。
  const verb = name === 'atwo_call'
    ? String(input?.verb || '').trim()
    : String(name || '').replace(/^atwo_/, '');
  if (!VERBS[verb]) {
    return {
      isError: true,
      text: '未知动词「' + (verb || name) + '」。当前暴露：' + TOOLS.map((t) => t.name).join(', ')
        + '；全部动词用 atwo_call {verb:"dev", args:["list"]} 查。',
    };
  }
  const argv = [ATWO, verb];
  if (Array.isArray(input?.args)) for (const a of input.args) argv.push(String(a));
  argv.push('--json');
  const cwd = input?.cwd ? path.resolve(String(input.cwd)) : ROOT;
  const asked = Number(input?.timeoutMs);
  const timeout = asked > 0 ? asked : timeoutFor(verb);

  const r = spawnSync(process.execPath, argv, {
    cwd, timeout, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true,
  });
  const code = r.status === null ? 5 : r.status;
  const stdout = (r.stdout || '').trim();
  const stderr = (r.stderr || '').trim();

  let payload = null;
  try { payload = JSON.parse(stdout); } catch { payload = null; }

  const exitCode = payload && Number.isInteger(payload.exitCode) ? payload.exitCode : code;
  const out = payload
    ? {
      ok: payload.ok !== false,
      verb,
      exitCode,
      exitMeaning: EXIT_CODES[exitCode] ?? '',
      data: payload.data ?? null,
      log: payload.log ?? '',
    }
    : {
      ok: code === 0,
      verb,
      exitCode,
      exitMeaning: EXIT_CODES[code] ?? '',
      stdoutHead: stdout.slice(0, 20000),
      stderrTail: stderr.slice(-4000),
      note: '这个动词没有输出可解析的 JSON，下面是原始输出',
    };

  // exit 4 是「跑成了但结论红」，属于有效结论，不是工具故障。
  const isError = code !== 0 && code !== 4 && !payload;
  return { isError, text: JSON.stringify(out, null, 2) };
}

function reply(id, result) { return { jsonrpc: '2.0', id, result }; }
function fail(id, code, message) { return { jsonrpc: '2.0', id, error: { code, message } }; }

function handle(msg) {
  const { id, method, params } = msg || {};
  const isNotification = id === undefined || id === null;

  if (method === 'initialize') {
    return reply(id, {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
      instructions: 'atwo：AI 任务编排与验收。返回 {ok, verb, exitCode, exitMeaning, data, log}；'
        + 'exitCode 4 = 跑成了但结论红（不是失败）。当前剖面 ' + PROFILE
        + "（core 只暴露 " + CORE_VERBS.join('/') + ' + atwo_call 代理；全量用 ATWO_MCP_PROFILE=full 启动）。',
    });
  }
  if (method === 'ping') return reply(id, {});
  if (method === 'tools/list') return reply(id, { tools: TOOLS });
  if (method === 'tools/call') {
    const name = params?.name;
    const input = params?.arguments ?? {};
    const { isError, text } = callTool(name, input);
    return reply(id, { content: [{ type: 'text', text }], isError });
  }
  if (isNotification) return null; // notifications/initialized 等：不回
  return fail(id, -32601, '未实现的方法：' + method);
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch {
      process.stdout.write(JSON.stringify(fail(null, -32700, 'JSON 解析失败')) + '\n');
      continue;
    }
    let res;
    try { res = handle(msg); } catch (e) {
      res = fail(msg?.id ?? null, -32603, e?.message ?? String(e));
    }
    if (res) process.stdout.write(JSON.stringify(res) + '\n');
  }
});
process.stdin.on('end', () => process.exit(0));
