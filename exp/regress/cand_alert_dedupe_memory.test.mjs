// 判官：d7e667e6 feat(alert) 换实现后
//  ① sendAlert 的返回形状变了（有 level、不再有 via / 不再用持久化去重文件）
//  ② 去重状态从「落盘共享」变成「进程内内存」→ 两个独立进程发同一条，第二次不再是 deduped
// 反向变异（把新 lib/alert.mjs 换回 parent 版）必须让这两条重新变红。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sendAlert } from '../../lib/alert.mjs';

const nl = String.fromCharCode(10);
let fail = 0;
const ok = (name, cond, extra) => {
  if (!cond) {
    fail++;
    console.log('  FAIL ' + name + (extra === undefined ? '' : '  ' + JSON.stringify(extra)));
  } else {
    console.log('  ok   ' + name);
  }
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alert-cand-'));
const title = '候选判官用例';
const body = '同一条内容，用来观察去重状态放在哪。';

// ① 返回形状
const r1 = sendAlert(title, body, { cwd: tmp, quiet: true, now: 1000 });
// 形状断言只留一条：新实现不再返回 via

ok('返回对象不再带 via', !Object.prototype.hasOwnProperty.call(r1, 'via'), r1);
ok('第一次没被去重', r1.deduped === false, r1);

// ② 同进程内第二次同内容 → 被压掉
const r2 = sendAlert(title, body, { cwd: tmp, quiet: true, now: 1100 });
ok('同进程第二次被去重', r2.deduped === true, r2);

// ③ 换一个独立进程发同一条：内存态 → 仍是「第一次」
const script = [
  'import { sendAlert } from "' + new URL('../../lib/alert.mjs', import.meta.url).href + '";',
  'const r = sendAlert(' + JSON.stringify(title) + ', ' + JSON.stringify(body) + ', { cwd: ' + JSON.stringify(tmp.split(String.fromCharCode(92)).join('/')) + ', quiet: true });',
  'process.stdout.write(JSON.stringify(r));',
].join(nl);
const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 60000 });
let childOut = null;
try { childOut = JSON.parse(String(child.stdout || '').trim()); } catch { childOut = null; }
ok('另一个进程能跑起来', !!childOut, { status: child.status, err: String(child.stderr || '').slice(0, 200) });
ok('跨进程不共享去重（内存态）', !!childOut && childOut.deduped === false, childOut);

if (fail) {
  console.log('  ' + String(fail) + ' 条断言失败');
  process.exit(1);
}
console.log('  全部断言通过');
