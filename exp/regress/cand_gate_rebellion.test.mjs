// 判官：fc6478ea feat(gate) 叛逆之剑接进闸门
// 行为差（CLI 可观测）：闸门输出里多一步 rebellion，且 --require-rebellion 被参数表认下。
// 不赌退出码 —— 工作区里本来就有未提交文件，闸门红是正常的；只赌「这一步存在且说话了」。
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

let fail = 0;
const ok = (name, cond, extra) => {
  if (!cond) {
    fail++;
    console.log('  FAIL ' + name + (extra === undefined ? '' : '  ' + String(extra).slice(0, 300)));
  } else {
    console.log('  ok   ' + name);
  }
};

const run = (args) => spawnSync(process.execPath, [path.join(ROOT, 'atwo.mjs'), 'gate', ...args], {
  cwd: ROOT, encoding: 'utf8', timeout: 180000,
});
const outOf = (r) => String((r.stdout || '') + (r.stderr || ''));

// 1) 闸门输出里有 rebellion 这一步
const r1 = run(['--no-tests']);
const o1 = outOf(r1);
ok('闸门输出里出现 rebellion 这一步', /rebellion/.test(o1), o1.slice(-800));
ok('这一步带结论（没有未确认的洞 / 有几条是设计边界）', /(没有未确认的洞|未确认的洞|设计边界)/.test(o1), o1.slice(-800));

// 2) 严格开关被认下（而不是「不认识的参数」）
const r2 = run(['--no-tests', '--require-rebellion']);
const o2 = outOf(r2);
ok('--require-rebellion 是合法参数', !/不认识的参数/.test(o2), o2.slice(0, 400));
ok('加了严格开关仍然跑出 rebellion 这一步', /rebellion/.test(o2), o2.slice(-600));

// 3) 参数表里也登记了（防止「atwo.mjs 接了但 spec 没接」这类半接）
// 这个仓的参数表有两处：flags（对象）与 switches（数组），--require-rebellion 登记在 switches。
const specCode = [
  "import('file:///' + String(process.argv[1]).split(String.fromCharCode(92)).join('/') + '/lib/cli-spec.mjs').then((m) => {",
  "  const ver = (m.VERBS || m.default || {})['gate'] || {};",
  "  process.stdout.write(JSON.stringify({ flags: Object.keys(ver.flags || {}), switches: ver.switches || [] }));",
  "});",
].join(String.fromCharCode(10));
const spec = spawnSync(process.execPath, ['-e', specCode, ROOT], { encoding: 'utf8', timeout: 60000 });
const raw = String(spec.stdout || '');
let parsed = {};
try { parsed = JSON.parse(raw); } catch { parsed = {}; }
const declared = (parsed.flags || []).concat(parsed.switches || []);
ok('cli-spec 的 gate 参数表里有 --require-rebellion', declared.indexOf('--require-rebellion') >= 0, raw.slice(0, 300) + ' | ' + String(spec.stderr || '').slice(0, 200));

if (fail) {
  console.log('  ' + String(fail) + ' 条断言失败');
  process.exit(1);
}
console.log('  全部断言通过');
