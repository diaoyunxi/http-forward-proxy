# HTTP 转发代理 · 接入使用文档

本文档面向需要调用本服务的接入方，描述如何通过一次 GET 请求，让代理向指定目标地址发起 HTTP 请求并拿回响应。

服务只接收 **GET 请求** 作为触发入口；真正要发出的请求方法、目标地址、请求头与请求体，全部通过查询参数描述。

## 目录

- [1. 服务地址说明](#1-服务地址说明)
- [2. 快速开始](#2-快速开始)
- [3. 请求参数详解](#3-请求参数详解)
- [4. URL 编码规范](#4-url-编码规范)
- [5. 多场景调用示例](#5-多场景调用示例)
- [6. 响应说明](#6-响应说明)
- [7. 错误处理](#7-错误处理)
- [8. 安全机制](#8-安全机制)
- [9. 客户端调用辅助函数](#9-客户端调用辅助函数)
- [10. FAQ 常见问题](#10-faq-常见问题)

---

## 1. 服务地址说明

| 地址 | 用途 |
| --- | --- |
| `https://http-forward-proxy.your-subdomain.workers.dev/` | 服务根地址，返回服务说明 JSON |
| `https://http-forward-proxy.your-subdomain.workers.dev/?url=...` | 代理入口，携带 `url` 参数即触发转发 |
| `https://http-forward-proxy.your-subdomain.workers.dev/proxy?url=...` | 等价的代理入口，便于与应用其他路由区分 |
| `https://http-forward-proxy.your-subdomain.workers.dev/usage` | 在线使用文档（即本文档，Markdown 原文） |
| `https://http-forward-proxy.your-subdomain.workers.dev/docs` | 在线使用文档 |
| `https://http-forward-proxy.your-subdomain.workers.dev/docs/USAGE.md` | 在线使用文档 |

请将示例中的 `http-forward-proxy.your-subdomain.workers.dev` 替换为实际部署的 Workers 域名或自定义域名。文档路径直接由 Worker 返回，内容与代码同源发布；若部署时启用了 API Key，文档路径无需携带 `key` 即可访问。

浏览器预检请求（`OPTIONS`）会直接返回 `204` 并附带跨域头。

---

## 2. 快速开始

把下面这条 URL 粘贴到浏览器地址栏，或在代码里 `fetch` 它，即可让代理请求 `https://api.example.com/v1/ping` 并把结果原样返回给你：

```
https://http-forward-proxy.your-subdomain.workers.dev/?url=https%3A%2F%2Fapi.example.com%2Fv1%2Fping
```

说明：`url` 的值是目标 URL 经过 `encodeURIComponent` 编码后的结果；`method` 省略时默认为 `GET`。

---

## 3. 请求参数详解

| 参数名 | 必填 | 默认值 | 类型 | 说明 |
| --- | --- | --- | --- | --- |
| `url` | 是 | 无 | 字符串 | 目标绝对 URL，必须以 `http://` 或 `https://` 开头，可包含完整查询串与多参数；**必须经过 `encodeURIComponent` 编码** |
| `method` | 否 | `GET` | 字符串 | 实际转发的方法：`GET`、`POST`、`PUT`、`DELETE`、`PATCH`、`HEAD`、`OPTIONS`，大小写不敏感 |
| `headers` | 否 | 空对象 | JSON 字符串 | 自定义请求头，如 `{"Content-Type":"application/json"}`；作为查询参数时同样需要编码 |
| `body` | 否 | 无 | 字符串 | 请求体原文，常用于 `POST`/`PUT`/`PATCH`；`GET`/`HEAD` 下会被忽略 |
| `timeout` | 否 | `10000` | 正整数（毫秒） | 超时时间，上限 `30000`，超出自动截断到 `30000` |
| `key` | 启用鉴权时必填 | 无 | 字符串 | API Key，仅在服务端开启鉴权时需要携带 |

补充说明：

- `headers` 必须是 JSON 对象字符串，值支持字符串或数字；数组、字符串字面量等都会返回 `400`。
- `url` 中形如 `https://user:pass@host/path` 的内嵌凭据会被自动提取为 `Authorization: Basic ...`，并从转发地址中移除。
- 若 URL 内嵌凭据与 `headers` 中的 `Authorization` 同时存在，以内嵌凭据为准。
- 除 `url` 外，各参数值中若含 `{`、`}`、`"`、`&`、`=`、空格等特殊字符，也建议按查询参数规范编码；`buildProxyUrl` 会自动处理。

---

## 4. URL 编码规范

**`url` 参数的值必须使用 `encodeURIComponent` 编码，这是接入时最重要的一条约定。**

原因：目标 URL 自身会携带 `?`、`&`、`=` 等字符，而 Worker 也用这些字符来分隔自己的查询参数。如果直接把未编码的目标 URL 塞进 `url=`，解析时会被 `&` 截断，目标查询串的后半部分会被误认为 Worker 的参数，导致转发地址不完整或参数错乱。

### 编码前后对比

目标 URL（编码前，不能直接放进 `url=`）：

```
https://api.example.com/v1/items?page=2&size=20&sort=name
```

对整体执行 `encodeURIComponent` 后（可以安全地放进 `url=`）：

```
https%3A%2F%2Fapi.example.com%2Fv1%2Fitems%3Fpage%3D2%26size%3D20%26sort%3Dname
```

最终可访问的完整代理 URL：

```
https://http-forward-proxy.your-subdomain.workers.dev/?url=https%3A%2F%2Fapi.example.com%2Fv1%2Fitems%3Fpage%3D2%26size%3D20%26sort%3Dname
```

### 未编码会发生什么

未编码写法：

```
https://http-forward-proxy.your-subdomain.workers.dev/?url=https://api.example.com/v1/items?page=2&size=20&sort=name
```

标准解析只会得到 `https://api.example.com/v1/items?page=2`，`size=20` 与 `sort=name` 被当成 Worker 的未知参数。服务提供了兜底逻辑：从原始查询串中被 `&` 截断的片段开始贪婪拼接，遇到 `method`、`headers`、`body`、`timeout`、`key` 等已知参数名时停止，尽力还原完整目标地址。

**兜底只是兼容存量调用的保险，不是可依赖的行为**：若目标查询串里恰好出现 `method=`、`key=` 这类片段，拼接会提前停止，目标地址仍会被截断。**请始终编码**，并在代码中使用 `URLSearchParams` 或第 9 节的 `buildProxyUrl` 来构造地址，不要手工拼字符串。

### 编码的正确姿势

```js
const target = 'https://api.example.com/v1/items?page=2&size=20';
const proxyUrl = 'https://http-forward-proxy.your-subdomain.workers.dev/?url=' + encodeURIComponent(target);
```

`URLSearchParams.set('url', target)` 与 `encodeURIComponent` 等价，都会对 `?`、`&`、`=`、`/`、`@` 等字符做百分号编码。注意只编码**参数值**，不要把分隔参数的 `&` 和 `=` 一起编码。

---

## 5. 多场景调用示例

以下示例均为可直接访问或复制使用的完整 URL（示例中已按规范编码），每条后附解释说明。

### 5.1 简单 GET

```
https://http-forward-proxy.your-subdomain.workers.dev/?url=https%3A%2F%2Fapi.example.com%2Fv1%2Fping
```

说明：最简调用，`method` 省略即 `GET`。代理返回目标的状态码、响应体与响应头，并附加跨域头。

### 5.2 带查询参数的 GET

```
https://http-forward-proxy.your-subdomain.workers.dev/?url=https%3A%2F%2Fapi.example.com%2Fv1%2Fitems%3Fpage%3D2%26size%3D20%26sort%3Dname
```

说明：目标为 `https://api.example.com/v1/items?page=2&size=20&sort=name`。三个目标参数 `page`、`size`、`sort` 全部随编码后的 URL 一起传递，不会被 Worker 拆成自身参数。

### 5.3 带 Basic Auth 的 @ 鉴权

```
https://http-forward-proxy.your-subdomain.workers.dev/?url=https%3A%2F%2Fuser%3Apass%40httpbin.org%2Fbasic-auth%2Fuser%2Fpass
```

说明：目标为 `https://user:pass@httpbin.org/basic-auth/user/pass`。代理自动取出 `user` 与 `pass`，生成 `Authorization: Basic dXNlcjpwYXNz` 转发，并把 `user:pass@` 从实际请求地址中净化掉。若密码含 `@`、`:` 等特殊字符，见 FAQ 第 6 问。

### 5.4 POST 带自定义头和请求体

```
https://http-forward-proxy.your-subdomain.workers.dev/?url=https%3A%2F%2Fapi.example.com%2Fv1%2Fitems&method=POST&headers=%7B%22Content-Type%22%3A%22application%2Fjson%22%2C%22X-Trace-Id%22%3A%22demo-001%22%7D&body=%7B%22name%22%3A%22demo%22%2C%22count%22%3A1%7D
```

说明：`method=POST` 指定转发方法；`headers` 是 JSON 字符串 `{"Content-Type":"application/json","X-Trace-Id":"demo-001"}` 编码后的形式；`body` 是 `{"name":"demo","count":1}` 编码后的形式。三者都作为 Worker 的独立查询参数，因此需要各自编码。

### 5.5 PUT / DELETE / PATCH

```
https://http-forward-proxy.your-subdomain.workers.dev/?url=https%3A%2F%2Fapi.example.com%2Fv1%2Fitems%2F42&method=PUT&headers=%7B%22Content-Type%22%3A%22application%2Fjson%22%7D&body=%7B%22name%22%3A%22updated%22%7D
```

说明：PUT 更新资源，携带 JSON 请求体与 `Content-Type`。

```
https://http-forward-proxy.your-subdomain.workers.dev/?url=https%3A%2F%2Fapi.example.com%2Fv1%2Fitems%2F42&method=DELETE
```

说明：DELETE 删除资源，无请求体。

```
https://http-forward-proxy.your-subdomain.workers.dev/?url=https%3A%2F%2Fapi.example.com%2Fv1%2Fitems%2F42&method=PATCH&headers=%7B%22Content-Type%22%3A%22application%2Fjson%22%7D&body=%7B%22count%22%3A2%7D
```

说明：PATCH 局部更新，仅传需要修改的字段。方法名大小写不敏感，`method=patch` 同样有效。

### 5.6 HEAD 与自定义超时

```
https://http-forward-proxy.your-subdomain.workers.dev/?url=https%3A%2F%2Fapi.example.com%2Fv1%2Fping&method=HEAD
```

说明：只取响应头，响应体为空。

```
https://http-forward-proxy.your-subdomain.workers.dev/?url=https%3A%2F%2Fapi.example.com%2Fv1%2Fslow&timeout=25000
```

说明：`timeout=25000` 把超时放宽到 25 秒（默认 10 秒），上限 30000 毫秒，超出会自动截断到 30000。超时返回 `504` 与结构化错误 JSON。

### 5.7 启用 API Key 时

```
https://http-forward-proxy.your-subdomain.workers.dev/?url=https%3A%2F%2Fapi.example.com%2Fv1%2Fping&key=your-api-key
```

说明：服务端开启鉴权后，所有代理请求都要带上正确的 `key`；缺失或错误返回 `401`。

---

## 6. 响应说明

### 成功透传

转发成功时，代理直接返回目标服务器的响应：

- **状态码与状态文本**：原样透传（如 `200`、`201`、`404`、`500` 等）。
- **响应体**：以流的方式原样透传，不做本地缓冲与改写；`HEAD` 请求无响应体。
- **响应头**：透传目标响应头，同时过滤 hop-by-hop 头，并追加跨域头 `Access-Control-Allow-Origin: *`、`Access-Control-Allow-Methods`、`Access-Control-Allow-Headers`、`Access-Control-Expose-Headers`、`Access-Control-Max-Age`。`content-length` 与 `content-encoding` 由运行时按实际响应体重算，不透传原始值。

也就是说，除了被过滤的逐跳头和新增的跨域头，你拿到的响应与直接请求目标基本一致。目标服务器返回的错误状态（如 `404`）同样属于成功透传，不会被改写成本服务的错误 JSON。

### 错误 JSON 格式

只有**代理自身**在参数校验、鉴权、安全拦截或连接目标失败时，才会返回统一的结构化错误：

```json
{
  "error": true,
  "status": 400,
  "code": "MISSING_URL",
  "message": "缺少 url 参数",
  "detail": "请传入 encodeURIComponent 编码后的目标 URL"
}
```

字段含义：`error` 固定为 `true`；`status` 与 HTTP 状态码一致；`code` 为可程序化判断的错误码；`message` 为简要中文提示；`detail` 为补充定位信息（可能为空字符串）。错误响应同样附带跨域头，且 `Cache-Control: no-store`。

常见错误码：`MISSING_URL`、`INVALID_URL`、`UNSUPPORTED_PROTOCOL`、`INVALID_METHOD`、`INVALID_HEADERS`、`INVALID_TIMEOUT`、`TRIGGER_METHOD_NOT_GET`、`INVALID_API_KEY`、`DOMAIN_NOT_ALLOWED`、`PRIVATE_ADDRESS_BLOCKED`、`NOT_FOUND`、`UPSTREAM_TIMEOUT`、`UPSTREAM_FETCH_FAILED`、`INTERNAL_ERROR`。

---

## 7. 错误处理

| 状态码 | 含义 | 常见原因 |
| --- | --- | --- |
| `400` | 请求参数不正确 | 缺少 `url`；`url` 不是合法绝对 URL；协议非 http/https；`method` 不在允许列表；`headers` 不是合法 JSON 对象；`timeout` 非正整数；用非 GET 方法触发代理入口 |
| `401` | 鉴权失败 | 服务启用了 API Key，但 `key` 缺失或不正确 |
| `403` | 安全策略拒绝 | 目标域名不在白名单内；目标命中内网/保留地址屏蔽规则；重定向目标触发上述任一策略 |
| `404` | 路径不存在 | 访问了未定义的路径且未携带 `url` 参数（文档路径与根路径除外） |
| `500` | 服务内部错误 | 出现未预期的运行时异常；可结合日志定位 |
| `502` | 上游连接失败 | 目标 DNS 解析失败、连接被拒、TLS 握手失败、目标返回非法 `Location`、重定向次数超过上限 |
| `504` | 上游超时 | 目标在 `timeout` 指定时间内未返回（含重定向链整体耗时） |

排查建议：先看错误 JSON 的 `code` 与 `detail`；`400` 优先检查 `url` 是否编码；`403` 检查目标域名是否属于允许范围；`502`/`504` 检查目标可达性与 `timeout` 设置。

---

## 8. 安全机制

### 域名白名单

服务端可配置允许访问的域名列表，命中规则为精确匹配或其子域名（如配置 `example.com`，则 `api.example.com` 允许）。白名单为空时表示不限制访问目标，该配置仅适合本地调试，生产环境应收敛到业务所需域名。未在白名单内的目标返回 `403`。

### 内网地址屏蔽

为防护 SSRF，以下地址在转发前（以及每一次重定向跳转前）都会被强制屏蔽，返回 `403`：

- `localhost`、`127.0.0.0/8`、`0.0.0.0`、`::`、`::1`
- `192.168.0.0/16`、`10.0.0.0/8`、`172.16.0.0 ~ 172.31.255.255`
- 以 `.local`、`.internal` 结尾的域名
- 增强防护：`169.254` 链路本地、`100.64.0.0/10` 运营商级 NAT、IETF 保留与文档段（`192.0.0.0/24`、`192.0.2.0/24`、`198.18.0.0/15`、`198.51.100.0/24`、`203.0.113.0/24`）、组播与 `240.0.0.0/4` 保留段、IPv6 唯一本地/链路本地/文档段（`2001:db8::/32`）、IPv4 映射型 IPv6、十进制或十六进制整数写法的 IP

该屏蔽为强制逻辑，不提供关闭开关。

### API Key 鉴权

服务端开启后，每个代理请求都必须在查询参数中携带正确的 `key`，否则返回 `401`。密钥比较使用常量时间比较。**安全建议**：密钥不要写在前端代码、公开仓库或可分享的 URL 中；生产环境建议由服务端调用本代理，并定期轮换密钥、配合 Cloudflare 速率限制。

### 请求头过滤与凭据保护

转发时，`host`、`connection`、`transfer-encoding`、`te`、`trailer`、`upgrade`、`proxy-authorization`、`proxy-authenticate`、`keep-alive` 这些 hop-by-hop 头会从请求与响应两侧一并剔除，自定义 `headers` 中若包含它们也会被忽略。重定向逐跳校验协议、白名单与内网地址；跨源跳转会移除 `Authorization`，避免凭据泄漏到第三方。`url` 内嵌的 `user:pass@` 会被转成 Basic 头并从地址中净化。

---

## 9. 客户端调用辅助函数

手工拼接查询串容易漏编码，推荐用下面的 `buildProxyUrl`：它利用 `URLSearchParams` 自动完成所有参数值的编码，并对 `headers` 对象做 JSON 序列化。

```js
/**
 * 构造代理请求 URL，自动处理所有参数编码。
 * @param {string} base  代理服务地址，如 https://xxx.workers.dev/
 * @param {object} opts  { url, method, headers, body, timeout, key }
 * @returns {string} 可直接 fetch 的完整 URL
 */
function buildProxyUrl(base, opts = {}) {
  const { url, method, headers, body, timeout, key } = opts;
  if (!url) throw new Error('url 必填');

  const proxy = new URL(base);
  // URLSearchParams.set 会自动编码，等价于对参数值执行 encodeURIComponent
  proxy.searchParams.set('url', url);

  if (method) proxy.searchParams.set('method', method);
  if (headers) {
    proxy.searchParams.set('headers', typeof headers === 'string' ? headers : JSON.stringify(headers));
  }
  if (body !== undefined && body !== null) {
    proxy.searchParams.set('body', typeof body === 'string' ? body : JSON.stringify(body));
  }
  if (timeout !== undefined && timeout !== null) proxy.searchParams.set('timeout', String(timeout));
  if (key) proxy.searchParams.set('key', key);

  return proxy.toString();
}

// 用法
const api = 'https://http-forward-proxy.your-subdomain.workers.dev/';
const requestUrl = buildProxyUrl(api, {
  url: 'https://api.example.com/v1/items?page=2&size=20',
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Trace-Id': 'demo-001' },
  body: JSON.stringify({ name: 'demo', count: 1 }),
  timeout: 15000,
});
const response = await fetch(requestUrl);
```

该函数适用于浏览器与任何支持 `URL` / `URLSearchParams` 的现代 JavaScript 运行时。若服务端启用了 API Key，通过 `key` 字段传入即可。

---

## 10. FAQ 常见问题

**1）为什么我传的目标 URL 被截断了？**
几乎都是没有对 `url` 的值做 `encodeURIComponent`。目标 URL 里的 `&` 会被当成 Worker 参数分隔符。虽然服务带未编码兜底拼接，但遇到目标查询串中含 `method=`、`key=` 等片段时仍会失效，请改用编码或 `buildProxyUrl`。

**2）支持哪些协议？**
仅 `http://` 与 `https://`。其他协议返回 `400`（`UNSUPPORTED_PROTOCOL`）。目标地址必须是含协议与主机名的绝对 URL。

**3）超时能设多大？**
`timeout` 单位为毫秒，为正整数，上限 `30000` 毫秒（Cloudflare Workers 硬限制），默认值 `10000`。传入更大值会被自动截断到 `30000`；超时返回 `504`。

**4）响应大小有限制吗？**
代理以流式方式透传响应体，不在 Worker 内缓冲整个响应，因此不会因代理自身逻辑截断内容；但仍受 Cloudflare 账户套餐的响应体大小与 CPU 时间限制约束。大文件下载、视频流等场景建议直连目标，不要经由本代理。

**5）能在浏览器里直接调用吗？**
可以。所有响应（含错误响应）都附带 CORS 头，支持跨域 `fetch`，预检 `OPTIONS` 返回 `204`。若启用了 API Key，请注意写在前端 URL 里的密钥会暴露给使用者，生产环境建议由服务端发起调用。

**6）用户名或密码里有 `@`、`:`、`#` 等特殊字符怎么办？**
先对凭据部分做百分号编码再拼进 URL：`@` → `%40`、`:` → `%3A`、`#` → `%23`。例如密码 `p@ss:word` 写成 `https://user:p%40ss%3Aword@httpbin.org/...`，再对整条目标 URL 执行 `encodeURIComponent` 放进 `url` 参数。示例：

```
https://http-forward-proxy.your-subdomain.workers.dev/?url=https%3A%2F%2Fuser%3Ap%2540ss%253Aword%40httpbin.org%2Fbasic-auth%2Fuser%2Fp%2540ss%253Aword
```

代理会解码凭据、生成 Basic 头并净化地址，因此特殊字符不会被误当成 URL 分隔符。

**7）怎么查看调用日志？**
服务维护者可在项目目录执行 `wrangler tail` 查看实时请求日志，或在 Cloudflare Dashboard 的 Workers → 日志中排查；接入方排查问题时优先读取错误 JSON 中的 `code` 与 `detail`。

---

> 安全提示：请把代理能力当作受控接口使用。若你是服务维护者，建议配置域名白名单、启用 API Key、配置速率限制并定期查看日志；若你是接入方，请始终编码 `url`，不要在内网地址或未授权域名上调用本服务。
