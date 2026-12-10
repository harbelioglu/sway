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
  kind       TEXT NOT NULL CHECK (kind IN ('buy', 'sell', 'stake', 'claim', 'compound', 'claim_usdt', 'unstake', 'payout', 'faucet', 'referral')),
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
  db._txDepth = 0;
  return db;
}

/** Eski veritabanları: activity tablosunun izin verilen işlem türlerine 'referral' eklenir. */
function migrate(db) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'activity'").get();
  if (!row || row.sql.includes("'referral'")) return;
  db.exec(`BEGIN;
    ALTER TABLE activity RENAME TO activity_old;
    DROP INDEX IF EXISTS activity_time;
    DROP INDEX IF EXISTS activity_user;`);
  db.exec(SCHEMA);
  db.exec(`INSERT INTO activity SELECT * FROM activity_old; DROP TABLE activity_old; COMMIT;`);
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
