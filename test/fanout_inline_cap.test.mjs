// lib/fanout.mjs 的 inlineFiles 上限契约测试：超上限的文件是整个丢掉，不是截一段。
//
// 为什么值得钉死：2026-12-02 审计发现 truncated 在 lib/fanout-run.mjs 里从没被读过 ——
// 被丢掉的档案父审根本看不到，也没人知道少了东西。那边补了 stderr 提示，
// 这边把 inlineFiles 本身的行为钉住：丢就整份丢，且必须记进 truncated。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inlineFiles } from '../lib/fanout.mjs';

const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-inline-cap-'));
const write = (dir, rel, body) => {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body, 'utf8');
  return p;
};
const rm = (dir) => fs.rmSync(dir, { recursive: true, force: true });

// 1. 全部装得下：两个文件都进 files，truncated 为 0，chars 是两份字符数之和
{
  const d = tmp();
  try {
    const a = 'a'.repeat(30);
    const b = 'b'.repeat(20);
    write(d, 'a.mjs', a);
    write(d, 'b.mjs', b);
    const pack = inlineFiles(['a.mjs', 'b.mjs'], { cwd: d, cap: 1000 });
    check('装得下时两个文件都在', pack.files.length === 2, JSON.stringify(pack.files.map((f) => f.path)));
    check('装得下时不记 truncated', pack.truncated === 0, pack.truncated);
    check('chars 等于两份之和', pack.chars === a.length + b.length, pack.chars);
  } finally { rm(d); }
}

// 2. 单个超上限：文件比 cap 还长 → 整份丢掉，不进 files
{
  const d = tmp();
  try {
    write(d, 'big.mjs', 'x'.repeat(500));
    const pack = inlineFiles(['big.mjs'], { cwd: d, cap: 100 });
    check('单个超上限时 files 为空', pack.files.length === 0, pack.files.length);
    check('单个超上限时 truncated 记 1', pack.truncated === 1, pack.truncated);
    check('单个超上限时 chars 为 0', pack.chars === 0, pack.chars);
  } finally { rm(d); }
}

// 3. 预算被前一个吃掉：a 占掉大半预算，b 塞不进去 → 只给 a，b 整份丢掉
{
  const d = tmp();
  try {
    const a = 'a'.repeat(60);
    const b = 'b'.repeat(60);
    write(d, 'a.mjs', a);
    write(d, 'b.mjs', b);
    const pack = inlineFiles(['a.mjs', 'b.mjs'], { cwd: d, cap: 100 });
    check('预算不够时只留下先来的 a', pack.files.length === 1, pack.files.length);
    check('留下的正是 a', pack.files[0] && pack.files[0].path === 'a.mjs', pack.files[0] && pack.files[0].path);
    check('塞不下的 b 不在 files 里', pack.files.every((f) => f.path !== 'b.mjs'), JSON.stringify(pack.files.map((f) => f.path)));
    check('塞不下的 b 记进 truncated', pack.truncated === 1, pack.truncated);
    check('chars 只算装进去的 a', pack.chars === a.length, pack.chars);
  } finally { rm(d); }
}

// 4. 路径不存在：加 truncated、不抛错、files 为空
{
  const d = tmp();
  try {
    let pack;
    let threw = null;
    try { pack = inlineFiles(['没有这个文件.mjs'], { cwd: d }); } catch (e) { threw = e; }
    check('路径不存在时不抛错', threw === null, threw && threw.message);
    check('路径不存在时 files 为空', pack && pack.files.length === 0, pack && pack.files.length);
    check('路径不存在时 truncated 记 1', pack && pack.truncated === 1, pack && pack.truncated);
  } finally { rm(d); }
}

let pass = 0; let fail = 0;
for (const x of results) {
  if (x.ok) { pass++; console.log('  ✓ ' + x.name); }
  else { fail++; console.log('  ✗ ' + x.name + (x.detail ? '  → ' + x.detail : '')); }
}
console.log('\n通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail === 0 ? 0 : 1);
