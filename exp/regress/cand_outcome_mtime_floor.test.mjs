// 判官：717b2e77「补回 2s 时间容差」。
// 生产语义：sinceMs 来自 Date.now()（整毫秒），刚落盘的文件 mtime 可能比它早几毫秒；
// 没有 2000ms 的 floor，刚写完就判会当成「没产出」。
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanSince } from '../../lib/outcome.mjs';

function mk (files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mfloor-'));
  for (const [name, ageMs] of files) {
    const p = path.join(dir, name);
    fs.writeFileSync(p, 'x'.repeat(32));
    const t = new Date(Date.now() - ageMs);
    fs.utimesSync(p, t, t);
  }
  return dir;
}

test('比 sinceMs 早 1.5s 的文件仍算「刚写」（2s 容差）', () => {
  const dir = mk([['a.txt', 1500]]);
  const since = Date.now();
  const rows = scanSince(dir, since, { minBytes: 1 });
  assert.equal(rows.length, 1, '1.5s 前的文件被当成不存在 —— 2s 容差丢了');
  assert.match(rows[0].path, /a\.txt$/);
});

test('比 sinceMs 早 2.5s 的文件不算', () => {
  const dir = mk([['b.txt', 2500]]);
  const since = Date.now();
  const rows = scanSince(dir, since, { minBytes: 1 });
  assert.equal(rows.length, 0, '容差被放宽成无限，2.5s 的旧文件也算了进来');
});

test('容差只影响边界，不影响明显的新文件', () => {
  const dir = mk([['c.txt', 0]]);
  const rows = scanSince(dir, Date.now() - 100, { minBytes: 1 });
  assert.equal(rows.length, 1);
});
