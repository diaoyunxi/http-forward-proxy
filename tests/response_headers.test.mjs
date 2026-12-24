/**
 * 回归：上游响应中的多个 Set-Cookie 必须逐条透传，不能被覆盖成一条。
 *
 * 运行：node --test tests/response_headers.test.mjs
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

function load(upstream) {
  const ctx = vm.createContext({
    console,
    setTimeout: () => 1,
    clearTimeout: () => {},
    AbortController, URL, URLSearchParams, Headers, Request, Response,
    TextEncoder, TextDecoder, ReadableStream, btoa,
    Math, JSON, Date, Number, String, Object, Array, Set, Map, Promise, Error,
    fetch: () => Promise.resolve(upstream),
  });
  vm.runInContext(CODE, ctx, { filename: "src/index.js" });
  return ctx;
}

const get = (ctx) => ctx.__worker.fetch(new Request(
  "https://worker.example/?url=" + encodeURIComponent("https://example.com/login")
));

test("多个 Set-Cookie 全部透传", async () => {
  const upstream = new Response("ok", { status: 200 });
  upstream.headers.append("set-cookie", "session=abc; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Path=/; HttpOnly");
  upstream.headers.append("set-cookie", "pref=dark; Path=/api; Secure");
  upstream.headers.set("x-upstream", "v1");

  const res = await get(load(upstream));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-upstream"), "v1");
  assert.deepEqual(res.headers.getSetCookie(), [
    "session=abc; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Path=/; HttpOnly",
    "pref=dark; Path=/api; Secure",
  ]);
});

test("上游 content-length / content-encoding 不透传", async () => {
  const upstream = new Response("ok", { status: 200 });
  upstream.headers.set("content-length", "999");
  upstream.headers.set("content-encoding", "gzip");
  upstream.headers.set("connection", "keep-alive");

  const res = await get(load(upstream));
  assert.equal(res.headers.get("content-length"), null);
  assert.equal(res.headers.get("content-encoding"), null);
  assert.equal(res.headers.get("connection"), null);
});
