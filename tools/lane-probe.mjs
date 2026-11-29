// lane-probe.mjs —— 对每条通道真派同一道小题，量「能不能干活 / 多快 / 花多少」。
// 为什么要有它：cost.jsonl 显示 3757 次调用里 codebuddy 占了 3072 次，
// 其余 7 条通道加起来不到 90 次 —— 用户积分一大堆却基本没被用起来。
// 这个探针不做判断，只产出可核的矩阵：通道 / ok / ms / 字符数 / 错误分类。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LANE_DEFS, resolveAsk, classifyChannelError } from '../lib/lanes.mjs';

// 这个脚本住在 tools/ 下，仓库根是它的上一级 —— 用 pathname 拼路径在 Windows 上会被 %20 坑。
const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROMPT = '用中文一句话说清：一个只做「检查文本里有没有可核对的 文件:行 引用」的函数，它的输入和输出各是什么。不超过 60 字，不要客套。';
const ONLY = (process.argv[2] || '').split(',').map(s => s.trim()).filter(Boolean);
const TIMEOUT_MS = Number(process.env.PROBE_TIMEOUT_MS || 90000);

const lanes = Object.keys(LANE_DEFS).filter(id => !ONLY.length || ONLY.includes(id));
const rows = [];

async function probe(id) {
  const def = LANE_DEFS[id];
  const t0 = Date.now();
  let rec = { at: new Date().toISOString(), lane: id, kind: def.kind, cost: def.cost, ok: false, ms: 0, chars: 0, err: null, text: '' };
  try {
    const ask = resolveAsk(id);
    const p = ask(PROMPT, { timeoutMs: TIMEOUT_MS, system: '直接给答案，一句话。' });
    const out = await Promise.race([
      p,
      new Promise((_, rej) => setTimeout(() => rej(new Error('probe 超时 ' + TIMEOUT_MS + 'ms')), TIMEOUT_MS + 5000)),
    ]);
    const text = String(out == null ? '' : (typeof out === 'string' ? out : out.text || out.content || '')).trim();
    rec.text = text.slice(0, 200);
    rec.chars = text.length;
    const cls = classifyChannelError(text);
    rec.ok = text.length >= 8 && cls.kind === 'unknown';
    if (!rec.ok) rec.err = cls.kind + ' · ' + cls.why;
  } catch (e) {
    const cls = classifyChannelError(e && e.message || String(e));
    rec.err = cls.kind + ' · ' + cls.why;
  }
  rec.ms = Date.now() - t0;
  return rec;
}

const queue = lanes.slice();
const out = [];
const WORKERS = 3;
await Promise.all(Array.from({ length: WORKERS }, async () => {
  while (queue.length) {
    const id = queue.shift();
    const rec = await probe(id);
    out.push(rec);
    console.log((rec.ok ? '✓' : '✗') + ' ' + rec.lane.padEnd(10) + String(rec.ms).padStart(7) + 'ms  ' + String(rec.chars).padStart(4) + ' 字  ' + (rec.err || rec.text.slice(0, 70)));
  }
}));

const led = path.join(HERE, 'memory', 'lane-probe.jsonl');
fs.appendFileSync(led, out.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
const okN = out.filter(r => r.ok).length;
console.log('\n共 ' + out.length + ' 条：能干活 ' + okN + ' / 不行 ' + (out.length - okN) + ' · 已记账 ' + led);
process.exit(okN === 0 ? 4 : 0);