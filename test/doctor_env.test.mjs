// 三处小修的行为守卫（2026-11-19）：交接信里点名的三个口子，各留一条能被别人跑红的断言。
// 这三条都只查行为不查实现：改法可以换，行为不许退。
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// Windows 下 import() 只认 file:// URL —— 直接给 'D:\...' 会报 ERR_UNSUPPORTED_ESM_URL_SCHEME。
const imp = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const { refsFromTexts } = await imp('lib/snapshot.mjs');
const { shouldDelegate } = await imp('lib/should.mjs');
const { detectEnvironment } = await imp('lib/bootstrap.mjs');

let pass = 0;
const fails = [];
const ok = (cond, name) => {
  if (cond) {
    pass += 1;
    console.log('  ✓ ' + name);
  } else {
    fails.push(name);
    console.log('  ✗ ' + name);
  }
};

// ── 1) 快照抓引用：子会话写 army-run.mjs:78 也算数 ─────────────────────────
// 交接信实测：14 个 fanout 目录声明 76 个引用，只抓到 38 个，缺的全是不带目录的。
{
  const got = refsFromTexts(['见 should.mjs:42 与 lib/snapshot.mjs:1'], { cwd: ROOT });
  ok(got.includes('lib/should.mjs'), '裸 basename 被反查成真实相对路径（should.mjs → lib/should.mjs）');
  ok(got.includes('lib/snapshot.mjs'), '带目录的引用原样保留');
  ok(!got.includes('should.mjs'), '反查成功后不留裸名（否则会重复抓同一份）');

  const bare = refsFromTexts(['见 should.mjs:42'], {});
  ok(bare[0] === 'should.mjs', '不传 cwd 时不猜（保持旧行为，宁可漏也不猜错）');

  // 两个同名文件时装不知道：造一个临时同名场景代价太大，这里退一步验「唯一命中才替换」的反面——
  // 不存在的裸名不应被改成任何路径。
  const ghost = refsFromTexts(['见 no-such-file-xyz.mjs:1'], { cwd: ROOT });
  ok(ghost[0] === 'no-such-file-xyz.mjs', '反查不到时原样保留，不乱改');
}

// ── 2) should 的 multi：「三个调用点」不是三份产物 ─────────────────────────
{
  const sig = (t) => (shouldDelegate(t).signals || []).map((s) => s.key);
  ok(!sig('实现三个调用点的空值保护').includes('multi'), '「三个调用点」不再被判 multi');
  ok(sig('给三个文件都加日志').includes('multi'), '「三个文件」仍是 multi（数词 + 可数产物）');
  ok(sig('产出多份报告').includes('multi'), '「多份」仍是 multi');
  ok(!sig('加一个分支').includes('multi'), '「一个」不算多份');
}

// ── 3) doctor 报端口：装了 ≠ 端口在听 ─────────────────────────────────────
{
  const prev = process.env.OLLAMA_PORT;
  process.env.OLLAMA_PORT = '1'; // 1 号端口必然没人听，用它当「没起」的确定性替身
  const env = await detectEnvironment({ ollamaTimeoutMs: 300 });
  ok(env.http && env.http.ollama && env.http.ollama.port === 1, 'detectEnvironment 带 http.ollama.port（--json 能看见端口）');
  ok(env.http.ollama.open === false, '端口不在听时 http.ollama.open=false');
  ok((env.cannot || []).some((x) => x.includes('端口 1')), 'cannot 里点名端口号，而不是只说「没启动」');
  if (prev === undefined) delete process.env.OLLAMA_PORT;
  else process.env.OLLAMA_PORT = prev;

  const env2 = await detectEnvironment({ ollamaTimeoutMs: 300 });
  ok(env2.http && typeof env2.http.ollama.open === 'boolean', '恢复默认端口后 open 仍是布尔（不 undefined）');
}

console.log('');
if (fails.length) {
  console.log('doctor_env: ' + pass + ' passed / ' + fails.length + ' failed');
  console.log('失败项：' + fails.join(' | '));
  process.exitCode = 1;
} else {
  console.log('doctor_env: ' + pass + ' passed / 0 failed');
}
