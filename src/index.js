/**
 * Cloudflare Workers HTTP 转发代理
 *
 * 运行于 Cloudflare Workers，仅使用 Fetch API 与 Web Standards，无 Node.js API、无外部依赖。
 * 调用方通过一次 GET 请求访问 Worker 端点，用查询参数描述"真正要发出的请求"：
 *   /?url=<编码后的目标URL>&method=POST&headers=<JSON字符串>&body=<请求体>&timeout=<毫秒>&key=<密钥>
 *
 * 【安全建议】本项目本质是一个开放代理能力，部署到生产环境前请务必：
 *   1. 配置 ALLOWED_DOMAINS 白名单，避免被用作任意站点探测或流量中转；
 *   2. 启用 API_KEY，并将密钥仅分发给可信调用方；
 *   3. 保持内网地址屏蔽开启（默认强制开启，不可通过配置关闭）；
 *   4. 通过 wrangler tail 观察调用日志，配合 Cloudflare 速率限制规则防滥用。
 */

// 以文本模块导入使用文档，由 Worker 直接对外暴露，保证文档与代码同源发布。
// 对应 wrangler.toml 中的 [[rules]] Text 规则。
import usageDocument from '../docs/USAGE.md';

// ============================ 配置区（集中在此，按需修改） ============================

const CONFIG = {
  // 域名白名单：仅允许访问列表中的域名及其子域名，例如 ['example.com', 'api.example.org']。
  // 空数组表示不限制访问目标。
  // 【安全建议】空数组仅适合本地调试；生产环境强烈不建议，存在 SSRF 与被滥用风险。
  ALLOWED_DOMAINS: [],

  // API Key 鉴权：空字符串表示关闭；填写非空值后，每个代理请求都必须携带 ?key=<值>。
  // 【安全建议】生产环境建议启用，密钥通过 Wrangler Secret 或环境变量注入后在此读取更佳。
  API_KEY: '',

  // 默认超时与超时上限（毫秒）。上限 30000 为 Cloudflare Workers 的硬限制，超出会被自动截断。
  DEFAULT_TIMEOUT_MS: 10000,
  MAX_TIMEOUT_MS: 30000,

  // 允许转发的 HTTP 方法，匹配时大小写不敏感。
  ALLOWED_METHODS: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS'],

  // hop-by-hop 头：逐跳头只对单条连接有效，转发时必须同时从请求和响应中剔除。
  HOP_BY_HOP_HEADERS: [
    'host', 'connection', 'transfer-encoding', 'te', 'trailer', 'upgrade',
    'proxy-authorization', 'proxy-authenticate', 'keep-alive',
  ],

  // 已知查询参数名：未编码 URL 的兜底拼接以此作为停止边界，避免把后续参数吞进 url 里。
  KNOWN_PARAMS: ['url', 'method', 'headers', 'body', 'timeout', 'key'],

  // 使用文档的暴露路径（不带 url 参数时命中）。
  DOC_PATHS: ['/usage', '/docs', '/docs/USAGE.md'],

  // 手动跟随重定向的最大跳数；逐跳校验白名单与内网地址，防止通过 302 绕过 SSRF 防护。
  MAX_REDIRECTS: 5,
};

// 跨域支持：所有响应（含错误响应）统一附带，便于浏览器直接调用。
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Expose-Headers': '*',
  'Access-Control-Max-Age': '86400',
};

const HOP_SET = new Set(CONFIG.HOP_BY_HOP_HEADERS);
const KNOWN_SET = new Set(CONFIG.KNOWN_PARAMS);

// ============================ Worker 入口 ============================

export default {
  async fetch(request) {
    try {
      const workerUrl = new URL(request.url);

      // 浏览器预检请求：代理本身只接受 GET 触发，直接放行 OPTIONS。
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: { ...CORS_HEADERS } });
      }

      const hasUrlParam = hasTargetParam(workerUrl);

      // 文档路由：不带 url 参数时返回使用文档 / 服务说明。
      if (!hasUrlParam && CONFIG.DOC_PATHS.includes(workerUrl.pathname)) {
        return new Response(usageDocument, {
          status: 200,
          headers: {
            'content-type': 'text/markdown; charset=utf-8',
            'cache-control': 'public, max-age=300',
            ...CORS_HEADERS,
          },
        });
      }
      if (!hasUrlParam && workerUrl.pathname === '/') {
        return jsonResponse({
          service: 'http-forward-proxy',
          usage: '/usage',
          hint: '通过 GET /?url=<encodeURIComponent(目标URL)> 发起转发，详见 /usage',
        }, 200);
      }
      if (!hasUrlParam && workerUrl.pathname !== '/proxy') {
        return jsonError(404, 'NOT_FOUND', '路径不存在', '请访问 / 查看服务说明，或访问 /usage 查看使用文档');
      }

      // 代理入口只接受 GET 触发（含 /proxy 路径与任意带 url 参数的路径）。
      if (request.method !== 'GET') {
        return jsonError(400, 'TRIGGER_METHOD_NOT_GET', '代理入口仅接受 GET 请求触发', '实际转发的方法请用 method 参数指定');
      }

      return await handleProxy(request);
    } catch (err) {
      // 兜底：任何未预期的异常都转成结构化 JSON，避免把堆栈暴露给调用方。
      return jsonError(500, 'INTERNAL_ERROR', '服务内部错误', describe(err));
    }
  },
};

// ============================ 代理主流程 ============================

async function handleProxy(request) {
  const workerUrl = new URL(request.url);

  // 1) API Key 鉴权（配置为空时跳过）
  if (CONFIG.API_KEY) {
    const key = workerUrl.searchParams.get('key');
    if (!key || !safeEqual(key, CONFIG.API_KEY)) {
      return jsonError(401, 'INVALID_API_KEY', 'API Key 缺失或不正确', '请在查询参数中携带正确的 key');
    }
  }

  // 2) 提取目标 URL：优先标准方式，失败/不完整时走未编码兜底拼接
  const extracted = extractTargetUrl(request.url, workerUrl.searchParams);
  if (!extracted.value) {
    return jsonError(400, 'MISSING_URL', '缺少 url 参数', '请传入 encodeURIComponent 编码后的目标 URL');
  }
  let target;
  try {
    target = new URL(extracted.value);
  } catch {
    return jsonError(400, 'INVALID_URL', 'url 参数不是合法的绝对 URL', '必须包含 http:// 或 https:// 协议与主机名');
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    return jsonError(400, 'UNSUPPORTED_PROTOCOL', '仅支持 http 与 https 协议', `当前协议：${target.protocol}`);
  }

  // 3) 目标校验：白名单 + 内网地址屏蔽（SSRF 防护）
  if (!isAllowedDomain(target.hostname)) {
    return jsonError(403, 'DOMAIN_NOT_ALLOWED', '目标域名不在白名单内', `被拒绝的域名：${target.hostname}`);
  }
  if (isPrivateHost(target.hostname)) {
    return jsonError(403, 'PRIVATE_ADDRESS_BLOCKED', '目标地址属于内网或保留地址，已被屏蔽', `被拒绝的地址：${target.hostname}`);
  }

  // 4) 转发方法：大小写不敏感，默认 GET
  const methodRaw = workerUrl.searchParams.get('method') || 'GET';
  const method = methodRaw.toUpperCase();
  if (!CONFIG.ALLOWED_METHODS.includes(method)) {
    return jsonError(400, 'INVALID_METHOD', '不支持的 method', `可选值：${CONFIG.ALLOWED_METHODS.join(', ')}`);
  }

  // 5) 自定义请求头：JSON 字符串，值可为字符串或数字
  let customHeaders = {};
  const headersRaw = workerUrl.searchParams.get('headers');
  if (headersRaw !== null && headersRaw !== '') {
    try {
      const parsed = JSON.parse(headersRaw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('headers 必须是 JSON 对象');
      }
      customHeaders = parsed;
    } catch (err) {
      return jsonError(400, 'INVALID_HEADERS', 'headers 不是合法的 JSON 对象字符串', describe(err));
    }
  }

  // 6) 请求体：仅用于 POST / PUT / PATCH 等允许携带 body 的方法
  let body = workerUrl.searchParams.get('body');
  if (method === 'GET' || method === 'HEAD') {
    // Fetch 标准禁止 GET/HEAD 携带 body，此处静默忽略以避免运行时报错。
    body = null;
  }

  // 7) 超时：正整数毫秒，超过 30000 自动截断到硬限制
  let timeout = CONFIG.DEFAULT_TIMEOUT_MS;
  const timeoutRaw = workerUrl.searchParams.get('timeout');
  if (timeoutRaw !== null && timeoutRaw !== '') {
    if (!/^\d+$/.test(timeoutRaw) || Number(timeoutRaw) < 1) {
      return jsonError(400, 'INVALID_TIMEOUT', 'timeout 必须是正整数毫秒数', `上限：${CONFIG.MAX_TIMEOUT_MS}`);
    }
    timeout = Math.min(Number(timeoutRaw), CONFIG.MAX_TIMEOUT_MS);
  }

  // 8) URL 内嵌鉴权：user:pass@host 自动转 Authorization Basic，并净化 URL
  const basicAuth = extractBasicAuth(target);

  // 9) 组装转发请求头：过滤 hop-by-hop 头，再写入内嵌鉴权凭据
  const forwardHeaders = new Headers();
  for (const [name, value] of Object.entries(customHeaders)) {
    if (HOP_SET.has(name.toLowerCase())) continue;
    try {
      forwardHeaders.set(name, String(value));
    } catch {
      // 非法头名或头值直接跳过，不让单个脏数据导致整个请求失败
    }
  }
  if (basicAuth) {
    // URL 中显式携带的凭据优先级高于自定义头中的 Authorization
    forwardHeaders.set('Authorization', `Basic ${basicAuth}`);
  }

  // 10) 发起请求：单次 AbortController 覆盖整个重定向链
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  let upstream;
  try {
    upstream = await fetchWithGuardedRedirects(
      target, method, body, forwardHeaders, controller.signal
    );
  } catch (err) {
    if (controller.signal.aborted) {
      return jsonError(504, 'UPSTREAM_TIMEOUT', '目标服务器响应超时', `超时阈值：${timeout}ms`);
    }
    return jsonError(502, 'UPSTREAM_FETCH_FAILED', '无法连接目标服务器或目标响应异常', describe(err));
  } finally {
    clearTimeout(timer);
  }

  // 11) 透传响应：状态码、状态文本、响应体、响应头
  const responseHeaders = new Headers();
  for (const [name, value] of upstream.headers.entries()) {
    if (HOP_SET.has(name.toLowerCase())) continue;
    // Workers 运行时会解压并重新计算长度，透传原始值会与真实 body 不一致
    if (name.toLowerCase() === 'content-length' || name.toLowerCase() === 'content-encoding') continue;
    responseHeaders.set(name, value);
  }
  for (const [name, value] of Object.entries(CORS_HEADERS)) {
    responseHeaders.set(name, value);
  }

  return new Response(method === 'HEAD' ? null : upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText || undefined,
    headers: responseHeaders,
  });
}

// ============================ URL 提取（核心：编码优先 + 未编码兜底） ============================

/**
 * 优先用 URLSearchParams 标准方式取 url；当标准取值为空、不像 URL，
 * 或原始查询串中 url= 之后存在被 & 截断的片段时，
 * 从原始查询串贪婪拼接片段恢复完整目标 URL。
 * 【安全建议】兜底只为兼容历史调用方，接入方应始终对 url 做 encodeURIComponent 编码。
 */
function extractTargetUrl(rawRequestUrl, searchParams) {
  const standard = searchParams.get('url') || '';
  const question = rawRequestUrl.indexOf('?');
  const rawQuery = question === -1 ? '' : rawRequestUrl.slice(question + 1).split('#')[0];
  const segments = rawQuery.split('&').filter(Boolean);

  let start = -1;
  for (let i = 0; i < segments.length; i++) {
    if (paramName(segments[i]) === 'url') { start = i; break; }
  }
  if (start === -1) return { value: standard, usedFallback: false };

  // 从 url 段的下一个片段开始贪婪拼接，遇到已知参数名立即停止
  let merged = segments[start];
  let consumed = 0;
  for (let i = start + 1; i < segments.length; i++) {
    if (KNOWN_SET.has(paramName(segments[i]))) break;
    merged += '&' + segments[i];
    consumed++;
  }

  const firstEq = segments[start].indexOf('=');
  const firstRaw = firstEq === -1 ? '' : segments[start].slice(firstEq + 1);
  // 只有"疑似未编码"的 url 段才启用兜底：编码过的段不含裸 :// 与裸 ?
  const likelyUnencoded = firstRaw.includes('://') || firstRaw.includes('?');

  const eq = merged.indexOf('=');
  const candidate = eq === -1 ? '' : decodeQueryValue(merged.slice(eq + 1));
  const needFallback = likelyUnencoded
    && consumed > 0
    && candidate.length > standard.length
    && looksLikeAbsoluteUrl(candidate);

  return needFallback
    ? { value: candidate, usedFallback: true }
    : { value: standard, usedFallback: false };
}

// 取片段中"="之前的参数名（小写），用于判断拼接边界
function paramName(segment) {
  const eq = segment.indexOf('=');
  return (eq === -1 ? segment : segment.slice(0, eq)).toLowerCase();
}

// 查询串值解码：+ 代表空格，%XX 为标准百分号编码；非法编码原样返回交由 URL 构造报错
function decodeQueryValue(value) {
  try {
    return decodeURIComponent(value.replace(/\+/g, '%20'));
  } catch {
    return value;
  }
}

function looksLikeAbsoluteUrl(value) {
  return /^https?:\/\//i.test(value);
}

// 判断原始请求是否携带 url 参数（含被 & 截断的未编码情形）
function hasTargetParam(workerUrl) {
  if (workerUrl.searchParams.has('url')) return true;
  const question = workerUrl.href.indexOf('?');
  if (question === -1) return false;
  return workerUrl.href.slice(question + 1).split('&').some((seg) => paramName(seg) === 'url');
}

// ============================ 内嵌鉴权与 URL 净化 ============================

/**
 * 从 https://user:pass@host/path 提取凭据，转成 Authorization Basic，
 * 并清空 url.username / url.password 完成净化，避免把凭据留在转发目标里。
 */
function extractBasicAuth(url) {
  if (!url.username && !url.password) return null;
  // URL 类中的 username/password 是百分号编码形式，需解码还原特殊字符
  let user = '';
  let pass = '';
  try { user = decodeURIComponent(url.username); } catch { user = url.username; }
  try { pass = decodeURIComponent(url.password); } catch { pass = url.password; }
  url.username = '';
  url.password = '';
  return toBase64(`${user}:${pass}`);
}

// btoa 只接受 Latin-1，先经 TextEncoder 转字节以支持中文等非 ASCII 凭据
function toBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

// ============================ 安全校验 ============================

// 白名单：精确匹配或子域名匹配；空数组表示不限制
function isAllowedDomain(hostname) {
  if (CONFIG.ALLOWED_DOMAINS.length === 0) return true;
  const host = normalizeHost(hostname);
  return CONFIG.ALLOWED_DOMAINS.some((domain) => {
    const d = normalizeHost(domain);
    return host === d || host.endsWith('.' + d);
  });
}

/**
 * 内网 / 保留地址屏蔽（SSRF 防护），覆盖：
 * localhost、127.0.0.0/8、0.0.0.0、::1、192.168.0.0/16、10.0.0.0/8、
 * 172.16.0.0 ~ 172.31.255.255、.local 与 .internal 结尾的域名。
 * 额外增强：169.254 链路本地、:: 未指定地址、IPv4 映射型 IPv6、十进制/十六进制整数型 IP。
 */
function isPrivateHost(hostname) {
  let host = normalizeHost(hostname);

  // 整数或十六进制写法（如 2130706433 / 0x7f000001）还原成点分十进制
  const numeric = normalizeNumericIp(host);
  if (numeric) host = numeric;

  // URL.hostname 对 IPv6 字面量会保留方括号，先统一去掉
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);

  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (host === '::' || host === '::1') return true;
  // IPv4 映射型 IPv6 交给下面的 IPv4 规则继续判断
  if (host.startsWith('::ffff:')) host = host.slice(7);

  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if ([a, b, Number(ipv4[3]), Number(ipv4[4])].some((n) => n > 255)) return true;
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
  }
  // IPv6 唯一本地地址 fc00::/7 与链路本地 fe80::/10
  if (/^(fc|fd|fe[89ab])[0-9a-f]*:/i.test(host)) return true;
  return false;
}

function normalizeHost(hostname) {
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

// 常量时间字符串比较，降低 API Key 被时序侧信道推测的风险
function safeEqual(a, b) {
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

// ============================ 受控重定向 ============================

/**
 * 手动跟随重定向：每一跳都重新做协议、白名单、内网校验，
 * 防止目标用 302 跳转到内网地址绕过 SSRF 防护；
 * 跨源跳转时移除 Authorization，避免凭据泄漏到第三方。
 */
async function fetchWithGuardedRedirects(startUrl, startMethod, startBody, startHeaders, signal) {
  let current = startUrl;
  let method = startMethod;
  let body = startBody;
  const headers = new Headers(startHeaders);
  const originalOrigin = startUrl.origin;

  for (let hop = 0; hop <= CONFIG.MAX_REDIRECTS; hop++) {
    // 每跳重新校验（此处只做校验，不改动已组装好的凭据头）
    assertSafeTarget(current);

    const response = await fetch(current.toString(), {
      method,
      headers,
      body: method === 'GET' || method === 'HEAD' ? undefined : body ?? undefined,
      signal,
      redirect: 'manual',
    });

    if (!isRedirect(response.status)) return response;
    const location = response.headers.get('location');
    if (!location) return response;
    if (hop === CONFIG.MAX_REDIRECTS) {
      throw new Error(`重定向次数超过上限 ${CONFIG.MAX_REDIRECTS}`);
    }

    let next;
    try {
      next = new URL(location, current);
    } catch {
      throw new Error('目标返回了非法的 Location 头');
    }
    assertSafeTarget(next);
    applyRedirectAuth(next, originalOrigin, headers);

    // 301/302/303 改为 GET 并丢弃 body；307/308 保留原方法与请求体
    if ([301, 302, 303].includes(response.status) && method !== 'HEAD') {
      method = 'GET';
      body = null;
      headers.delete('content-type');
      headers.delete('content-length');
    }
    current = next;
  }
  throw new Error('重定向处理异常');
}

function assertSafeTarget(url) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('重定向目标协议不受支持');
  }
  if (!isAllowedDomain(url.hostname)) {
    throw new Error(`重定向目标域名不在白名单内：${url.hostname}`);
  }
  if (isPrivateHost(url.hostname)) {
    throw new Error(`重定向目标为内网地址，已被屏蔽：${url.hostname}`);
  }
}

// 内嵌在重定向地址中的凭据同样提取为 Basic 头并净化；跨源跳转清理旧凭据
function applyRedirectAuth(url, originalOrigin, headers) {
  const basicAuth = extractBasicAuth(url);
  if (basicAuth) headers.set('Authorization', `Basic ${basicAuth}`);
  else if (url.origin !== originalOrigin) headers.delete('Authorization');
}

function isRedirect(status) {
  return [301, 302, 303, 307, 308].includes(status);
}

// ============================ 响应工具 ============================

// 统一错误 JSON：{ error, status, code, message, detail }
function jsonError(status, code, message, detail) {
  return jsonResponse({
    error: true,
    status,
    code,
    message,
    detail: detail || '',
  }, status);
}

function jsonResponse(data, status) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...CORS_HEADERS,
    },
  });
}

function describe(err) {
  return err && err.message ? String(err.message) : String(err || '未知错误');
}
