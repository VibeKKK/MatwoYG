// lib/projectmem.mjs —— 缺口②「跨模块记忆」+ ⑤「长期路线图」的同一本账（2026-12-02）。
//
// 20 万行的工程死在哪：不是单文件写不出来，是**第 40 个模块不知道第 7 个模块的接口长什么样**。
// 每个子会话都是失忆的（fanout 的每条子任务自带全部信息，也只带得动 400–800 token），
// 于是同一套字段在 12 个文件里被起了 5 个名字，第 3 周就开始互相打脸。
//
// 这本账只做三件事，都必须是机器可读、可 diff、可进 git 的：
//   1. 模块表：每个模块的路径、对外接口、依赖、状态（pending/wip/done/blocked）、谁来验
//   2. 简报：把「已完成模块的接口 + 下一个该做的模块」压成一段短文本，喂给子会话 —— 这是跨会话记忆的唯一载体
//   3. 选题：下一件事 = 依赖已满足 + 判官最稀薄 的那一个（把缺口①的密度接进来，而不是凭感觉排优先级）
//
// 不做的：不生成代码、不替人拍架构、不假装知道没写进账的约定。
import fs from 'node:fs';
import path from 'node:path';
import { densityOf } from './oracle-density.mjs';

export const PROJECT_CONTRACT = 'atwo-project/1';
export const PROJECT_FILE = 'memory/project.json';

export function projectPath(root) {
  return path.join(root, PROJECT_FILE);
}

export function emptyProject(name = '未命名工程') {
  return {
    contract: PROJECT_CONTRACT,
    name,
    createdAt: new Date().toISOString(),
    modules: [],
    notes: [],
  };
}

export function loadProject(root) {
  const p = projectPath(root);
  if (!fs.existsSync(p)) return { ok: false, reason: '还没有工程账：' + PROJECT_FILE, project: emptyProject(path.basename(root)) };
  try {
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!raw || raw.contract !== PROJECT_CONTRACT) return { ok: false, reason: '工程账契约不对（期望 ' + PROJECT_CONTRACT + '）', project: emptyProject() };
    if (!Array.isArray(raw.modules)) raw.modules = [];
    return { ok: true, project: raw, path: p };
  } catch (e) {
    return { ok: false, reason: '工程账读不出来：' + String((e && e.message) || e), project: emptyProject() };
  }
}

export function saveProject(root, project) {
  const p = projectPath(root);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  project.updatedAt = new Date().toISOString();
  fs.writeFileSync(p, JSON.stringify(project, null, 2) + '\n');
  return p;
}

const ID_RE = /^[a-z][a-z0-9._-]{1,40}$/;
export const STATUSES = ['pending', 'wip', 'done', 'blocked'];

/** 加/改一个模块。同一个 id 再调一次就是更新（接口变了要能改，不然账会烂）。 */
export function addModule(project, mod) {
  const m = {
    id: String(mod.id || '').trim(),
    path: String(mod.path || '').trim(),
    summary: String(mod.summary || '').trim(),
    exports: Array.isArray(mod.exports) ? mod.exports.map(String) : [],
    dependsOn: Array.isArray(mod.dependsOn) ? mod.dependsOn.map(String) : [],
    status: STATUSES.includes(mod.status) ? mod.status : 'pending',
    oracle: mod.oracle && typeof mod.oracle === 'object' ? mod.oracle : null,
    note: String(mod.note || '').trim(),
  };
  if (!ID_RE.test(m.id)) return { ok: false, reason: '模块 id 不合法（小写字母开头，只含 a-z0-9._-）：' + JSON.stringify(m.id) };
  if (!m.path) return { ok: false, reason: '模块 ' + m.id + ' 没有路径' };
  const i = project.modules.findIndex((x) => x.id === m.id);
  if (i >= 0) project.modules[i] = { ...project.modules[i], ...m };
  else project.modules.push(m);
  return { ok: true, module: i >= 0 ? project.modules[i] : m, updated: i >= 0 };
}

export function setStatus(project, id, status) {
  if (!STATUSES.includes(status)) return { ok: false, reason: '状态只能是 ' + STATUSES.join('/') };
  const m = project.modules.find((x) => x.id === id);
  if (!m) return { ok: false, reason: '没有这个模块：' + id };
  m.status = status;
  m.changedAt = new Date().toISOString();
  return { ok: true, module: m };
}

const depsOk = (project, mod) => (mod.dependsOn || []).every((d) => {
  const dep = project.modules.find((x) => x.id === d);
  return !!dep && dep.status === 'done';
});

const missingDeps = (project, mod) => (mod.dependsOn || []).filter((d) => {
  const dep = project.modules.find((x) => x.id === d);
  return !dep || dep.status !== 'done';
});

/**
 * 下一件事：优先「依赖已满足」的 pending，其次按"判官稀薄"排序。
 * 判官稀薄 = 该模块路径下有测试断言数 / 源码行数 的比值低；量不出来就排最后（不装懂）。
 */
export function nextModule(root, project) {
  const cands = project.modules.filter((m) => m.status === 'pending' && depsOk(project, m));
  if (!cands.length) {
    const blocked = project.modules.filter((m) => m.status === 'pending').map((m) => m.id + '（缺 ' + missingDeps(project, m).join('/') + '）');
    return { ok: false, reason: blocked.length ? '没有可开工的模块，全被依赖挡着：' + blocked.join('、') : '没有 pending 模块（要么全做完，要么账还没记）' };
  }
  let d = null;
  try { d = densityOf(root); } catch { d = null; }
  const score = (m) => {
    if (!d || !d.ok) return 0;
    const hit = (d.testsTop || []).find((t) => (t.targets || []).includes(m.path));
    return hit ? hit.asserts : 0;
  };
  cands.sort((a, b) => score(a) - score(b) || a.id.localeCompare(b.id));
  const pick = cands[0];
  return { ok: true, module: pick, judges: score(pick), why: '依赖齐全且判官最稀薄（' + score(pick) + ' 条断言在这个模块上）' };
}

/**
 * 简报：给子会话的唯一记忆载体。必须短（默认 1200 字上限），只写"已经定下来的接口"和"下一个做什么"。
 * 写不下的不写 —— 宁可少给，也不让子会话凭想象补约定。
 */
export function brief(root, project, opts = {}) {
  const max = opts.maxChars || 1200;
  const done = project.modules.filter((m) => m.status === 'done');
  const wip = project.modules.filter((m) => m.status === 'wip');
  const blocked = project.modules.filter((m) => m.status === 'blocked');
  const nxt = nextModule(root, project);
  const lines = [];
  lines.push('# 工程约定（机器账 ' + PROJECT_FILE + '，契约 ' + PROJECT_CONTRACT + '）');
  lines.push('工程：' + project.name + '　模块 ' + project.modules.length + ' 个（done ' + done.length + ' / wip ' + wip.length + ' / blocked ' + blocked.length + '）');
  // 「下一个该做」必须在「接口清单」之前：清单会把它挤出字数上限。
  // 2026-12-02 实测：600 字上限时，30 个已完模块的接口把"该做什么"整段吃掉 ——
  // 简报最重要的一行被挤掉，等于没给。
  lines.push('## 下一个该做');
  if (nxt.ok) lines.push('- ' + nxt.module.id + '　' + nxt.module.path + '　' + (nxt.module.summary || '') + '　（' + nxt.why + '）');
  else lines.push('- 没有：' + nxt.reason);
  if (blocked.length) {
    lines.push('## 卡住的（别碰，先问）');
    for (const m of blocked) lines.push('- ' + m.id + '　' + (m.note || '原因没记'));
  }
  if (wip.length) {
    lines.push('## 正在做');
    for (const m of wip) lines.push('- ' + m.id + '　' + m.path + '　' + (m.summary || ''));
  }
  if (done.length) {
    lines.push('## 已定死的接口（改动必须先改这本账）');
    for (const m of done) {
      const ex = (m.exports || []).length ? ' → ' + m.exports.join(', ') : '';
      lines.push('- ' + m.id + '　' + m.path + '　' + (m.summary || '（无说明）') + ex);
    }
  }
  lines.push('## 规矩');
  lines.push('- 依赖模块的接口只能按上面写的用；要改就先改这本账，再改代码。');
  lines.push('- 新增模块必须登记：node project.mjs add --id <id> --path <路径> --summary <一句话> [--exports a,b] [--deps x,y]');
  lines.push('- 没有判官的模块不算做完：assert 数会被量，别自己给自己发合格证。');

  let out = '';
  for (const l of lines) {
    if (out.length + l.length + 1 > max) { out += '\n…（简报超 ' + max + ' 字，剩下 ' + (lines.length - lines.indexOf(l)) + ' 行没给；去 memory/project.json 看全）'; break; }
    out += l + '\n';
  }
  return out.trimEnd();
}

export function formatProject(project, next) {
  const L = [];
  const by = (s) => project.modules.filter((m) => m.status === s);
  L.push('工程账 · ' + project.name + '（' + project.modules.length + ' 个模块）');
  for (const s of STATUSES) {
    const list = by(s);
    if (!list.length) continue;
    L.push('  ' + s + '：' + list.map((m) => m.id).join('、'));
  }
  if (next && next.ok) L.push('  下一个：' + next.module.id + '（' + next.why + '）');
  else if (next) L.push('  下一个：—' + next.reason);
  return L.join('\n');
}

// ── 缺口③：设计层（规格 → 模块表）──────────────────────────────────────────
//
// 判据：设计稿必须是**人和机器都读得懂的同一种东西**。人写 markdown，机器解析成模块表；
// 模块表再回头生成简报，人和子会话看到的是同一份约定。
// 格式故意只有一种（竖线分列），因为"能解析多种格式"最后等于"谁都不按格式写"：
//   # 工程：<名字>
//   - <id> | <path> | <一句话说明> | exports: a,b | deps: x,y
//   exports/deps 可省；`-` 表示空。
export function parseSpec(text) {
  const src = String(text || '');
  const problems = [];
  const modules = [];
  let name = '';
  const nameHit = src.match(/^#\s*工程[:：]\s*(.+)$/m);
  if (nameHit) name = nameHit[1].trim();

  const lines = src.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i].trim();
    if (!raw.startsWith('- ') || !raw.includes('|')) continue;
    const cols = raw.slice(2).split('|').map((c) => c.trim());
    if (cols.length < 3) { problems.push('第 ' + (i + 1) + ' 行只有 ' + cols.length + ' 列（至少要 id | path | 说明）'); continue; }
    const [id, p, summary] = cols;
    const rest = cols.slice(3);
    const pick = (key) => {
      const hit = rest.find((c) => c.toLowerCase().startsWith(key + ':'));
      if (!hit) return [];
      const v = hit.slice(key.length + 1).trim();
      return v && v !== '-' ? v.split(',').map((x) => x.trim()).filter(Boolean) : [];
    };
    const mod = { id, path: p, summary, exports: pick('exports'), dependsOn: pick('deps') };
    // 用一次性容器做校验：早期版本把 `{modules}` 直接传进去，addModule 会 push 进
    // 同一个数组，紧接着我又 push 了一次 → 每个模块被登记两遍（mergeSpec 报 3 新增 + 3 更新）。
    const box = { modules: [] };
    const r = addModule(box, mod);
    if (!r.ok) { problems.push('第 ' + (i + 1) + ' 行：' + r.reason); continue; }
    modules.push(r.module);
  }
  if (!modules.length) problems.push('一个模块都没解析到（格式：- id | path | 说明 | exports: a,b | deps: x,y）');
  return { ok: modules.length > 0, name, modules, problems };
}

/** 把规格合并进现有账：同名 id 更新，新 id 追加。返回 {added, updated}。 */
export function mergeSpec(project, spec) {
  let added = 0; let updated = 0;
  for (const m of spec.modules) {
    const r = addModule(project, m);
    if (!r.ok) continue;
    if (r.updated) updated += 1; else added += 1;
  }
  if (!project.name || project.name === '未命名工程') project.name = spec.name || project.name;
  return { added, updated, total: project.modules.length };
}

export function scaffoldOf(mod) {
  const exps = Array.isArray(mod.exports) ? mod.exports.filter(Boolean) : [];
  const head = [
    '// 骨架（由 project.mjs scaffold 生成，函数体待写）',
    '// 契约来自工程账 memory/project.json，不是实现者的自由发挥。',
    '// 判官优先：先有测试再写实现，写完删掉本注释。',
    '',
  ];
  const body = exps.length
    ? exps.map((e) => 'export function ' + e + '() {\n  throw new Error(\'未实现：' + e + '（先看契约与判官）\');\n}')
    : ['// 账本里没有登记 exports —— 回去补契约再生成，别在这里自创接口。'];
  return head.concat(body).join('\n') + '\n';
}
