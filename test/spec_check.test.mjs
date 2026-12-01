// test/spec_check.test.mjs —— 条款追溯：没认领的条款必须判红
//
// 为什么值得测：这条机制的唯一天敌是「悄悄放行」——
// 只要有一条 checklist 没人认领却算绿，整张清单就变回「我觉得我检查过了」。
// 所以断言集中在红路径：未认领 / na 不给理由 / cmd 失败 / by 写错，四种都必须红。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseChecklist, clauseId, normText, checkSpec, formatSpec, MAP_REL } from '../lib/spec-check.mjs';

let pass = 0;
let fail = 0;
const ok = (c, m) => { if (c) { pass += 1; } else { fail += 1; console.log('  ✗ ' + m); } };

const mk = (files) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-spec-'));
  for (const [rel, text] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text, 'utf8');
  }
  return dir;
};

const MD = ['# DoD', '', '### Correctness', '- [ ] 跑起来是对的', '- [ ] 回归没坏', '', '### Quality', '- [ ] 命名说得清', ''].join('\n');

// 1) 解析：按分节抽，id 稳定（顺序变了不变），改字就变
{
  const rows = parseChecklist(MD);
  ok(rows.length === 3, '应抽出 3 条条款，实得 ' + rows.length);
  ok(rows[0].section === 'Correctness', '分节要跟着 ###，实得 ' + rows[0].section);
  ok(rows[2].section === 'Quality', '第二节的条款归 Quality，实得 ' + rows[2].section);
  const reordered = parseChecklist(['# DoD', '### Quality', '- [ ] 命名说得清', '### Correctness', '- [ ] 回归没坏', '- [ ] 跑起来是对的'].join('\n'));
  ok(reordered[0].id === rows[2].id, '顺序变了 id 不能变（否则映射会整体错位）');
  ok(clauseId('跑起来是对的') !== clauseId('跑起来是对了'), '改一个字就是另一条 —— 条款变了必须重新认领');
  ok(normText('- [x]  a   b ') === 'a b', 'normText 要剥勾选框并压空白，实得 ' + JSON.stringify(normText('- [x]  a   b ')));
}

// 2) 未认领 → 红
{
  const dir = mk({ '.atw/definition-of-done.md': MD });
  const r = checkSpec(dir);
  ok(!r.ok, '一条都没认领时必须判红');
  ok(r.summary.red === 3, '3 条都算没认领，实得 ' + r.summary.red);
  ok(/没分诊/.test(r.items[0].why), '理由要写清是「没分诊」');
}

// 3) human 不是绿（单列），na 必须给理由
{
  const rows = parseChecklist(MD);
  const items = {};
  items[rows[0].id] = { by: 'human', why: '只能人判' };
  items[rows[1].id] = { by: 'na' };
  items[rows[2].id] = { by: 'na', why: '本仓库没配 linter' };
  const dir = mk({ '.atw/definition-of-done.md': MD, [MAP_REL]: JSON.stringify({ contract: 'atwo-spec-map/1', items }) });
  const r = checkSpec(dir);
  ok(r.summary.human === 1, 'human 要单列，实得 ' + r.summary.human);
  ok(r.summary.na === 1, '给了理由的 na 才算 na，实得 ' + r.summary.na);
  ok(!r.ok && r.summary.red === 1, 'na 不给理由必须红，实得红 ' + r.summary.red);
  ok(/不适用也要说清/.test(r.items[1].why), 'na 缺理由的措辞要明确');
  ok(/待人 1/.test(formatSpec(r)), '人类输出要有「待人 1」这一格（不能把 human 算绿）');
}

// 4) cmd 条款：真跑退出码说了算；by 写错也算红
{
  const rows = parseChecklist(MD);
  const items = {};
  items[rows[0].id] = { by: 'cmd', cmd: process.execPath + ' -e "process.exit(0)"' };
  items[rows[1].id] = { by: 'cmd', cmd: process.execPath + ' -e "process.exit(7)"' };
  items[rows[2].id] = { by: 'magic' };
  const dir = mk({ '.atw/definition-of-done.md': MD, [MAP_REL]: JSON.stringify({ contract: 'atwo-spec-map/1', items }) });
  const r = checkSpec(dir, { timeoutMs: 20000 });
  ok(r.summary.ok === 1, 'exit 0 的条款应算机械核验通过，实得 ' + r.summary.ok);
  ok(!r.ok, '有一条 cmd 退出 7 就必须整体红');
  ok(r.items[1].state === 'red' && /退出 7/.test(r.items[1].why), '红理由里要带退出码，实得 ' + r.items[1].why);
  ok(r.items[2].state === 'red' && /不认识的 by/.test(r.items[2].why), 'by 写错不能静默放过');
}

// 5) 映射表指向已不存在的条款要能报出来（条款改字后老记录会孤儿）
{
  const rows = parseChecklist(MD);
  const items = { 'deadbeef': { by: 'human' } };
  items[rows[0].id] = { by: 'human' };
  items[rows[1].id] = { by: 'human' };
  items[rows[2].id] = { by: 'human' };
  const dir = mk({ '.atw/definition-of-done.md': MD, [MAP_REL]: JSON.stringify({ contract: 'atwo-spec-map/1', items }) });
  const r = checkSpec(dir);
  ok(r.ok, '都认领了就不红');
  ok(r.stale.length === 1, '孤儿映射要报出来，实得 ' + r.stale.length);
}

console.log((fail === 0 ? '✓' : '✗') + ' spec_check ' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail === 0 ? 0 : 1);
