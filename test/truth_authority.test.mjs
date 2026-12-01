// test/truth_authority.test.mjs —— A5「什么算对只有你（owner）能改」（2026-11-29 用户拍板 Q5）。
// 只测「判据被动过却没有记录 → 判红」这一件事，不测谁能改（身份查不出来，不假装查了）。
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { TRUTH_FILES, checkTruthAuthority } from '../lib/truth-authority.mjs';

function repo() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-truth-'));
  const git = (...a) => execFileSync('git', a, { cwd: d, stdio: 'ignore' });
  git('init', '-q');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  fs.mkdirSync(path.join(d, 'authority'), { recursive: true });
  fs.mkdirSync(path.join(d, 'assay'), { recursive: true });
  fs.writeFileSync(path.join(d, 'assay/tests.mjs'), 'export const X = 1;\n', 'utf8');
  fs.writeFileSync(path.join(d, 'authority/grants.json'), JSON.stringify({ contract: 'atwo-grants/1', owner: 'YG', truthEdits: [] }, null, 2), 'utf8');
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  return d;
}
let n = 0;
const ok = (m) => { n++; console.log('  ok ' + n + ' · ' + m); };

// 一、受保护清单必须点名那几份「改一次全失效」的文件
{
  for (const f of ['vm/oracle-contract.json', 'lib/consistency.mjs', 'assay/tests.mjs']) {
    assert.ok(TRUTH_FILES.includes(f), f + ' 必须在受保护清单里');
  }
  ok('受保护清单含阈值契约 / 一致性判定 / 产物判据');
}

// 二、没动判据 → 放行
{
  const d = repo();
  const r = checkTruthAuthority(d);
  assert.equal(r.ok, true);
  assert.deepEqual(r.touched, []);
  fs.rmSync(d, { recursive: true, force: true });
  ok('判据未改动 → 放行');
}

// 三、动了判据且没有授权记录 → 红，并给出补记命令
{
  const d = repo();
  fs.writeFileSync(path.join(d, 'assay/tests.mjs'), 'export const X = 2;\n', 'utf8');
  const r = checkTruthAuthority(d);
  assert.equal(r.ok, false);
  assert.match(r.why, /assay\/tests\.mjs/);
  assert.match(r.cmd, /truthEdits/);
  fs.rmSync(d, { recursive: true, force: true });
  ok('判据被动过、无记录 → 判红并说清怎么补记');
}

// 四、owner 的授权记录（允许带出处）→ 放行
{
  const d = repo();
  fs.writeFileSync(path.join(d, 'assay/tests.mjs'), 'export const X = 3;\n', 'utf8');
  fs.writeFileSync(path.join(d, 'authority/grants.json'), JSON.stringify({
    contract: 'atwo-grants/1', owner: 'YG',
    truthEdits: [{ file: 'assay/tests.mjs', by: 'YG（2026-11-29 委托执行 A 组）', at: '2026-11-29', why: '判据与契约对齐' }],
  }, null, 2), 'utf8');
  const r = checkTruthAuthority(d);
  assert.equal(r.ok, true);
  assert.deepEqual(r.authorized, ['assay/tests.mjs']);
  fs.rmSync(d, { recursive: true, force: true });
  ok('有 owner 授权记录 → 放行，并记下哪一份被授权');
}

// 五、别人的记录不算（by 不是 owner）
{
  const d = repo();
  fs.writeFileSync(path.join(d, 'assay/tests.mjs'), 'export const X = 4;\n', 'utf8');
  fs.writeFileSync(path.join(d, 'authority/grants.json'), JSON.stringify({
    contract: 'atwo-grants/1', owner: 'YG',
    truthEdits: [{ file: 'assay/tests.mjs', by: 'some-agent', at: '2026-11-29', why: '我觉得该松一点' }],
  }, null, 2), 'utf8');
  const r = checkTruthAuthority(d);
  assert.equal(r.ok, false);
  fs.rmSync(d, { recursive: true, force: true });
  ok('非 owner 的记录不算授权');
}

// 六、闸门里真有这一步，且排在 syntax 之前
{
  const s = fs.readFileSync(path.join(import.meta.dirname, '../lib/gate.mjs'), 'utf8');
  // 2026-11-30：守卫认的是「这一步被接上了」，不是「用哪个函数接的」。
  // gate 的步骤现在经 mkStep 包一层（为了测试能按步注入，见 lib/gate.mjs 的 mkStep），
  // 所以大小写都要认 —— 加 i 而不是写死 mkStep(，将来换包装函数也不会误红。
  const i1 = s.search(/step\('truth-authority'/i);
  const i2 = s.search(/step\('syntax'/i);
  assert.ok(i1 > 0, 'gate 必须接上 truth-authority');
  assert.ok(i1 < i2, 'truth-authority 必须排在 syntax 之前');
  ok('闸门接入顺序正确');
}

console.log('truth_authority 全部通过（' + n + ' 组）');
