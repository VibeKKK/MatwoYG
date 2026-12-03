// lib/build-cli.mjs —— 刀三的单入口：atwo build。
//
// 它只做一件事：把已经能各自干活的几步串成一条命令，并且**每步先落盘再往下走**。
// 串的次序不能换：
//   patch（派活出补丁）→ merge（判撞不撞车）→ apply（真打）→ gate（整体体检）
// 为什么 merge 必须在 apply 之前：先打后判的话，撞车时工作区会停在一个谁也没定义过的中间态。
//
// 它不替人做的判断（写在这里，免得以后有人以为漏了）：
//   - 不挑「哪一份更好」：冲突就停。
//   - 不把「闸门绿」说成「功能对」：这里没跑端到端验收。
import { spawnSync } from 'node:child_process';
import { runPatch, formatPatchResult, MAX_WRITE_PARTS } from './writeback.mjs';
import { mergePatchFiles, renderMerge } from './merge.mjs';
import {
  BUILD_CONTRACT, newState, markStage, stageOf, allOk, resumePoint,
  writeBuildFiles, readBuild, renderBuild, replayCmds,
} from './build.mjs';

async function loadAsk(lane) {
  if (lane === 'codebuddy') return (await import('../agents/codebuddy.mjs')).askCodeBuddy;
  if (lane === 'codex') return (await import('../agents/codex.mjs')).askCodex;
  if (lane === 'qoder') return (await import('../agents/qoder.mjs').catch(() => ({}))).askQoder;
  return (await import('../agents/ollama.mjs')).askOllama;
}

export function makeBuildVerb(ctx) {
  const { EXIT, RESULT, HERE, die } = ctx;
  const runPatchImpl = typeof ctx.runPatch === 'function' ? ctx.runPatch : runPatch;

  const gateRun = (args) => {
    if (typeof ctx.runGate === 'function') return ctx.runGate(args);
    const g = spawnSync('node', ['atwo.mjs'].concat(args), { cwd: HERE, encoding: 'utf8', timeout: 300000 });
    return { status: g.status, stdout: String(g.stdout || ''), stderr: String(g.stderr || ''), error: g.error || null };
  };

  return async function cmdBuild(args) {
    let a = args.slice();
    const pick = (k) => {
      const i = a.indexOf(k);
      if (i < 0) return null;
      const v = a[i + 1];
      a.splice(i, v && !v.startsWith('--') ? 2 : 1);
      return v && !v.startsWith('--') ? v : null;
    };
    const oResume = pick('--resume');
    const oParts = pick('--parts');
    const oLane = pick('--lane');
    const oTest = pick('--test');
    const oModel = pick('--model');
    const oTurns = pick('--max-turns');
    let apply = false;
    let noMerge = false;
    let noGate = false;
    a = a.filter((x) => {
      if (x === '--apply') { apply = true; return false; }
      if (x === '--no-merge') { noMerge = true; return false; }
      if (x === '--no-gate') { noGate = true; return false; }
      if (x === '--dry-run') { return false; }
      return true;
    });
    const task = a.join(' ').trim();

    // ── resume：从记录里接着走，不重花一次钱 ──
    let state;
    if (oResume) {
      try { state = readBuild(HERE, oResume); }
      catch (e) { return die(String(e && e.message), EXIT.usage); }
      if (!resumePoint(state)) {
        console.log('这次构建每一阶段都过了，没有要接着做的：' + state.dir);
        RESULT.data = { contract: BUILD_CONTRACT, build: state };
        return EXIT.ok;
      }
      console.log('接着上次的构建：' + state.dir + ' · 停在「' + resumePoint(state) + '」');
    } else {
      if (!task) {
        return die([
          '用法：atwo build "要改什么" [--parts 1-3] [--lane codebuddy] [--test "命令"] [--apply] [--no-merge] [--no-gate]',
          '',
          '  一条命令串完：派活出补丁 → 判撞不撞车 → （--apply 才）真打 → 整体体检。',
          '  每阶段都落 .atw/builds/<时间>/state.json，挂了用 atwo build --resume <那个目录> 接着走。',
          '',
          '  它不挑「哪一份更好」：撞车就停，选谁交人。',
          '  它也不把「闸门绿」说成「功能对」：这里没跑端到端验收。',
        ].join('\n'), EXIT.usage);
      }
      const parts = Math.max(1, Math.min(MAX_WRITE_PARTS, Math.floor(Number(oParts) || 1)));
      state = newState({ task, parts, lane: oLane || 'codebuddy', testCmd: oTest, apply, merge: !noMerge, gate: !noGate });
    }

    const part = () => Math.max(1, Math.min(MAX_WRITE_PARTS, Math.floor(Number(state.opts.parts) || 1)));
    const lane = state.opts.lane || 'codebuddy';

    console.log('');
    console.log('构建 ' + state.stamp + ' · ' + state.opts.parts + ' 路 · 通道 ' + lane + ' · 阶段 ' + state.plan.join(' → '));

    // ── 阶段 1：patch ──
    if (stageOf(state, 'patch') && stageOf(state, 'patch').status !== 'ok') {
      // 通道得能写：写手白名单和 patch 那边一致。写错了在这里停，不要派出去再回来才发现。
      if (!['codebuddy', 'codex', 'qoder', 'ollama'].includes(lane)) {
        return die('不派活：' + lane + ' 不能当写手（能写的：codebuddy / codex / qoder / ollama）。这次没有建副本，也没有写盘。', EXIT.channel);
      }
      let ask;
      try { ask = await loadAsk(lane); }
      catch (e) { return die('通道 ' + lane + ' 加载失败：' + (e && e.message), EXIT.channel); }
      if (typeof ask !== 'function') return die('通道 ' + lane + ' 没有可用的 ask', EXIT.channel);
      const t0 = Date.now();
      let r;
      try {
        r = await runPatchImpl({
          cwd: HERE, task: state.task, parts: part(), testCmd: state.opts.testCmd, ask, lane,
          model: oModel || null,
          maxTurns: Number(oTurns) || 24,
          timeoutMs: 600000,
          onProgress: (ev) => {
            if (ev.phase === 'worktree') console.log('· 第 ' + ev.index + ' 路副本就绪');
          },
        });
      } catch (e) {
        markStage(state, 'patch', 'fail', null, '派活失败：' + (e && e.message));
        state.endedAt = new Date().toISOString();
        writeBuildFiles(HERE, state);
        console.log(renderBuild(state));
        RESULT.data = { contract: BUILD_CONTRACT, build: state };
        return EXIT.accept;
      }
      const patchPaths = Array.isArray(r.patchPaths) ? r.patchPaths : [];
      if (!r.ok || patchPaths.length === 0) {
        markStage(state, 'patch', 'fail', { patchPaths, text: formatPatchResult(r) }, (r.error || '没有产出任何补丁（子会话没改文件？）').slice(0, 200));
        state.endedAt = new Date().toISOString();
        writeBuildFiles(HERE, state);
        console.log(formatPatchResult(r));
        console.log(renderBuild(state));
        RESULT.data = { contract: BUILD_CONTRACT, build: state };
        return EXIT.accept;
      }
      markStage(state, 'patch', 'ok', { patchPaths, rework: r.rework || null, elapsedMs: r.elapsedMs }, null);
      stageOf(state, 'patch').ms = Date.now() - t0;
      state.endedAt = new Date().toISOString();
      writeBuildFiles(HERE, state);
    }

    // ── 阶段 2：merge ──
    if (stageOf(state, 'merge') && stageOf(state, 'merge').status !== 'ok') {
      const t0 = Date.now();
      const patchPaths = (stageOf(state, 'patch').data || {}).patchPaths || [];
      const mr = mergePatchFiles(patchPaths.map((p, i) => ({ id: 'part-' + (i + 1), path: p })), { cwd: HERE, write: true, check: true });
      const data = mr.plan ? {
        ok: mr.ok,
        written: mr.written,
        check: mr.check,
        files: mr.plan.files.map((x) => ({ path: x.path, ids: x.ids, mergeable: x.mergeable, note: x.note || null })),
        conflicts: mr.plan.conflicts,
      } : { ok: false, written: null, check: null, files: [], conflicts: [], error: mr.error || null };
      console.log('');
      if (mr.plan) console.log(renderMerge(mr.plan));
      if (data.written) console.log('合成后：' + data.written);
      if (data.check) console.log(data.check.ok ? '✓ git apply --check 通过' : '✗ git apply --check 没过：' + data.check.why);
      stageOf(state, 'merge').ms = Date.now() - t0;
      if (!mr.ok) {
        markStage(state, 'merge', 'fail', data, data.error || (data.conflicts && data.conflicts.length ? '撞车 ' + data.conflicts.length + ' 处' : '合不上'));
        if (data.check && !data.check.ok) markStage(state, 'merge', 'fail', data, '能合但打不上：' + data.check.why);
        state.endedAt = new Date().toISOString();
        writeBuildFiles(HERE, state);
        console.log('撞车就停：这份补丁先交人挑（要自动合行号不重叠的两片，用 atwo merge --disjoint）');
        console.log(renderBuild(state));
        RESULT.data = { contract: BUILD_CONTRACT, build: state };
        return EXIT.accept;
      }
      markStage(state, 'merge', 'ok', data, null);
      state.endedAt = new Date().toISOString();
      writeBuildFiles(HERE, state);
    }

    // ── 阶段 3：apply（只有 --apply 才有这一步）──
    if (stageOf(state, 'apply') && stageOf(state, 'apply').status !== 'ok') {
      const t0 = Date.now();
      const merged = (stageOf(state, 'merge').data || {}).written;
      if (!merged) {
        markStage(state, 'apply', 'skipped', null, '没有合成后的补丁可打');
      } else {
        const chk = spawnSync('git', ['apply', '--check', merged], { cwd: HERE, encoding: 'utf8' });
        if (chk.status !== 0) {
          markStage(state, 'apply', 'fail', { patch: merged }, 'check 没过：' + String(chk.stderr || '').trim().slice(0, 200));
        } else {
          const ap = spawnSync('git', ['apply', merged], { cwd: HERE, encoding: 'utf8' });
          if (ap.status !== 0) markStage(state, 'apply', 'fail', { patch: merged }, String(ap.stderr || '').trim().slice(0, 200));
          else markStage(state, 'apply', 'ok', { patch: merged }, null);
        }
        console.log(stageOf(state, 'apply').status === 'ok' ? '✓ 已合入工作区（未提交）：' + merged : '✗ 打不上：' + stageOf(state, 'apply').why);
      }
      stageOf(state, 'apply').ms = Date.now() - t0;
      state.endedAt = new Date().toISOString();
      writeBuildFiles(HERE, state);
      if (stageOf(state, 'apply').status === 'fail') {
        console.log(renderBuild(state));
        RESULT.data = { contract: BUILD_CONTRACT, build: state };
        return EXIT.accept;
      }
    }

    // ── 阶段 4：gate（整体体检；默认不带全量测试）──
    if (stageOf(state, 'gate') && stageOf(state, 'gate').status !== 'ok') {
      const t0 = Date.now();
      const g = gateRun(['gate', '--no-tests']);
      stageOf(state, 'gate').ms = Date.now() - t0;
      const tailLine = String(g.stdout || '').split('\n').filter((x) => x.includes('闸门')).pop() || '';
      if (g.error || g.status === null) {
        markStage(state, 'gate', 'fail', { status: null }, '闸门没跑起来：' + String(g.error && g.error.message));
      } else if (g.status === 0) {
        markStage(state, 'gate', 'ok', { status: 0, summary: tailLine.trim() }, null);
      } else {
        markStage(state, 'gate', 'fail', { status: g.status, summary: tailLine.trim() }, '闸门红了（exit ' + g.status + '）');
      }
      state.endedAt = new Date().toISOString();
      writeBuildFiles(HERE, state);
    }

    console.log('');
    console.log(renderBuild(state));
    if (allOk(state)) {
      console.log('重放：');
      for (const c of replayCmds(state)) console.log('  ' + c);
    }
    RESULT.data = { contract: BUILD_CONTRACT, build: state };
    return allOk(state) ? EXIT.ok : EXIT.accept;
  };
}
