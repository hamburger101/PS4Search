// SPDX-License-Identifier: MIT
// Host-side tests for PS4Search search suggestions (no console required).
"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
const S = require(path.join(__dirname, "..", "engine", "gecko", "orbisfox", "fixtures", "ps4search-suggest.js"));
let passed = 0;
const tests = [], test = (name, body) => tests.push([name, body]);
const settle = () => new Promise(resolve => setImmediate(resolve));

test("only plain words are sent: never addresses, paths, keywords or forced searches", () => {
  assert.equal(S.wanted("  ps4   games "), "ps4 games");
  for (const text of ["", "a", "https://example.com", "example.com/path", "@yt cats", "?cats", "user@example.com", "x".repeat(101), "a\u0000b", null, 5])
    assert.equal(S.wanted(text), "", String(text));
});

test("every endpoint is HTTPS and the words are encoded; engines without one give nothing", () => {
  for (const [engine, url] of Object.entries(S.ENDPOINTS)) assert.match(url, /^https:\/\//, engine);
  assert(S.endpoint("google", "a b&c").endsWith("a%20b%26c"));
  assert.equal(S.endpoint("startpage", "cats"), ""); assert.equal(S.endpoint("custom", "cats"), ""); assert.equal(S.endpoint("__proto__", "cats"), "");
});

test("responses are parsed defensively", () => {
  assert.deepEqual(S.parse(JSON.stringify(["ca", ["cats", "Cats", "  car  wash ", "ca", 5, null, "x".repeat(200), "cab"]]), "ca"), ["cats", "car wash", "cab"]);
  assert.deepEqual(S.parse("not json"), []); assert.deepEqual(S.parse("{}"), []); assert.deepEqual(S.parse(JSON.stringify(["q", "nope"])), []);
  assert.deepEqual(S.parse("x".repeat(S.MAX_RESPONSE + 1)), []);
  assert.equal(S.parse(JSON.stringify(["q", Array.from({length: 30}, (_, i) => "item " + i)])).length, S.MAX_ITEMS);
});

test("asks once typing has paused, caches the answer and bumps the revision", async () => {
  let now = 1000; const asked = [];
  const s = new S.Suggester({now: () => now, fetch: async url => { asked.push(url); return JSON.stringify(["cat", ["cats", "cat food"]]); }});
  assert.deepEqual(s.query("cat"), []); assert.equal(s.tick(), false, "still typing");
  now += S.DELAY_MS; assert.equal(s.tick(), true); assert.equal(s.tick(), false, "one request at a time");
  await settle(); await settle();
  assert.equal(asked.length, 1); assert.equal(s.revision, 1); assert.deepEqual(s.query("cat"), ["cats", "cat food"]);
  now += 5000; assert.equal(s.tick(), false, "answered from the cache");
  s.query(""); assert.equal(s.tick(), false, "nothing is sent after typing ends");
  s.clear(); assert.deepEqual(s.query("cat"), []);
});

test("off, private tabs and addresses send nothing; failures back off", async () => {
  let now = 0, on = false, fail = true; const asked = [];
  const s = new S.Suggester({now: () => now, enabled: () => on, fetch: async url => { asked.push(url); if (fail) throw new Error("offline"); return "[\"x\",[\"xy\"]]"; }});
  s.query("cats"); now += 1000; assert.equal(s.tick(), false);
  on = true; s.query("https://example.com/"); now += 1000; assert.equal(s.tick(), false);
  s.query("cats"); now += 1000; assert.equal(s.tick(), true); await settle(); await settle();
  assert.equal(asked.length, 1); now += 1000; assert.equal(s.tick(), false, "waits after a failure");
  fail = false; now += 2000; assert.equal(s.tick(), true); await settle(); await settle();
  assert.deepEqual(s.query("cats"), ["xy"]);
});

(async () => {
  for (const [name, body] of tests) { await body(); ++passed; console.log("ok - " + name); }
  console.log(passed + " PS4Search suggestion tests passed");
})().catch(error => { console.error(error); process.exit(1); });
