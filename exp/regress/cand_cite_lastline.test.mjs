// 判官：65c42e21 fix(cite) 行号上界不再多算一行
// 行为差：checkCite 数行数时 trimEnd 后再 split —— 文件末尾的换行不再被算成「多一行」。
// 反向变异（换回不 trimEnd 的版本）必须让「引用末行之外那一行」重新被判 ok。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkCite } from '../../lib/cite-check.mjs';

let fail = 0;
const ok = (name, cond, extra) => {
  if (!cond) {
    fail++;
    console.log('  FAIL ' + name + (extra === undefined ? '' : '  ' + JSON.stringify(extra)));
  } else {
    console.log('  ok   ' + name);
  }
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cite-cand-'));
// 文件实实在在 3 行，且以换行结尾：wc -l 与编辑器都认为它是 3 行
fs.writeFileSync(path.join(dir, 'a.mjs'), 'const a = 1;\nconst b = 2;\nconst c = 3;\n', 'utf8');

const r3 = checkCite(dir, '理由：a.mjs:3 这里对', null, {});
ok('末行 :3 通过', r3.ok === true, r3);

const r4 = checkCite(dir, '理由：a.mjs:4 这里对', null, {});
ok('第 4 行不存在 → 必须判红', r4.ok === false, r4);
ok('红的原因是 line-out-of-range', r4.ok === false && r4.why === 'line-out-of-range', r4);
ok('报出的行数是 3 不是 4', r4.lines === 3, r4);

// 没有末尾换行的文件：两种数法一致，不许因为这个修正而回归
fs.writeFileSync(path.join(dir, 'b.mjs'), 'x\ny', 'utf8');
const rNoEol = checkCite(dir, '理由：b.mjs:3 这里对', null, {});
ok('无末尾换行的文件也不多算一行', rNoEol.ok === false && rNoEol.lines === 2, rNoEol);

// 尾随空行：x/y/z + 一个空行，trimEnd 后仍是 3 行（空行不是内容行）
fs.writeFileSync(path.join(dir, 'c.mjs'), 'x\ny\nz\n\n', 'utf8');
const rTwo = checkCite(dir, '理由：c.mjs:4 这里对', null, {});
ok('尾随空行不算独立行', rTwo.ok === false && rTwo.lines === 3, rTwo);

fs.rmSync(dir, { recursive: true, force: true });

if (fail) {
  console.log('  ' + String(fail) + ' 条断言失败');
  process.exit(1);
}
console.log('  全部断言通过');
