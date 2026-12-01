import fs from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------------------
// 内部工具
// ---------------------------------------------------------------------------

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// 从源码里粗略抽取 export 声明：export function / export const / export let /
// export class / export { a, b } / export default。只做形状级解析，不做完整 AST。
function extractExports(src) {
  const out = [];
  if (typeof src !== 'string') return out;
  const text = src;

  // export function name(a, b) / export async function name(...)
  const fnRe = /export\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/g;
  let m;
  while ((m = fnRe.exec(text))) {
    out.push({ name: m[1], params: splitParams(m[2]) });
  }

  // export const name = (a, b) => ... / export const name = function(a,b) / export const name = async (a,b) =>
  const constFnRe = /export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\s*\*?\s*[A-Za-z_$]*\s*)?\(([^)]*)\)\s*(?:=>|\{)/g;
  while ((m = constFnRe.exec(text))) {
    out.push({ name: m[1], params: splitParams(m[2]) });
  }

  // export const name = singleArg => ...  (单参数无括号)
  const arrowSingleRe = /export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?([A-Za-z_$][\w$]*)\s*=>/g;
  while ((m = arrowSingleRe.exec(text))) {
    out.push({ name: m[1], params: [m[2]] });
  }

  // export class Name
  const classRe = /export\s+class\s+([A-Za-z_$][\w$]*)/g;
  while ((m = classRe.exec(text))) {
    out.push({ name: m[1], params: [] });
  }

  // export { a, b as c }
  const namedRe = /export\s*\{([^}]*)\}/g;
  while ((m = namedRe.exec(text))) {
    const body = m[1];
    for (const part of body.split(',')) {
      const p = part.trim();
      if (!p) continue;
      const asMatch = /\bas\s+([A-Za-z_$][\w$]*)$/.exec(p);
      const name = asMatch ? asMatch[1] : p.split(/\s+/)[0];
      if (name && /^[A-Za-z_$][\w$]*$/.test(name)) {
        out.push({ name, params: [] });
      }
    }
  }

  // export default function name(...) / export default function(...)
  const defFnRe = /export\s+default\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)?\s*\(([^)]*)\)/g;
  while ((m = defFnRe.exec(text))) {
    out.push({ name: m[1] || 'default', params: splitParams(m[2]) });
  }

  // 去重（同名保留第一次出现）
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
    // 解构参数：{a, b} / [a, b] 保留原样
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
    else if (/^[-*+]\s/.test(t)) mdHits++;
    else if (/^\d+\.\s/.test(t)) mdHits++;
    if (/\b(export|import|function|const|let|var|class|return)\b/.test(t)) codeHits++;
  }
  return mdHits > 0 && codeHits === 0;
}

// ---------------------------------------------------------------------------
// validateSpec —— 校验契约对象本身的形状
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
  if (!Array.isArray(spec.exports)) {
    errors.push('exports 必须是数组，实际是 ' + typeof spec.exports);
    return { ok: false, notes, errors };
  }
  if (spec.exports.length === 0) {
    errors.push('exports 是空数组，等于没给契约');
    return { ok: false, notes, errors };
  }

  for (let i = 0; i < spec.exports.length; i++) {
    const e = spec.exports[i];
    const where = 'exports[' + i + ']';
    if (!isPlainObject(e)) {
      errors.push(where + ' 必须是对象');
      continue;
    }
    if (typeof e.name !== 'string' || !e.name) {
      errors.push(where + '.name 必须是字符串');
      continue;
    }
    if ('params' in e && e.params !== undefined) {
      if (!Array.isArray(e.params)) {
        errors.push(where + '.params 必须是数组');
        continue;
      }
      for (let j = 0; j < e.params.length; j++) {
        if (typeof e.params[j] !== 'string') {
          errors.push(where + '.params[' + j + '] 必须是字符串');
        }
      }
    } else {
      notes.push(where + ' (' + e.name + ') 未给 params，签名未校验');
    }
  }

  return { ok: errors.length === 0, notes, errors };
}

// ---------------------------------------------------------------------------
// parseExports —— 从源码文本解析导出
// ---------------------------------------------------------------------------
export function parseExports(src) {
  const list = extractExports(src);
  return { list };
}

// ---------------------------------------------------------------------------
// checkApiSpecSource —— 对源码文本 + 契约做校验
// ---------------------------------------------------------------------------
export function checkApiSpecSource(src, spec, label) {
  const notes = [];
  const arity = [];
  const missing = [];
  const extra = [];

  const v = validateSpec(spec);
  if (!v.ok) {
    for (const e of v.errors) notes.push(e);
    for (const n of v.notes) notes.push(n);
    return { ok: false, notes, arity, missing, extra, label };
  }
  for (const n of v.notes) notes.push(n);

  if (typeof src !== 'string') {
    notes.push('源码不是字符串，无法解析');
    return { ok: false, notes, arity, missing, extra, label };
  }

  if (looksLikeMarkdown(src)) {
    notes.push('源码看起来是 markdown 文档，不是 .mjs 代码');
    return { ok: false, notes, arity, missing, extra, label };
  }

  const parsed = extractExports(src);
  const byName = new Map();
  for (const e of parsed) byName.set(e.name, e);

  for (const want of spec.exports) {
    const got = byName.get(want.name);
    if (!got) {
      missing.push(want.name);
      continue;
    }
    if (!Array.isArray(want.params)) continue; // 未给 params，跳过签名校验
    const wantParams = want.params;
    const gotParams = got.params || [];
    if (wantParams.length !== gotParams.length) {
      arity.push({
        name: want.name,
        expected: wantParams.slice(),
        actual: gotParams.slice(),
        firstDiff: firstDiffIndex(wantParams, gotParams),
        reason: 'arity',
      });
      continue;
    }
    const diff = firstDiffIndex(wantParams, gotParams);
    if (diff >= 0) {
      arity.push({
        name: want.name,
        expected: wantParams.slice(),
        actual: gotParams.slice(),
        firstDiff: diff,
        reason: 'name',
      });
    }
  }

  // 契约里没列、源码里有的导出，记为 extra（不判失败，只留痕）
  const wanted = new Set(spec.exports.map((e) => e.name));
  for (const e of parsed) {
    if (!wanted.has(e.name)) extra.push(e.name);
  }

  const ok = missing.length === 0 && arity.length === 0;
  return { ok, notes, arity, missing, extra, label };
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
// checkApiSpec —— 读文件 + 校验
// ---------------------------------------------------------------------------
export function checkApiSpec(filePath, spec) {
  const notes = [];
  const arity = [];
  const missing = [];
  const extra = [];
  const label = filePath;

  let src;
  try {
    src = fs.readFileSync(filePath, 'utf8');
  } catch (e) {
    notes.push('文件不存在或读不到：' + filePath);
    return { ok: false, notes, arity, missing, extra, label };
  }

  const r = checkApiSpecSource(src, spec, label);
  return r;
}

// ---------------------------------------------------------------------------
// formatApiSpec —— 把结果格式化成一行可读文本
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
  if (result.label) parts.push(String(result.label));
  if (Array.isArray(result.missing) && result.missing.length) {
    parts.push('missing=' + result.missing.join(','));
  }
  if (Array.isArray(result.arity) && result.arity.length) {
    const desc = result.arity.map((a) => {
      const exp = (a.expected || []).join(',');
      const act = (a.actual || []).join(',');
      const fd = a.firstDiff;
      return a.name + ' 期望(' + exp + ') 实际(' + act + ')' + (fd >= 0 ? ' 首个差异@' + fd : '');
    });
    parts.push('arity=[' + desc.join('; ') + ']');
  }
  if (Array.isArray(result.extra) && result.extra.length) {
    parts.push('extra=' + result.extra.join(','));
  }
  if (Array.isArray(result.notes) && result.notes.length) {
    parts.push('notes=' + result.notes.join(' | '));
  }
  return parts.join('  ');
}

// ---------------------------------------------------------------------------
// emitSpecSource —— 从源码生成契约草稿
// ---------------------------------------------------------------------------
export function emitSpecSource(src) {
  const parsed = extractExports(src);
  const exports = parsed.map((e) => ({ name: e.name, params: e.params.slice() }));
  const spec = { exports };
  return {
    draft: true,
    spec,
    source: JSON.stringify(spec, null, 2),
  };
}

// ---------------------------------------------------------------------------
// emitSpecFile —— 从源码文件生成契约草稿并写盘
// ---------------------------------------------------------------------------
export function emitSpecFile(filePath, outPath) {
  let src;
  try {
    src = fs.readFileSync(filePath, 'utf8');
  } catch (e) {
    return { draft: true, ok: false, error: '文件不存在或读不到：' + filePath };
  }
  const r = emitSpecSource(src);
  if (outPath) {
    try {
      fs.writeFileSync(outPath, r.source, 'utf8');
    } catch (e) {
      return { draft: true, ok: false, error: '写入失败：' + outPath, spec: r.spec };
    }
  }
  return { draft: true, ok: true, spec: r.spec, source: r.source, outPath: outPath || null };
}