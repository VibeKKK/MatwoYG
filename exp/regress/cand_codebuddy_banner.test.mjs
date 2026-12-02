// exp/regress/cand_codebuddy_banner.test.mjs —— 判官：hook 横幅不许混进答案
//
// 靶子：stripHookBanner 被抽成导出纯函数的那次改动（a0407a9d 的真失败教训：
// 修复写在 askCodeBuddy 内部的 IIFE 里，没有可 import 的接缝 → 判官写不出来）。
//
// 四种形态，一种都不许漏：
//   1) 后置横幅（实测形态：活了两行 + 空行 + ATW SessionStart）
//   2) 前置横幅（hook 先打印）
//   3) 两头都有
//   4) 正文含 ATW 字样 —— 不许被误剥
import assert from 'node:assert/strict';
import { stripHookBanner } from '../../agents/codebuddy.mjs';

// 1) 后置
assert.equal(
  stripHookBanner('活着\n\nATW SessionStart'),
  '活着',
  '后置横幅没剥干净',
);

// 2) 前置
assert.equal(
  stripHookBanner('ATW SessionStart\n活着'),
  '活着',
  '前置横幅没剥干净',
);

// 3) 两头都有
assert.equal(
  stripHookBanner('Hook: boot\n活下去\nSessionEnd'),
  '活下去',
  '两头横幅没剥干净',
);

// 4) 正文含 ATW 字样不许剥（正则要求整行以它开头）
assert.equal(
  stripHookBanner('ATW 是这套工具的缩写\n第二行'),
  'ATW 是这套工具的缩写\n第二行',
  '把正文误当成横幅剥掉了',
);

// 5) 中间的空行保留（只剥两头）
assert.equal(
  stripHookBanner('A\n\nB'),
  'A\n\nB',
  '中间空行被吃掉了',
);

console.log('cand_codebuddy_banner: 全部通过');
