// Bakiye değişikliklerinin tek giriş noktası. Her hareket `ledger` tablosuna yazılır.
const { bad } = require("./errors");
const { assertSafe } = require("./money");

const ASSETS = ["USDT", "TOKEN"];

function getBalance(ctx, userId, asset) {
  return (
    ctx.db.prepare("SELECT available, locked FROM balances WHERE user_id = ? AND asset = ?").get(userId, asset) ?? {
      available: 0,
      locked: 0,
    }
  );
}

function balancesOf(ctx, userId) {
  const out = {};
  for (const a of ASSETS) out[a] = getBalance(ctx, userId, a);
  return out;
}

/** Kullanılabilir ve kilitli bakiyeyi değiştirir. Sonuç negatif olursa hata verir. */
function move(ctx, userId, asset, dAvailable, dLocked, reason, refType = null, refId = null) {
  if (!ASSETS.includes(asset)) throw bad("Geçersiz varlık.");
  if (dAvailable === 0 && dLocked === 0) return;
  const b = getBalance(ctx, userId, asset);
  const available = assertSafe(b.available + dAvailable);
  const locked = assertSafe(b.locked + dLocked);
  if (available < 0 || locked < 0) throw bad("Yetersiz bakiye.");
  ctx.db
    .prepare(
      `INSERT INTO balances (user_id, asset, available, locked) VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id, asset) DO UPDATE SET available = excluded.available, locked = excluded.locked`
    )
    .run(userId, asset, available, locked);
  ctx.db
    .prepare(
      `INSERT INTO ledger (user_id, asset, d_available, d_locked, reason, ref_type, ref_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(userId, asset, dAvailable, dLocked, reason, refType, refId, ctx.now());
}

/** İki hesap arasında kullanılabilir bakiye aktarımı. */
function transfer(ctx, fromId, toId, asset, amount, reason, refType = null, refId = null) {
  if (amount <= 0) return;
  move(ctx, fromId, asset, -amount, 0, reason, refType, refId);
  move(ctx, toId, asset, amount, 0, reason, refType, refId);
}

/**
 * Defter denetimi: her varlık için tüm bakiyelerin toplamı, defterdeki hareketlerin
 * toplamına ve dışarıdan giren - çıkan miktara eşit olmalı.
 */
function audit(ctx) {
  const result = {};
  for (const asset of ASSETS) {
    const bal = ctx.db
      .prepare("SELECT COALESCE(SUM(available + locked), 0) AS t FROM balances WHERE asset = ?")
      .get(asset).t;
    const led = ctx.db
      .prepare("SELECT COALESCE(SUM(d_available + d_locked), 0) AS t FROM ledger WHERE asset = ?")
      .get(asset).t;
    const external = ctx.db
      .prepare(
        `SELECT COALESCE(SUM(d_available + d_locked), 0) AS t FROM ledger
         WHERE asset = ? AND reason IN ('mint', 'deposit', 'faucet', 'withdrawal_sent')`
      )
      .get(asset).t;
    result[asset] = { balances: bal, ledger: led, external, ok: bal === led && led === external };
  }
  return result;
}

module.exports = { ASSETS, getBalance, balancesOf, move, transfer, audit };
