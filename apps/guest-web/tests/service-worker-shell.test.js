import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = path => readFileSync(resolve(root, path), "utf8");

test("service worker precaches every local JavaScript module in the guest app import graph", () => {
  const worker = read("sw.js");
  const shellMatch = worker.match(/const SHELL = \[([\s\S]*?)\];/);
  assert.ok(shellMatch, "service worker must declare its app shell");
  const cached = new Set([...shellMatch[1].matchAll(/"([^"]+)"/g)].map(match => match[1]));

  const visited = new Set();
  const visit = (path) => {
    if (visited.has(path)) return;
    visited.add(path);
    const source = read(path);
    for (const match of source.matchAll(/from\s+["'](\.\/[^"']+\.js)["']/g)) {
      const resolved = resolve(dirname(resolve(root, path)), match[1]);
      const relative = resolved.slice(root.length + 1).split(sep).join("/");
      const url = "/" + relative;
      assert.ok(cached.has(url), `missing offline cache entry for ${url}`);
      visit(relative);
    }
  };

  visit("src/main.js");
});

test("runtime deployment configuration is never precached and always bypasses the cache", () => {
  const worker = read("sw.js");
  const shellMatch = worker.match(/const SHELL = \[([\s\S]*?)\];/);
  assert.ok(shellMatch);
  const cached = new Set([...shellMatch[1].matchAll(/"([^"]+)"/g)].map(match => match[1]));
  assert.equal(cached.has("/config.js"), false);
  assert.match(worker, /url\.pathname === "\/config\.js"/);
  assert.match(worker, /fetch\(request, \{ cache: "no-store" \}\)/);
  const handlerStart = worker.indexOf('if (url.pathname === "/config.js") {');
  assert.notEqual(handlerStart, -1);
  const handlerEnd = worker.indexOf("\n  }", handlerStart);
  const handler = worker.slice(handlerStart, handlerEnd);
  assert.match(handler, /event\.respondWith\(fetch\(request, \{ cache: "no-store" \}\)\)/);
  assert.match(handler, /return;/);
});

test("cached app-shell assets refresh from network and fall back to cache offline or on server errors", () => {
  const worker = read("sw.js");
  assert.match(worker, /const SHELL_PATHS = new Set\(SHELL\)/);
  assert.match(worker, /if \(SHELL_PATHS\.has\(url\.pathname\)\)/);
  const handlerStart = worker.indexOf("if (SHELL_PATHS.has(url.pathname)) {");
  const handlerEnd = worker.indexOf("\n  }", handlerStart);
  const handler = worker.slice(handlerStart, handlerEnd);
  assert.match(handler, /fetch\(request\)\.then\(async response =>/);
  assert.match(handler, /if \(!response\.ok\) return \(await caches\.match\(request\)\) \|\| response/);
  assert.match(handler, /cache\.put\(request, response\.clone\(\)\)/);
  assert.match(handler, /\.catch\(async \(\) => \(await caches\.match\(request\)\) \|\| Response\.error\(\)/);
});
