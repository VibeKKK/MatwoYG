import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { record, list, formatRecord, formatList, DECISION_CONTRACT, REL } from '../lib/decision.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-decide-'));
const good = (o = {}) => Object.assign({ title: '用内联原文代替逼小模型读源码', picked: '--inline-files', why: '假锚比没锚更坏', basis: { kind: 'test', ref: '8/8' }, rejected: [{ option: '逼它写行号', why: '会编' }] }, o);

test('记一条成功：落盘 ndjson、id 稳定', () => {
  const d = tmp();
  const r = record(d, good());
  assert.equal(r.ok, true);
  assert.equal(r.id.startsWith('d-'), true);
  const raw = fs.readFileSync(path.join(d, REL), 'utf8').trim().split(/\r?\n/);
  assert.equal(raw.length, 1);
  assert.equal(JSON.parse(raw[0]).contract, DECISION_CONTRACT);
  assert.equal(record(d, good()).ok, true);
});

test('标题太短拒（决策要能被一句话说清）', () => {
  const r = record(tmp(), good({ title: '改一下' }));
  assert.equal(r.ok, false);
  assert.equal(r.exit, 2);
});

test('没 pick 拒', () => {
  const r = record(tmp(), good({ picked: '' }));
  assert.equal(r.ok, false);
});

test('凭据类型不在白名单拒', () => {
  const r = record(tmp(), good({ basis: { kind: '感觉', ref: '直觉' } }));
  assert.equal(r.ok, false);
  assert.equal(/preference/.test(r.reason), true);
});

test('凭据没内容拒', () => {
  const r = record(tmp(), good({ basis: { kind: 'command', ref: '' } }));
  assert.equal(r.ok, false);
});

test('否决项没写理由拒（只记否决不记理由是假装没考虑过）', () => {
  const r = record(tmp(), good({ rejected: [{ option: '方案B', why: '' }] }));
  assert.equal(r.ok, false);
  assert.equal(/方案B/.test(r.reason), true);
});

test('list 空账本不抛错', () => {
  const l = list(tmp());
  assert.equal(l.ok, true);
  assert.equal(l.empty, true);
  assert.equal(formatList(l).indexOf('空的') >= 0, true);
});

test('list 读回并单独计数坏行', () => {
  const d = tmp();
  record(d, good({ title: '第一条决策内容' }));
  fs.appendFileSync(path.join(d, REL), 'this is not json' + String.fromCharCode(10) + '{"contract":"other/1"}' + String.fromCharCode(10), 'utf8');
  const l = list(d, { limit: 5 });
  assert.equal(l.total, 1);
  assert.equal(l.bad, 2);
  assert.equal(/2 行读不出来/.test(formatList(l)), true);
});

test('只追加：源码里不许出现 writeFileSync 覆盖账本', () => {
  const src = fs.readFileSync(path.resolve(import.meta.dirname, '../lib/decision.mjs'), 'utf8');
  assert.equal(src.includes('appendFileSync'), true);
  assert.equal(/writeFileSync\([^)]*REL/.test(src), false);
});

test('展示用本地时间（账本存 UTC）', () => {
  const d = tmp();
  record(d, good());
  const l = list(d);
  const line = formatList(l);
  const utc = l.rows[0].at.slice(0, 13).replace('T', ' ');
  // 允许与 UTC 相同（本地就是 UTC 时），但绝不允许把 UTC 时间原样当本地时间印出来而不换算
  assert.equal(line.includes(utc) && new Date().getTimezoneOffset() !== 0, false);
});