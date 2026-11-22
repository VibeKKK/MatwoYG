// 语义哨兵：把「题面写了、模型还是会丢」的那类隐式语义，变成一条**真会红的用例**。
//
// 由来（2026-11-22，真事故，不是设想）：
//   outcome 的进化产物第 1 代就拿到 58/58 满分，可它把 `st.mtimeMs < sinceMs - 2000`
//   的 2000ms floor 丢了 —— 把「刚写完 1 秒内的文件」判成不存在。
//   仓库那条测试是「先取 t0 再写文件」，mtime 天然晚于 t0，所以**单跑十次里多数还是绿**。
//   确定性探针一测就现形：现版 landed=1，候选 landed=0。
//   → 仅靠题面写清楚不够；判官必须能看见这条语义，否则「满分」会带着退化被回装。
//
// 设计原则（很重要）：
//   1. 只对**认得出**的模式生成哨兵（目前一种：mtime floor）。认不出就不生成，绝不猜。
//   2. 生成的用例与原测试同构：同样打印 `N 通过 / M 失败`，能被 casemarks 打点。
//   3. 哨兵失败信息要写人话，直接说「哪条语义丢了」，不要只丢一个布尔。
import { KIND } from './fidelity.mjs';

const NL = String.fromCharCode(10);

// 从一个单元源码里认出「mtime 容差」这种模式。两种写法都要认：
//   A) 直接写数字：  if (st.mtimeMs < sinceMs - 2000) continue;
//   B) 走常量再算：  const MTIME_FLOOR_MS = 2000; const floor = since - MTIME_FLOOR_MS; if (st.mtimeMs < floor)
// 只认 B 会漏 A，只认 A 会漏 B —— 2026-11-22 两种都真出现过（B 正是修好后的写法）。
export function detectGuards(unitSrc) {
  const text = String(unitSrc || '');
  const out = [];

  // 1) 常量表：XX_FLOOR_MS = 2000
  const consts = new Map();
  const constRe = /\b(?:const|let|var)\s+([A-Z][A-Z0-9_]*)\s*=\s*(\d{2,})\s*[;,]/g;
  let c = constRe.exec(text);
  while (c) {
    consts.set(c[1], Number(c[2]));
    c = constRe.exec(text);
  }

  // 2) floor 变量：floor = since - MTIME_FLOOR_MS / floor = sinceMs - 2000
  const floors = new Map(); // 变量名 -> 偏移
  const floorRe = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:typeof\s+[\w$.]+\s*===\s*'number'\s*\?\s*[\w$.]+\s*:\s*\d+\s*\)?\s*-\s*)?\(?\s*[A-Za-z_$][\w$]*\s*\)?\s*-\s*([A-Z][A-Z0-9_]*|\d{2,})\b/g;
  let f = floorRe.exec(text);
  while (f) {
    const ref = f[2];
    const offset = /^\d+$/.test(ref) ? Number(ref) : consts.get(ref);
    if (offset) floors.set(f[1], offset);
    f = floorRe.exec(text);
  }

  // 3) 比较点：mtimeMs < sinceMs - 2000 / mtimeMs < floor
  const cmpRe = /\bmtimeMs\s*<\s*([A-Za-z_$][\w$]*)\s*(?:-\s*([A-Z][A-Z0-9_]*|\d{2,}))?\b/g;
  let m = cmpRe.exec(text);
  while (m) {
    const [, name, lit] = m;
    let offset = 0;
    if (lit) offset = /^\d+$/.test(lit) ? Number(lit) : consts.get(lit) || 0;
    else offset = floors.get(name) || 0;
    if (offset > 0 && offset < 600000 && !out.some((g) => g.kind === 'mtime-floor' && g.offset === offset)) {
      out.push({ kind: 'mtime-floor', offset, varName: name });
    }
    m = cmpRe.exec(text);
  }
  return out;
}

// 生成用例源码。artifact 通过 ../artifact.mjs 之外的相对名引入（carve 会把产物命名成 artifact.mjs）
export function buildGuardCase(guards, { artifactFile = 'artifact.mjs', entryCandidates = ['scanSince', 'judgeOutcome'] } = {}) {
  if (!Array.isArray(guards) || !guards.length) return '';
  const real = guards.filter((g) => g.kind === 'mtime-floor');
  if (!real.length) return '';

  const lines = [];
  lines.push('// 由 quarry/lib/guard.mjs 自动生成 —— 语义哨兵，不是人工测试。');
  lines.push('// 它只做一件事：把「刚写完的文件」摆到容差窗口内，看实现会不会把它判成不存在。');
  lines.push('// 为什么需要它：实测有一份 58/58 满分的产物把 2000ms floor 丢了，单跑十次仍多数是绿。');
  lines.push("import fs from 'node:fs';");
  lines.push("import path from 'node:path';");
  lines.push("import os from 'node:os';");
  lines.push('const mod = await import(' + JSON.stringify('./' + artifactFile) + ');');
  lines.push('');
  lines.push('let pass = 0;');
  lines.push('let fail = 0;');
  lines.push('function ok(name, cond, extra) {');
  lines.push('  if (cond) { pass++; console.log("  ✓ " + name); return; }');
  lines.push('  fail++;');
  lines.push('  console.log("  ✗ " + name + (extra ? "  → " + extra : ""));');
  lines.push('}');
  lines.push('');
  lines.push('function tmp() {');
  lines.push('  const d = fs.mkdtempSync(path.join(os.tmpdir(), "guard-"));');
  lines.push("  fs.mkdirSync(path.join(d, 'lib'), { recursive: true });");
  lines.push('  return d;');
  lines.push('}');
  lines.push('');
  lines.push('function landedOf(res) {');
  lines.push('  if (!res) return -1;');
  lines.push('  if (Array.isArray(res)) return res.length;');
  lines.push('  if (Array.isArray(res.landed)) return res.landed.length;');
  lines.push('  if (typeof res.landed === "number") return res.landed;');
  lines.push('  return -1;');
  lines.push('}');
  lines.push('');

  real.forEach((g, idx) => {
    const half = Math.max(1, Math.floor(g.offset / 2));
    lines.push('// ---- 哨兵 ' + (idx + 1) + '：mtime floor = ' + g.offset + 'ms ----');
    lines.push('{');
    lines.push('  const dir = tmp();');
    lines.push("  const f = path.join(dir, 'lib', 'guard.mjs');");
    lines.push('  fs.writeFileSync(f, "export const a = 1;\\n".repeat(20));');
    lines.push('  const t0 = Date.now();');
    lines.push('  const st = new Date(t0 - ' + half + ');   // 落在容差窗口内（' + g.offset + 'ms），应被接受');
    lines.push('  fs.utimesSync(f, st, st);');
    lines.push('  let res = null;');
    lines.push('  let err = null;');
    lines.push('  try {');
    // 不写循环 + break（生成器里最容易出 Illegal break），直接按优先级展开成 if / else if
    entryCandidates.forEach((name, i) => {
      const kw = i === 0 ? '    if' : '    else if';
      const call = name === 'judgeOutcome'
        ? 'mod.' + name + '({ srcText: "交付 lib/guard.mjs", sinceMs: t0, cwd: dir })'
        : 'mod.' + name + '(dir, t0, {})';
      lines.push(kw + ' (typeof mod.' + name + ' === "function") { res = ' + call + '; }');
    });
    lines.push('  } catch (e) { err = e; }');
    lines.push('  if (err) {');
    lines.push('    ok("mtime floor ' + g.offset + 'ms：能被调用", false, String(err && err.message || err));');
    lines.push('  } else if (res === null) {');
    lines.push('    // 认不出入口就**不判**：跳过而不是算通过，避免哨兵自己变成假绿');
    lines.push('    console.log("  · 跳过（没有 ' + entryCandidates.join('/') + ' 入口）");');
    lines.push('  } else {');
    lines.push('    const n = landedOf(res);');
    lines.push('    ok(');
    lines.push('      "mtime floor ' + g.offset + 'ms：刚写完（-' + half + 'ms）的文件不能被判成不存在",');
    lines.push('      n > 0,');
    lines.push('      n === 0 ? "landed=0 —— 容差丢了，比 sinceMs 早 ' + half + 'ms 的文件被漏掉" : "landed=" + n');
    lines.push('    );');
    lines.push('  }');
    lines.push('}');
    lines.push('');
    // 反向哨兵：比窗口早得多（offset+5000ms）的文件必须被**排除**。
    // 这一侧挡的是另一种退化 —— 干脆不看 sinceMs、把所有文件都算成「刚写的」。
    lines.push('// ---- 哨兵 ' + (idx + 1) + 'b：同一个 floor 的反向约束（窗口外的文件必须被排除）----');
    lines.push('{');
    lines.push('  const dir = tmp();');
    lines.push("  const f = path.join(dir, 'lib', 'old.mjs');");
    lines.push('  fs.writeFileSync(f, "export const b = 2;\\n".repeat(20));');
    lines.push('  const t0 = Date.now();');
    lines.push('  const far = new Date(t0 - ' + (g.offset + 5000) + ');   // 明确在窗口外');
    lines.push('  fs.utimesSync(f, far, far);');
    lines.push('  let res2 = null;');
    lines.push('  let err2 = null;');
    lines.push('  try {');
    entryCandidates.forEach((name, i) => {
      const kw = i === 0 ? '    if' : '    else if';
      const call = name === 'judgeOutcome'
        ? 'mod.' + name + '({ srcText: "交付 lib/old.mjs", sinceMs: t0, cwd: dir })'
        : 'mod.' + name + '(dir, t0, {})';
      lines.push(kw + ' (typeof mod.' + name + ' === "function") { res2 = ' + call + '; }');
    });
    lines.push('  } catch (e) { err2 = e; }');
    lines.push('  if (err2) {');
    lines.push('    ok("mtime floor 反向：能被调用", false, String(err2 && err2.message || err2));');
    lines.push('  } else if (res2 === null) {');
    lines.push('    console.log("  · 跳过（反向哨兵：没有入口）");');
    lines.push('  } else {');
    lines.push('    const n2 = landedOf(res2);');
    lines.push('    ok(');
    lines.push('      "mtime floor ' + g.offset + 'ms：早 ' + (g.offset + 5000) + 'ms 的文件必须被排除（不能把 sinceMs 当摆设）",');
    lines.push('      n2 === 0,');
    lines.push('      n2 > 0 ? "landed=" + n2 + " —— 窗口外的文件也被算进来了" : "landed=0"');
    lines.push('    );');
    lines.push('  }');
    lines.push('}');
    lines.push('');
  });

  lines.push('console.log(pass + " 通过 / " + fail + " 失败");');
  lines.push('if (fail > 0) process.exit(1);');
  return lines.join(NL) + NL;
}

// 体检：这条哨兵会不会误伤（比如单元导出的不是判据函数）
export function describeGuards(guards) {
  if (!guards || !guards.length) return '';
  return guards.map((g) => '哨兵：' + g.kind + '（' + g.offset + 'ms 容差）').join('；');
}

export const GUARD_KINDS = ['mtime-floor'];
export { KIND };
