// atwo truth 的 CLI 层：列表 / 立标（只许人）/ 真跑 / 验链 / 看链。
// 单独一个文件而不是塞进 atwo.mjs：那边已经 2300 行，而这一层只有搬运。
export function makeTruthVerb(ctx) {
  const { EXIT, HERE } = ctx;
  const T = ctx.truth;
  return function cmdTruth(args = [], RESULT = { data: {} }) {
    const jsonMode = !!ctx.jsonMode;
    const opt = (name) => {
      const i = args.indexOf(name);
      if (i < 0) return null;
      const v = args[i + 1];
      return v && !v.startsWith('--') ? v : null;
    };
    const rest = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a.startsWith('--')) { i++; continue; }
      rest.push(a);
    }
    const sub = String(rest[0] || 'list');
    const L = (x) => process.stdout.write(x + String.fromCharCode(10));

    if (sub === 'add') {
      const r = T.add(HERE, { key: opt('--key'), claim: opt('--claim'), check: opt('--check'), expect: opt('--expect'), by: opt('--by') || 'ai' });
      RESULT.data.truth = r;
      if (jsonMode) { L(JSON.stringify(r, null, 2)); return r.ok ? EXIT.ok : EXIT.usage; }
      if (!r.ok) { L('✗ 没有立成：' + r.reason); return EXIT.usage; }
      L('✓ 已立真值 #' + r.seq + '  ' + r.truth.key + '  「' + r.truth.claim + '」');
      L('  核法：' + r.truth.check + (r.truth.expect ? '   期望输出含：' + r.truth.expect : ''));
      L('  （这条是人立的。atwo truth run 会真去跑它，结果记成 external 来源）');
      return EXIT.ok;
    }

    if (sub === 'run') {
      const r = T.runAll(HERE, { only: opt('--key'), timeoutMs: opt('--timeout') ? Number(opt('--timeout')) : undefined });
      RESULT.data.truth = r;
      if (jsonMode) { L(JSON.stringify(r, null, 2)); return r.exit; }
      if (r.brokenChain) { L(r.brokenChain); return r.exit; }
      if (!r.results || !r.results.length) { L('没有可跑的真值：' + (r.reason || '')); return r.exit; }
      L(T.formatRun(r));
      return r.exit;
    }

    if (sub === 'verify') {
      const v = T.verifyChain(HERE);
      RESULT.data.truth = v;
      if (jsonMode) { L(JSON.stringify(v, null, 2)); return v.ok ? EXIT.ok : EXIT.accept; }
      L(v.ok ? '✓ 证词链完好：' + v.count + ' 条，head ' + String(v.head.sig).slice(0, 8) : '✗ 证词链在第 ' + v.brokenAt + ' 条断掉 —— ' + v.why);
      return v.ok ? EXIT.ok : EXIT.accept;
    }

    if (sub === 'chain') { L(T.formatChainOf(HERE)); return EXIT.ok; }

    const r = T.list(HERE);
    RESULT.data.truth = r;
    if (jsonMode) { L(JSON.stringify(r, null, 2)); return EXIT.ok; }
    L(T.formatTruthList(r.rows));
    const who = T.byWho(HERE);
    const ps = Object.entries(who).map(([k, v]) => k + ' ' + v);
    L('证词链来源：' + (ps.length ? ps.join(' · ') : '（空）'));
    return EXIT.ok;
  };
}
