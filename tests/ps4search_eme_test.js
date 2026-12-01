// SPDX-License-Identifier: MIT
// PS4Search ClearKey EME: builds real CENC-encrypted fragmented MP4 (AES-128-CTR,
// subsamples, 8- and 16-byte IVs) with Node's crypto, then checks the parser,
// software AES, decryption and the full EME/MSE flow against MSE doubles.
"use strict";
const assert = require("node:assert/strict"), crypto = require("node:crypto"), path = require("node:path");
const EME = require(path.join(__dirname, "..", "engine", "gecko", "orbisfox", "fixtures", "ps4search-eme.js"));

// ---- MP4 builders ----------------------------------------------------------
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const bytes = part => Buffer.isBuffer(part) ? part : typeof part === "string" ? Buffer.from(part, "latin1") : Buffer.from(part);
const box = (type, ...parts) => { const body = Buffer.concat(parts.map(bytes)); return Buffer.concat([u32(8 + body.length), Buffer.from(type, "latin1"), body]); };
const full = (type, version, flags, ...parts) => box(type, Buffer.from([version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255]), ...parts);
const KID = Buffer.from("9eb4050de44b4802932e27d75083e266", "hex"), KEY = Buffer.from("166634c675823c235a4a9446fad52e4d", "hex");
const COMMON = Buffer.from(EME.COMMON_SYSTEM_ID, "hex");
const KID2 = Buffer.from("00112233445566778899aabbccddeeff", "hex"), KEY2 = crypto.randomBytes(16);

const sinf = (format, ivSize) => box("sinf", box("frma", format), full("schm", 0, 0, "cenc", u32(0x10000)),
  box("schi", full("tenc", 0, 0, [0, 0, 1, ivSize], KID)));
const trak = (id, entry) => box("trak", full("tkhd", 0, 7, u32(0), u32(0), u32(id), Buffer.alloc(68)),
  box("mdia", box("minf", box("stbl", full("stsd", 0, 0, u32(1), entry)))));
function initSegment({pssh = true, scheme = "cenc"} = {}) {
  let video = box("encv", Buffer.alloc(78), box("avcC", [1, 66, 0, 30]), sinf("avc1", 8));
  if (scheme !== "cenc") video = Buffer.from(video.toString("latin1").replace("cenc", scheme), "latin1");
  const audio = box("enca", Buffer.alloc(28), box("esds", [0, 0, 0, 0]), sinf("mp4a", 16));
  return box("moov", ...(pssh ? [full("pssh", 1, 0, COMMON, u32(1), KID, u32(0))] : []), trak(1, video), trak(2, audio));
}
function encrypt(clear, iv, ranges, key = KEY) {
  const parts = ranges.map(([s, e]) => clear.subarray(s, e)), joined = Buffer.concat(parts);
  const cipher = crypto.createCipheriv("aes-128-ctr", key, Buffer.concat([iv, Buffer.alloc(16 - iv.length)]));
  const encrypted = Buffer.concat([cipher.update(joined), cipher.final()]), out = Buffer.from(clear);
  let at = 0; for (const [s, e] of ranges) { encrypted.copy(out, s, at, at + e - s); at += e - s; }
  return out;
}
// Track 1: 3 video samples with subsamples (8-byte IV). Track 2: 2 audio samples, whole-sample (16-byte IV).
// rotate: track 1 samples use KID2/KEY2 via a fragment-level seig sample group.
function mediaSegment({rotate = false} = {}) {
  const video = [crypto.randomBytes(100), crypto.randomBytes(260), crypto.randomBytes(37)];
  const subs = [[[10, 50], [5, 35]], [[4, 200], [16, 40]], [[37, 0]]];
  const audio = [crypto.randomBytes(48), crypto.randomBytes(33)];
  const videoIVs = video.map(() => crypto.randomBytes(8)), audioIVs = audio.map(() => Buffer.concat([crypto.randomBytes(8), Buffer.alloc(8)]));
  const encVideo = video.map((s, i) => { const ranges = []; let at = 0; for (const [c, e] of subs[i]) { at += c; if (e) ranges.push([at, at + e]); at += e; } return encrypt(s, videoIVs[i], ranges, rotate ? KEY2 : KEY); });
  const encAudio = audio.map((s, i) => encrypt(s, audioIVs[i], [[0, s.length]]));
  const build = (offset1, offset2) => box("moof", full("mfhd", 0, 0, u32(1)),
    box("traf", full("tfhd", 0, 0x20000, u32(1)), full("trun", 0, 0x201, u32(3), u32(offset1), ...video.map(s => u32(s.length))),
      full("senc", 0, 2, u32(3), ...video.map((_, i) => Buffer.concat([videoIVs[i], u16(subs[i].length), ...subs[i].map(([c, e]) => Buffer.concat([u16(c), u32(e)]))]))),
      full("saiz", 0, 0, [0], u32(3)),
      ...(rotate ? [full("sgpd", 1, 0, "seig", u32(20), u32(1), [0, 0, 1, 8], KID2), full("sbgp", 0, 0, "seig", u32(1), u32(3), u32(0x10001))] : [])),
    box("traf", full("tfhd", 0, 0x20000, u32(2)), full("trun", 0, 0x201, u32(2), u32(offset2), ...audio.map(s => u32(s.length))),
      full("senc", 0, 0, u32(2), ...audioIVs)));
  const size = build(0, 0).length, videoBytes = video.reduce((n, s) => n + s.length, 0);
  const moof = build(size + 8, size + 8 + videoBytes);
  return {segment: Buffer.concat([moof, box("mdat", ...encVideo, ...encAudio)]), clear: Buffer.concat([...video, ...audio]), mdatOffset: moof.length + 8};
}
const types = b => { const out = []; for (let o = 0; o + 8 <= b.length;) { const s = b.readUInt32BE(o); out.push(b.toString("latin1", o + 4, o + 8)); o += s; } return out; };
const has = (b, type) => b.indexOf(Buffer.from(type, "latin1")) >= 0;

const tests = []; const test = (name, body) => tests.push([name, body]);
const jwk = () => JSON.stringify({keys: [{kty: "oct", kid: EME.b64url(KID), k: EME.b64url(KEY)}], type: "temporary"});

test("software AES-128-CTR matches Node's AES for any length", () => {
  for (const length of [0, 1, 15, 16, 17, 255, 4096 + 7]) {
    const key = crypto.randomBytes(16), iv = Buffer.concat([crypto.randomBytes(8), Buffer.alloc(8)]), data = crypto.randomBytes(length);
    const cipher = crypto.createCipheriv("aes-128-ctr", key, iv), expected = Buffer.concat([cipher.update(data), cipher.final()]);
    assert.deepEqual(Buffer.from(EME.softwareCtr(new Uint8Array(key), new Uint8Array(iv), new Uint8Array(data))), expected, "length " + length);
  }
});

test("base64url and ClearKey key IDs from pssh and keyids init data", () => {
  assert.equal(EME.b64url(KID), "nrQFDeRLSAKTLifXUIPiZg"); assert.equal(EME.b64url(KEY), "FmY0xnWCPCNaSpRG-tUuTQ");
  assert.deepEqual(Buffer.from(EME.fromB64url("nrQFDeRLSAKTLifXUIPiZg")), KID);
  const pssh = full("pssh", 1, 0, COMMON, u32(2), KID, KID, u32(0));
  assert.deepEqual(EME.keyIdsFrom("cenc", new Uint8Array(pssh)).map(k => Buffer.from(k).toString("hex")), [KID.toString("hex")], "deduplicated");
  const keyids = new TextEncoder().encode(JSON.stringify({kids: ["nrQFDeRLSAKTLifXUIPiZg"]}));
  assert.deepEqual(Buffer.from(EME.keyIdsFrom("keyids", keyids)[0]), KID);
  assert.deepEqual(EME.keyIdsFrom("cenc", EME.syntheticPssh([KID.toString("hex")])).map(k => Buffer.from(k).toString("hex")), [KID.toString("hex")]);
  assert.throws(() => EME.keyIdsFrom("webm", new Uint8Array(16)), {name: "NotSupportedError"});
});

test("init segment: encrypted entries become clear, protection boxes become free", () => {
  const b = new Uint8Array(initSegment()), {tracks, pssh} = EME.parseInit(b), out = Buffer.from(b);
  assert.equal(pssh.length, 1);
  assert.deepEqual([...tracks.entries()].map(([id, t]) => [id, t.protected, t.ivSize, t.kid]), [[1, true, 8, KID.toString("hex")], [2, true, 16, KID.toString("hex")]]);
  for (const gone of ["encv", "enca", "sinf", "pssh"]) assert(!has(out, gone), gone + " removed");
  assert(has(out, "avc1") && has(out, "mp4a"));
  assert.throws(() => EME.parseInit(new Uint8Array(initSegment({scheme: "cbcs"}))), /cenc/);
});

test("key rotation: seig sample groups pick the per-sample key and are neutralized", async () => {
  const {tracks} = EME.parseInit(new Uint8Array(initSegment())), {segment, clear, mdatOffset} = mediaSegment({rotate: true});
  const keys = new Map([[KID.toString("hex"), new Uint8Array(KEY)]]);
  assert.equal((await EME.decryptSegment(new Uint8Array(segment), tracks, kid => keys.get(kid), EME.makeAes(null))).missing, KID2.toString("hex"));
  keys.set(KID2.toString("hex"), new Uint8Array(KEY2));
  const b = new Uint8Array(segment); await EME.decryptSegment(b, tracks, kid => keys.get(kid), EME.makeAes(null));
  assert.deepEqual(Buffer.from(b.subarray(mdatOffset)), clear);
  for (const gone of ["sgpd", "sbgp", "senc"]) assert(!has(Buffer.from(b.subarray(0, mdatOffset)), gone), gone + " neutralized");
});

test("media segment decrypts subsamples and whole samples in place", async () => {
  const {tracks} = EME.parseInit(new Uint8Array(initSegment())), {segment, clear, mdatOffset} = mediaSegment();
  const b = new Uint8Array(segment), keys = new Map([[KID.toString("hex"), new Uint8Array(KEY)]]);
  const missing = await EME.decryptSegment(b, tracks, () => undefined, EME.makeAes(null));
  assert.equal(missing.missing, KID.toString("hex")); assert.deepEqual(Buffer.from(b), segment, "untouched while the key is missing");
  for (const subtle of [null, globalThis.crypto.subtle]) {
    const copy = new Uint8Array(segment), result = await EME.decryptSegment(copy, tracks, kid => keys.get(kid), EME.makeAes(subtle));
    assert.equal(result.decrypted, 4, "the fully clear third video sample needs no decryption");
    assert.deepEqual(Buffer.from(copy.subarray(mdatOffset)), clear, (subtle ? "WebCrypto" : "software") + " output equals the clear samples");
    for (const gone of ["senc", "saiz"]) assert(!has(Buffer.from(copy), gone));
  }
});

// ---- MSE / DOM doubles --------------------------------------------------------
function page({secure = true} = {}) {
  class Target {
    constructor() { this._l = {}; }
    addEventListener(type, fn, options) { (this._l[type] ||= []).push({fn, once: !!options?.once}); }
    removeEventListener(type, fn) { this._l[type] = (this._l[type] || []).filter(l => l.fn !== fn); }
    dispatchEvent(event) { if (!event.target) event.target = this; for (const l of [...(this._l[event.type] || [])]) { if (l.once) this.removeEventListener(event.type, l.fn); l.fn.call(this, event); } return true; }
  }
  class Event { constructor(type) { this.type = type; } }
  class HTMLMediaElement extends Target {}
  Object.defineProperty(HTMLMediaElement.prototype, "src", {configurable: true, get() { return this._src || ""; }, set(value) { this._src = value; }});
  class SourceBuffer extends Target {
    constructor() { super(); this.appended = []; this._updating = false; }
    get updating() { return this._updating; }
    appendBuffer(data) {
      if (this._updating) throw new DOMException("still updating", "InvalidStateError");
      this.appended.push(Buffer.from(data.buffer ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data)));
      this._updating = true; setTimeout(() => { this._updating = false; this.dispatchEvent({type: "updateend"}); }, 2);
    }
    abort() {}
  }
  class MediaSource extends Target { static isTypeSupported(type) { return /mp4/.test(type); } addSourceBuffer() { return new SourceBuffer(); } }
  class MediaCapabilities { decodingInfo(c) { return Promise.resolve({supported: /mp4/.test(c?.video?.contentType || c?.audio?.contentType || ""), smooth: true, powerEfficient: false}); } }
  let urls = 0;
  return {navigator: {mediaCapabilities: new MediaCapabilities()}, MediaCapabilities, HTMLMediaElement, SourceBuffer, MediaSource, Event, URL: {createObjectURL: () => "blob:test/" + (++urls)},
    setTimeout, isSecureContext: secure, crypto: globalThis.crypto, Promise, DOMException, TypeError};
}
const config = [{initDataTypes: ["cenc"], videoCapabilities: [{contentType: 'video/mp4; codecs="avc1.42E01E"'}], audioCapabilities: [{contentType: 'audio/mp4; codecs="mp4a.40.2"'}]}];
const until = async (check, what) => { for (let i = 0; i < 200; ++i) { if (check()) return; await new Promise(r => setTimeout(r, 5)); } assert.fail("timed out waiting for " + what); };

for (const secure of [true, false]) test("EME flow plays encrypted MSE content (" + (secure ? "WebCrypto" : "software AES on http") + ")", async () => {
  const win = page({secure}), {aes} = EME.install(win);
  assert.equal(aes.native, secure);
  await assert.rejects(win.navigator.requestMediaKeySystemAccess("com.widevine.alpha", config), {name: "NotSupportedError"});
  await assert.rejects(win.navigator.requestMediaKeySystemAccess(EME.CLEARKEY, [{initDataTypes: ["cenc"], videoCapabilities: [{contentType: "video/webm"}]}]), {name: "NotSupportedError"});
  await assert.rejects(win.navigator.requestMediaKeySystemAccess(EME.CLEARKEY, [{initDataTypes: ["cenc"], videoCapabilities: [{contentType: 'video/mp4; codecs="avc1"', encryptionScheme: "cbcs"}]}]), {name: "NotSupportedError"});
  const access = await win.navigator.requestMediaKeySystemAccess(EME.CLEARKEY, config);
  assert.equal(access.keySystem, "org.w3.clearkey"); assert.equal(access.getConfiguration().sessionTypes[0], "temporary");
  const mediaKeys = await access.createMediaKeys(), video = new win.HTMLMediaElement();
  assert.equal(video.mediaKeys, null); await video.setMediaKeys(mediaKeys); assert.equal(video.mediaKeys, mediaKeys);
  const events = []; video.addEventListener("encrypted", e => events.push(e)); video.addEventListener("waitingforkey", e => events.push(e));
  const source = new win.MediaSource(); video.src = win.URL.createObjectURL(source); const buffer = source.addSourceBuffer('video/mp4; codecs="avc1.42E01E"');

  buffer.appendBuffer(initSegment());
  assert.equal(buffer.appended.length, 1, "init appended synchronously"); assert(has(buffer.appended[0], "avc1") && !has(buffer.appended[0], "encv"));
  const {segment, clear, mdatOffset} = mediaSegment();
  buffer.appendBuffer(segment); assert.equal(buffer.updating, true, "queued segment keeps the buffer updating");
  await until(() => events.some(e => e.type === "waitingforkey"), "waitingforkey");
  assert.equal(buffer.appended.length, 1, "nothing appended before the key");
  const encrypted = events.find(e => e.type === "encrypted"); assert.equal(encrypted.initDataType, "cenc");

  const session = mediaKeys.createSession(), messages = [];
  session.addEventListener("message", e => messages.push(e)); let statusEvents = 0; session.onkeystatuseschange = () => ++statusEvents;
  await session.generateRequest(encrypted.initDataType, encrypted.initData);
  await until(() => messages.length, "license request");
  const request = JSON.parse(Buffer.from(messages[0].message)); assert.equal(messages[0].messageType, "license-request");
  assert.deepEqual(request, {kids: ["nrQFDeRLSAKTLifXUIPiZg"], type: "temporary"});
  await assert.rejects(session.update(new TextEncoder().encode("{}")), TypeError);
  await session.update(new TextEncoder().encode(jwk()));
  await until(() => buffer.appended.length === 2, "decrypted append");
  assert.deepEqual(buffer.appended[1].subarray(mdatOffset), clear, "MSE received the clear samples");
  assert.equal(session.keyStatuses.get(KID), "usable"); assert.equal(statusEvents, 1);
  await until(() => !buffer.updating, "idle");

  // Later segments decrypt without waiting; clear (unencrypted) content passes through untouched.
  const next = mediaSegment(); buffer.appendBuffer(next.segment);
  await until(() => buffer.appended.length === 3, "second segment"); assert.deepEqual(buffer.appended[2].subarray(next.mdatOffset), next.clear);
  await until(() => !buffer.updating, "idle");
  const plain = source.addSourceBuffer("video/mp4"), raw = box("moov", trak(1, box("avc1", Buffer.alloc(78))));
  plain.appendBuffer(raw); assert.deepEqual(plain.appended[0], raw);
  await session.close(); assert.equal(session.keyStatuses.size, 0);
});

test("stubs reject DRM key systems without loading, and load ClearKey on demand", async () => {
  const win = page(); let loads = 0;
  const Cu = {exportFunction: fn => fn, cloneInto: value => ({...value})};
  const media = keySystem => ({type: "media-source", video: {contentType: 'video/mp4; codecs="avc1.42E01E"', width: 1280, height: 720, bitrate: 2e6, framerate: 30},
    keySystemConfiguration: {keySystem, initDataType: "cenc", video: {robustness: ""}}});
  const installed = EME.installStubs({Cu, window: win, loadShim: target => { ++loads; EME.install(target); }});
  assert.equal(installed, true);
  await assert.rejects(win.navigator.requestMediaKeySystemAccess("com.widevine.alpha", config), {name: "NotSupportedError"});
  await assert.rejects(win.navigator.requestMediaKeySystemAccess("com.microsoft.playready", config), {name: "NotSupportedError"});
  const widevineInfo = await win.navigator.mediaCapabilities.decodingInfo(media("com.widevine.alpha"));
  assert.equal(widevineInfo.supported, false); assert.equal(widevineInfo.keySystemAccess, null);
  assert.equal((await win.navigator.mediaCapabilities.decodingInfo({type: "media-source", video: {contentType: "video/mp4"}})).supported, true, "plain queries untouched");
  assert.equal(loads, 0, "DRM probes (e.g. YouTube) never load the shim");
  assert.equal(new win.HTMLMediaElement().mediaKeys, null);
  assert.equal(typeof win.MediaKeySystemAccess.prototype.getConfiguration, "function", "feature detection loads the shim");
  assert.equal(loads, 1);
  const access = await win.navigator.requestMediaKeySystemAccess(EME.CLEARKEY, config);
  assert.equal(access.keySystem, EME.CLEARKEY); assert.equal(loads, 1);
  const clearKeyInfo = await win.navigator.mediaCapabilities.decodingInfo(media(EME.CLEARKEY));
  assert.equal(clearKeyInfo.supported, true, "MediaCapabilities path (Shaka 4) finds ClearKey");
  assert.equal(clearKeyInfo.keySystemAccess.keySystem, EME.CLEARKEY);
  assert(await clearKeyInfo.keySystemAccess.createMediaKeys() instanceof win.MediaKeys, "its MediaKeys are PS4Search's");
  assert.equal((await win.navigator.mediaCapabilities.decodingInfo(media("com.widevine.alpha"))).supported, false);
  assert.equal(EME.installStubs({Cu, window: win, loadShim() {}}), false, "never installed twice");
  const broken = page(); EME.installStubs({Cu, window: broken, loadShim() { throw Error("no sandbox"); }});
  await assert.rejects(broken.navigator.requestMediaKeySystemAccess(EME.CLEARKEY, config), {name: "NotSupportedError"});
  assert.equal(broken.MediaKeys, undefined);
});

(async () => {
  let passed = 0;
  for (const [name, body] of tests) { await body(); ++passed; console.log("ok - " + name); }
  console.log(passed + " PS4Search ClearKey EME tests passed");
})().catch(error => { console.error(error); process.exit(1); });
