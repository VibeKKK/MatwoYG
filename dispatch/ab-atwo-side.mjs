// 对照实验的 atwo 侧：单发派活（不进化、不带失败反馈），与 owta 的进化环跑同一道题。
// 用 atwo 自己的 lanes 模块 —— 这里比较的不是「谁的模型好」，是「谁的工厂好」：
// 同一个 deepseek 通道，一边是单次生成，一边是「生成→判官→带着失败用例名再改」。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveAsk } from '../lib/lanes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'cand-atwo-parse-http-date.js');

const PRD = `实现一个 CommonJS 模块，导出 \`module.exports = { parseHttpDate }\`。
\`parseHttpDate(str)\` 把三种合法 HTTP 日期解析成 Date，非法输入返回 undefined。

1) IMF-fixdate：\`Sun, 06 Nov 1994 08:49:37 GMT\`
   - 星期与日期之间是「逗号 + 一个空格」，各段之间单空格，必须以 \` GMT\` 结尾
2) RFC850：\`Sunday, 06-Nov-94 08:49:37 GMT\`
   - 星期全称、日期内用 \`-\`、两位年份（00-69→2000s，70-99→1900s）、必须 \` GMT\` 结尾
3) asctime：\`Sun Nov  6 08:49:37 1994\`
   - 日期一位时前面补空格对齐，无时区后缀

硬要求：
- 空白必须精确：出现制表符、多余空格、缺空格 → undefined
- 分隔符必须精确：日期里出现 \`.\` 或 \`/\` → undefined
- 时区必须是 \`GMT\`（\`UTC\`、\`+0000\`、不写 → undefined）
- 一律用 Date.UTC 语义，不受本机时区影响
- 参数不是字符串/空串/格式不匹配 → 返回 undefined，不许抛异常
- 只用标准库，不读环境变量、不联网

只输出完整文件内容，不要解释、不要 markdown 围栏之外的话。`;

const t0 = Date.now();
const ask = resolveAsk('deepseek');
if (!ask) { console.error('deepseek 不可用'); process.exit(2); }
const r = await ask(PRD);
const ms = Date.now() - t0;
const raw = String((r && (r.text || r.addedText)) || '');
const fence = raw.match(/```(?:[a-zA-Z]+)?\n([\s\S]*?)```/);
const code = (fence ? fence[1] : raw).trim();
fs.writeFileSync(OUT, code + String.fromCharCode(10), 'utf8');
console.log(JSON.stringify({
  who: 'atwo-single-shot',
  lane: 'deepseek',
  wallMs: ms,
  tokens: (r && r.usage && (r.usage.out || 0)) || 0,
  bytes: Buffer.byteLength(code),
  out: OUT,
}));
