// 候选判官：为 2a316a5d（fix(index): 实验仓不进 basename 索引）补行为级断言。
//
// 真行为：basenameIndex 的 skip 集合里加了 quarry / owta / .arena。
// 原因是 quarry 每题 copy 一份 lib 闭包 → 几十份同名 should.mjs，导致
// 「裸 basename 反查唯一命中」永不成立，真源码反而查不到。
//
// 注意：这条修复**不**排除 _external —— 我第一版按「实验仓=任何外部仓」写，
// 结果 good 也红（good-also-red），是我对修复的理解错了，不是修复错了。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { basenameIndex } from '../../lib/labelizer.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cand-index-'));
const mk = (rel) => { const p = path.join(tmp, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'x\n'); };
mk('lib/real.mjs');
mk('quarry/work/triage/lib/real.mjs');   // 每题 copy 出来的 lib 闭包
mk('owta/lib/real.mjs');                 // 世界的落盘状态
mk('node_modules/pkg/real.mjs');         // 老 skip 就该跳过的

const hits = basenameIndex(tmp).get('real.mjs') || [];
assert.ok(hits.includes('lib/real.mjs'), '真源码必须在索引里，实得 ' + JSON.stringify(hits));
assert.ok(!hits.some((h) => h.startsWith('quarry/')), 'quarry 实验仓不该进索引，实得 ' + JSON.stringify(hits));
assert.ok(!hits.some((h) => h.startsWith('owta/')), 'owta 不该进索引，实得 ' + JSON.stringify(hits));

fs.rmSync(tmp, { recursive: true, force: true });
