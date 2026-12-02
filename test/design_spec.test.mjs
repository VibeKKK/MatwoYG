// test/design_spec.test.mjs —— 缺口③：设计层（规格 → 模块表）（2026-12-02）。
//
// 判据：人写的 markdown 和机器读的模块表必须是**同一份**。所以只认一种行格式，
// 解析不出来的行必须变成 problems 而不是被悄悄丢掉 —— 悄悄丢掉的行，
// 就是三周后"这个模块谁都没做、但账上看起来齐了"的来源。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseSpec, mergeSpec, emptyProject, brief } from '../lib/projectmem.mjs';

let pass = 0; let fail = 0;
const ok = (n, c, d) => { if (c) { pass += 1; console.log('  ✓ ' + n); } else { fail += 1; console.log('  ✗ ' + n + (d ? '　' + d : '')); } };

const SPEC = [
  '# 工程：undici timers 复刻',
  '',
  '先做夹具，再做实现。',
  '',
  '- harness | exp/timers/harness.mjs | 跑 undici 自带 14 条 timers 测试 | exports: runTimersSuite',
  '- timers | exp/timers/timers.mjs | 定时器表实现 | exports: setTimeout,clearTimeout | deps: harness',
  '- clock | exp/timers/clock.mjs | 可注入时钟 | deps: -',
  '',
  '## 备注',
  '- 这一行不是模块（没有竖线）',
].join('\n');

console.log('[解析] 竖线格式 → 模块表');
{
  const s = parseSpec(SPEC);
  ok('解析成功', s.ok === true, JSON.stringify(s.problems));
  ok('抓到工程名', s.name === 'undici timers 复刻', s.name);
  ok('三个模块', s.modules.length === 3, JSON.stringify(s.modules.map((m) => m.id)));
  const t = s.modules.find((m) => m.id === 'timers');
  ok('exports 按逗号切开', JSON.stringify(t.exports) === JSON.stringify(['setTimeout', 'clearTimeout']), JSON.stringify(t.exports));
  ok('deps 只认列表里的', JSON.stringify(t.dependsOn) === JSON.stringify(['harness']), JSON.stringify(t.dependsOn));
  ok('deps: - 表示空', s.modules.find((m) => m.id === 'clock').dependsOn.length === 0);
  ok('非模块行不产生假模块', !s.modules.some((m) => /备注/.test(m.id)), JSON.stringify(s.modules.map((m) => m.id)));
  ok('不带竖线的行不报错也不计入', s.problems.length === 0, JSON.stringify(s.problems));
}

console.log('[解析] 坏行必须变成 problems，不能悄悄丢');
{
  const bad = ['# 工程：x', '- onlytwo | lib/a.mjs', '- BAD ID | lib/b.mjs | 说明'].join('\n');
  const s = parseSpec(bad);
  ok('两列的行报错', s.problems.some((p) => /至少要/.test(p)), JSON.stringify(s.problems));
  ok('非法 id 报错', s.problems.some((p) => /id 不合法/.test(p)), JSON.stringify(s.problems));
  ok('没有合法模块时 ok=false', s.ok === false);
}

console.log('[合并] 同 id 更新、新 id 追加、简报能读到');
{
  const p = emptyProject('未命名工程');
  const s = parseSpec(SPEC);
  const r1 = mergeSpec(p, s);
  ok('首次导入 3 新增 / 0 更新', r1.added === 3 && r1.updated === 0, JSON.stringify(r1));
  ok('工程名被规格补上', p.name === 'undici timers 复刻', p.name);
  const s2 = parseSpec('# 工程：undici timers 复刻\n- timers | exp/timers/timers.mjs | 定时器表（改名） | deps: harness');
  const r2 = mergeSpec(p, s2);
  ok('再导入是 0 新增 / 1 更新', r2.added === 0 && r2.updated === 1, JSON.stringify(r2));
  ok('说明被更新', p.modules.find((m) => m.id === 'timers').summary.includes('改名'));
  const b = brief(process.cwd(), p, { maxChars: 4000 });
  // pending 模块只出现在「下一个该做」里；接口清单只收 done —— 这里验的是规格里的路径确实进了简报
  ok('简报里出现规格里的模块路径', /exp\/timers\//.test(b), b.slice(0, 200));
}

console.log('[端到端] CLI 导入同一份规格');
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-'));
  fs.mkdirSync(path.join(root, 'memory'), { recursive: true });
  const specFile = path.join(root, 'spec.md');
  fs.writeFileSync(specFile, SPEC);
  const { execFileSync } = await import('node:child_process');
  const cli = path.resolve(process.cwd(), 'project.mjs');
  const out = execFileSync(process.execPath, [cli, 'import', '--spec', specFile], { cwd: root, encoding: 'utf8' });
  ok('CLI 说有新增', /新增 3 个/.test(out), out.trim());
  fs.rmSync(root, { recursive: true, force: true });
}

console.log('');
console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
