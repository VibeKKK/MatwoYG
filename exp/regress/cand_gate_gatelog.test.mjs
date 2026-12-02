// 候选判官：为 6403f354（fix(gate): 闸门自己写 .atw/gate.log）补行为级断言。
//
// 那条修复没有留下可 import 的接缝（纯 CLI 副作用），所以这条判官走「驱动命令行」：
// 在树根跑一次 `node atwo.mjs gate --quick`，看它有没有落账。
//
// 这正好是判官的第二形态：模块级接缝测不到时，就测「用户可见的效果」。
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';

const root = process.cwd(); // run.mjs 用 cwd=树根 起测试，所以这里就是被测树
const logPath = path.join(root, '.atw', 'gate.log');
try { fs.rmSync(logPath, { force: true }); } catch { /* 没有更好 */ }

const r = spawnSync(process.execPath, ['atwo.mjs', 'gate', '--quick'], {
  cwd: root, encoding: 'utf8', timeout: 180000,
});

// 不赌退出码（树里本来就有未提交文件，闸门红是正常的），只赌「落了账」。
assert.ok(
  fs.existsSync(logPath),
  '人手跑闸门也要留痕：.atw/gate.log 必须被写出来（stdout 末尾：' + String(r.stdout || '').slice(-200) + '）',
);
const txt = fs.readFileSync(logPath, 'utf8');
assert.ok(txt.trim().length > 0, 'gate.log 不能是空文件');
