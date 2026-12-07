#!/usr/bin/env node
// MatwoYG —— 把三层串成一条命令。
//
//   Ground（事实：谁做了什么，链式不可悄悄改）
//     → Bazaar（价格：别人替你验收通过，你才有钱和信誉）
//       → OWTA（生命：预算、记过、饿死、买命）
//
// 依赖顺序不可颠倒：没有事实层，价格就是拍脑袋；没有价格，生命就只是计分牌。
// 这个入口不做任何判断，只做一件事：**把三层此刻的状态摊在同一屏上，让矛盾自己露出来**。
// 比如「信誉很高但一条验收记录都没有」「账面有钱但从来没人读过他」——
// 这些矛盾在三个命令里各看一处是看不出来的，摆一起就是一眼。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as GROUND from './lib/ground.mjs';
import * as BAZAAR from './lib/bazaar.mjs';
import * as ECON from './lib/economy.mjs';
import { readVital, bellyOf, currentRound, makeWorld } from './lib/world.mjs';
import { EXIT } from './lib/cli-spec.mjs';
import { checkFile, formatCheck } from './lib/fold-check.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const asJson = argv.includes('--json');
function flag(name, dflt) {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
}
const ROOT = flag('root', process.env.OWTA_ROOT || HERE);
const verb = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'status';

makeWorld(ROOT);

if (verb === 'fold') {
  // owta 借 atwo 的折叠核验：把一份文本里「文件:行 + 原文片段」逐字核对一遍（0 次模型调用）。
  // 三态硬分开 —— 没有可核引文是 unknown（exit 5），不是 pass，也不是 fail。
  const target = argv[1] && !argv[1].startsWith('--') ? argv[1] : flag('file', '');
  if (!target) {
    console.log('用法：node matwoyg.mjs fold <文件> [--json]');
    console.log('  核的是文本里的「文件:行 —— 原文片段」；没给位置就是判不了，不是过。');
    process.exitCode = EXIT.USAGE;
  } else {
    // 引用按当前目录（=仓库根）解；ROOT 是 owta 自己，兜底用。
    const r = checkFile(process.cwd(), target);
    // 三种结果三种退出码：过 0 / 判不了 5（量不出，不是不行）/ 不过 4（核不过）。
    const code = r.state === 'pass' ? EXIT.OK : (r.state === 'unknown' ? EXIT.UNREACH : EXIT.REFUSED);
    if (asJson) console.log(JSON.stringify(r, null, 2));
    else console.log(formatCheck(r));
    process.exitCode = code;
  }
} else if (verb === 'verify') {
  const v = GROUND.verify(ROOT);
  const h = GROUND.head(ROOT);
  if (asJson) { console.log(JSON.stringify({ ok: v.ok, exit: v.ok ? 0 : EXIT.INTERNAL, ...v, head: h.sig }, null, 2)); process.exitCode = v.ok ? 0 : EXIT.INTERNAL; }
  else { console.log(GROUND.formatVerify(v, h.sig)); if (!v.ok) process.exitCode = EXIT.INTERNAL; }
} else {
  const id = flag('id', process.env.OWTA_AGENT || 'ag0');
  const v = GROUND.verify(ROOT);
  const h = GROUND.head(ROOT);
  const chain = GROUND.readChain(ROOT);
  const rep = BAZAAR.reputationOf(ROOT, id);
  const fair = BAZAAR.fairnessOf(ROOT, id);
  let vital = null;
  try { vital = readVital(ROOT, id); } catch { vital = null; }
  const belly = bellyOf(ROOT, id);
  const earn = ECON.earningsOf(ROOT, id);
  const credits = vital ? (Number(vital.credits) || 0) : 0;
  const price = BAZAAR.priceOf(ROOT, id, credits);
  const contradictions = [];
  if (rep.score !== 0 && rep.reviews === 0) contradictions.push('信誉不为 0 却一条评审记录都没有');
  if (credits > 0 && earn.total === 0) contradictions.push('账上有钱，但从来没人读过他 —— 这笔钱不是挣来的');
  if (fair.judged === 0 && rep.reviews > 0) contradictions.push('他一直在被评，却从没评过别人 —— 制度是单向的');
  const out = {
    ok: v.ok, exit: v.ok ? 0 : EXIT.INTERNAL,
    ground: { ok: v.ok, entries: h.n, head: h.sig, brokenAt: v.brokenAt, reason: v.reason },
    who: id, round: currentRound(ROOT),
    reputation: { score: rep.score, reviews: rep.reviews, judged: fair.judged },
    life: { credits, misses: vital ? (vital.misses || 0) : 0, bellyUsed: belly.used, bellyCap: belly.cap },
    earnings: earn,
    price: price.price,
    contradictions,
  };
  if (asJson) { console.log(JSON.stringify(out, null, 2)); if (!v.ok) process.exitCode = EXIT.INTERNAL; }
  else {
    const L = [];
    L.push('');
    L.push('  MatwoYG · 第 ' + out.round + ' 轮 · ' + path.basename(ROOT));
    L.push('');
    L.push('  Ground    ' + (v.ok ? '自洽 ' + h.n + ' 条，链头 ' + h.sig.slice(0, 12) : '断了（第 ' + v.brokenAt + ' 条：' + v.reason + '）—— 下面所有数字都不作数'));
    L.push('  Bazaar    ' + id + ' 信誉 ' + rep.score + '（' + rep.reviews + ' 次评审）· 他判过别人 ' + fair.judged + ' 次');
    L.push('  OWTA      credits ' + credits + ' · 记过 ' + out.life.misses + ' · 胃 ' + belly.used + '/' + (belly.cap || '关') + ' · 身价 ' + out.price);
    L.push('  钱从哪来  被读 ' + earn.reads + ' 次共 ' + earn.total + '（答题另算）');
    if (contradictions.length) {
      L.push('');
      L.push('  矛盾（这里是唯一能一眼看出来的地方）：');
      for (const c of contradictions) L.push('    · ' + c);
    } else {
      L.push('');
      L.push('  三层对得上：链自洽、信誉有出处、钱有来路。');
    }
    L.push('');
    console.log(L.join(String.fromCharCode(10)));
    if (!v.ok) process.exitCode = EXIT.INTERNAL;
  }
}