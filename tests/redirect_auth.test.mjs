/**
 * 回归：重定向链上的 Authorization 清理必须逐跳判断，而不是只与起始来源比较。
 *
 * 运行：node --test tests/redirect_auth.test.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const ROOT = new URL("../", import.meta.url);
const SECURITY = fs.readFileSync(new URL("src/security.js", ROOT), "utf8")
  .replace(/^export function/gm, "function");
const CODE = fs.readFileSync(new URL("src/index.js", ROOT), "utf8")
  .replace(/^import usageDocument.*$/m, 'const usageDocument = "# usage";')
  .replace(/^import \{[^}]*\} from '\.\/security\.js';$/m, SECURITY)
  .replace(/^export default \{/m, "globalThis.__worker = {");

function load(responses) {
  const seen = [];
  const ctx = vm.createContext({
    console,
    setTimeout: () => 1,
    clearTimeout: () => {},
    AbortController, URL, URLSearchParams, Headers, Request, Response,
    TextEncoder, TextDecoder, ReadableStream, btoa,
    Math, JSON, Date, Number, String, Object, Array, Set, Map, Promise, Error,
    fetch: (url, opts) => {
      seen.push({ url, auth: new Headers(opts.headers).get("authorization") });
      return Promise.resolve(responses[seen.length - 1] ?? new Response("ok", { status: 200 }));
    },
  });
  vm.runInContext(CODE, ctx, { filename: "src/index.js" });
  return { ctx, seen };
}

const redirect = (location) => new Response(null, {
  status: 302,
  headers: { location },
});

const proxyRequest = (ctx, query = "") => ctx.__worker.fetch(new Request(
  "https://worker.example/?" + query + (query ? "&" : "") +
  "url=" + encodeURIComponent("https://a.example/start")
));

test("中途跨源再跳回起始域名时，上一跳设置的凭据必须被清理", async () => {
  const { ctx, seen } = load([
    redirect("https://user:secret@b.example/next"),
    redirect("https://a.example/final"),
  ]);
  const res = await proxyRequest(ctx);
  assert.equal(res.status, 200);
  assert.equal(seen.length, 3);
  assert.equal(seen[1].auth, "Basic dXNlcjpzZWNyZXQ=", "内嵌凭据应转成 Basic 头发给 B");
  assert.equal(seen[2].auth, null, "从 B 跳回 A 属于跨源，Authorization 不应继续携带");
});

test("起始自定义凭据在同域跳转时保留、跨域跳转时移除", async () => {
  const { ctx, seen } = load([
    redirect("https://a.example/second"),
    redirect("https://b.example/third"),
  ]);
  await proxyRequest(ctx, "headers=" + encodeURIComponent('{"Authorization":"Bearer token"}'));
  assert.equal(seen.length, 3);
  assert.equal(seen[0].auth, "Bearer token");
  assert.equal(seen[1].auth, "Bearer token", "同源跳转应保留凭据");
  assert.equal(seen[2].auth, null, "跨源跳转应移除凭据");
});

test("起始域名内嵌凭据跨源跳转时移除", async () => {
  const { ctx, seen } = load([redirect("https://b.example/next")]);
  await ctx.__worker.fetch(new Request(
    "https://worker.example/?url=" +
    encodeURIComponent("https://user:secret@a.example/start")
  ));
  assert.equal(seen.length, 2);
  assert.equal(seen[0].auth, "Basic dXNlcjpzZWNyZXQ=");
  assert.equal(seen[0].url, "https://a.example/start", "凭据应从 URL 中净化");
  assert.equal(seen[1].auth, null);
});
