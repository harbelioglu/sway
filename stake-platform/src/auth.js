const crypto = require("crypto");
const { AppError, bad } = require("./errors");

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT.keylen, SCRYPT);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

function verifyPassword(password, stored) {
  const [algo, saltHex, hashHex] = String(stored).split("$");
  if (algo !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, "hex"), expected.length, SCRYPT);
  return crypto.timingSafeEqual(actual, expected);
}

const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

function validateRegistration({ email, name, password }) {
  email = String(email ?? "").trim().toLowerCase();
  name = String(name ?? "").trim();
  password = String(password ?? "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 200) throw bad("Geçerli bir e-posta adresi girin.");
  if (name.length < 2 || name.length > 60) throw bad("Ad soyad 2–60 karakter olmalı.");
  if (password.length < 8 || password.length > 200) throw bad("Şifre en az 8 karakter olmalı.");
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) throw bad("Şifre en az bir harf ve bir rakam içermeli.");
  return { email, name, password };
}

function createUser(ctx, { email, name, password, role = "user", payoutAddress = null, payoutNetwork = null }) {
  const exists = ctx.db.prepare("SELECT 1 FROM users WHERE email = ?").get(email);
  if (exists) throw new AppError(409, "Bu e-posta adresiyle kayıtlı bir hesap var.");
  if (payoutAddress && ctx.db.prepare("SELECT 1 FROM users WHERE payout_address = ?").get(payoutAddress))
    throw new AppError(409, "Bu USDT adresi başka bir hesapta kayıtlı.");
  const { lastInsertRowid } = ctx.db
    .prepare("INSERT INTO users (email, name, password_hash, role, created_at, payout_address, payout_network) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(email, name, hashPassword(password), role, ctx.now(), payoutAddress, payoutAddress ? payoutNetwork : null);
  return Number(lastInsertRowid);
}

function login(ctx, email, password) {
  const user = ctx.db
    .prepare("SELECT id, password_hash, role FROM users WHERE email = ?")
    .get(String(email ?? "").trim().toLowerCase());
  // Kullanıcı yoksa da hash hesaplanır; böylece yanıt süresi hesabın varlığını ele vermez.
  const ok = verifyPassword(String(password ?? ""), user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok || user.role === "system") throw new AppError(401, "E-posta (ya da kullanıcı adı) veya şifre hatalı.");
  return user.id;
}
const DUMMY_HASH = hashPassword("dummy-password-1");

function createSession(ctx, userId) {
  const token = crypto.randomBytes(32).toString("base64url");
  const now = ctx.now();
  ctx.db
    .prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .run(sha256(token), userId, now, now + ctx.config.sessionDays * 86400);
  return token;
}

function destroySession(ctx, token) {
  if (token) ctx.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
}

function userForToken(ctx, token) {
  if (!token) return null;
  return (
    ctx.db
      .prepare(
        `SELECT u.id, u.email, u.name, u.role, u.created_at, u.payout_address, u.payout_network FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ?`
      )
      .get(sha256(token), ctx.now()) ?? null
  );
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function sessionCookie(ctx, token, maxAgeSec) {
  return [
    `sid=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${maxAgeSec}`,
    ctx.config.secureCookies ? "Secure" : null,
  ]
    .filter(Boolean)
    .join("; ");
}

/**
 * Deneme sınırlayıcı. Sayaçlar veritabanında tutulur; aynı veritabanını kullanan bütün sunucu
 * süreçleri ortak sayar (birden fazla süreçle deneme hakkı katlanmaz).
 */
function rateLimiter({ db, name, limit, windowSec }) {
  // Sorgular her çağrıda db.prepare ile alınır (önbellekli): demo veritabanını kaydederken
  // hazırlanmış sorguları kapatır, saklanan bir sorgu nesnesi o zaman "Statement closed" verir.
  const HIT_SQL =
    `INSERT INTO rate_hits (key, count, reset_at) VALUES (?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET
       count    = CASE WHEN rate_hits.reset_at <= ? THEN 1 ELSE rate_hits.count + 1 END,
       reset_at = CASE WHEN rate_hits.reset_at <= ? THEN excluded.reset_at ELSE rate_hits.reset_at END
     RETURNING count, reset_at`;
  return {
    check(key, now) {
      const k = `${name}:${key}`;
      const h = db.prepare(HIT_SQL).get(k, now + windowSec, now, now);
      if (h.count > limit) {
        const wait = Math.ceil((h.reset_at - now) / 60);
        throw new AppError(429, `Çok fazla deneme yapıldı. ${wait} dakika sonra tekrar deneyin.`);
      }
    },
    reset(key) {
      db.prepare("DELETE FROM rate_hits WHERE key = ?").run(`${name}:${key}`);
    },
  };
}

module.exports = {
  hashPassword,
  verifyPassword,
  validateRegistration,
  createUser,
  login,
  createSession,
  destroySession,
  userForToken,
  parseCookies,
  sessionCookie,
  rateLimiter,
};
