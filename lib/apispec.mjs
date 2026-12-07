import fs from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------------------
// 内部工具
// ---------------------------------------------------------------------------

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// 从源码里粗略抽取 export 声明：函数 / 常量 / 类 / 默认导出。
// 只做「形状级」解析，够用即可，不追求完整 JS 语法。
function scanExports(src) {
  const out = [];
  if (typeof src !== 'string') return out;
  const text = src;

  // export function name(a, b) / export async function name(...)
  const fnRe = /export\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/g;
  let m;
  while ((m = fnRe.exec(text)) !== null) {
    out.push({ name: m[1], params: splitParams(m[2]), kind: 'function' });
  }

  // export const name = (a, b) => ... / export const name = function(a,b) / export const name = async (a) =>
  const constFnRe = /export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\s*\*?\s*[A-Za-z_$]*\s*)?\(([^)]*)\)\s*(?:=>|\{)/g;
  while ((m = constFnRe.exec(text)) !== null) {
    out.push({ name: m[1], params: splitParams(m[2]), kind: 'function' });
  }

  // export const name = singleArg => ...
  const arrowSingleRe = /export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?([A-Za-z_$][\w$]*)\s*=>/g;
  while ((m = arrowSingleRe.exec(text)) !== null) {
    out.push({ name: m[1], params: [m[2]], kind: 'function' });
  }

  // export class Name
  const classRe = /export\s+class\s+([A-Za-z_$][\w$]*)/g;
  while ((m = classRe.exec(text)) !== null) {
    out.push({ name: m[1], params: [], kind: 'class' });
  }

  // export { a, b as c }
  const namedRe = /export\s*\{([^}]*)\}/g;
  while ((m = namedRe.exec(text)) !== null) {
    const body = m[1];
    for (const piece of body.split(',')) {
      const p = piece.trim();
      if (!p) continue;
      const asMatch = /\bas\s+([A-Za-z_$][\w$]*)$/.exec(p);
      const local = asMatch ? asMatch[1] : p.split(/\s+/)[0];
      if (local && /^[A-Za-z_$][\w$]*$/.test(local)) {
        out.push({ name: local, params: null, kind: 're-export' });
      }
    }
  }

  // export default ...
  if (/export\s+default\b/.test(text)) {
    out.push({ name: 'default', params: null, kind: 'default' });
  }

  // 去重（同名保留第一个）
  const seen = new Set();
  const dedup = [];
  for (const e of out) {
    if (seen.has(e.name)) continue;
    seen.add(e.name);
    dedup.push(e);
  }
  return dedup;
}

function splitParams(raw) {
  if (raw == null) return [];
  const s = String(raw).trim();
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
    // 解构参数：保留原文（无法可靠取名）
    return t;
  }).filter((p) => p.length > 0);
}

// 判断源码是否像 markdown 冒充 .mjs
function looksLikeMarkdown(src) {
  if (typeof src !== 'string') return false;
  const lines = src.split(/\r?\n/);
  let mdHits = 0;
  let codeHits = 0;
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    if (/^#{1,6}\s/.test(t)) mdHits++;
    else if (/^```/.test(t)) mdHits++;
    else if (/^[-*+]\s+/.test(t)) mdHits++;
    else if (/^\d+\.\s+/.test(t)) mdHits++;
    if (/\b(export|import|function|const|let|var|class|return)\b/.test(t)) codeHits++;
  }
  return mdHits > 0 && codeHits === 0;
}

// ---------------------------------------------------------------------------
// validateSpec —— 契约自身的格式校验
// ---------------------------------------------------------------------------

export function validateSpec(spec) {
  const notes = [];
  const errors = [];

  if (spec === null || spec === undefined) {
    errors.push('契约必须是对象，实际是 ' + String(spec));
    return { ok: false, notes, errors };
  }
  if (!isPlainObject(spec)) {
    errors.push('契约必须是对象，实际是 ' + (Array.isArray(spec) ? 'array' : typeof spec));
    return { ok: false, notes, errors };
  }

  if (!('exports' in spec)) {
    errors.push('契约没写 exports 字段');
    return { ok: false, notes, errors };
  }

  const ex = spec.exports;
  if (!Array.isArray(ex)) {
    errors.push('exports 必须是数组，实际是 ' + (ex === null ? 'null' : typeof ex));
    return { ok: false, notes, errors };
  }

  if (ex.length === 0) {
    errors.push('exports 是空数组，等于没给契约');
    return { ok: false, notes, errors };
  }

  for (let i = 0; i < ex.length; i++) {
    const item = ex[i];
    const at = 'exports[' + i + ']';
    if (!isPlainObject(item)) {
      errors.push(at + ' 必须是对象');
      continue;
    }
    if (typeof item.name !== 'string' || item.name.length === 0) {
      errors.push(at + '.name 必须是非空字符串');
      continue;
    }
    if ('params' in item && item.params !== undefined) {
      if (!Array.isArray(item.params)) {
        errors.push(at + '.params 必须是数组');
        continue;
      }
      for (let j = 0; j < item.params.length; j++) {
        if (typeof item.params[j] !== 'string') {
          errors.push(at + '.params[' + j + '] 必须是字符串');
        }
      }
    } else {
      notes.push(at + ' 未给 params，签名未校验');
    }
  }

  return { ok: errors.length === 0, notes, errors };
}

// ---------------------------------------------------------------------------
// parseExports —— 从源码解析导出
// ---------------------------------------------------------------------------

export function parseExports(src) {
  const list = scanExports(src);
  const notes = [];
  if (looksLikeMarkdown(src)) {
    notes.push('源码看起来像 markdown，不是 JS 模块');
  }
  return { list, notes };
}

// ---------------------------------------------------------------------------
// checkApiSpecSource —— 对源码字符串做契约校验
// ---------------------------------------------------------------------------

export function checkApiSpecSource(src, spec, label) {
  const notes = [];
  const arity = [];
  const missing = [];
  const extra = [];

  const v = validateSpec(spec);
  if (!v.ok) {
    notes.push(...v.notes);
    notes.push(...v.errors);
    return { ok: false, notes, arity, missing, extra, label: label || '<source>' };
  }
  notes.push(...v.notes);

  if (looksLikeMarkdown(src)) {
    notes.push('源码看起来像 markdown，不是 JS 模块');
    return { ok: false, notes, arity, missing, extra, label: label || '<source>' };
  }

  const parsed = parseExports(src);
  const byName = new Map();
  for (const e of parsed.list) byName.set(e.name, e);

  for (const want of spec.exports) {
    const got = byName.get(want.name);
    if (!got) {
      missing.push(want.name);
      continue;
    }
    if (!Array.isArray(want.params)) continue; // 未给 params，跳过签名比对
    const gotParams = Array.isArray(got.params) ? got.params : [];
    const wantParams = want.params;
    if (gotParams.length !== wantParams.length) {
      arity.push({
        name: want.name,
        expected: wantParams.length,
        actual: gotParams.length,
        firstDiff: 0,
        expectedParams: wantParams.slice(),
        actualParams: gotParams.slice(),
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
        expected: wantParams.length,
        actual: gotParams.length,
        firstDiff,
        expectedParams: wantParams.slice(),
        actualParams: gotParams.slice(),
      });
    }
  }

  const ok = missing.length === 0 && arity.length === 0;
  return { ok, notes, arity, missing, extra, label: label || '<source>' };
}

// ---------------------------------------------------------------------------
// checkApiSpec —— 对文件做契约校验
// ---------------------------------------------------------------------------

export function checkApiSpec(filePath, spec) {
  const notes = [];
  const arity = [];
  const missing = [];
  const extra = [];

  let src;
  try {
    src = fs.readFileSync(filePath, 'utf8');
  } catch (e) {
    notes.push('文件不存在或读不到：' + String(filePath));
    return { ok: false, notes, arity, missing, extra, label: String(filePath) };
  }

  const r = checkApiSpecSource(src, spec, String(filePath));
  return {
    ok: r.ok,
    notes: r.notes,
    arity: r.arity,
    missing: r.missing,
    extra: r.extra,
    label: r.label,
  };
}

// ---------------------------------------------------------------------------
// formatApiSpec —— 把结果格式化成一行可读文本
// ---------------------------------------------------------------------------

export function formatApiSpec(result) {
  if (!result || typeof result !== 'object') return '（无结果）';
  const parts = [];
  parts.push(result.ok ? 'OK' : 'FAIL');
  if (result.label) parts.push(String(result.label));

  if (Array.isArray(result.missing) && result.missing.length) {
    parts.push('缺导出: ' + result.missing.join(','));
  }
  if (Array.isArray(result.arity) && result.arity.length) {
    const bits = result.arity.map((a) => {
      if (a.firstDiff === 0 && a.expected !== a.actual) {
        return a.name + ' 参数个数 ' + a.actual + '≠' + a.expected;
      }
      if (a.firstDiff === 0) {
        return a.name + ' 第1个参数名不符（期望 ' + (a.expectedParams && a.expectedParams[0]) + '，实际 ' + (a.actualParams && a.actualParams[0]) + '）';
      }
      return a.name + ' 第' + (a.firstDiff + 1) + '个参数不符';
    });
    parts.push('签名: ' + bits.join('; '));
  }
  if (Array.isArray(result.notes) && result.notes.length) {
    parts.push('说明: ' + result.notes.join('; '));
  }
  return parts.join(' | ');
}

// ---------------------------------------------------------------------------
// emitSpecSource / emitSpecFile —— 从源码生成契约草稿
// ---------------------------------------------------------------------------

export function emitSpecSource(src) {
  const parsed = parseExports(src);
  const exports = parsed.list
    .filter((e) => e.kind !== 'default')
    .map((e) => {
      const item = { name: e.name };
      if (Array.isArray(e.params)) item.params = e.params.slice();
      return item;
    });
  const spec = { exports };
  const notes = parsed.notes.slice();
  if (looksLikeMarkdown(src)) notes.push('源码看起来像 markdown，不是 JS 模块');
  return {
    draft: true,
    spec,
    notes,
    source: JSON.stringify(spec, null, 2),
  };
}

export function emitSpecFile(filePath) {
  let src;
  try {
    src = fs.readFileSync(filePath, 'utf8');
  } catch (e) {
    return {
      draft: true,
      spec: { exports: [] },
      notes: ['文件不存在或读不到：' + String(filePath)],
      source: JSON.stringify({ exports: [] }, null, 2),
      filePath: String(filePath),
    };
  }
  const r = emitSpecSource(src);
  return { ...r, filePath: String(filePath) };
}