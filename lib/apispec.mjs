import fs from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------------------
// 解析：从源码里抓出 export function / export const / export class 的签名
// ---------------------------------------------------------------------------

function stripCommentsAndStrings(src) {
  // 粗略但够用：去掉块注释、行注释、字符串字面量，避免误匹配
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
  const parts = [];
  let depth = 0;
  let cur = '';
  for (let i = 0; i < paramStr.length; i++) {
    const ch = paramStr[i];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim() !== '') parts.push(cur);
  return parts.map((p) => {
    let s = p.trim();
    // 去掉默认值
    const eq = s.indexOf('=');
    if (eq >= 0) s = s.slice(0, eq).trim();
    // 去掉 rest
    if (s.startsWith('...')) s = s.slice(3).trim();
    // 去掉类型注解（TS 风格）
    const colon = s.indexOf(':');
    if (colon >= 0) s = s.slice(0, colon).trim();
    return s;
  }).filter((s) => s.length > 0);
}

function findMatchingParen(src, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    const ch = src[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

export function parseExports(source) {
  const list = [];
  if (typeof source !== 'string') return { list };
  const src = stripCommentsAndStrings(source);

  // export function name(params)
  const fnRe = /\bexport\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/g;
  let m;
  while ((m = fnRe.exec(src)) !== null) {
    const name = m[1];
    const openIdx = m.index + m[0].length - 1;
    const closeIdx = findMatchingParen(src, openIdx);
    const paramStr = closeIdx >= 0 ? src.slice(openIdx + 1, closeIdx) : '';
    list.push({ name, params: splitParams(paramStr), kind: 'function' });
  }

  // export const name = (params) => ...  /  export const name = function(params)
  const constRe = /\bexport\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*/g;
  while ((m = constRe.exec(src)) !== null) {
    const name = m[1];
    const rest = src.slice(m.index + m[0].length);
    let params = null;
    let kind = 'const';
    // 箭头函数
    const arrowParen = /^\(/.exec(rest);
    if (arrowParen) {
      const closeIdx = findMatchingParen(rest, 0);
      if (closeIdx >= 0) {
        const after = rest.slice(closeIdx + 1).trimStart();
        if (after.startsWith('=>')) {
          params = splitParams(rest.slice(1, closeIdx));
          kind = 'function';
        }
      }
    } else {
      const singleArrow = /^([A-Za-z_$][\w$]*)\s*=>/.exec(rest);
      if (singleArrow) {
        params = [singleArrow[1]];
        kind = 'function';
      }
    }
    if (params === null) {
      const fnExpr = /^function\s*\*?\s*[A-Za-z_$]*\s*\(/.exec(rest);
      if (fnExpr) {
        const openIdx = fnExpr[0].length - 1;
        const closeIdx = findMatchingParen(rest, openIdx);
        if (closeIdx >= 0) {
          params = splitParams(rest.slice(openIdx + 1, closeIdx));
          kind = 'function';
        }
      }
    }
    if (params === null) params = [];
    list.push({ name, params, kind });
  }

  // export class Name
  const classRe = /\bexport\s+class\s+([A-Za-z_$][\w$]*)/g;
  while ((m = classRe.exec(src)) !== null) {
    list.push({ name: m[1], params: [], kind: 'class' });
  }

  // export { a, b as c }
  const braceRe = /\bexport\s*\{([^}]*)\}/g;
  while ((m = braceRe.exec(src)) !== null) {
    const inner = m[1];
    for (const piece of inner.split(',')) {
      const p = piece.trim();
      if (!p) continue;
      const asMatch = /\bas\s+([A-Za-z_$][\w$]*)$/.exec(p);
      const name = asMatch ? asMatch[1] : p.split(/\s+/)[0];
      if (name && !list.some((e) => e.name === name)) {
        list.push({ name, params: [], kind: 'reexport' });
      }
    }
  }

  // export default function name(...) / export default function(...)
  const defFnRe = /\bexport\s+default\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)?\s*\(/g;
  while ((m = defFnRe.exec(src)) !== null) {
    const name = m[1] || 'default';
    const openIdx = m.index + m[0].length - 1;
    const closeIdx = findMatchingParen(src, openIdx);
    const paramStr = closeIdx >= 0 ? src.slice(openIdx + 1, closeIdx) : '';
    if (!list.some((e) => e.name === name)) {
      list.push({ name, params: splitParams(paramStr), kind: 'function' });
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
    notes.push('契约必须是对象（形如 { exports: [...] }）');
    return { ok: false, notes };
  }
  if (!Object.prototype.hasOwnProperty.call(spec, 'exports')) {
    notes.push('契约没写 exports 字段');
    return { ok: false, notes };
  }
  const ex = spec.exports;
  if (!Array.isArray(ex)) {
    notes.push('exports 必须是数组');
    return { ok: false, notes };
  }
  if (ex.length === 0) {
    notes.push('exports 是空数组，等于没给契约');
    return { ok: false, notes };
  }
  let ok = true;
  for (let i = 0; i < ex.length; i++) {
    const e = ex[i];
    if (e === null || typeof e !== 'object' || Array.isArray(e)) {
      notes.push(`exports[${i}] 必须是对象`);
      ok = false;
      continue;
    }
    if (typeof e.name !== 'string' || e.name.length === 0) {
      notes.push(`exports[${i}].name 必须是非空字符串`);
      ok = false;
    }
    if (Object.prototype.hasOwnProperty.call(e, 'params')) {
      if (!Array.isArray(e.params)) {
        notes.push(`exports[${i}].params 必须是数组`);
        ok = false;
      } else {
        for (let j = 0; j < e.params.length; j++) {
          if (typeof e.params[j] !== 'string') {
            notes.push(`exports[${i}].params[${j}] 必须是字符串`);
            ok = false;
          }
        }
      }
    } else {
      notes.push(`exports[${i}]（${e.name}）未给 params，签名未校验`);
    }
  }
  return { ok, notes };
}

function compareExports(actualList, specExports) {
  const arity = [];
  const missing = [];
  const extra = [];
  const actualByName = new Map();
  for (const a of actualList) actualByName.set(a.name, a);

  for (const want of specExports) {
    const got = actualByName.get(want.name);
    if (!got) {
      missing.push(want.name);
      continue;
    }
    if (!Array.isArray(want.params)) continue;
    const wantParams = want.params;
    const gotParams = got.params || [];
    let firstDiff = -1;
    const len = Math.max(wantParams.length, gotParams.length);
    for (let i = 0; i < len; i++) {
      if (wantParams[i] !== gotParams[i]) { firstDiff = i; break; }
    }
    if (firstDiff >= 0) {
      arity.push({
        name: want.name,
        expected: wantParams,
        actual: gotParams,
        firstDiff,
        reason: firstDiff >= wantParams.length
          ? '实际多出参数'
          : firstDiff >= gotParams.length
            ? '实际缺少参数'
            : `第 ${firstDiff + 1} 个参数名不符：期望 ${wantParams[firstDiff]}，实际 ${gotParams[firstDiff]}`,
      });
    }
  }

  const specNames = new Set(specExports.map((e) => e.name));
  for (const a of actualList) {
    if (!specNames.has(a.name)) extra.push(a.name);
  }

  return { arity, missing, extra };
}

export function checkApiSpecSource(source, spec, label) {
  const notes = [];
  const where = label || '<source>';
  const v = validateSpec(spec);
  if (!v.ok) {
    notes.push(...v.notes);
    return { ok: false, file: where, notes, arity: [], missing: [], extra: [], parsed: [] };
  }
  notes.push(...v.notes);

  const { list } = parseExports(source);
  if (list.length === 0) {
    notes.push(`${where} 里没解析到任何导出`);
    return { ok: false, file: where, notes, arity: [], missing: spec.exports.map((e) => e.name), extra: [], parsed: [] };
  }

  const { arity, missing, extra } = compareExports(list, spec.exports);
  const ok = arity.length === 0 && missing.length === 0;
  if (missing.length) notes.push('缺少导出：' + missing.join(', '));
  if (arity.length) notes.push('签名不符：' + arity.map((a) => `${a.name}(${a.reason})`).join('; '));
  if (extra.length) notes.push('契约未声明的导出（仅提示）：' + extra.join(', '));

  return { ok, file: where, notes, arity, missing, extra, parsed: list };
}

export function checkApiSpec(filePath, spec) {
  const notes = [];
  let source;
  try {
    source = fs.readFileSync(filePath, 'utf8');
  } catch (e) {
    notes.push(`文件不存在或无法读取：${filePath}`);
    return { ok: false, file: filePath, notes, arity: [], missing: [], extra: [], parsed: [] };
  }
  const r = checkApiSpecSource(source, spec, filePath);
  return r;
}

// ---------------------------------------------------------------------------
// 格式化
// ---------------------------------------------------------------------------

export function formatApiSpec(result) {
  if (!result || typeof result !== 'object') return '（无结果）';
  const parts = [];
  parts.push(result.ok ? 'OK' : 'FAIL');
  if (result.file) parts.push(result.file);
  if (result.notes && result.notes.length) parts.push(result.notes.join(' | '));
  if (result.missing && result.missing.length) parts.push('missing=' + result.missing.join(','));
  if (result.arity && result.arity.length) {
    parts.push('arity=' + result.arity.map((a) => `${a.name}@${a.firstDiff}`).join(','));
  }
  return parts.join('  ');
}

// ---------------------------------------------------------------------------
// 生成契约草稿
// ---------------------------------------------------------------------------

export function emitSpecSource(source) {
  const { list } = parseExports(source);
  const exports = list.map((e) => ({ name: e.name, params: e.params || [] }));
  const spec = { exports };
  const text = JSON.stringify(spec, null, 2);
  return { draft: true, spec, text };
}

export function emitSpecFile(filePath, outPath) {
  let source;
  try {
    source = fs.readFileSync(filePath, 'utf8');
  } catch (e) {
    return { draft: true, ok: false, error: `文件不存在或无法读取：${filePath}`, spec: { exports: [] }, text: '' };
  }
  const r = emitSpecSource(source);
  if (outPath) {
    try {
      fs.writeFileSync(outPath, r.text, 'utf8');
    } catch (e) {
      return { ...r, ok: false, error: `写入失败：${outPath}` };
    }
  }
  return { ...r, ok: true };
}