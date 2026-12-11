// SPDX-License-Identifier: MIT
// Runs the real (PS4Search-modified) browser-shell-host.js supervisor in a VM
// with docshell/UI/pref doubles, and checks the 20-tab / three-live-context
// suspension behaviour, memory pressure, live-tab setting and session restore.
"use strict";
const fs = require("node:fs"), vm = require("node:vm"), path = require("node:path"), assert = require("node:assert/strict");
const FIXTURES = path.join(__dirname, "..", "engine", "gecko", "orbisfox", "fixtures");
const HOME = "file:///app0/assets/offline.html";

// Most tests exercise the three-tab ceiling, chosen explicitly in Settings (the default is two).
const THREE_LIVE = JSON.stringify({searchEngine: "google", cursorSpeed: 1, liveTabs: 3, memoryProfile: 2});
// history: the fake Gecko keeps a real back/forward list per content context.
// thumbnail: what the UI's page capture returns. containers: false makes Gecko ignore the private container.
function harness({settings = THREE_LIVE, session = "[]", steps, updateIO = null, downloadIO = null, components = null, hostExtras = {}, extraCc = {},
  history = false, thumbnail = null, containers = true, initialPrefs = {}}) {
  const calls = [], elements = new Map(), observers = {};
  let tick, actions, selected = "content", maxLive = 0, sessionPrefs = session, settingsPrefs = settings;
  const updates = [];
  const Ci = {nsIClearDataService: {CLEAR_COOKIES: 1, CLEAR_DOM_STORAGES: 2, CLEAR_ALL_CACHES: 4}, nsIEditor: {eNone: 0, eStrip: 0}, nsIDOMWindowUtils: {}, nsITimer: {TYPE_REPEATING_SLACK: 1},
    nsIWebProgress: {NOTIFY_STATE_DOCUMENT: 1, NOTIFY_LOCATION: 2},
    nsIWebProgressListener: {STATE_IS_BROKEN: 1, STATE_IS_SECURE: 2, STATE_IS_DOCUMENT: 4, STATE_START: 8, STATE_STOP: 16, LOCATION_CHANGE_SAME_DOCUMENT: 32},
    nsIWebNavigation: {STOP_ALL: 1, LOAD_FLAGS_NONE: 0}, nsIContentPolicy: {TYPE_DOCUMENT: 6}, nsIHttpChannel: "nsIHttpChannel",
    nsIBrowserDOMWindow: {OPEN_CURRENTWINDOW: 1, OPEN_NEWTAB: 3, OPEN_PRINT_BROWSER: 4, OPEN_NEWTAB_BACKGROUND: 5, OPEN_NEWTAB_FOREGROUND: 6, OPEN_NO_REFERRER: 8}};
  const uri = spec => ({spec, scheme: spec.split(":")[0], host: /^https?:/.test(spec) ? new URL(spec).hostname : "", userPass: ""});
  function element(id, context = 0) {
    const win = {scrollX: 0, scrollY: 0, scrollTo(x, y) { this.scrollX = x; this.scrollY = y; calls.push(["scroll", id, x, y]); }};
    const entries = [], at = {index: -1};
    const nav = {document: {documentURI: "about:blank"}, get canGoBack() { return history && at.index > 0; }, get canGoForward() { return history && at.index < entries.length - 1; },
      sessionHistory: history ? {legacySHistory: {get count() { return entries.length; }, get index() { return at.index; }, getEntryAtIndex: i => ({URI: {spec: entries[i]}})}} : null,
      goBack() { calls.push(["go-back", id]); --at.index; this.show({spec: entries[at.index]}); },
      goForward() { calls.push(["go-forward", id]); ++at.index; this.show({spec: entries[at.index]}); },
      loadURI(target, options = {}) {
        calls.push(["load", id, target.spec]);
        if ((options.loadFlags || 0) & 0x40 && at.index >= 0) entries[at.index] = target.spec;      // LOAD_FLAGS_REPLACE_HISTORY
        else { entries.length = at.index + 1; entries.push(target.spec); at.index = entries.length - 1; }
        this.show(target);
      },
      show(target) {
        this.document = {documentURI: target.spec, nodePrincipal: {isSystemPrincipal: false}, title: "Title " + target.spec,
          defaultView: {wrappedJSObject: {orbisfoxFixture: {ok: true, passed: 8}}}, querySelectorAll: () => this.media || []};
        this.listener.onLocationChange({DOMWindow: win}, null, target);
        this.listener.onStateChange({DOMWindow: win}, null, 12, 0);
        this.listener.onStateChange({DOMWindow: win}, null, 20, 0);
      },
      stop() { calls.push(["stop", id]); }, reload() { calls.push(["reload", id]); this.loadURI({spec: this.document.documentURI}); }};
    const progress = {addProgressListener(l) { nav.listener = l; }, removeProgressListener() { calls.push(["remove-listener", id]); }};
    const e = {id, nav, contentWindow: win, context,
      docShell: {QueryInterface: iface => iface === Ci.nsIWebProgress ? progress : nav, getOriginAttributes: () => ({userContextId: containers ? context : 0})},
      frameLoader: {browsingContext: {isContent: true, useRemoteTabs: false, useRemoteSubframes: false}},
      getAttribute: name => name === "type" ? "content" : null, hasAttribute: () => false, addEventListener() {}};
    elements.set(id, e); maxLive = Math.max(maxLive, elements.size); return e;
  }
  element("content");
  let rendered = [];
  const ui = {ready: true, bind(value) { actions = value; }, contentElement: () => elements.get(selected),
    createContent(id, _info, options) { assert(elements.size < 3, "UI must never be asked for a fourth live context"); return element(id, options?.context || 0); },
    ...(thumbnail ? {captureThumbnail: win => thumbnail(win)} : {}),
    selectContent(id) { assert(elements.has(id), "selected tab must be live: " + id); selected = id; },
    removeContent(id) { elements.delete(id); calls.push(["remove", id]); },
    renderTabs(tabs, active) { rendered = tabs; assert.equal(active, selected); },
    isEditing: () => false, canScroll: () => true, pointerMoved() {}, control() {}, update() {}, destroy() {},
    updateChanged(status) { updates.push(JSON.parse(JSON.stringify(status))); }};
  const listeners = {};
  const win = {addEventListener(type, fn) { (listeners[type] ||= []).push(fn); }, removeEventListener() {}, devicePixelRatio: 1, listeners,
    crypto: globalThis.crypto, atob: text => globalThis.atob(text), TextDecoder: globalThis.TextDecoder,
    document: {documentURI: "chrome://orbisfox/content/browser.xhtml", readyState: "complete", nodePrincipal: {isSystemPrincipal: true}},
    wrappedJSObject: {OrbisFoxShell: ui}};
  const chrome = {docShell: {domWindow: win}, loadURI() {}};
  const host = {cursorX: 0, cursorY: 0, buttons: 0, nativeNetworkReady: true, framesPresented: 0, scrollX: 0, scrollY: 0, keyboardStatus: 1,
    createChromeBrowser: () => chrome, pumpFrame: () => true, log: text => calls.push(["log", text]), fixtureCheckpoint() {},
    setPointerInputEnabled() {}, requestExit() {}, closeBrowser() {}, setCursorSpeed() {}, cancelAddressKeyboard() {}, ...hostExtras};
  const prefs = {...initialPrefs}, branch = prefix => ({
    setIntPref: (n, v) => { prefs[prefix + n] = v; }, setBoolPref: (n, v) => { prefs[prefix + n] = v; },
    setStringPref: (n, v) => { if (n === "session") sessionPrefs = v; else if (n === "settings") settingsPrefs = v; else prefs[prefix + n] = v; },
    getStringPref: (n, d) => n === "session" ? sessionPrefs : n === "settings" ? settingsPrefs : (prefs[prefix + n] ?? d),
    prefHasUserValue: n => (prefix + n) in prefs, clearUserPref: n => { delete prefs[prefix + n]; }});
  const Cc = {
    "@mozilla.org/preferences-service;1": {getService: () => ({getBranch: (prefix = "") => branch(prefix), savePrefFile() {}})},
    "@mozilla.org/file/directory_service;1": {getService: () => ({get: () => ({clone: () => ({append() {}})})})},
    "@mozilla.org/timer;1": {createInstance: () => ({initWithCallback(fn) { tick = fn; }, cancel() {}})},
    "@mozilla.org/observer-service;1": {getService: () => ({addObserver(o, topic) { observers[topic] = o; }, removeObserver() {}})},
    "@mozilla.org/xre/app-info;1": {getService: () => ({platformVersion: "149.0a1"})},
    ...extraCc,
  };
  const context = vm.createContext({Cc, Ci, host, io: {newURI: uri},
    ssm: {getSystemPrincipal: () => "system", createContentPrincipal: () => "file", createNullPrincipal: () => "null"},
    ChromeUtils: {generateQI: () => () => {},
      importESModule: () => ({BrowserUtils: {hrefAndLinkNodeForClickEvent: event => [event.href, null, {isContentPrincipal: true, isSystemPrincipal: false}]}})},
    startTrustedNetworkProbes: () => ({snapshot: () => ({storage: {ok: true}, dns: {ok: true}}), canNavigateLAN: () => false, close() {}}),
    startTrustedHTTPSProbes: () => ({snapshot: () => ({ok: true}), close() {}}), ...(components ? {Components: components} : {})});
  context.load = file => {
    vm.runInContext(fs.readFileSync(path.join(FIXTURES, file.split("/").at(-1)), "utf8"), context);
    // Swap only the Gecko file/network adapter; the Updater and verification are real.
    if (updateIO && file.endsWith("ps4search-update.js")) context.PS4SearchUpdate = {...context.PS4SearchUpdate, geckoIO: () => updateIO};
    if (downloadIO && file.endsWith("ps4search-downloads.js")) context.PS4SearchDownloads = {...context.PS4SearchDownloads, geckoIO: () => downloadIO};
  };
  vm.runInContext(fs.readFileSync(path.join(FIXTURES, "browser-shell-host.js"), "utf8"), context);
  const live = () => elements.size;
  const api = {calls, elements, observers, live, updates, win, get actions() { return actions; }, get selected() { return selected; }, get rendered() { return rendered; },
    get sessionPrefs() { return sessionPrefs; }, get maxLive() { return maxLive; }, prefs, doTick: () => tick()};
  const tm = {spinEventLoopUntil(_name, done) {
    for (let i = 0; i < steps.length + 2 && !done(); ++i) {
      tick();
      if (i >= 1 && steps[i - 1]) steps[i - 1](api);
      if (i === steps.length) actions.exit();
    }
  }};
  context.runOrbisFoxBrowserShell(Cc, Ci, host, {newURI: uri}, tm, context.ssm, {snapshot: () => ({ok: true})});
  const errors = calls.filter(c => c[0] === "log" && /^ERROR: browser shell/.test(c[1]));
  assert.equal(JSON.stringify(errors), "[]", "shell must not fail");
  assert(maxLive <= 3, "never more than three live content contexts (saw " + maxLive + ")");
  return api;
}

// Values cross the VM realm boundary; compare structurally via JSON.
const same = (a, b, message) => assert.equal(JSON.stringify(a), JSON.stringify(b), message);
let passed = 0;
const tests = [], test = (name, body) => tests.push([name, body]);

test("opens 20 tabs, keeps at most three live, refuses the 21st", () => {
  harness({steps: [
    t => { assert(t.actions.navigate("https://tab0.example/")); },
    t => {
      for (let i = 1; i < 20; ++i) { assert(t.actions.newTab(), "tab " + i); assert(t.actions.navigate("https://tab" + i + ".example/")); assert(t.live() <= 3); }
      assert.equal(t.actions.tabList().length, 20);
      assert.equal(t.actions.newTab(), false, "21st tab refused");
      assert.equal(t.live(), 3);
      const list = t.actions.tabList();
      same(list.filter(tab => tab.live).map(tab => tab.location), ["https://tab17.example/", "https://tab18.example/", "https://tab19.example/"]);
      assert.equal(list[0].live, false);
    },
    t => { // Rendered tabs report suspended state for the UI strip/grid.
      assert.equal(t.rendered.length, 20);
      assert.equal(t.rendered.filter(tab => !tab.suspended).length, 3);
    },
  ]});
});

test("selecting a suspended tab reloads its page and restores scroll", () => {
  harness({steps: [
    t => { assert(t.actions.navigate("https://first.example/")); t.elements.get("content").contentWindow.scrollY = 640; },
    t => { for (let i = 1; i <= 3; ++i) assert(t.actions.newTab()); assert(!t.elements.has("content"), "first tab suspended"); },
    t => {
      const loads = t.calls.filter(c => c[0] === "load").length;
      assert(t.actions.selectTab("content"));
      assert(t.elements.has("content"));
      assert.equal(t.selected, "content");
      const reload = t.calls.filter(c => c[0] === "load").slice(loads);
      same(reload.map(c => [c[1], c[2]]), [["content", "https://first.example/"]]);
      assert(t.calls.some(c => c[0] === "scroll" && c[1] === "content" && c[3] === 640), "scroll restored");
      assert(t.live() <= 3);
    },
  ]});
});

test("a tab playing media is not suspended to make room", () => {
  harness({steps: [
    t => { assert(t.actions.navigate("https://music.example/")); t.elements.get("content").nav.media = [{paused: false, ended: false}]; },
    t => { assert(t.actions.newTab()); assert(t.actions.newTab()); assert(t.actions.newTab()); assert(t.actions.newTab()); },
    t => { assert(t.elements.has("content"), "playing tab stays loaded"); assert.equal(t.live(), 3); },
  ]});
});

test("memory pressure suspends background tabs; live limit setting applies", () => {
  harness({steps: [
    t => { assert(t.actions.newTab()); assert(t.actions.newTab()); assert.equal(t.live(), 3); },
    t => { t.observers["memory-pressure"].observe(null, "memory-pressure", "low-memory"); },
    t => { assert.equal(t.live(), 1, "only the active tab stays loaded under pressure"); assert.equal(t.actions.liveTabs().pressured, true); },
    t => { t.observers["memory-pressure-stop"].observe(null, "memory-pressure-stop", ""); assert.equal(t.actions.liveTabs().limit, 2); },
    t => { assert(t.actions.saveSettings({liveTabs: 1})); },
    t => { assert.equal(t.actions.settings().liveTabs, 1); assert.equal(t.live(), 1); },
  ]});
});

test("only low-memory notices count; heap-minimize never pins the limit", () => {
  harness({steps: [
    t => { assert(t.actions.newTab()); assert(t.actions.newTab()); assert.equal(t.live(), 3); },
    t => { t.observers["memory-pressure"].observe(null, "memory-pressure", "heap-minimize"); },
    t => { assert.equal(t.actions.liveTabs().pressured, false); assert.equal(t.live(), 3); },
    t => { t.observers["memory-pressure"].observe(null, "memory-pressure", "low-memory-ongoing"); },
    t => { assert.equal(t.actions.liveTabs().pressured, true); assert.equal(t.live(), 1); },
  ]});
});

test("muted autoplay does not pin a tab in memory", () => {
  harness({steps: [
    t => { assert(t.actions.navigate("https://news.example/")); t.elements.get("content").nav.media = [{paused: false, ended: false, muted: true, volume: 1}]; },
    t => { for (let i = 0; i < 3; ++i) assert(t.actions.newTab()); },
    t => { assert(!t.elements.has("content"), "a tab with only muted video is suspended like any other"); assert.equal(t.live(), 3); },
  ]});
});

test("session: tab changes save at once, scroll-only changes are throttled", () => {
  const settings = JSON.stringify({searchEngine: "google", cursorSpeed: 1, restoreSession: true});
  const ticks = (t, n) => { for (let i = 0; i < n; ++i) t.doTick(); };
  const saved = t => JSON.parse(t.sessionPrefs);
  harness({settings, steps: [
    t => { assert(t.actions.navigate("https://a.example/")); ticks(t, 31); },
    t => { same(saved(t).map(e => [e.url, e.scrollY]), [["https://a.example/", 0]]); t.elements.get("content").contentWindow.scrollY = 500; ticks(t, 61); },
    t => { same(saved(t).map(e => e.scrollY), [0], "scrolling alone does not rewrite prefs every second"); assert(t.actions.newTab()); assert(t.actions.navigate("https://b.example/")); ticks(t, 31); },
    t => { const entries = saved(t); same(entries.map(e => e.url), ["https://a.example/", "https://b.example/"]); assert.equal(entries[0].scrollY, 500, "a real change saves the current scroll too"); },
  ]});
});

test("closing the active tab with a suspended neighbour stays within three contexts", () => {
  harness({steps: [
    t => { for (let i = 0; i < 5; ++i) assert(t.actions.newTab()); assert(t.actions.selectTab("content-1")); assert.equal(t.live(), 3); },
    t => { assert(t.actions.closeTab()); assert(t.live() <= 3); assert.equal(t.actions.tabList().length, 5); },
  ]});
});

test("session saves all 20 tabs and restores them with one live tab", () => {
  const first = harness({settings: JSON.stringify({searchEngine: "google", cursorSpeed: 1, restoreSession: true}), steps: [
    t => { assert(t.actions.navigate("https://s0.example/")); for (let i = 1; i < 20; ++i) { assert(t.actions.newTab()); assert(t.actions.navigate("https://s" + i + ".example/")); } },
    ...Array.from({length: 31}, () => null), // saveSession runs every 30 ticks
  ]});
  const saved = JSON.parse(first.sessionPrefs);
  assert.equal(saved.length, 20);
  assert.equal(saved[0].url, "https://s0.example/");
  const second = harness({settings: JSON.stringify({searchEngine: "google", cursorSpeed: 1, restoreSession: true}), session: first.sessionPrefs, steps: [
    null, t => { assert.equal(t.actions.tabList().length, 20); assert.equal(t.live(), 1); assert.equal(t.actions.tabList()[19].location, "https://s19.example/"); },
  ]});
  assert(second.calls.some(c => c[0] === "log" && /restored 20 of 20/.test(c[1])));
});

test("website mode sets Gecko's user-agent override with the engine version", () => {
  harness({steps: [
    t => { assert(t.actions.saveSettings({userAgent: "mobile"})); assert.match(t.prefs["general.useragent.override"], /Android 14; Mobile; rv:149\.0\) Gecko\/149\.0 Firefox\/149\.0/); },
    t => { assert(t.actions.saveSettings({userAgent: "default"})); assert.equal(t.prefs["general.useragent.override"], undefined); },
  ]});
});

test("updates: a build without an update source reports unconfigured and never checks", () => {
  harness({steps: [
    t => {
      const status = t.actions.updateStatus();
      assert.equal(status.state, "unconfigured"); assert.equal(status.mode, "download");
      assert.equal(t.actions.checkUpdates(), false);
      assert(t.actions.saveSettings({autoUpdate: "notify"})); assert.equal(t.actions.updateStatus().mode, "notify");
      assert.equal(t.actions.saveSettings({autoUpdate: "always"}), false, "unknown update mode rejected");
      assert.equal(t.updates.at(-1).state, "unconfigured", "UI was told the update state");
    },
  ]});
});

test("updates: configured build checks after startup, verifies the signature and downloads", async () => {
  const crypto = require("node:crypto");
  const {signEnvelope, rawPublicKey} = require(path.join(__dirname, "..", "tools", "update-signing.js"));
  const {publicKey, privateKey} = crypto.generateKeyPairSync("ed25519");
  const pkg = Buffer.alloc(1536 * 1024, 3), sha256 = crypto.createHash("sha256").update(pkg).digest("hex");
  const envelope = signEnvelope({app: "PS4Search", titleId: "PSSR00001", version: "0.2.0", pkgURL: "https://u.example/PS4Search-0.2.0.pkg",
    size: pkg.length, sha256, notes: "n", published: "2026-12-01T00:00:00Z"}, privateKey.export({type: "pkcs8", format: "pem"}));
  let now = 0; const files = new Map(), fetched = [];
  const lines = [];
  const io = {now: () => now, log: text => lines.push(text),
    readConfig: file => { assert.equal(file, "/app0/assets/update-config.json"); return {version: "0.1.0", manifestURL: "https://u.example/update.json", publicKey: rawPublicKey(publicKey)}; },
    cleanup: () => 0, freeBytes: () => Infinity,
    fetchText: async url => { fetched.push(url); return envelope; },
    download: async (url, name, size, progress) => { progress(size, size); files.set(name + ".part", pkg); return {path: name + ".part"}; },
    fileSize: async p => files.get(p).length, sha256File: async p => crypto.createHash("sha256").update(files.get(p)).digest("hex"),
    finalize: async (p, name) => { files.set(name, files.get(p)); files.delete(p); return "/data/pkg/" + name; }, remove: async p => files.delete(p)};
  const t = harness({updateIO: io, steps: [
    t => { assert.equal(t.actions.updateStatus().state, "idle"); assert.equal(fetched.length, 0, "no check right at startup"); now += 61000; },
    t => { assert.equal(fetched.length, 1, "tick started the scheduled check"); },
  ]});
  for (let i = 0; i < 50 && !files.has("PS4Search-0.2.0.pkg"); ++i) await new Promise(resolve => setTimeout(resolve, 10));
  assert(files.has("PS4Search-0.2.0.pkg"), "verified package finalized: " + JSON.stringify(lines));
  assert.equal(lines.at(-1), "PS4Search update: ready - PS4Search 0.2.0 is downloaded and verified");
});

test("ClearKey: new content windows get EME stubs; DRM key systems reject without loading the shim", async () => {
  let sandboxes = 0;
  const components = {utils: {exportFunction: fn => fn, Sandbox: () => { ++sandboxes; return {}; }, evalInSandbox() {}, forceShrinkingGC() {}}};
  const t = harness({components, steps: [null]});
  const observer = t.observers["content-document-global-created"];
  assert(observer, "host observes new content windows");
  const page = {navigator: {}, MediaSource: class {}, SourceBuffer: class {}, HTMLMediaElement: class {}, Promise, DOMException, TypeError,
    document: {nodePrincipal: {isContentPrincipal: true}}};
  observer.observe(page);
  assert.equal(typeof page.navigator.requestMediaKeySystemAccess, "function");
  await assert.rejects(page.navigator.requestMediaKeySystemAccess("com.widevine.alpha", []), {name: "NotSupportedError"});
  assert.equal(sandboxes, 0, "no sandbox for a DRM probe");
  const chromeDoc = {navigator: {}, MediaSource: class {}, SourceBuffer: class {}, HTMLMediaElement: class {}, document: {nodePrincipal: {isContentPrincipal: false}}};
  observer.observe(chromeDoc); assert.equal(chromeDoc.navigator.requestMediaKeySystemAccess, undefined, "chrome/system windows untouched");
});

// A Gecko HTTP channel double as seen by "http-on-modify-request".
function request(t, host, {tab = "content", type = 2, top = undefined} = {}) {
  const channel = {cancelled: null, URI: {asciiHost: host},
    loadInfo: {externalContentPolicyType: type,
      browsingContext: tab === null ? null : {top: {embedderElement: t.elements.get(tab), currentWindowGlobal: top ? {documentURI: {spec: top}} : null}}},
    cancel(status) { this.cancelled = status; }};
  t.observers["http-on-modify-request"].observe({QueryInterface: () => channel});
  return channel.cancelled !== null;
}

test("blocker: third-party ad/tracker requests are cancelled and counted; pages, first parties and the shell are not", () => {
  harness({steps: [
    t => { assert(t.actions.navigate("https://news.example/story")); },
    t => {
      assert(t.observers["http-on-modify-request"], "host observes outgoing HTTP requests");
      assert.equal(request(t, "securepubads.g.doubleclick.net"), true, "listed third-party script blocked");
      assert.equal(request(t, "www.google-analytics.com"), true);
      assert.equal(request(t, "cdn.news.example"), false, "unlisted host allowed");
      assert.equal(request(t, "ad.doubleclick.net", {type: 6}), false, "top-level page loads are never blocked");
      assert.equal(request(t, "ad.doubleclick.net", {tab: null}), false, "shell-owned requests (updates, favicons) are never blocked");
      assert.equal(request(t, "stats.doubleclick.net", {top: "https://www.doubleclick.net/"}), false, "a listed host is allowed on its own site");
      const state = t.actions.blocking();
      assert.equal(state.blocked, 2); assert.equal(state.site, "news.example"); assert.equal(state.enabled, true); assert.equal(state.siteAllowed, false);
    },
    t => { // Per-site switch: saved, the page reloads, and the site's requests pass.
      assert(t.actions.toggleSiteBlocking());
      assert(t.calls.some(c => c[0] === "reload"), "page reloads to apply");
      same(JSON.parse(t.prefs["orbisfox.browser.blockingExceptions"]), ["news.example"]);
      assert.equal(t.actions.blocking().siteAllowed, true); assert.equal(t.actions.blocking().blocked, 0, "count resets with the reload");
      assert.equal(request(t, "securepubads.g.doubleclick.net"), false);
      assert(t.actions.toggleSiteBlocking()); assert.equal(request(t, "securepubads.g.doubleclick.net"), true, "turned back on");
    },
    t => { // The global setting turns blocking off everywhere.
      assert(t.actions.saveSettings({contentBlocking: false}));
      assert.equal(request(t, "securepubads.g.doubleclick.net"), false);
      assert.equal(t.actions.blocking().enabled, false);
    },
  ]});
});

test("site zoom: zooming remembers the level for the site; other sites open at the default", () => {
  harness({steps: [
    t => { assert(t.actions.navigate("https://zoom.example/a")); },
    t => { assert(t.actions.zoom(10)); assert(t.actions.zoom(10)); assert.equal(t.actions.zoomValue(), 120);
      same(JSON.parse(t.prefs["orbisfox.browser.siteZoom"]), {"zoom.example": 120}); },
    t => { assert(t.actions.navigate("https://other.example/")); assert.equal(t.actions.zoomValue(), 100, "another site opens at the default zoom"); },
    t => { assert(t.actions.navigate("https://www.zoom.example/b")); assert.equal(t.actions.zoomValue(), 120, "the remembered level applies to the whole site");
      assert.equal(t.elements.get("content").frameLoader.browsingContext.fullZoom, 1.2); },
    t => { assert(t.actions.zoom(0)); same(JSON.parse(t.prefs["orbisfox.browser.siteZoom"]), {}, "back at the default: the entry is dropped"); },
  ]});
});

test("address suggestions come from bookmarks and history", () => {
  harness({steps: [
    t => { assert(t.actions.navigate("https://video.example/watch")); },
    t => { assert(t.actions.navigate("https://news.example/")); assert(t.actions.toggleBookmark()); },
    t => {
      same(t.actions.suggestions("vid").map(item => item.url), ["https://video.example/watch"]);
      const news = t.actions.suggestions("news");
      assert.equal(news[0].url, "https://news.example/"); assert.equal(news[0].kind, "bookmark");
      same(t.actions.suggestions(""), []); same(t.actions.suggestions("?news"), [], "forced searches get no address suggestions");
    },
  ]});
});

test("Google's robot check: the search is repeated on DuckDuckGo, and later Google searches go there for a week", () => {
  const sorry = "https://www.google.com/sorry/index?continue=" + encodeURIComponent("https://www.google.com/search?q=ps4+games") + "&q=TOKEN";
  const t = harness({steps: [
    t => { assert(t.actions.navigate("ps4 games")); },
    t => { assert.equal(t.calls.filter(c => c[0] === "load").at(-1)[2], "https://www.google.com/search?q=ps4%20games", "Google first, as chosen");
      t.elements.get("content").nav.loadURI({spec: sorry}); },   // Google redirects to its robot check
    t => { assert.equal(t.calls.filter(c => c[0] === "load").at(-1)[2], "https://html.duckduckgo.com/html/?q=ps4%20games", "same search on DuckDuckGo"); },
    t => { assert(t.actions.navigate("ps4 homebrew"));
      assert.equal(t.calls.filter(c => c[0] === "load").at(-1)[2], "https://html.duckduckgo.com/html/?q=ps4%20homebrew", "remembered: straight to DuckDuckGo");
      assert(t.actions.navigate("https://www.google.com/maps")); assert.equal(t.calls.filter(c => c[0] === "load").at(-1)[2], "https://www.google.com/maps", "other Google pages still open"); },
  ]});
  const until = Number(t.prefs["orbisfox.browser.searchFallbackUntil"]);
  assert(until > Date.now() && until <= Date.now() + 7 * 24 * 3600 * 1000);
  const chosen = harness({settings: JSON.stringify({searchEngine: "bing", cursorSpeed: 1}), steps: [t => {
    t.prefs["orbisfox.browser.searchFallbackUntil"] = String(until);
    assert(t.actions.navigate("x")); assert.equal(t.calls.filter(c => c[0] === "load").at(-1)[2], "https://www.bing.com/search?q=x", "other engines untouched"); }]});
  assert(chosen);
});

test("downloads: a tab's file response becomes a download listed in Library › Downloads", () => {
  const started = [];
  const downloadIO = {ensureDir() {}, exists: () => false, size: () => 0, freeBytes: () => 1e12, remove() {}, move() {},
    fetchToFile(request) { const job = {request, cancelled: false}; started.push(job);
      return {promise: new Promise(() => {}), cancel() { job.cancelled = true; }}; }};
  harness({downloadIO, steps: [
    t => { assert(t.actions.navigate("https://files.example/")); assert(t.actions.downloadsAvailable()); same(t.actions.downloads(), []); },
    t => {
      const embedder = t.elements.get("content"), channel = {cancelled: 0, cancel(code) { channel.cancelled = code; }, QueryInterface() { return channel; },
        loadInfo: {externalContentPolicyType: 6, browsingContext: {top: {embedderElement: embedder}}}, responseStatus: 200, requestMethod: "GET",
        contentDisposition: 1, contentDispositionFilename: "Homebrew Store.pkg", contentType: "application/octet-stream", contentLength: 5000,
        URI: {spec: "https://files.example/dl/store.pkg"}};
      t.observers["http-on-examine-response"].observe(channel);
      assert.equal(channel.cancelled, 0x804b0002, "the page stays; the file is not shown as a page");
    },
    t => {
      assert.equal(started.length, 1, "download starts on the next tick");
      assert.equal(started[0].request.path, "/data/pkg/Homebrew Store.pkg.part");
      const [item] = t.actions.downloads();
      assert.equal(item.name, "Homebrew Store.pkg"); assert.equal(item.state, "downloading"); assert.equal(item.size, 5000);
      assert(t.actions.cancelDownload(item.id)); assert(started[0].cancelled);
      assert.equal(t.actions.downloads()[0].state, "cancelled");
      assert(t.actions.removeDownload(item.id)); same(t.actions.downloads(), []);
    },
  ]});
});

// A page load as seen by "http-on-modify-request": typed by the user (null
// principal) or started by the page (a link, script or redirect).
function pageLoad(t, host, {tab = "content", top = undefined, byPage = true} = {}) {
  const channel = {cancelled: null, URI: {asciiHost: host},
    loadInfo: {externalContentPolicyType: 6, triggeringPrincipal: {isContentPrincipal: byPage},
      browsingContext: {top: {embedderElement: t.elements.get(tab), currentWindowGlobal: top ? {documentURI: {spec: top}} : null}}},
    cancel(status) { this.cancelled = status; }};
  t.observers["http-on-modify-request"].observe({QueryInterface: () => channel});
  return channel.cancelled !== null;
}
const message = (t, id = "content") => t.rendered.find(tab => tab.id === id)?.message || "";

test("blocker: a page that sends the tab to an ad site is stopped with a notice; typed addresses still open", () => {
  harness({steps: [
    t => { assert(t.actions.navigate("https://pkgsite.example/game")); },
    t => {
      assert.equal(pageLoad(t, "ad.doubleclick.net", {top: "https://pkgsite.example/game"}), true, "script/link redirect to a listed ad host");
      assert.equal(pageLoad(t, "ad.doubleclick.net", {top: "https://pkgsite.example/game", byPage: false}), false, "typed or picked by the user");
      assert.equal(pageLoad(t, "files.example", {top: "https://pkgsite.example/game"}), false, "unlisted sites open");
      assert.equal(pageLoad(t, "www.popads.net", {}), true, "a new tab with no page yet");
    },
    t => { assert.match(message(t), /Blocked a redirect to an ad site \(www\.popads\.net\)/); },
  ]});
});

test("pop-ups: the clicked link, same-site pages and file hosts open in a new tab; ad pop-ups are refused", () => {
  const page = {isContentPrincipal: true, isSystemPrincipal: false}, NEWTAB = 3;
  const open = (t, spec) => t.win.browserDOMWindow.createContentWindow(spec ? {spec, scheme: spec.split(":")[0], host: new URL(spec).hostname, userPass: ""} : null,
    null, NEWTAB, 0, page, null);
  const click = (t, href) => { for (const fn of t.win.listeners.chromelinkclick) fn({isTrusted: true, sourceEvent: {isTrusted: true, button: 0, href, defaultPrevented: false}}); };
  harness({steps: [
    t => { assert(t.actions.navigate("https://pkgsite.example/game")); },
    t => {
      assert.equal(open(t, "https://random-ad-network.example/land"), null, "a script pop-up to another site is refused");
      assert.equal(open(t, null), null, "a blank script pop-up is refused");
      assert.equal(open(t, "https://ads.doubleclick.net/x"), null, "listed ad hosts never open");
      assert.equal(t.actions.tabList().length, 1);
    },
    t => {
      assert.match(message(t), /Blocked a pop-up/);
      click(t, "https://download.example/file/123");
      assert(open(t, "https://download.example/file/123"), "target=_blank link the user clicked opens");
      assert.equal(t.actions.tabList().length, 2);
    },
    t => { // The page that opened it now tries to send itself to an ad (pop-under).
      assert.equal(pageLoad(t, "landing.example", {top: "https://pkgsite.example/game"}), true, "pop-under redirect of the opener is stopped");
      assert.equal(pageLoad(t, "pkgsite.example", {top: "https://pkgsite.example/game"}), false, "same-site navigation is fine");
      assert(t.actions.selectTab("content"));
    },
    t => {
      assert(open(t, "https://www.mediafire.com/file/abc/game.pkg/file"), "file hosts open");
      assert(t.actions.selectTab("content"));
    },
    t => {
      assert(open(t, "https://pkgsite.example/mirror"), "same-site pop-up opens");
      assert(t.actions.selectTab("content"));
    },
    t => { // Blocking off for the site allows everything again.
      assert(t.actions.toggleSiteBlocking());
      assert(open(t, "https://random-ad-network.example/land"));
    },
  ]});
});

test("downloads: a tab the site opened only for the file is closed again", () => {
  const started = [];
  const downloadIO = {ensureDir() {}, exists: () => false, size: () => 0, freeBytes: () => 1e12, remove() {}, move() {},
    fetchToFile(request) { started.push(request); return {promise: new Promise(() => {}), cancel() {}}; }};
  const page = {isContentPrincipal: true, isSystemPrincipal: false};
  let popupTab = null;
  harness({downloadIO, steps: [
    t => { assert(t.actions.navigate("https://pkgsite.example/game")); },
    t => {
      for (const fn of t.win.listeners.chromelinkclick) fn({isTrusted: true, sourceEvent: {isTrusted: true, button: 0, href: "https://cdn.example/game.pkg"}});
      const before = new Set(t.elements.keys());
      // Created but not loaded yet, as for a pop-up whose response is a file.
      assert(t.win.browserDOMWindow.createContentWindow({spec: "about:blank", scheme: "about", host: "", userPass: ""}, {}, 3, 0, page, null));
      popupTab = [...t.elements.keys()].find(id => !before.has(id));
      assert(popupTab);
      const channel = {cancelled: 0, cancel(code) { channel.cancelled = code; }, QueryInterface() { return channel; },
        loadInfo: {externalContentPolicyType: 6, browsingContext: {top: {embedderElement: t.elements.get(popupTab)}}}, responseStatus: 200, requestMethod: "GET",
        contentDisposition: 0, contentDispositionFilename: "", contentType: "application/octet-stream", contentLength: 9000,
        URI: {spec: "https://cdn.example/game.pkg"}};
      t.observers["http-on-examine-response"].observe(channel);
      assert.equal(channel.cancelled, 0x804b0002);
    },
    t => {
      assert.equal(started.length, 1);
      assert.equal(started[0].path, "/data/pkg/game.pkg.part");
      assert(!t.elements.has(popupTab), "the empty pop-up tab is closed");
      assert.equal(t.actions.tabList().length, 1);
    },
    t => { assert.match(message(t), /Downloading game\.pkg/); },
  ]});
});

// A fake /data/PS4Search/last-session.json for the crash recorder to read.
const recordFile = text => ({
  "@mozilla.org/file/local;1": {createInstance: () => ({initWithPath(p) { this.path = p; }, exists() { return text !== null && this.path === "/data/PS4Search/last-session.json"; },
    isFile: () => true, get fileSize() { return Buffer.byteLength(text || ""); }})},
  "@mozilla.org/network/file-input-stream;1": {createInstance: () => ({init() {}})},
  "@mozilla.org/scriptableinputstream;1": {createInstance: () => ({init() {}, available: () => Buffer.byteLength(text),
    readBytes: () => Buffer.from(text, "utf8").toString("latin1"), close() {}})},
});

test("crash recorder: reports an unclean last session, records the page and memory, ends clean", () => {
  const Memory = require(path.join(FIXTURES, "ps4search-memory.js"));
  const previous = Memory.sessionRecord({url: "https://games.example/ps4", title: "PS4 games – list", status: "flexible=31457280;direct=104857600;gc=943718400", started: 1, now: 2});
  const records = [];
  const message = t => t.rendered.find(tab => tab.id === t.selected)?.message || "";
  harness({hostExtras: {memoryStatus: "flexible=209715200;direct=2147483648;gc=52428800", recordSession: text => records.push(JSON.parse(text))},
    extraCc: recordFile(previous), steps: [
    t => {
      assert(records.length >= 1, "a record is written as soon as the web is ready");
      assert.equal(records[0].clean, false);
      assert.equal(records[0].memory.direct, 2147483648);
      assert.match(message(t), /did not exit normally.*PS4 games – list \(https:\/\/games\.example\/ps4\).*30 MB flexible, 100 MB direct; script heap 900 MB/);
      assert(t.calls.some(c => c[0] === "log" && /crash recorder: Last time/.test(c[1])));
      assert(t.actions.navigate("https://next.example/page"));
    },
    t => { // A new page is recorded at once, not only on the 5-second timer.
      assert.equal(records.at(-1).url, "https://next.example/page");
      assert.equal(records.at(-1).clean, false);
      assert.equal(records.at(-1).tabs, 1);
    },
  ]});
  assert.equal(records.at(-1).clean, true, "exiting PS4Search marks the session clean");
  assert.equal(records.at(-1).url, "https://next.example/page");
});

test("crash recorder: a clean last session shows nothing, and a failing disk stops recording quietly", () => {
  const Memory = require(path.join(FIXTURES, "ps4search-memory.js"));
  let writes = 0;
  const t = harness({hostExtras: {memoryStatus: "", recordSession: () => { ++writes; throw Error("disk full"); }},
    extraCc: recordFile(Memory.sessionRecord({url: "https://fine.example/", clean: true})), steps: [
    t => { assert.doesNotMatch(t.rendered.find(tab => tab.id === t.selected)?.message || "", /did not exit normally/); assert(t.actions.navigate("https://other.example/")); },
  ]});
  assert.equal(writes, 1, "after one failure no further writes (and no clean-exit write)");
  assert(t.calls.some(c => c[0] === "log" && /crash recorder: stopped: Error: disk full/.test(c[1])));
});

test("crash recorder: stays off when the native host lacks it", () => {
  const t = harness({steps: [t => { assert(t.actions.navigate("https://plain.example/")); }]});
  assert(!t.calls.some(c => c[0] === "log" && /crash recorder/.test(c[1])));
});

test("memory: two tabs stay loaded by default", () => {
  harness({settings: "{}", steps: [
    t => { assert(t.actions.newTab()); assert(t.actions.newTab()); },
    t => { assert.equal(t.live(), 2); assert.equal(t.actions.liveTabs().limit, 2); },
  ]});
});

test("crash loop: after an unclean exit, restored tabs stay unloaded and Home shows", () => {
  const Memory = require(path.join(FIXTURES, "ps4search-memory.js"));
  const crashed = Memory.sessionRecord({url: "https://games.example/ps4", title: "PS4 games", status: "", started: 1, now: 2});
  const session = JSON.stringify([{url: "https://games.example/ps4", title: "PS4 games"}, {url: "https://other.example/", title: "Other"}]);
  const restore = JSON.stringify({searchEngine: "google", cursorSpeed: 1, restoreSession: true, homePage: "https://start.example/"});
  const message = t => t.rendered.find(tab => tab.id === t.selected)?.message || "";
  const t = harness({settings: restore, session, hostExtras: {memoryStatus: "", recordSession() {}}, extraCc: recordFile(crashed), steps: [
    t => {
      assert.equal(t.actions.tabList().length, 3, "Home plus both restored tabs");
      assert.equal(t.live(), 1, "only Home is loaded");
      assert.match(message(t), /did not exit normally.*Your tabs were kept but not opened/);
    },
  ]});
  assert(!t.calls.some(c => c[0] === "load" && /games\.example|other\.example|start\.example/.test(c[2])), "neither the crashed page nor the home page loads by itself");
  assert(t.calls.some(c => c[0] === "log" && /none loaded after an unclean exit/.test(c[1])));
  // After a clean exit the first tab loads as before.
  const clean = harness({settings: restore, session, hostExtras: {memoryStatus: "", recordSession() {}},
    extraCc: recordFile(Memory.sessionRecord({url: "https://games.example/ps4", clean: true})), steps: [null]});
  assert(clean.calls.some(c => c[0] === "load" && c[2] === "https://games.example/ps4"));
});

// ---- PS4Search 0.4.0 ----
const clearData = () => {
  const cleared = [];
  return {cleared, cc: {"@mozilla.org/clear-data-service;1": {getService: () => ({
    deleteDataFromOriginAttributesPattern(pattern, callback) { cleared.push(JSON.parse(JSON.stringify(pattern))); callback.onDataDeleted(0); }})}}};
};
const logged = (t, text) => t.calls.some(c => c[0] === "log" && c[1].includes(text));

test("private tabs: own container, nothing kept, data deleted when the last one closes", () => {
  const data = clearData();
  const restore = JSON.stringify({searchEngine: "google", cursorSpeed: 1, restoreSession: true, liveTabs: 3, memoryProfile: 2});
  let privateId = null;
  const t = harness({settings: restore, extraCc: data.cc, steps: [
    t => { assert(t.actions.navigate("https://news.example/")); },
    t => {
      assert(t.actions.newPrivateTab());
      const list = t.actions.tabList(); assert.equal(list.length, 2); assert.equal(list[0].private, false); assert.equal(list[1].private, true);
      privateId = list[1].id; assert.equal(t.elements.get(privateId).context, 7141, "the browser element is created in the private container");
      assert.equal(t.prefs["orbisfox.browser.privateTabsUsed"] ?? "0", "0", "nothing private loaded yet");
    },
    t => { assert(t.actions.navigate("https://secret.example/page")); },
    t => {
      assert.equal(t.prefs["orbisfox.browser.privateTabsUsed"], "1", "marked before the first private page loads");
      assert(t.rendered.find(tab => tab.id === privateId).private, "the tab strip is told the tab is private");
      // A page opened from a private tab is private too.
      assert(t.win.browserDOMWindow.createContentWindow({spec: "https://secret.example/more", scheme: "https", host: "secret.example", userPass: ""}, {}, 3, 0, {isSystemPrincipal: false}, null));
      const child = t.actions.tabList().at(-1); assert.equal(child.private, true); assert.equal(t.elements.get(child.id).context, 7141);
      assert(t.actions.closeTab(child.id)); assert.equal(data.cleared.length, 0, "one private tab is still open");
    },
    t => { assert(!t.sessionPrefs.includes("secret.example"), "private tabs are not saved in the session"); assert(t.actions.closeTab(privateId)); },
    t => {
      same(data.cleared, [{userContextId: 7141}], "the container's cookies and site data are deleted");
      assert.equal(t.prefs["orbisfox.browser.privateTabsUsed"], "0");
      assert(!JSON.stringify(t.actions.closedTabs()).includes("secret.example"), "not listed under recently closed tabs");
    },
  ]});
  assert(!t.calls.some(c => c[0] === "log" && c[1].includes("secret.example")), "no private address reaches the log");
  assert(!t.sessionPrefs.includes("secret.example"));
});

test("private tabs: refused when Gecko does not confirm the container; leftovers are deleted at the next start", () => {
  const t = harness({containers: false, steps: [
    t => { assert(t.actions.newPrivateTab()); },
    t => { assert.equal(t.actions.navigate("https://secret.example/"), false, "no page loads in an unconfirmed private tab"); },
  ]});
  assert(!t.calls.some(c => c[0] === "load" && /secret\.example/.test(c[2])));
  assert(logged(t, "did not confirm the private container"));
  // A crash left the marker: the container is emptied before anything loads.
  const data = clearData();
  const next = harness({extraCc: data.cc, initialPrefs: {"orbisfox.browser.privateTabsUsed": "1"}, steps: [null]});
  same(data.cleared, [{userContextId: 7141}]); assert.equal(next.prefs["orbisfox.browser.privateTabsUsed"], "0");
  // Closing PS4Search with a private tab still open deletes its data and keeps the marker for the next start.
  const open = clearData();
  const quit = harness({extraCc: open.cc, steps: [t => { assert(t.actions.newPrivateTab()); }, t => { assert(t.actions.navigate("https://secret.example/")); }]});
  same(open.cleared, [{userContextId: 7141}]); assert.equal(quit.prefs["orbisfox.browser.privateTabsUsed"], "1");
});

test("history: Back and Forward still work after a tab was suspended and reloaded", () => {
  const loads = (t, id) => t.calls.filter(c => c[0] === "load" && c[1] === id && /^https:/.test(c[2])).map(c => c[2]);
  const two = JSON.stringify({searchEngine: "google", cursorSpeed: 1, liveTabs: 1, memoryProfile: 2});
  let first = null;
  harness({settings: two, history: true, steps: [
    t => { assert(t.actions.navigate("https://a.example/")); },
    t => { assert(t.actions.navigate("https://b.example/")); },
    t => { assert(t.actions.navigate("https://c.example/")); },
    t => { t.actions.back(); },                                    // Gecko's own history: now on b, c is ahead
    t => { first = t.actions.tabList()[0].id; assert(t.actions.newTab()); },
    t => { assert.equal(t.actions.tabList()[0].live, false, "the first tab was suspended"); assert(t.actions.selectTab(first)); },
    t => {
      same(loads(t, first).at(-1), "https://b.example/", "reloads the page it was on");
      const shown = t.rendered.find(tab => tab.id === first); assert.equal(shown.canBack, true, "Back is available from the kept list"); assert.equal(shown.canForward, true);
      t.actions.back();
    },
    t => {
      assert.equal(t.rendered.find(tab => tab.id === first).location, "https://a.example/"); assert.equal(t.rendered.find(tab => tab.id === first).canBack, false);
      t.actions.forward();
    },
    t => { assert.equal(t.rendered.find(tab => tab.id === first).location, "https://b.example/"); t.actions.forward(); },
    t => {
      const shown = t.rendered.find(tab => tab.id === first); assert.equal(shown.location, "https://c.example/"); assert.equal(shown.canForward, false);
      assert(t.actions.navigate("https://d.example/"));
    },
    t => { t.actions.back(); },
    t => { assert.equal(t.rendered.find(tab => tab.id === first).location, "https://c.example/", "Gecko's own Back is used while it has entries"); t.actions.back(); },
    t => { assert.equal(t.rendered.find(tab => tab.id === first).location, "https://b.example/", "then the kept list continues"); },
  ]});
  // A new page from the middle of the kept list drops the pages ahead of it.
  harness({settings: two, history: true, steps: [
    t => { assert(t.actions.navigate("https://a.example/")); },
    t => { assert(t.actions.navigate("https://b.example/")); },
    t => { first = t.actions.tabList()[0].id; assert(t.actions.newTab()); },
    t => { assert(t.actions.selectTab(first)); },
    t => { t.actions.back(); },
    t => { assert.equal(t.rendered.find(tab => tab.id === first).canForward, true); assert(t.actions.navigate("https://z.example/")); },
    t => { const shown = t.rendered.find(tab => tab.id === first); assert.equal(shown.canForward, false, "b is no longer ahead"); assert.equal(shown.canBack, true); t.actions.back(); },
    t => { assert.equal(t.rendered.find(tab => tab.id === first).location, "https://a.example/"); },
  ]});
});

test("tab previews: taken when a tab is left; a capture that never finished turns them off", () => {
  let captures = 0; const picture = () => "data:image/jpeg;base64," + "A".repeat(40 + captures++);
  const t = harness({thumbnail: picture, steps: [
    t => { assert(t.actions.navigate("https://a.example/")); },
    t => { assert.equal(t.actions.tabList()[0].thumbnail, "", "nothing before the tab is left"); assert(t.actions.newTab()); },
    t => {
      const list = t.actions.tabList(); assert.match(list[0].thumbnail, /^data:image\/jpeg/); assert.equal(list[1].thumbnail, "", "Home is not captured");
      assert.equal(t.prefs["orbisfox.browser.thumbnailProbe"], "ok"); assert(t.actions.thumbnailRevision() > 0);
      assert(t.actions.selectTab(list[0].id)); assert(t.actions.navigate("https://b.example/"));
    },
    t => { assert.equal(t.actions.tabList()[0].thumbnail, "", "a preview of another page is not shown"); assert(t.actions.captureActiveThumbnail()); },
    t => { assert.match(t.actions.tabList()[0].thumbnail, /^data:image\/jpeg/); },
  ]});
  assert(captures >= 2);
  // "probing" left in the profile means the last capture took PS4Search down.
  let called = 0;
  const off = harness({thumbnail: () => { ++called; return "data:image/jpeg;base64,AAAA"; }, initialPrefs: {"orbisfox.browser.thumbnailProbe": "probing"}, steps: [
    t => { assert(t.actions.navigate("https://a.example/")); },
    t => { assert(t.actions.newTab()); assert.equal(t.actions.captureActiveThumbnail(), false); },
  ]});
  assert.equal(called, 0); assert.equal(off.actions.thumbnailState(), "failed"); assert.equal(off.prefs["orbisfox.browser.thumbnailProbe"], "failed"); assert(logged(off, "previews are off"));
  // A capture that throws or returns something else never reaches the tab list.
  const bad = harness({thumbnail: () => { throw new Error("no canvas"); }, steps: [
    t => { assert(t.actions.navigate("https://a.example/")); },
    t => { assert(t.actions.newTab()); assert.equal(t.actions.tabList()[0].thumbnail, ""); },
  ]});
  assert.equal(bad.prefs["orbisfox.browser.thumbnailProbe"], "failed");
  const huge = harness({thumbnail: () => "data:image/jpeg;base64," + "A".repeat(70000), steps: [
    t => { assert(t.actions.navigate("https://a.example/")); },
    t => { assert(t.actions.newTab()); assert.equal(t.actions.tabList()[0].thumbnail, "", "oversized captures are dropped"); },
  ]});
  assert.equal(huge.prefs["orbisfox.browser.thumbnailProbe"], "ok");
  // Switched off in Settings: nothing is captured and nothing is listed.
  let taken = 0;
  harness({thumbnail: () => { ++taken; return "data:image/jpeg;base64,AAAA"; }, steps: [
    t => { assert(t.actions.navigate("https://a.example/")); },
    t => { assert(t.actions.newTab()); assert.equal(t.actions.thumbnailState(), "on"); assert(t.actions.tabList()[0].thumbnail); assert(t.actions.saveSettings({tabPreviews: false})); },
    t => { const before = taken; assert.equal(t.actions.thumbnailState(), "off"); assert.equal(t.actions.tabList()[0].thumbnail, ""); assert.equal(t.actions.captureActiveThumbnail(), false); assert.equal(taken, before); },
  ]});
});

test("blocker: Settings can show the list size and how much was blocked; the total survives a restart", () => {
  const t = harness({initialPrefs: {"orbisfox.browser.blockedTotal": "5"}, steps: [
    t => { assert(t.actions.navigate("https://news.example/story")); },
    t => {
      const before = t.actions.blockerStatus();
      assert.equal(before.available, true); assert.equal(before.enabled, true); assert(before.bundled > 200, "built-in list"); assert.equal(before.session, 0); assert.equal(before.total, 5);
      assert.equal(request(t, "securepubads.g.doubleclick.net"), true); assert.equal(request(t, "www.google-analytics.com"), true);
      assert.equal(request(t, "cdn.news.example"), false);
      const after = t.actions.blockerStatus(); assert.equal(after.session, 2); assert.equal(after.total, 7);
    },
  ]});
  assert.equal(t.prefs["orbisfox.browser.blockedTotal"], "7", "written when PS4Search closes");
});

// ---- PS4Search 0.5.0 ----
test("0.5.0 tab tools: pin puts a tab first, duplicate opens beside it, close others keeps pinned tabs", () => {
  harness({steps: [
    t => { assert(t.actions.navigate("https://a.example/")); assert(t.actions.newTab()); assert(t.actions.navigate("https://b.example/")); assert(t.actions.newTab()); assert(t.actions.navigate("https://c.example/")); },
    t => {
      const list = t.actions.tabList(), c = list[2].id;
      assert(t.actions.pinTab(c)); assert.equal(t.actions.tabList()[0].id, c); assert.equal(t.actions.tabList()[0].pinned, true);
      assert(t.actions.moveTab(list[1].id, -1)); assert.equal(t.actions.tabList()[1].id, list[1].id, "an unpinned tab cannot move in front of a pinned one");
      assert(t.actions.duplicateTab(list[0].id)); assert.equal(t.actions.tabList().length, 4);
    },
    t => {
      const list = t.actions.tabList(), keep = list.find(tab => !tab.pinned).id;
      assert(t.actions.closeOtherTabs(keep)); const left = t.actions.tabList();
      assert.equal(left.length, 2); assert(left[0].pinned); assert.equal(left[1].id, keep);
      assert(!t.actions.unloadTab(keep), "the tab in view stays loaded");
    },
  ]});
});

test("0.5.0 pinned tabs come back at the next start even without session restore", () => {
  const first = harness({settings: "{}", steps: [
    t => { assert(t.actions.navigate("https://pinned.example/")); assert(t.actions.newTab()); assert(t.actions.navigate("https://other.example/")); },
    t => { assert(t.actions.pinTab("content")); },
    ...Array.from({length: 31}, () => null),
  ]});
  const saved = JSON.parse(first.sessionPrefs);
  assert.equal(saved.length, 1); assert.equal(saved[0].url, "https://pinned.example/"); assert.equal(saved[0].pinned, true);
  harness({settings: "{}", session: first.sessionPrefs, steps: [
    null, t => { const list = t.actions.tabList(); assert.equal(list.length, 2); assert.equal(list[0].pinned, true); assert.equal(list[0].live, false); assert.equal(list[0].location, "https://pinned.example/"); },
  ]});
});

test("0.5.0 settings reach Gecko's prefs and reset to defaults", () => {
  harness({steps: [
    t => {
      assert(t.actions.saveSettings({loadImages: false, autoplay: "block", webFonts: false, httpsFirst: false, cookies: "isolate"}));
      assert.equal(t.prefs["permissions.default.image"], 2); assert.equal(t.prefs["media.autoplay.default"], 5);
      assert.equal(t.prefs["gfx.downloadable_fonts.enabled"], false); assert.equal(t.prefs["dom.security.https_first"], false);
      assert.equal(t.prefs["network.cookie.cookieBehavior"], 5); assert.equal(t.prefs["javascript.enabled"], undefined, "scripts are never switched off globally");
    },
    t => {
      assert(t.actions.resetSettings());
      assert.equal(t.prefs["permissions.default.image"], undefined); assert.equal(t.prefs["network.cookie.cookieBehavior"], undefined);
      assert.equal(t.prefs["dom.security.https_first"], true); assert.equal(t.actions.settings().theme, "navy");
      assert.throws(() => { if (!t.actions.saveSettings({searchEngine: "custom"})) throw new Error("refused"); });
      assert(t.actions.saveSettings({customSearch: "https://find.example/?q=%s", searchEngine: "custom"}));
      assert(t.actions.search("two words"));
    },
    t => { assert.equal(t.actions.tabList()[0].location, "https://find.example/?q=two%20words"); },
  ]});
});

test("0.5.0 suggestions list open tabs; page tools give a QR code, memory figures and a start card", () => {
  harness({steps: [
    t => { assert(t.actions.navigate("https://video.example/watch")); assert(t.actions.newTab()); assert(t.actions.navigate("https://news.example/")); },
    t => {
      const found = t.actions.suggestions("video"); assert.equal(found[0].kind, "tab"); assert.equal(found[0].id, "content");
      assert.equal(typeof t.actions.suggestionsRevision(), "number");
      const tools = t.actions.pageTools(); assert.equal(tools.web, true); assert.equal(tools.site, "news.example"); assert.equal(tools.qr, true); assert.equal(tools.scripts, true);
      const qr = t.actions.pageQR(); assert(qr.size >= 29); assert.match(qr.d, /^M/); assert.equal(qr.text, "https://news.example/");
      const memory = t.actions.memoryInfo(); assert.equal(memory.tabs, 2); assert(memory.live >= 1);
      assert(t.actions.freeMemory()); assert.equal(t.live(), 1, "background tabs were unloaded");
      assert.equal(typeof t.actions.startCard(), "string"); assert(t.actions.dismissStartCard());
    },
  ]});
});

test("0.5.0 scripts: off for one site or for every site through the tab's own switch; Home keeps its script", () => {
  harness({steps: [
    t => { t.elements.get("content").frameLoader.browsingContext.allowJavascript = true; assert(t.actions.navigate("https://heavy.example/page")); },
    t => {
      const context = t.elements.get("content").frameLoader.browsingContext;
      assert.equal(context.allowJavascript, true); assert(t.actions.toggleSiteScripts());
      assert.equal(context.allowJavascript, false); assert.equal(t.actions.pageTools().scripts, false);
      assert.deepEqual(JSON.parse(t.prefs["scriptsOff"] ?? Object.entries(t.prefs).find(([key]) => key.endsWith("scriptsOff"))[1]), ["heavy.example"]);
      assert(t.actions.toggleSiteScripts()); assert.equal(context.allowJavascript, true);
      assert(t.actions.saveSettings({scripts: false})); assert.equal(context.allowJavascript, false, "the setting reaches loaded tabs at once");
      assert(t.actions.navigate("home"));
    },
    t => { assert.equal(t.elements.get("content").frameLoader.browsingContext.allowJavascript, true, "the packaged Home page always runs its script"); },
  ]});
});

test("0.5.0 clear at start: cookies and site data are deleted before the pinned tabs come back", () => {
  const masks = [];
  const cc = {"@mozilla.org/clear-data-service;1": {getService: () => ({deleteData(mask, callback) { masks.push(mask); callback.onDataDeleted(0); }, deleteDataFromOriginAttributesPattern(_p, callback) { callback.onDataDeleted(0); }})}};
  const t = harness({settings: JSON.stringify({searchEngine: "google", cursorSpeed: 1, clearOnStart: true}), session: JSON.stringify([{url: "https://pinned.example/", title: "Pinned", pinned: true}]), extraCc: cc, steps: [
    null, null, t => { assert.equal(t.actions.tabList().length, 2); assert.equal(t.actions.tabList()[0].pinned, true); },
  ]});
  assert.equal(masks.length, 1); assert(t.calls.some(c => c[0] === "log" && /cleared at start/.test(c[1])));
});

test("0.5.0 downloads: leaving PS4Search pauses a running download instead of cancelling it", () => {
  const started = [];
  const downloadIO = {ensureDir() {}, exists: () => false, size: () => 0, freeBytes: () => 1e12, remove() {}, move() {}, list: () => [],
    fetchToFile(request) { const job = {request, cancelled: false, paused: false}; started.push(job);
      let stop; const promise = new Promise((_resolve, reject) => { stop = reject; });
      return {promise, cancel() { job.cancelled = true; }, pause() { job.paused = true; stop(Error("Paused")); }}; }};
  const t = harness({downloadIO, steps: [
    t => { assert(t.actions.navigate("https://files.example/")); },
    t => {
      const embedder = t.elements.get("content"), channel = {cancel() {}, QueryInterface() { return channel; },
        loadInfo: {externalContentPolicyType: 6, browsingContext: {top: {embedderElement: embedder}}}, responseStatus: 200, requestMethod: "GET",
        contentDisposition: 1, contentDispositionFilename: "big.zip", contentType: "application/zip", contentLength: 9000, URI: {spec: "https://files.example/big.zip"}};
      t.observers["http-on-examine-response"].observe(channel);
    },
    t => {
      const [item] = t.actions.downloads(); assert.equal(item.state, "downloading"); assert.equal(t.actions.downloadSpace().free, 1e12);
    },
  ]});
  assert(started[0].paused && !started[0].cancelled, "exit pauses the running download");
});

(async () => {
  for (const [name, body] of tests) { await body(); ++passed; console.log("ok - " + name); }
  console.log(passed + " PS4Search host integration tests passed");
})().catch(error => { console.error(error); process.exit(1); });
