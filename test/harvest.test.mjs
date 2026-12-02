// test/harvest.test.mjs —— 判官收割工具必须自己可信（2026-12-02）。
// 判据：它必须能把「绿的」「红的」分开，且只有绿的算尺子。
// 血泪：第一版把 `.test.mjs` 全过滤掉了，于是「MG 有 234 个绿测试」被报成 scanned 0。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

let pass = 0; let fail = 0;
const ok = (n, c, d) => { if (c) { pass += 1; console.log('  ✓ ' + n); } else { fail += 1; console.log('  ✗ ' + n + (d ? '　' + d : '')); } };

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harvest-'));
fs.mkdirSync(path.join(root, 'test'), { recursive: true });
fs.writeFileSync(path.join(root, 'test', 'good.test.mjs'), "import assert from 'node:assert';\nassert.equal(1, 1);\nassert.ok(true);\n");
fs.writeFileSync(path.join(root, 'test', 'bad.test.mjs'), "import assert from 'node:assert';\nassert.equal(1, 2);\n");
fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'h', type: 'module' }));

const tool = path.resolve(process.cwd(), 'exp', 'harvest.mjs');
const out = JSON.parse(execFileSync(process.execPath, [tool, '--repo', root, '--limit', '5', '--json'], { encoding: 'utf8', timeout: 120000 }));

console.log('[收割] 绿的与红的分开');
{
  ok('.test.mjs 不会被漏掉', out.scanned === 2, 'scanned=' + out.scanned);
  ok('green = 1', out.judged.green === 1, JSON.stringify(out.judged));
  ok('red = 1', out.judged.red === 1, JSON.stringify(out.judged));
  ok('只有 green 进 usable', out.usable.length === 1 && /good\.test\.mjs/.test(out.usable[0].file), JSON.stringify(out.usable));
  ok('绿的那条用例数 = 1（用例≠断言，别混）', out.usable[0].tests === 1, String(out.usable[0].tests));
  ok('红的进了 unusable 并带原因', out.unusable.some((r) => /bad\.test\.mjs/.test(r.file)), JSON.stringify(out.unusable.map((r) => r.file)));
}
fs.rmSync(root, { recursive: true, force: true });

console.log('');
console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
