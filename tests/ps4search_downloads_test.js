// SPDX-License-Identifier: MIT
// Host-side tests for PS4Search downloads and the Google robot-check fallback.
"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
const fixtures = path.join(__dirname, "..", "engine", "gecko", "orbisfox", "fixtures");
const Downloads = require(path.join(fixtures, "ps4search-downloads.js"));
const Search = require(path.join(fixtures, "ps4search-search.js"));
let passed = 0;
const tests = [];
const test = (name, body) => tests.push([name, body]);

test("search: a Google robot-check page yields the original search terms", () => {
  const sorry = "https://www.google.com/sorry/index?continue=" +
    encodeURIComponent("https://www.google.com/search?q=ps4+jailbreak+11.00&sca_esv=1") + "&q=EhAgAUgA_TOKEN";
  assert.equal(Search.robotCheckQuery(sorry), "ps4 jailbreak 11.00");
  assert.equal(Search.robotCheckQuery("https://www.google.co.uk/sorry/index?continue=" + encodeURIComponent("https://www.google.co.uk/search?q=caf%C3%A9")), "café");
  assert.equal(Search.robotCheckQuery("https://www.google.com/search?q=cats"), null, "a results page is not a robot check");
  assert.equal(Search.robotCheckQuery("https://www.google.com/sorry/index?continue=" + encodeURIComponent("https://evil.example/search?q=x")), null);
  assert.equal(Search.robotCheckQuery("https://google.evil.example/sorry/index?continue=x"), null);
  assert.equal(Search.robotCheckQuery("https://www.google.com/sorry/index?q=TOKEN"), null, "no search to repeat");
});

test("search: the fallback is DuckDuckGo's script-free results; Google searches route there", () => {
  assert.equal(Search.fallbackURL("red fox"), "https://html.duckduckgo.com/html/?q=red%20fox");
  assert.equal(Search.route("https://www.google.com/search?q=red%20fox"), "https://html.duckduckgo.com/html/?q=red%20fox");
  assert.equal(Search.route("https://www.bing.com/search?q=x"), "https://www.bing.com/search?q=x");
  assert.equal(Search.route("https://example.com/"), "https://example.com/");
  const now = 1_000_000_000_000;
  assert(Search.active(now + 1000, now)); assert(!Search.active(now - 1, now)); assert(!Search.active(0, now));
  assert(!Search.active(now + Search.REMEMBER_MS * 2, now), "a far-future value (clock change) is ignored");
});

test("downloads: which page responses are files", () => {
  const want = Downloads.wantsDownload;
  assert(want({status: 200, disposition: 1, type: "text/html"}), "attachment always downloads");
  assert(want({status: 200, type: "application/zip"}));
  assert(want({status: 200, type: "application/octet-stream"}));
  assert(want({status: 200, type: "application/pdf"}), "no PDF viewer in this build");
  assert(!want({status: 200, type: "text/html; charset=utf-8"}));
  assert(!want({status: 200, type: "image/png"})); assert(!want({status: 200, type: "video/mp4"}));
  assert(!want({status: 200, type: ""}), "Gecko sniffs untyped responses");
  assert(!want({status: 404, type: "application/zip"})); assert(!want({status: 302, disposition: 1}));
  assert(!want({status: 200, method: "POST", disposition: 1}), "POST responses cannot be fetched again");
  assert(!want({status: 200, type: "application/x-thing", supported: () => true}), "Gecko's own answer wins");
  assert(want({status: 200, type: "text/html", supported: () => false}));
  // A .pkg address is a package even when the server mislabels it.
  assert(want({status: 200, type: "text/plain", url: "https://cdn.example/games/My%20Game.pkg"}));
  assert(want({status: 200, type: "", url: "https://cdn.example/a.PKG?token=1"}));
  assert(!want({status: 200, type: "text/html", url: "https://site.example/page.pkg"}), "a web page that happens to end in .pkg");
  assert(!want({status: 200, type: "text/plain", url: "https://site.example/?file=x.pkg"}), "only the path counts");
  // Hidden download frames: plainly-binary files only, never PDFs or pages.
  assert(want({status: 200, type: "application/octet-stream", frame: true}));
  assert(want({status: 200, type: "application/force-download", frame: true}));
  assert(want({status: 200, disposition: 1, type: "application/pdf", frame: true}), "attachment");
  assert(want({status: 200, type: "text/plain", url: "https://cdn.example/x.pkg", frame: true}));
  assert(!want({status: 200, type: "application/pdf", frame: true}), "an embedded PDF frame is not a download");
  assert(!want({status: 200, type: "text/html", frame: true}));
});

test("downloads: file names are safe and unique", () => {
  const name = Downloads.fileName;
  assert.equal(name({url: "https://cdn.example/files/My%20Game%20v1.2.pkg?token=abc"}), "My Game v1.2.pkg");
  assert.equal(name({dispositionName: "report.pdf", url: "https://x.example/dl?id=4"}), "report.pdf");
  assert.equal(name({url: "https://x.example/dl", type: "application/zip"}), "dl.zip");
  assert.equal(name({url: "https://x.example/"}), "download");
  assert.equal(name({dispositionName: "../../etc/passwd"}), "_.._etc_passwd");
  assert.equal(name({dispositionName: ".hidden"}), "hidden");
  assert.equal(name({dispositionName: "a:b*c?.txt"}), "a_b_c_.txt");
  const long = name({dispositionName: "x".repeat(300) + ".tar.gz"});
  assert(long.length <= 120 && long.endsWith(".gz"));
  assert.equal(Downloads.folderFor("game.PKG"), "/data/pkg"); assert.equal(Downloads.folderFor("a.zip"), "/data/PS4Search/Downloads");
  const taken = new Set(["a.zip", "a (1).zip"]);
  assert.equal(Downloads.uniqueName("a.zip", n => taken.has(n)), "a (2).zip");
  assert.equal(Downloads.uniqueName("README", n => n === "README"), "README (1)");
  assert(Downloads.owned("/data/pkg/game.pkg")); assert(Downloads.owned("/data/PS4Search/Downloads/a.zip.part"));
  assert(!Downloads.owned("/data/pkg/../x")); assert(!Downloads.owned("/data/other/a")); assert(!Downloads.owned("/data/pkg/.hidden"));
});

function fakeIO({free = 10 * 1024 ** 3} = {}) {
  const files = new Map(), jobs = [], dirs = new Set();
  const io = {
    files, jobs, dirs, free,
    ensureDir: dir => dirs.add(dir), exists: p => files.has(p), size: p => files.get(p)?.length ?? 0, freeBytes: () => io.free,
    remove: p => files.delete(p),
    move(from, to) { if (files.has(to)) throw Error("exists"); files.set(to, files.get(from)); files.delete(from); },
    fetchToFile({url, path: part, onProgress}) {
      files.set(part, ""); let settle;
      const promise = new Promise((resolve, reject) => { settle = {resolve, reject}; });
      const job = {url, part, cancelled: false,
        data(text, total = -1) { files.set(part, files.get(part) + text); try { onProgress(files.get(part).length, total); } catch (error) { job.cancelled = true; settle.reject(error); } }, // as geckoIO: a progress error cancels
        finish() { settle.resolve(files.get(part).length); }, fail(error) { settle.reject(error); },
        cancel() { job.cancelled = true; settle.reject(Error("Cancelled")); }};
      jobs.push(job); return {promise, cancel: job.cancel};
    }};
  return io;
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test("downloads: a file is saved, listed, remembered and can be deleted", async () => {
  const io = fakeIO(); let saved = "[]", finished = null, now = 1000;
  const manager = new Downloads.Manager({io, save: text => { saved = text; }, now: () => now, onFinish: item => { finished = item; }});
  const started = manager.start({url: "https://cdn.example/game.pkg", name: "game.pkg", size: 12});
  assert.equal(started.path, "/data/pkg/game.pkg"); assert.equal(started.state, "downloading");
  assert(io.dirs.has("/data/pkg"));
  const job = io.jobs[0]; assert.equal(job.part, "/data/pkg/game.pkg.part");
  job.data("hello ", 12); now += 600; job.data("world!", 12);
  assert.equal(manager.list()[0].received, 12);
  job.finish(); await settle();
  const [item] = manager.list();
  assert.equal(item.state, "done"); assert.equal(item.size, 12);
  assert.equal(io.files.get("/data/pkg/game.pkg"), "hello world!"); assert(!io.files.has(job.part));
  assert.equal(finished.name, "game.pkg");
  assert.deepEqual(JSON.parse(saved), [{name: "game.pkg", path: "/data/pkg/game.pkg", size: 12, url: "https://cdn.example/game.pkg", time: 1000}]);
  const again = new Downloads.Manager({io, saved});
  assert.equal(again.list().length, 1); assert.equal(again.list()[0].state, "done");
  const second = manager.start({url: "https://cdn.example/game.pkg", name: "game.pkg"});
  assert.equal(second.name, "game (1).pkg", "never overwrites an earlier download");
  assert(manager.remove(item.id)); assert(!io.files.has("/data/pkg/game.pkg"), "Delete file removes it from the PS4");
  assert(!JSON.parse(saved).some(entry => entry.name === "game.pkg"));
});

test("downloads: cancel, failure, storage limits and the three-at-once limit", async () => {
  const io = fakeIO();
  const manager = new Downloads.Manager({io});
  const a = manager.start({url: "https://x.example/a.zip", name: "a.zip"});
  assert.equal(a.path, "/data/PS4Search/Downloads/a.zip");
  assert(manager.cancel(a.id)); await settle();
  assert.equal(manager.list()[0].state, "cancelled"); assert(io.jobs[0].cancelled);
  assert(!io.files.has("/data/PS4Search/Downloads/a.zip.part"), "partial file removed");
  const b = manager.start({url: "https://x.example/b.zip", name: "b.zip"});
  io.jobs[1].fail(Error("The website returned HTTP 403")); await settle();
  assert.equal(manager.list().find(i => i.id === b.id).state, "failed");
  assert.match(manager.list().find(i => i.id === b.id).error, /HTTP 403/);
  assert.throws(() => manager.start({url: "https://x.example/huge.iso", name: "huge.iso", size: io.free}), /Not enough free space/);
  assert.throws(() => manager.start({url: "file:///etc/passwd", name: "p"}), /Only web files/);
  for (const n of ["1", "2", "3"]) manager.start({url: "https://x.example/" + n, name: n + ".bin"});
  assert.throws(() => manager.start({url: "https://x.example/4", name: "4.bin"}), /Three downloads/);
  const running = manager.list().find(i => i.name === "3.bin");
  io.free = 1024; io.jobs.at(-1).data("x".repeat(10)); await settle();
  assert.equal(manager.list().find(i => i.id === running.id).state, "failed", "stops when the PS4 is almost full");
  assert(manager.remove(b.id)); assert(!manager.list().some(i => i.id === b.id));
});

test("downloads: saved records are checked before they are listed", () => {
  const io = fakeIO(); io.files.set("/data/PS4Search/Downloads/ok.zip", "1");
  const saved = JSON.stringify([
    {name: "ok.zip", path: "/data/PS4Search/Downloads/ok.zip", size: 1, url: "https://x/ok.zip", time: 1},
    {name: "gone.zip", path: "/data/PS4Search/Downloads/gone.zip", size: 1, url: "https://x/gone.zip", time: 1},
    {name: "evil", path: "/etc/passwd", size: 1, url: "https://x/", time: 1}]);
  assert.deepEqual(new Downloads.Manager({io, saved}).list().map(item => item.name), ["ok.zip"]);
  assert.deepEqual(new Downloads.Manager({io, saved: "not json"}).list(), []);
});

test("downloads: the response observer cancels file loads of tabs only and hands them over", () => {
  const observers = {}, handed = [], Ci = {nsIHttpChannel: "http", nsIObserverService: "obs", nsIContentPolicy: {TYPE_DOCUMENT: 6, TYPE_SUBDOCUMENT: 7}};
  const Cc = {"@mozilla.org/observer-service;1": {getService: () => ({addObserver: (o, t) => { observers[t] = o; }, removeObserver: (_o, t) => { delete observers[t]; }})}};
  const unobserve = Downloads.observe({Cc, Ci, tabFor: info => info.tab || null, onDownload: request => handed.push(request)});
  assert.deepEqual(Object.keys(observers).sort(), ["http-on-examine-cached-response", "http-on-examine-merged-response", "http-on-examine-response"]);
  const channel = (extra = {}) => { const c = {loadInfo: {externalContentPolicyType: 6, tab: "tab-1"}, responseStatus: 200, requestMethod: "GET", contentType: "application/zip",
    contentLength: 2048, URI: {spec: "https://dl.example/files/tool.zip"}, cancelled: 0, cancel(code) { c.cancelled = code; }, QueryInterface() { return c; }, ...extra};
    Object.defineProperty(c, "contentDisposition", {get() { throw Error("no header"); }}); return c; };
  const file = channel(); observers["http-on-examine-response"].observe(file);
  assert.equal(file.cancelled, 0x804b0002);
  assert.deepEqual(handed[0], {tab: "tab-1", url: "https://dl.example/files/tool.zip", referrer: "", name: "tool.zip", size: 2048});
  const page = channel({contentType: "text/html"}); observers["http-on-examine-response"].observe(page); assert.equal(page.cancelled, 0);
  const framePage = channel({loadInfo: {externalContentPolicyType: 7, tab: "tab-1"}, contentType: "text/html"});
  observers["http-on-examine-response"].observe(framePage); assert.equal(framePage.cancelled, 0, "an ordinary frame");
  const frame = channel({loadInfo: {externalContentPolicyType: 7, tab: "tab-1"}, URI: {spec: "https://dl.example/get/game.pkg"}, contentType: "application/octet-stream"});
  observers["http-on-examine-response"].observe(frame); assert.equal(frame.cancelled, 0x804b0002, "a download site's hidden download frame");
  const script = channel({loadInfo: {externalContentPolicyType: 2, tab: "tab-1"}}); observers["http-on-examine-response"].observe(script); assert.equal(script.cancelled, 0, "scripts and images are never downloads");
  const shell = channel({loadInfo: {externalContentPolicyType: 6}}); observers["http-on-examine-response"].observe(shell); assert.equal(shell.cancelled, 0, "not a tab's load");
  assert.equal(handed.length, 2); assert.equal(handed[1].name, "game.pkg");
  unobserve(); assert.deepEqual(Object.keys(observers), []);
});

test("downloads: speed is measured over the last few seconds and gives the time left", () => {
  const samples = [[0, 0]];
  assert.deepEqual(Downloads.rate(samples, 100, 1000, 10000), {speed: 0, left: -1}, "too early to tell");
  assert.deepEqual(Downloads.rate(samples, 1000, 1048576, 10 * 1048576), {speed: 1048576, left: 9});
  for (let t = 1500; t <= 10000; t += 500) Downloads.rate(samples, t, 1048576 + (t - 1000) * 2097, 100 * 1048576);
  const now = Downloads.rate(samples, 10500, 1048576 + 9500 * 2097, 100 * 1048576);
  assert(Math.abs(now.speed - 2097000) < 2097 * 5, "recent speed, not the average since the start: " + now.speed);
  assert(samples.length < 20, "bounded");
  assert.equal(Downloads.rate([[0, 0]], 2000, 500, 0).left, -1, "unknown size: no time left");
});

test("downloads: the Gecko adapter saves with the native downloader and reads progress from the file", async () => {
  const calls = [], files = new Map();
  const file = path => ({path, initWithPath(p) { this.path = p; }, clone() { return file(this.path); }, exists: () => files.has(path),
    get fileSize() { return files.get(path) || 0; }, isFile: () => true, isSymlink: () => false, isDirectory: () => true, create() {}, remove() {}});
  let timerCallback = null, observer = null, channel = null;
  const Cc = {
    "@mozilla.org/file/local;1": {createInstance: () => file("")},
    "@mozilla.org/timer;1": {createInstance: () => ({initWithCallback(fn, delay, type) { calls.push(["timer", delay, type]); timerCallback = fn; }, cancel() { calls.push(["timer-cancel"]); }})},
    "@mozilla.org/network/downloader;1": {createInstance: () => ({init(...args) { if (args.length !== 2) throw Error("not enough arguments [nsIDownloader.init]"); observer = args[0]; calls.push(["init", args[1].path]); }})},
    "@mozilla.org/referrer-info;1": {createInstance: () => ({init() {}})}};
  const Ci = {nsIFile: {DIRECTORY_TYPE: 1}, nsILoadInfo: {SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL: 1}, nsIContentPolicy: {TYPE_OTHER: 1},
    nsIRequest: {LOAD_BYPASS_CACHE: 1, INHIBIT_CACHING: 2}, nsIHttpChannel: "http", nsITimer: {TYPE_REPEATING_SLACK: 1}, nsIReferrerInfo: {STRICT_ORIGIN_WHEN_CROSS_ORIGIN: 1}};
  globalThis.ChromeUtils = {generateQI: () => () => {}};
  const io = {newURI: spec => ({spec, scheme: spec.split(":")[0]}), newChannelFromURI: () => (channel = {loadFlags: 0, contentLength: 3000, responseStatus: 200,
    QueryInterface() { return channel; }, asyncOpen(listener) { calls.push(["open", listener === downloader()]); }, cancel(code) { calls.push(["cancel", code]); }})};
  const downloader = () => null;
  const gecko = Downloads.geckoIO({Cc, Ci, io, ssm: {getSystemPrincipal: () => "system"}});
  const progress = [];
  const job = gecko.fetchToFile({url: "https://cdn.example/game.pkg", path: "/data/pkg/game.pkg.part", onProgress: (got, total) => progress.push([got, total])});
  assert.deepEqual(calls.slice(0, 1), [["init", "/data/pkg/game.pkg.part"]], "the native downloader owns the file");
  assert(calls.some(call => call[0] === "timer" && call[1] === 500), "progress is polled twice a second, not per network chunk");
  files.set("/data/pkg/game.pkg.part", 1000); timerCallback(); timerCallback();
  assert.deepEqual(progress, [[1000, 3000]], "unchanged sizes are not reported again");
  files.set("/data/pkg/game.pkg.part", 3000);
  observer.onDownloadComplete(null, channel, 0);
  assert.equal(await job.promise, 3000); assert.deepEqual(progress.at(-1), [3000, 3000]);
  // HTTP errors are failures even though the native downloader saved the error page.
  const failed = gecko.fetchToFile({url: "https://cdn.example/missing.pkg", path: "/data/pkg/missing.pkg.part", onProgress() {}});
  channel.responseStatus = 404; observer.onDownloadComplete(null, channel, 0);
  await assert.rejects(failed.promise, /HTTP 404/);
  // A failing progress check (storage full) cancels the transfer.
  const full = gecko.fetchToFile({url: "https://cdn.example/big.pkg", path: "/data/pkg/big.pkg.part", onProgress() { throw Error("The PS4 storage is almost full"); }});
  channel.responseStatus = 200; files.set("/data/pkg/big.pkg.part", 10); timerCallback();
  assert.deepEqual(calls.at(-1), ["cancel", 0x804b0002]);
  observer.onDownloadComplete(null, channel, 0x804b0002);
  await assert.rejects(full.promise, /almost full/);
  delete globalThis.ChromeUtils;
});

(async () => {
  for (const [name, body] of tests) { await body(); ++passed; console.log("ok - " + name); }
  console.log(passed + " PS4Search download and search tests passed");
})().catch(error => { console.error(error); process.exit(1); });
