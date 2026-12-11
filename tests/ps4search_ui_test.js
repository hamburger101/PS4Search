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
const keys = t => t.$("keyboard-keys").children.map(row => row.children);
const keyNamed = (t, id) => keys(t).flat().find(button => button.dataset.key === id);
const selected = t => keys(t).flat().find(button => button.dataset.focused === "true")?.dataset.key;

test("keyboard: the PS4 system keyboard is never opened; the built-in one is used for every field", () => {
  const t = systemShell();
  t.update("https://start.example/");
  t.ui.control("address");
  assert(!t.$("keyboard-panel").hidden, "the built-in keyboard opens");
  assert.equal(t.$("keyboard-draft").value, "https://start.example/");
  t.ui.control("cancel");
  t.ui.editText("cats", {submit: true});
  assert(!t.$("keyboard-panel").hidden);
  assert(!t.opened.some(call => call[0] === "address" || call[0] === "text"), "no system keyboard request");
  t.ui.control("cancel");
  // Settings no longer offers a keyboard choice.
  assert.equal(t.$("keyboard-system"), null); assert.equal(t.$("keyboard-builtin"), null);
});

test("keyboard: PS4 layout, every row the same width, with button hints on the keys", () => {
  const t = shell();
  t.update("https://start.example/");
  t.ui.control("address");
  const rows = keys(t);
  assert.equal(rows.length, 5);
  for (const row of rows) assert.equal(row.reduce((sum, key) => sum + Number(key.dataset.width), 0), 12, "12 grid units per row");
  assert.deepEqual(rows[1].slice(0, 10).map(key => key.dataset.key).join(""), "qwertyuiop");
  assert.equal(selected(t), "q", "starts on Q like the PS4");
  assert.equal(keyNamed(t, "Delete").dataset.hint, "□"); assert.equal(keyNamed(t, "Space").dataset.hint, "△");
  assert.equal(keyNamed(t, "Shift").dataset.hint, "L2"); assert.equal(keyNamed(t, "Enter").dataset.hint, "R2");
  assert.equal(keyNamed(t, "Done").dataset.hint, "OPTIONS");
  assert(keyNamed(t, ".com"), "address fields get a .com key"); assert(keyNamed(t, "/"));
  keyNamed(t, "Clear").click(); keyNamed(t, ".com").click();
  assert.equal(t.$("keyboard-draft").value, ".com");
  t.ui.control("cancel");
  t.ui.editText("", {start: 0, end: 0});
  assert(!keyNamed(t, ".com"), "page text gets ordinary punctuation"); assert(keyNamed(t, "?"));
  t.ui.control("cancel");
});

test("keyboard: L2 shifts one letter, twice locks capitals; L3 switches to symbols", () => {
  const t = shell();
  t.update("https://start.example/");
  t.ui.control("address"); keyNamed(t, "Clear").click();
  t.ui.control("shift");
  assert.equal(keyNamed(t, "Shift").dataset.state, "on"); assert(keyNamed(t, "Q"), "capital keys shown");
  t.ui.control("cross"); t.ui.control("cross");
  assert.equal(t.$("keyboard-draft").value, "Qq", "Shift ends after one letter");
  assert.equal(keyNamed(t, "Shift").dataset.state, undefined);
  t.ui.control("shift"); t.ui.control("shift");
  assert.equal(keyNamed(t, "Shift").dataset.state, "locked");
  t.ui.control("cross"); t.ui.control("cross");
  assert.equal(t.$("keyboard-draft").value, "QqQQ", "caps lock stays on");
  t.ui.control("shift"); assert(keyNamed(t, "q"), "a third press turns it off");
  t.ui.control("symbols"); assert(keyNamed(t, "#")); assert(keyNamed(t, "Accents"));
  for (const row of keys(t)) assert.equal(row.reduce((sum, key) => sum + Number(key.dataset.width), 0), 12, "symbols: 12 grid units per row");
  // PS4Search 0.5.0: L3 again shows accented letters, a third time the letters.
  t.ui.control("symbols"); assert(keyNamed(t, "é")); assert(keyNamed(t, "ñ")); assert(keyNamed(t, "ABC"));
  for (const row of keys(t)) assert.equal(row.reduce((sum, key) => sum + Number(key.dataset.width), 0), 12, "accents: 12 grid units per row");
  keyNamed(t, "Clear").click(); t.ui.control("shift"); assert(keyNamed(t, "É"), "Shift gives capital accented letters");
  keyNamed(t, "É").click(); keyNamed(t, "é").click(); assert.equal(t.$("keyboard-draft").value, "Éé", "one-shot Shift ends after an accented capital");
  t.ui.control("symbols"); assert(keyNamed(t, "q"));
  t.ui.control("cancel");
});

test("keyboard: Up/Down go to the key above or below; Options is Done, R2 goes", () => {
  const t = shell();
  t.update("https://start.example/");
  t.ui.control("address");
  for (let i = 0; i < 4; ++i) t.ui.control("right");
  assert.equal(selected(t), "t");
  t.ui.control("down"); assert.equal(selected(t), "g");
  t.ui.control("down"); assert.equal(selected(t), "c", "the key below the middle of G, past the wide Shift key");
  t.ui.control("down"); assert.equal(selected(t), "Space", "the wide space bar is below the middle letters");
  t.ui.control("down"); assert.equal(selected(t), "5", "wraps to the top row");
  t.ui.control("left"); t.ui.control("left"); t.ui.control("left"); t.ui.control("left"); t.ui.control("left");
  assert.equal(selected(t), "Delete", "Left wraps around the row");
  t.ui.control("menu");
  assert(!t.ui.isEditing(), "Options is Done"); assert.deepEqual(t.calls.at(-1), ["navigate", "https://start.example/"]);
  t.ui.control("address"); t.typeDraft("wiki.example"); t.ui.control("forward");
  assert.deepEqual(t.calls.at(-1), ["navigate", "wiki.example"]);
});

test("keyboard: L2 and L3 reach the keyboard only while typing", () => {
  const context = vm.createContext({});
  vm.runInContext(read("browser-shell-model.js") + "\nthis.Model = OrbisFoxShellModel;", context);
  const {Controller, TypingButtons} = context.Model;
  const typing = new Controller();
  typing.update(0, 0, true);
  assert.deepEqual([...typing.update(TypingButtons.shift, 10, true)], ["shift"]);
  assert.deepEqual([...typing.update(TypingButtons.shift, 20, true)], [], "held Shift does not repeat");
  assert.deepEqual([...typing.update(TypingButtons.symbols, 30, true)], ["symbols"]);
  const browsing = new Controller();
  browsing.update(0, 0, false);
  assert.deepEqual([...browsing.update(TypingButtons.shift | TypingButtons.symbols, 10, false)], [], "native chrome keeps Back and Find");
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
  assert.match(rows[0].textContent, /Pause/, "a running download can be paused");
  rows[0].children.find(e => e.textContent === "Cancel").click(); assert.deepEqual(done, [["cancel", 2]]);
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

// ---- PS4Search 0.4.0 ----
const openSettings = t => { t.ui.control("menu"); t.document.querySelectorAll("[data-command]").find(e => e.dataset.command === "settings").click(); };
const home = t => { const model = {}; vm.runInContext(read("browser-shell-model.js"), vm.createContext(model)); return model.OrbisFoxShellModel.HOME; };

test("appearance: theme, accent and Home background are saved, applied and sent to the native toolbar", () => {
  const t = shell(); t.update(home(t));
  const root = t.document.documentElement || t.document.body;
  assert.equal(root.getAttribute("data-theme"), "navy"); assert.equal(root.getAttribute("data-accent"), "blue");
  assert.equal(t.$("home-screen").getAttribute("data-background"), "glow");
  openSettings(t);
  assert.equal(t.$("theme-navy").getAttribute("aria-pressed"), "true"); assert.equal(t.$("accent-blue").getAttribute("aria-pressed"), "true");
  t.$("theme-light").click(); t.$("accent-pink").click(); t.$("home-bg-dots").click();
  assert.equal(JSON.stringify(t.calls.filter(c => c[0] === "save").map(c => c[1])), JSON.stringify([{theme: "light"}, {accent: "pink"}, {homeBackground: "dots"}]));
  assert.equal(root.getAttribute("data-theme"), "light"); assert.equal(root.getAttribute("data-accent"), "pink");
  assert.equal(t.$("home-screen").getAttribute("data-background"), "dots");
  assert.equal(t.$("theme-light").getAttribute("aria-pressed"), "true"); assert.equal(t.$("theme-navy").getAttribute("aria-pressed"), "false");
  assert.equal(t.$("accent-pink").getAttribute("aria-pressed"), "true"); assert.equal(t.$("home-bg-dots").getAttribute("aria-pressed"), "true");
  t.ui.control("cancel");
  t.ui.renderTabs([{id: "content", title: "Page", location: "https://news.example/", busy: false, suspended: false, private: false, favicon: null}], "content");
  const scene = t.ui.nativeChromeScene();
  assert.match(scene, /^3\|0\|1\|/, "scene version 3"); assert.equal(scene.split("|")[8], "ff7ac3", "the accent colour for native hover marks");
  // Every theme and accent the model allows has a button and a stylesheet rule.
  const model = {}; vm.runInContext(read("browser-shell-model.js"), vm.createContext(model)); const css = read("browser.css");
  for (const theme of Object.keys(model.OrbisFoxShellModel.THEMES)) { assert(t.$("theme-" + theme), theme); if (theme !== "navy") assert(css.includes(":root[data-theme='" + theme + "']"), theme); }
  for (const [accent, hex] of Object.entries(model.OrbisFoxShellModel.ACCENTS)) {
    assert(t.$("accent-" + accent), accent); assert(css.includes("#accent-" + accent + "{--swatch:" + hex + "}"), accent + " swatch");
    if (accent !== "blue") assert(css.includes(":root[data-accent='" + accent + "']{--accent:" + hex + "}"), accent + " rule");
  }
  for (const background of Object.keys(model.OrbisFoxShellModel.HOME_BACKGROUNDS)) assert(t.$("home-bg-" + background), background);
  assert(!/animation|transition/.test(css.replace(/\/\*[^]*?\*\//g, "")), "no animations: chrome repaints are drawn in software");
});

test("home: clock, recently visited and the blocked total follow the settings", () => {
  const t = shell({blockerStatus: () => ({available: true, enabled: true, bundled: 250, downloaded: 87000, updated: Date.now() - 2 * 86400000, loading: false, session: 12, total: 3456})});
  t.update(home(t));
  assert(!t.$("home-clock").hidden); assert.match(t.$("home-clock").textContent, /\d/);
  assert(!t.$("home-recent").hidden); assert(t.$("home-private").hidden);
  assert(!t.$("home-stats").hidden); assert.equal(t.$("home-stats").textContent, "3,456 ad and tracker requests blocked so far");
  assert(!t.$("bookmarks-hint").hidden, "an empty bookmark list says how to add one");
  openSettings(t);
  assert.equal(t.$("blocker-status").textContent, "Block list: 87,250 advertising, tracking and malware sites (250 built in, 87,000 from the public list, updated 2 days ago). Blocked since PS4Search started: 12. In total: 3,456.");
  assert.equal(t.$("home-clock-toggle").getAttribute("aria-checked"), "true");
  assert.equal(t.$("tab-previews-toggle").textContent, "Page previews in All tabs: On"); t.$("tab-previews-toggle").click();
  assert.equal(t.settings.tabPreviews, false); assert.equal(t.$("tab-previews-toggle").textContent, "Page previews in All tabs: Off");
  t.$("home-clock-toggle").click(); t.$("home-recent-toggle").click();
  assert.equal(t.$("home-clock-toggle").textContent, "Clock on Home: Off"); assert.equal(t.$("home-recent-toggle").getAttribute("aria-checked"), "false");
  t.ui.control("cancel"); t.update(home(t));
  assert(t.$("home-clock").hidden); assert(t.$("home-recent").hidden);
  // A private tab says so on Home and in Site information.
  t.update(home(t), {}, {private: true}); assert(!t.$("home-private").hidden);
  t.update("https://news.example/", {}, {private: true}); t.$("site-identity").click(); assert(!t.$("site-private").hidden);
  t.ui.control("cancel"); t.update("https://news.example/"); t.$("site-identity").click(); assert(t.$("site-private").hidden);
});

test("blocker status: built-in list only, loading, off and unavailable", () => {
  const status = extra => { const t = shell({blockerStatus: () => ({available: true, enabled: true, bundled: 250, downloaded: 0, updated: 0, loading: false, session: 0, total: 0, ...extra})});
    t.update(home(t)); openSettings(t); return {text: t.$("blocker-status").textContent, t}; };
  assert.match(status({}).text, /^Block list: 250 advertising, tracking and malware sites built in\. The public list .* downloads once web browsing is ready\. Blocked since PS4Search started: 0\. In total: 0\.$/);
  assert.match(status({loading: true}).text, /the public list is loading/);
  assert.match(status({enabled: false}).text, /^Blocking is off\. Block list: 250 /);
  assert.equal(status({available: false}).text, "The ad and tracker blocker is not available in this build.");
  assert(status({}).t.$("home-stats").hidden, "nothing blocked yet: no line on Home");
});

test("all tabs: previews and private marks are shown; Triangle closes the selected tab", () => {
  let list = [
    {id: "content", title: "News", location: "https://news.example/", live: true, active: true, playing: false, private: false, thumbnail: "data:image/jpeg;base64,AAAA"},
    {id: "content-2", title: "Secret", location: "https://secret.example/", live: false, active: false, playing: false, private: true, thumbnail: ""},
    {id: "content-3", title: "Video", location: "https://video.example/", live: true, active: false, playing: true, private: false, thumbnail: ""}];
  const closed = [], captured = [];
  const t = shell({tabList: () => list, thumbnailRevision: () => 1, captureActiveThumbnail: () => { captured.push(1); return true; },
    closeTab: id => { closed.push(id); list = list.filter(tab => tab.id !== id); return true; }, selectTab: () => true,
    newPrivateTab: () => { closed.push("private-tab-opened"); return true; }});
  t.update("https://news.example/");
  assert(t.ui.nativeCommand("47:"), "All Tabs from the native Options menu"); assert(!t.$("tab-grid-panel").hidden); assert.equal(captured.length, 1, "the current page is captured when the grid opens");
  const cards = t.$("tab-grid").children; assert.equal(cards.length, 3);
  const picture = cards[0].descendants().find(e => e.className === "tab-thumb"); assert(picture); assert.equal(picture.getAttribute("src"), "data:image/jpeg;base64,AAAA");
  assert(cards[1].descendants().some(e => e.className === "tab-thumb-empty" && e.textContent === "secret.example"), "no preview: the site name");
  assert.equal(cards[1].descendants().find(e => e.className === "tab-card-state").textContent, "Private · Suspended");
  assert.equal(cards[2].descendants().find(e => e.className === "tab-card-state").textContent, "Playing");
  // Triangle with the second card selected closes that tab only.
  const second = cards[1].children[0]; t.ui.control("down");
  for (let i = 0; i < 12 && !second.dataset.focused; ++i) t.ui.control("right");
  assert(second.dataset.focused, "the second card can be selected with the D-pad");
  t.ui.control("reload"); assert.deepEqual(closed, ["content-2"]); assert.equal(t.$("tab-grid").children.length, 2);
  assert(!t.calls.some(c => c[0] === "reload"), "Triangle does not reload the page behind the grid");
  t.ui.control("cancel");
  // New private tab: from the pointer menu and from the native Options menu.
  t.ui.control("menu"); const item = t.document.querySelectorAll("[data-command]").find(e => e.dataset.command === "new-private-tab"); assert(item, "menu item exists"); item.click();
  assert(t.ui.nativeCommand("49:")); assert.deepEqual(closed.slice(1), ["private-tab-opened", "private-tab-opened"]);
  assert(t.ui.nativeCommand("48:")); assert.equal(t.$("library-title").textContent, "Downloads");
});

// ---- PS4Search 0.5.0 ----
test("0.5.0 settings: nine pages, each control saves its setting", () => {
  const t = shell();
  t.update("https://start.example/");
  t.ui.control("menu"); t.document.querySelectorAll("[data-command]").find(e => e.dataset.command === "settings").click();
  assert(!t.$("settings-general").hidden); assert(t.$("settings-tabs").hidden);
  for (const page of ["appearance", "home", "search", "tabs", "privacy", "downloads", "controls", "about", "general"]) {
    t.$("settings-" + page + "-tab").click();
    assert(!t.$("settings-" + page).hidden, page); assert.equal(t.$("settings-" + page + "-tab").getAttribute("aria-selected"), "true");
    assert.equal(["general", "appearance", "home", "search", "tabs", "privacy", "downloads", "controls", "about"].filter(p => !t.$("settings-" + p).hidden).length, 1);
  }
  const saves = (id, expected) => { t.$(id).click(); assert.equal(JSON.stringify(t.calls.at(-1)), JSON.stringify(["save", expected]), id); };
  saves("load-images", {loadImages: false}); saves("autoplay-block", {autoplay: "block"}); saves("scripts-toggle", {scripts: false});
  saves("cookies-isolate", {cookies: "isolate"}); saves("location-usb", {downloadLocation: "usb"}); saves("scale-130", {uiScale: 130});
  saves("idle-suspend", {idleSuspend: 60}); saves("clock-style", {clockStyle: "large"}); saves("clear-on-start", {clearOnStart: true});
  saves("search-suggestions", {searchSuggestions: false}); saves("theme-ocean", {theme: "ocean"}); saves("home-bg-night", {homeBackground: "night"});
  assert.equal(t.document.documentElement?.getAttribute?.("data-scale") ?? t.document.body.getAttribute("data-scale"), "130");
  assert.match(t.$("idle-suspend").textContent, /60 minutes/); assert.match(t.$("scripts-toggle").textContent, /Off/);
  assert(t.$("about-news").children.length >= 5);
});

test("0.5.0 settings: your own search address is asked for on the keyboard and checked", () => {
  const t = shell();
  t.update("https://start.example/");
  t.ui.control("menu"); t.document.querySelectorAll("[data-command]").find(e => e.dataset.command === "settings").click();
  t.$("engine-custom").click(); assert(t.ui.isEditing(), "asks for the address first"); assert(!t.$("settings-panel").hidden, "Settings stays open underneath");
  t.typeDraft("not an address"); t.ui.control("forward");
  assert(!t.ui.isEditing()); assert.match(t.$("settings-status").textContent, /Not saved/);
  t.$("engine-custom").click(); t.typeDraft("https://find.example/?q=%s"); t.ui.control("forward");
  assert.equal(JSON.stringify(t.calls.at(-1)), JSON.stringify(["save", {customSearch: "https://find.example/?q=%s", searchEngine: "custom"}]));
  t.$("reset-settings").click(); assert.match(t.$("reset-settings").textContent, /Press again/);
});

test("0.5.0 suggestions: two rows of four; open tabs switch, searches search", () => {
  const done = [];
  const items = [{url: "https://a.example/", title: "A", kind: "tab", id: "tab-7"}, {url: "https://b.example/", title: "B", kind: "history"}, {url: "https://c.example/", title: "C", kind: "history"},
    {url: "https://d.example/", title: "D", kind: "bookmark"}, {kind: "search", query: "cats videos", title: "cats videos", url: ""}, {kind: "search", query: "cats food", title: "cats food", url: ""}];
  let revision = 0, list = items.slice(0, 4);
  const t = shell({suggestions: text => text ? list : [], suggestionsRevision: () => revision, selectTab: id => { done.push(id); return true; }});
  t.update("https://start.example/");
  t.ui.control("address"); t.typeDraft("ca");
  const box = t.$("keyboard-suggestions"); assert.equal(box.children.length, 4);
  list = items; ++revision; t.update("https://start.example/"); assert.equal(box.children.length, 6, "online suggestions appear when they arrive");
  assert.match(box.children[0].textContent, /Switch to this tab/); assert.match(box.children[4].textContent, /cats videosSearch/);
  t.ui.control("up"); t.ui.control("up");
  assert.equal(box.children[4].dataset.focused, "true", "Up from the keys reaches the row nearest them");
  t.ui.control("up"); assert.equal(box.children[0].dataset.focused, "true");
  t.ui.control("down"); t.ui.control("right"); t.ui.control("cross");
  assert.deepEqual(t.calls.at(-1), ["navigate", "?cats food"]); assert(!t.ui.isEditing());
  t.ui.control("address"); t.typeDraft("a"); t.ui.control("up"); t.ui.control("up"); t.ui.control("up"); t.ui.control("cross");
  assert.deepEqual(done, ["tab-7"]); assert(!t.ui.isEditing());
});

test("0.5.0 page tools: reader view, QR code and the native menu command", () => {
  const done = [];
  const t = shell({pageTools: () => ({web: true, url: "https://news.example/a", title: "Story", site: "news.example", id: "content", pinned: false, muted: false, agent: "default",
      scripts: true, scriptsEverywhere: true, scriptSwitch: true, reader: true, qr: true, translateTo: "es", picture: {width: 800, height: 600}}),
    readerView: () => ({title: "Story", byline: "By Mira", site: "News", minutes: 3, words: 600, blocks: [{type: "heading", level: 2, text: "Part one"}, {type: "paragraph", text: "Hello <b>world</b>"}, {type: "list", text: "Item"}]}),
    pageQR: () => ({size: 37, d: "M4 4h1v1h-1z", text: "https://news.example/a"}),
    pinTab: id => { done.push(["pin", id]); return true; }, downloadPicture: home => { done.push(["picture", home]); return true; }, translatePage: () => { done.push(["translate"]); return true; }});
  t.update("https://news.example/a");
  assert(t.ui.nativeCommand("50:")); assert(!t.$("tools-panel").hidden);
  assert.match(t.$("tool-translate").textContent, /Spanish/); assert(!t.$("tool-picture").hidden); assert.match(t.$("tool-picture-info").textContent, /800 × 600/);
  assert.match(t.$("tool-scripts").textContent, /news\.example: On/);
  t.$("tool-pin").click(); assert.deepEqual(done.at(-1), ["pin", "content"]);
  t.$("tool-reader").click(); assert(t.$("tools-panel").hidden); assert(!t.$("reader-panel").hidden);
  assert.equal(t.$("reader-title").textContent, "Story"); assert.equal(t.$("reader-body").children.length, 3);
  assert.equal(t.$("reader-body").children[1].textContent, "Hello <b>world</b>", "page text is shown as text");
  t.$("reader-larger").click(); assert.equal(t.$("reader-panel").getAttribute("data-size"), "3");
  t.ui.control("cancel"); assert(t.$("reader-panel").hidden);
  t.ui.nativeCommand("50:"); t.$("tool-qr").click(); assert(!t.$("share-panel").hidden);
  assert.equal(t.$("qr-image").getAttribute("viewBox"), "0 0 37 37"); assert.equal(t.$("qr-path").getAttribute("d"), "M4 4h1v1h-1z");
  t.ui.control("cancel"); t.ui.nativeCommand("50:"); t.$("tool-picture-home").click(); assert.deepEqual(done.at(-1), ["picture", true]);
});

test("0.5.0 all tabs: Square opens tab tools, the filter narrows the grid, Circle returns to the grid", () => {
  let tabs = [{id: "content", title: "News", location: "https://news.example/", live: true, active: true, pinned: true},
    {id: "tab-2", title: "Video", location: "https://video.example/", live: true, active: false}, {id: "tab-3", title: "Shop", location: "https://shop.example/", live: false, active: false}];
  const done = [];
  const t = shell({tabList: () => tabs, liveTabs: () => ({live: 2, limit: 3}), closeTab: id => { done.push(["close", id]); tabs = tabs.filter(tab => tab.id !== id); return true; },
    muteTab: id => { done.push(["mute", id]); return true; }, unloadTab: id => { done.push(["unload", id]); return true; }, closeOtherTabs: id => { done.push(["others", id]); return true; }});
  t.update("https://news.example/");
  assert(t.ui.nativeCommand("47:")); const grid = t.$("tab-grid"); assert.equal(grid.children.length, 3);
  assert.match(grid.children[0].textContent, /Pinned/);
  t.ui.control("right"); t.ui.control("address");
  assert(!t.$("tab-tools-panel").hidden, "Square opened the tools"); assert(!t.ui.isEditing());
  const title = t.$("tab-tools-title").textContent; assert(["News", "Video", "Shop"].includes(title));
  t.$("tab-tool-mute").click(); assert.equal(done.at(-1)[0], "mute");
  t.ui.control("cancel"); assert(t.$("tab-tools-panel").hidden); assert(!t.$("tab-grid-panel").hidden, "Circle goes back to All tabs");
  t.$("tab-grid-filter").click(); assert(t.ui.isEditing()); t.typeDraft("shop"); t.ui.control("forward");
  assert.equal(grid.children.length, 1); assert.match(t.$("tab-grid-status").textContent, /1 with “shop”/); assert(!t.$("tab-grid-panel").hidden);
});

test("0.5.0 downloads: pause, continue, open and use as Home background; the list can be filtered and cleared", () => {
  let items = [{id: 3, name: "movie.mp4", path: "/data/PS4Search/Downloads/movie.mp4", size: 100, received: 40, state: "paused", error: "", interrupted: true},
    {id: 2, name: "photo.jpg", path: "/mnt/usb0/PS4Search/photo.jpg", size: 2048, received: 2048, state: "done", error: "", kind: "image"},
    {id: 1, name: "wait.zip", path: "/data/PS4Search/Downloads/wait.zip", size: 0, received: 0, state: "queued", error: ""}];
  const done = [];
  const t = shell({downloads: () => items, downloadsRevision: () => done.length, downloadsAvailable: () => true, downloadSpace: () => ({dir: "/data/PS4Search/Downloads", free: 5 * 1073741824}),
    resumeDownload: id => { done.push(["resume", id]); return true; }, pauseDownload: id => { done.push(["pause", id]); return true; }, openDownload: id => { done.push(["open", id]); return true; },
    useDownloadAsWallpaper: id => { done.push(["home", id]); return true; }, clearDownloads: () => { done.push(["clear"]); items = items.filter(i => i.state !== "done"); return 1; }});
  t.update("https://files.example/");
  assert(t.ui.nativeCommand("48:")); const rows = t.$("library-list").children;
  assert.match(t.$("library-status").textContent, /Free space.*5\.00 GB/);
  assert.match(rows[0].textContent, /Stopped when PS4Search closed · 40%/); rows[0].children.find(e => e.textContent === "Continue").click(); assert.deepEqual(done.at(-1), ["resume", 3]);
  assert.match(t.$("library-list").children[2].textContent, /Waiting/); t.$("library-list").children[2].children.find(e => e.textContent === "Pause").click(); assert.deepEqual(done.at(-1), ["pause", 1]);
  t.$("library-list").children[1].children.find(e => e.textContent === "Use on Home").click(); assert.deepEqual(done.at(-1), ["home", 2]);
  t.ui.nativeCommand("48:"); t.$("library-list").children[1].children.find(e => e.textContent === "View").click(); assert.deepEqual(done.at(-1), ["open", 2]);
  t.ui.nativeCommand("48:"); t.$("library-filter").click(); t.typeDraft("photo"); t.ui.control("forward"); assert.equal(t.$("library-list").children.length, 1);
  assert(!t.$("clear-downloads").hidden); t.$("clear-downloads").click(); assert.deepEqual(done.at(-1), ["clear"]);
});

test("0.5.0 a failed page shows a card with Try again; Home shows the title, big clock, shortcuts and what is new", () => {
  let card = "update";
  const t = shell({startCard: () => card, dismissStartCard: () => { card = ""; return true; }, version: () => "0.5.0",
    settings: () => ({searchEngine: "google", cursorSpeed: 1, homeTitle: "Den", clockStyle: "large", clockFormat: "12", utcOffset: 60, homeShortcuts: true})});
  t.update("https://down.example/page", {}, {failed: true, error: "The connection has timed out", message: "The connection has timed out"});
  assert(!t.$("error-card").hidden); assert.equal(t.$("error-text").textContent, "The connection has timed out"); assert.equal(t.$("error-address").textContent, "https://down.example/page");
  t.$("error-retry").click(); assert.deepEqual(t.calls.at(-1), ["navigate", "https://down.example/page"]);
  t.$("error-dismiss").click(); t.update("https://down.example/page", {}, {failed: true, message: "x"}); assert(t.$("error-card").hidden, "stays hidden once dismissed");
  t.update("https://ok.example/"); assert(t.$("error-card").hidden);
  const home = "file:///app0/assets/home.html";
  const model = {}; vm.runInContext(read("browser-shell-model.js"), vm.createContext(model));
  t.update(model.OrbisFoxShellModel.HOME);
  assert.equal(t.$("home-title").textContent, "Den"); assert(!t.$("home-big-clock").hidden); assert(t.$("home-clock").hidden);
  assert.match(t.$("home-big-time").textContent, /^\d{1,2}:\d\d\s?(AM|PM)$/i); assert(!t.$("home-shortcuts").hidden);
  assert(!t.$("start-card").hidden); assert.match(t.$("start-card-title").textContent, /updated to 0\.5\.0/);
  t.$("start-card-dismiss").click(); assert(t.$("start-card").hidden);
});

console.log(passed + " PS4Search chrome UI tests passed");
