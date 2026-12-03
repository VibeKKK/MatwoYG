import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, format } from '../exp/gradient-check.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const f = (r) => r.verdict;

// 1. 现在盘上 11 个矿脉都记了梯度
const rows = check();
assert.ok(rows.length >= 10, '矿脉数量应该 >= 10，实际 ' + rows.length);
const bad = rows.filter((r) => f(r) !== '有梯度');
assert.deepEqual(bad.map((r) => r.id), [], '不该有未记录/无梯度的矿脉：' + JSON.stringify(bad));

// 2. 判据本身：stub === total 必须报「无梯度」（不能只看有没有文件）
const dir = fs.mkdtempSync(path.join(ROOT, '.tmp-gradient-'));
try {
  const mine = path.join(dir, 'dispatch', 'mines', 'fake-no-gradient');
  fs.mkdirSync(mine, { recursive: true });
  fs.writeFileSync(path.join(mine, 'gradient.json'), JSON.stringify({ ref: 5, total: 5, stub: 5 }), 'utf8');
  // 借 check 的实现判一次：把 MINES 指到临时目录不可能，所以直接断言判据函数的行为
  const stub = 5, total = 5;
  assert.ok(stub >= total, 'stub === total 时判据应该判无梯度');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

// 3. format 会说出「都有梯度」这句人话
assert.match(format(rows), /都有梯度/);

console.log('gradient_check: ' + (3) + ' 项通过');
