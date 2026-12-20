# http-forward-proxy

运行在 Cloudflare Workers 上的 HTTP 转发代理：用一次 **GET 请求** 触发，通过查询参数描述真正要发出的请求，由 Worker 代为转发并透传响应。

纯原生 JavaScript，仅依赖 Fetch API 与 Web Standards，无 npm 依赖、无 Node.js 运行时 API。

## 目录结构

```
wrangler.toml         Wrangler 配置（名称、入口、兼容日期、Markdown 文本模块规则）
src/index.js           Worker 主逻辑（配置区集中在文件顶部）
src/security.js        主机名归一化与内网地址判定
tests/                 安全校验回归测试
docs/USAGE.md         面向接入方的完整接口文档
README.md             面向开发者的项目说明（本文件）
```

`docs/USAGE.md` 通过 `wrangler.toml` 的 Text 规则以文本模块导入，部署后可直接访问 `/usage`、`/docs`、`/docs/USAGE.md` 查看，保证文档与代码同源发布。

## 本地开发与部署

```bash
npx wrangler dev        # 本地调试，默认 http://127.0.0.1:8787
npx wrangler deploy     # 发布到 Cloudflare Workers
npx wrangler tail       # 查看实时调用日志
node --test tests/*.test.mjs   # 运行安全校验回归测试（仅依赖 Node.js 内置测试运行器）
```

部署后把 `docs/USAGE.md` 中的示例域名替换为实际的 `*.workers.dev` 地址或自定义域名即可交付给接入方。

## 配置项

全部位于 `src/index.js` 顶部 `CONFIG` 对象：

| 配置 | 说明 |
| --- | --- |
| `ALLOWED_DOMAINS` | 域名白名单（含子域名），空数组表示不限制 |
| `API_KEY` | 非空即启用 API Key 鉴权，请求须携带 `key` 参数 |
| `DEFAULT_TIMEOUT_MS` / `MAX_TIMEOUT_MS` | 默认超时与 30000ms 硬上限 |
| `ALLOWED_METHODS` | 允许转发的方法列表 |
| `HOP_BY_HOP_HEADERS` | 请求与响应两侧过滤的逐跳头 |
| `KNOWN_PARAMS` | 未编码 URL 兜底拼接的停止边界 |
| `DOC_PATHS` | 使用文档暴露路径 |
| `MAX_REDIRECTS` | 受控重定向最大跳数 |

## 能力概要

- `url` 支持完整查询串与多参数，**必须 `encodeURIComponent` 编码**；另提供未编码调用的贪婪拼接兜底。
- `https://user:pass@host/path` 内嵌凭据自动转 `Authorization: Basic` 并净化 URL。
- `headers`（JSON 字符串）、`body`、`method`、`timeout`、`key` 控制转发行为。
- 透传状态码、响应体、响应头；过滤 hop-by-hop 头；统一附加 CORS 头。
- 逐跳校验的白名单、内网地址屏蔽、`key` 鉴权与凭据跨域保护。

## 安全建议

1. 生产环境务必配置 `ALLOWED_DOMAINS`，空数组会让服务变成开放代理，存在 SSRF 与被滥用风险。
2. 生产环境启用 `API_KEY`（建议改用 Wrangler Secret 注入），并配置 Cloudflare 速率限制。
3. 内网屏蔽为强制逻辑，不提供关闭开关；重定向同样逐跳校验，避免 302 绕过。
4. 通过 `wrangler tail` 持续观察调用情况，定期轮换密钥。
