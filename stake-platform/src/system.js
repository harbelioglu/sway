// Platformun iç hesapları: ücretler, ödül havuzu ve stake emaneti. Giriş yapamazlar.
const crypto = require("crypto");

const SYSTEM_ACCOUNTS = {
  fees: "fees@system.local",
  rewards: "rewards@system.local",
  custody: "staking-custody@system.local",
};

function systemIds(ctx) {
  if (ctx._systemIds) return ctx._systemIds;
  const ids = {};
  for (const [key, email] of Object.entries(SYSTEM_ACCOUNTS)) {
    let row = ctx.db.prepare("SELECT id FROM users WHERE email = ?").get(email);
    if (!row) {
      const { lastInsertRowid } = ctx.db
        .prepare("INSERT INTO users (email, name, password_hash, role, created_at) VALUES (?, ?, ?, 'system', ?)")
        .run(email, `system:${key}`, "disabled$" + crypto.randomBytes(8).toString("hex"), ctx.now());
      row = { id: Number(lastInsertRowid) };
    }
    ids[key] = row.id;
  }
  ctx._systemIds = ids;
  return ids;
}

module.exports = { systemIds };
