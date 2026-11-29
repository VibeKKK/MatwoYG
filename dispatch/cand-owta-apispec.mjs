import fs from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------------------
// 内部工具
// ---------------------------------------------------------------------------

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// 从源码里抽取 export 声明。返回 [{ name, params }]。
// 支持：
//   export function name(a, b) {}
//   export async function name(a, b) {}
//   export const name = (a, b) => {}
//   export const name = function (a, b) {}
//   export const name = async (a, b) => {}
//   export { a, b as c }
//   export default ...
// 参数解析：取括号内顶层逗号分隔的标识符（去掉默认值/解构/rest 的修饰）。
function parseExports(source) {
  const list = [];
  const seen = new Set();
  const text = String(source == null ? '' : source);

  const push = (name, params) => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    list.push({ name, params: params || [] });
  };

  const splitParams = (raw) => {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return [];
    const out = [];
    let depth = 0;
    let cur = '';
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') depth--;
      if (ch === ',' && depth === 0) {
        out.push(cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) out.push(cur);
    return out.map((p) => {
      let t = p.trim();
      if (!t) return '';
      // 去掉默认值
      const eq = t.indexOf('=');
      if (eq >= 0) t = t.slice(0, eq).trim();
      // rest
      if (t.startsWith('...')) t = t.slice(3).trim();
      // 解构：{ a, b } / [a, b] —— 取整体作为名字（保持稳定）
      if (t.startsWith('{') || t.startsWith('[')) return t;
      // 类型注解（TS 风格）: name: Type
      const colon = t.indexOf(':');
      if (colon >= 0) t = t.slice(0, colon).trim();
      return t;
    }).filter((x) => x.length > 0);
  };

  // 1) export [async] function name(...)
  {
    const re = /export\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/g;
    let m;
    while ((m = re.exec(text))) push(m[1], splitParams(m[2]));
  }

  // 2) export const/let/var name = (async)? (params) => ...
  {
    const re = /export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(([^)]*)\)\s*=>/g;
    let m;
    while ((m = re.exec(text))) push(m[1], splitParams(m[2]));
  }

  // 3) export const name = (async)? function (params)
  {
    const re = /export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?function\s*\*?\s*[A-Za-z_$\w]*\s*\(([^)]*)\)/g;
    let m;
    while ((m = re.exec(text))) push(m[1], splitParams(m[2]));
  }

  // 4) export const name = singleArg => ...
  {
    const re = /export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?([A-Za-z_$][\w$]*)\s*=>/g;
    let m;
    while ((m = re.exec(text))) push(m[1], [m[2]]);
  }

  // 5) export { a, b as c }
  {
    const re = /export\s*\{([^}]*)\}/g;
    let m;
    while ((m = re.exec(text))) {
      const body = m[1];
      for (const part of body.split(',')) {
        const t = part.trim();
        if (!t) continue;
        const asMatch = /\bas\s+([A-Za-z_$][\w$]*)$/.exec(t);
        const name = asMatch ? asMatch[1] : t.split(/\s+/)[0];
        if (name && /^[A-Za-z_$][\w$]*$/.test(name)) push(name, []);
      }
    }
  }

  return { list };
}

// 校验契约形状。返回 { ok, notes, exports }。
function validateSpec(spec) {
  const notes = [];
  if (!isPlainObject(spec)) {
    notes.push('契约必须是对象');
    return { ok: false, notes, exports: [] };
  }
  if (!('exports' in spec)) {
    notes.push('契约没写 exports');
    return { ok: false, notes, exports: [] };
  }
  if (!Array.isArray(spec.exports)) {
    notes.push('exports 必须是数组');
    return { ok: false, notes, exports: [] };
  }
  if (spec.exports.length === 0) {
    notes.push('exports 是空数组，等于没给契约');
    return { ok: false, notes, exports: [] };
  }
  const out = [];
  let ok = true;
  for (let i = 0; i < spec.exports.length; i++) {
    const e = spec.exports[i];
    if (!isPlainObject(e)) {
      notes.push('exports[' + i + '] 必须是对象');
      ok = false;
      continue;
    }
    if (typeof e.name !== 'string' || !e.name) {
      notes.push('exports[' + i + '].name 必须是非空字符串');
      ok = false;
      continue;
    }
    if ('params' in e && e.params !== undefined) {
      if (!Array.isArray(e.params)) {
        notes.push('exports[' + i + '].params 必须是数组');
        ok = false;
        continue;
      }
      for (let j = 0; j < e.params.length; j++) {
        if (typeof e.params[j] !== 'string') {
          notes.push('exports[' + i + '].params[' + j + '] 必须是字符串');
          ok = false;
        }
      }
    } else {
      notes.push('exports[' + i + '] 未给 params，签名未校验');
    }
    out.push({ name: e.name, params: Array.isArray(e.params) ? e.params.slice() : undefined });
  }
  return { ok, notes, exports: out };
}

// 对源码 + 契约做校验。source 是源码字符串，spec 是契约对象，label 用于提示。
function checkApiSpecSource(source, spec, label) {
  const where = label || '<source>';
  const v = validateSpec(spec);
  const notes = v.notes.slice();
  const result = {
    ok: false,
    file: where,
    notes,
    missing: [],
    extra: [],
    arity: [],
    parsed: [],
  };

  if (!v.ok) {
    return result;
  }

  const parsed = parseExports(source).list;
  result.parsed = parsed;
  const byName = new Map(parsed.map((e) => [e.name, e]));

  for (const want of v.exports) {
    const got = byName.get(want.name);
    if (!got) {
      result.missing.push(want.name);
      continue;
    }
    if (want.params === undefined) continue;
    const wantP = want.params;
    const gotP = got.params || [];
    if (wantP.length !== gotP.length) {
      result.arity.push({
        name: want.name,
        expected: wantP.slice(),
        actual: gotP.slice(),
        firstDiff: firstDiffIndex(wantP, gotP),
        reason: '参数个数不一致',
      });
      continue;
    }
    const fd = firstDiffIndex(wantP, gotP);
    if (fd >= 0) {
      result.arity.push({
        name: want.name,
        expected: wantP.slice(),
        actual: gotP.slice(),
        firstDiff: fd,
        reason: '第 ' + (fd + 1) + ' 个参数名不一致',
      });
    }
  }

  // 契约里没列、源码里有的导出，记为 extra（不致命，但留痕）
  const wanted = new Set(v.exports.map((e) => e.name));
  for (const p of parsed) {
    if (!wanted.has(p.name)) result.extra.push(p.name);
  }

  result.ok = result.missing.length === 0 && result.arity.length === 0;
  return result;
}

function firstDiffIndex(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return i;
  }
  return a.length === b.length ? -1 : n;
}

// 对文件路径 + 契约做校验。
function checkApiSpec(filePath, spec) {
  const notes = [];
  let source;
  try {
    source = fs.readFileSync(filePath, 'utf8');
  } catch (e) {
    notes.push('文件不存在或读不到：' + filePath);
    return {
      ok: false,
      file: filePath,
      notes,
      missing: [],
      extra: [],
      arity: [],
      parsed: [],
    };
  }
  const r = checkApiSpecSource(source, spec, filePath);
  if (notes.length) r.notes = notes.concat(r.notes);
  return r;
}

// 把校验结果格式化成一行可读文本。
function formatApiSpec(result) {
  if (!result || typeof result !== 'object') return '无结果';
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
    const a = result.arity.map((x) => {
      const exp = (x.expected || []).join(',');
      const act = (x.actual || []).join(',');
      return x.name + ' 期望(' + exp + ') 实际(' + act + ') 首个差异@' + x.firstDiff;
    });
    parts.push('arity: ' + a.join(' | '));
  }
  if (Array.isArray(result.extra) && result.extra.length) {
    parts.push('extra: ' + result.extra.join(','));
  }
  return parts.join('  ');
}

// 从源码生成一份 draft 契约（名字 + 参数，未人工确认）。
function emitSpecSource(source) {
  const parsed = parseExports(source).list;
  const exports = parsed.map((e) => ({ name: e.name, params: e.params.slice() }));
  return {
    draft: true,
    exports,
    source: JSON.stringify({ exports }, null, 2),
  };
}

// 从源码文件生成 draft 契约并写到目标文件。
function emitSpecFile(srcPath, outPath) {
  let source = '';
  try {
    source = fs.readFileSync(srcPath, 'utf8');
  } catch (e) {
    return { draft: true, ok: false, error: '读不到源文件：' + srcPath, exports: [] };
  }
  const spec = emitSpecSource(source);
  if (outPath) {
    try {
      fs.writeFileSync(outPath, spec.source, 'utf8');
    } catch (e) {
      return { ...spec, ok: false, error: '写不到目标文件：' + outPath };
    }
  }
  return { ...spec, ok: true };
}

export {
  parseExports,
  validateSpec,
  checkApiSpecSource,
  checkApiSpec,
  formatApiSpec,
  emitSpecSource,
  emitSpecFile,
};