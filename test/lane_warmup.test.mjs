import fs from 'node:fs';
import assert from 'node:assert';

let n = 0; let bad = 0;
const t = async (name, fn) => { n += 1; try { await fn(); console.log('  ok ' + name); } catch (e) { bad += 1; console.log('  ✗ ' + name + ' —— ' + (e && e.message)); } };

const SRC = fs.readFileSync(new URL('../tools/lane-warmup.mjs', import.meta.url), 'utf8');

await t('判成功必须拿到「文件:行」引文，空回答不算', async () => {
  const m = await import('../tools/lane-warmup.mjs');
  assert.equal(m.judgeAnswer('').ok, false);
  assert.equal(m.judgeAnswer('思考中').ok, false, '少于 8 字符或被截断的回答不算成功');
  assert.equal(m.judgeAnswer('sample.mjs:3 这里把 <= 写成 <').ok, true);
  assert.equal(m.judgeAnswer('我看了，sample.mjs : 4 那行判错了').ok, true, '冒号两侧空格不该让判据失效');
});

await t('样本里那处错必须真的在（第 3 行 n < hi，应为 <=）', async () => {
  const m = await import('../tools/lane-warmup.mjs');
  const lines = m.SAMPLE.split('\n');
  assert.ok(lines[2].includes('n < hi'), '样本第 3 行必须是那处错，换样本等于换尺子');
  assert.ok(m.buildPrompt().includes('文件:行'), '提示词必须要求给「文件:行」，否则回答无法核对');
});

await t('源码守卫：失败也要记台账，不许只记成功的', async () => {
  assert.ok(SRC.includes("appendEntry(HERE"), '必须写台账');
  assert.ok(SRC.includes("ok: !!r.ok"), '成功与失败都必须落一行');
  assert.ok(SRC.includes("verdict: r.ok ? 'usable' : 'failed'"), '失败要有独立判词，不能静默');
});

console.log('');
console.log((bad ? '✗ ' : '✓ ') + 'lane_warmup：' + (n - bad) + '/' + n + ' 通过');
if (bad) process.exit(1);
