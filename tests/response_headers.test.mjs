/**
 * 回归：透传响应头时保留多个 Set-Cookie，且统一附加的跨域头不出现多值。
 * 运行：node --test tests/response_headers.test.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const ROOT = new URL('../', import.meta.url);
const SECURITY = fs.readFileSync(new URL('src/security.js', ROOT), 'utf8')
  .replace(/^export function/gm, 'function');
const CODE = fs.readFileSync(new URL('src/index.js', ROOT), 'utf8')
  .replace(/^import usageDocument.*$/m, 'const usageDocument = "# usage";')
  .replace(/^import \{[^}]*\} from '\.\/security\.js';$/m, SECURITY)
  .replace(/^export default \{/m, 'globalThis.__worker = {');

class FakeHeaders {
  constructor() { this.items = []; }
  append(name, value) { this.items.push([name, String(value)]); }
  set(name, value) {
    this.items = this.items.filter(([n]) => n.toLowerCase() !== name.toLowerCase());
    this.items.push([name, String(value)]);
  }
  *entries() { yield* this.items; }
  values(name) { return this.items.filter(([n]) => n.toLowerCase() === name.toLowerCase()).map(([, v]) => v); }
}
class FakeResponse {
  constructor(body, init) {
    this.body = body;
    this.status = init.status;
    this.statusText = init.statusText;
    this.headers = init.headers;
  }
}

function load(upstreamHeaders) {
  const ctx = vm.createContext({
    console,
    setTimeout: () => 1,
    clearTimeout: () => {},
    AbortController, URL, URLSearchParams, Headers: FakeHeaders, Request,
    Response: FakeResponse, TextEncoder, TextDecoder, ReadableStream, btoa,
    Math, JSON, Date, Number, String, Object, Array, Set, Map, Promise, Error,
    fetch: () => Promise.resolve({ status: 200, statusText: 'OK', headers: upstreamHeaders, body: null }),
  });
  vm.runInContext(CODE, ctx, { filename: 'src/index.js' });
  return ctx;
}

test('多个 Set-Cookie 全部透传且跨域头唯一', async () => {
  const upstream = new FakeHeaders();
  upstream.append('Set-Cookie', 'sid=1; Path=/');
  upstream.append('Set-Cookie', 'theme=dark; Path=/');
  upstream.append('Content-Type', 'text/plain');
  upstream.append('Access-Control-Allow-Origin', 'https://other.example');
  const ctx = load(upstream);
  const res = await ctx.__worker.fetch(new Request(
    'https://worker.example/?url=' + encodeURIComponent('https://example.com/data')
  ));
  assert.deepEqual(res.headers.values('Set-Cookie'), ['sid=1; Path=/', 'theme=dark; Path=/']);
  assert.deepEqual(res.headers.values('Content-Type'), ['text/plain']);
  assert.deepEqual(res.headers.values('Access-Control-Allow-Origin'), ['*']);
});
