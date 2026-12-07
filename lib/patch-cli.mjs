// lib/patch-cli.mjs —— atwo patch：让子会话在影子副本里真写代码，产出 patch 而不是「改好了」。
// 为什么单开动词而不塞进 fanout：fanout 的语义是「我只读、出结论」，patch 的语义是「它可以动手」。
// 混在一个动词里，谁都记不住默认值到底是只读还是可写 —— 11-16 那次 vm/judge.mjs 被覆写就是这个模糊的结果。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { runPatch, formatPatchResult, MAX_WRITE_PARTS, PATCH_CONTRACT } from './writeback.mjs';
import { takeOpt } from './fanout-cli.mjs';
import { mergePatchFiles, renderMerge } from './merge.mjs';
import { planTaskSplit, summarizeSplit } from './task-split.mjs';

export function makePatchVerb(ctx) {
  const { EXIT, RESULT, HERE, die } = ctx;
  return async function cmdPatch(args) {
    let a = args.slice();
    const oParts = takeOpt(a, '--parts'); a = oParts.rest;
    const oTimeout = takeOpt(a, '--timeout'); a = oTimeout.rest;
    const oTest = takeOpt(a, '--test'); a = oTest.rest;
    const oModel = takeOpt(a, '--model'); a = oModel.rest;
    const oTurns = takeOpt(a, '--max-turns'); a = oTurns.rest;
    const oLane = takeOpt(a, '--lane'); a = oLane.rest;
    const oRequireTest = takeOpt(a, '--require-test'); a = oRequireTest.rest;
    const oRequireRedBefore = takeOpt(a, '--require-red-before'); a = oRequireRedBefore.rest;
    let dry = false;
    let apply = false;
    let review = false;
    // --commit：父审过 + 闸门绿，才把补丁改的那几个文件 add 进来提交。
    // 为什么不做成默认：自动提交等于把「谁来签字」这件事交给一条 bash 链。
    let commit = false;
    let merge = false;
    let splitMode = false;
    a = a.filter((x) => {
      if (x === '--dry-run') { dry = true; return false; }
      if (x === '--apply') { apply = true; return false; }
      if (x === '--review') { review = true; return false; }
      if (x === '--commit') { commit = true; apply = true; return false; } // --commit 隐含 --apply：不合入就没什么可提交的
      if (x === '--merge') { merge = true; return false; }
      if (x === '--split') { splitMode = true; return false; }
      if (x === '--follow') { return false; } // 目前始终打印逐路进度，留着这个开关只为不打脸
      return true;
    });
    const task = a.join(' ').trim();
    if (!task) {
      return die([
        '用法：atwo patch "要改什么" [--test "node test/x.test.mjs"] [--require-test] [--require-red-before] [--parts 1-3] [--dry-run] [--apply] [--merge] [--review]',
        '',
        '  --merge：几路都产出补丁时，先判能不能合（同文件撞车就停），合出来的那份再交给 --apply。',
        '  --review：补丁生成后先派另一条通道审 diff，PASS 才合；REVISE 重做一轮；没票不合。',
        '  --commit：再往前一步 —— 父审 PASS 且收尾闸门绿，才 git add 补丁改的那几个文件并提交。',,
        '',
        '  它在一份 git worktree 副本里改，改完自己 node --check 与跑测试，',
        '  过了才出 patch（主仓库零改动），不过整份丢。',
        '  合：git apply .atw/patches/<时间>.patch',
      ].join('\n'), EXIT.usage);
    }

    const parts = Math.max(1, Math.min(MAX_WRITE_PARTS, Math.floor(Number(oParts.val) || 1)));
    const testCmd = oTest.val ? String(oTest.val) : null;
    const lane = oLane.val ? String(oLane.val) : 'codebuddy';

    // takeOpt 对「不带值的开关」给的是 ''，只有开关完全没出现才是 null —— 按真值判会让裸写失效。
    if (oRequireTest.val !== null && !testCmd) {
      return die('--require-test：这次要求必须验收，但你没给 --test "命令"。要么补上命令，要么去掉这个开关。', EXIT.usage);
    }
    // 先红后绿：一条改动前就绿的测试，测不到这次要改的东西；
    // 强制自带测试之后会出现假测试（assert.ok(true)），先红后绿是唯一能机械判它真假的办法。
    if (oRequireRedBefore.val !== null && !testCmd) {
      return die('--require-red-before：要先红后绿，但你没给 --test "命令"。没有命令就没有绿，也谈不上先红。', EXIT.usage);
    }

    const split = planTaskSplit(task);
    if (split.split) {
      console.error('[patch] ' + summarizeSplit(split));
      console.error('[patch] 单文件成功率远高于多文件：一个任务塞 2 个文件必超 24 回合，建议拆成 ' + split.parts.length + ' 次派。');
      console.error('[patch] 加 --split 就真拆开串行跑（每个文件一次）。');
    }
    if (splitMode && !split.split) {
      console.error('[patch] --split 无效：' + split.why);
    }

    if (dry) {
      console.log([
        `将派 ${parts} 路写入 · 通道 ${lane} · 验收 ${testCmd || '（只做 node --check）'}`,
        `工作目录：一份临时 git worktree（主仓库 ${HERE} 不动）`,
        `任务：${task.slice(0, 200)}`,
        '（dry-run：没有建副本、没有派活、没有写盘）',
      ].join('\n'));
      if (split.split) console.log('建议：' + summarizeSplit(split) + '（--split 真拆）');
      RESULT.data = { contract: PATCH_CONTRACT, dryRun: true, parts, lane, testCmd };
      return EXIT.ok;
    }

    const { LANE_DEFS } = await import('./lanes.mjs').catch(() => ({ LANE_DEFS: null }));
    const def = LANE_DEFS && LANE_DEFS[lane];
    if (!def || !Array.isArray(def.roles) || !def.roles.includes('writer')) {
      return die(`不派活：${lane} 不能当写手（能写的：codebuddy / codex / ollama）。这次没有建副本，也没有写盘。`, EXIT.usage);
    }

    let ask;
    try {
      if (lane === 'codebuddy') ({ askCodeBuddy: ask } = await import('../agents/codebuddy.mjs'));
      else if (lane === 'codex') ({ askCodex: ask } = await import('../agents/codex.mjs'));
      else ({ askOllama: ask } = await import('../agents/ollama.mjs'));
    } catch (err) {
      return die(`通道 ${lane} 加载失败：${err && err.message}`, EXIT.channel);
    }
    if (typeof ask !== 'function') return die(`通道 ${lane} 没有可用的 ask`, EXIT.channel);

    const t0 = Date.now();
    // 注入点（离线驱动命令行后半段：合并 / 打补丁 / 收尾）——
    // 派活本身要花真配额，而「合并判得对不对」不该依赖今天还有没有钱。
    // 生产路径下 ctx.runPatch 不存在，用的就是真的 runPatch。
    const runPatchImpl = typeof ctx.runPatch === 'function' ? ctx.runPatch : runPatch;
    const runOnce = (taskText, nParts) => runPatchImpl({
      cwd: HERE,
      task: taskText,
      parts: nParts,
      testCmd,
      // 先红后绿：一条改动前就绿的测试，测不到这次要改的东西；
      // 强制自带测试之后会出现假测试（assert.ok(true)），先红后绿是唯一能机械判它真假的办法。
      // 判据必须是 !== null：takeOpt 对裸开关给的是 ''，!!'' 是 false，按真值判会让裸写静默失效。
      requireRedBefore: oRequireRedBefore.val !== null,
      review,
      ask,
      // lane 必须传下去：授权守卫按通道判「能不能写、是不是不花钱的通道」。
      // 不传的话守卫会一律按 codebuddy 判，--lane ollama 就等于没写。
      lane,
      model: oModel.val ? String(oModel.val) : null,
      maxTurns: Number(oTurns.val) || 24,
      timeoutMs: Math.max(60000, Number(oTimeout.val) || 600000),
      onProgress: (ev) => {
        if (ev.phase === 'worktree') console.log(`· 第 ${ev.index} 路副本就绪（叠了 ${ev.overlay && ev.overlay.copied || 0} 个未提交改动）`);
      },
    });

    const results = [];
    try {
      if (splitMode && split.split) {
        for (let i = 0; i < split.parts.length; i++) {
          console.log(`· 拆开第 ${i + 1}/${split.parts.length} 次派活（单文件）`);
          results.push(await runOnce(split.parts[i], 1));
        }
      } else {
        results.push(await runOnce(task, parts));
      }
    } catch (err) {
      return die(`✗ 没成：${err && err.message}`, EXIT.channel);
    }

    // 合并层（2026-12-03 刀二）：几路各自产补丁，这里先判「能不能合」。
    // 为什么放在 apply 之前：不合就先打的话，五份里合上三份、两份冲突，工作区就停在一个谁也没定义过的中间态。
    let mergeResult = null;
    // 撞车也是一种「跑成了但结论是红」：补丁出来了，但没合成一份可交付的成果
    let conflictExit = false;
    let applyResult = null;
    const applyResults = [];
    for (const r of results) {
      let applyEnabled = apply;
      if (merge && Array.isArray(r.patchPaths) && r.patchPaths.length > 0) {
        const mr = mergePatchFiles(r.patchPaths.map((p, i) => ({ id: 'part-' + (i + 1), path: p })), {
          cwd: HERE, write: true, check: true,
        });
        mergeResult = mr.plan ? {
          ok: mr.ok,
          written: mr.written,
          check: mr.check,
          files: mr.plan.files.map((x) => ({ path: x.path, ids: x.ids, mergeable: x.mergeable, note: x.note || null })),
          conflicts: mr.plan.conflicts,
          skipped: mr.plan.skipped,
        } : { ok: false, error: mr.error || '合并失败', written: null, check: null };
        console.log('');
        if (mr.plan) {
          console.log(renderMerge(mr.plan));
          if (mr.written) console.log('合并后的补丁：' + mr.written);
          if (mr.check) console.log(mr.check.ok ? '✓ git apply --check 通过' : '✗ git apply --check 没过：' + mr.check.why);
        } else {
          console.log('✗ 合并没做成：' + (mr.error || '未知原因'));
        }
        if (!mr.ok) {
          // 撞车不是「跑完了」：exit 4，让脚本/agent 能判出来「有东西没合」
          conflictExit = true;
          console.log('这次不合：撞车的文件先交人来挑（要自动合行号不重叠的两片，用 atwo merge --disjoint）');
          if (applyEnabled) console.log('所以 --apply 也没执行 —— 主仓库工作区未改动');
          applyEnabled = false;
        } else if (mr.written) {
          // 合成了就只打这一份，不再逐份打（逐份打等于不信合并结论）
          r.patchPaths = [mr.written];
          r.mergedFrom = mr.plan.parts;
        }
      }

      let thisApply = null;
        // --review：合之前先派另一条通道读 diff。PASS 才放行，没票不放。
        // 为什么审 diff 而不是审文件：diff 自带「文件:行号」，且不会因为内联截断而误判。
        if (review && applyEnabled) {
          const diffText = r.patchPaths
            .map((p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } })
            .join(String.fromCharCode(10, 10));
          let rAsk = null;
          try {
            const { resolveAsk } = await import('./lanes.mjs');
            rAsk = typeof resolveAsk === 'function' ? resolveAsk('codebuddy') : null;
          } catch { rAsk = null; }
          const { reviewDiff } = await import('./patch-review.mjs');
          const rvd = await reviewDiff({ ask: rAsk, task: String(typeof task === 'string' ? task : ''), diffText });
          if (rvd.verdict === 'pass') {
            console.log('审阅：PASS（' + rvd.ms + 'ms）' + (rvd.doubt ? ' · 存疑：' + rvd.doubt : ''));
          } else if (rvd.verdict === 'revise') {
            console.log('审阅：REVISE @ ' + rvd.at.file + ':' + rvd.at.line + ' —— ' + (rvd.reason || '') + '（' + rvd.ms + 'ms）');
            console.log('所以 --apply 不执行 —— 先让写手按这条重做一轮');
            applyEnabled = false;
          } else {
            console.log('审阅：没票（' + rvd.reason + '）—— 没人读过的补丁不进主仓库');
            applyEnabled = false;
          }
        }
      if (applyEnabled && Array.isArray(r.patchPaths) && r.patchPaths.length > 0) {
        const failed = [];

        for (const p of r.patchPaths) {
          const chk = spawnSync('git', ['apply', '--check', p], { cwd: HERE, encoding: 'utf8' });
          if (chk.status !== 0) failed.push(p);
        }
        if (failed.length > 0) {
          console.log('✗ 有冲突，一个都没合（主仓库工作区未改动）：');
          for (const p of failed) console.log(`  · ${p}`);
          thisApply = { ok: false, failed };
        } else {
          const applied = [];
          for (const p of r.patchPaths) {
            const ap = spawnSync('git', ['apply', p], { cwd: HERE, encoding: 'utf8' });
            if (ap.status !== 0) { failed.push(p); continue; }
            applied.push(p);
          }
          if (failed.length > 0) {
            console.log(`✗ 合入中途失败：${failed.length} 份没合上（已合 ${applied.length} 份，都在工作区未提交）：`);
            for (const p of failed) console.log(`  · ${p}`);
            thisApply = { ok: false, failed };
          } else {
            console.log('✓ 已合入工作区（未提交）');
            for (const p of applied) console.log(`  · ${p}`);
            thisApply = { ok: true, applied };
          }
        }
      }
      r.apply = thisApply;
      if (thisApply) { applyResults.push(thisApply); applyResult = thisApply; }
    }
    for (const r of results) console.log(formatPatchResult(r));
    // 收尾闸门只在「HERE 真是这个仓库」时才跑：测试夹具的 HERE 是临时仓库，
    // 里面没有 atwo.mjs，spawn 出去会吐一屏 MODULE_NOT_FOUND（不致命但会污染测试输出）。
    // --commit 第一步：先把补丁改的文件 add 进来（在跑闸门之前）。
    // 为什么必须在闸门前：untracked-src 只看「有没有被 git 跟踪」，新文件不 add 就永远红，
    // 而红了又提交不了 —— 鸡生蛋。add 之后它变成 staged，closure 那一步就过了。
    const commitFiles = [];
    if (commit && applyResults.some((x) => x.ok)) {
      const seen = new Set();
      for (const r2 of results) {
        for (const pth of (r2.patchPaths || [])) {
          let txt = '';
          try { txt = fs.readFileSync(pth, 'utf8'); } catch { continue; }
          for (const line of txt.split(/\r?\n/)) {
            const m = line.match(/^\+\+\+ b\/(.+)$/);
            if (m && !seen.has(m[1].trim())) { seen.add(m[1].trim()); commitFiles.push(m[1].trim()); }
          }
        }
      }
      if (commitFiles.length) {
        const ad = spawnSync('git', ['add', ...commitFiles], { cwd: HERE, encoding: 'utf8' });
        if (ad.status !== 0) console.log('收尾：git add 失败 —— ' + String(ad.stderr || '').slice(0, 200));
        else console.log('收尾：已 add ' + commitFiles.length + ' 个文件（跑闸门之前，让 closure 看得见）');
      }
    }
    const hasAtwo = fs.existsSync(path.join(HERE, 'atwo.mjs'));
    const merged = applyResults.some((x) => x.ok);
    if (merged && hasAtwo) {
      let gateGreen = false;
      try {
        const g0 = Date.now();
        const g = spawnSync('node', ['atwo.mjs', 'gate', '--quick'], {
          cwd: HERE, stdio: 'inherit', timeout: 60000,
        });
        const used = Date.now() - g0;
        if (g.error || g.status === null) {
          console.log('收尾：闸门没跑起来（不影响这次合并）');
        } else if (g.status === 0) {
          gateGreen = true;
          console.log('收尾：mg gate --quick 绿 · ' + used + 'ms');
        } else {
          console.log('收尾：合进来了，但闸门红了 —— 看上面那行，所以没提交');
        }
      } catch (e) {
        console.log('收尾：闸门抛了 —— ' + String(e && e.message ? e.message : e).slice(0, 160));
      }
      if (commit) {
        if (!gateGreen) {
          console.log('收尾：--commit 等闸门绿，这次没绿，没提交');
        } else if (commitFiles.length === 0) {
          console.log('收尾：--commit 没找到补丁改的文件，没提交');
        } else {
          const msg = 'patch: ' + String(task == null ? '' : task).split('\n')[0].slice(0, 68);
          const cm = spawnSync('git', ['commit', '-m', msg + '\n\n(由 atwo patch --review --commit 自动提交)'], { cwd: HERE, encoding: 'utf8' });
          if (cm.status === 0) {
            const head = spawnSync('git', ['log', '--oneline', '-1'], { cwd: HERE, encoding: 'utf8' });
            console.log('✓ 已提交：' + String(head.stdout || '').trim() + '（改 ' + commitFiles.length + ' 个文件）');
          } else {
            console.log('收尾：git commit 没成 —— ' + String(cm.stdout || cm.stderr || '').slice(0, 300));
          }
        }
      }
    }

    RESULT.data = {
      contract: PATCH_CONTRACT,
      ok: results.every((x) => x.ok),
      allOk: results.every((x) => x.allOk),
      parts: results.flatMap((x) => (x.parts || []).map((p) => ({
        index: p.index, ok: p.ok, reason: p.reason, changed: (p.changed || []).map((f) => f.path),
        tests: p.tests ? { cmd: p.tests.cmd, code: p.tests.code, ok: p.tests.ok } : null,
        patchPath: p.patchPath, elapsedMs: p.elapsedMs,
      }))),
      patchPaths: results.flatMap((x) => x.patchPaths || []),
      merge: mergeResult,
      apply: results.length === 1 ? applyResult : applyResults,
      elapsedMs: Date.now() - t0,
    };
    // 4 = 跑成了但结论是红（子会话改了但没过验收 / 补丁撞车没合成）——与 gate 同一个约定，
    // 别让人以为环境坏了。撞车必须 exit 4：否则脚本只看退出码会当成「合好了」。
    return results.every((x) => x.ok) && !conflictExit ? EXIT.ok : EXIT.accept;
  };
}