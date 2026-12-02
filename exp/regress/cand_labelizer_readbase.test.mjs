// exp/regress/cand_labelizer_readbase.test.mjs
//
// 候选判官：为 dd947f3f（fix(labelizer): 按快照核行号）补一条行为级断言。
//
// 那条 commit 的真逻辑改动是给 candidates()/objectiveFacts() 加了 readBase：
// 行号必须按「产物生成那一刻的快照」读，git 才查真仓库。旧实现里
// candidates(cwd, rel) 只看 cwd —— 快照目录里的文件在 cwd 里不存在，就被当成「编造」。
//
// 这条测试只钉一件事：给了快照，就必须按快照解析（第三人称参数生效）。
// 它在 commit^ 上会红（第三个参数被忽略），在 commit 上绿，反向变异回去又红。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

import { candidates } from '../../lib/labelizer.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cand-readbase-'));

// repo：当前仓库（没有 sub/a.mjs）；snap：产物生成那一刻的快照（有 sub/a.mjs）
const repo = path.join(tmp, 'repo');
const snap = path.join(tmp, 'snap');
fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
fs.mkdirSync(path.join(snap, 'sub'), { recursive: true });
fs.writeFileSync(path.join(snap, 'sub', 'a.mjs'), 'export const a = 1;\n', 'utf8');

assert.equal(
  typeof candidates(repo, 'sub/a.mjs', snap)[0],
  'string',
  '给了快照就必须按快照读：否则「内容在别处」会被误判成编造',
);
assert.equal(candidates(repo, 'sub/a.mjs', snap)[0], 'sub/a.mjs');

fs.rmSync(tmp, { recursive: true, force: true });
