import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

export function loadContract(dir) {
  const file = join(dir, 'judge-contract.json');
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (e) {
    throw new Error(`未找到 judge-contract.json: ${file} (${e.code || e.message})`);
  }
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new Error(`judge-contract.json 解析失败: ${file} (${e.message})`);
  }
}

export function validateContract(c) {
  const missing = [];
  if (!c || typeof c !== 'object') {
    throw new Error('合同无效: 不是对象');
  }
  if (typeof c.cases !== 'number' || Number.isNaN(c.cases)) missing.push('cases(数字)');
  if (typeof c.baseline !== 'number' || Number.isNaN(c.baseline) || c.baseline < 0 || c.baseline > 1) {
    missing.push('baseline(0..1)');
  }
  if (typeof c.tolerance !== 'number' || Number.isNaN(c.tolerance)) missing.push('tolerance(数字)');
  if (typeof c.judgeFile !== 'string' || c.judgeFile.length === 0) missing.push('judgeFile(非空字符串)');
  if (missing.length > 0) {
    throw new Error(`合同缺少或非法字段: ${missing.join(', ')}`);
  }
  return true;
}

export function contractDigest(c) {
  return createHash('sha256').update(JSON.stringify(c)).digest('hex').slice(0, 16);
}
