// İlk çalıştırmada: sistem hesapları, yönetici, token arzı, ödül havuzu ve varsayılan stake planları.
const crypto = require("crypto");
const { tx } = require("./db");
const { toUnits } = require("./money");
const { move, transfer } = require("./ledger");
const { systemIds } = require("./system");
const auth = require("./auth");
const staking = require("./staking");

const DEFAULT_PLANS = [
  { name: "Esnek", dailyPct: 0.5, lockDays: 0, earlyPenaltyPct: 0, minAmount: "10" },
  { name: "30 gün", dailyPct: 0.75, lockDays: 30, earlyPenaltyPct: 10, minAmount: "100" },
  { name: "90 gün", dailyPct: 1, lockDays: 90, earlyPenaltyPct: 10, minAmount: "100" },
  { name: "180 gün", dailyPct: 1.5, lockDays: 180, earlyPenaltyPct: 15, minAmount: "500" },
];

function seed(ctx, log = console.log) {
  if (ctx.db.prepare("SELECT value FROM meta WHERE key = 'seeded'").get()) return null;
  return tx(ctx.db, () => {
    const sys = systemIds(ctx);
    let { email, password } = ctx.config.admin;
    let generated = false;
    if (!email) email = "admin@example.com";
    if (!password) {
      password = crypto.randomBytes(9).toString("base64url") + "1a";
      generated = true;
    }
    const adminId = auth.createUser(ctx, { email: email.toLowerCase(), name: "Yönetici", password, role: "admin" });
    move(ctx, adminId, "TOKEN", toUnits(ctx.config.token.supply), 0, "mint");
    const pool = toUnits(ctx.config.rewardPoolInitial);
    if (pool > 0) transfer(ctx, adminId, sys.rewards, "TOKEN", pool, "reward_fund");
    for (const p of DEFAULT_PLANS) staking.createPlan(ctx, p);
    ctx.db.prepare("INSERT INTO meta (key, value) VALUES ('seeded', ?)").run(String(ctx.now()));
    log(`Yönetici hesabı oluşturuldu: ${email}`);
    if (generated) log(`Geçici yönetici şifresi: ${password}  (ADMIN_PASSWORD ile kendiniz belirleyin)`);
    return { adminId, email, password };
  });
}

module.exports = { seed, DEFAULT_PLANS };
