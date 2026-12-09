// SPDX-License-Identifier: MIT
// Host-side tests for PS4Search's own policy modules (no console required).
"use strict";
const assert = require("node:assert/strict");
const path = require("node:path"), vm = require("node:vm"), fs = require("node:fs");
const fixtures = path.join(__dirname, "..", "engine", "gecko", "orbisfox", "fixtures");
const Tabs = require(path.join(fixtures, "ps4search-tabs.js"));
const Media = require(path.join(fixtures, "ps4search-media.js"));
const Memory = require(path.join(fixtures, "ps4search-memory.js"));
let passed = 0;
const tests = [], test = (name, body) => tests.push([name, body]);
const same = (a, b, message) => assert.equal(JSON.stringify(a), JSON.stringify(b), message);

test("limits keep the engine's three-context invariant", () => {
  assert.equal(Tabs.MAX_TABS, 20);
  assert.equal(Tabs.MAX_LIVE_TABS, 3);
  assert.equal(Tabs.clampLive(9), 3);
  assert.equal(Tabs.clampLive(0), 1);
  assert.equal(Tabs.DEFAULT_LIVE_TABS, 2, "two loaded tabs by default (0.3.7)");
  assert.equal(Tabs.clampLive("2"), Tabs.DEFAULT_LIVE_TABS, "non-numbers fall back to the default");
});

const tabs = (...specs) => specs.map(([id, live, lastActive]) => ({id, live, lastActive}));

test("victims: no suspension while there is a free live slot", () => {
  assert.deepEqual(Tabs.victims(tabs(["a", true, 1], ["b", true, 2]), 3, "b"), []);
});

test("victims: least recently used live tab is suspended first", () => {
  const list = tabs(["a", true, 5], ["b", true, 1], ["c", true, 9], ["d", false, 0]);
  assert.deepEqual(Tabs.victims(list, 3, "c"), ["b"]);
});

test("victims: kept and protected tabs are never chosen", () => {
  const list = tabs(["a", true, 1], ["b", true, 2], ["c", true, 3]);
  assert.deepEqual(Tabs.victims(list, 3, "c", tab => tab.id === "a"), ["b"]);
  assert.equal(Tabs.victims(list, 3, "c", tab => tab.id !== "c"), null);
});

test("victims: lower limit frees several slots", () => {
  const list = tabs(["a", true, 1], ["b", true, 2], ["c", true, 3]);
  assert.deepEqual(Tabs.victims(list, 2, "c"), ["a", "b"]);
  // Limit 1 leaves no room beside a kept live tab.
  assert.equal(Tabs.victims(list, 1, "c"), null);
  assert.deepEqual(Tabs.victims(list, 1, undefined), ["a", "b", "c"]);
});

test("shrinkTo keeps the active tab under memory pressure", () => {
  const list = tabs(["a", true, 9], ["b", true, 2], ["c", true, 3]);
  assert.deepEqual(Tabs.shrinkTo(list, 1, "a"), ["b", "c"]);
  assert.deepEqual(Tabs.shrinkTo(list, 3, "a"), []);
});

test("stripWindow is a wrapping previous/active/next carousel", () => {
  const ids = ["t0", "t1", "t2", "t3", "t4", "t5"];
  assert.deepEqual(Tabs.stripWindow(ids, "t0"), ["t5", "t0", "t1"]);
  assert.deepEqual(Tabs.stripWindow(ids, "t3"), ["t2", "t3", "t4"]);
  assert.deepEqual(Tabs.stripWindow(ids, "t5"), ["t4", "t5", "t0"]);
  assert.deepEqual(Tabs.stripWindow(["a", "b"], "b"), ["a", "b"]);
  assert.deepEqual(Tabs.stripWindow(["a", "b", "c"], "a"), ["a", "b", "c"]);
});

// The native layer's L1/R1 rule (src/native_chrome.cpp): step within the
// strip's slots from the active (or pending) tab, wrapping inside the strip.
test("L1/R1 through the strip visits every tab in order, both ways", () => {
  const ids = Array.from({length: 20}, (_, i) => "t" + i);
  const press = (active, delta) => {
    const strip = Tabs.stripWindow(ids, active), index = strip.indexOf(active);
    return strip[(index + (delta < 0 ? strip.length - 1 : 1)) % strip.length];
  };
  let tab = "t0";
  for (let i = 1; i <= 20; ++i) { tab = press(tab, 1); assert.equal(tab, ids[i % 20]); }
  for (let i = 19; i >= 0; --i) { tab = press(tab, -1); assert.equal(tab, ids[i]); }
});

test("session round-trips 20 tabs with scroll and zoom, drops unsafe and duplicate entries", () => {
  const entries = Array.from({length: 25}, (_, i) => ({url: "https://site" + i + ".example/", title: "Site " + i, scrollX: 0, scrollY: i * 10, zoom: 110}));
  entries.splice(3, 0, {url: "javascript:alert(1)"}, {url: "https://u:p@x.example/"}, {url: entries[0].url});
  const parsed = Tabs.parseSession(Tabs.serializeSession(entries));
  assert.equal(parsed.length, 20);
  assert.equal(parsed[5].scrollY, 50);
  assert.equal(parsed[0].zoom, 110);
  assert.ok(parsed.every(item => /^https:\/\/site\d+\.example\/$/.test(item.url)));
  assert.deepEqual(Tabs.parseSession(JSON.stringify(["https://legacy.example/"]))[0].url, "https://legacy.example/");
  assert.deepEqual(Tabs.parseSession("not json"), []);
  assert.ok(Tabs.serializeSession(entries).length <= Tabs.MAX_SESSION_BYTES);
});

test("streamKind detects HLS/DASH by MIME type or path only", () => {
  assert.equal(Media.streamKind("https://cdn.example/live/index.m3u8?token=1"), "hls");
  assert.equal(Media.streamKind("https://cdn.example/a/manifest.mpd"), "dash");
  assert.equal(Media.streamKind("https://cdn.example/video", "application/x-mpegURL"), "hls");
  assert.equal(Media.streamKind("https://cdn.example/video", "application/dash+xml; profiles=x"), "dash");
  assert.equal(Media.streamKind("https://cdn.example/clip.mp4"), null);
  assert.equal(Media.streamKind("https://cdn.example/page?file=x.m3u8"), null);
  assert.equal(Media.streamKind("file:///app0/x.m3u8"), null);
});

test("attachScript passes only JSON literals into the page sandbox", () => {
  const hostile = "https://x.example/a.m3u8\"));alert(1);((\"";
  const script = Media.attachScript("hls", "s1", hostile);
  assert.ok(script.includes(JSON.stringify(hostile)));
  assert.ok(!script.includes("alert(1);(("+'"'+")") || script.includes(JSON.stringify(hostile)));
  // The generated code must parse.
  assert.doesNotThrow(() => new Function(script));
  assert.doesNotThrow(() => new Function(Media.attachScript("dash", "s2", "https://x.example/m.mpd")));
});

test("attachScript HLS player runs against a fake page and attaches", () => {
  const calls = [];
  const video = {removeAttribute: name => calls.push("remove:" + name), autoplay: false};
  class Hls { constructor(config) { calls.push("config:" + config.maxBufferLength); }
    static isSupported() { return true; } on() {} loadSource(url) { calls.push("load:" + url); } attachMedia(v) { calls.push("attach:" + (v === video)); } }
  Hls.Events = {ERROR: "e"}; Hls.ErrorTypes = {};
  const self = {Hls}, document = {querySelector: selector => selector === '[data-ps4search-stream="s1"]' ? video : null};
  const result = new Function("self", "Hls", "document", "return " + Media.attachScript("hls", "s1", "https://x.example/a.m3u8"))(self, Hls, document);
  assert.equal(result, "attached");
  assert.deepEqual(calls, ["config:20", "remove:src", "load:https://x.example/a.m3u8", "attach:true"]);
});

// Real vendored libraries, evaluated like Cu.Sandbox(window,{sandboxPrototype:window,
// wantXrays:false}): a fresh global whose prototype is the page window.
test("vendored hls.js/dash.js bind globals the attach script can find", () => {
  const vm = require("node:vm"), fs = require("node:fs");
  const media = path.join(__dirname, "..", "engine", "assets", "media");
  for (const [file, kind, name, type] of [["hls.light.min.js", "hls", "Hls", "function"], ["dash.mediaplayer.min.js", "dash", "dashjs", "object"]]) {
    const page = {navigator: {userAgent: "test"}, location: {href: "https://x.example/"}, console,
      setTimeout, clearTimeout, setInterval, clearInterval, getComputedStyle: () => ({}), addEventListener() {}, removeEventListener() {},
      document: {querySelector: () => ({removeAttribute() {}}), createElement: () => ({style: {}, setAttribute() {}, appendChild() {}}),
        addEventListener() {}, removeEventListener() {}, head: {appendChild() {}}, body: {appendChild() {}}, documentElement: {style: {}}}};
    page.self = page; page.window = page;
    const sandbox = vm.createContext(Object.create(page));
    vm.runInContext(fs.readFileSync(path.join(media, file), "utf8"), sandbox, {filename: file});
    assert.equal(vm.runInContext("typeof " + name, sandbox), type, name + " must be reachable unqualified");
    // No MediaSource in this fake page: the player must decline, not throw.
    assert.equal(vm.runInContext(Media.attachScript(kind, "s1", "https://x.example/a." + (kind === "hls" ? "m3u8" : "mpd")), sandbox), "unsupported");
  }
});

test("memory governor drops to one live tab and recovers after a delay", () => {
  const governor = new Memory.Governor(3);
  assert.equal(governor.limit(0), 3);
  assert.equal(governor.pressure(1000), 1);
  assert.equal(governor.limit(5000), 1);
  assert.equal(governor.relieved(10000), 2);
  assert.equal(governor.limit(10000 + Memory.RECOVERY_DELAY_MS - 1), 2);
  assert.equal(governor.limit(10000 + Memory.RECOVERY_DELAY_MS), 3);
  governor.setPreferred(1);
  assert.equal(governor.limit(10000 + Memory.RECOVERY_DELAY_MS), 1);
});

test("crash recorder: memory status parses both pools and the script heap, ignoring junk", () => {
  assert.deepEqual({...Memory.parseStatus("flexible=52428800;direct=1073741824;gc=268435456")},
    {flexible: 52428800, direct: 1073741824, gc: 268435456});
  assert.deepEqual({...Memory.parseStatus("flexible=-1;direct=x;evil=5;gc=7")}, {flexible: -1, gc: 7});
  assert.deepEqual({...Memory.parseStatus(undefined)}, {});
});

test("crash recorder: an unclean record becomes a one-line notice, a clean one none", () => {
  const status = "flexible=41943040;direct=157286400;gc=734003200";
  const crashed = Memory.sessionRecord({url: "https://games.example/ps4", title: "PS4 games", status, tabs: 2, live: 1,
    pressured: true, started: 1000, now: 9000});
  const record = JSON.parse(crashed);
  assert.equal(record.clean, false);
  assert.equal(record.memory.gc, 734003200);
  const notice = Memory.crashNotice(crashed);
  assert.match(notice, /did not exit normally/);
  assert.match(notice, /PS4 games \(https:\/\/games\.example\/ps4\)/);
  assert.match(notice, /40 MB flexible, 150 MB direct; script heap 700 MB; low-memory mode was on\./);
  assert.equal(Memory.crashNotice(Memory.sessionRecord({url: "https://a.example/", status, clean: true})), null);
  // Unknown memory and a missing page still read sensibly; damaged files are ignored.
  assert.match(Memory.crashNotice(Memory.sessionRecord({status: "flexible=-1"})), /Page open then: none\. Memory free then: unknown flexible, unknown direct; script heap unknown\./);
  for (const bad of ["", "{", "null", '{"version":2,"clean":false}', '{"version":1}']) assert.equal(Memory.crashNotice(bad), null, bad);
  // Long addresses are cut so the record stays far below the native 4096-byte limit.
  assert(Memory.sessionRecord({url: "https://x.example/" + "a".repeat(9000), title: "t".repeat(900), status}).length < 1600);
});

const Blocker = require(path.join(fixtures, "ps4search-blocker.js"));

test("blocker: listed hosts match with their subdomains only", () => {
  assert.equal(Blocker.listed("securepubads.g.doubleclick.net"), "doubleclick.net");
  assert.equal(Blocker.listed("WWW.Google-Analytics.com."), "google-analytics.com");
  assert.equal(Blocker.listed("notdoubleclick.net"), null);
  assert.equal(Blocker.listed("doubleclick.net.example.org"), null);
  assert.equal(Blocker.listed("www.google.com"), null, "search, sign-in and video hosts are not listed");
  for (const safe of ["gstatic.com", "googleapis.com", "fbcdn.net", "twimg.com", "ytimg.com", "googlevideo.com", "recaptcha.net", "cloudflare.com", "jsdelivr.net", "akamaihd.net"])
    assert.equal(Blocker.listed("x." + safe), null, safe + " must never be blocked");
  assert(Blocker.HOSTS.size > 150);
});

test("blocker: only third-party subresources are blocked, never pages, and never with blocking off", () => {
  const block = (requestHost, topHost, extra = {}) => Blocker.shouldBlock({requestHost, topHost, ...extra});
  assert.equal(block("ad.doubleclick.net", "news.example"), true);
  assert.equal(block("ad.doubleclick.net", "news.example", {document: true}), false);
  assert.equal(block("ad.doubleclick.net", "news.example", {enabled: false}), false);
  assert.equal(block("ad.doubleclick.net", "www.doubleclick.net"), false, "first party");
  assert.equal(block("cdn.news.example", "news.example"), false);
  assert.equal(block("ad.doubleclick.net", ""), false, "no top-level site known");
  assert.equal(block("ads.yahoo.com", "mail.yahoo.com"), false, "same site via the registrable domain");
  assert.equal(Blocker.fallbackSite("a.b.news.co.uk"), "news.co.uk");
  assert.equal(Blocker.fallbackSite("www.example.com"), "example.com");
  assert.equal(block("x.criteo.com", "shop.example", {site: () => { throw new Error("no eTLD data"); }}), true, "falls back when the eTLD service fails");
});

test("blocker: per-site exceptions are normalised, bounded and persisted", () => {
  const saved = [];
  const list = new Blocker.Exceptions('["WWW.News.Example", "bad host", 5, "news.example"]', value => saved.push(value));
  assert.deepEqual(list.snapshot(), ["news.example"]);
  assert(list.has("www.news.example"));
  assert.equal(Blocker.shouldBlock({requestHost: "ad.doubleclick.net", topHost: "www.news.example", exceptions: list}), false);
  assert.equal(list.toggle("shop.example"), true); assert.equal(list.toggle("www.shop.example"), false);
  assert.deepEqual(JSON.parse(saved.at(-1)), ["news.example"]);
  assert.throws(() => list.toggle(""), /websites/);
  const full = new Blocker.Exceptions(JSON.stringify(Array.from({length: 250}, (_, i) => "site" + i + ".example")));
  assert.equal(full.snapshot().length, Blocker.MAX_EXCEPTIONS);
  assert.throws(() => full.toggle("one-more.example"), /200/);
  const failing = new Blocker.Exceptions("[]", () => { throw new Error("disk full"); });
  assert.throws(() => failing.toggle("a.example")); assert.equal(failing.has("a.example"), false, "unsaved changes are not applied");
});

test("blocker: page loads are blocked only when the page started them", () => {
  const page = (requestHost, topHost, pageInitiated) => Blocker.shouldBlock({requestHost, topHost, document: true, pageInitiated});
  assert.equal(page("ad.doubleclick.net", "news.example", true), true, "script or link redirect to an ad host");
  assert.equal(page("ad.doubleclick.net", "news.example", false), false, "typed or picked by the user");
  assert.equal(page("ad.doubleclick.net", "", true), true, "a new pop-up tab has no page yet");
  assert.equal(page("www.doubleclick.net", "doubleclick.net", true), false, "first party");
  assert.equal(page("news.example", "other.example", true), false, "unlisted");
});

test("blocker: the downloaded host list parses hosts files, adds hosts and never overrides protected sites", () => {
  const names = Blocker.parseHosts("# comment\n127.0.0.1 localhost\n0.0.0.0 0.0.0.0\n0.0.0.0 popunder-one.example # tail\r\n0.0.0.0 ADS.Two.Example.\n" +
    "plain-list.example\n0.0.0.0 bad_host!\n1.2.3.4\n0.0.0.0 tracker.gstatic.com\n0.0.0.0 x.local\n");
  same(names, ["popunder-one.example", "ads.two.example", "plain-list.example", "tracker.gstatic.com"]);
  Blocker.clearHosts();
  assert.equal(Blocker.listed("popunder-one.example"), null);
  assert.equal(Blocker.addHosts(names, 0, 2), 2);
  assert.equal(Blocker.listed("cdn.popunder-one.example"), "popunder-one.example");
  assert.equal(Blocker.listed("plain-list.example"), null, "not added yet");
  Blocker.addHosts(names, 2);
  assert.equal(Blocker.listed("plain-list.example"), "plain-list.example");
  assert.equal(Blocker.listed("tracker.gstatic.com"), null, "protected sites stay reachable whatever a list says");
  assert.equal(Blocker.listed("adservice.google.com"), "adservice.google.com", "the bundled list still applies under protected sites");
  assert(Blocker.isProtected("download1234.mediafire.com")); assert(!Blocker.isProtected("mediafire.com.evil.example"));
  Blocker.clearHosts(); assert.equal(Blocker.extraCount(), 0);
});

test("blocker: the list loader reads the saved copy in chunks, refreshes weekly and keeps working offline", async () => {
  Blocker.clearHosts();
  const hosts = Array.from({length: 2500}, (_, i) => "ad" + i + ".example");
  const writes = [], fetches = [];
  let clock = 10 * Blocker.REFRESH_MS, online = false;
  const io = {read: () => ({text: hosts.join("\n"), time: clock - 1000}), write: (p, text) => writes.push([p, text]),
    fetch: url => { fetches.push(url); return Promise.resolve(hosts.map(h => "0.0.0.0 new-" + h).join("\n")); }};
  const loader = Blocker.listLoader({io, now: () => clock, online: () => online, perTick: 1000});
  loader.tick(); assert.equal(loader.state, "parse");
  let ticks = 0; while (loader.state !== "idle" && ticks < 50) { loader.tick(); ++ticks; }
  assert(ticks > 3, "spread over several frames");
  assert.equal(Blocker.listed("ad42.example"), "ad42.example");
  loader.tick(); assert.equal(fetches.length, 0, "fresh copy and offline: no download");
  clock += Blocker.REFRESH_MS + 1; online = true;
  loader.tick(); assert.equal(fetches[0], Blocker.LIST_URL); assert.equal(loader.state, "fetching");
  await Promise.resolve(); await Promise.resolve();
  while (loader.state !== "idle" && ticks < 200) { loader.tick(); ++ticks; }
  assert.equal(writes.length, 1); assert.equal(writes[0][0], Blocker.LIST_PATH);
  assert.equal(Blocker.listed("new-ad7.example"), "new-ad7.example");
  assert.equal(Blocker.listed("ad7.example"), null, "the refreshed list replaces the old one");
  loader.tick(); assert.equal(fetches.length, 1, "not again for a week");
  // A failed download is retried an hour later, not every frame.
  const failing = Blocker.listLoader({io: {read: () => null, write() {}, fetch: () => Promise.reject(new Error("offline"))}, now: () => clock, online: () => true});
  failing.tick(); failing.tick(); assert.equal(failing.state, "fetching");
  await Promise.resolve(); await Promise.resolve();
  assert.equal(failing.state, "idle"); failing.tick(); assert.equal(failing.state, "idle");
  // A truncated list is ignored.
  const short = Blocker.listLoader({io: {read: () => ({text: "0.0.0.0 one.example", time: clock}), write() {}, fetch: () => new Promise(() => {})}, now: () => clock, online: () => false});
  short.tick(); short.tick(); assert.equal(short.state, "idle"); assert.equal(Blocker.listed("one.example"), null);
  Blocker.clearHosts();
});

test("suggestions: host prefixes rank first, bookmarks before history, bounded", () => {
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(fixtures, "browser-shell-model.js"), "utf8") + ";this.Model=OrbisFoxShellModel;", context);
  const suggest = (...args) => JSON.parse(JSON.stringify(context.Model.suggestions(...args)));
  const history = [
    {url: "https://www.youtube.com/watch?v=1", title: "A video", visits: 3},
    {url: "https://www.youtube.com/", title: "YouTube", visits: 9},
    {url: "https://news.example/you-and-me", title: "Story", visits: 50},
    {url: "https://example.org/", title: "Your account", visits: 1},
  ];
  assert.deepEqual(suggest("yout", [], history).map(item => item.url), ["https://www.youtube.com/", "https://www.youtube.com/watch?v=1"]);
  const you = suggest("you", [{url: "https://you.example/", title: "Saved"}], history);
  assert.equal(you[0].url, "https://you.example/"); assert.equal(you[0].kind, "bookmark");
  assert(suggest("you", [], history, 8).some(item => item.url === "https://example.org/"), "title word prefix matches");
  assert.equal(suggest("you", [], history, 2).length, 2);
  assert.deepEqual(suggest("", [], history), []); assert.deepEqual(suggest("?you", [], history), []); assert.deepEqual(suggest("@ddg you", [], history), []);
  assert.deepEqual(suggest("ou", [], history), [], "two-letter infixes are too vague");
  assert.deepEqual(suggest("tub", [], history).map(item => item.url).slice(0, 1), ["https://www.youtube.com/"], "three letters match anywhere");
  assert.deepEqual(suggest("x", [{url: "javascript:alert(1)", title: "x"}], [{url: "file:///etc/x", title: "x"}]), [], "only web addresses");
});

// ---- PS4Search 0.4.0 ----
test("tabs: the back/forward list kept for a suspended tab", () => {
  const a = "https://a.example/", b = "https://b.example/", c = "https://c.example/", d = "https://d.example/";
  same(Tabs.trail([a, b, c], 1), {urls: [a, b, c], index: 1});
  same(Tabs.trail(["chrome://orbisfox/content/home", a, "about:blank", b], 3), {urls: [a, b], index: 1}, "only web pages are kept");
  assert.equal(Tabs.trail(["about:blank"], 0), null); assert.equal(Tabs.trail([], 0), null); assert.equal(Tabs.trail(null, 0), null);
  same(Tabs.trail([a, b], 9), {urls: [a, b], index: 1}, "an index out of range is clamped");
  const long = Tabs.trail(Array.from({length: 40}, (_, i) => "https://s" + i + ".example/"), 30);
  assert.equal(long.urls.length, Tabs.MAX_TRAIL); assert.equal(long.urls[long.index], "https://s30.example/"); assert.equal(long.urls.at(-1), "https://s34.example/");
  // First suspension: Gecko's list as it is.
  same(Tabs.mergeTrail(null, [a, b], 1), {urls: [a, b], index: 1});
  // Resumed on b (a behind, c ahead), then went on to d: c is no longer ahead.
  same(Tabs.mergeTrail({urls: [a, b, c], index: 1}, [b, d], 1), {urls: [a, b, d], index: 2});
  // Resumed on b and stayed: c is still ahead.
  same(Tabs.mergeTrail({urls: [a, b, c], index: 1}, [b], 0), {urls: [a, b, c], index: 1});
  // Resumed on b, opened d, went back to b: d is ahead in Gecko, after the kept c.
  same(Tabs.mergeTrail({urls: [a, b, c], index: 1}, [b, d], 0), {urls: [a, b, c, d], index: 1});
  same(Tabs.mergeTrail({urls: [a, b], index: 1}, [], -1), {urls: [a, b], index: 1}, "nothing readable from Gecko keeps the old list");
  assert.equal(Tabs.mergeTrail(null, [], 0), null);
});

test("blocker: the list loader says when its saved copy was written", () => {
  const empty = Blocker.listLoader({io: {read: () => null, write() {}, fetch: () => new Promise(() => {})}, now: () => 9000, online: () => false});
  empty.tick(); assert.equal(empty.updated, 0, "no saved list yet");
  const saved = Blocker.listLoader({io: {read: () => ({text: "0.0.0.0 one.example", time: 5000}), write() {}, fetch: () => new Promise(() => {})}, now: () => 9000, online: () => false});
  saved.tick(); assert.equal(saved.updated, 5000);
  Blocker.clearHosts();
});

(async () => {
  for (const [name, body] of tests) { await body(); ++passed; console.log("ok - " + name); }
  console.log(passed + " PS4Search module tests passed");
})().catch(error => { console.error(error); process.exit(1); });
