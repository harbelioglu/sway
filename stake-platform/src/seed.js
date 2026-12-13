// İlk çalıştırmada yönetici hesabını oluşturur. Token arzı ve stake planları Solana programındadır.
const crypto = require("crypto");
const auth = require("./auth");

function seed(ctx, log = console.log) {
  if (ctx.db.prepare("SELECT value FROM meta WHERE key = 'seeded'").get()) return null;
  let { email, password } = ctx.config.admin;
  let generated = false;
  if (!email) email = "admin@example.com";
  if (!password) {
    password = crypto.randomBytes(9).toString("base64url") + "1a";
    generated = true;
  }
  const adminId = auth.createUser(ctx, { email: email.toLowerCase(), name: "Yönetici", password, role: "admin" });
  ctx.db.prepare("INSERT INTO meta (key, value) VALUES ('seeded', ?)").run(String(ctx.now()));
  // Simülasyon: yöneticinin hayali USDT hazinesi (üyelere buradan aktarılır)
  const t = Number(ctx.config.simTreasury || 0);
  if (ctx.chain?.kind === "sim" && ctx.config.simMarket && t > 0) {
    const custody = require("./custody");
    ctx.chain.faucet(custody.addressOf(ctx, adminId), BigInt(Math.round(t * 1e6)));
  }
  if (ctx.chain?.kind === "sim" && ctx.chain.claimAdminAlloc) {
    const custody = require("./custody");
    ctx.chain.claimAdminAlloc(custody.addressOf(ctx, adminId));
  }
  log(`Yönetici hesabı oluşturuldu: ${email}`);
  if (generated) log(`Geçici yönetici şifresi: ${password}  (ADMIN_PASSWORD ile kendiniz belirleyin)`);
  return { adminId, email, password };
}

module.exports = { seed };
