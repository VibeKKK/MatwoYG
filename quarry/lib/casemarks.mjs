// quarry/lib/casemarks.mjs —— 给线性测试脚本装「记分牌」。
//
// 背景：仓库里的测试大多是「顶层一路 assert」的线性脚本。任何一个函数返回 undefined，
// 第一处访问就抛 TypeError，整份脚本当场崩 —— 全部用例算 0，进化拿不到任何坡度
// （outcome 13 个导出，4 代 × 3 个体全是 0 分，2026-11-20 实测）。
//
// 做法：每例先打印一行 CASE_PASS / CASE_FAIL，再走原判定。判定语义一个字不改 ——
// 只是让「崩溃之前的成绩」从外部可数，并让崩溃本身也留下一条可读的失败名。
//
// 单独成文件而不是拼在 carve.mjs 里，是因为那段代码要经过三层字符串转义才能生成，
// 在「写代码的代码」里手工拼换行符已经吃坏过两次（\n 变成字面反斜杠 n）。
const NL = String.fromCharCode(10);

// 崩了也得留话：线性脚本在第 23 例崩掉时，前 22 例的打点还在，
// 但「剩下几例为什么挂」完全没有信息 —— 模型只看到 22/28 就只能盲猜。
// 所以把未捕获异常也打成一行 CASE_FAIL __crash__ <消息> @ <file:line:col>。
// 注意：这里绝不能用正则字面量写换行类（在「写代码的代码」里 \\r 会被吃掉，
// 生成出真正的换行符 => Invalid regular expression，2026-11-20 踩过），改用 split/join。
// 光给消息不够：模型看到「Cannot read properties of undefined (reading 'length')」
// 仍然不知道是哪一行，所以额外带前两个非 node: 栈帧。
function crashGuardOf() {
  return [
    "process.on('uncaughtException', (e) => {",
    "  const raw = String((e && e.message) || e || '未知错误');",
    "  const msg = raw.split(String.fromCharCode(10)).join(' ').split(String.fromCharCode(13)).join(' ').slice(0, 160);",
    "  let where = '';",
    '  try {',
    "    const frames = String((e && e.stack) || '').split(String.fromCharCode(10));",
    '    const hits = [];',
    '    for (const f of frames) {',
    "      if (f.indexOf('node:') >= 0) continue;",
    "      const mm = /(?:([^/\\\\ ()]+))?:(\\d+):(\\d+)/.exec(f);",
    '      if (!mm) continue;',
    "      hits.push(String(mm[1] || '?') + ':' + String(mm[2]) + ':' + String(mm[3]));",
    '      if (hits.length >= 2) break;',
    '    }',
    "    if (hits.length) where = ' @ ' + hits.join(' <- ');",
    '  } catch { /* 取不到栈就只给消息 */ }',
    "  try { process.stdout.write('CASE_FAIL __crash__ ' + msg + where + String.fromCharCode(10)); } catch { /* 打点失败也不许掩盖原始崩溃 */ }",
    '  process.exit(1);',
    '});',
    '',
  ].join(NL);
}

// 参数顺序不能靠位置猜：仓里两种写法都真实存在 ——
//   function ok(cond, name, extra)   ← durfmt / ledger 这类
//   function ok(name, cond)          ← 另一批
// 2026-11-21 踩：按位置取 names[1] 当 cond，durfmt 因此生成出 (name ? 'CASE_PASS' : …)，
// name 永远为真 => 空壳也报 14/14 —— 我据此得出的「durfmt 是空心题」其实一半是这个 bug 造成的。
// 改成按参数名认，认不出才退回位置。
const COND_NAMES = ['cond', 'condition', 'ok', 'pass', 'passed', 'success', 'truthy', 'hit', 'yes'];
const LABEL_NAMES = ['name', 'label', 'msg', 'message', 'title', 'desc', 'what', 'note', 'why'];

function pickCondLabel(names) {
  const byCond = names.find((n) => COND_NAMES.includes(n));
  const byLabel = names.find((n) => LABEL_NAMES.includes(n));
  const cond = byCond || names.find((n) => !LABEL_NAMES.includes(n)) || names[0] || 'cond';
  const label = byLabel || names.find((n) => n !== cond) || names[0] || 'name';
  return { cond, label };
}

const markLine = (cond, label) =>
  '  try { process.stdout.write((' + cond + " ? 'CASE_PASS ' : 'CASE_FAIL ') + String(" + label +
  ') + String.fromCharCode(10)); } catch { /* 打点失败不该影响判定 */ }';

export function injectCaseMarks(casesSource) {
  const src = String(casesSource);

  // 仓里两种 ok() 写法都有：
  //   function ok(name, cond) { … }      ← 多数测试
  //   const ok = (cond, name) => { … }   ← outcome_scan.test.mjs 这种
  // 只认第一种会让第二种整份文件既没打点也没守兵 → 崩一次就 0 分（2026-11-21 踩）。
  // 箭头函数不能改名再套壳（在「写代码的代码」里改名会伤到同名字符串），
  // 所以改成「在函数体第一行插一句打点」，判定语义仍然一个字不动。
  if (!/function\s+ok\s*\(/.test(src)) {
    const arrow = /(?:const|let|var)\s+ok\s*=\s*\(([^)]*)\)\s*=>\s*\{/.exec(src);
    if (arrow) {
      const params = arrow[1];
      const parts = params.split(',').map((x) => x.split('=')[0].trim());
      const { cond, label } = pickCondLabel(parts);
      const at = arrow.index + arrow[0].length;
      return crashGuardOf() + src.slice(0, at) + NL + markLine(cond, label) + src.slice(at);
    }
    return src; // 认不到就原样返回（别硬改别人的测试）
  }

  const m = /function\s+ok\s*\(([^)]*)\)\s*\{/.exec(src);
  if (!m) return src;

  const params = m[1];
  const names = params
    .split(',')
    .map((x) => x.split('=')[0].trim())
    .filter(Boolean);
  const { cond, label } = pickCondLabel(names);

  const head = src.slice(0, m.index);
  const tail = src.slice(m.index + m[0].length);

  const wrapper = [
    'function ok(' + params + ') {',
    markLine(cond, label),
    '  return __okRaw(' + names.join(', ') + ');',
    '}',
    '',
  ].join(NL);

  return head + crashGuardOf() + 'function __okRaw(' + params + ') {' + tail + NL + wrapper;
}
