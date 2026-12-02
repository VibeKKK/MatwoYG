// test/project_memory.test.mjs —— 缺口②（跨模块记忆）+ ⑤（长期路线图）的同一本账（2026-12-02）。
//
// 判据（都是可数的）：
//   1. 模块登记后能被读回，同 id 再登记是"更新"不是"新增"
//   2. 依赖没做完的模块不许被选成下一件事（这是防"跳步"的唯一闸）
//   3. 简报必须在字数上限内截断，且尾部明说被截了
//   4. 简报必须包含"已定死的接口"，否则子会话拿不到跨会话记忆
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadProject, saveProject, emptyProject, addModule, setStatus, nextModule, brief, PROJECT_CONTRACT } from '../lib/projectmem.mjs';

let pass = 0; let fail = 0;
const ok = (n, c, d) => { if (c) { pass += 1; console.log('  ✓ ' + n); } else { fail += 1; console.log('  ✗ ' + n + (d ? '　' + d : '')); } };

function tmp() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'proj-'));
  fs.mkdirSync(path.join(root, 'memory'), { recursive: true });
  return root;
}

console.log('[账] 登记 / 更新 / 读回');
{
  const root = tmp();
  const p = emptyProject('测试工程');
  ok('空账契约正确', p.contract === PROJECT_CONTRACT);
  const a = addModule(p, { id: 'boot', path: 'boot.mjs', summary: '启动骨架', exports: ['boot', 'shutdown'] });
  ok('登记成功', a.ok && p.modules.length === 1);
  const b = addModule(p, { id: 'boot', path: 'boot.mjs', summary: '启动骨架 v2' });
  ok('同 id 是更新不是新增', b.ok && b.updated === true && p.modules.length === 1);
  ok('更新后 summary 变了', p.modules[0].summary === '启动骨架 v2', p.modules[0].summary);
  saveProject(root, p);
  const r = loadProject(root);
  ok('落盘后能读回', r.ok && r.project.modules.length === 1, r.reason);
  ok('id 非法被拒', addModule(p, { id: 'Bad Id', path: 'x.mjs' }).ok === false);
  ok('没路径被拒', addModule(p, { id: 'ok1', path: '' }).ok === false);
  fs.rmSync(root, { recursive: true, force: true });
}

console.log('[选事] 依赖没做完不许开工');
{
  const root = tmp();
  const p = emptyProject('依赖测试');
  addModule(p, { id: 'boot', path: 'boot.mjs', summary: '骨架' });
  addModule(p, { id: 'timers', path: 'timers.mjs', summary: '定时器', dependsOn: ['boot'] });
  const n1 = nextModule(root, p);
  ok('只有 boot 可开工（timers 被依赖挡）', n1.ok && n1.module.id === 'boot', JSON.stringify(n1));
  setStatus(p, 'boot', 'done');
  const n2 = nextModule(root, p);
  ok('boot 做完后 timers 才可开工', n2.ok && n2.module.id === 'timers', JSON.stringify(n2));
  setStatus(p, 'timers', 'blocked');
  const n3 = nextModule(root, p);
  ok('全做完/全卡住时如实说没有', n3.ok === false, JSON.stringify(n3));
  fs.rmSync(root, { recursive: true, force: true });
}

console.log('[选事] 判官稀薄的优先');
{
  const root = tmp();
  fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
  fs.mkdirSync(path.join(root, 'test'), { recursive: true });
  fs.writeFileSync(path.join(root, 'lib', 'a.mjs'), 'export const a=1;\n'.repeat(40));
  fs.writeFileSync(path.join(root, 'lib', 'b.mjs'), 'export const b=1;\n'.repeat(40));
  fs.writeFileSync(path.join(root, 'test', 'a.test.mjs'), "import assert from 'node:assert';\nimport {a} from '../lib/a.mjs';\nassert.equal(a,1);\nassert.ok(a);\nassert.ok(a);\n");
  const p = emptyProject('密度排序');
  addModule(p, { id: 'alpha', path: 'lib/a.mjs', summary: '有测试的' });
  addModule(p, { id: 'beta', path: 'lib/b.mjs', summary: '没测试的' });
  const n = nextModule(root, p);
  ok('先做零断言那个（beta）', n.ok && n.module.id === 'beta', JSON.stringify(n && n.module && n.module.id));
  fs.rmSync(root, { recursive: true, force: true });
}

console.log('[简报] 字数上限 + 必须带接口 + 截断要说出来');
{
  const root = tmp();
  const p = emptyProject('简报测试');
  for (let i = 0; i < 30; i += 1) addModule(p, { id: 'm' + i, path: 'lib/m' + i + '.mjs', summary: '模块 ' + i + ' 的说明文字', exports: ['fn' + i], status: 'done' });
  addModule(p, { id: 'nextone', path: 'lib/next.mjs', summary: '下一个' });
  const b = brief(root, p, { maxChars: 600 });
  ok('不超过上限（含截断提示的一点余量）', b.length <= 720, 'len=' + b.length);
  ok('说了被截断', /简报超/.test(b), b.slice(-80));
  ok('带已定死接口', /已定死的接口/.test(b));
  ok('带下一个该做', /下一个该做/.test(b));
  const full = brief(root, p, { maxChars: 20000 });
  ok('上限够大时给出 m0 的接口', /m0.*fn0/.test(full), full.slice(0, 120));
  ok('写明依赖只能按账用', /依赖模块的接口只能按上面写的用/.test(full));
  fs.rmSync(root, { recursive: true, force: true });
}

console.log('[坏账] 读不出来的账不装作有');
{
  const root = tmp();
  fs.writeFileSync(path.join(root, 'memory', 'project.json'), '{坏 json');
  const r = loadProject(root);
  ok('坏 json 返 ok:false 并说明', r.ok === false && /读不出来/.test(r.reason), r.reason);
  fs.writeFileSync(path.join(root, 'memory', 'project.json'), JSON.stringify({ contract: 'nope', modules: [] }));
  ok('契约不对也拒', loadProject(root).ok === false);
  fs.rmSync(root, { recursive: true, force: true });
}

console.log('');
console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
