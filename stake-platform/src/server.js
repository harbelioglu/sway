const config = require("./config");
const { openDb } = require("./db");
const { seed } = require("./seed");
const { createApp } = require("./app");

const ctx = { db: openDb(config.dbPath), config, now: () => Math.floor(Date.now() / 1000) };
seed(ctx);
const app = createApp(ctx);
app.listen(config.port, () => {
  console.log(`Stake platformu çalışıyor: http://localhost:${config.port}${config.demoMode ? "  (DEMO MODU)" : ""}`);
});
