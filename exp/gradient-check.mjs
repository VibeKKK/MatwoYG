#!/usr/bin/env node
// 梯度检查：尺子必须能把空壳和真实现分开。
//
// 判官如果对空壳也给满分，它测的是形状，不是行为 —— 这种尺子不能算真值。
// 每个矿脉目录放一份 gradient.json：{ref,total,stub,at,by}
// 用法：node exp/gradient-check.mjs [--json]
// 退出码：0 全部有梯度 / 4 有「无梯度」或「未记录」
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const MINES = path.join(ROOT, 'dispatch', 'mines');

export function check() {
  const rows = [];
  if (!fs.existsSync(MINES)) return rows;
  for (const id of fs.readdirSync(MINES).sort()) {
    const dir = path.join(MINES, id);
    if (!fs.statSync(dir).isDirectory()) continue;
    const f = path.join(dir, 'gradient.json');
    if (!fs.existsSync(f)) {
      rows.push({ id, verdict: '未记录', detail: '没有 gradient.json —— 无法证明能分开空壳与实现' });
      continue;
    }
    let g;
    try {
      g = JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch (e) {
      rows.push({ id, verdict: '未记录', detail: 'gradient.json 解析失败：' + e.message });
      continue;
    }
    const total = Number(g.total);
    const stub = Number(g.stub);
    if (!Number.isFinite(total) || !Number.isFinite(stub)) {
      rows.push({ id, verdict: '未记录', detail: 'gradient.json 缺 total/stub 数字' });
      continue;
    }
    if (stub >= total) rows.push({ id, verdict: '无梯度', detail: '空壳 ' + stub + '/' + total + ' —— 测的是形状，不是行为' });
    else rows.push({ id, verdict: '有梯度', detail: '参考 ' + g.ref + '/' + total + ' · 空壳 ' + stub + '/' + total });
  }
  return rows;
}

export function format(rows) {
  const bad = rows.filter((r) => r.verdict !== '有梯度');
  const lines = rows.map((r) => '  ' + (r.verdict === '有梯度' ? '✓' : '✗') + ' ' + r.id + '　' + r.verdict + '　' + r.detail);
  lines.push('');
  lines.push(bad.length === 0
    ? '全部 ' + rows.length + ' 把尺子都有梯度（空壳拿不到满分）'
    : rows.length + ' 把尺子里 ' + bad.length + ' 把不能证明梯度：' + bad.map((r) => r.id + '（' + r.verdict + '）').join('、'));
  return lines.join('\n');
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const rows = check();
  if (process.argv.includes('--json')) console.log(JSON.stringify(rows));
  else console.log(format(rows));
  process.exit(rows.some((r) => r.verdict !== '有梯度') ? 4 : 0);
}
