/**
 * 主机名归一化与内网地址判定。
 * 独立于 Worker 入口，便于用 Node.js 内置测试运行器做回归验证。
 */

/**
 * 内网 / 保留地址屏蔽（SSRF 防护），覆盖：
 * localhost、127.0.0.0/8、0.0.0.0、::1、192.168.0.0/16、10.0.0.0/8、
 * 172.16.0.0 ~ 172.31.255.255、.local 与 .internal 结尾的域名。
 * 额外增强：169.254 链路本地、100.64/10 运营商级 NAT、IETF 保留/文档段、
 * 组播与 240/4 保留段、IPv6 文档段 2001:db8::/32、:: 未指定地址、
 * IPv4 映射型 IPv6、十进制/十六进制整数型 IP。
 */
export function isPrivateHost(hostname) {
  let host = normalizeHost(hostname);

  // 整数或十六进制写法（如 2130706433 / 0x7f000001）还原成点分十进制
  const numeric = normalizeNumericIp(host);
  if (numeric) host = numeric;

  // URL.hostname 对 IPv6 字面量会保留方括号，先统一去掉
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);

  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (host === '::' || host === '::1') return true;
  // IPv4 映射型 IPv6 还原成点分十进制后交给下面的 IPv4 规则继续判断
  if (host.startsWith('::ffff:')) host = normalizeMappedIpv4(host) || host;
  // IPv4 兼容型 IPv6（::a.b.c.d）同样承载一个 IPv4 地址，一并还原判断
  if (host.startsWith('::') && !host.startsWith('::ffff:')) {
    host = normalizeCompatibleIpv4(host) || host;
  }

  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const [a, b, c, d] = [Number(ipv4[1]), Number(ipv4[2]), Number(ipv4[3]), Number(ipv4[4])];
    if ([a, b, c, d].some((n) => n > 255)) return true;
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
    // 运营商级 NAT 共享地址 100.64.0.0/10（RFC 6598）
    if (a === 100 && b >= 64 && b <= 127) return true;
    // IETF 协议专用/文档/基准测试保留段
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;   // 192.0.0.0/24、192.0.2.0/24
    if (a === 198 && (b === 18 || b === 19)) return true;             // 198.18.0.0/15
    if (a === 198 && b === 51 && c === 100) return true;              // 198.51.100.0/24
    if (a === 203 && b === 0 && c === 113) return true;               // 203.0.113.0/24
    // 组播 224.0.0.0/4 与保留 240.0.0.0/4（含 255.255.255.255）
    if (a >= 224) return true;
  }
  // IPv6 唯一本地地址 fc00::/7，以及 fe80::/10 链路本地与 fec0::/10 站点本地保留段
  // （fe[89a-f] 覆盖 fe80:: ~ feff::，均不属于 2000::/3 公网单播范围）
  if (/^(fc|fd|fe[89a-f])[0-9a-f]*:/i.test(host)) return true;
  // IPv6 文档保留地址 2001:db8::/32
  if (/^2001:db8:/i.test(host)) return true;
  return false;
}

export function normalizeHost(hostname) {
  return String(hostname || '').toLowerCase().replace(/\.$/, '');
}

function normalizeNumericIp(host) {
  if (/^\d+$/.test(host)) {
    const n = Number(host);
    if (n >= 0 && n <= 0xffffffff) {
      return [24, 16, 8, 0].map((shift) => (n >>> shift) & 255).join('.');
    }
  }
  if (/^0x[0-9a-f]+$/i.test(host)) {
    return normalizeNumericIp(String(parseInt(host, 16)));
  }
  return null;
}

/**
 * 还原 ::ffff: 前缀的 IPv4 映射型 IPv6 地址。
 * WHATWG URL 会把 [::ffff:127.0.0.1] 规范化成 [::ffff:7f00:1]（末 32 位以十六进制组书写），
 * 因此只剥离前缀并不足以让后续的点分十进制规则生效；此处把末两组还原成 a.b.c.d。
 * 仅当末两组紧跟 ::ffff: 前缀（即真正的 /96 映射地址）才提取；像
 * ::ffff:0:7f00:1 这种多了一组的写法并非 IPv4 映射地址，不能把末两组当内网 IPv4。
 */
function normalizeMappedIpv4(host) {
  const rest = host.slice('::ffff:'.length);
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(rest)) return rest;
  const groups = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(rest);
  if (!groups) return null;
  const hi = parseInt(groups[1], 16);
  const lo = parseInt(groups[2], 16);
  return [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');
}

/**
 * 还原 IPv4 兼容型 IPv6：WHATWG URL 会把 [::127.0.0.1] 规范化成 [::7f00:1]，
 * 其末 32 位仍是 IPv4 地址，需要交给下面的点分十进制规则判断。
 * 只接受 `::` 后紧跟两组的写法；::1、::、多组地址（如 ::ffff:0:7f00:1）不受影响。
 */
function normalizeCompatibleIpv4(host) {
  const groups = /^::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host);
  if (!groups) return null;
  const hi = parseInt(groups[1], 16);
  const lo = parseInt(groups[2], 16);
  return [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');
}

// 常量时间字符串比较，降低 API Key 被时序侧信道推测的风险
export function safeEqual(a, b) {
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}
