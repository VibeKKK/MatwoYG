// 豆包通道：工作模式闸门 + 「声明成功但没落盘」早停（2026-12-05）
//
// 为什么钉死这三条：
//   2026-12-05 实测，豆包停在「对话」模式时，让它写文件会回「工具被禁用」，
//   或者回「完成」却连一个字都没落盘，而适配层要白等 300 秒才判超时。
//   用户一句话点破：「你开的对话是我手机上的对话模式，你要切工作模式本地电脑」。
//   切到「工作」+ 本地电脑后，同一条任务 8 秒写盘成功、12.2 秒当父审给出引文。
//   这三条源码守卫防的是：以后有人把闸门删掉、或把早停删掉，功能不会报错，只会悄悄变慢变坏。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = readFileSync(join(ROOT, 'agents/doubao.mjs'), 'utf8');

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log('  ok ' + name); } catch (e) { fail++; console.log('  ✗ ' + name + ' → ' + e.message); }
};
const has = (s, why) => { if (!SRC.includes(s)) throw new Error('缺 ' + JSON.stringify(s) + '（' + why + '）'); };

t('有工作模式闸门 ensureWorkMode 并导出', () => {
  has('export async function ensureWorkMode', '闸门是导出的，doctor 与测试都要能调');
  has("includes('新工作任务')", '判据必须是只有工作模式才有的侧栏项，不能靠自我报告');
});

t('askDoubao 发指令前必须先过闸门，且不在工作模式要立刻报错', () => {
  const i = SRC.indexOf('await ensureWorkMode(c)');
  const j = SRC.indexOf("const instruct = '读取 '");
  if (i < 0) throw new Error('askDoubao 没调 ensureWorkMode');
  if (j < 0) throw new Error('找不到发送指令那行');
  if (i > j) throw new Error('闸门在发送之后，等于没闸');
  has('豆包不在工作模式', '失败要有能看懂的原因');
});

t('「声明完成但没落盘」要 20 秒早停，不许白等 300 秒', () => {
  has('sawDoneAt', '没有完成时刻记录，就无法早停');
  has('已处理|工具被禁用|任务完成|已完成', '完成字样判据丢了');
  has('waited - sawDoneAt >= 20000', '宽限期必须写死成常量，不能随超时变化');
  has('20s 内没写出', '报错里必须点明是没写出文件');
});

console.log('');
console.log((fail ? '✗' : '✓') + ' doubao_work_mode：' + pass + '/' + (pass + fail) + (fail ? '（' + fail + ' 条失败）' : ' 通过'));
process.exit(fail ? 1 : 0);
