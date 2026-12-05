import fs from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------------------
// 解析：从源码里抓出 export function / export const / export class 的签名
// ---------------------------------------------------------------------------

function stripCommentsAndStrings(src) {
  // 粗略但够用：去掉行注释、块注释、字符串字面量，避免误匹配
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const c2 = src[i + 1];
    if (c === '/' && c2 === '/') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && c2 === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      const q = c;
      i++;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === q) { i++; break; }
        i++;
      }
      out += ' ';
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

function splitParams(paramStr) {
  const s = String(paramStr || '').trim();
  if (!s) return [];
  const parts = [];
  let depth = 0;
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur);
  return parts.map((p) => {
    let t = p.trim();
    // 去掉默认值
    const eq = t.indexOf('=');
    if (eq >= 0) t = t.slice(0, eq).trim();
    // 去掉 rest
    if (t.startsWith('...')) t = t.slice(3).trim();
    // 去掉类型注解（TS 风格）
    const colon = t.indexOf(':');
    if (colon >= 0) t = t.slice(0, colon).trim();
    return t;
  }).filter(Boolean);
}

export function parseExports(source) {
  const list = [];
  if (typeof source !== 'string') return { list };
  const clean = stripCommentsAndStrings(source);

  // export function name(params)
  const fnRe = /export\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/g;
  let m;
  while ((m = fnRe.exec(clean))) {
    list.push({ name: m[1], params: splitParams(m[2]), kind: 'function' });
  }

  // export const name = (params) => ...  /  export const name = function(params)
  const constArrowRe = /export\s+const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\s*\*?\s*[A-Za-z_$]*\s*)?\(([^)]*)\)\s*(?:=>|\{)/g;
  while ((m = constArrowRe.exec(clean))) {
    if (!list.some((e) => e.name === m[1])) {
      list.push({ name: m[1], params: splitParams(m[2]), kind: 'const' });
    }
  }

  // export const name = singleArg => ...
  const constSingleRe = /export\s+const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?([A-Za-z_$][\w$]*)\s*=>/g;
  while ((m = constSingleRe.exec(clean))) {
    if (!list.some((e) => e.name === m[1])) {
      list.push({ name: m[1], params: [m[2]], kind: 'const' });
    }
  }

  // export class Name
  const classRe = /export\s+class\s+([A-Za-z_$][\w$]*)/g;
  while ((m = classRe.exec(clean))) {
    if (!list.some((e) => e.name === m[1])) {
      list.push({ name: m[1], params: [], kind: 'class' });
    }
  }

  // export { a, b as c }
  const namedRe = /export\s*\{([^}]*)\}/g;
  while ((m = namedRe.exec(clean))) {
    const inner = m[1];
    for (const piece of inner.split(',')) {
      const t = piece.trim();
      if (!t) continue;
      const asMatch = /\bas\s+([A-Za-z_$][\w$]*)$/.exec(t);
      const name = asMatch ? asMatch[1] : t.split(/\s+/)[0];
      if (name && !list.some((e) => e.name === name)) {
        list.push({ name, params: null, kind: 'named' });
      }
    }
  }

  return { list };
}

// ---------------------------------------------------------------------------
// 契约校验
// ---------------------------------------------------------------------------

export function validateSpec(spec) {
  const notes = [];
  if (spec === null || typeof spec !== 'object' || Array.isArray(spec)) {
    notes.push('契约必须是对象');
    return { ok: false, notes };
  }
  if (!('exports' in spec)) {
    notes.push('契约没写 exports 字段');
    return { ok: false, notes };
  }
  if (!Array.isArray(spec.exports)) {
    notes.push('exports 必须是数组');
    return { ok: false, notes };
  }
  if (spec.exports.length === 0) {
    notes.push('exports 是空数组，等于没给契约');
    return { ok: false, notes };
  }
  let ok = true;
  spec.exports.forEach((e, i) => {
    if (e === null || typeof e !== 'object' || Array.isArray(e)) {
      notes.push(`exports[${i}] 必须是对象`);
      ok = false;
      return;
    }
    if (typeof e.name !== 'string' || !e.name) {
      notes.push(`exports[${i}].name 必须是非空字符串`);
      ok = false;
    }
    if ('params' in e && e.params !== undefined) {
      if (!Array.isArray(e.params)) {
        notes.push(`exports[${i}].params 必须是数组`);
        ok = false;
      } else {
        e.params.forEach((p, j) => {
          if (typeof p !== 'string') {
            notes.push(`exports[${i}].params[${j}] 必须是字符串`);
            ok = false;
          }
        });
      }
    } else {
      notes.push(`exports[${i}] 未给 params，签名未校验`);
    }
  });
  return { ok, notes };
}

function readSource(filePath) {
  try {
    return { ok: true, source: fs.readFileSync(filePath, 'utf8') };
  } catch (e) {
    return { ok: false, error: e };
  }
}

export function checkApiSpecSource(source, spec, label) {
  const notes = [];
  const arity = [];
  const missing = [];
  const extra = [];

  const v = validateSpec(spec);
  if (!v.ok) {
    return { ok: false, notes: v.notes, arity, missing, extra, label };
  }
  notes.push(...v.notes);

  const parsed = parseExports(source);
  const actual = new Map();
  for (const e of parsed.list) actual.set(e.name, e);

  for (const want of spec.exports) {
    const got = actual.get(want.name);
    if (!got) {
      missing.push(want.name);
      continue;
    }
    if (!Array.isArray(want.params)) continue;
    const gotParams = Array.isArray(got.params) ? got.params : [];
    const wantParams = want.params;
    if (gotParams.length !== wantParams.length) {
      arity.push({
        name: want.name,
        expected: wantParams,
        actual: gotParams,
        firstDiff: 0,
        reason: '参数个数不一致',
      });
      continue;
    }
    let firstDiff = -1;
    for (let i = 0; i < wantParams.length; i++) {
      if (wantParams[i] !== gotParams[i]) { firstDiff = i; break; }
    }
    if (firstDiff >= 0) {
      arity.push({
        name: want.name,
        expected: wantParams,
        actual: gotParams,
        firstDiff,
        reason: `第 ${firstDiff + 1} 个参数名不一致`,
      });
    }
  }

  const ok = missing.length === 0 && arity.length === 0;
  return { ok, notes, arity, missing, extra, label };
}

export function checkApiSpec(filePath, spec) {
  const label = filePath;
  const r = readSource(filePath);
  if (!r.ok) {
    return {
      ok: false,
      notes: [`文件不存在或不可读：${filePath}`],
      arity: [],
      missing: [],
      extra: [],
      label,
    };
  }
  return checkApiSpecSource(r.source, spec, label);
}

// ---------------------------------------------------------------------------
// 格式化
// ---------------------------------------------------------------------------

export function formatApiSpec(result) {
  if (!result || typeof result !== 'object') return '（无结果）';
  const parts = [];
  if (result.ok) {
    parts.push('契约通过');
  } else {
    parts.push('契约失败');
  }
  if (Array.isArray(result.notes) && result.notes.length) {
    parts.push(result.notes.join('；'));
  }
  if (Array.isArray(result.missing) && result.missing.length) {
    parts.push('缺导出：' + result.missing.join(', '));
  }
  if (Array.isArray(result.arity) && result.arity.length) {
    const items = result.arity.map((a) => {
      const exp = (a.expected || []).join(',');
      const act = (a.actual || []).join(',');
      return `${a.name}(${exp}) vs (${act})${a.reason ? ' ' + a.reason : ''}`;
    });
    parts.push('签名不符：' + items.join(' | '));
  }
  return parts.join('  ');
}

// ---------------------------------------------------------------------------
// 生成契约草稿
// ---------------------------------------------------------------------------

export function emitSpecSource(source) {
  const parsed = parseExports(source);
  const exports = parsed.list.map((e) => {
    const item = { name: e.name };
    if (Array.isArray(e.params)) item.params = e.params;
    return item;
  });
  const spec = { exports };
  return {
    draft: true,
    spec,
    source: JSON.stringify(spec, null, 2),
  };
}

export function emitSpecFile(sourcePath, outPath) {
  const r = readSource(sourcePath);
  if (!r.ok) {
    return { ok: false, notes: [`文件不存在或不可读：${sourcePath}`] };
  }
  const emitted = emitSpecSource(r.source);
  if (outPath) {
    try {
      fs.writeFileSync(outPath, emitted.source, 'utf8');
    } catch (e) {
      return { ok: false, notes: [`写入失败：${e.message}`], spec: emitted.spec };
    }
  }
  return { ok: true, spec: emitted.spec, source: emitted.source, draft: true };
}