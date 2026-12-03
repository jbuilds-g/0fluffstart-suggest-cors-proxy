import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.ts";

const origin = "https://development.0fluffstart.pages.dev";
const context = { waitUntil() {} };
const envelope = '["coffee",["coffee beans","coffee grinder"],[],{}]';

function handle(provider, clientOrigin = origin, method = "GET") {
  const url = new URL("https://proxy.example");
  url.search = new URLSearchParams({ engine: provider, q: "coffee" });
  return worker.fetch(new Request(url, { method, headers: { Origin: clientOrigin } }), {}, context);
}

for (const [provider, host, contentType] of [
  ["google", "www.google.com", "text/javascript"],
  ["bing", "www.bing.com", "application/json"],
  ["duckduckgo", "ac.duckduckgo.com", "application/javascript"],
  ["brave", "search.brave.com", "application/json"],
]) {
  test(`serves JSON suggestions from ${provider}`, async (t) => {
    const upstream = t.mock.method(globalThis, "fetch", async (url, options) => {
      assert.equal(new URL(url).hostname, host);
      assert.equal(options.redirect, "manual");
      assert.equal(options.cache, "no-store");
      assert.equal(Object.keys(options.headers).some((name) => /^(cookie|authorization|origin|referer|cf-connecting-ip)$/i.test(name)), false);
      return new Response(envelope, { headers: { "Content-Type": contentType + "; charset=utf-8" } });
    });
    const response = await handle(provider);
    assert.equal(upstream.mock.callCount(), 1);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(response.headers.get("access-control-allow-origin"), origin);
    assert.deepEqual(await response.json(), ["coffee", ["coffee beans", "coffee grinder"]]);
  });
}

for (const [name, type, body] of [
  ["empty body", "application/json", ""],
  ["HTML", "text/html", "<!doctype html>"],
  ["disguised HTML", "application/javascript", "<html>challenge</html>"],
  ["JSONP", "application/javascript", `callback(${envelope});`],
  ["wrong JSON shape", "application/json", '{"error":"unavailable"}'],
  ["non-string suggestions", "application/json", '["coffee",[{"unexpected":1}]]'],
  ["oversized JSON", "application/json", JSON.stringify(["coffee", ["x".repeat(64 * 1024)]])],
]) {
  test(`rejects ${name} without returning upstream contents`, async (t) => {
    t.mock.method(globalThis, "fetch", async () => new Response(body, { headers: { "Content-Type": type } }));
    const response = await handle("duckduckgo");
    assert.equal(response.status, 502);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.match((await response.json()).error, /upstream/i);
  });
}

test("supports DuckDuckGo phrase records", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response('[{"phrase":"coffee beans"}]'));
  assert.deepEqual(await (await handle("duckduckgo")).json(), ["coffee", ["coffee beans"]]);
});

test("distinguishes a valid empty suggestion list from a blank upstream body", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response('["coffee",[]]'));
  const response = await handle("bing");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), ["coffee", []]);
});

test("rejects unknown providers and foreign browser origins before fetching", async (t) => {
  const upstream = t.mock.method(globalThis, "fetch");
  assert.equal((await handle("unknown")).status, 400);
  assert.equal((await handle("brave", "https://other.example")).status, 403);
  assert.equal(upstream.mock.callCount(), 0);
});
