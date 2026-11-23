// assay/demo.mjs —— 拿真跑出来的产物验判据。不许用编的样本自证。
import fs from 'node:fs';
import { toClaim, assay, tally } from './index.mjs';

const NL = String.fromCharCode(10);
const dir = '.atw/fanout/20261122-181355';

const claims = [];
for (const f of ['child-1.md', 'child-2.md']) {
  const p = dir + '/' + f;
  if (!fs.existsSync(p)) continue;
  claims.push(toClaim({ id: f.replace('.md', ''), source: 'ollama', text: fs.readFileSync(p, 'utf8') }));
}

// 对照组：一个「有锚」的反证，与上面 8B 那条形成对照。
claims.push(toClaim({
  id: 'ctrl-good',
  source: 'ctrl',
  text: [
    'ANSWER: 幂等 = 同一请求重复执行后资源状态不变。判断方法：同一请求连发两次，比较响应体与资源版本号。',
    'EVIDENCE: lib/store.mjs:41 的 writeVital 每次写都递增 rev 字段，可以直接比对两次 rev。',
    'FALSIFY: 如果第二请求返回 200 但 rev 没变，就说明判断方法失效 —— 那种情况是写操作被去重缓存吞掉，不是真幂等（可查 lib/store.mjs:52 的缓存分支）。',
  ].join(NL),
}));

const results = claims.map((c) => assay(c));
for (const r of results) console.log(r.brief + NL);
console.log('总账：' + JSON.stringify(tally(results)));
