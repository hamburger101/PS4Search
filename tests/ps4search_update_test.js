// SPDX-License-Identifier: MIT
// PS4Search auto-update: signature verification, manifest validation and the
// check -> download -> verify state machine (real Ed25519 via WebCrypto).
"use strict";
const assert = require("node:assert/strict"), crypto = require("node:crypto"), path = require("node:path");
const Update = require(path.join(__dirname, "..", "engine", "gecko", "orbisfox", "fixtures", "ps4search-update.js"));
const {signEnvelope, rawPublicKey} = require(path.join(__dirname, "..", "tools", "update-signing.js"));

const {publicKey, privateKey} = crypto.generateKeyPairSync("ed25519");
const pem = privateKey.export({type: "pkcs8", format: "pem"});
const PUBLIC = rawPublicKey(publicKey);
const web = {subtle: globalThis.crypto.subtle, atob: globalThis.atob, TextDecoder: globalThis.TextDecoder};
const PKG = Buffer.alloc(2 * 1024 * 1024, 7), SHA = crypto.createHash("sha256").update(PKG).digest("hex");
const manifest = (extra = {}) => ({app: "PS4Search", titleId: "PSSR00001", version: "0.2.0", pkgURL: "https://updates.example/PS4Search-0.2.0.pkg",
  size: PKG.length, sha256: SHA, notes: "Faster tabs", published: "2026-12-01T00:00:00Z", ...extra});
const config = {version: "0.1.0", manifestURL: "https://updates.example/update.json", publicKey: PUBLIC};

let passed = 0;
const tests = [];
const test = (name, body) => tests.push([name, body]);

test("versions compare numerically", () => {
  assert.equal(Update.compareVersions("0.10.0", "0.9.9"), 1);
  assert.equal(Update.compareVersions("1.0", "1.0.0"), 0);
  assert.equal(Update.compareVersions("0.1.0", "0.2.0"), -1);
  assert.throws(() => Update.parseVersion("1.0-beta"));
  assert.equal(Update.fileName("0.2"), "PS4Search-0.2.0.pkg");
});

test("a correctly signed newer manifest verifies", async () => {
  const result = await Update.verifyEnvelope(web, PUBLIC, signEnvelope(manifest(), pem), "0.1.0");
  assert.equal(result.version, "0.2.0"); assert.equal(result.newer, true); assert.equal(result.sha256, SHA);
});

test("tampered payload, wrong key and garbage are rejected", async () => {
  const envelope = JSON.parse(signEnvelope(manifest(), pem));
  const evil = Buffer.from(JSON.stringify(manifest({pkgURL: "https://evil.example/x.pkg"}))).toString("base64");
  await assert.rejects(Update.verifyEnvelope(web, PUBLIC, JSON.stringify({...envelope, payload: evil}), "0.1.0"), /signature is not valid/);
  const other = rawPublicKey(crypto.generateKeyPairSync("ed25519").publicKey);
  await assert.rejects(Update.verifyEnvelope(web, other, signEnvelope(manifest(), pem), "0.1.0"), /signature is not valid/);
  await assert.rejects(Update.verifyEnvelope(web, PUBLIC, "not json", "0.1.0"), /not JSON/);
  await assert.rejects(Update.verifyEnvelope({}, PUBLIC, signEnvelope(manifest(), pem), "0.1.0"), /WebCrypto unavailable/);
});

test("signed manifests must still be sane", async () => {
  for (const [extra, pattern] of [[{titleId: "XXXX00000"}, /different application/], [{pkgURL: "http://updates.example/a.pkg"}, /HTTPS/],
    [{sha256: "abc"}, /SHA-256/], [{size: 10}, /size/], [{version: "two"}, /Invalid version/]])
    await assert.rejects(Update.verifyEnvelope(web, PUBLIC, signEnvelope(manifest(extra), pem), "0.1.0"), pattern);
  const old = await Update.verifyEnvelope(web, PUBLIC, signEnvelope(manifest({version: "0.1.0"}), pem), "0.1.0");
  assert.equal(old.newer, false, "same version is never offered (no rollback/replay)");
});

test("config validation", () => {
  assert.equal(Update.validConfig(config), true);
  assert.equal(Update.validConfig({...config, manifestURL: ""}), false);
  assert.equal(Update.validConfig({...config, manifestURL: "http://x.example/u.json"}), false);
  assert.equal(Update.validConfig({...config, publicKey: "short"}), false);
});

function fakeIO({body = PKG, manifestText, free = Infinity} = {}) {
  let now = 1000; const files = new Map(), log = [];
  return {log, files, advance: ms => { now += ms; },
    now: () => now, logLine: null,
    fetchText: async url => { assert.equal(url, config.manifestURL); if (manifestText instanceof Error) throw manifestText; return manifestText; },
    freeBytes: async () => free,
    download: async (url, name, size, onProgress) => { onProgress(body.length / 2, size); onProgress(body.length, size); files.set("/data/pkg/" + name + ".part", body); return {path: "/data/pkg/" + name + ".part"}; },
    fileSize: async p => files.get(p).length,
    sha256File: async p => crypto.createHash("sha256").update(files.get(p)).digest("hex"),
    finalize: async (p, name) => { const target = "/data/pkg/" + name; files.set(target, files.get(p)); files.delete(p); return target; },
    remove: async p => { files.delete(p); }};
}
const withLog = io => Object.assign(io, {log: text => io.lines.push(text), lines: []});

test("update flow: check, download, verify, ready", async () => {
  const io = withLog(fakeIO({manifestText: signEnvelope(manifest(), pem)}));
  const updater = new Update.Updater({config, web, io});
  assert.equal(updater.due(true), false, "first check waits after startup");
  io.advance(Update.FIRST_CHECK_DELAY_MS);
  assert.equal(updater.due(false), false, "never before web browsing is ready");
  assert.equal(updater.due(true), true);
  const status = await updater.check();
  assert.equal(status.state, "ready"); assert.equal(status.readyPath, "/data/pkg/PS4Search-0.2.0.pkg");
  assert(io.files.has("/data/pkg/PS4Search-0.2.0.pkg")); assert(!io.files.has("/data/pkg/PS4Search-0.2.0.pkg.part"));
  assert.equal(updater.due(true), false, "no further checks once an update is ready");
});

test("a verified download from before a restart is reused; a stale one is replaced", async () => {
  const io = withLog(fakeIO({manifestText: signEnvelope(manifest(), pem)}));
  let downloads = 0; const download = io.download;
  io.download = async (...args) => { ++downloads; return download(...args); };
  io.existing = async name => io.files.has("/data/pkg/" + name) ? "/data/pkg/" + name : null;
  io.files.set("/data/pkg/PS4Search-0.2.0.pkg", PKG);
  let status = await new Update.Updater({config, web, io}).check();
  assert.equal(status.state, "ready"); assert.equal(status.readyPath, "/data/pkg/PS4Search-0.2.0.pkg");
  assert.equal(downloads, 0, "a verified earlier download is not fetched again");
  const stale = Buffer.from(PKG); stale[3] ^= 1; io.files.set("/data/pkg/PS4Search-0.2.0.pkg", stale);
  status = await new Update.Updater({config, web, io}).check();
  assert.equal(status.state, "ready"); assert.equal(downloads, 1, "a file that fails verification is downloaded again");
  assert.deepEqual(io.files.get("/data/pkg/PS4Search-0.2.0.pkg"), PKG);
});

test("a corrupted download is deleted and never marked ready", async () => {
  const bad = Buffer.from(PKG); bad[5] ^= 1;
  const io = withLog(fakeIO({body: bad, manifestText: signEnvelope(manifest(), pem)}));
  const status = await new Update.Updater({config, web, io}).check();
  assert.equal(status.state, "failed"); assert.match(status.message, /failed verification/);
  assert.equal(io.files.size, 0);
});

test("notify mode only reports; a manual check downloads", async () => {
  const io = withLog(fakeIO({manifestText: signEnvelope(manifest(), pem)}));
  const updater = new Update.Updater({config, web, io, mode: "notify"});
  assert.equal((await updater.check()).state, "available");
  assert.equal(io.files.size, 0);
  assert.equal((await updater.check({userInitiated: true})).state, "ready");
});

test("up to date, offline, low disk and unconfigured states", async () => {
  let io = withLog(fakeIO({manifestText: signEnvelope(manifest({version: "0.1.0"}), pem)}));
  let updater = new Update.Updater({config, web, io});
  assert.equal((await updater.check()).state, "current");
  assert.equal(updater.nextCheck, io.now() + Update.CHECK_INTERVAL_MS);
  io = withLog(fakeIO({manifestText: new Error("Update check failed (0x804b001e)")}));
  updater = new Update.Updater({config, web, io});
  assert.equal((await updater.check()).state, "failed");
  assert.equal(updater.nextCheck, io.now() + Update.RETRY_INTERVAL_MS, "retry in an hour");
  io = withLog(fakeIO({manifestText: signEnvelope(manifest(), pem), free: 1024}));
  assert.match((await new Update.Updater({config, web, io}).check()).message, /free space/);
  updater = new Update.Updater({config: {version: "0.1.0", manifestURL: "", publicKey: ""}, web, io});
  assert.equal(updater.status().state, "unconfigured"); assert.equal(updater.due(true), false);
  assert.equal((await updater.check({userInitiated: true})).state, "unconfigured");
});

test("off mode never checks automatically", () => {
  const io = withLog(fakeIO({manifestText: ""}));
  const updater = new Update.Updater({config, web, io, mode: "off"});
  io.advance(Update.FIRST_CHECK_DELAY_MS * 10);
  assert.equal(updater.due(true), false);
});

test("gecko download adapter calls nsIIncrementalDownload with Gecko's full argument list", async () => {
  // XPConnect rejects calls with missing arguments ("not enough arguments
  // [nsIIncrementalDownload.init]"), so the double does the same.
  const calls = [];
  const file = path => ({path, leaf: "", append(name) { this.path += "/" + name; }, exists: () => path === "/data/pkg", isSymlink: () => false,
    isDirectory: () => true, isFile: () => true, fileSize: 0, create() {}, remove() {}, initWithPath(p) { this.path = p; }});
  const Cc = {"@mozilla.org/file/local;1": {createInstance: () => file("")},
    "@mozilla.org/network/incremental-download;1": {createInstance: () => ({
      init(...args) { if (args.length < 5) throw new Error("not enough arguments [nsIIncrementalDownload.init]"); calls.push(["init", args]); },
      start(observer) { calls.push(["start"]); observer.onProgress(null, 10, 20); observer.onStopRequest(null, 0); }, cancel() {}})}};
  const Ci = {nsIFile: {DIRECTORY_TYPE: 1}, nsIIncrementalDownload: "dl"};
  globalThis.ChromeUtils = {generateQI: () => () => {}};
  const io = Update.geckoIO({Cc, Ci, io: {newURI: spec => ({spec, scheme: spec.split(":")[0]})}, ssm: {}, log() {}});
  const progress = [];
  const result = await io.download("https://updates.example/PS4Search.pkg", "PS4Search-0.3.3.pkg", 20, (got, max) => progress.push([got, max]));
  assert.equal(result.path, "/data/pkg/PS4Search-0.3.3.pkg.part");
  const [, args] = calls.find(call => call[0] === "init");
  assert.equal(args.length, 5); assert.equal(args[2], 1024 * 1024); assert.equal(args[3], 0); assert.equal(args[4], "", "no extra headers");
  assert.deepEqual(progress, [[10, 20]]);
  await assert.rejects(io.download("http://updates.example/x.pkg", "x.pkg", 1, () => {}), /HTTPS/);
  delete globalThis.ChromeUtils;
});

(async () => {
  for (const [name, body] of tests) { await body(); ++passed; console.log("ok - " + name); }
  console.log(passed + " PS4Search update tests passed");
})().catch(error => { console.error(error); process.exit(1); });
