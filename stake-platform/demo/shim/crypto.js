const { Buffer } = require("buffer");
const { scrypt } = require("@noble/hashes/scrypt");
const { sha256 } = require("@noble/hashes/sha256");
const { hmac } = require("@noble/hashes/hmac");
const bytes = (x) => (typeof x === "string" ? new TextEncoder().encode(x) : Uint8Array.from(x));
// Node'daki gibi: update() metin ya da bayt alır, digest() Buffer döner (digest("hex") metin).
const hasher = (h) => { const o = { update: (x) => (h.update(bytes(x)), o), digest: (enc) => { const b = wrap(h.digest()); return enc ? b.toString(enc) : b; } }; return o; };
const b64url = (buf) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const wrap = (u8) => { const b = Buffer.from(u8); const ts = b.toString.bind(b); b.toString = (enc) => (enc === "base64url" ? b64url(b) : ts(enc)); return b; };
module.exports = {
  randomBytes: (n) => wrap(crypto.getRandomValues(new Uint8Array(n))),
  // Demo: tarayıcıda hızlı olsun diye düşük maliyet parametresi.
  scryptSync: (pw, salt, keylen, o) => wrap(scrypt(pw, Uint8Array.from(salt), { N: 1024, r: o.r, p: o.p, dkLen: keylen })),
  timingSafeEqual: (a, b) => a.length === b.length && a.every((x, i) => x === b[i]),
  createHash: () => hasher(sha256.create()),
  createHmac: (_alg, key) => hasher(hmac.create(sha256, bytes(key))),
};
