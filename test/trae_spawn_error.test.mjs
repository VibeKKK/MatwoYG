// test/trae_spawn_error.test.mjs —— 拉不起客户端时必须「干净地失败」，不许把整个进程带走。
//
// 2026-12-08：首次公开 CI 三个 Node 版本全红，失败原因不是断言，而是
//   "Emitted 'error' event on ChildProcess ... spawn D:\\code app\\ai code\\Trae CN\\Trae CN.exe ENOENT"
// —— spawn 一个不存在的 exe 不会抛错，而是异步 emit 'error'；没有监听器时 Node 直接退进程。
// 本机十年没露出来，因为 Trae 真装着。这条测试专门在没有客户端的环境里盯住它。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

let pass = 0, fail = 0;
async function ta(name, fn) {
  try { await fn(); pass += 1; console.log('  ✓ ' + name); }
  catch (e) { fail += 1; console.log('  ✗ ' + name + ' — ' + (e && e.message || e)); }
}

console.log('trae spawn error');

await ta('exe 不存在时 ensureTrae 抛可读错误，而不是抛出未捕获的 error 事件', async () => {
  const { ensureTrae } = await import('../agents/trae.mjs');
  await assert.rejects(
    () => ensureTrae({ exe: 'C:\\nope\\Trae CN.exe', port: 9999, waitMs: 1200 }),
    /拉不起来|拉起失败/,
  );
});

await ta('源码守卫：ensureTrae 的 spawn 挂了 error 监听', async () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'agents', 'trae.mjs'), 'utf8');
  assert.match(src, /child\.on\('error'/, "不接住 'error' 的 spawn，exe 缺失时会杀掉整个进程");
  assert.match(src, /spawnErr/, '要留一个可读的失败原因');
});

await ta('源码守卫：其余 GUI 通道的 spawn 也不许裸奔', async () => {
  for (const f of ['doubao.mjs', 'qwen.mjs', 'workbuddy.mjs']) {
    const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'agents', f), 'utf8');
    assert.match(src, /\.on\('error'/, f + ' 的 spawn 没有 error 监听');
  }
});

console.log(`结果：${pass} 通过 · ${fail} 失败`);
process.exit(fail ? 1 : 0);
