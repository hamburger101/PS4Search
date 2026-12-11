// SPDX-License-Identifier: MIT
// Host-side tests for the PS4Search reader view extractor (no console required).
"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
const Reader = require(path.join(__dirname, "..", "engine", "gecko", "orbisfox", "fixtures", "ps4search-reader.js"));
let passed = 0;
const tests = [], test = (name, body) => tests.push([name, body]);

// ---- A test-only DOM --------------------------------------------------------
// Node has no DOM, so this is the small part of one that the reader uses:
// nodeType, localName, childNodes, parentElement, textContent, getAttribute,
// hasAttribute and querySelector(All) on nodes; title, body and
// querySelector(All) on the document. Selectors: tag, #id, .class, [attr],
// [attr="value"], compounds of those, comma lists and the descendant
// combinator. Any other selector throws and is recorded in `rejected`, because
// the reader itself swallows the error.
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const RAW_TEXT = new Set(["script", "style"]);
const ENTITIES = {amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: String.fromCharCode(160)};
const decode = text => text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code) => {
  if (code[0] === "#") return String.fromCodePoint(/^#x/i.test(code) ? parseInt(code.slice(2), 16) : Number(code.slice(1)));
  return Object.hasOwn(ENTITIES, code.toLowerCase()) ? ENTITIES[code.toLowerCase()] : whole;
});

let touched = null;       // while a Set: every node whose public API is used is added to it
const rejected = [];      // selectors outside the supported grammar

class TestNode {
  constructor(type, name, value = "") {
    this._type = type; this._name = name; this._value = value;
    this._kids = []; this._parent = null; this._attrs = new Map(); this._broken = false;
  }
  _use() {
    if (this._broken) throw new Error("can't access dead object");
    if (touched) touched.add(this);
  }
  _text() { return this._type === 3 ? this._value : this._type === 1 ? this._kids.map(kid => kid._text()).join("") : ""; }
  get nodeType() { this._use(); return this._type; }
  get localName() { this._use(); return this._type === 1 ? this._name : undefined; }
  get childNodes() { this._use(); return this._kids; }
  get parentElement() { this._use(); return this._parent && this._parent._type === 1 ? this._parent : null; }
  get textContent() { this._use(); return this._type === 1 ? this._text() : this._value; }
  getAttribute(name) { this._use(); return this._attrs.has(name) ? this._attrs.get(name) : null; }
  hasAttribute(name) { this._use(); return this._attrs.has(name); }
  querySelector(selector) { this._use(); return select(this, selector, true)[0] || null; }
  querySelectorAll(selector) { this._use(); return select(this, selector, false); }
}

const selectors = new Map();
function parseSelector(text) {
  if (selectors.has(text)) return selectors.get(text);
  const token = /\s*,\s*|\s+|([a-z][a-z0-9-]*)|#([\w-]+)|\.([\w-]+)|\[([\w:-]+)(?:="([^"]*)")?\]/iy;
  const fresh = () => ({tag: "", id: "", classes: [], attrs: [], empty: true});
  const fail = () => { rejected.push(text); throw new SyntaxError("selector not supported by the test DOM: " + text); };
  let compound = fresh(), chain = [compound];
  const list = [chain], source = text.trim();
  for (let at = 0; at < source.length;) {
    token.lastIndex = at;
    const found = token.exec(source);
    if (!found) fail();
    at = token.lastIndex;
    if (found[1]) compound.tag = found[1].toLowerCase();
    else if (found[2]) compound.id = found[2];
    else if (found[3]) compound.classes.push(found[3]);
    else if (found[4]) compound.attrs.push([found[4], found[5] === undefined ? null : found[5]]);
    else if (compound.empty) fail();
    else if (found[0].includes(",")) list.push(chain = [compound = fresh()]);
    else chain.push(compound = fresh());
    if (found[1] || found[2] || found[3] || found[4]) compound.empty = false;
  }
  if (compound.empty) fail();
  selectors.set(text, list);
  return list;
}
function matchesCompound(el, compound) {
  if (compound.tag && el._name !== compound.tag) return false;
  if (compound.id && el._attrs.get("id") !== compound.id) return false;
  const classes = compound.classes.length ? (el._attrs.get("class") || "").split(/\s+/) : [];
  return compound.classes.every(name => classes.includes(name)) &&
    compound.attrs.every(([name, value]) => el._attrs.has(name) && (value === null || el._attrs.get(name) === value));
}
function matchesChain(el, chain) {
  let need = chain.length - 1;
  if (!matchesCompound(el, chain[need--])) return false;
  for (let up = el._parent; need >= 0 && up; up = up._parent) if (up._type === 1 && matchesCompound(up, chain[need])) need--;
  return need < 0;
}
// Descendants of `scope` that match, in document order. An explicit stack: test pages can be very deep.
function select(scope, selector, firstOnly) {
  const list = parseSelector(selector), found = [], pending = scope._kids.slice().reverse();
  while (pending.length) {
    const node = pending.pop();
    if (node._type !== 1) continue;
    if (list.some(chain => matchesChain(node, chain))) { found.push(node); if (firstOnly) break; }
    for (let i = node._kids.length - 1; i >= 0; i--) pending.push(node._kids[i]);
  }
  return found;
}

// Tags, attributes, text, void elements, comments and raw-text script/style.
// End tags must be written out (no implied </p> or </li>).
function parseHTML(html) {
  const root = new TestNode(9, "#document"), open = [root], lower = html.toLowerCase();
  const append = node => {
    node._parent = open[open.length - 1];
    node._parent._kids.push(node);
    return node;
  };
  const tagAt = /<(\/?)([a-z][a-z0-9-]*)((?:\s+[^\s"'<>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>]+))?)*)\s*(\/?)>/iy;
  const attribute = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/g;
  for (let at = 0; at < html.length;) {
    if (html.startsWith("<!--", at)) {
      const end = html.indexOf("-->", at + 4), stop = end < 0 ? html.length : end;
      append(new TestNode(8, "#comment", html.slice(at + 4, stop)));
      at = stop + 3;
      continue;
    }
    if (html.startsWith("<!", at)) {                 // doctype
      const end = html.indexOf(">", at);
      at = end < 0 ? html.length : end + 1;
      continue;
    }
    tagAt.lastIndex = at;
    const tag = html[at] === "<" ? tagAt.exec(html) : null;
    if (!tag) {
      const next = html.indexOf("<", at + 1), end = next < 0 ? html.length : next;
      append(new TestNode(3, "#text", decode(html.slice(at, end))));
      at = end;
      continue;
    }
    at = tagAt.lastIndex;
    const name = tag[2].toLowerCase();
    if (tag[1]) {                                    // end tag: close up to the matching element
      for (let i = open.length - 1; i > 0; i--) if (open[i]._name === name) { open.length = i; break; }
      continue;
    }
    const el = append(new TestNode(1, name));
    for (const [, key, double, single, bare] of tag[3].matchAll(attribute)) {
      el._attrs.set(key.toLowerCase(), decode(double ?? single ?? bare ?? ""));
    }
    if (VOID.has(name) || tag[4]) continue;
    open.push(el);
    if (RAW_TEXT.has(name)) {                        // everything up to the end tag is text
      const close = lower.indexOf("</" + name, at), end = close < 0 ? html.length : close;
      if (end > at) append(new TestNode(3, "#text", html.slice(at, end)));
      at = end;
    }
  }
  return root;
}
function parse(html) {
  const root = parseHTML(html);
  return {
    _root: root,
    get title() { const el = select(root, "title", true)[0]; return el ? el._text().replace(/\s+/g, " ").trim() : ""; },
    get body() { return select(root, "body", true)[0] || null; },
    querySelector: selector => select(root, selector, true)[0] || null,
    querySelectorAll: selector => select(root, selector, false),
  };
}

// ---- Helpers ----------------------------------------------------------------
const page = (body, head = "") => parse("<!DOCTYPE html><html><head>" + head + "</head><body>" + body + "</body></html>");
// A distinct sentence of prose, long enough to count as a paragraph (97 characters or more, two commas).
const sentence = n => "Sentence " + n + " tells how the foxes crossed the harbour, slept under pier seven, and stayed all winter.";
const paragraphs = (count, from = 1) => Array.from({length: count}, (_, i) => "<p>" + sentence(from + i) + "</p>").join("");
const texts = result => result.blocks.map(block => block.text);
const shape = result => result.blocks.map(block => [block.type, block.level, block.text]);
const total = result => texts(result).reduce((sum, text) => sum + text.length, 0);
const countNodes = doc => {
  let count = 0;
  for (const pending = [doc._root]; pending.length;) { const node = pending.pop(); count++; pending.push(...node._kids); }
  return count;
};
const snapshot = node => node._type + ":" + node._name + JSON.stringify([...node._attrs]) + JSON.stringify(node._value) +
  "[" + node._kids.map(snapshot).join(",") + "]";
const TYPES = ["heading", "paragraph", "list", "quote", "code", "image"];

const NEWS = [
  "<!DOCTYPE html>",
  '<html lang="en">',
  "<head>",
  '  <meta charset="utf-8">',
  "  <title>Foxes return to the old harbour | Harbour Herald</title>",
  "  <style>.story { color: red; } /* STYLE-TEXT */</style>",
  '  <script>var tracker = "SCRIPT-TEXT <p>not markup</p>";</script>',
  "</head>",
  '<body class="has-sidebar">',
  '  <header class="site-header"><h1>Harbour Herald</h1><p>SITE-HEADER The independent voice of the waterfront since 1987, every day.</p></header>',
  '  <nav><ul><li><a href="/">NAV-HOME</a></li><li><a href="/world">NAV-WORLD</a></li></ul></nav>',
  "  <main>",
  '    <article class="story">',
  "      <header>",
  "        <h1>Foxes return to the old harbour</h1>",
  '        <p class="byline">By <a rel="author" href="/staff/mira">Mira Castellan</a></p>',
  "      </header>",
  "      <p>For the first time in thirty years, a family of red foxes has settled among the warehouses,",
  '        <a href="https://example.org/foxes">according to the harbour trust</a>, which counted five cubs this spring.</p>',
  "      <p>Dock workers first noticed the animals in March,<br>when tracks appeared in the frost near the grain silo.</p>",
  "      <h2>What the trust found</h2>",
  "      <ul>",
  "        <li>Five cubs and two adults</li>",
  "        <li>A den under pier seven",
  "          <ul><li>Dug into the old coal chute</li></ul>",
  "        </li>",
  "      </ul>",
  "      <blockquote><p>They walked in as if they had never left, and frankly nobody here wanted to argue.</p></blockquote>",
  "      <pre>cubs = 5\nadults = 2\n  total = cubs + adults\n</pre>",
  "      <figure>",
  '        <img src="fox.jpg" alt="A fox cub on a coil of rope">',
  "        <figcaption>One of the cubs at pier seven. Photograph: Harbour Trust</figcaption>",
  "      </figure>",
  "      <aside>ASIDE-TEXT Sign up for the harbour newsletter and never miss a story about the waterfront.</aside>",
  "      <p>The trust says the den will be left alone, and the pier stays closed to lorries until autumn.</p>",
  "      <footer>ARTICLE-FOOTER Filed under wildlife, harbour and local news by the city desk.</footer>",
  "    </article>",
  '    <section id="comments">',
  "      <h2>COMMENT-HEADING</h2>",
  "      <p>COMMENT-TEXT I saw them too, right behind the fish market, at about six in the morning last week.</p>",
  "      <p>COMMENT-TEXT Lovely news, although the gulls will not be pleased, and neither will the night watchman.</p>",
  "    </section>",
  "  </main>",
  '  <aside class="sidebar"><p>SIDEBAR-TEXT Most read: the ferry timetable changes that everybody is talking about today.</p></aside>',
  "  <footer><p>FOOTER-TEXT Copyright Harbour Herald, all rights reserved, registered at the harbour office.</p></footer>",
  "</body>",
  "</html>",
].join("\n");

// ---- Tests ------------------------------------------------------------------
test("the module exports extract and its limits, and survives a missing document", () => {
  assert.deepEqual(Object.keys(Reader), ["extract", "MAX_BLOCKS", "MAX_CHARS"]);
  assert.equal(Reader.MAX_BLOCKS, 400);
  assert.equal(Reader.MAX_CHARS, 200000);
  assert.equal(globalThis.PS4SearchReader, Reader);
  for (const nothing of [undefined, null, 7, "page", {}, {body: null}, {body: {}}]) assert.equal(Reader.extract(nothing), null);
  assert.equal(Reader.extract(page(paragraphs(4)), null).blocks.length, 4, "null options mean the defaults");
});

test("a news page yields its article as ordered blocks, without navigation, asides, comments or footers", () => {
  const result = Reader.extract(parse(NEWS));
  assert.equal(result.title, "Foxes return to the old harbour");
  assert.equal(result.byline, "Mira Castellan");
  assert.equal(result.site, "");
  assert.deepEqual(shape(result), [
    // The <h1> equals the title and is not repeated. A <header> inside the article is content.
    ["paragraph", 0, "By Mira Castellan"],
    ["paragraph", 0, "For the first time in thirty years, a family of red foxes has settled among the warehouses, " +
      "according to the harbour trust, which counted five cubs this spring."],
    ["paragraph", 0, "Dock workers first noticed the animals in March, when tracks appeared in the frost near the grain silo."],
    ["heading", 2, "What the trust found"],
    ["list", 1, "Five cubs and two adults"],
    ["list", 1, "A den under pier seven"],
    ["list", 2, "Dug into the old coal chute"],
    ["quote", 0, "They walked in as if they had never left, and frankly nobody here wanted to argue."],
    ["code", 0, "cubs = 5\nadults = 2\n  total = cubs + adults"],
    ["image", 0, "A fox cub on a coil of rope"],
    ["image", 0, "One of the cubs at pier seven. Photograph: Harbour Trust"],
    ["paragraph", 0, "The trust says the den will be left alone, and the pier stays closed to lorries until autumn."],
  ]);
  const json = JSON.stringify(result);
  for (const outside of ["NAV-", "SITE-HEADER", "Harbour Herald", "ASIDE-TEXT", "ARTICLE-FOOTER", "COMMENT-", "SIDEBAR-TEXT",
    "FOOTER-TEXT", "SCRIPT-TEXT", "STYLE-TEXT", "example.org", "http", "<"]) {
    assert(!json.includes(outside), outside + " must not be in the article");
  }
});

test("og:title, og:site_name and the author meta tag are preferred", () => {
  const head = '<title>Ignored | Site</title><meta property="og:title" content="  Foxes are back,\n   says the trust ">' +
    '<meta property="og:site_name" content="Harbour Herald"><meta name="author" content="Mira Castellan">';
  const result = Reader.extract(page('<article><h1>A different headline on the page</h1><p class="byline">By someone else</p>' +
    paragraphs(4) + "</article>", head));
  assert.equal(result.title, "Foxes are back, says the trust");
  assert.equal(result.site, "Harbour Herald");
  assert.equal(result.byline, "Mira Castellan");
  assert.deepEqual(shape(result)[0], ["heading", 1, "A different headline on the page"], "a heading that is not the title stays");

  const repeated = Reader.extract(page("<article><h1>Foxes Are Back</h1>" + paragraphs(4) + "</article>",
    '<meta property="og:title" content="Foxes are back">'));
  assert.equal(repeated.title, "Foxes are back");
  assert.deepEqual(texts(repeated), [1, 2, 3, 4].map(sentence), "a leading heading equal to the title is dropped");
});

test("the page title loses a trailing site name, and gives way to the article's own h1", () => {
  const titled = title => Reader.extract(page("<article>" + paragraphs(4) + "</article>", "<title>" + title + "</title>")).title;
  assert.equal(titled("A long headline about the harbour foxes | Harbour Herald"), "A long headline about the harbour foxes");
  assert.equal(titled("Why the harbour foxes came back - Harbour Herald"), "Why the harbour foxes came back");
  assert.equal(titled("Harbour foxes return for winter – Herald"), "Harbour foxes return for winter");
  assert.equal(titled("Foxes - a harbour story, told twice | The Herald"), "Foxes - a harbour story, told twice", "only the last part goes");
  assert.equal(titled("Foxes | Harbour Herald"), "Foxes | Harbour Herald", "fewer than 15 characters would be left");
  assert.equal(titled("Well-known half-truths about foxes"), "Well-known half-truths about foxes", "a hyphen is not a separator");
  assert.equal(titled("  Spaced \n  title   without a site name  "), "Spaced title without a site name");
  assert.equal(titled(""), "");
  const long = titled("word ".repeat(100));
  assert(long.length <= 300 && long.endsWith("…"), "at most 300 characters");

  const own = Reader.extract(page("<article><h1> The article's \n own headline </h1>" + paragraphs(4) + "</article>",
    "<title>Something else entirely | Site</title>"));
  assert.equal(own.title, "The article's own headline");
  assert.equal(own.blocks[0].type, "paragraph");
});

test("the byline comes from rel=author, itemprop=author, .byline or .author, in that order", () => {
  const byline = (body, head = "") => Reader.extract(page("<article>" + body + paragraphs(4) + "</article>", head)).byline;
  assert.equal(byline('<span class="author">Class Author</span><div class="byline">By  Line\n Writer</div>' +
    '<span itemprop="author">Item Prop</span><a rel="author" href="/x">Rel Author</a>'), "Rel Author");
  assert.equal(byline('<a rel="author" href="/x">Linked Writer</a>', '<link rel="author" href="/humans.txt">'), "Linked Writer",
    "an empty <link rel=author> is passed over");
  assert.equal(byline('<span class="author">Class Author</span><span itemprop="author">Item Prop</span>'), "Item Prop");
  assert.equal(byline('<meta itemprop="author" content="Meta Item">'), "Meta Item");
  assert.equal(byline('<span class="author">Class Author</span><div class="byline">By  Line\n Writer</div>'), "By Line Writer");
  assert.equal(byline('<span class="author">Class <b>Author</b></span>'), "Class Author");
  assert.equal(byline(""), "");
  const long = byline('<div class="author">' + "name ".repeat(200) + "</div>");
  assert(long.length <= 120 && long.startsWith("name name"), "at most 120 characters");
  assert.equal(Reader.extract(parse('<html><head></head><body class="author"><article>' + paragraphs(4) +
    "</article></body></html>")).byline, "", "an author archive's <body class=author> is not a byline");
});

test("hidden, aria-hidden and display:none content is skipped", () => {
  const result = Reader.extract(page("<article>" + paragraphs(3) +
    "<p hidden>HIDDEN-ATTR " + sentence(10) + "</p>" +
    '<div aria-hidden="true"><p>ARIA-HIDDEN ' + sentence(11) + "</p></div>" +
    '<p style="display:none">DISPLAY-NONE ' + sentence(12) + "</p>" +
    '<p style="color: red; DISPLAY : NONE !important">DISPLAY-SPACED ' + sentence(13) + "</p>" +
    '<div style="margin:0;visibility: hidden"><p>VISIBILITY-HIDDEN ' + sentence(14) + "</p></div>" +
    '<p>KEPT-INLINE starts here, <span style="display:none">INLINE-HIDDEN</span><b hidden>INLINE-ATTR</b> and ends after the hidden span.</p>' +
    '<p style="backface-visibility: hidden; display: block">KEPT-BACKFACE ' + sentence(15) + "</p>" +
    '<p aria-hidden="false">KEPT-ARIA-FALSE ' + sentence(16) + "</p>" +
    '<figure><img hidden alt="HIDDEN-IMAGE"><figcaption style="display:none">HIDDEN-CAPTION</figcaption></figure>' +
    "</article>"));
  const json = JSON.stringify(result);
  for (const hidden of ["HIDDEN-ATTR", "ARIA-HIDDEN", "DISPLAY-NONE", "DISPLAY-SPACED", "VISIBILITY-HIDDEN", "INLINE-HIDDEN",
    "INLINE-ATTR", "HIDDEN-IMAGE", "HIDDEN-CAPTION"]) assert(!json.includes(hidden), hidden);
  for (const kept of ["KEPT-BACKFACE", "KEPT-ARIA-FALSE"]) assert(json.includes(kept), kept);
  assert(texts(result).includes("KEPT-INLINE starts here, and ends after the hidden span."));

  const whole = Reader.extract(page('<article hidden class="post">' + paragraphs(4, 50) + "</article><div>" + paragraphs(4) + "</div>"));
  assert.deepEqual(texts(whole), [1, 2, 3, 4].map(sentence), "a hidden article is not the article");
});

test("script, style, template and comment text never appears", () => {
  const result = Reader.extract(page("<article>" +
    "<script>var a = 'SCRIPT-IN-ARTICLE, with commas, and a long enough text to look like a paragraph';</script>" +
    "<style>p::after { content: 'STYLE-IN-ARTICLE'; }</style>" +
    "<p>First <script>document.write('SCRIPT-IN-PARAGRAPH')</script>half, <!-- COMMENT-NODE -->second half of a sentence long enough.</p>" +
    "<noscript><p>NOSCRIPT-TEXT " + sentence(20) + "</p></noscript>" +
    "<template><p>TEMPLATE-TEXT " + sentence(21) + "</p></template>" +
    "<form><p>FORM-TEXT " + sentence(22) + '</p><input value="INPUT-VALUE"><button>BUTTON-TEXT</button>' +
    "<select><option>OPTION-TEXT</option></select><textarea>TEXTAREA-TEXT</textarea></form>" +
    "<svg><text>SVG-TEXT</text></svg><canvas>CANVAS-TEXT</canvas><video>VIDEO-TEXT</video><audio>AUDIO-TEXT</audio>" +
    "<iframe>IFRAME-TEXT</iframe>" + paragraphs(3) + "</article>", "<script>HEAD-SCRIPT</script><style>HEAD-STYLE</style>"));
  assert.deepEqual(texts(result), ["First half, second half of a sentence long enough.", ...[1, 2, 3].map(sentence)]);
  const json = JSON.stringify(result);
  for (const never of ["SCRIPT", "STYLE", "COMMENT-NODE", "NOSCRIPT", "TEMPLATE", "FORM-TEXT", "INPUT", "BUTTON", "OPTION",
    "TEXTAREA", "SVG", "CANVAS", "VIDEO", "AUDIO", "IFRAME"]) assert(!json.includes(never), never);
});

test("a page without an article returns null", () => {
  assert.equal(Reader.extract(page("")), null);
  assert.equal(Reader.extract(page('<nav><a href="/">Home</a><a href="/news">News</a></nav>' +
    '<div id="content"><h1>Search</h1><form><input name="q"><button>Go</button></form>' +
    '<ul><li><a href="/a">A link</a></li><li><a href="/b">Another link</a></li></ul>' +
    "<p>Welcome.</p><p>Pick a section above.</p><div>Too short to be a paragraph</div></div>" +
    "<footer>" + paragraphs(3) + "</footer>")), null, "the only prose is in the footer");
  assert.equal(Reader.extract(page("<article>" + paragraphs(2) + "</article>")), null, "two paragraphs are under 250 characters");
  const links = Array.from({length: 20}, (_, i) => '<li><a href="/' + i + '">Link ' + i + " in a long list of links, which is not prose</a></li>");
  assert.equal(Reader.extract(page("<ul>" + links.join("") + "</ul>")), null, "list items are not paragraphs");
  assert.equal(Reader.extract(parse("<html><head><title>No body</title></head></html>")), null);
});

test("without an article element the body is read, minus the site's header and footer", () => {
  const plain = Reader.extract(page(
    "<header><h1>Site name</h1><p>HEADER-TEXT " + sentence(30) + "</p></header>" +
    "<div><h2>Plain pages still read well</h2>" + paragraphs(3) +
    '<div>This text sits directly in a div, <a href="/x">with a link</a> and no paragraph element around it.</div>' +
    "<div>Too short</div><span>LOOSE-SPAN</span></div>" +
    "<footer><p>FOOTER-TEXT " + sentence(31) + "</p></footer>", "<title>Plain page</title>"));
  assert.equal(plain.title, "Plain page", "the site's h1 in the header is not the title");
  assert.deepEqual(shape(plain), [
    ["heading", 2, "Plain pages still read well"],
    ...[1, 2, 3].map(n => ["paragraph", 0, sentence(n)]),
    ["paragraph", 0, "This text sits directly in a div, with a link and no paragraph element around it."],
  ]);

  // Paragraphs under 40 characters score nothing, so this article is not chosen; its header is still content.
  const short = Array.from({length: 12}, (_, i) => "<p>Short paragraph number " + (i + 1) + ".</p>").join("");
  const brief = Reader.extract(page("<header><h1>Site name</h1></header><article><header><h1>Kept headline</h1></header>" +
    short + "</article>"));
  assert.equal(brief.title, "Kept headline");
  assert.equal(brief.blocks.length, 12);
  assert(!JSON.stringify(brief).includes("Site name"));
});

test("the candidate with the most paragraph text wins, and comment-like names are penalised", () => {
  const penalised = Reader.extract(page('<div class="post-content">' + paragraphs(3) + "</div>" +
    '<div class="comment-content">' + paragraphs(8, 100) + "</div>"));
  assert.deepEqual(texts(penalised), [1, 2, 3].map(sentence), "eight comment paragraphs count as two");

  const larger = Reader.extract(page('<div class="entry">' + paragraphs(3) + '</div><div id="story_body">' + paragraphs(6, 100) + "</div>"));
  assert.deepEqual(texts(larger), [100, 101, 102, 103, 104, 105].map(sentence));

  const unnamed = Reader.extract(page('<div class="postcard">' + paragraphs(6, 100) + '</div><div class="x main">' + paragraphs(3) + "</div>"));
  assert.deepEqual(texts(unnamed), [1, 2, 3].map(sentence), '"postcard" does not name an article, "main" does');

  // The outer element wins the tie, finds its text inside a skipped wrapper, and the next candidate is read instead.
  const wrapped = Reader.extract(page('<div id="content"><div class="with-sidebar"><div class="post-body">' + paragraphs(4) +
    "</div></div></div>"));
  assert.deepEqual(texts(wrapped), [1, 2, 3, 4].map(sentence));

  const nested = Reader.extract(page('<div id="content"><p>OUTSIDE ' + sentence(9) + "</p><article>" + paragraphs(4) +
    "</article></div>"));
  assert.equal(nested.blocks.length, 5, "the outer container holds more text");
  const tie = Reader.extract(page('<div id="content"><h2>OUTSIDE-HEADING</h2><article>' + paragraphs(4) + "</article></div>"));
  assert.deepEqual(texts(tie), [1, 2, 3, 4].map(sentence), "on a tie an <article> beats a named <div>");

  // A page can have an <article> for every comment; they must not crowd the real container out of the candidates.
  const crowded = Reader.extract(page("<div class=\"post-content\">" + paragraphs(4) + "</div>" +
    Array.from({length: 250}, (_, i) => "<article class=\"comment\">" + paragraphs(3, 1000 + 3 * i) + "</article>").join("")));
  assert.deepEqual(texts(crowded), [1, 2, 3, 4].map(sentence));
});

test("a container that is hidden by an ancestor, or that the walk would skip, is not the article", () => {
  const dialog = Reader.extract(page('<div class="overlay" aria-hidden="true"><div><div class="modal-content">' + paragraphs(8, 100) +
    "</div></div></div><article>" + paragraphs(3) + "</article>"));
  assert.deepEqual(texts(dialog), [1, 2, 3].map(sentence), "the closed dialog holds more text, but nobody sees it");

  const furniture = Reader.extract(page("<div>" + paragraphs(3) + '</div><footer class="content">' + paragraphs(8, 100) + "</footer>" +
    '<form id="main">' + paragraphs(8, 200) + "</form>"));
  assert.deepEqual(texts(furniture), [1, 2, 3].map(sentence), "a footer or a form is never the container");
});

test("a header is content in an article or main element, and the site's masthead elsewhere", () => {
  const masthead = "<header><h1>Site masthead</h1><p>MASTHEAD " + sentence(60) + "</p></header>";
  // The wrapper holds more text than the article and is chosen, but it is only a <div> with a fitting name.
  const named = Reader.extract(page('<div id="main">' + masthead + "<article><header><h1>Article headline</h1></header>" +
    paragraphs(4) + "</article></div>"));
  assert.equal(named.title, "Article headline");
  assert.deepEqual(texts(named), [1, 2, 3, 4].map(sentence));

  const standfirst = "The standfirst under the headline is part of the article and is kept.";
  const main = Reader.extract(page(masthead + "<main><header><h1>Main headline</h1><p>" + standfirst + "</p></header>" +
    paragraphs(4) + "</main>"));
  assert.equal(main.title, "Main headline");
  assert.deepEqual(texts(main), [standfirst, ...[1, 2, 3, 4].map(sentence)]);
});

test("table rows become one paragraph each; layout tables are read cell by cell", () => {
  const data = Reader.extract(page("<article>" + paragraphs(3) + "<table><caption>Harbour staff</caption>" +
    "<thead><tr><th>Name</th><th>Role</th></tr></thead>" +
    "<tbody><tr><td>Mira <b>Castellan</b></td><td>Reporter<br>and editor</td></tr>" +
    "<tr><td>Tomas</td><td> </td><td>Pilot</td></tr></tbody>" +
    "<tfoot><tr><td>Two people</td></tr></tfoot></table></article>"));
  assert.deepEqual(shape(data).slice(3), [
    ["paragraph", 0, "Harbour staff"],
    ["paragraph", 0, "Name · Role"],
    ["paragraph", 0, "Mira Castellan · Reporter and editor"],
    ["paragraph", 0, "Tomas · Pilot"],
    ["paragraph", 0, "Two people"],
  ]);

  const layout = Reader.extract(page("<table><tr><td><h2>Old-style page</h2>" + paragraphs(3) + "</td>" +
    "<td>Text placed straight into a table cell, long enough to be kept as a paragraph.<div>Short</div></td></tr></table>"));
  assert.deepEqual(shape(layout), [
    ["heading", 2, "Old-style page"],
    ...[1, 2, 3].map(n => ["paragraph", 0, sentence(n)]),
    ["paragraph", 0, "Text placed straight into a table cell, long enough to be kept as a paragraph."],
  ]);
});

test("list items carry their nesting depth and no bullet", () => {
  const result = Reader.extract(page("<article>" + paragraphs(3) +
    '<ul><li>Alpha</li><li>Beta<ol><li>Beta one</li><li>Beta two<ul><li><a href="/deep">Deep link</a></li></ul></li></ol>and after</li>' +
    "<li><p>Gamma in a paragraph</p></li></ul><ol><li>First</li></ol></article>"));
  assert.deepEqual(shape(result).slice(3), [
    ["list", 1, "Alpha"],
    ["list", 1, "Beta"],
    ["list", 2, "Beta one"],
    ["list", 2, "Beta two"],
    ["list", 3, "Deep link"],
    ["list", 1, "and after"],
    ["list", 1, "Gamma in a paragraph"],
    ["list", 1, "First"],
  ]);
});

test("pre keeps line breaks and indentation, and its syntax-colour class names", () => {
  const result = Reader.extract(page("<article>" + paragraphs(3) +
    "<pre>\nline one\n    indented   two\n\n\tline four\n</pre>" +
    '<pre><code><span class="hljs-comment"># a comment stays</span>\n<span class="nav">run</span>(<b>1</b>)</code></pre>' +
    "<pre>first<br>second<div>third</div><div>fourth</div></pre>" +
    "<pre>windows\r\nline ends</pre><pre>  \n  </pre></article>"));
  assert.deepEqual(shape(result).slice(3), [
    ["code", 0, "line one\n    indented   two\n\n\tline four"],
    ["code", 0, "# a comment stays\nrun(1)"],
    ["code", 0, "first\nsecond\nthird\nfourth"],
    ["code", 0, "windows\nline ends"],
  ]);
});

test("blockquotes become quote blocks", () => {
  const result = Reader.extract(page("<article>" + paragraphs(3) +
    "<blockquote><p>First quoted paragraph.</p><p>Second quoted paragraph.</p></blockquote>" +
    "<blockquote>Short quote without a paragraph</blockquote>" +
    "<blockquote><div><p>Quote in a wrapper</p></div><ul><li>Quoted list item</li></ul></blockquote><p>After.</p></article>"));
  assert.deepEqual(shape(result).slice(3), [
    ["quote", 0, "First quoted paragraph."],
    ["quote", 0, "Second quoted paragraph."],
    ["quote", 0, "Short quote without a paragraph"],
    ["quote", 0, "Quote in a wrapper"],
    ["list", 1, "Quoted list item"],
    ["paragraph", 0, "After."],
  ]);
});

test("images are described by their alt text or caption, and skipped without either", () => {
  const result = Reader.extract(page("<article>" + paragraphs(3) +
    '<p>A chart follows the text <img src="c.png" alt="Chart of cub numbers"> inside this paragraph.</p>' +
    '<img src="a.png"><img src="b.png" alt=""><img src="c.png" alt="   ">' +
    '<div><a href="/big"><img src="d.png" alt="Standalone picture"></a></div>' +
    '<figure><a href="/big"><img src="e.png" alt="Wrapped  picture"></a></figure>' +
    '<figure><img src="f.png"><figcaption>Caption only, <a href="/c">with a link</a></figcaption></figure>' +
    '<figure><video controls>VIDEO-FALLBACK</video><div class="controls">PLAYER-TEXT ' + sentence(40) + "</div>" +
    "<figcaption>Video caption</figcaption></figure>" +
    '<figure><img src="g.png" alt="Same words"><figcaption>Same words</figcaption></figure>' +
    '<figure><img src="h.png"></figure></article>'));
  assert.deepEqual(shape(result).slice(3), [
    ["paragraph", 0, "A chart follows the text inside this paragraph."],
    ["image", 0, "Chart of cub numbers"],
    ["image", 0, "Standalone picture"],
    ["image", 0, "Wrapped picture"],
    ["image", 0, "Caption only, with a link"],
    ["image", 0, "Video caption"],
    ["image", 0, "Same words"],
  ]);
  const json = JSON.stringify(result);
  assert(!json.includes("VIDEO-FALLBACK") && !json.includes("PLAYER-TEXT") && !json.includes(".png"));
});

test("a line break is a space; two in a row end a paragraph of loose text", () => {
  const result = Reader.extract(page('<div class="post">' + paragraphs(3) +
    "<p>One line of a paragraph<br>and the next<br/><br>and one more.</p>" +
    "<div>The first loose paragraph is long enough to stand on its own.<br><br>" +
    "The second loose paragraph follows two line breaks,<br>and has one more inside.<br> <br>" +
    "A short tail<br><br>is joined to the lines that follow it.</div>" +
    "<div>Short lines<br><br>stay together<br><br>until they are long enough.</div></div>"));
  assert.deepEqual(texts(result).slice(3), [
    "One line of a paragraph and the next and one more.",
    "The first loose paragraph is long enough to stand on its own.",
    "The second loose paragraph follows two line breaks, and has one more inside.",
    "A short tail is joined to the lines that follow it.",
    "Short lines stay together until they are long enough.",
  ]);
});

test("consecutive duplicate blocks are dropped", () => {
  const twice = "This paragraph is printed twice by a responsive layout, once for each screen size.";
  const result = Reader.extract(page("<article><p>" + twice + "</p><p>  " + twice.replace(/ /g, "  \n") + " </p><p>" + twice + "</p>" +
    paragraphs(2) + "<p>" + twice + "</p><h2>" + twice + "</h2><h3>" + twice + "</h3><ul><li>Item</li><li>Item</li><li>Other</li>" +
    "<li>Item</li></ul></article>"));
  assert.deepEqual(shape(result), [
    ["paragraph", 0, twice],
    ["paragraph", 0, sentence(1)],
    ["paragraph", 0, sentence(2)],
    ["paragraph", 0, twice],            // not consecutive: kept
    ["heading", 2, twice],              // another kind of block: kept
    ["list", 1, "Item"],
    ["list", 1, "Other"],
    ["list", 1, "Item"],
  ]);
});

test("custom elements and linked cards are read as containers, definition lists as paragraphs", () => {
  const result = Reader.extract(page('<app-root><x-article><a href="/card"><h2>Card heading</h2><p>' + sentence(1) + "</p></a>" +
    paragraphs(3, 2) + "<x-note>An inline custom element is ordinary text,</x-note> together with what follows it in the page." +
    "<dl><dt>Term</dt><dd>Its <em>definition</em></dd></dl></x-article></app-root>"));
  assert.deepEqual(shape(result), [
    ["heading", 2, "Card heading"],
    ...[1, 2, 3, 4].map(n => ["paragraph", 0, sentence(n)]),
    ["paragraph", 0, "An inline custom element is ordinary text, together with what follows it in the page."],
    ["paragraph", 0, "Term"],
    ["paragraph", 0, "Its definition"],
  ]);
});

test("words are counted over all blocks and reading time is 200 words a minute", () => {
  const words = (first, count) => "<p>" + first + " word".repeat(count - 1) + "</p>";
  const long = Reader.extract(page("<article><h2>Two words</h2>" + words("alpha", 150) + words("beta", 150) + words("gamma", 150) +
    words("delta", 148) + "</article>"));
  assert.equal(long.words, 600);
  assert.equal(long.minutes, 3);
  const short = Reader.extract(page("<article>" + paragraphs(4) + "</article>"));
  assert.equal(short.words, texts(short).join(" ").split(/\s+/).length);
  assert.equal(short.minutes, 1, "never less than a minute");
  const news = Reader.extract(parse(NEWS));
  assert.equal(news.words, texts(news).join(" ").split(/\s+/).length);
});

test("maxBlocks, maxChars and the 4,000 characters per block are honoured", () => {
  const many = "<article>" + paragraphs(600) + "</article>";
  assert.equal(Reader.extract(page(many)).blocks.length, 400, "default maxBlocks");
  assert.equal(Reader.extract(page(many), {maxBlocks: 100000}).blocks.length, 400, "a limit cannot be raised");
  assert.equal(Reader.extract(page(many), {maxBlocks: 0}).blocks.length, 400, "a senseless limit means the default");
  assert.deepEqual(texts(Reader.extract(page(many), {maxBlocks: 3})), [1, 2, 3].map(sentence));
  assert.deepEqual(texts(Reader.extract(page(many), {maxBlocks: 1})), [sentence(1)], "one block is still an article");
  assert.equal(Reader.extract(page("<article><p>Only a little text here.</p><ul><li>One</li><li>Two</li></ul></article>"),
    {maxBlocks: 2}), null, "reaching a limit does not make a page an article");

  const capped = Reader.extract(page(many), {maxChars: 500});
  assert(total(capped) <= 500 && total(capped) > 400, "maxChars: " + total(capped));
  assert.equal(texts(capped).at(-1).at(-1), "…", "the cut is marked");
  const big = Reader.extract(page("<article>" + Array.from({length: 300}, (_, i) => "<p>" + i + " word".repeat(200) + "</p>").join("") +
    "</article>"));
  assert(total(big) <= Reader.MAX_CHARS && total(big) > Reader.MAX_CHARS - 1100, "default maxChars: " + total(big));
  assert(total(Reader.extract(page(many), {maxChars: 9e9})) <= Reader.MAX_CHARS);

  const fox = String.fromCodePoint(0x1F98A);       // two UTF-16 code units
  const huge = Reader.extract(page("<article><h2>" + "heading ".repeat(1000) + "</h2><p>" + "word ".repeat(2000) + "</p><p>" +
    "x".repeat(10000) + "</p><pre>" + "line of code\n".repeat(1000) + "</pre><ul><li>" + "item ".repeat(2000) + "</li></ul>" +
    '<img alt="' + "alt ".repeat(2000) + '"><p>Emoji ' + fox.repeat(3000) + "</p>" + paragraphs(2) + "</article>"));
  assert.deepEqual(huge.blocks.map(block => block.type), ["heading", "paragraph", "paragraph", "code", "list", "image", "paragraph",
    "paragraph", "paragraph"]);
  for (const block of huge.blocks) assert(block.text.length <= 4000, block.type + " has " + block.text.length + " characters");
  for (const block of huge.blocks.slice(0, 7)) assert(block.text.endsWith("…"), block.type + " is marked as cut");
  assert(huge.blocks[2].text.length >= 3999, "a cut keeps as much as fits");
  assert.doesNotThrow(() => encodeURIComponent(huge.blocks[6].text), "a cut never splits a surrogate pair");
  assert(huge.blocks[3].text.split("\n").length > 250, "long code keeps its lines");
});

test("unreadable documents and nodes return null or are skipped, and nothing throws", () => {
  const dead = new Proxy({}, {get() { throw new Error("can't access dead object"); }, has() { throw new Error("dead"); }});
  assert.equal(Reader.extract(dead), null);
  assert.equal(Reader.extract(dead, dead), null);
  assert.equal(Reader.extract(parse(NEWS), dead).blocks.length, 12, "unreadable options mean the defaults");
  assert.equal(Reader.extract({get body() { throw new TypeError("no body"); }}), null);
  assert.equal(Reader.extract({body: dead, querySelectorAll() { throw new Error("no selectors"); }}), null);
  assert.equal(Reader.extract({body: {childNodes: {get length() { throw new Error("no length"); }}}, querySelectorAll: () => dead}), null);

  const every = parse(NEWS);
  for (const pending = [every._root]; pending.length;) { const node = pending.pop(); node._broken = true; pending.push(...node._kids); }
  assert.equal(Reader.extract(every), null, "every node throws");

  // One unreadable paragraph and one unreadable text node are left out; the rest of the article is read.
  const partly = page("<article>" + paragraphs(5) + "</article>", "<title>Partly broken</title>");
  const [, second, , fourth] = partly.querySelectorAll("p");
  second._broken = true;
  fourth._kids[0]._broken = true;
  assert.deepEqual(texts(Reader.extract(partly)), [1, 3, 5].map(sentence));
  Object.defineProperty(partly, "title", {get() { throw new Error("no title"); }});
  assert.equal(Reader.extract(partly).title, "");
});

test("pages of 30,000 nodes finish quickly and at most 20,000 nodes are visited", () => {
  // Runs extract() while counting the distinct nodes it reads, and checks the limits that hold for every page.
  const timed = (name, body, nodes = 30000) => {
    const doc = page(body);
    assert(countNodes(doc) > nodes, name + ": the page has only " + countNodes(doc) + " nodes");
    touched = new Set();
    const started = process.hrtime.bigint();
    try {
      const result = Reader.extract(doc), ms = Number(process.hrtime.bigint() - started) / 1e6, visited = touched.size;
      assert(visited <= 20000, name + ": " + visited + " nodes visited");
      assert(ms < 2000, name + ": " + ms + " ms");
      return {result, visited};
    } finally { touched = null; }
  };

  // Fifteen thousand empty wrappers yield no blocks, so only the node allowance can stop the walk before the last paragraph.
  const padded = timed("padded", "<article>" + paragraphs(4) + "<div><b></b></div>".repeat(15000) + "<p>LATE-MARKER " + sentence(99) +
    "</p></article>");
  assert.deepEqual(texts(padded.result), [1, 2, 3, 4].map(sentence), "the part within reach is read, the rest is not");
  assert(padded.visited > 15000, "the allowance, not something else, ended the walk: " + padded.visited);

  // Thirty thousand nodes of real text: the block limit ends the walk long before the allowance does.
  assert.equal(timed("wordy", "<article>" + paragraphs(15000) + "</article>").result.blocks.length, 400);

  // Thousands of candidates, one inside the other's reach.
  const busy = timed("busy", '<div class="content">' + Array.from({length: 6000}, (_, i) => '<div class="post"><span class="x"><p>' +
    sentence(i) + "</p></span><i></i></div>").join("") + "</div>");
  assert.equal(busy.result.blocks.length, 400);

  // Looking for candidates among thousands of named elements has its own share of the allowance, and leaves the rest for reading.
  const cluttered = timed("cluttered", "<div>" + paragraphs(4) + "</div>" + '<i class="x"></i>'.repeat(31000));
  assert.deepEqual(texts(cluttered.result), [1, 2, 3, 4].map(sentence));

  // So has scoring: a hundred candidates around the same three hundred paragraphs would otherwise use up everything.
  const nested = timed("nested", '<div class="content">'.repeat(100) + paragraphs(300) + "</div>".repeat(100) + "<i></i>".repeat(30000));
  assert.equal(nested.result.blocks.length, 300);

  // Text spread over so many nodes that the allowance runs out with almost nothing read: no article, and no hang.
  assert.equal(timed("crumbs", "<article>" + "<p><b>a</b></p>".repeat(10000) + "</article>").result, null);
  // Figures and table rows have loops of their own; those count too.
  assert.equal(timed("figures", "<article>" + '<figure><img alt="x"></figure>'.repeat(16000) + "</article>").result, null);
  assert.equal(timed("rows", "<article><table>" + "<tr><td><b></b></td></tr>".repeat(11000) + "</table></article>").result, null);
  // Scoring looks at every paragraph of every candidate, and each look counts, even at an empty one.
  assert.equal(timed("hollow", ("<div class=\"content\">" + "<p></p>".repeat(300) + "</div>").repeat(110)).result, null);
  const authors = timed("authors", '<div class="author">' + "<b>n</b>".repeat(16000) + "</div><article>" + paragraphs(4) + "</article>");
  assert(authors.result.byline.length <= 120 && authors.visited < 2000, "a byline is read only as far as it can be used");
});

test("markup nested thousands of levels deep neither overflows the stack nor is followed", () => {
  const nest = levels => "<div>".repeat(levels) + paragraphs(4, 50) + "</div>".repeat(levels);
  assert.equal(Reader.extract(page(nest(150))).blocks.length, 4, "deep, but within the 200 levels that are followed");
  assert.equal(Reader.extract(page(nest(300))), null, "beyond the 200 levels, though no stack would overflow yet");
  const pit = nest(5000);
  assert.equal(Reader.extract(page(pit)), null, "the paragraphs lie too deep to be read");
  const spans = "<p>" + "<span>".repeat(5000) + "DEEP-TEXT" + "</span>".repeat(5000) + "</p>";
  const result = Reader.extract(page("<article>" + paragraphs(4) + spans + "</article>" + pit));
  assert.deepEqual(texts(result), [1, 2, 3, 4].map(sentence));
});

test("the result holds only strings and numbers, and the page is left untouched", () => {
  const plain = (value, where) => {
    if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) return;
    assert(value !== null && typeof value === "object" && !(value instanceof TestNode), where + " is neither text nor a number");
    const proto = Object.getPrototypeOf(value);
    assert(proto === Object.prototype || proto === Array.prototype, where + " is not a plain object or array");
    for (const key of Reflect.ownKeys(value)) if (key !== "length") plain(value[key], where + "." + String(key));
  };
  const og = '<meta property="og:title" content="A title"><meta property="og:site_name" content="A site"><meta name="author" content="A writer">';
  for (const doc of [parse(NEWS), page("<article><h1>Other</h1>" + paragraphs(4) + "<table><tr><td>a</td><td>b</td></tr></table></article>", og)]) {
    const before = snapshot(doc._root), result = Reader.extract(doc);
    assert.equal(snapshot(doc._root), before, "the page was modified");
    plain(result, "result");
    assert.deepEqual(Object.keys(result), ["title", "byline", "site", "blocks", "words", "minutes"]);
    for (const key of ["title", "byline", "site"]) assert.equal(typeof result[key], "string");
    assert(Array.isArray(result.blocks) && Number.isInteger(result.words) && Number.isInteger(result.minutes));
    for (const block of result.blocks) {
      assert.deepEqual(Object.keys(block), ["type", "text", "level"]);
      assert(TYPES.includes(block.type) && typeof block.text === "string" && block.text.length > 0);
      if (block.type === "heading") assert(block.level >= 1 && block.level <= 6);
      else if (block.type === "list") assert(Number.isInteger(block.level) && block.level >= 1);
      else assert.equal(block.level, 0);
      if (block.type !== "code") assert.equal(block.text, block.text.replace(/\s+/g, " ").trim(), "whitespace is collapsed");
    }
  }
});

// Keep this one last: it looks back over every selector the tests above made the reader use.
test("the reader used only selectors within the small supported grammar", () => {
  assert.deepEqual(rejected, []);
  assert(selectors.size >= 8, "selectors seen: " + selectors.size);
  for (const selector of selectors.keys()) assert(!/[>+~:*^$|]/.test(selector.replace(/"[^"]*"/g, "")), selector);
  assert.throws(() => page("").querySelectorAll("figure > :not(img)"), SyntaxError);
  assert.throws(() => page("").querySelector("p,"), SyntaxError);
  assert.equal(rejected.length, 2);
  const doc = page('<div id="a" class="one two"><p class="two" data-x="1">x<b>y</b></p></div><p>z</p>');
  assert.equal(doc.querySelectorAll("div p, b").length, 2);
  assert.equal(doc.querySelectorAll('p.two[data-x="1"], #a.one.two, [data-x]').length, 2);
  assert.equal(doc.querySelector("#a").querySelectorAll("div b").length, 1, "an ancestor may lie outside the scope");
  assert.equal(doc.querySelector("p b").textContent, "y");
});

(async () => {
  for (const [name, body] of tests) { await body(); ++passed; console.log("ok - " + name); }
  console.log(passed + " PS4Search reader tests passed");
})().catch(error => { console.error(error); process.exit(1); });
