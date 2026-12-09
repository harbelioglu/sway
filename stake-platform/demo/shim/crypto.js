const { Buffer } = require("buffer");
const { scrypt } = require("@noble/hashes/scrypt");
const { sha256 } = require("@noble/hashes/sha256");
const b64url = (buf) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const wrap = (u8) => { const b = Buffer.from(u8); const ts = b.toString.bind(b); b.toString = (enc) => (enc === "base64url" ? b64url(b) : ts(enc)); return b; };
module.exports = {
  randomBytes: (n) => wrap(crypto.getRandomValues(new Uint8Array(n))),
  // Demo: tarayıcıda hızlı olsun diye düşük maliyet parametresi.
  scryptSync: (pw, salt, keylen, o) => wrap(scrypt(pw, Uint8Array.from(salt), { N: 1024, r: o.r, p: o.p, dkLen: keylen })),
  timingSafeEqual: (a, b) => a.length === b.length && a.every((x, i) => x === b[i]),
  createHash: () => { let d = ""; const h = { update: (s) => ((d += s), h), digest: () => wrap(sha256(d)).toString("hex") }; return h; },
};
