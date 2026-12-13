const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('user', 'admin', 'system')),
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

-- Çekim talepleri: üye dış adres ve tutar yazar, yönetici onaylayınca para üyenin adresinden gönderilir.
-- "sending": gönderim başladı (aynı talep iki kez gönderilemez); hata olursa yeniden "pending" olur.
CREATE TABLE IF NOT EXISTS payouts (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  asset       TEXT NOT NULL CHECK (asset IN ('USDT', 'MST')),
  amount      INTEGER NOT NULL CHECK (amount > 0),
  address     TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('pending', 'sending', 'sent', 'rejected')),
  signature   TEXT,
  error       TEXT,
  created_at  INTEGER NOT NULL,
  reviewed_at INTEGER,
  reviewed_by INTEGER REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS payouts_status ON payouts(status, id);
CREATE INDEX IF NOT EXISTS payouts_user ON payouts(user_id, id);

-- Sitede yapılan zincir işlemlerinin kaydı (geçmiş ekranı ve fiyat grafiği için).
-- Tutarlar 6 ondalıklı birim; price fiyatın işlemden sonraki değeridir (USDT / MST).
CREATE TABLE IF NOT EXISTS activity (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER REFERENCES users(id),
  kind       TEXT NOT NULL CHECK (kind IN ('buy', 'sell', 'stake', 'claim', 'compound', 'claim_usdt', 'unstake', 'payout', 'faucet', 'referral', 'airdrop')),
  usdt       INTEGER NOT NULL DEFAULT 0,
  mst        INTEGER NOT NULL DEFAULT 0,
  fee        INTEGER NOT NULL DEFAULT 0,
  price      REAL,
  signature  TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS activity_time ON activity(created_at);
CREATE INDEX IF NOT EXISTS activity_user ON activity(user_id, id);

-- Davet kodları ve davet ilişkileri. bonus: davet edene kilitli stake olarak basılan MST (6 ondalıklı birim).
CREATE TABLE IF NOT EXISTS ref_codes (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  code    TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS referrals (
  user_id     INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  referrer_id INTEGER NOT NULL REFERENCES users(id),
  created_at  INTEGER NOT NULL,
  rewarded_at INTEGER,
  bonus       INTEGER,
  signature   TEXT,
  CHECK (referrer_id <> user_id)
);
CREATE INDEX IF NOT EXISTS referrals_referrer ON referrals(referrer_id, created_at);

-- Üye başına işlem kilidi: aynı veritabanını kullanan bütün sunucu süreçleri için ortaktır.
-- Süresi dolan kilit (ör. süreç çöktü) başka süreç tarafından devralınır.
CREATE TABLE IF NOT EXISTS user_locks (
  user_id    INTEGER PRIMARY KEY,
  token      TEXT    NOT NULL,
  expires_at INTEGER NOT NULL
);

-- Giriş ve kayıt deneme sayaçları (bütün sunucu süreçleri için ortak)
CREATE TABLE IF NOT EXISTS rate_hits (
  key      TEXT    PRIMARY KEY,
  count    INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);

-- Simülasyonda yatırma bildirimleri: üye kayıtlı adresinden USDT gönderdiğini bildirir,
-- yönetici onaylayınca tutar yöneticinin hayali cüzdanından üyenin bakiyesine geçer.
CREATE TABLE IF NOT EXISTS deposits (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  amount       INTEGER NOT NULL CHECK (amount > 0),
  from_address TEXT NOT NULL,
  txid         TEXT,
  status       TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
  signature    TEXT,
  created_at   INTEGER NOT NULL,
  reviewed_at  INTEGER,
  reviewed_by  INTEGER REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS deposits_status ON deposits(status, id);
CREATE INDEX IF NOT EXISTS deposits_user ON deposits(user_id, id);

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

function openDb(file) {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  if (file !== ":memory:") db.exec("PRAGMA journal_mode = WAL;");
  migrate(db);
  db.exec(SCHEMA);
  addColumns(db);
  db._txDepth = 0;
  return db;
}

/** Eski veritabanları: activity tablosunun izin verilen işlem türlerine 'referral' ve 'airdrop' eklenir. */
function migrate(db) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'activity'").get();
  if (!row || row.sql.includes("'airdrop'")) return;
  db.exec(`BEGIN;
    ALTER TABLE activity RENAME TO activity_old;
    DROP INDEX IF EXISTS activity_time;
    DROP INDEX IF EXISTS activity_user;`);
  db.exec(SCHEMA);
  db.exec(`INSERT INTO activity SELECT * FROM activity_old; DROP TABLE activity_old; COMMIT;`);
}

/** Sonradan eklenen sütunlar: üyenin kayıtlı USDT adresi (çekimler yalnızca buraya, yatırmalar buradan tanınır). */
function addColumns(db) {
  const cols = db.prepare("PRAGMA table_info(users)").all().map((c) => c.name);
  if (!cols.includes("payout_address")) db.exec("ALTER TABLE users ADD COLUMN payout_address TEXT");
  if (!cols.includes("payout_network")) db.exec("ALTER TABLE users ADD COLUMN payout_network TEXT");
  const dcols = db.prepare("PRAGMA table_info(deposits)").all().map((c) => c.name);
  if (!dcols.includes("network")) db.exec("ALTER TABLE deposits ADD COLUMN network TEXT");
  if (!dcols.includes("to_address")) db.exec("ALTER TABLE deposits ADD COLUMN to_address TEXT");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS users_payout_address ON users(payout_address) WHERE payout_address IS NOT NULL");
}

/** fn'i tek bir veritabanı işlemi içinde çalıştırır; hata olursa hepsi geri alınır. İç içe çağrılabilir. */
function tx(db, fn) {
  const depth = db._txDepth;
  const sp = `sp${depth}`;
  db.exec(depth === 0 ? "BEGIN IMMEDIATE" : `SAVEPOINT ${sp}`);
  db._txDepth++;
  try {
    const result = fn();
    db._txDepth--;
    db.exec(depth === 0 ? "COMMIT" : `RELEASE ${sp}`);
    return result;
  } catch (err) {
    db._txDepth--;
    db.exec(depth === 0 ? "ROLLBACK" : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
    throw err;
  }
}

module.exports = { openDb, tx };
