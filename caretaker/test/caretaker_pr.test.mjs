// caretaker pr / report 的纯函数判据：只测文档内容，不碰磁盘、不跑 graft。
import { formatPr, formatReport } from '../caretaker.mjs';

let pass = 0;
let fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('  ✓ ' + name); return; }
  fail += 1;
  console.log('  ✗ ' + name + (detail ? '　' + detail : ''));
};

const repo = { id: 'demo', label: '演示仓', path: 'D:/demo', pin: 'v1.0.0' };
const plan = { total: 3, byFamily: { docs: 3 }, generatedAt: '2026-01-01T00:00:00.000Z' };
const fixes = [
  { file: 'docs/README.md', line: 7, from: './x/inner.mjs', to: './inner.mjs', resolved: 'docs/x/inner.mjs' },
  { file: 'docs/README.md', line: 9, from: './ghost.mjs', to: './inner.mjs', resolved: 'docs/inner.mjs' },
  { file: 'docs/README.md', line: 11, from: './two.mjs', to: null, skipped: '有 2 个候选，交给人取舍' },
];

console.log('[pr] 文档结构与内容');
const doc = formatPr(repo, plan, fixes);

ok('标题带仓库名', doc.includes('演示仓'));
ok('写出 pin 与路径', doc.includes('v1.0.0') && doc.includes('D:/demo'));
ok('候选总数与家族都在', doc.includes('候选总数：3') && doc.includes('docs 3'));
ok('有「为什么值得改」一节', doc.includes('## 为什么值得改'));
ok('改动段落只数可解条目', doc.includes('## 改动（2 处）'), doc.split('\n').find((l) => l.startsWith('## 改动')));
ok('每处改动带 file:line 小标题', doc.includes('### `docs/README.md:7`') && doc.includes('### `docs/README.md:9`'));
ok('每处改动写了 from → to', doc.includes('`./x/inner.mjs` → `./inner.mjs`'));
ok('坏掉的条目不会以改动的形式出现', !doc.includes('### `docs/README.md:11`'));
ok('跳过的条目进「未改」一段', doc.includes('## 未改（1 处，交给人）') && doc.includes('有 2 个候选，交给人取舍'));
ok('带可执行的验证命令', doc.includes('caretaker.mjs plan --repo demo') && doc.includes('caretaker.mjs fix  --repo demo'));
ok('影响面取不到时如实写，不编造', doc.includes('graft impact') && doc.includes('取不到'), doc.slice(doc.indexOf('影响面'), doc.indexOf('影响面') + 60));

console.log('[pr] 没有可解条目时不写空 PR 段落');
const onlySkipped = formatPr(repo, plan, [fixes[2]]);
ok('改动段显示 0 处', onlySkipped.includes('## 改动（0 处）'));
ok('依然列出未改', onlySkipped.includes('## 未改（1 处，交给人）'));

console.log('[report] 日报字段');
const rows = [
  { repo: 'demo', label: '演示仓', scanned: true, generatedAt: '2026-01-01T00:00:00.000Z', total: 3, byFamily: { docs: 3 }, doable: 2, skipped: [{ file: 'docs/README.md', line: 11, spec: './two.mjs', why: '两个候选' }] },
  { repo: 'noscan', label: '未扫仓', scanned: false },
];
const rep = formatReport(rows, 4, new Date('2026-02-03T05:06:07.000Z'));
ok('日期取传入时间', rep.includes('# caretaker 日报 2026-02-03'));
ok('仓库数与已扫数', rep.includes('仓库数：2（已扫 1）'));
ok('候选合计与机械可解合计', rep.includes('候选合计：3　机械可解：2'));
ok('PR 份数', rep.includes('已写 PR 草稿：4 份'));
ok('未扫仓库标注出来', rep.includes('## noscan　（未扫描）'));
ok('跳过原因进日报', rep.includes('跳过 `docs/README.md:11`') && rep.includes('两个候选'));
ok('日报里不出现 undefined', !rep.includes('undefined'), rep.split('\n').find((l) => l.includes('undefined')));

console.log('');
console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail === 0 ? 0 : 1);
