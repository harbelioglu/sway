const config = require("./config");
const { openDb } = require("./db");
const { seed } = require("./seed");
const { createApp } = require("./app");
const marketMaker = require("./marketmaker");
const solanaDeposits = require("./solana-deposits");

const ctx = { db: openDb(config.dbPath), config, now: () => Math.floor(Date.now() / 1000) };
seed(ctx);
const app = createApp(ctx);
if (marketMaker.start(ctx)) console.log("Piyasa yapıcı açık.");
if (solanaDeposits.start(ctx)) console.log("Otomatik Solana yatırma açık.");
else if (config.deposit.mode === "solana") console.warn("DEPOSIT_MODE=solana ama DEPOSIT_MASTER_SEED / DEPOSIT_TREASURY eksik; otomatik yatırma kapalı.");
app.listen(config.port, () => {
  console.log(`Stake platformu çalışıyor: http://localhost:${config.port}${config.demoMode ? "  (DEMO MODU)" : ""}`);
});
