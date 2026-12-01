#!/usr/bin/env node
/**
 * 会话体量闸 —— 在会话爆掉之前提醒换会话。
 *
 * 为什么要有这个：DSH 的上下文一旦超过窗口，整个会话里所有工作变成不可访问，
 * 补救（compress / 重试）也救不回来 —— 压缩本身还要把全量历史发给模型。
 * 2026-11-16 对端 work replace 就是这么废的：209 轮 / 82.5 MB / 请求体 1,484,909 token。
 *
 * 用法：
 *   node tools/session-weight.mjs              # 列出最近 8 个会话的体量 + 判红
 *   node tools/session-weight.mjs --json       # 机器可读
 *   node tools/session-weight.mjs --all        # 全部会话，不只最近 8 个
 *   node tools/session-weight.mjs --handoff <会话目录>   # 生成接手简报草稿到该会话目录
 *
 * 判据（任一命中就红）：
 *   - 压缩文件 > 40 MB
 *   - 估算原始字节 > 60 MB（解压比经验值 9~12x，取保守 9x）
 *
 * 退出码：全绿 0 / 有会话到红线 4（4 = 「结论是红的」，不是环境坏）。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const HOME = process.env.USERPROFILE || process.env.HOME || os.homedir();
const SESSIONS = path.join(HOME, '.dsh', 'sessions');
const MB = 1024 * 1024;
const LIMIT_ZSTD = 40 * MB;
const LIMIT_RAW = 60 * MB;
const RATIO_FLOOR = 9; // 压缩比保守下界：真实解压比通常 9~12x

const argv = process.argv.slice(2);
const asJson = argv.includes('--json');
const all = argv.includes('--all');
const handoffAt = argv.indexOf('--handoff');
const handoffDir = handoffAt >= 0 ? argv[handoffAt + 1] : null;

function walk(dir, depth = 0) {
  const out = [];
  if (depth > 3) return out;
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p, depth + 1));
    else if (/^session\.v4\.jsonl\.(zstd|jsonl)$/.test(e.name)) out.push(p);
  }
  return out;
}

if (!fs.existsSync(SESSIONS)) {
  console.error('找不到会话目录：' + SESSIONS);
  process.exit(2);
}

const rows = walk(SESSIONS).map((p) => {
  const st = fs.statSync(p);
  const zstd = p.endsWith('.zstd');
  const raw = zstd ? st.size * RATIO_FLOOR : st.size;
  const red = st.size > LIMIT_ZSTD || raw > LIMIT_RAW;
  return {
    path: p,
    dir: path.dirname(p),
    id: path.basename(path.dirname(p)),
    workspace: path.basename(path.dirname(path.dirname(p))),
    mtime: st.mtime.toISOString(),
    bytes: st.size,
    estRaw: raw,
    red,
  };
}).sort((a, b) => b.mtime.localeCompare(a.mtime));

const shown = all ? rows : rows.slice(0, 8);
const reds = rows.filter((r) => r.red);
const fmt = (n) => (n / MB).toFixed(1) + ' MB';

if (asJson) {
  console.log(JSON.stringify({ total: rows.length, reds: reds.length, sessions: shown }, null, 2));
} else {
  console.log('会话体量（按最近活动排）· 红线 ' + fmt(LIMIT_ZSTD) + ' 压缩 / 约 ' + fmt(LIMIT_RAW) + ' 原始');
  console.log('');
  for (const r of shown) {
    const mark = r.red ? '✗' : '·';
    console.log('  ' + mark + ' ' + r.mtime.slice(0, 16).replace('T', ' ')
      + '  ' + fmt(r.bytes).padStart(8)
      + '  约 ' + fmt(r.estRaw).padStart(8) + ' 原始'
      + '  ' + r.workspace + '/' + r.id.slice(0, 12));
  }
  if (!all && rows.length > shown.length) console.log('\n  … 另有 ' + (rows.length - shown.length) + ' 个，--all 看全部');
  console.log('');
  if (reds.length) {
    console.log('✗ ' + reds.length + ' 个会话到了红线，现在就该写接手简报并换会话：');
    for (const r of reds) console.log('    ' + r.dir);
    console.log('    生成草稿：node tools/session-weight.mjs --handoff "' + reds[0].dir + '"');
  } else {
    console.log('✓ 没有会话到红线（最大 ' + fmt(shown[0] ? shown[0].bytes : 0) + '）');
  }
}

if (handoffDir) {
  const tpl = [
    '# 接手简报（体量闸生成）',
    '',
    '- 生成时间：' + new Date().toISOString(),
    '- 源会话：' + handoffDir,
    '',
    '## 当前状态',
    '（一句话：这条会话在做什么，做到哪）',
    '',
    '## 卡住什么',
    '（一句话：具体的阻塞条件，不是「有点难」）',
    '',
    '## 边界文件',
    '（改了哪些文件，路径写全）',
    '',
    '## 未读信 / 待办',
    '（信箱路径、谁在等我）',
    '',
    '## 新会话第一句',
    '读这份简报，然后继续。',
    '',
  ].join('\n');
  const out = path.join(handoffDir, 'HANDOFF-体量闸.md');
  fs.writeFileSync(out, tpl, 'utf8');
  console.log('\n已写：' + out);
}

process.exit(reds.length ? 4 : 0);
