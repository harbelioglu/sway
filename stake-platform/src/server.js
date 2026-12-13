const config = require("./config");
const { openDb } = require("./db");
const { seed } = require("./seed");
const { createApp } = require("./app");
const custody = require("./custody");

const ctx = { db: openDb(config.dbPath), config, now: () => Math.floor(Date.now() / 1000) };
try {
  custody.init(ctx);
} catch (e) {
  console.error(`Ayar hatası: ${e.message}`);
  process.exit(1);
}
seed(ctx);
if (ctx.chain.kind === "sim" && config.simBots) require("./simbots").start(ctx);
createApp(ctx).listen(config.port, () => {
  const mode = ctx.chain.kind === "sim" ? "DEMO: Solana programının taklidi, gerçek para yok" : `Solana ${config.chain.cluster}, program ${config.chain.programId}${ctx.token?.market ? `, token ${ctx.token.market}` : ""}`;
  console.log(`Stake platformu çalışıyor: http://localhost:${config.port}  (${mode})`);
  if (ctx.chain.feePayer) console.log(`Ücret cüzdanı (SOL gönderin): ${ctx.chain.feePayer}`);
  if (ctx.token === null) console.log("Token henüz kurulmadı: yönetici hesabıyla giriş yapıp kurulum sihirbazını tamamlayın.");
  if (ctx.chain.referralAuthority && ctx.token)
    ctx.chain.referralReady().then((ok) => {
      if (!ok) console.log(`UYARI: Referans yetkilisi zincirde ayarlı değil. Yönetici cüzdanıyla şunu çalıştırın:\n  node scripts/set-referral-authority.js <yönetici-anahtar-dosyası> ${ctx.chain.referralAuthority}`);
    });
});
