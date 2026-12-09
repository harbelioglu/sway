// Yatırma / çekme talepleri. Elle bildirilen yatırmaları yönetici onaylar; otomatik Solana yatırma
// açıksa USDT yatırmaları solana-deposits.js tarafından kendiliğinden bakiyeye yazılır.
const { tx } = require("./db");
const { bad, notFound } = require("./errors");
const { toUnits, fromUnits } = require("./money");
const { move } = require("./ledger");
const { systemIds } = require("./system");

// BNB Chain / Ethereum biçimi (0x…) ve Solana biçimi (base58) kabul edilir; hangisinin geçerli olduğu
// DEPOSIT_MODE ayarına göre seçilir.
const EVM_TX = /^0x[0-9a-fA-F]{64}$/;
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const SOL_TX = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
const SOL_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const isSolana = (ctx) => ctx.config.deposit?.mode === "solana";
const txHashOk = (ctx, h) => (isSolana(ctx) ? SOL_TX : EVM_TX).test(h);
const addressOk = (ctx, a) => (isSolana(ctx) ? SOL_ADDRESS : EVM_ADDRESS).test(a);

function parseAsset(asset) {
  if (asset !== "USDT" && asset !== "TOKEN") throw bad("Geçersiz varlık.");
  return asset;
}

function createDeposit(ctx, userId, { asset, amount, txHash }) {
  asset = parseAsset(asset);
  const units = toUnits(amount, "Miktar");
  if (units <= 0) throw bad("Miktar sıfırdan büyük olmalı.");
  txHash = String(txHash ?? "").trim();
  if (!txHashOk(ctx, txHash))
    throw bad(isSolana(ctx) ? "İşlem imzası geçersiz (Solana işlem imzası girin)." : "İşlem hash'i 0x ile başlayan 66 karakter olmalı.");
  if (ctx.db.prepare("SELECT 1 FROM deposits WHERE tx_hash = ?").get(txHash))
    throw bad("Bu işlem hash'i daha önce bildirilmiş.");
  const { lastInsertRowid } = ctx.db
    .prepare("INSERT INTO deposits (user_id, asset, amount, tx_hash, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)")
    .run(userId, asset, units, txHash, ctx.now());
  return Number(lastInsertRowid);
}

function reviewDeposit(ctx, adminId, depositId, approve, note = null) {
  return tx(ctx.db, () => {
    const d = ctx.db.prepare("SELECT * FROM deposits WHERE id = ?").get(depositId);
    if (!d) throw notFound();
    if (d.status !== "pending") throw bad("Bu talep zaten sonuçlandırılmış.");
    ctx.db
      .prepare("UPDATE deposits SET status = ?, note = ?, reviewed_at = ?, reviewed_by = ? WHERE id = ?")
      .run(approve ? "approved" : "rejected", note, ctx.now(), adminId, depositId);
    if (approve) move(ctx, d.user_id, d.asset, d.amount, 0, "deposit", "deposit", d.id);
  });
}

function withdrawFee(ctx, asset) {
  return toUnits(ctx.config.fees.withdraw[asset]);
}

function createWithdrawal(ctx, userId, { asset, amount, address }) {
  asset = parseAsset(asset);
  const units = toUnits(amount, "Miktar");
  if (units <= 0) throw bad("Miktar sıfırdan büyük olmalı.");
  address = String(address ?? "").trim();
  if (!addressOk(ctx, address))
    throw bad(isSolana(ctx) ? "Geçerli bir Solana cüzdan adresi girin." : "Cüzdan adresi 0x ile başlayan 42 karakter olmalı.");
  const fee = withdrawFee(ctx, asset);
  return tx(ctx.db, () => {
    const { lastInsertRowid } = ctx.db
      .prepare(
        "INSERT INTO withdrawals (user_id, asset, amount, fee, address, status, created_at) VALUES (?, ?, ?, ?, ?, 'pending', ?)"
      )
      .run(userId, asset, units, fee, address, ctx.now());
    const id = Number(lastInsertRowid);
    move(ctx, userId, asset, -(units + fee), units + fee, "withdrawal_lock", "withdrawal", id);
    return id;
  });
}

/** approve=true: yönetici gönderimi yaptı (txHash zorunlu). approve=false: reddedildi, bakiye iade. */
function reviewWithdrawal(ctx, adminId, withdrawalId, approve, { txHash = null, note = null } = {}) {
  return tx(ctx.db, () => {
    const w = ctx.db.prepare("SELECT * FROM withdrawals WHERE id = ?").get(withdrawalId);
    if (!w) throw notFound();
    if (w.status !== "pending") throw bad("Bu talep zaten sonuçlandırılmış.");
    const total = w.amount + w.fee;
    if (approve) {
      if (!txHashOk(ctx, String(txHash ?? "").trim())) throw bad("Gönderim işleminin hash'ini girin.");
      move(ctx, w.user_id, w.asset, 0, -w.amount, "withdrawal_sent", "withdrawal", w.id);
      move(ctx, w.user_id, w.asset, 0, -w.fee, "withdrawal_fee", "withdrawal", w.id);
      move(ctx, systemIds(ctx).fees, w.asset, w.fee, 0, "withdrawal_fee", "withdrawal", w.id);
    } else {
      move(ctx, w.user_id, w.asset, total, -total, "withdrawal_rejected", "withdrawal", w.id);
    }
    ctx.db
      .prepare("UPDATE withdrawals SET status = ?, tx_hash = ?, note = ?, reviewed_at = ?, reviewed_by = ? WHERE id = ?")
      .run(approve ? "sent" : "rejected", approve ? txHash : null, note, ctx.now(), adminId, withdrawalId);
  });
}

/** Sadece DEMO_MODE açıkken: deneme için hesaba test USDT ekler. */
function faucet(ctx, userId) {
  if (!ctx.config.demoMode) throw bad("Test USDT yalnızca demo modunda kullanılabilir.");
  const amount = toUnits("1000");
  move(ctx, userId, "USDT", amount, 0, "faucet");
  return amount;
}

const fmtDeposit = (d) => ({ ...d, amount: fromUnits(d.amount) });
const fmtWithdrawal = (w) => ({ ...w, amount: fromUnits(w.amount), fee: fromUnits(w.fee) });

function listForUser(ctx, userId) {
  return {
    deposits: ctx.db
      .prepare("SELECT * FROM deposits WHERE user_id = ? ORDER BY id DESC LIMIT 50")
      .all(userId)
      .map(fmtDeposit),
    withdrawals: ctx.db
      .prepare("SELECT * FROM withdrawals WHERE user_id = ? ORDER BY id DESC LIMIT 50")
      .all(userId)
      .map(fmtWithdrawal),
  };
}

module.exports = {
  createDeposit,
  reviewDeposit,
  createWithdrawal,
  reviewWithdrawal,
  withdrawFee,
  faucet,
  listForUser,
  fmtDeposit,
  fmtWithdrawal,
};
