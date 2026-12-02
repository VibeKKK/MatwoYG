// 候选判官：为 5fda026c（fix(patch): CRLF 文件不再退化成整文件 diff）补行为级断言。
//
// 那条 commit 之前：patch 的 worktree 用 core.eol=lf 检出，主仓库是 CRLF，
// 于是「改一行注释」得到 3092 行增 / 3091 行删，补丁 apply 不上去。
// 修法：diff 之前用 alignEolToMain(dir, cwd) 看主仓库目标文件的行尾，把副本规范化成同样的。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { alignEolToMain } from '../../lib/writeback.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cand-eol-'));
const main = path.join(tmp, 'main');
const copy = path.join(tmp, 'copy');
fs.mkdirSync(main, { recursive: true });
fs.mkdirSync(copy, { recursive: true });

// 主仓库是 CRLF；副本（patch worktree）是 LF
fs.writeFileSync(path.join(main, 'atwo.mjs'), 'const a = 1;\r\nconst b = 2;\r\n', 'utf8');
fs.writeFileSync(path.join(copy, 'atwo.mjs'), 'const a = 1;\nconst b = 2;\n', 'utf8');

assert.equal(fs.readFileSync(path.join(copy, 'atwo.mjs'), 'utf8').includes('\r\n'), false, '前置：副本本来是 LF');

alignEolToMain(copy, main);

const after = fs.readFileSync(path.join(copy, 'atwo.mjs'), 'utf8');
assert.ok(after.includes('\r\n'), '主仓库是 CRLF 时，副本必须被规范化成 CRLF（否则整文件都算改动）');
assert.equal(after.replace(/\r\n/g, '').includes('\n'), false, '不许留下裸 LF');

fs.rmSync(tmp, { recursive: true, force: true });
