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
  log(`Yönetici hesabı oluşturuldu: ${email}`);
  if (generated) log(`Geçici yönetici şifresi: ${password}  (ADMIN_PASSWORD ile kendiniz belirleyin)`);
  return { adminId, email, password };
}

module.exports = { seed };
