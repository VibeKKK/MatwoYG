// test/diffscope.test.mjs —— 增量视野：只算改动面，且新文件也算
//
// 为什么值得测：CodeRabbit 的全部价值在第一性上 —— PR 给你一个 diff，审查就只在这个 diff 上说话。
// 如果 scope 漏了未跟踪的新文件（git diff 永远看不到它们），父审就会以为什么都没变。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { changedFiles, diffScope, scopeOneLiner } from '../lib/diffscope.mjs';

let pass = 0;
let fail = 0;
const ok = (c, m) => { if (c) { pass += 1; } else { fail += 1; console.log('  ✗ ' + m); } };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-scope-'));
const git = (...a) => spawnSync('git', a, { cwd: tmp, encoding: 'utf8' });
const w = (rel, text) => { const p = path.join(tmp, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text, 'utf8'); };

git('init', '-q');
git('config', 'user.email', 't@t.t');
git('config', 'user.name', 't');
w('a.mjs', 'export const a = 1;\nexport const b = 2;\n');
w('b.mjs', 'export const c = 3;\n');
git('add', '.');
git('commit', '-q', '-m', 'init');

// 改一个、加一个未跟踪的新文件
w('a.mjs', 'export const a = 1;\nexport const b = 20;\nexport const d = 4;\n');
w('new.mjs', 'export const fresh = 1;\nexport const fresh2 = 2;\n');

// 1) 改动的文件必须被认出来，状态要对
{
  const ch = changedFiles(tmp);
  ok(ch.ok, 'changedFiles 应成功：' + (ch.err || ''));
  const a = ch.files.find((f) => f.path === 'a.mjs');
  ok(!!a && a.status === 'M', 'a.mjs 应判为 M（改）');
  ok(!!a && a.add === 2 && a.del === 1, 'a.mjs 应记 +2 −1，实得 ' + (a ? '+' + a.add + ' −' + a.del : '缺失'));
  const n = ch.files.find((f) => f.path === 'new.mjs');
  ok(!!n && n.status === '?', '未跟踪的 new.mjs 必须出现（否则父审以为没变）');
  ok(!!n && n.add === 2, '未跟踪文件也要报行数，实得 ' + (n ? n.add : '缺失'));
  ok(!ch.files.some((f) => f.path === 'b.mjs'), '没改的 b.mjs 不能出现在改动面里');
}

// 2) 片段里要有文件头与正负行
{
  const s = diffScope(tmp, { maxChars: 4000 });
  ok(s.ok, 'diffScope 应成功：' + (s.err || ''));
  ok(s.text.includes('### a.mjs'), '片段应有文件头 ### a.mjs');
  ok(s.text.includes('+export const b = 20;'), '新增行必须以 + 出现');
  ok(s.text.includes('-export const b = 2;'), '被替换的行必须以 - 出现');
  ok(!/^\-\-\- a\/a\.mjs/m.test(s.text), 'git 的 --- 头是噪音，不该进片段');
  ok(s.text.includes('new.mjs'), '未跟踪文件至少要在片段里点名');
}

// 3) 预算截断必须明说（不能让父审以为看全了）
{
  const s = diffScope(tmp, { maxChars: 40 });
  ok(s.truncated > 0, '预算 40 时应报出被略过的行数，实得 ' + s.truncated);
  ok(/略过/.test(s.text), '截断要在正文里写出来');
}

// 4) 一行摘要：给看板用，不能靠读全文
{
  const s = diffScope(tmp, { maxChars: 4000 });
  const one = scopeOneLiner(s);
  ok(/^\u6539\u52a8\u9762 \d+ /.test(one), '摘要格式应为「改动面 N 个文件 · …」，实得 ' + one);
  ok(/\+4/.test(one), '摘要应含新增行合计数（a.mjs +2、new.mjs +2 = 4），实得 ' + one);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log('diffscope: ' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
