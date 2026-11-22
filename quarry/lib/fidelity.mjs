// 题面保真：把「手工才发现的三条规矩」变成可执行规则。
//
// 背景（都是 2026-11-20/21 实测踩出来的，不是设想）：
//   1. 契约常量 —— 测试只做相对比较（「比 STALL_MS 多 500ms」），字面值无处可推。
//      实测：STALL_MS 猜错就永远差 1 例，58 例卡在 1 例上。
//   2. 多用例文件 —— 同一个单元被 5 个测试文件 import，只搬 1 个就会出现
//      「隔离题满分、仓库里测试红」（smelt 全量闸抓到的）。
//   3. 判据原文 —— 只给测试文件名、不给内容，模型看不见期望行为，直接回空转的补丁。
//      实测：无反馈 0 分 → 只给失败用例名 0.607 → 给判据原文 1.0。
//
// 这个模块只做纯函数：输入源码/文件清单，输出「题面里必须写什么」与「哪里缺了」。
// 不读盘、不 spawn、不猜 —— 判不了就返回 unknown 而不是硬编一个值。

export const KIND = {
  EXPORTED: 'exported-const',      // export const X = 字面值
  INTERNAL: 'internal-const',      // const X = 字面值（未导出，测试却可能依赖）
  OFFSET: 'magic-offset',          // 数值参与加减：Number(x) - 2000
  EPSILON: 'epsilon',              // Math.abs(a - b) < 0.001
  SCALE: 'unit-scale',             // / 1000、* 1024 这类换算
  ROUND: 'rounding',               // toFixed(2)、Math.round
};

const MAX_LITERAL_LEN = 60;

function literalOk(value) {
  const v = String(value == null ? '' : value).trim();
  if (!v) return false;
  if (v.length > MAX_LITERAL_LEN) return false;
  // 只收「能一眼看出是常量」的：数字、字符串、布尔、null、简单数组/对象
  return !/[;{}]/.test(v) || /^[[{]/.test(v);
}

// 1. 导出的常量 —— 对外契约，必须原样写进题面
export function extractContractConstants(src) {
  const text = String(src || '');
  const out = [];
  const re = /^export\s+const\s+([A-Z][A-Z0-9_]*)\s*=\s*([^;\n]+)/gm;
  let m = re.exec(text);
  while (m) {
    if (literalOk(m[2])) out.push({ kind: KIND.EXPORTED, name: m[1], value: String(m[2]).trim() });
    m = re.exec(text);
  }
  return out;
}

function lineOf(text, index) {
  let n = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

// 2. 隐式容差与换算 —— 测试做相对比较时，这些值必须一致，但它们不在导出契约里
export function detectImplicitTolerance(src) {
  const text = String(src || '');
  const found = [];
  const push = (item) => {
    const dup = found.find((f) => f.kind === item.kind && f.name === item.name && f.value === item.value);
    if (!dup) found.push(item);
  };

  // 未导出的全大写常量（极可能是阈值）
  {
    const re = /^(?!export)(?:const|let)\s+([A-Z][A-Z0-9_]{2,})\s*=\s*([^;\n]+)/gm;
    let m = re.exec(text);
    while (m) {
      if (literalOk(m[2])) {
        push({ kind: KIND.INTERNAL, name: m[1], value: String(m[2]).trim(), line: lineOf(text, m.index) });
      }
      m = re.exec(text);
    }
  }

  // 数值参与加减：Number(x) - 2000 / + 500
  {
    const re = /(?:Number|parseInt|parseFloat)\s*\([^)]{0,40}\)\s*([-+])\s*(\d{2,})\b/g;
    let m = re.exec(text);
    while (m) {
      push({ kind: KIND.OFFSET, name: null, value: m[1] + m[2], line: lineOf(text, m.index) });
      m = re.exec(text);
    }
  }

  // 比较表达式里的偏移：`mtimeMs < sinceMs - 2000`
  // 这一条是 2026-11-21 事故的原形 —— 进化版把 2000ms 的 floor 丢了，
  // 5 次里 1 次假阴性（flake），而当时的题面里没有任何地方写着 2000。
  // 只认「比较符 + 右侧表达式 + 加减两位以上数字」，避免把 x - y 也算进来。
  {
    const re = /(?:[<>]=?|===?|!==?)[^;\n]{0,40}?([-+])\s*(\d{2,})\b/g;
    let m = re.exec(text);
    while (m) {
      push({ kind: KIND.OFFSET, name: null, value: m[1] + m[2], line: lineOf(text, m.index) });
      m = re.exec(text);
    }
  }

  // epsilon 比较
  {
    const re = /Math\.abs\s*\([^)]{0,60}\)\s*[<>]=?\s*(\d*\.\d+|\d+)/g;
    let m = re.exec(text);
    while (m) {
      push({ kind: KIND.EPSILON, name: null, value: m[1], line: lineOf(text, m.index) });
      m = re.exec(text);
    }
  }

  // 单位换算（只在「有字面除/乘」时收，别把 x / y 也当换算）
  {
    const re = /(?<![\w.])(?:\/\s*(1000|1024|60|3600)\b)|(?:\*\s*(1000|1024)\b)/g;
    let m = re.exec(text);
    while (m) {
      push({ kind: KIND.SCALE, name: null, value: '/' + (m[1] || m[2]), line: lineOf(text, m.index) });
      m = re.exec(text);
    }
  }

  // 舍入
  {
    const re = /\.toFixed\s*\(\s*(\d+)\s*\)|Math\.round\s*\(/g;
    let m = re.exec(text);
    while (m) {
      push({ kind: KIND.ROUND, name: null, value: m[1] ? 'toFixed(' + m[1] + ')' : 'Math.round', line: lineOf(text, m.index) });
      m = re.exec(text);
    }
  }

  return found;
}

const NL = String.fromCharCode(10);

// 3. 题面片段 —— 有内容才产出，没内容返回空串（不要留一个空标题骗人）
export function buildFidelitySection({ constants = [], tolerances = [] } = {}) {
  const parts = [];
  const constLines = constants.filter((c) => c && c.name).map((c) => '- ' + c.name + ' = ' + c.value);
  if (constLines.length) {
    parts.push('## 契约常量（被别的模块直接 import 的对外约定，值必须一模一样）' + NL + constLines.join(NL));
  }
  const tol = tolerances.filter((t) => t && t.kind !== KIND.EXPORTED);
  if (tol.length) {
    const line = (t) => {
      const where = t.line ? '（原实现第 ' + t.line + ' 行）' : '';
      const name = t.name ? t.name + ' ' : '';
      const note = {
        [KIND.INTERNAL]: '阈值：测试只做相对比较时，必须与这个值一致',
        [KIND.OFFSET]: '偏移量：参与比较/换算，差一点结果就不同',
        [KIND.EPSILON]: '容差：浮点比较的允许误差',
        [KIND.SCALE]: '换算：单位换算系数',
        [KIND.ROUND]: '舍入：输出精度，别用别的精度',
      }[t.kind] || '需要一致';
      return '- ' + name + t.value + ' —— ' + note + where;
    };
    parts.push('## 隐式容差与换算（这些没导出，但测试依赖它们）' + NL + tol.map(line).join(NL));
  }
  return parts.join(NL + NL);
}

// 4. 体检 —— 题面到底缺不缺东西。verdict: ok / warn / bad / unknown
export function checkFidelity({
  constants = [],
  tolerances = [],
  testFiles = [],
  cases = 0,
  contextFiles = [],
} = {}) {
  const reasons = [];
  const bad = (r) => reasons.push({ level: 'bad', why: r });
  const warn = (r) => reasons.push({ level: 'warn', why: r });

  // 什么都没给 = 判不了，不是「不完整」。区别很重要：unknown 不该拦人，bad 才该。
  const tolAll = (tolerances || []).filter((t) => t && t.kind !== KIND.EXPORTED);
  if (!(Array.isArray(contextFiles) ? contextFiles.length : 0) &&
      !(Array.isArray(testFiles) ? testFiles.length : 0) &&
      !Number(cases || 0) && !(constants || []).length && !tolAll.length) {
    return { verdict: 'unknown', reasons: [], counts: { constants: 0, tolerances: 0, testFiles: 0, contextFiles: 0, cases: 0 } };
  }

  // 规则 R3：判据原文必须在提示词里，且不能是空壳
  const ctx = Array.isArray(contextFiles) ? contextFiles : [];
  if (!ctx.length) bad('没有把任何用例文件内容放进提示词（context 为空）');
  const tiny = ctx.filter((f) => String(f && f.text != null ? f.text : (f || '')).trim().length < 200);
  if (ctx.length && tiny.length) warn('有 ' + tiny.length + ' 个用例文件内容少于 200 字，可能是空壳判官');

  // 规则 R2：用例文件要搬全
  const tfiles = Array.isArray(testFiles) ? testFiles : [];
  if (tfiles.length > 1 && Number(cases || 0) <= 0) warn('这个单元被 ' + tfiles.length + ' 个测试文件引用，但例数没测出来');
  if (Number(cases || 0) <= 0) bad('用例总数为 0 —— 判官没有可判的东西');

  // 规则 R1：有隐式容差就必须写进题面
  const tol = (tolerances || []).filter((t) => t && t.kind !== KIND.EXPORTED);
  if (tol.length && !(constants || []).length && tol.length >= 3) {
    warn('检到 ' + tol.length + ' 处隐式数值约定，但没有任何导出常量可锚定 —— 模型只能靠猜');
  }

  let verdict = 'ok';
  if (reasons.some((r) => r.level === 'bad')) verdict = 'bad';
  else if (reasons.length) verdict = 'warn';
  else if (!constants.length && !tol.length && !tfiles.length) verdict = 'unknown';
  return { verdict, reasons, counts: { constants: (constants || []).length, tolerances: tol.length, testFiles: tfiles.length, contextFiles: ctx.length, cases: Number(cases || 0) } };
}

export function formatFidelity(v) {
  const map = { ok: '题面完整', warn: '题面有缺口', bad: '题面不可用', unknown: '无法判断' };
  const head = '题面体检：' + (map[v && v.verdict] || v && v.verdict || 'unknown');
  const c = (v && v.counts) || {};
  const tail = '（常量 ' + (c.constants || 0) + ' · 隐式 ' + (c.tolerances || 0) + ' · 用例文件 ' + (c.testFiles || 0) + ' · 判据原文 ' + (c.contextFiles || 0) + ' · 例数 ' + (c.cases || 0) + '）';
  const body = ((v && v.reasons) || []).map((r) => '  ' + (r.level === 'bad' ? '✗' : '!') + ' ' + r.why).join(NL);
  return head + tail + (body ? NL + body : '');
}
