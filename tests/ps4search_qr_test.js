// SPDX-License-Identifier: MIT
// Host-side tests for the PS4Search QR encoder (no console required).
"use strict";
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const path = require("node:path");
const QR = require(path.join(__dirname, "..", "engine", "gecko", "orbisfox", "fixtures", "ps4search-qr.js"));
let passed = 0;
const tests = [], test = (name, body) => tests.push([name, body]);

const sha256 = modules => crypto.createHash("sha256").update(modules).digest("hex");
const at = (code, x, y) => code.modules[y * code.size + x];
// An ASCII address of exactly the given length.
const fill = (start, length) => start.padEnd(length, "0123456789abcdef/");

// Results of an independent encoder, the "qrcode" npm package (1.5.4), given
// the UTF-8 bytes as one byte-mode segment with the same level and mask. Where
// no mask is asked for, that package chose the mask listed here by itself.
// Each entry: text, options, version, mask, size, SHA-256 of the modules.
const VECTORS = [
  ["A", {ecc: "L", mask: 0}, 1, 0, 21,
    "4597c26c5a34a79c80006146bbb14ade03f6a4c8ae35407ee421e7e2830adefc"],
  ["https://example.com/", {}, 2, 4, 25,
    "c0183ef005087abc43b27fbfd3532b2a01bcd08c36d4e00aca1c64f9f6766d6a"],
  ["https://www.google.com/search?q=ps4+homebrew+browser", {ecc: "Q", mask: 3}, 5, 3, 37,
    "92d749ef901f6a8b6838f40aa951e38d01481e4bfb28d11005cc2808d30c8d34"],
  ["PS4Search", {ecc: "H", mask: 7}, 2, 7, 25,
    "61a27c770be4b161e8ea17a2ab67de583200c6706e5e6d21c44f43f7e7f214eb"],
  ["Gr\u00fc\u00dfe aus K\u00f6ln, caf\u00e9 \u00e0 la cr\u00e8me", {ecc: "M"}, 3, 2, 29,
    "df047b275dd5365a7ba01786648b13cd7688ed542188c2da714b3443187ed501"],
  ["\u65e5\u672c\u8a9e\u306e\u30da\u30fc\u30b8 https://example.jp/\u691c\u7d22", {ecc: "L", mask: 5}, 3, 5, 29,
    "fd2301c9391b6fdedd3b41fc07ee8e8f4199c64580ccec402544d58754b398cd"],
  ["\u{1f3ae} PS4 \u{1f680} homebrew \u{1f600}", {ecc: "H", mask: 2}, 4, 2, 33,
    "a2ace6253946a81c6898649079aa12653a2248cdb29a25462bdc845bff484c79"],
  [fill("https://example.org/", 120), {ecc: "M", mask: 1}, 7, 1, 45,
    "72da671683720224e814101f04fb70c960f3d86bb33c66089438cadf42b38d63"],
  [fill("https://example.org/", 230), {ecc: "L", mask: 4}, 9, 4, 53,
    "9c3498121e05301598db86013a0e2d9f35a2ecca092027e8b1666aef0994d948"],
  [fill("https://example.org/", 231), {ecc: "L", mask: 6}, 10, 6, 57,
    "5caff5604c38f5553b25dd4925dfbe00c9f36fc279509a7b1d9cf1e1964408f2"],
  [fill("https://example.org/", 500), {ecc: "Q"}, 21, 2, 101,
    "9cf4ea49a89f3906b40bb7e1776755d50210f971f1be86d61ed49230b0439105"],
  [fill("https://example.org/", 535), {ecc: "H"}, 25, 2, 117,
    "17a7bdffa8337faf3b8d1ae21941b71373af78ce038ed05d742d6967e8cd97b4"],
  [fill("https://example.org/", 900), {ecc: "M"}, 24, 2, 113,
    "acbe6bc0e17e3efa224dbe1db5025cb66010a7bb1a71598e99e6453dc1c86917"],
  [fill("https://example.org/", 1273), {ecc: "L", mask: 0}, 25, 0, 117,
    "55c80eaf546066e40222595aa9e7f1fa162d6fc38f5299b6db97d21df266542f"],
];

// One symbol for each kind of layout: without and with alignment patterns,
// without and with version information, both widths of the length field.
const SAMPLES = [
  QR.encode("A"),
  QR.encode("https://example.com/", {ecc: "H"}),
  QR.encode(fill("https://example.org/", 100), {ecc: "L"}),
  QR.encode(fill("https://example.org/", 150), {ecc: "L"}),
  QR.encode(fill("https://example.org/", 250), {ecc: "M"}),
  QR.encode(fill("https://example.org/", 400), {ecc: "H"}),
  QR.encode(fill("https://example.org/", QR.MAX_BYTES), {ecc: "L"}),
];

// What is left of a BCH codeword after division by its generator: zero when
// the codeword is valid.
const bitLength = value => 32 - Math.clz32(value);
function bchRemainder(value, generator) {
  while (bitLength(value) >= bitLength(generator)) value ^= generator << (bitLength(value) - bitLength(generator));
  return value;
}

test("fixed vectors match an independent encoder", () => {
  for (const [text, options, version, mask, size, hash] of VECTORS) {
    const code = QR.encode(text, options), label = text.slice(0, 40);
    assert.deepEqual([code.version, code.ecc, code.mask, code.size], [version, options.ecc || "M", mask, size], label);
    assert.equal(sha256(code.modules), hash, label);
  }
  assert.deepEqual([...new Set(VECTORS.map(vector => vector[3]))].sort(), [0, 1, 2, 3, 4, 5, 6, 7], "every mask has a vector");
});

test("the symbol is a square of 17 + 4 * version modules, each 0 or 1", () => {
  assert.deepEqual(SAMPLES.map(code => code.version), [1, 3, 5, 7, 11, 21, 25]);
  for (const code of SAMPLES) {
    assert.equal(code.size, 17 + 4 * code.version);
    assert.ok(code.modules instanceof Uint8Array);
    assert.equal(code.modules.length, code.size * code.size);
    assert.ok(code.modules.every(value => value === 0 || value === 1));
    assert.ok(Number.isInteger(code.mask) && code.mask >= 0 && code.mask <= 7);
  }
  assert.equal(QR.encode("https://example.com/").ecc, "M", "level M unless asked otherwise");
  assert.equal(globalThis.PS4SearchQR, QR, "also a global, which is how the browser reaches it");
});

test("finder patterns sit in three corners, each with a light border", () => {
  const FINDER = ["1111111", "1000001", "1011101", "1011101", "1011101", "1000001", "1111111"];
  for (const code of SAMPLES) {
    const far = code.size - 7;
    for (const [left, top] of [[0, 0], [far, 0], [0, far]]) {
      // One module further out on every side is the separator, where it is on the symbol.
      for (let y = -1; y <= 7; ++y) {
        for (let x = -1; x <= 7; ++x) {
          const column = left + x, row = top + y;
          if (column < 0 || row < 0 || column >= code.size || row >= code.size) continue;
          const inside = x >= 0 && x < 7 && y >= 0 && y < 7;
          assert.equal(at(code, column, row), inside ? Number(FINDER[y][x]) : 0, `version ${code.version}, finder at ${left},${top}`);
        }
      }
    }
  }
});

test("timing patterns alternate and the dark module is set", () => {
  for (const code of SAMPLES) {
    for (let i = 8; i < code.size - 8; ++i) {
      assert.equal(at(code, i, 6), (i + 1) % 2, `version ${code.version}, row 6`);
      assert.equal(at(code, 6, i), (i + 1) % 2, `version ${code.version}, column 6`);
    }
    assert.equal(at(code, 8, code.size - 8), 1);
  }
});

test("format information names the level and the mask in both copies", () => {
  const LEVEL_BITS = {L: 1, M: 0, Q: 3, H: 2};
  // The standard's values for mask 0.
  const KNOWN = {L: 0x77C4, M: 0x5412, Q: 0x355F, H: 0x1689};
  for (const ecc of ["L", "M", "Q", "H"]) {
    for (let mask = 0; mask < 8; ++mask) {
      const code = QR.encode("https://example.com/", {ecc, mask}), size = code.size;
      const first = [], second = [];  // lowest bit first
      for (const y of [0, 1, 2, 3, 4, 5, 7, 8]) first.push(at(code, 8, y));
      for (const x of [7, 5, 4, 3, 2, 1, 0]) first.push(at(code, x, 8));
      for (let i = 0; i < 8; ++i) second.push(at(code, size - 1 - i, 8));
      for (let i = 0; i < 7; ++i) second.push(at(code, 8, size - 7 + i));
      for (const bits of [first, second]) {
        const value = bits.reduce((sum, bit, i) => sum | bit << i, 0);
        assert.equal((value ^ 0x5412) >> 10, LEVEL_BITS[ecc] << 3 | mask, `level ${ecc}, mask ${mask}`);
        assert.equal(bchRemainder(value ^ 0x5412, 0x537), 0, `level ${ecc}, mask ${mask}`);
        if (mask === 0) assert.equal(value, KNOWN[ecc]);
      }
    }
  }
});

test("version information is written twice from version 7 on", () => {
  let checked = 0;
  for (const code of SAMPLES) {
    if (code.version < 7) continue;
    let upper = 0, lower = 0;
    for (let i = 0; i < 18; ++i) {
      const a = code.size - 11 + i % 3, b = Math.floor(i / 3);
      upper |= at(code, a, b) << i;  // left of the top-right finder pattern
      lower |= at(code, b, a) << i;  // above the bottom-left finder pattern
    }
    for (const value of [upper, lower]) {
      assert.equal(value >> 12, code.version);
      assert.equal(bchRemainder(value, 0x1F25), 0, `version ${code.version}`);
      if (code.version === 7) assert.equal(value, 0x07C94, "the standard's value for version 7");
    }
    ++checked;
  }
  assert.equal(checked, 4);
});

test("a version 1 symbol reads back as the UTF-8 bytes of the text", () => {
  // Two-, three- and four-byte characters and a lone surrogate, which UTF-8
  // can only carry as U+FFFD.
  const text = String.fromCodePoint(0xE9, 0x65E5, 0x1F642) + " ok" + String.fromCharCode(0xD800);
  const code = QR.encode(text, {ecc: "L", mask: 1});
  assert.equal(code.version, 1);
  // Version 1 has one block and no alignment pattern, so the data codewords
  // can be read straight off the zigzag once mask 1 (every other row) is undone.
  const size = code.size, bits = [];
  const isFunction = (x, y) => x === 6 || y === 6 || (x < 9 && y < 9) || (x > size - 9 && y < 9) || (x < 9 && y > size - 9);
  for (let right = size - 1, upward = true; right >= 1; right -= 2, upward = !upward) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; ++step) {
      const y = upward ? size - 1 - step : step;
      for (const x of [right, right - 1]) if (!isFunction(x, y)) bits.push(at(code, x, y) ^ (y % 2 === 0 ? 1 : 0));
    }
  }
  assert.equal(bits.length, 26 * 8);
  const number = (start, count) => parseInt(bits.slice(start, start + count).join(""), 2);
  assert.equal(number(0, 4), 4, "byte mode");
  const expected = Buffer.from(text, "utf8"), length = number(4, 8);
  assert.equal(length, expected.length);
  assert.deepEqual(Buffer.from(Array.from({length}, (_, i) => number(12 + 8 * i, 8))), expected);
  assert.equal(number(12 + 8 * length, 4), 0, "terminator");
  // 19 data codewords: mode and length, 15 bytes of text, the terminator, then two pad bytes.
  assert.deepEqual([number(17 * 8, 8), number(18 * 8, 8)], [0xEC, 0x11]);
});

test("the smallest version that holds the text is chosen", () => {
  // The last length that fits a version and the first that does not.
  const limits = [[17, "L", 1], [18, "L", 2], [14, "M", 1], [15, "M", 2], [11, "Q", 1], [12, "Q", 2], [7, "H", 1], [8, "H", 2],
    [230, "L", 9], [231, "L", 10], [180, "M", 9], [181, "M", 10], [997, "M", 25], [715, "Q", 25], [535, "H", 25], [1273, "L", 25]];
  for (const [length, ecc, version] of limits) {
    const code = QR.encode("a".repeat(length), {ecc});
    assert.deepEqual([code.version, code.ecc], [version, ecc], `${length} bytes at level ${ecc}`);
  }
  // Length is counted in UTF-8 bytes, not in characters.
  assert.equal(QR.encode(String.fromCodePoint(0x1F642).repeat(4), {ecc: "L"}).version, 1);
  assert.equal(QR.encode(String.fromCodePoint(0x1F642).repeat(5), {ecc: "L"}).version, 2);
});

test("the automatic mask gives the same symbol as asking for that mask", () => {
  for (const text of ["A", "https://example.com/", fill("https://example.org/", 300)]) {
    const chosen = QR.encode(text);
    assert.deepEqual(QR.encode(text, {mask: chosen.mask}), chosen);
    const others = [0, 1, 2, 3, 4, 5, 6, 7].filter(mask => mask !== chosen.mask).map(mask => QR.encode(text, {mask}));
    for (const other of others) assert.notDeepEqual(other.modules, chosen.modules);
  }
});

test("the automatic mask is the one with the lowest penalty", () => {
  // The masks the "qrcode" package picks for https://example.com/page/0 to
  // /39 at level M. Between them they change if rule 1, 2 or 3 is got wrong.
  const pages = "1222662122312336103366633003630601433142";
  for (let n = 0; n < pages.length; ++n) assert.equal(QR.encode("https://example.com/page/" + n).mask, Number(pages[n]), "page " + n);
  // That package's picks again, for texts where the share of dark modules
  // (rule 4) decides, and where two masks tie and the lower number must win.
  const decided = [["~".repeat(31), "L", 5], ["a".repeat(22), "M", 1], ["0".repeat(16), "M", 0], ["~".repeat(116), "M", 7],
    ["a".repeat(16), "L", 2], ["/".repeat(4), "L", 3]];
  for (const [text, ecc, mask] of decided) assert.equal(QR.encode(text, {ecc}).mask, mask, text.length + " x " + text[0]);
  // Here the package differs, and this encoder follows the standard. Rules 1-3
  // give mask 2 a score of 620 and mask 3 a score of 622. Both are within 5%
  // of half dark (51.96% and 49.46%), so rule 4 adds nothing to either and
  // mask 2 wins. The package adds ten points to any symbol that is more than
  // half dark, however slightly, and so picks mask 3.
  assert.equal(QR.encode("https://example.com/page/77").mask, 2);
});

test("a text too long for the requested level falls back to level L", () => {
  const fits = QR.encode("a".repeat(997), {ecc: "M"});
  assert.deepEqual([fits.version, fits.ecc], [25, "M"]);
  for (const [length, ecc, version] of [[998, "M", 22], [716, "Q", 18], [536, "H", 16], [1273, "H", 25]]) {
    const text = fill("https://example.org/", length), code = QR.encode(text, {ecc});
    assert.deepEqual([code.version, code.ecc], [version, "L"], `${length} bytes at level ${ecc}`);
    assert.deepEqual(code, QR.encode(text, {ecc: "L"}));
  }
});

test("a text that is too long is refused", () => {
  assert.equal(QR.MAX_BYTES, 1273);
  for (const ecc of ["L", "M", "Q", "H"]) {
    assert.throws(() => QR.encode("a".repeat(QR.MAX_BYTES + 1), {ecc}), {name: "Error", message: "Text is too long for a QR code"});
  }
  // 637 two-byte characters are one byte over, 636 fit.
  assert.throws(() => QR.encode(String.fromCodePoint(0xE9).repeat(637)), /too long/);
  assert.equal(QR.encode(String.fromCodePoint(0xE9).repeat(636)).version, 25);
});

test("empty and non-string input and bad options are refused", () => {
  for (const bad of ["", undefined, null, 42, true, {}, ["a"], Buffer.from("a")]) assert.throws(() => QR.encode(bad), TypeError);
  for (const ecc of ["X", "m", "", null, 1]) assert.throws(() => QR.encode("a", {ecc}), RangeError);
  for (const mask of [-1, 8, 1.5, "3", NaN]) assert.throws(() => QR.encode("a", {mask}), RangeError);
  assert.equal(QR.encode("a", {mask: undefined}).version, 1);
  assert.equal(QR.encode("a", null).ecc, "M");
});

test("path() covers exactly the dark modules inside the quiet zone", () => {
  for (const [code, quiet] of [[SAMPLES[0]], [SAMPLES[1], 0], [SAMPLES[3], 2], [SAMPLES[6], 4]]) {
    const margin = quiet === undefined ? 4 : quiet;
    const {size, d} = quiet === undefined ? QR.path(code) : QR.path(code, quiet);
    assert.equal(size, code.size + 2 * margin);
    // Draw the path again: it may only hold closed rectangles one module high.
    const drawn = new Uint8Array(size * size);
    let runs = 0;
    const rest = d.replace(/M(\d+) (\d+)h(\d+)v1h-(\d+)z/g, (match, x, y, width, back) => {
      assert.equal(width, back);
      assert.ok(Number(width) >= 1 && Number(x) + Number(width) <= size && Number(y) < size);
      for (let i = 0; i < Number(width); ++i) {
        const index = Number(y) * size + Number(x) + i;
        assert.equal(drawn[index], 0, "no module is drawn twice");
        drawn[index] = 1;
      }
      ++runs;
      return "";
    });
    assert.equal(rest, "");
    let expectedRuns = 0;
    for (let y = 0; y < size; ++y) {
      for (let x = 0; x < size; ++x) {
        const inside = x >= margin && y >= margin && x < size - margin && y < size - margin;
        const dark = inside ? at(code, x - margin, y - margin) : 0;
        assert.equal(drawn[y * size + x], dark, `module ${x},${y}`);
        if (dark && !(x > 0 && drawn[y * size + x - 1])) ++expectedRuns;
      }
    }
    assert.equal(runs, expectedRuns, "neighbours in a row share one rectangle");
    assert.ok(d.startsWith(`M${margin} ${margin}h7v1h-7z`), "the top edge of the first finder pattern");
  }
  assert.throws(() => QR.path(SAMPLES[0], -1), RangeError);
  assert.throws(() => QR.path(SAMPLES[0], 1.5), RangeError);
});

(async () => {
  for (const [name, body] of tests) { await body(); ++passed; console.log("ok - " + name); }
  console.log(passed + " PS4Search QR tests passed");
})().catch(error => { console.error(error); process.exit(1); });
