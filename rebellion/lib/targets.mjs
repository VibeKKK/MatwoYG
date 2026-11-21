import fs from 'node:fs';
import path from 'node:path';

// 靶子探测：只读，只回答「够不够得着」。
//
// 这里刻意不 import atwo / owta 的任何源码。
// 理由不是洁癖：能读到源码就能读到私有约定，那样抓到的东西全是我自己埋的坑，
// 而一个真陌生人看到的是 README、CLI help、和盘上已发布的产物。
// 它必须站在陌生人的位置上，否则它只是在替我自证。
export function probeTargets(repoRoot) {
  const owta = path.join(repoRoot, 'owta');
  const atwo = repoRoot;
  return {
    owta: {
      root: owta,
      cli: path.join(owta, 'owta.mjs'),
      reachable: fs.existsSync(path.join(owta, 'owta.mjs')),
    },
    atwo: {
      root: atwo,
      cli: path.join(atwo, 'atwo.mjs'),
      reachable: fs.existsSync(path.join(atwo, 'atwo.mjs')),
    },
  };
}

export function formatTargets(t) {
  const out = [];
  for (const k of ['owta', 'atwo']) {
    const v = t[k];
    out.push('  ' + pad(k, 6) + (v.reachable ? '够得着' : '够不着') + '  ' + v.root);
  }
  return out.join('\n');
}

function pad(s, n) { return String(s).length >= n ? s : s + ' '.repeat(n - String(s).length); }