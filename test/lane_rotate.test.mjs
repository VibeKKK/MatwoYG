// test/lane_rotate.test.mjs —— 通道轮转：计数落盘、坏文件兜底、默认关闭、开关生效。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bumpRotate, planLanes, readRotate } from '../lib/lanes.mjs';

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass += 1; console.log('  ✓ ' + name); }
  catch (e) { fail += 1; console.log('  ✗ ' + name + ' — ' + (e && e.message || e)); }
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lanerot-'));
const rotateFile = (cwd) => path.join(cwd, '.atw', 'lane-rotate.json');
const savedRotateEnv = process.env.ATWO_LANE_ROTATE;
function restoreRotateEnv() {
  if (savedRotateEnv === undefined) delete process.env.ATWO_LANE_ROTATE;
  else process.env.ATWO_LANE_ROTATE = savedRotateEnv;
}

console.log('lane-rotate');

t('readRotate：文件不存在时返回 0', () => {
  const cwd = tmp();
  try { fs.unlinkSync(rotateFile(cwd)); } catch {}
  assert.equal(readRotate(cwd), 0);
});

t('bumpRotate：0 → 1 → 2', () => {
  const cwd = tmp();
  assert.equal(readRotate(cwd), 0);
  assert.equal(bumpRotate(cwd), 1);
  assert.equal(readRotate(cwd), 1);
  assert.equal(bumpRotate(cwd), 2);
  assert.equal(readRotate(cwd), 2);
});

t('readRotate：坏 JSON 返回 0，不抛错', () => {
  const cwd = tmp();
  fs.mkdirSync(path.join(cwd, '.atw'), { recursive: true });
  fs.writeFileSync(rotateFile(cwd), 'not json', 'utf8');
  assert.equal(readRotate(cwd), 0);
});

t('readRotate：{"n":"abc"} 返回 0（不是有限数字）', () => {
  const cwd = tmp();
  fs.mkdirSync(path.join(cwd, '.atw'), { recursive: true });
  fs.writeFileSync(rotateFile(cwd), JSON.stringify({ n: 'abc' }), 'utf8');
  assert.equal(readRotate(cwd), 0);
});

t('readRotate：{"n":3} 返回 3', () => {
  const cwd = tmp();
  fs.mkdirSync(path.join(cwd, '.atw'), { recursive: true });
  fs.writeFileSync(rotateFile(cwd), JSON.stringify({ n: 3 }), 'utf8');
  assert.equal(readRotate(cwd), 3);
});

t('默认不设 ATWO_LANE_ROTATE：两次都是 codebuddy 开头，计数不动', () => {
  const cwd = tmp();
  delete process.env.ATWO_LANE_ROTATE;
  try {
    const a = planLanes(1, { role: 'writer', cwd });
    const b = planLanes(1, { role: 'writer', cwd });
    assert.equal(a.plan[0].lane, 'codebuddy');
    assert.equal(b.plan[0].lane, 'codebuddy');
    assert.equal(readRotate(cwd), 0);
    assert.equal(fs.existsSync(rotateFile(cwd)), false);
  } finally { restoreRotateEnv(); }
});

t('ATWO_LANE_ROTATE=1：两次 1 路的第一条通道不同', () => {
  const cwd = tmp();
  process.env.ATWO_LANE_ROTATE = '1';
  try {
    const a = planLanes(1, { role: 'writer', cwd });
    const b = planLanes(1, { role: 'writer', cwd });
    assert.equal(a.plan[0].lane, 'codebuddy');
    assert.notEqual(b.plan[0].lane, 'codebuddy');
    assert.equal(readRotate(cwd), 2);
  } finally { restoreRotateEnv(); }
});

t('显式 lanes 时不 bump 计数', () => {
  const cwd = tmp();
  process.env.ATWO_LANE_ROTATE = '1';
  try {
    const before = readRotate(cwd);
    const { plan } = planLanes(1, { lanes: ['qoder'], cwd });
    assert.equal(plan[0].lane, 'qoder');
    assert.equal(readRotate(cwd), before);
    assert.equal(fs.existsSync(rotateFile(cwd)), false);
  } finally { restoreRotateEnv(); }
});

console.log('\n' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
