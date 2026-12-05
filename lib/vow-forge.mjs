// VOW 的锻造炉：把 lib/vow.mjs 解析出来的「可判条目」变成能跑的断言文件。
//
// 纪律（和 judge 同一条）：能机械判的才铸，铸不出来的如实标 skeleton，绝不生成一条「永远通过」的空断言
// 充当判官 —— 那是把失败判成成功的标准姿势。
//
// 现状覆盖：
//   count / existence   → 铸成「文件总数等于/不少于 N」（N 从愿望里的数字取，没有就只断言「至少有一个」）
//   group / partition   → 铸成「同一个文件名不许出现在两个分组里」
//   filter / subset     → 铸成「被排除的那些名字一个都不许在结果里」
//   cite / existence    → 铸成「愿望里点名的路径必须存在」（skeleton：路径要人给）
//   rename / order / idempotent → skeleton（需要知道目标命名/排序规则/怎么"再跑一次"）
import fs from 'node:fs';
import path from 'node:path';

export const FORGE_CONTRACT = 'atwo-vow-forge/1';

function walk (dir, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}

function numbersIn (text) {
  const found = [];
  const s = String(text || '');
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] >= '0' && s[i] <= '9') {
      let j = i;
      while (j < s.length && s[j] >= '0' && s[j] <= '9') j += 1;
      found.push(Number(s.slice(i, j)));
      i = j - 1;
    }
  }
  return found;
}

// 生成一个断言块（字符串）。返回 { code, forged }。
function blockFor (item, opts) {
  const root = opts.root;
  const nums = numbersIn(item.text);
  const seq = opts.seq || 1;
  const kind = item.kind || '';
  const rule = item.rule || '';

  // 判据挂在 rule 上（rule 是 vow.mjs 的规则 id：number/group/filter/rename/order/idempotent/cite）
  if (rule === 'count' || rule === 'number' || kind === 'threshold' || kind === 'existence') {
    const n = nums.length ? nums[0] : null;
    const cmp = n === null ? '> 0' : '=== ' + n;
    return {
      forged: true,
      code: `test(${JSON.stringify(item.text.slice(0, 40))}, () => {
  const all = walkAt(String.raw\`${root}\`);
  assert.ok(all.length ${cmp}, '期望 ${n === null ? '至少 1 个' : n + ' 个'}文件，实得 ' + all.length);
});`,
    };
  }

  if (rule === 'group' || kind === 'partition') {
    return {
      forged: true,
      code: `test(${JSON.stringify(item.text.slice(0, 40))}, () => {
  const all = walkAt(String.raw\`${root}\`);
  const seen = new Map();
  for (const f of all) {
    const base = f.split(/[\\\\/]/).pop();
    if (!seen.has(base)) seen.set(base, []);
    seen.get(base).push(f);
  }
  const dup = [...seen].filter(([, v]) => v.length > 1);
  assert.deepEqual(dup.map(([k]) => k), [], '这些文件名出现在多处：' + dup.map(([k]) => k).join(','));
});`,
    };
  }

  if (rule === 'filter' || kind === 'subset') {
    const banned = (item.params && item.params.exclude) || opts.exclude || [];
    return {
      forged: true,
      code: `test(${JSON.stringify(item.text.slice(0, 40))}, () => {
  const all = walkAt(String.raw\`${root}\`).map((f) => f.split(/[\\\\/]/).pop());
  const banned = ${JSON.stringify(banned)};
  const hit = all.filter((n) => banned.includes(n));
  assert.deepEqual(hit, [], '不该出现却被保留了：' + hit.join(','));
});`,
    };
  }

  // 需要人给参数 / 需要知道怎么「再跑一次」
  const label = rule || kind || 'unknown';
  return {
    forged: false,
    code: `test.skip(${JSON.stringify('#' + seq + ' ' + item.text.slice(0, 40))} + ${JSON.stringify('（skeleton：' + label + ' 需要人给目标）')}, () => {});
// TODO ${label}: ${item.text}`,
  };
}

export function forge (wish, opts = {}) {
  const root = path.resolve(opts.root || process.cwd());
  const items = Array.isArray(wish) ? wish : (wish && wish.items) || [];
  const blocks = [];
  const forged = [];
  const skeleton = [];
  for (const item of items) {
    const b = blockFor(item, { ...opts, root, seq: blocks.length + 1 });
    blocks.push(b.code);
    (b.forged ? forged : skeleton).push(item.rule || item.kind || '');
  }
  const header = `// 由 atwo vow forge 生成（${FORGE_CONTRACT}）：${forged.length} 条可机械判、${skeleton.length} 条 skeleton
// 生成的判官与手写判官同权：空壳/坏树必须红。
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';

function walkAt (dir, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue; // 隐藏目录（含 forge 自己的产物 .vow）不算待整理对象
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkAt(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}
`;
  return {
    contract: FORGE_CONTRACT,
    root,
    forged: forged.length,
    skeleton: skeleton.length,
    unjudgeable: (wish && wish.unjudgeable) || [],
    text: header + '\n' + blocks.join('\n\n') + '\n',
    items: items.map((i, n) => ({ kind: i.kind, text: i.text, forged: n < items.length })),
  };
}

export function writeForged (result, outDir, name = 'vow-forged.test.mjs') {
  fs.mkdirSync(outDir, { recursive: true });
  const p = path.join(outDir, name);
  fs.writeFileSync(p, result.text);
  return p;
}
