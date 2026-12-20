/**
 * 回归：单次 AbortController 的超时不仅要覆盖重定向链与响应头，
 * 也要覆盖响应体的读取过程。
 *
 * 运行：node --test tests/proxy_timeout.test.mjs
 *
 * 用 vm 加载 src/index.js（改写两处 ESM import 与默认导出），注入 Web
 * 标准 API 与受控定时器，不需要真实的 Workers 运行时。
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

function load() {
  const timers = new Map();
  let seq = 0;
  const ctx = vm.createContext({
    console,
    setTimeout: (fn) => { const id = ++seq; timers.set(id, fn); return id; },
    clearTimeout: (id) => timers.delete(id),
    AbortController, URL, URLSearchParams, Headers, Request, Response,
    TextEncoder, TextDecoder, ReadableStream, btoa,
    Math, JSON, Date, Number, String, Object, Array, Set, Map, Promise, Error,
    fetch: () => Promise.reject(new Error("fetch not configured")),
  });
  vm.runInContext(CODE, ctx, { filename: "src/index.js" });
  ctx.fireTimers = () => { for (const fn of [...timers.values()]) fn(); };
  ctx.timerCount = () => timers.size;
  return ctx;
}

const proxyGet = (ctx) => ctx.__worker.fetch(new Request(
  "https://worker.example/?url=" + encodeURIComponent("https://example.com/data")
));

const tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

test("响应体读完前不清除超时定时器", async () => {
  const ctx = load();
  ctx.fetch = () => Promise.resolve(new Response("stream-body", { status: 200 }));
  const res = await proxyGet(ctx);
  assert.equal(ctx.timerCount(), 1, "只拿到响应头时不能清除定时器");
  assert.equal(await res.text(), "stream-body");
  assert.equal(ctx.timerCount(), 0, "响应体完成后才释放定时器");
});

test("停滞的响应体会被超时中止", async () => {
  const ctx = load();
  ctx.fetch = () => Promise.resolve(new Response(
    new ReadableStream({ pull() { return new Promise(() => {}); } }),
    { status: 200 }
  ));
  const res = await proxyGet(ctx);
  assert.equal(ctx.timerCount(), 1, "响应体未读完，定时器必须仍在");
  ctx.fireTimers();
  await assert.rejects(res.text(), /超时|abort|error/i, "超时后读取必须失败而不是永久挂起");
  assert.equal(ctx.timerCount(), 0, "中止后释放定时器");
});

test("HEAD 响应没有响应体时立即释放定时器", async () => {
  const ctx = load();
  ctx.fetch = (url, opts) => {
    assert.equal(opts.method, "HEAD");
    return Promise.resolve(new Response(null, { status: 200 }));
  };
  const res = await ctx.__worker.fetch(new Request(
    "https://worker.example/?url=" + encodeURIComponent("https://example.com/data") + "&method=HEAD"
  ));
  await tick();
  assert.equal(res.status, 200);
  assert.equal(ctx.timerCount(), 0);
});

test("请求阶段失败仍释放定时器，且映射为 502", async () => {
  const ctx = load();
  ctx.fetch = () => Promise.reject(new Error("connect failed"));
  const res = await proxyGet(ctx);
  assert.equal(res.status, 502);
  assert.equal(ctx.timerCount(), 0);
});
