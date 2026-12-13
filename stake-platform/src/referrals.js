// Referans (davet) sistemi. Her üyenin bir davet kodu vardır; davet linkiyle kayıt olan üyenin
// davet edeni kaydedilir. Davet edilenin ilk alımında Solana programı, basılan MST'nin %10'u kadar
// MST'yi davet edenin adına 90 günlük kilitli stake olarak basar (bkz. custody.buy).
const crypto = require("crypto");
const { AppError } = require("./errors");

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // karışan harfler (0/O, 1/I) yok
const BONUS_BPS = 1000n; // programdaki REFERRAL_BPS ile aynı

function newCode() {
  const b = crypto.randomBytes(8);
  return Array.from(b, (x) => ALPHABET[x % ALPHABET.length]).join("");
}

/** Üyenin davet kodu (yoksa oluşturur). */
function codeOf(ctx, userId) {
  const row = ctx.db.prepare("SELECT code FROM ref_codes WHERE user_id = ?").get(userId);
  if (row) return row.code;
  for (;;) {
    const code = newCode();
    try {
      ctx.db.prepare("INSERT INTO ref_codes (user_id, code) VALUES (?, ?)").run(userId, code);
      return code;
    } catch (e) {
      if (!/UNIQUE/.test(String(e.message))) throw e; // çok düşük olasılıkla aynı kod: yeniden dene
    }
  }
}

/** Kayıtta girilen kodu doğrular; davet edenin kimliğini döner (kod boşsa null). */
function referrerByCode(ctx, code) {
  const c = String(code ?? "").trim().toUpperCase();
  if (!c) return null;
  const row = ctx.db
    .prepare("SELECT r.user_id FROM ref_codes r JOIN users u ON u.id = r.user_id WHERE r.code = ? AND u.role = 'user'")
    .get(c);
  if (!row) throw new AppError(400, "Davet kodu bulunamadı. Kodu kontrol edin ya da boş bırakın.");
  return row.user_id;
}

function attach(ctx, userId, referrerId) {
  if (!referrerId || referrerId === userId) return;
  ctx.db.prepare("INSERT OR IGNORE INTO referrals (user_id, referrer_id, created_at) VALUES (?, ?, ?)").run(userId, referrerId, ctx.now());
}

/** Ödülü henüz verilmemiş davet kaydı (ilk alımda kullanılır). */
function pendingFor(ctx, userId) {
  return ctx.db.prepare("SELECT * FROM referrals WHERE user_id = ? AND rewarded_at IS NULL").get(userId) ?? null;
}

function markRewarded(ctx, userId, bonus, signature) {
  ctx.db
    .prepare("UPDATE referrals SET rewarded_at = ?, bonus = ?, signature = ? WHERE user_id = ? AND rewarded_at IS NULL")
    .run(ctx.now(), Number(bonus), signature ?? null, userId);
}

const bonusFor = (minted) => (minted * BONUS_BPS) / 10_000n;

// "Ayşe Yılmaz" -> "Ayşe Y."
function maskName(name) {
  const parts = String(name ?? "").trim().split(/\s+/);
  if (parts.length < 2) return parts[0] ?? "";
  return `${parts[0]} ${parts[parts.length - 1][0]}.`;
}

function list(ctx, userId) {
  const rows = ctx.db
    .prepare(`SELECT u.name, r.created_at, r.rewarded_at, r.bonus FROM referrals r JOIN users u ON u.id = r.user_id
      WHERE r.referrer_id = ? ORDER BY r.created_at DESC LIMIT 500`)
    .all(userId);
  return rows.map((r) => ({ name: maskName(r.name), joinedAt: r.created_at, rewardedAt: r.rewarded_at, bonus: r.bonus === null ? null : r.bonus }));
}

module.exports = { codeOf, referrerByCode, attach, pendingFor, markRewarded, bonusFor, list, maskName, BONUS_BPS };
