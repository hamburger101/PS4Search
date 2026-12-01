#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// PS4Search update signing.
//
//   node tools/update-signing.js keygen
//       Creates keys/update-private.pem (keep it secret, back it up) and
//       keys/update-public.txt (built into every PKG). Never overwrites.
//
//   node tools/update-signing.js publish --pkg dist/PS4Search.pkg --url <https URL of that PKG> [--notes "text"]
//       Writes dist/update.json: a manifest for VERSION signed with the private key.
//       Upload the PKG (to --url) and update.json (to the manifest URL built into the app).
"use strict";
const crypto = require("node:crypto"), fs = require("node:fs"), path = require("node:path");
const ROOT = path.resolve(__dirname, "..");
const KEYS = path.join(ROOT, "keys");
const PRIVATE = path.join(KEYS, "update-private.pem"), PUBLIC = path.join(KEYS, "update-public.txt");
const TITLE_ID = "PSSR00001";

function rawPublicKey(publicKey) {
  // Ed25519 SPKI DER = 12-byte prefix + 32-byte key.
  const der = publicKey.export({type: "spki", format: "der"});
  return der.subarray(der.length - 32).toString("base64");
}
function keygen() {
  if (fs.existsSync(PRIVATE) || fs.existsSync(PUBLIC)) throw Error("keys/ already has update keys; refusing to overwrite (that would orphan installed copies)");
  fs.mkdirSync(KEYS, {recursive: true});
  const {publicKey, privateKey} = crypto.generateKeyPairSync("ed25519");
  fs.writeFileSync(PRIVATE, privateKey.export({type: "pkcs8", format: "pem"}), {mode: 0o600, flag: "wx"});
  fs.writeFileSync(PUBLIC, rawPublicKey(publicKey) + "\n", {flag: "wx"});
  console.log("Wrote " + PRIVATE + " (SECRET: back it up; losing it means installed copies cannot update)");
  console.log("Wrote " + PUBLIC);
}
function signEnvelope(manifest, privateKeyPem) {
  const payload = Buffer.from(JSON.stringify(manifest), "utf8");
  const signature = crypto.sign(null, payload, crypto.createPrivateKey(privateKeyPem));
  return JSON.stringify({payload: payload.toString("base64"), signature: signature.toString("base64")}, null, 1) + "\n";
}
function sha256File(file) {
  const hash = crypto.createHash("sha256"), fd = fs.openSync(file, "r"), buffer = Buffer.alloc(1 << 20);
  try { let n; while ((n = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, n)); }
  finally { fs.closeSync(fd); }
  return hash.digest("hex");
}
function publish(args) {
  const get = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const pkg = get("--pkg") || path.join(ROOT, "dist", "PS4Search.pkg"), url = get("--url"), notes = get("--notes") || "";
  if (!url || !/^https:\/\//.test(url)) throw Error("--url must be the HTTPS address where the PKG will be downloaded from");
  const version = fs.readFileSync(path.join(ROOT, "VERSION"), "utf8").trim();
  const manifest = {app: "PS4Search", titleId: TITLE_ID, version, pkgURL: url, size: fs.statSync(pkg).size,
    sha256: sha256File(pkg), notes: notes.slice(0, 2000), published: new Date().toISOString()};
  const out = path.join(path.dirname(pkg), "update.json");
  fs.writeFileSync(out, signEnvelope(manifest, fs.readFileSync(PRIVATE, "utf8")));
  console.log("Wrote " + out + " for PS4Search " + version + " (" + manifest.size + " bytes, sha256 " + manifest.sha256 + ")");
}
module.exports = {signEnvelope, rawPublicKey, sha256File};
if (require.main === module) {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === "keygen") keygen();
    else if (command === "publish") publish(args);
    else { console.error("usage: node tools/update-signing.js keygen | publish --pkg <file> --url <https-url> [--notes text]"); process.exit(2); }
  } catch (error) { console.error("error: " + error.message); process.exit(1); }
}
