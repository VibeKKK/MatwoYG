// test/impact_cli.test.mjs —— 命令行层：atwo impact 真的会红吗
//
// 为什么单独测：lib 层测试证明「算得对」，但不能证明「CLI 把红传出去了」。
// 这一晚修过的 6 个缺陷里有 3 个是「逻辑对、接线错」—— 所以红必须从进程退出码验，
// 而且必须是 exit 4（跑成了但结论红），不能混成 1（崩了）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ATWO = path.join(HERE, '..', 'atwo.mjs');

let pass = 0;
let fail = 0;
const ok = (c, m) => { if (c) { pass += 1; } else { fail += 1; console.log('  ✗ ' + m); } };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-impact-cli-'));
const git = (...a) => spawnSync('git', a, { cwd: tmp, encoding: 'utf8' });
const w = (rel, text) => { const p = path.join(tmp, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text, 'utf8'); };
const atwo = (...args) => spawnSync(process.execPath, [ATWO, ...args], { cwd: tmp, encoding: 'utf8', windowsHide: true });

git('init', '-q');
git('config', 'user.email', 't@t.t');
git('config', 'user.name', 't');
w('lib/fmt.mjs', 'export function fmt(a) { return String(a); }\n');
w('use.mjs', "import { fmt } from './lib/fmt.mjs';\nconsole.log(fmt(1));\n");
git('add', '.');
git('commit', '-q', '-m', 'init');

// 1) 干净时 exit 0
{
  const r = atwo('impact');
  ok(r.status === 0, '没改动时 exit 应为 0，实得 ' + r.status);
  ok(/断 0 处/.test(r.stdout), '人类输出要写「断 0 处」，实得：' + r.stdout.slice(0, 120));
}

// 2) 断掉时 exit 4，且 stdout 点名「文件:行」
w('lib/fmt.mjs', 'export function format(a) { return String(a); }\n');
{
  const r = atwo('impact');
  ok(r.status === 4, 'BREAKING 必须 exit 4（跑成了但结论红），实得 ' + r.status);
  ok(/BREAKING/.test(r.stdout), '输出要出现 BREAKING，实得：' + r.stdout.slice(0, 200));
  ok(/use\.mjs:1/.test(r.stdout), '要能指到调用方行号 use.mjs:1，实得：' + r.stdout.slice(0, 200));
}

// 3) --json 时结构化字段齐（父审/闸门要能直接吃）
{
  const r = spawnSync(process.execPath, [ATWO, 'impact', '--json'], { cwd: tmp, encoding: 'utf8', windowsHide: true });
  let j = null;
  try { j = JSON.parse(r.stdout); } catch { /* 下面按失败报 */ }
  ok(!!j && j.verb === 'impact', '未声明的动词或输出不是 JSON');
  ok(!!j && j.exitCode === 4, 'JSON 里的 exitCode 也应该是 4，实得 ' + (j && j.exitCode));
  const imp = (j && j.data && j.data.impact) || {};
  ok(Array.isArray(imp.breaking) && imp.breaking.length === 1, 'JSON 里 breaking 应恰好 1 条，实得 ' + (imp.breaking || []).length);
}

console.log((fail === 0 ? '✓' : '✗') + ' impact_cli ' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail === 0 ? 0 : 1);
