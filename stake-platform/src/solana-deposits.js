// Otomatik USDT yatırma (Solana).
//
// - Her kullanıcının kendine ait bir yatırma adresi vardır. Adresler, sunucudaki tek bir gizli ana
//   anahtardan (DEPOSIT_MASTER_SEED) kullanıcı numarasıyla türetilir; ayrı anahtar saklanmaz.
// - Sunucu belirli aralıklarla bu adreslerin USDT hesaplarına bakar. Para gelmişse hepsini ana
//   cüzdana (DEPOSIT_TREASURY) aktarır. Aktarım zincirde onaylanınca tutar kullanıcının bakiyesine
//   bir kez yazılır.
// - Aktarım işlemi gönderilmeden önce imzası veritabanına yazılır ("sent"). Sunucu bu sırada çökse
//   bile tutar iki kez yazılmaz: onaylanırsa bir kez yazılır, süresi dolarsa para adreste kalır ve
//   bir sonraki taramada yeniden aktarılır.
// - İşlem ücretlerini (SOL) ana anahtardan türetilen ayrı bir "ücret cüzdanı" öder; yöneticinin bu
//   cüzdana biraz SOL koyması gerekir. Ana cüzdanın (treasury) anahtarı sunucuda bulunmaz.
const crypto = require("crypto");
const { tx } = require("./db");
const { move } = require("./ledger");
const { toUnits, fromUnits } = require("./money");

const USDT_DECIMALS = 6;
let LIB = null;
function lib() {
  LIB ??= { web3: require("@solana/web3.js"), spl: require("@solana/spl-token") };
  return LIB;
}

function cfg(ctx) {
  return ctx.config.deposit ?? {};
}

/** Otomatik yatırma açık mı (gerekli ayarların hepsi girilmiş mi) */
function enabled(ctx) {
  const c = cfg(ctx);
  return c.mode === "solana" && /^[0-9a-f]{64}$/i.test(c.masterSeed ?? "") && !!c.usdtMint && !!c.treasury;
}

const keyCache = new Map();
function derive(ctx, label) {
  const k = `${cfg(ctx).masterSeed}:${label}`;
  if (!keyCache.has(k)) {
    const seed = crypto.createHmac("sha256", Buffer.from(cfg(ctx).masterSeed, "hex")).update(label).digest();
    keyCache.set(k, lib().web3.Keypair.fromSeed(seed));
  }
  return keyCache.get(k);
}
const userKey = (ctx, userId) => derive(ctx, `mst-deposit:${userId}`);
const feePayerKey = (ctx) => derive(ctx, "mst-fee-payer");

function ataOf(ctx, owner) {
  const { web3, spl } = lib();
  return spl.getAssociatedTokenAddressSync(new web3.PublicKey(cfg(ctx).usdtMint), owner, true, spl.TOKEN_PROGRAM_ID);
}

/** Kullanıcının kişisel yatırma adresi (Solana cüzdan adresi) */
function depositAddress(ctx, userId) {
  return userKey(ctx, userId).publicKey.toBase58();
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(buf) {
  let n = BigInt("0x" + (Buffer.from(buf).toString("hex") || "0"));
  let out = "";
  while (n > 0n) {
    out = B58[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of buf) {
    if (b !== 0) break;
    out = "1" + out;
  }
  return out;
}

/** Gerçek Solana RPC bağlantısı. Testlerde aynı arayüzü taklit eden bir nesne verilir. */
function rpcChain(ctx) {
  const { web3 } = lib();
  const conn = new web3.Connection(ctx.config.chain.rpcUrl, "confirmed");
  return {
    async tokenAmounts(addresses) {
      const out = [];
      for (let i = 0; i < addresses.length; i += 100) {
        const infos = await conn.getMultipleAccountsInfo(addresses.slice(i, i + 100), "confirmed");
        for (const info of infos) out.push(info && info.data.length >= 72 ? info.data.readBigUInt64LE(64) : 0n);
      }
      return out;
    },
    latestBlockhash: () => conn.getLatestBlockhash("confirmed"),
    blockHeight: () => conn.getBlockHeight("confirmed"),
    sendRaw: (raw) => conn.sendRawTransaction(raw, { preflightCommitment: "confirmed", maxRetries: 5 }),
    async statuses(sigs) {
      return (await conn.getSignatureStatuses(sigs, { searchTransactionHistory: true })).value;
    },
    solBalance: (pk) => conn.getBalance(pk, "confirmed"),
  };
}

const state = { lastScanAt: null, lastError: null, running: false };

/** Onay bekleyen aktarımları sonuçlandırır: onaylananı bakiyeye yazar, süresi dolanı düşürür. */
async function settle(ctx, chain) {
  const rows = ctx.db.prepare("SELECT * FROM sweeps WHERE status = 'sent' ORDER BY id").all();
  if (!rows.length) return { credited: 0, failed: 0 };
  const sts = await chain.statuses(rows.map((r) => r.signature));
  let height = null;
  let credited = 0, failed = 0;
  for (const [i, r] of rows.entries()) {
    const st = sts[i];
    if (st && !st.err && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) {
      tx(ctx.db, () => {
        const cur = ctx.db.prepare("SELECT status FROM sweeps WHERE id = ?").get(r.id);
        if (cur.status !== "sent") return;
        ctx.db.prepare("UPDATE sweeps SET status = 'confirmed', settled_at = ? WHERE id = ?").run(ctx.now(), r.id);
        const { lastInsertRowid } = ctx.db
          .prepare(
            `INSERT INTO deposits (user_id, asset, amount, tx_hash, status, note, created_at, reviewed_at)
             VALUES (?, 'USDT', ?, ?, 'approved', 'Otomatik (Solana)', ?, ?)`
          )
          .run(r.user_id, r.amount, r.signature, r.created_at, ctx.now());
        move(ctx, r.user_id, "USDT", r.amount, 0, "deposit", "deposit", Number(lastInsertRowid));
      });
      credited++;
    } else if (st?.err) {
      ctx.db.prepare("UPDATE sweeps SET status = 'failed', settled_at = ?, error = ? WHERE id = ?").run(ctx.now(), JSON.stringify(st.err), r.id);
      failed++;
    } else if (!st) {
      height ??= await chain.blockHeight();
      if (height > r.last_valid_block_height) {
        ctx.db.prepare("UPDATE sweeps SET status = 'failed', settled_at = ?, error = 'expired' WHERE id = ?").run(ctx.now(), r.id);
        failed++;
      }
    }
  }
  return { credited, failed };
}

/** Kullanıcı adreslerini tarar, en az tutarı geçen USDT'yi ana cüzdana aktarır. */
async function sweepAll(ctx, chain) {
  const { web3, spl } = lib();
  const c = cfg(ctx);
  const min = BigInt(toUnits(c.minUsdt ?? "1"));
  const busy = new Set(ctx.db.prepare("SELECT user_id FROM sweeps WHERE status = 'sent'").all().map((r) => r.user_id));
  const users = ctx.db.prepare("SELECT id FROM users WHERE role != 'system' ORDER BY id").all().map((r) => r.id).filter((id) => !busy.has(id));
  if (!users.length) return { sent: 0 };
  const atas = users.map((id) => ataOf(ctx, userKey(ctx, id).publicKey));
  const amounts = await chain.tokenAmounts(atas);
  const mint = new web3.PublicKey(c.usdtMint);
  const treasury = new web3.PublicKey(c.treasury);
  const treasuryAta = ataOf(ctx, treasury);
  const fee = feePayerKey(ctx);
  let sent = 0;
  const errors = [];
  for (const [i, userId] of users.entries()) {
    const amount = amounts[i];
    if (amount < min) continue;
    const owner = userKey(ctx, userId);
    const { blockhash, lastValidBlockHeight } = await chain.latestBlockhash();
    const t = new web3.Transaction({ feePayer: fee.publicKey, blockhash, lastValidBlockHeight }).add(
      spl.createAssociatedTokenAccountIdempotentInstruction(fee.publicKey, treasuryAta, treasury, mint, spl.TOKEN_PROGRAM_ID),
      spl.createTransferCheckedInstruction(atas[i], mint, treasuryAta, owner.publicKey, amount, USDT_DECIMALS, [], spl.TOKEN_PROGRAM_ID)
    );
    t.sign(fee, owner);
    const signature = base58(t.signature);
    // Önce kaydet, sonra gönder: çökme olursa aynı tutar iki kez yazılmaz.
    ctx.db
      .prepare(
        `INSERT INTO sweeps (user_id, amount, signature, last_valid_block_height, status, created_at)
         VALUES (?, ?, ?, ?, 'sent', ?)`
      )
      .run(userId, Number(amount), signature, lastValidBlockHeight, ctx.now());
    try {
      await chain.sendRaw(t.serialize());
      sent++;
    } catch (e) {
      // Gönderilemedi (ör. ücret cüzdanında SOL yok): para adreste kalır, sonraki taramada yeniden denenir.
      const msg = String(e.message ?? e).slice(0, 300);
      ctx.db.prepare("UPDATE sweeps SET status = 'failed', settled_at = ?, error = ? WHERE signature = ?").run(ctx.now(), msg, signature);
      errors.push(msg);
    }
  }
  return { sent, errors };
}

/** Bir tarama turu: önce bekleyenleri sonuçlandır, sonra yeni yatırmaları aktar. */
async function tick(ctx, chain) {
  if (state.running) return null;
  state.running = true;
  try {
    const a = await settle(ctx, chain);
    const b = await sweepAll(ctx, chain);
    state.lastScanAt = ctx.now();
    state.lastError = b.errors?.[0] ?? null;
    return { ...a, sent: b.sent, errors: b.errors ?? [] };
  } catch (e) {
    state.lastError = String(e.message ?? e).slice(0, 300);
    throw e;
  } finally {
    state.running = false;
  }
}

function start(ctx) {
  if (!enabled(ctx)) return false;
  const chain = rpcChain(ctx);
  const run = () => tick(ctx, chain).catch((e) => console.error("Yatırma taraması:", e.message ?? e));
  setTimeout(run, 2000);
  setInterval(run, Math.max(5, Number(cfg(ctx).pollSec ?? 15)) * 1000);
  return true;
}

/** Yönetim paneli için durum */
async function status(ctx, chain = rpcChain(ctx)) {
  const { web3 } = lib();
  const c = cfg(ctx);
  const fee = feePayerKey(ctx).publicKey;
  const treasury = new web3.PublicKey(c.treasury);
  const [sol, [treasuryUsdt]] = await Promise.all([chain.solBalance(fee), chain.tokenAmounts([ataOf(ctx, treasury)])]);
  const count = (s) => ctx.db.prepare("SELECT COUNT(*) AS n FROM sweeps WHERE status = ?").get(s).n;
  return {
    network: "Solana",
    treasury: c.treasury,
    treasuryUsdt: fromUnits(Number(treasuryUsdt)),
    feePayer: fee.toBase58(),
    feePayerSol: sol / 1e9,
    minUsdt: c.minUsdt ?? "1",
    lastScanAt: state.lastScanAt,
    lastError: state.lastError,
    pending: count("sent"),
    confirmed: count("confirmed"),
    failed: count("failed"),
  };
}

module.exports = { enabled, depositAddress, start, tick, status, rpcChain, userKey, feePayerKey, ataOf, base58, state };
