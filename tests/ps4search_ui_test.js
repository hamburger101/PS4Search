// SPDX-License-Identifier: MIT
// Runs the real browser-shell-ui.js against a DOM double built from the real
// browser.xhtml (element tree, ids, data-control/data-command, hidden) and
// checks PS4Search's chrome features: keyboard address suggestions, the
// loading bar, ad/tracker blocking in Site information and Settings.
"use strict";
const assert = require("node:assert/strict"), fs = require("node:fs"), vm = require("node:vm"), path = require("node:path");
const FIXTURES = path.join(__dirname, "..", "engine", "gecko", "orbisfox", "fixtures");
const read = name => fs.readFileSync(path.join(FIXTURES, name), "utf8");

class Element {
  constructor(document, tag = "div", attributes = {}) {
    this.document = document; this.localName = tag; this.children = []; this.parent = null; this.dataset = {}; this.listeners = {};
    this.attributes = {}; this.className = ""; this._hidden = false; this.disabled = false; this.value = ""; this._text = "";
    this.selectionStart = 0; this.selectionEnd = 0;
    this.style = {values: {}, getPropertyValue(name) { return this.values[name] || ""; }, setProperty(name, value) { this.values[name] = value; }};
    for (const [name, value] of Object.entries(attributes)) this.setAttribute(name, value);
  }
  get id() { return this.attributes.id || ""; }
  get hidden() { return this._hidden; } set hidden(value) { this._hidden = !!value; }
  get textContent() { return this._text + this.children.map(child => child.textContent).join(""); } set textContent(value) { this.children = []; this._text = String(value); }
  setAttribute(name, value) {
    value = String(value); this.attributes[name] = value;
    if (name === "hidden") this._hidden = true; else if (name === "class") this.className = value;
    else if (name === "disabled") this.disabled = true; else if (name.startsWith("data-")) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value;
  }
  getAttribute(name) { return this.attributes[name] ?? null; }
  removeAttribute(name) { delete this.attributes[name]; if (name.startsWith("data-")) delete this.dataset[name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())]; }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  appendChild(child) { child.parent = this; this.children.push(child); return child; }
  remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
  contains(node) { for (let e = node; e; e = e.parent) if (e === this) return true; return false; }
  descendants() { return this.children.flatMap(child => [child, ...child.descendants()]); }
  matches(selector) {
    if (selector === "[data-control]") return "control" in this.dataset;
    if (selector === "[data-command]") return "command" in this.dataset;
    if (selector.startsWith(".")) return this.className.split(/\s+/).includes(selector.slice(1));
    return this.localName === selector;
  }
  querySelectorAll(selector) { return this.descendants().filter(e => e.matches(selector)); }
  getClientRects() { for (let e = this; e; e = e.parent) if (e.hidden) return []; return this.document.body.contains(this) ? [{}] : []; }
  getBoundingClientRect() { return {left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720}; }
  focus() { this.document.activeElement = this; } blur() {}
  click() { if (!this.disabled) for (const fn of this.listeners.click || []) fn({preventDefault() {}}); }
  select() { this.selectionStart = 0; this.selectionEnd = this.value.length; }
  setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
  scrollBy() {}
}

// Element tree from the real markup (well-formed XHTML).
function documentFromMarkup() {
  const document = {activeElement: null, readyState: "complete", listeners: {},
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); },
    createElement: tag => new Element(document, tag), createElementNS: (_ns, tag) => new Element(document, tag),
    getElementById(id) { return this.body.descendants().find(e => e.id === id) || null; },
    querySelectorAll(selector) { return this.body.descendants().filter(e => e.matches(selector)); }};
  document.body = new Element(document, "body");
  const markup = read("browser.xhtml"), body = markup.slice(markup.indexOf("<body>") + 6, markup.indexOf("</body>"));
  const stack = [document.body];
  for (const match of body.matchAll(/<(\/?)([A-Za-z][\w:-]*)((?:\s+[\w:-]+="[^"]*")*)\s*(\/?)>|([^<]+)/g)) {
    const [, closing, tag, attributeText, selfClosing, text] = match;
    if (text !== undefined) { if (text.trim()) stack.at(-1)._text += text.trim(); continue; }
    if (closing) { stack.pop(); continue; }
    const attributes = {}; for (const [, name, value] of (attributeText || "").matchAll(/([\w:-]+)="([^"]*)"/g)) attributes[name] = value;
    const element = new Element(document, tag.replace(/^xul:/, ""), attributes);
    stack.at(-1).appendChild(element);
    if (!selfClosing && !["img", "input", "hr", "br", "path"].includes(tag)) stack.push(element);
  }
  return document;
}

function shell(overrides = {}) {
  const document = documentFromMarkup(), window = {};
  const context = vm.createContext({document, window, URL, Intl, Date});
  for (const file of ["browser-shell-model.js", "ps4search-tabs.js", "browser-shell-ui.js"]) vm.runInContext(read(file), context);
  const ui = window.OrbisFoxShell, $ = id => document.getElementById(id), calls = [];
  const content = $("content"); content.frameLoader = {browsingContext: {isActive: true}};
  let settings = {searchEngine: "google", cursorSpeed: 1, contentBlocking: true};
  const actions = {
    navigate: value => { calls.push(["navigate", value]); return true; }, search: value => { calls.push(["search", value]); return true; },
    settings: () => settings, saveSettings: changes => { settings = {...settings, ...changes}; calls.push(["save", changes]); return true; },
    keyboardActive() {}, pointer() {}, cancelText() {}, favicon: () => null, faviconRevision: () => 0, zoomValue: () => 100,
    bookmarks: () => [], bookmarkRevision: () => 0, history: () => [], historyRevision: () => 0, closedTabs: () => [], closedTabsRevision: () => 0,
    suggestions: text => text.startsWith("vi") ? [{url: "https://video.example/", title: "Video site", kind: "history"}, {url: "https://vim.example/", title: "Vim", kind: "bookmark"}] : [],
    blocking: () => ({enabled: settings.contentBlocking !== false, site: "news.example", siteAllowed: false, blocked: 7, available: true}),
    toggleSiteBlocking: () => { calls.push(["toggle-site-blocking"]); return true; },
    updateStatus: () => ({state: "current", configured: true, current: "0.3.0"}), liveTabs: () => ({live: 1, limit: 3}), tabList: () => [],
    ...overrides};
  ui.bind(actions);
  const state = (location, extra = {}) => ({location, title: "Page", busy: false, error: "", message: "Ready", canBack: false, canForward: false, requested: location, security: "secure", issuer: "", ...extra});
  const update = (location, gates = {}, extra = {}) => ui.update(state(location, extra), "", {web: true, bookmarksAvailable: true, ...gates});
  const typeDraft = value => { const draft = $("keyboard-draft"); draft.value = value; draft.setSelectionRange(value.length, value.length); for (const fn of draft.listeners.input) fn(); };
  return {ui, $, calls, update, typeDraft, document, get settings() { return settings; }};
}

let passed = 0;
const test = (name, body) => { body(); ++passed; console.log("ok - " + name); };

test("keyboard: typing shows bookmark/history suggestions; Up from the top row selects, Cross opens", () => {
  const t = shell();
  t.update("https://start.example/");
  t.ui.control("address"); assert(t.ui.isEditing());
  assert(t.$("keyboard-suggestions").hidden, "nothing suggested for an empty draft");
  t.typeDraft("vi");
  const list = t.$("keyboard-suggestions");
  assert(!list.hidden); assert.equal(list.children.length, 2);
  assert.match(list.children[0].textContent, /Video site/); assert.equal(list.children[1].dataset.kind, "bookmark");
  t.ui.control("up");                      // second key row -> digits row
  assert(!list.children[0].dataset.focused, "suggestions are not selected yet");
  t.ui.control("up");                      // digits row -> suggestions
  assert.equal(list.children[0].dataset.focused, "true");
  assert(!t.$("keyboard-keys").descendants().some(key => key.dataset.focused), "no key looks selected while a suggestion is");
  t.ui.control("right"); assert.equal(list.children[1].dataset.focused, "true");
  t.ui.control("down"); assert(!list.children[1].dataset.focused, "Down returns to the keys");
  assert(t.$("keyboard-keys").children[0].children.some(key => key.dataset.focused), "back on the top key row");
  t.ui.control("up"); t.ui.control("right"); t.ui.control("cross");
  assert.deepEqual(t.calls.at(-1), ["navigate", "https://vim.example/"]);
  assert(!t.ui.isEditing(), "opening a suggestion closes the keyboard");
  assert(t.$("keyboard-suggestions").hidden); assert.equal(t.$("keyboard-suggestions").children.length, 0);
});

test("keyboard: without suggestions Up wraps to the bottom row as before; page text never gets suggestions", () => {
  const t = shell();
  t.update("https://start.example/");
  t.ui.control("address"); t.typeDraft("zz");
  t.ui.control("up"); t.ui.control("up");
  const rows = t.$("keyboard-keys").children;
  assert(rows.at(-1).children.some(key => key.dataset.focused), "wrapped to the bottom row");
  t.ui.control("cancel");
  t.ui.editText("vi", {start: 2, end: 2});
  t.typeDraft("vid");
  assert(t.$("keyboard-suggestions").hidden, "page text fields are not address fields");
});

test("loading bar: shown with progress while a page loads, hidden on Home, when done and in fullscreen", () => {
  const t = shell(), bar = t.$("load-progress");
  t.update("https://slow.example/", {progress: 0.42}, {busy: true});
  assert(!bar.hidden); assert.equal(bar.style.getPropertyValue("--progress"), "40%");
  t.update("https://slow.example/", {progress: 0}, {busy: true});
  assert.equal(bar.style.getPropertyValue("--progress"), "8%", "a sliver shows before the first bytes");
  t.update("https://slow.example/", {progress: null});
  assert(bar.hidden, "hidden when the load finishes");
  t.update("file:///app0/assets/offline.html", {progress: 0.5}, {busy: true});
  assert(bar.hidden, "not over the Home screen");
  t.update("https://slow.example/", {progress: 0.5}, {busy: true}); t.ui.setContentFullscreen(true, "https://slow.example");
  t.update("https://slow.example/", {progress: 0.6}, {busy: true});
  assert(bar.hidden, "not over fullscreen video");
});

test("site information shows blocked requests; Close is focused first; the switch toggles and returns to the page", () => {
  const t = shell();
  t.update("https://news.example/story");
  t.$("site-identity").click();
  assert(!t.$("site-panel").hidden);
  assert.equal(t.$("site-blocking").textContent, "Blocked 7 ad and tracker requests on this page.");
  assert(!t.$("site-blocking-toggle").hidden); assert.equal(t.$("site-blocking-toggle").textContent, "Turn off blocking for this site");
  assert.equal(t.document.activeElement.dataset.command, "page", "Close is focused, so a quick Cross cannot change blocking");
  t.$("site-blocking-toggle").click();
  assert.deepEqual(t.calls.at(-1), ["toggle-site-blocking"]); assert(t.$("site-panel").hidden);
});

test("site information on Home and with blocking off in Settings", () => {
  const t = shell();
  t.update("file:///app0/assets/offline.html");
  t.$("site-identity").click();
  assert(t.$("site-blocking").hidden); assert(t.$("site-blocking-toggle").hidden);
  t.ui.control("cancel");
  const off = shell({blocking: () => ({enabled: false, site: "news.example", siteAllowed: false, blocked: 0, available: true})});
  off.update("https://news.example/"); off.$("site-identity").click();
  assert.equal(off.$("site-blocking").textContent, "Ad and tracker blocking is off in Settings.");
  assert(off.$("site-blocking-toggle").hidden);
});

test("settings: the ad and tracker blocking switch saves and shows its state", () => {
  const t = shell();
  t.update("https://news.example/");
  t.ui.control("menu"); t.document.querySelectorAll("[data-command]").find(e => e.dataset.command === "settings").click();
  const toggle = t.$("content-blocking");
  assert.equal(toggle.textContent, "Block ads and trackers: On"); assert.equal(toggle.getAttribute("aria-checked"), "true");
  toggle.click();
  assert.equal(t.settings.contentBlocking, false); assert.equal(toggle.textContent, "Block ads and trackers: Off");
  assert.match(t.$("settings-status").textContent, /Reload open pages/);
  toggle.click(); assert.equal(t.settings.contentBlocking, true);
});

function systemShell(extra = {}) {
  const opened = [];
  const t = shell({systemKeyboard: () => true, keyboardActive: value => opened.push(["active", value]),
    openKeyboard: draft => { opened.push(["address", draft]); return true; },
    openTextKeyboard: draft => { opened.push(["text", draft]); return true; },
    commitText: (value, submit) => { opened.push(["commit", value, submit]); return true; }, ...extra});
  t.opened = opened; return t;
}

test("keyboard: the address bar opens the PS4 system keyboard, and its text is opened", () => {
  const t = systemShell();
  t.update("https://start.example/");
  t.ui.control("address");
  assert(t.ui.isEditing()); assert(t.$("keyboard-panel").hidden, "the built-in keyboard stays closed");
  assert.deepEqual(t.opened.slice(0, 2), [["address", "https://start.example/"], ["active", true]]);
  t.ui.finishAddressKeyboard(2, "wiki.example");
  assert(!t.ui.isEditing()); assert.deepEqual(t.calls.at(-1), ["navigate", "wiki.example"]);
  assert.deepEqual(t.opened.at(-1), ["active", false]);
});

test("keyboard: cancelling the PS4 keyboard keeps the page and the old address", () => {
  const t = systemShell();
  t.update("https://start.example/");
  t.ui.control("address"); t.ui.finishAddressKeyboard(3, "");
  assert(!t.ui.isEditing()); assert.equal(t.$("address").value, "https://start.example/");
  assert(!t.calls.some(call => call[0] === "navigate"));
});

test("keyboard: if the PS4 keyboard fails, the built-in one opens with the same draft and is used from then on", () => {
  const t = systemShell();
  t.update("https://start.example/");
  t.ui.control("address"); t.ui.finishAddressKeyboard(4, "dialog setup 0x80b8000e");
  assert(t.ui.isEditing()); assert(!t.$("keyboard-panel").hidden);
  assert.equal(t.$("keyboard-draft").value, "https://start.example/");
  assert.match(t.$("keyboard-note").textContent, /PS4 keyboard could not open \(dialog setup 0x80b8000e\), so/, "the reason is shown so it can be reported");
  t.ui.control("cancel"); assert(!t.ui.isEditing());
  const asked = t.opened.filter(call => call[0] === "address").length;
  t.ui.control("address"); assert(!t.$("keyboard-panel").hidden, "straight to the built-in keyboard");
  assert.equal(t.opened.filter(call => call[0] === "address").length, asked);
});

test("keyboard: when the PS4 keyboard refuses to open, the built-in one opens at once", () => {
  const t = systemShell({openKeyboard: () => false});
  t.update("https://start.example/");
  t.ui.control("address"); assert(t.ui.isEditing()); assert(!t.$("keyboard-panel").hidden);
});

test("keyboard: page fields use the PS4 keyboard; search boxes submit, passwords stay on the built-in keyboard", () => {
  const t = systemShell();
  t.update("https://news.example/");
  t.ui.editText("cats", {submit: true}); assert(t.$("keyboard-panel").hidden);
  assert.deepEqual(t.opened.find(call => call[0] === "text"), ["text", "cats"]);
  t.ui.finishAddressKeyboard(2, "dogs");
  assert.deepEqual(t.opened.find(call => call[0] === "commit"), ["commit", "dogs", true]); assert(!t.ui.isEditing());
  t.ui.editText("secret", {password: true});
  assert(!t.$("keyboard-panel").hidden, "passwords are masked by the built-in keyboard");
  assert.equal(t.opened.filter(call => call[0] === "text").length, 1);
});

test("settings: the keyboard choice saves, and Built-in keeps the PS4 keyboard closed", () => {
  const t = systemShell();
  t.update("https://start.example/");
  t.ui.control("menu"); t.document.querySelectorAll("[data-command]").find(e => e.dataset.command === "settings").click();
  assert.equal(t.$("keyboard-system").getAttribute("aria-pressed"), "true");
  t.$("keyboard-builtin").click();
  assert.equal(t.settings.keyboard, "builtin"); assert.equal(t.$("keyboard-builtin").getAttribute("aria-pressed"), "true");
  t.ui.control("cancel"); t.ui.control("address");
  assert(!t.$("keyboard-panel").hidden); assert(!t.opened.some(call => call[0] === "address"));
});

test("downloads: the menu opens Library › Downloads with progress, Cancel and Delete file", () => {
  let items = [
    {id: 2, name: "store.pkg", path: "/data/pkg/store.pkg", size: 4 * 1048576, received: 1048576, state: "downloading", error: ""},
    {id: 1, name: "notes.zip", path: "/data/PS4Search/Downloads/notes.zip", size: 2048, received: 2048, state: "done", error: ""},
    {id: 0, name: "big.iso", path: "/data/PS4Search/Downloads/big.iso", size: 0, received: 0, state: "failed", error: "The website returned HTTP 403"}];
  let revision = 1; const done = [];
  const t = shell({downloads: () => items, downloadsRevision: () => revision, downloadsAvailable: () => true,
    cancelDownload: id => { done.push(["cancel", id]); items = items.map(i => i.id === id ? {...i, state: "cancelled"} : i); ++revision; return true; },
    removeDownload: id => { done.push(["remove", id]); items = items.filter(i => i.id !== id); ++revision; return true; }});
  t.update("https://files.example/");
  t.ui.control("menu"); t.document.querySelectorAll("[data-command]").find(e => e.dataset.command === "downloads").click();
  assert(!t.$("library-panel").hidden); assert.equal(t.$("library-title").textContent, "Downloads");
  assert.equal(t.$("library-downloads").getAttribute("aria-pressed"), "true"); assert.equal(t.$("library-history").getAttribute("aria-pressed"), "false");
  assert(t.$("library-status").textContent.includes("/data/pkg"));
  const rows = t.$("library-list").children; assert.equal(rows.length, 3);
  assert.match(rows[0].textContent, /store.pkg.*25% · 1.0 MB of 4.0 MB/); assert.match(rows[0].textContent, /Cancel/);
  assert(rows[1].textContent.includes("notes.zip2 KB · /data/PS4Search/Downloads/notes.zip"), rows[1].textContent); assert.match(rows[1].textContent, /Delete file/);
  assert.match(rows[2].textContent, /Failed: The website returned HTTP 403/); assert.match(rows[2].textContent, /Remove/);
  rows[0].children[1].click(); assert.deepEqual(done, [["cancel", 2]]);
  assert.match(t.$("library-list").children[0].textContent, /Cancelled/);
  t.$("library-list").children[1].children[1].click(); assert.deepEqual(done.at(-1), ["remove", 1]);
  assert.equal(t.$("library-list").children.length, 2);
  t.$("library-history").click(); assert.equal(t.$("library-downloads").getAttribute("aria-pressed"), "false");
});

test("downloads: a toolbar button at the top right shows progress, speed and time left, then Done until opened", () => {
  let items = [], revision = 0;
  const t = shell({downloads: () => items, downloadsRevision: () => revision, downloadsAvailable: () => true});
  const button = t.$("downloads-indicator"), fill = t.$("downloads-indicator-fill");
  t.update("https://files.example/");
  assert(button.hidden, "hidden while nothing downloads");
  items = [{id: 1, name: "game.pkg", path: "/data/pkg/game.pkg", size: 200 * 1048576, received: 50 * 1048576, state: "downloading", error: "", speed: 5 * 1048576, left: 30}];
  ++revision; t.update("https://files.example/");
  assert(!button.hidden); assert.equal(button.getAttribute("data-state"), "running");
  assert.equal(t.$("downloads-indicator-text").textContent, "25% · 5.0 MB/s");
  assert.equal(fill.style.getPropertyValue("--progress"), "25%");
  assert.match(button.getAttribute("title"), /game\.pkg: 25% · 5\.0 MB\/s · 30 s left/);
  // A second download of unknown size: the bar shows activity without a percentage.
  items = [...items, {id: 2, name: "file.bin", path: "/data/PS4Search/Downloads/file.bin", size: 0, received: 3 * 1048576, state: "downloading", error: "", speed: 1048576, left: -1}];
  ++revision; t.update("https://files.example/");
  assert.equal(button.getAttribute("data-state"), "unknown"); assert.equal(t.$("downloads-indicator-text").textContent, "53.0 MB · 6.0 MB/s");
  assert.match(button.getAttribute("title"), /^2 downloads/);
  items = items.map(item => ({...item, state: "done", received: item.size || item.received, speed: 0, left: -1}));
  ++revision; t.update("https://files.example/");
  assert(!button.hidden); assert.equal(button.getAttribute("data-state"), "done"); assert.equal(t.$("downloads-indicator-text").textContent, "Done");
  button.click();
  assert(!t.$("library-panel").hidden, "the button opens Library › Downloads"); assert.equal(t.$("library-title").textContent, "Downloads");
  assert(button.hidden, "opening Downloads clears the finished state");
  items = [{id: 3, name: "x.zip", path: "/data/PS4Search/Downloads/x.zip", size: 10, received: 0, state: "downloading", error: "", speed: 0, left: -1}];
  ++revision; t.update("https://files.example/");
  items = [{...items[0], state: "failed", error: "The website returned HTTP 403"}];
  ++revision; t.update("https://files.example/");
  assert.equal(button.getAttribute("data-state"), "failed"); assert.equal(t.$("downloads-indicator-text").textContent, "Failed");
});

test("downloads: Library rows show the download speed and time left", () => {
  const items = [{id: 1, name: "game.pkg", path: "/data/pkg/game.pkg", size: 4 * 1073741824, received: 1073741824, state: "downloading", error: "", speed: 10 * 1048576, left: 307}];
  const t = shell({downloads: () => items, downloadsRevision: () => 1, downloadsAvailable: () => true});
  t.update("https://files.example/");
  t.$("downloads-indicator").click();
  assert.match(t.$("library-list").children[0].textContent, /25% · 1\.00 GB of 4\.00 GB · 10\.0 MB\/s · 5 min left/);
});

test("downloads: an empty list says how to download; status messages stay visible for a moment", () => {
  const t = shell({downloads: () => [], downloadsRevision: () => 0, downloadsAvailable: () => true});
  t.update("https://files.example/");
  t.ui.control("menu"); t.document.querySelectorAll("[data-command]").find(e => e.dataset.command === "downloads").click();
  assert.match(t.$("library-status").textContent, /No downloads yet/);
  t.ui.control("cancel");
  t.update("https://files.example/", {}, {message: "Downloading store.pkg… (Library › Downloads)"});
  assert(!t.$("browser-footer").hidden); assert.match(t.$("status").textContent, /Downloading store.pkg/);
});

console.log(passed + " PS4Search chrome UI tests passed");
