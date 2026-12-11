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
    fetchToFile({url, path: part, onProgress, expected = -1, validator = "", onMeta = null}) {
      // Like the real adapter, an existing .part file is continued, not replaced.
      if (!files.has(part)) files.set(part, ""); let settle;
      const promise = new Promise((resolve, reject) => { settle = {resolve, reject}; });
      const job = {url, part, cancelled: false, paused: false, expected, validator, startedWith: files.get(part).length,
        meta(value) { onMeta?.(value); },
        pause() { job.paused = true; settle.reject(Error("Paused")); },
        data(text, total = -1) { files.set(part, files.get(part) + text); try { onProgress(files.get(part).length, total); } catch (error) { job.cancelled = true; settle.reject(error); } }, // as geckoIO: a progress error cancels
        finish() { settle.resolve(files.get(part).length); }, fail(error) { settle.reject(error); },
        cancel() { job.cancelled = true; settle.reject(Error("Cancelled")); }};
      jobs.push(job); return {promise, cancel: job.cancel, pause: job.pause};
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

test("downloads: cancel, failure, storage limits and the queue behind three running", async () => {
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
  assert(io.files.has("/data/PS4Search/Downloads/b.zip.part"), "a failed download keeps its data for Resume");
  for (const n of ["1", "2", "3"]) manager.start({url: "https://x.example/" + n, name: n + ".bin"});
  assert.equal(manager.active(), Downloads.MAX_ACTIVE);
  const fourth = manager.start({url: "https://x.example/4", name: "4.bin"});
  assert.equal(fourth.state, "queued", "a fourth download waits instead of being refused");
  assert.equal(io.jobs.length, 5, "no connection yet for the waiting one");
  const running = manager.list().find(i => i.name === "3.bin");
  io.free = 1024; io.jobs.at(-1).data("x".repeat(10)); await settle();
  assert.equal(manager.list().find(i => i.id === running.id).state, "failed", "stops when the PS4 is almost full");
  assert.equal(manager.list().find(i => i.id === fourth.id).state, "downloading", "the waiting download takes the free connection");
  assert.equal(io.jobs.at(-1).url, "https://x.example/4");
  assert(manager.remove(b.id)); assert(!manager.list().some(i => i.id === b.id));
  assert(!io.files.has("/data/PS4Search/Downloads/b.zip.part"), "removing a failed download deletes its data");
  io.free = 10 * 1024 ** 3;
  for (let n = 0; n < Downloads.MAX_QUEUED + Downloads.MAX_ACTIVE; ++n) { try { manager.start({url: "https://x.example/q" + n, name: "q" + n + ".bin"}); } catch (_) {} }
  assert.equal(manager.waiting(), Downloads.MAX_QUEUED, "the queue is bounded");
  assert.throws(() => manager.start({url: "https://x.example/more", name: "more.bin"}), /Too many downloads are waiting/);
});

test("downloads: pause keeps the data and resume continues it", async () => {
  const io = fakeIO(); let saved = "[]", finished = 0;
  const manager = new Downloads.Manager({io, save: text => { saved = text; }, onFinish: () => { ++finished; }});
  const item = manager.start({url: "https://x.example/big.iso", name: "big.iso", size: 10});
  io.jobs[0].meta({expected: 10, validator: '"v1"'}); io.jobs[0].data("12345", 10);
  assert(manager.pause(item.id)); assert(io.jobs[0].paused);
  assert.equal(manager.list()[0].state, "paused");
  await settle();
  assert.equal(manager.list()[0].state, "paused"); assert.equal(finished, 0, "a pause is not a finished download");
  assert.equal(io.files.get("/data/PS4Search/Downloads/big.iso.part"), "12345", "the received data is kept");
  assert.deepEqual(JSON.parse(saved), [{name: "big.iso", path: "/data/PS4Search/Downloads/big.iso", size: 10, url: "https://x.example/big.iso", time: JSON.parse(saved)[0].time,
    state: "paused", referrer: "", expected: 10, validator: '"v1"', error: ""}]);
  assert(!manager.pause(item.id), "already paused");
  assert(manager.resume(item.id));
  assert.equal(io.jobs.length, 2); assert.equal(io.jobs[1].startedWith, 5, "continues from the data on disk");
  assert.equal(io.jobs[1].expected, 10); assert.equal(io.jobs[1].validator, '"v1"', "the website is asked for the same file");
  io.jobs[1].data("67890", 10); io.jobs[1].finish(); await settle();
  assert.equal(manager.list()[0].state, "done"); assert.equal(io.files.get("/data/PS4Search/Downloads/big.iso"), "1234567890"); assert.equal(finished, 1);
});

test("downloads: resume straight after pause waits for the old connection to let go", async () => {
  const io = fakeIO();
  const manager = new Downloads.Manager({io});
  const item = manager.start({url: "https://x.example/a.bin", name: "a.bin"});
  io.jobs[0].data("abc");
  manager.pause(item.id); manager.resume(item.id);
  assert.equal(io.jobs.length, 1, "never two writers on one file");
  assert.equal(manager.list()[0].state, "queued");
  await settle();
  assert.equal(io.jobs.length, 2); assert.equal(manager.list()[0].state, "downloading");
});

test("downloads: unfinished downloads come back paused after a restart", async () => {
  const io = fakeIO(); let saved = "[]";
  const manager = new Downloads.Manager({io, save: text => { saved = text; }});
  manager.start({url: "https://x.example/movie.mp4", referrer: "https://x.example/page", name: "movie.mp4", size: 100});
  io.jobs[0].meta({expected: 100, validator: "Tue, 01 Dec 2026 10:00:00 GMT"}); io.jobs[0].data("x".repeat(40), 100);
  // PS4Search closes here without the download finishing.
  const again = new Downloads.Manager({io, saved, save: text => { saved = text; }});
  const [item] = again.list();
  assert.equal(item.state, "paused"); assert.equal(item.interrupted, true); assert.equal(item.received, 40); assert.equal(item.size, 100);
  assert.equal(again.active(), 0, "nothing starts by itself");
  assert(again.resume(item.id));
  const job = io.jobs.at(-1);
  assert.equal(job.startedWith, 40); assert.equal(job.expected, 100); assert.equal(job.validator, "Tue, 01 Dec 2026 10:00:00 GMT");
  job.data("y".repeat(60), 100); job.finish(); await settle();
  assert.equal(again.list()[0].state, "done"); assert.equal(io.files.get("/data/PS4Search/Downloads/movie.mp4").length, 100);
  assert.deepEqual(JSON.parse(saved).map(entry => entry.state), [undefined], "a finished download is saved as before");
});

test("downloads: USB location, fallback to the console, and free space", () => {
  let location = "usb";
  const io = fakeIO();
  const manager = new Downloads.Manager({io, location: () => location});
  assert.equal(Downloads.folderFor("a.zip", "usb"), "/mnt/usb0/PS4Search"); assert.equal(Downloads.folderFor("a.pkg", "usb"), "/data/pkg", "packages stay where the installer looks");
  assert.equal(manager.start({url: "https://x.example/a.zip", name: "a.zip"}).path, "/mnt/usb0/PS4Search/a.zip");
  assert.equal(manager.start({url: "https://x.example/game.pkg", name: "game.pkg"}).path, "/data/pkg/game.pkg");
  assert.deepEqual(manager.space(), {dir: "/mnt/usb0/PS4Search", free: io.free});
  const missing = fakeIO(); const ensure = missing.ensureDir;
  missing.ensureDir = dir => { if (dir === Downloads.USB_DIR) throw Error("No USB drive found in the first USB port"); return ensure(dir); };
  const fallback = new Downloads.Manager({io: missing, location: () => "usb"});
  const item = fallback.start({url: "https://x.example/b.zip", name: "b.zip"});
  assert.equal(item.path, "/data/PS4Search/Downloads/b.zip"); assert.match(item.note, /No USB drive found/);
  location = "console"; assert.equal(manager.space().dir, "/data/PS4Search/Downloads");
  assert(Downloads.owned("/mnt/usb0/PS4Search/a.zip")); assert(!Downloads.owned("/mnt/usb0/a.zip"), "never the drive's own folders");
  assert(!Downloads.owned("/data/PS4Search/Downloads/sub/a.zip"), "downloads are single files in their folder");
});

test("downloads: which files open in a tab", () => {
  for (const [name, kind] of [["a.JPG", "image"], ["clip.mp4", "video"], ["song.opus", "audio"], ["notes.txt", "text"], ["page.html", ""], ["game.pkg", ""], ["tool.svg", ""], ["x.pdf", ""], ["data.json", ""], ["old.mov", ""]])
    assert.equal(Downloads.kindOf(name), kind, name);
  assert(Downloads.openable("/data/PS4Search/Downloads/photo.png")); assert(Downloads.openable("/mnt/usb0/PS4Search/clip.webm"));
  assert(!Downloads.openable("/data/PS4Search/Downloads/photo.png.part")); assert(!Downloads.openable("/etc/photo.png")); assert(!Downloads.openable("/data/PS4Search/Downloads/page.html"));
});

test("downloads: clearing the list keeps finished files; leftovers of a crash are removed", async () => {
  const io = fakeIO(); io.list = dir => [...io.files.keys()].filter(p => p.startsWith(dir + "/")).map(p => p.slice(dir.length + 1));
  const manager = new Downloads.Manager({io});
  const done = manager.start({url: "https://x.example/done.zip", name: "done.zip"}); io.jobs[0].data("1"); io.jobs[0].finish();
  const failed = manager.start({url: "https://x.example/failed.zip", name: "failed.zip"}); io.jobs[1].data("2"); io.jobs[1].fail(Error("gone"));
  const running = manager.start({url: "https://x.example/run.zip", name: "run.zip"}); io.jobs[2].data("3");
  await settle();
  io.files.set("/data/PS4Search/Downloads/orphan.bin.part", "zzz"); io.files.set("/data/pkg/old.pkg.part", "zzz");
  io.files.set("/data/pkg/PS4Search-0.5.1.pkg.part", "the updater's own download");
  assert.equal(manager.cleanup(), 2, "only .part files nothing in the list owns");
  assert(io.files.has("/data/pkg/PS4Search-0.5.1.pkg.part"), "the updater's partial file is left alone");
  assert(io.files.has("/data/PS4Search/Downloads/failed.zip.part")); assert(io.files.has("/data/PS4Search/Downloads/run.zip.part"));
  assert.equal(manager.clearFinished(), 2);
  assert.deepEqual(manager.list().map(item => item.name), ["run.zip"]);
  assert(io.files.has("/data/PS4Search/Downloads/done.zip"), "the finished file stays on the PS4");
  assert(!io.files.has("/data/PS4Search/Downloads/failed.zip.part"));
  assert(done.id && failed.id && running.id);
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

// A fake Gecko for the download adapter: files, one repeating timer, a clock,
// and one fake HTTP channel per attempt.
function fakeGecko() {
  const files = new Map(), channels = [];
  const state = {now: 0, tick: null, observer: null, timerCancelled: false};
  const file = path => ({path, initWithPath(p) { this.path = p; }, clone() { return file(this.path); }, exists: () => files.has(path),
    get fileSize() { return files.get(path) || 0; }, isFile: () => true, isSymlink: () => false, isDirectory: () => true, create() {}, remove() {}});
  const Cc = {
    "@mozilla.org/file/local;1": {createInstance: () => file("")},
    "@mozilla.org/timer;1": {createInstance: () => ({initWithCallback(fn, delay) { state.delay = delay; state.tick = fn; }, cancel() { state.timerCancelled = true; }})},
    "@mozilla.org/network/downloader;1": {createInstance: () => ({init(...args) {
      if (args.length !== 2) throw Error("not enough arguments [nsIDownloader.init]"); state.observer = args[0]; state.target = args[1].path; }})},
    "@mozilla.org/referrer-info;1": {createInstance: () => ({init() {}})}};
  const Ci = {nsIFile: {DIRECTORY_TYPE: 1}, nsILoadInfo: {SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL: 1}, nsIContentPolicy: {TYPE_OTHER: 1},
    nsIRequest: {LOAD_BYPASS_CACHE: 1, INHIBIT_CACHING: 2}, nsIHttpChannel: "http", nsITimer: {TYPE_REPEATING_SLACK: 1}, nsIReferrerInfo: {STRICT_ORIGIN_WHEN_CROSS_ORIGIN: 1}};
  const io = {newURI: spec => ({spec, scheme: spec.split(":")[0]}), newChannelFromURI: () => {
    const channel = {loadFlags: 0, sent: {}, headers: {}, cancelled: [], opened: false,
      get responseStatus() { if (!this.status) throw Error("NS_ERROR_NOT_AVAILABLE"); return this.status; },
      get contentLength() { return this.length ?? -1; },
      getResponseHeader(name) { if (!(name in this.headers)) throw Error("NS_ERROR_NOT_AVAILABLE"); return this.headers[name]; },
      setRequestHeader(name, value) { this.sent[name] = value; },
      QueryInterface() { return channel; }, asyncOpen() { channel.opened = true; }, cancel(code) { channel.cancelled.push(code); }};
    channels.push(channel); return channel; }};
  // The server answers the latest attempt; `finish` ends it like nsDownloader does.
  const answer = (status, length, headers = {}) => Object.assign(channels.at(-1), {status, length, headers});
  const finish = (status = 0) => state.observer.onDownloadComplete(null, channels.at(-1), status);
  const wait = ms => { state.now += ms; state.tick(); };
  return {files, channels, state, Cc, Ci, io, answer, finish, wait};
}

test("downloads: the Gecko adapter saves with the native downloader and reads progress from the file", async () => {
  globalThis.ChromeUtils = {generateQI: () => () => {}};
  const g = fakeGecko(), gecko = Downloads.geckoIO({Cc: g.Cc, Ci: g.Ci, io: g.io, ssm: {getSystemPrincipal: () => "system"}, now: () => g.state.now});
  const progress = [], part = "/data/pkg/game.pkg.part";
  const job = gecko.fetchToFile({url: "https://cdn.example/game.pkg", path: part, onProgress: (got, total) => progress.push([got, total])});
  assert.equal(g.state.target, part, "the native downloader owns the file");
  assert.equal(g.state.delay, 500, "progress is polled twice a second, not per network chunk");
  assert.equal(g.channels[0].sent["Accept-Encoding"], "identity", "sizes are bytes on disk");
  assert.equal(g.channels[0].sent.Range, undefined, "a new download asks for the whole file");
  g.answer(200, 3000); g.files.set(part, 1000); g.wait(500); g.wait(500);
  assert.deepEqual(progress, [[1000, 3000]], "unchanged sizes are not reported again");
  g.files.set(part, 3000); g.finish(0);
  assert.equal(await job.promise, 3000); assert.deepEqual(progress.at(-1), [3000, 3000]);
  assert(g.state.timerCancelled);
  // HTTP errors fail at once; the native downloader leaves the file alone.
  const missing = fakeGecko(), io404 = Downloads.geckoIO({Cc: missing.Cc, Ci: missing.Ci, io: missing.io, ssm: {getSystemPrincipal() {}}, now: () => 0});
  const failed = io404.fetchToFile({url: "https://cdn.example/missing.pkg", path: "/data/pkg/missing.pkg.part", onProgress() {}});
  missing.answer(404, 20); missing.finish(0);
  await assert.rejects(failed.promise, /^Error: The website returned HTTP 404$/);
  assert.equal(missing.channels.length, 1, "no retry for a missing file");
  // A failing progress check (storage full) cancels the transfer.
  const full = fakeGecko(), ioFull = Downloads.geckoIO({Cc: full.Cc, Ci: full.Ci, io: full.io, ssm: {getSystemPrincipal() {}}, now: () => full.state.now});
  const stopped = ioFull.fetchToFile({url: "https://cdn.example/big.pkg", path: "/data/pkg/big.pkg.part", onProgress() { throw Error("The PS4 storage is almost full"); }});
  full.answer(200, 5000); full.files.set("/data/pkg/big.pkg.part", 10); full.wait(500);
  assert.deepEqual(full.channels[0].cancelled, [0x804b0002]);
  full.finish(0x804b0002);
  await assert.rejects(stopped.promise, /almost full/);
  assert.equal(full.channels.length, 1);
  delete globalThis.ChromeUtils;
});

test("downloads: a dropped, cut-short or stalled big download resumes where the file ends", async () => {
  globalThis.ChromeUtils = {generateQI: () => () => {}};
  const g = fakeGecko(), gecko = Downloads.geckoIO({Cc: g.Cc, Ci: g.Ci, io: g.io, ssm: {getSystemPrincipal() {}}, now: () => g.state.now});
  const part = "/data/pkg/huge.pkg.part", progress = [];
  const job = gecko.fetchToFile({url: "https://cdn.example/huge.pkg", path: part, onProgress: (got, total) => progress.push([got, total])});
  let settled = false; job.promise.then(() => { settled = true; }, () => { settled = true; });
  g.answer(200, 9000, {ETag: "\"v1\"", "Accept-Ranges": "bytes"}); g.files.set(part, 2000); g.wait(500);
  // The connection resets: nothing is lost, and the next try waits a moment.
  g.finish(0x804b0014);
  assert.equal(g.channels.length, 1, "no instant reconnect loop");
  g.wait(1500); assert.equal(g.channels.length, 1);
  g.wait(500); assert.equal(g.channels.length, 2, "retried after two seconds");
  assert.equal(g.channels[1].sent.Range, "bytes=2000-");
  assert.equal(g.channels[1].sent["If-Range"], "\"v1\"", "only the same file is continued");
  // The server continues the file, then closes the connection early but cleanly.
  g.answer(206, 7000, {"Content-Range": "bytes 2000-8999/9000"}); g.files.set(part, 5000); g.wait(500);
  assert.deepEqual(progress.at(-1), [5000, 9000], "the whole size, not the size of the rest");
  g.finish(0);
  await Promise.resolve(); assert(!settled, "a cut-short file is not a finished download");
  g.wait(2000); assert.equal(g.channels.length, 3); assert.equal(g.channels[2].sent.Range, "bytes=5000-");
  // No data for a minute: the stalled connection is dropped and resumed.
  g.answer(206, 4000, {"Content-Range": "bytes 5000-8999/9000"});
  g.wait(500); g.wait(30000); assert.deepEqual(g.channels[2].cancelled, []);
  g.wait(30000); assert.deepEqual(g.channels[2].cancelled, [0x804b000e]);
  g.finish(0x804b000e); g.wait(5000);
  assert.equal(g.channels.length, 4); assert.equal(g.channels[3].sent.Range, "bytes=5000-");
  g.answer(206, 4000, {"Content-Range": "bytes 5000-8999/9000"}); g.files.set(part, 9000); g.finish(0);
  assert.equal(await job.promise, 9000);
  assert.deepEqual(progress.at(-1), [9000, 9000]);
  delete globalThis.ChromeUtils;
});

test("downloads: resume gives up honestly and never mixes two versions of a file", async () => {
  globalThis.ChromeUtils = {generateQI: () => () => {}};
  const make = () => { const g = fakeGecko(); g.gecko = Downloads.geckoIO({Cc: g.Cc, Ci: g.Ci, io: g.io, ssm: {getSystemPrincipal() {}}, now: () => g.state.now}); return g; };
  // Six tries in a row that receive nothing: the download fails with the real error.
  const dead = make();
  const lost = dead.gecko.fetchToFile({url: "https://cdn.example/a.pkg", path: "/data/pkg/a.pkg.part", onProgress() {}});
  for (let i = 0; i < 6; ++i) { dead.finish(0x804b001e); dead.wait(30000); }
  await assert.rejects(lost.promise, /^Error: Download failed \(0x804b001e\) after 6 tries$/);
  assert.equal(dead.channels.length, 6);
  // Certificate errors are not retried.
  const cert = make();
  const bad = cert.gecko.fetchToFile({url: "https://cdn.example/b.pkg", path: "/data/pkg/b.pkg.part", onProgress() {}});
  cert.finish(0x805a1ff3);
  await assert.rejects(bad.promise, /^Error: Download failed \(0x805a1ff3\)$/);
  // Cancelling while waiting to retry ends the download at once.
  const waiting = make();
  const pending = waiting.gecko.fetchToFile({url: "https://cdn.example/c.pkg", path: "/data/pkg/c.pkg.part", onProgress() {}});
  waiting.answer(200, 100); waiting.files.set("/data/pkg/c.pkg.part", 50); waiting.finish(0x804b0014);
  pending.cancel();
  await assert.rejects(pending.promise, /Cancelled/);
  waiting.wait(5000); assert.equal(waiting.channels.length, 1, "no new attempt after cancel");
  // A continuation of a different file is dropped and the file starts over.
  const swapped = make(), part = "/data/pkg/d.pkg.part";
  const job = swapped.gecko.fetchToFile({url: "https://cdn.example/d.pkg", path: part, onProgress() {}});
  swapped.answer(200, 1000); swapped.files.set(part, 400); swapped.finish(0x804b0014); swapped.wait(2000);
  assert.equal(swapped.channels[1].sent.Range, "bytes=400-");
  assert.equal(swapped.channels[1].sent["If-Range"], undefined, "no validator was given");
  swapped.answer(206, 800, {"Content-Range": "bytes 400-1199/1200"}); swapped.wait(500);
  assert.deepEqual(swapped.channels[1].cancelled, [0x8000ffff], "the other file is refused before it is written");
  swapped.finish(0x8000ffff); swapped.wait(5000); // no data that try: a longer pause
  assert.equal(swapped.channels[2].sent.Range, undefined, "starts over");
  swapped.answer(200, 1200); swapped.files.set(part, 1200); swapped.finish(0);
  assert.equal(await job.promise, 1200);
  // The native downloader refusing a wrong Content-Range start also starts over.
  const shifted = make(), shiftedPart = "/data/pkg/e.pkg.part";
  const shiftedJob = shifted.gecko.fetchToFile({url: "https://cdn.example/e.pkg", path: shiftedPart, onProgress() {}});
  shifted.answer(200, 1000, {"Last-Modified": "Tue, 01 Dec 2026 10:00:00 GMT"}); shifted.files.set(shiftedPart, 300); shifted.finish(0x804b0047); shifted.wait(2000);
  assert.equal(shifted.channels[1].sent["If-Range"], "Tue, 01 Dec 2026 10:00:00 GMT");
  shifted.finish(0x8000ffff); shifted.wait(5000);
  assert.equal(shifted.channels[2].sent.Range, undefined);
  shifted.answer(200, 1000); shifted.files.set(shiftedPart, 1000); shifted.finish(0);
  assert.equal(await shiftedJob.promise, 1000);
  delete globalThis.ChromeUtils;
});

(async () => {
  for (const [name, body] of tests) { await body(); ++passed; console.log("ok - " + name); }
  console.log(passed + " PS4Search download and search tests passed");
})().catch(error => { console.error(error); process.exit(1); });
