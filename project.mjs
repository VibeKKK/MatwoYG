#!/usr/bin/env node
// project.mjs —— 20 万行工程的记忆层（缺口②+⑤）。用法：
//   node project.mjs init --name "undici timers 复刻"
//   node project.mjs add --id boot --path boot.mjs --summary "启动骨架" --exports boot,shutdown
//   node project.mjs add --id timers --path timers.mjs --summary "定时器表" --deps boot
//   node project.mjs done --id boot
//   node project.mjs brief            # 打印给子会话的简报（≤1200 字）
//   node project.mjs next             # 下一件该做的事（依赖齐全 + 判官最稀薄）
//   node project.mjs status --json
import fs from 'node:fs';
import path from 'node:path';
import { loadProject, saveProject, emptyProject, addModule, setStatus, nextModule, brief, formatProject, parseSpec, mergeSpec, scaffoldOf } from './lib/projectmem.mjs';

const argv = process.argv.slice(2);
const cmd = argv[0] || 'status';
const root = process.cwd();
const arg = (n, d = '') => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const list = (n) => { const v = arg(n); return v ? v.split(',').map((x) => x.trim()).filter(Boolean) : []; };

function get() {
  const r = loadProject(root);
  return r.project;
}

let code = 0;
switch (cmd) {
  case 'init': {
    const p = emptyProject(arg('--name', '未命名工程'));
    saveProject(root, p);
    console.log('已建工程账：memory/project.json（' + p.name + '）');
    break;
  }
  case 'add': {
    const p = get();
    const r = addModule(p, {
      id: arg('--id'), path: arg('--path'), summary: arg('--summary'),
      exports: list('--exports'), dependsOn: list('--deps'), status: arg('--status', 'pending'), note: arg('--note'),
    });
    if (!r.ok) { console.error('✗ ' + r.reason); code = 2; break; }
    saveProject(root, p);
    console.log((r.updated ? '已更新：' : '已登记：') + r.module.id + '（' + r.module.path + '）');
    break;
  }
  case 'done': case 'wip': case 'blocked': case 'pending': {
    const p = get();
    const map = { done: 'done', wip: 'wip', blocked: 'blocked', pending: 'pending' };
    const r = setStatus(p, arg('--id'), map[cmd]);
    if (!r.ok) { console.error('✗ ' + r.reason); code = 2; break; }
    saveProject(root, p);
    console.log('已置 ' + r.module.id + ' = ' + r.module.status);
    break;
  }
  case 'brief': {
    const p = get();
    process.stdout.write(brief(root, p) + '\n');
    break;
  }
  case 'import': {
    const specFile = arg('--spec');
    if (!specFile || !fs.existsSync(specFile)) { console.error('✗ 没有规格文件：--spec <路径>'); code = 2; break; }
    const spec = parseSpec(fs.readFileSync(specFile, 'utf8'));
    for (const pr of spec.problems) console.error('! ' + pr);
    if (!spec.ok) { console.error('✗ 规格里没有可用的模块行'); code = 2; break; }
    const p = get();
    if (argv.includes('--fresh')) { const np = emptyProject(spec.name || p.name); Object.assign(p, np); }
    const r = mergeSpec(p, spec);
    saveProject(root, p);
    console.log('规格导入：新增 ' + r.added + ' 个 · 更新 ' + r.updated + ' 个 · 账里共 ' + r.total + ' 个');
    break;
  }
  case 'scaffold': {
    const p = (loadProject(root) || {}).project;
    const target = argv[1];
    if (!p || !Array.isArray(p.modules)) { console.log('工程账读不到模块列表'); process.exit(2); }
    const mods = p.modules.filter((m) => (target ? m.id === target : m.status !== 'done'));
    if (!mods.length) { console.log('没有可生成的模块（要么全 done，要么给个 id）'); process.exit(2); }
    let made = 0;
    for (const m of mods) {
      const abs = path.join(root, m.path);
      if (fs.existsSync(abs)) { console.log('跳过（文件已存在）：' + m.path); continue; }
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, scaffoldOf(m), 'utf8');
      made++;
      console.log('生成骨架：' + m.path + '（' + (m.exports || []).join(', ') + '）');
    }
    console.log('共生成 ' + made + ' 个空壳；下一步：写判官，不是写实现。');
    break;
  }
  case 'next': {
    const p = get();
    const n = nextModule(root, p);
    if (!n.ok) { console.log('— ' + n.reason); code = 3; break; }
    console.log(n.module.id + '　' + n.module.path + '　' + (n.module.summary || ''));
    console.log('  为什么是它：' + n.why);
    break;
  }
  case 'status': default: {
    const p = get();
    if (argv.includes('--json')) process.stdout.write(JSON.stringify({ project: p, next: nextModule(root, p) }, null, 2) + '\n');
    else console.log(formatProject(p, nextModule(root, p)));
    break;
  }
}
process.exit(code);
