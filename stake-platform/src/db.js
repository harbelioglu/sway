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

CREATE TABLE IF NOT EXISTS balances (
  user_id   INTEGER NOT NULL REFERENCES users(id),
  asset     TEXT NOT NULL CHECK (asset IN ('USDT', 'TOKEN')),
  available INTEGER NOT NULL DEFAULT 0 CHECK (available >= 0),
  locked    INTEGER NOT NULL DEFAULT 0 CHECK (locked >= 0),
  PRIMARY KEY (user_id, asset)
);

CREATE TABLE IF NOT EXISTS ledger (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  asset       TEXT NOT NULL,
  d_available INTEGER NOT NULL,
  d_locked    INTEGER NOT NULL,
  reason      TEXT NOT NULL,
  ref_type    TEXT,
  ref_id      INTEGER,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ledger_user ON ledger(user_id, id);

CREATE TABLE IF NOT EXISTS orders (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  side         TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  type         TEXT NOT NULL CHECK (type IN ('limit', 'market')),
  price        INTEGER,               -- limit emirde birim fiyat (USDT birimi / 1 TOKEN)
  qty          INTEGER,               -- TOKEN miktarı (piyasa alışta NULL)
  quote_budget INTEGER,               -- piyasa alışta harcanacak USDT
  filled       INTEGER NOT NULL DEFAULT 0,
  quote_filled INTEGER NOT NULL DEFAULT 0,
  locked       INTEGER NOT NULL DEFAULT 0,
  status       TEXT NOT NULL CHECK (status IN ('open', 'filled', 'cancelled')),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  CHECK ((type = 'limit' AND price > 0 AND qty > 0) OR type = 'market')
);
CREATE INDEX IF NOT EXISTS orders_book ON orders(status, side, price, id);
CREATE INDEX IF NOT EXISTS orders_user ON orders(user_id, status, id);

CREATE TABLE IF NOT EXISTS trades (
  id            INTEGER PRIMARY KEY,
  buy_order_id  INTEGER NOT NULL REFERENCES orders(id),
  sell_order_id INTEGER NOT NULL REFERENCES orders(id),
  buyer_id      INTEGER NOT NULL REFERENCES users(id),
  seller_id     INTEGER NOT NULL REFERENCES users(id),
  taker_side    TEXT NOT NULL CHECK (taker_side IN ('buy', 'sell')),
  price         INTEGER NOT NULL,
  qty           INTEGER NOT NULL,
  quote         INTEGER NOT NULL,
  buyer_fee     INTEGER NOT NULL,
  seller_fee    INTEGER NOT NULL,
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS trades_time ON trades(created_at);
CREATE INDEX IF NOT EXISTS trades_buyer ON trades(buyer_id, id);
CREATE INDEX IF NOT EXISTS trades_seller ON trades(seller_id, id);

CREATE TABLE IF NOT EXISTS plans (
  id                INTEGER PRIMARY KEY,
  name              TEXT NOT NULL,
  apr_bps           INTEGER NOT NULL CHECK (apr_bps BETWEEN 0 AND 365000),  -- günlük oran × 365
  lock_days         INTEGER NOT NULL CHECK (lock_days BETWEEN 0 AND 1825),
  early_penalty_bps INTEGER NOT NULL DEFAULT 0 CHECK (early_penalty_bps BETWEEN 0 AND 5000),
  min_amount        INTEGER NOT NULL DEFAULT 0 CHECK (min_amount >= 0),
  active            INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at        INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS stakes (
  id                INTEGER PRIMARY KEY,
  user_id           INTEGER NOT NULL REFERENCES users(id),
  plan_id           INTEGER NOT NULL REFERENCES plans(id),
  amount            INTEGER NOT NULL CHECK (amount >= 0),
  apr_bps           INTEGER NOT NULL,  -- plan değişse de stake başladığı andaki koşullar geçerli
  lock_days         INTEGER NOT NULL,
  early_penalty_bps INTEGER NOT NULL,
  started_at        INTEGER NOT NULL,
  unlock_at         INTEGER NOT NULL,
  accrued_at        INTEGER NOT NULL,
  accrued           INTEGER NOT NULL DEFAULT 0,
  claimed           INTEGER NOT NULL DEFAULT 0,
  status            TEXT NOT NULL CHECK (status IN ('active', 'closed')),
  closed_at         INTEGER
);
CREATE INDEX IF NOT EXISTS stakes_user ON stakes(user_id, status);

CREATE TABLE IF NOT EXISTS deposits (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  asset       TEXT NOT NULL CHECK (asset IN ('USDT', 'TOKEN')),
  amount      INTEGER NOT NULL CHECK (amount > 0),
  tx_hash     TEXT NOT NULL UNIQUE COLLATE NOCASE,
  status      TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
  note        TEXT,
  created_at  INTEGER NOT NULL,
  reviewed_at INTEGER,
  reviewed_by INTEGER REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS withdrawals (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  asset       TEXT NOT NULL CHECK (asset IN ('USDT', 'TOKEN')),
  amount      INTEGER NOT NULL CHECK (amount > 0),
  fee         INTEGER NOT NULL CHECK (fee >= 0),
  address     TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'rejected')),
  tx_hash     TEXT,
  note        TEXT,
  created_at  INTEGER NOT NULL,
  reviewed_at INTEGER,
  reviewed_by INTEGER REFERENCES users(id)
);

-- Otomatik yatırma: kullanıcı adresinden ana cüzdana aktarımlar (onaylanınca bakiyeye yazılır)
CREATE TABLE IF NOT EXISTS sweeps (
  id                      INTEGER PRIMARY KEY,
  user_id                 INTEGER NOT NULL REFERENCES users(id),
  amount                  INTEGER NOT NULL CHECK (amount > 0),
  signature               TEXT NOT NULL UNIQUE,
  last_valid_block_height INTEGER NOT NULL,
  status                  TEXT NOT NULL CHECK (status IN ('sent', 'confirmed', 'failed')),
  error                   TEXT,
  created_at              INTEGER NOT NULL,
  settled_at              INTEGER
);
CREATE INDEX IF NOT EXISTS sweeps_status ON sweeps(status);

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
