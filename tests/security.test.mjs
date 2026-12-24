import assert from 'node:assert/strict';
import test from 'node:test';
import { isPrivateHost } from '../src/security.js';

const blocked = [
  '127.0.0.1',
  '10.1.2.3',
  '192.168.1.1',
  '172.20.0.1',
  '169.254.169.254',
  'localhost',
  'svc.internal',
  '2130706433',
  '0x7f000001',
  '[::1]',
  '[fd00::1]',
  // WHATWG URL 会把这些地址规范化成十六进制组的 IPv4 映射型 IPv6
  '[::ffff:7f00:1]',       // ::ffff:127.0.0.1
  '[::ffff:a00:1]',        // ::ffff:10.0.0.1
  '[::ffff:c0a8:101]',     // ::ffff:192.168.1.1
  '[::ffff:a9fe:a9fe]',    // ::ffff:169.254.169.254
  '[::7f00:1]',            // IPv4 兼容型：::127.0.0.1
  '[::a00:1]',             // IPv4 兼容型：::10.0.0.1
  '[fec0::1]',             // IPv6 站点本地保留段
  '[feff::1]',             // IPv6 站点本地保留段上边界
  '100.64.0.1',            // 运营商级 NAT 共享地址
  '100.127.255.254',
  '192.0.0.1',             // IETF 协议专用
  '192.0.2.1',             // TEST-NET-1
  '198.18.0.1',            // 基准测试
  '198.51.100.1',          // TEST-NET-2
  '203.0.113.1',           // TEST-NET-3
  '224.0.0.1',             // 组播
  '240.0.0.1',             // 保留
  '255.255.255.255',
  '[2001:db8::1]',         // IPv6 文档保留地址
];

const allowed = [
  'example.com',
  '8.8.8.8',
  '93.184.215.14',
  '[2606:4700:4700::1111]',
  '[::ffff:808:808]',      // ::ffff:8.8.8.8，公网映射地址不应误拦
  '[::ffff:0:7f00:1]',     // 非 /96 映射前缀（多出一组），不应按末两组误判为 127.0.0.1
  '[::808:808]',           // IPv4 兼容型的公网地址（::8.8.8.8），还原后仍应放行
  '100.63.255.254',        // 100.64/10 下边界之外
  '100.128.0.1',           // 100.64/10 上边界之外
  '192.0.3.1',             // IANA 保留段只精确到 /24，不能整段 192.0/16 拦截
  '198.51.101.1',
  '203.0.114.1',
  '223.255.255.255',       // 组播 224/4 之前
  '[2001:db9::1]',         // 2001:db8::/32 之外
];

for (const host of blocked) {
  test(`拦截内网/保留地址 ${host}`, () => {
    assert.equal(isPrivateHost(host), true);
  });
}

for (const host of allowed) {
  test(`放行公网地址 ${host}`, () => {
    assert.equal(isPrivateHost(host), false);
  });
}

test('与 WHATWG URL 归一化结果一致', () => {
  for (const raw of [
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:10.0.0.1]/',
    'http://[::ffff:192.168.1.1]/',
    'http://[::ffff:169.254.169.254]/',
    'http://[::127.0.0.1]/',
    'http://[::169.254.169.254]/',
  ]) {
    assert.equal(isPrivateHost(new URL(raw).hostname), true, raw);
  }
  assert.equal(isPrivateHost(new URL('http://[::ffff:8.8.8.8]/').hostname), false);
});
