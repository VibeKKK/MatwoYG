import fs from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------------------
// 内部工具
// ---------------------------------------------------------------------------

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// 从源码里粗略抽取 export 声明：export function / export const / export let /
// export var / export class / export { a, b } / export default
function extractExportDecls(src) {
  const out = [];
  if (typeof src !== 'string') return out;
  const text = src;

  // export function name(a, b) / export async function name(...)
  const fnRe = /export\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/g;
  let m;
  while ((m = fnRe.exec(text)) !== null) {
    out.push({ name: m[1], params: splitParams(m[2]), kind: 'function' });
  }

  // export const name = (a, b) => ... / export const name = function(a,b) / export const name = async (a,b) =>
  const constRe = /export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\s*\*?\s*[A-Za-z_$]*\s*)?\(([^)]*)\)/g;
  while ((m = constRe.exec(text)) !== null) {
    out.push({ name: m[1], params: splitParams(m[2]), kind: 'const' });
  }

  // export const name = singleArg => ...  (单参数无括号)
  const arrowSingleRe = /export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?([A-Za-z_$][\w$]*)\s*=>/g;
  while ((m = arrowSingleRe.exec(text)) !== null) {
    if (!out.some((e) => e.name === m[1])) {
      out.push({ name: m[1], params: [m[2]], kind: 'const' });
    }
  }

  // export class Name
  const classRe = /export\s+class\s+([A-Za-z_$][\w$]*)/g;
  while ((m = classRe.exec(text)) !== null) {
    out.push({ name: m[1], params: [], kind: 'class' });
  }

  // export { a, b as c }
  const listRe = /export\s*\{([^}]*)\}/g;
  while ((m = listRe.exec(text)) !== null) {
    const body = m[1];
    for (const piece of body.split(',')) {
      const p = piece.trim();
      if (!p) continue;
      const asMatch = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(p);
      const name = asMatch ? asMatch[2] : p;
      if (!/^[A-Za-z_$][\w$]*$/.test(name)) continue;
      if (!out.some((e) => e.name === name)) {
        out.push({ name, params: null, kind: 'list' });
      }
    }
  }

  // export default
  if (/export\s+default\b/.test(text)) {
    if (!out.some((e) => e.name === 'default')) {
      out.push({ name: 'default', params: null, kind: 'default' });
    }
  }

  return out;
}

function splitParams(raw) {
  if (typeof raw !== 'string') return [];
  const s = raw.trim();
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
    // 解构参数：{a, b} / [a, b] —— 保留原文
    return t;
  });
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
    if (/^#{1,6}\s+\S/.test(t)) mdHits++;
    else if (/^```/.test(t)) mdHits++;
    else if (/^[-*+]\s+\S/.test(t)) mdHits++;
    else if (/^\d+\.\s+\S/.test(t)) mdHits++;
    if (/\b(export|import|function|const|let|var|class|return)\b/.test(t)) codeHits++;
  }
  return mdHits > 0 && codeHits === 0;
}

// ---------------------------------------------------------------------------
// parseExports
// ---------------------------------------------------------------------------

export function parseExports(src) {
  const list = extractExportDecls(src);
  return { list };
}

// ---------------------------------------------------------------------------
// validateSpec —— 契约自身的格式校验
// ---------------------------------------------------------------------------

export function validateSpec(spec) {
  const notes = [];
  const errors = [];

  if (spec === null || spec === undefined) {
    notes.push('契约必须是对象，当前是 ' + String(spec));
    return { ok: false, notes, errors: notes.slice() };
  }
  if (!isPlainObject(spec)) {
    notes.push('契约必须是对象，当前是 ' + (Array.isArray(spec) ? 'array' : typeof spec));
    return { ok: false, notes, errors: notes.slice() };
  }
  if (!('exports' in spec)) {
    notes.push('契约没写 exports 字段');
    return { ok: false, notes, errors: notes.slice() };
  }
  if (!Array.isArray(spec.exports)) {
    notes.push('exports 必须是数组，当前是 ' + (spec.exports === null ? 'null' : typeof spec.exports));
    return { ok: false, notes, errors: notes.slice() };
  }
  if (spec.exports.length === 0) {
    notes.push('exports 是空数组，等于没给契约');
    return { ok: false, notes, errors: notes.slice() };
  }

  for (let i = 0; i < spec.exports.length; i++) {
    const e = spec.exports[i];
    const at = 'exports[' + i + ']';
    if (!isPlainObject(e)) {
      notes.push(at + ' 必须是对象');
      continue;
    }
    if (typeof e.name !== 'string' || !e.name) {
      notes.push(at + '.name 必须是非空字符串');
      continue;
    }
    if ('params' in e && e.params !== undefined) {
      if (!Array.isArray(e.params)) {
        notes.push(at + '.params 必须是数组');
        continue;
      }
      for (let j = 0; j < e.params.length; j++) {
        if (typeof e.params[j] !== 'string') {
          notes.push(at + '.params[' + j + '] 必须是字符串');
        }
      }
    } else {
      notes.push(at + ' 未给 params，签名未校验');
    }
  }

  const ok = notes.length === 0;
  return { ok, notes, errors: notes.slice() };
}

// ---------------------------------------------------------------------------
// checkApiSpecSource —— 对源码字符串做契约校验
// ---------------------------------------------------------------------------

export function checkApiSpecSource(src, spec, label) {
  const where = label || '<source>';
  const notes = [];
  const arity = [];
  const missing = [];
  const extra = [];

  const v = validateSpec(spec);
  if (!v.ok) {
    return {
      ok: false,
      file: where,
      notes: v.notes,
      arity,
      missing,
      extra,
      parsed: [],
    };
  }

  if (typeof src !== 'string') {
    notes.push(where + ' 源码不是字符串');
    return { ok: false, file: where, notes, arity, missing, extra, parsed: [] };
  }

  if (looksLikeMarkdown(src)) {
    notes.push(where + ' 看起来是 markdown 文档，不是可执行 .mjs 源码');
    return { ok: false, file: where, notes, arity, missing, extra, parsed: [] };
  }

  const parsed = extractExportDecls(src);
  const byName = new Map();
  for (const p of parsed) byName.set(p.name, p);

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
        firstDiff: firstDiffIndex(wantParams, gotParams),
        expectedParams: wantParams.slice(),
        actualParams: gotParams.slice(),
      });
      continue;
    }
    const fd = firstDiffIndex(wantParams, gotParams);
    if (fd >= 0) {
      arity.push({
        name: want.name,
        expected: wantParams.length,
        actual: gotParams.length,
        firstDiff: fd,
        expectedParams: wantParams.slice(),
        actualParams: gotParams.slice(),
      });
    }
  }

  // 额外导出（契约没列但源码有）—— 只记录，不判失败
  const wanted = new Set(spec.exports.map((e) => e.name));
  for (const p of parsed) {
    if (!wanted.has(p.name)) extra.push(p.name);
  }

  const ok = missing.length === 0 && arity.length === 0 && notes.length === 0;
  return { ok, file: where, notes, arity, missing, extra, parsed };
}

function firstDiffIndex(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return i;
  }
  if (a.length !== b.length) return n;
  return -1;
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
    return { ok: false, file: String(filePath), notes, arity, missing, extra, parsed: [] };
  }

  const r = checkApiSpecSource(src, spec, String(filePath));
  return r;
}

// ---------------------------------------------------------------------------
// formatApiSpec —— 把校验结果变成一行可读文本
// ---------------------------------------------------------------------------

export function formatApiSpec(result) {
  if (!result || typeof result !== 'object') {
    return '（无结果）';
  }
  const parts = [];
  if (result.ok) {
    parts.push('OK');
  } else {
    parts.push('FAIL');
  }
  if (result.file) parts.push(String(result.file));

  if (Array.isArray(result.notes) && result.notes.length) {
    parts.push('notes: ' + result.notes.join('; '));
  }
  if (Array.isArray(result.missing) && result.missing.length) {
    parts.push('missing: ' + result.missing.join(','));
  }
  if (Array.isArray(result.arity) && result.arity.length) {
    const desc = result.arity.map((a) => {
      const fd = typeof a.firstDiff === 'number' ? a.firstDiff : -1;
      const exp = Array.isArray(a.expectedParams) ? a.expectedParams.join(',') : '?';
      const act = Array.isArray(a.actualParams) ? a.actualParams.join(',') : '?';
      return a.name + ' 期望(' + exp + ') 实际(' + act + ') 首个差异@' + fd;
    });
    parts.push('arity: ' + desc.join(' | '));
  }
  if (Array.isArray(result.extra) && result.extra.length) {
    parts.push('extra: ' + result.extra.join(','));
  }
  return parts.join('  ');
}

// ---------------------------------------------------------------------------
// emitSpecSource / emitSpecFile —— 从源码生成契约草稿
// ---------------------------------------------------------------------------

export function emitSpecSource(src) {
  const parsed = extractExportDecls(src);
  const exports = parsed.map((p) => {
    const item = { name: p.name };
    if (Array.isArray(p.params)) item.params = p.params.slice();
    return item;
  });
  const spec = { exports };
  return {
    draft: true,
    spec,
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
      source: JSON.stringify({ exports: [] }, null, 2),
      notes: ['文件不存在或读不到：' + String(filePath)],
    };
  }
  const r = emitSpecSource(src);
  return { ...r, file: String(filePath) };
}