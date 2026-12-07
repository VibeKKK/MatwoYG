'use strict';
// 深度驱动：12 条纯函数断言（不联网、不起代理）。
// 上游 test/socks5-utils.js 只测 10 条，覆盖不到内嵌 IPv4、超长域名、未知类型、错误码文案。
// 纪律：先在**上游**跑满，再拿来量我们。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const HERE = __dirname;
const UP = path.join(HERE, 'upstream');

function load (candFile) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drive-socks5-'));
  const libCore = path.join(tmp, 'lib', 'core');
  fs.mkdirSync(libCore, { recursive: true });
  fs.copyFileSync(path.join(UP, 'lib/core/errors.js'), path.join(libCore, 'errors.js'));
  fs.copyFileSync(candFile, path.join(libCore, 'socks5-utils.js'));
  return require(path.join(libCore, 'socks5-utils.js'));
}

const cand = path.resolve(process.argv[2]);
let M;
try {
  M = load(cand);
} catch (e) {
  for (const n of ['stripIPv6Brackets', 'parseAddress ipv4', 'parseAddress ipv6', 'parseAddress domain', 'parseIPv6 内嵌 IPv4', 'buildAddressBuffer', 'parseResponseAddress ipv4', 'parseResponseAddress domain', '过短 buffer 抛错', '未知类型抛错', 'createReplyError 已知码', 'createReplyError 未知码']) {
    console.log('  FAIL ' + n + '  加载失败：' + String(e && e.message).slice(0, 70));
  }
  console.log('  0 通过 / 12 失败');
  process.exit(1);
}

let pass = 0; let fail = 0; const failNames = [];
function ok (name, fn) {
  try { fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; failNames.push(name + ': ' + (e && e.message)); console.log('  FAIL ' + name + '  ' + (e && e.message)); }
}
function eq (a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || '') + ' 实得 ' + JSON.stringify(a) + ' 期望 ' + JSON.stringify(b)); }

const fns = ['stripIPv6Brackets', 'parseAddress', 'parseIPv6', 'buildAddressBuffer', 'parseResponseAddress', 'createReplyError'];
const missing = fns.filter((n) => typeof M[n] !== 'function');

ok('导出六个函数', () => { if (missing.length) throw new Error('缺 ' + missing.join(',')); });
ok('stripIPv6Brackets 只去合法 IPv6 的括号', () => {
  eq(M.stripIPv6Brackets('[::1]'), '::1');
  eq(M.stripIPv6Brackets('[not-ip]'), '[not-ip]', '非 IPv6 括号必须原样返回');
  eq(M.stripIPv6Brackets('::1'), '::1');
});
ok('parseAddress ipv4 → type 1 与四字节', () => {
  const r = M.parseAddress('1.2.3.4');
  eq(r.type, 1); eq(Array.from(r.buffer), [1, 2, 3, 4]);
});
ok('parseAddress ipv6 → type 4 与 16 字节', () => {
  const r = M.parseAddress('::1');
  eq(r.type, 4); eq(r.buffer.length, 16, 'IPv6 必须 16 字节'); eq(r.buffer[15], 1, '末字节应为 1');
});
ok('parseAddress domain → type 3 且首字节是长度', () => {
  const r = M.parseAddress('example.com');
  eq(r.type, 3); eq(r.buffer[0], 11, '首字节应是域名长度');
  eq(r.buffer.subarray(1).toString('utf8'), 'example.com');
});
ok('parseIPv6 内嵌 IPv4 折成最后两组', () => {
  const b = M.parseIPv6('::ffff:1.2.3.4');
  eq(b.length, 16);
  eq([b.readUInt16BE(10), b.readUInt16BE(12), b.readUInt16BE(14)], [0xffff, 0x0102, 0x0304]);
});
ok('buildAddressBuffer 拼 type+addr+port(BE)', () => {
  const b = M.buildAddressBuffer(1, Buffer.from([127, 0, 0, 1]), 8080);
  eq(Array.from(b), [1, 127, 0, 0, 1, 0x1f, 0x90]);
});
ok('parseResponseAddress ipv4 → 地址/端口/读了多少字节', () => {
  const buf = Buffer.from([1, 1, 2, 3, 4, 0x1f, 0x90]);
  const r = M.parseResponseAddress(buf, 0);
  eq(r.address, '1.2.3.4'); eq(r.port, 8080); eq(r.bytesRead, 7);
});
ok('parseResponseAddress domain → 长度前缀解码', () => {
  const dom = Buffer.from('abc.com', 'utf8');
  const buf = Buffer.concat([Buffer.from([3, dom.length]), dom, Buffer.from([0, 80])]);
  const r = M.parseResponseAddress(buf, 0);
  eq(r.address, 'abc.com'); eq(r.port, 80); eq(r.bytesRead, 1 + 1 + dom.length + 2);
});
ok('过短 buffer 抛 InvalidArgumentError', () => {
  try { M.parseResponseAddress(Buffer.alloc(0), 0); throw new Error('没抛'); } catch (e) {
    if (e.name !== 'InvalidArgumentError') throw new Error('抛的是 ' + e.name);
    if (!/Buffer too small to contain address type/.test(e.message)) throw new Error('文案不符：' + e.message);
  }
});
ok('未知地址类型抛 InvalidArgumentError 并带类型号', () => {
  try { M.parseResponseAddress(Buffer.from([9, 0, 0, 0, 0, 0, 0]), 0); throw new Error('没抛'); } catch (e) {
    if (!/Invalid address type: 9/.test(e.message)) throw new Error('文案不符：' + e.message);
  }
});
ok('createReplyError 已知码给标准文案与 code', () => {
  const e = M.createReplyError(0x05);
  eq(e.message, 'Connection refused'); eq(e.code, 'SOCKS5_5');
});
ok('createReplyError 未知码给 Unknown 文案与十进制 code', () => {
  const e = M.createReplyError(0x99);
  eq(e.message, 'Unknown SOCKS5 error code: 153'); eq(e.code, 'SOCKS5_153');
});

// 这条是 ours-only：上游 stripIPv6Brackets(null) 自己也会抛，所以它不是共同契约。
// 但我们的实现承诺「先判类型再取长度」，这个承诺必须有断言看着，否则变异审计会漏。
if (process.env.SOCKS5_OURS_ONLY === '1') ok('非字符串地址不抛（stripIPv6Brackets 必须先判类型）', () => {
  // 变异体把 `typeof address !== 'string' || address.length < 2` 改成 `&&` 后，
  // null/undefined 会掉进 .length 并抛 TypeError —— 这个契约此前没有任何断言看着。
  for (const v of [null, undefined, 123, {}, []]) {
    let threw = null
    try { M.stripIPv6Brackets(v) } catch (e) { threw = e }
    eq(threw, null, '输入 ' + String(v) + ' 不许抛')
  }
  eq(M.stripIPv6Brackets('[::1]'), '::1', '合法 IPv6 方括号仍要剥')
})

console.log('  ' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail === 0 ? 0 : 1);
