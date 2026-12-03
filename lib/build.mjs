// lib/build.mjs —— 刀三：一条命令从「目标」走到「可交付的补丁 + 能重放的证据」。
//
// 为什么要有它：前面几刀各自能干活，但都要人串：
//   patch 出补丁 → 人自己看撞不撞车 → 人自己敲 merge → 人自己 apply → 人自己跑 gate → 人自己记一笔。
// 串五次就漏三次，而且漏掉的那几次不会被任何人发现（产物看着都「成功了」）。
//
// 边界（写死，别指望它做更多）：
// 1) 它不挑「哪一份更好」—— 冲突就停，交人来挑。挑是判断题，机械拼装解决不了。
// 2) 它不假装验证过没验的东西：gate 那一步失败/跳过，state 里就是 fail/skipped，不写成 ok。
// 3) 每一阶段先落盘再进下一阶段：挂了也能 --resume，不用重花钱派一次活。
import fs from 'node:fs';
import path from 'node:path';

export const BUILD_CONTRACT = 'atwo-build/1';
export const BUILD_DIR_REL = '.atw/builds';

export const STAGES = ['patch', 'merge', 'apply', 'gate'];

const pad = (n) => String(n).padStart(2, '0');
export function stampNow(d) {
  const t = d || new Date();
  return t.getFullYear() + pad(t.getMonth() + 1) + pad(t.getDate()) + '-' + pad(t.getHours()) + pad(t.getMinutes()) + pad(t.getSeconds());
}

// 哪些阶段要跑：不给 --apply 就没有 apply；--no-merge 就没有 merge；--no-gate 就没有 gate。
export function planOf(opts) {
  const o = opts || {};
  const stages = ['patch'];
  if (o.merge !== false) stages.push('merge');
  if (o.apply === true) stages.push('apply');
  if (o.gate !== false) stages.push('gate');
  return stages;
}

export function newState(opts) {
  const o = opts || {};
  const stamp = o.stamp || stampNow();
  return {
    contract: BUILD_CONTRACT,
    stamp,
    task: String(o.task || ''),
    opts: {
      parts: Number(o.parts) || 1,
      lane: String(o.lane || 'codebuddy'),
      testCmd: o.testCmd ? String(o.testCmd) : null,
      apply: o.apply === true,
      merge: o.merge !== false,
      gate: o.gate !== false,
      timeoutMs: Number(o.timeoutMs) || null,
    },
    plan: planOf(o),
    stages: planOf(o).map((name) => ({ name, status: 'pending', ms: null, data: null, why: null })),
    startedAt: new Date().toISOString(),
    endedAt: null,
  };
}

export function stageOf(state, name) {
  return (state.stages || []).find((s) => s.name === name) || null;
}

export function markStage(state, name, status, data, why) {
  const s = stageOf(state, name);
  if (!s) return state;
  s.status = status;
  s.data = data == null ? null : data;
  s.why = why == null ? null : String(why);
  return state;
}

export function buildDirOf(cwd, stamp) {
  return path.join(cwd, BUILD_DIR_REL, stamp);
}

// 第一个没过的阶段 —— resume 从它开始，之前的一律不重跑（重跑等于再花一次钱）。
export function resumePoint(state) {
  const stages = (state && state.stages) || [];
  for (const s of stages) {
    if (s.status !== 'ok' && s.status !== 'skipped') return s.name;
  }
  return null;
}

export function allOk(state) {
  return ((state && state.stages) || []).every((s) => s.status === 'ok' || s.status === 'skipped');
}

// 重放命令：人要能照着一行一行重跑，不依赖我当时的进程。
export function replayCmds(state) {
  const o = (state && state.opts) || {};
  const out = [];
  const parts = o.parts ? ' --parts ' + o.parts : '';
  const lane = o.lane ? ' --lane ' + o.lane : '';
  const test = o.testCmd ? ' --test "' + o.testCmd + '"' : '';
  out.push('atwo patch "' + String((state && state.task) || '').replace(/"/g, '\\"') + '"' + parts + lane + test);
  const p = ((stageOf(state, 'patch') || {}).data || {}).patchPaths || [];
  if (p.length > 1) out.push('atwo merge ' + p.map((x) => '"' + x + '"').join(' ') + ' --write --check');
  if (o.apply) {
    const merged = ((stageOf(state, 'merge') || {}).data || {}).written;
    if (merged) out.push('git apply ' + merged);
  }
  // build 的 gate 阶段一律跑 --no-tests（全量测试在 gate --no-tests 之外，别在重放里换一种跑法）
  out.push('atwo gate --no-tests');
  return out;
}

export function renderBuild(state) {
  const L = [];
  const s = state || {};
  L.push('构建 ' + s.stamp + ' · ' + (s.task || '').slice(0, 80));
  L.push('  路数 ' + s.opts.parts + ' · 通道 ' + s.opts.lane + (s.opts.testCmd ? ' · 验收 ' + s.opts.testCmd : ' · 验收（只做 node --check）'));
  for (const st of s.stages || []) {
    const head = '  ' + (st.status === 'ok' ? '✓' : st.status === 'pending' ? '·' : st.status === 'skipped' ? '–' : '✗') + ' ' + st.name;
    const tail = st.ms != null ? '  ' + st.ms + 'ms' : '';
    L.push(head + tail + (st.why ? '  ' + st.why : ''));
    const d = st.data || {};
    if (st.name === 'patch' && d.patchPaths) L.push('    补丁 ' + d.patchPaths.length + ' 份');
    if (st.name === 'merge' && d.written) L.push('    合成 ' + d.written + (d.check ? (d.check.ok ? ' · git apply --check 通过' : ' · check 没过：' + d.check.why) : ''));
    if (st.name === 'merge' && d.conflicts && d.conflicts.length) {
      for (const c of d.conflicts) L.push('    撞车 ' + c.path + ' —— ' + c.why);
    }
    if (st.name === 'gate' && d.summary) L.push('    闸门 ' + d.summary);
  }
  L.push('');
  if (allOk(s)) {
    L.push('交付：可用。补丁与重放命令在 ' + (s.dir || BUILD_DIR_REL + '/' + s.stamp) + ' 里。');
  } else {
    L.push('未交付：停在「' + (resumePoint(s) || '?') + '」，修完可以 atwo build --resume ' + (s.dir || BUILD_DIR_REL + '/' + s.stamp));
  }
  return L.join('\n');
}

export function renderBuildMd(state) {
  const F = '@@F@@';
  const B = '@@B@@';
  const L = [];
  L.push('# 构建 ' + state.stamp);
  L.push('');
  L.push('- 任务：' + state.task);
  L.push('- 路数：' + state.opts.parts + ' · 通道：' + state.opts.lane);
  L.push('- 验收命令：' + (state.opts.testCmd || '（没给，只做 node --check）'));
  L.push('- 结论：' + (allOk(state) ? '可用' : '未交付（停在 ' + (resumePoint(state) || '?') + '）'));
  L.push('');
  L.push('## 阶段');
  L.push('');
  for (const st of state.stages) {
    L.push('- **' + st.name + '** · ' + st.status + (st.ms != null ? ' · ' + st.ms + 'ms' : '') + (st.why ? ' · ' + st.why : ''));
    if (st.name === 'patch') {
      for (const p of ((st.data || {}).patchPaths || [])) L.push('  - 补丁：' + B + p + B);
      const rw = (st.data || {}).rework;
      if (rw) L.push('  - 重做：' + rw.rounds + ' 轮 · 首轮过 ' + rw.firstPass + '/' + rw.total + ' → 末轮过 ' + rw.finalPass + '/' + rw.total + (rw.recovered && rw.recovered.length ? ' · 救回 ' + rw.recovered.join(',') : ''));
    }
    if (st.name === 'merge') {
      const d = st.data || {};
      if (d.written) L.push('  - 合成后：' + B + d.written + B);
      for (const f of (d.files || [])) L.push('  - ' + (f.mergeable ? '可合' : '卡住') + ' ' + f.path + (f.note ? ' · ' + f.note : ''));
      for (const c of (d.conflicts || [])) L.push('  - 撞车 ' + c.path + ' —— ' + c.why);
    }
    if (st.name === 'gate' && (st.data || {}).summary) L.push('  - ' + st.data.summary);
  }
  L.push('');
  L.push('## 重放');
  L.push('');
  L.push(F + 'bash');
  for (const c of replayCmds(state)) L.push(c);
  L.push(F);
  L.push('');
  L.push('## 没做到的部分');
  L.push('');
  L.push('- 不挑「哪一份更好」：冲突只报不停，选谁交人。');
  L.push('- 只跑 gate（默认 --no-tests）：这里没有独立的端到端验收，别把「闸门绿」当成「功能对」。');
  L.push('');
  return L.join('\n').split(F).join('```').split(B).join('`');
}

export function writeBuildFiles(cwd, state) {
  const dir = buildDirOf(cwd, state.stamp);
  fs.mkdirSync(dir, { recursive: true });
  state.dir = path.relative(cwd, dir).split(path.sep).join('/');
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'BUILD.md'), renderBuildMd(state));
  fs.writeFileSync(path.join(dir, 'replay.sh'), '#!/bin/sh\nset -e\n' + replayCmds(state).join('\n') + '\n');
  return dir;
}

export function readBuild(cwd, dirArg) {
  const dir = path.isAbsolute(dirArg) ? dirArg : path.resolve(cwd, dirArg);
  const p = path.join(dir, 'state.json');
  if (!fs.existsSync(p)) throw new Error('这里没有构建记录：' + path.relative(cwd, p).split(path.sep).join('/'));
  const state = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (!state || state.contract !== BUILD_CONTRACT) throw new Error('不是这种构建记录（契约 ' + (state && state.contract) + '）');
  state.dir = dirArg;
  return state;
}
