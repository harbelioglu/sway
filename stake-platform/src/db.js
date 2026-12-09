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
  kind       TEXT NOT NULL CHECK (kind IN ('buy', 'sell', 'stake', 'claim', 'compound', 'claim_usdt', 'unstake', 'payout', 'faucet')),
  usdt       INTEGER NOT NULL DEFAULT 0,
  mst        INTEGER NOT NULL DEFAULT 0,
  fee        INTEGER NOT NULL DEFAULT 0,
  price      REAL,
  signature  TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS activity_time ON activity(created_at);
CREATE INDEX IF NOT EXISTS activity_user ON activity(user_id, id);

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
  db.exec(SCHEMA);
  db._txDepth = 0;
  return db;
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
