const test = require("node:test");
const assert = require("node:assert");
const { startApp } = require("./helpers");
const { openDb } = require("../src/db");
const custody = require("../src/custody");
const baseConfig = require("../src/config");

test("CSP yalnızca kendi sunucusuna izin verir; ayarlarda zincir türü görünür", async () => {
  const app = await startApp();
  try {
    const res = await fetch(app.base + "/api/config");
    const cfg = await res.json();
    assert.strictEqual(cfg.chain.kind, "sim");
    assert.match(res.headers.get("content-security-policy"), /connect-src 'self';/);
    const curve = await fetch(app.base + "/curve.js");
    assert.match(await curve.text(), /MstCurve/);
  } finally {
    await app.close();
  }
});

test("taklit yalnızca demo modunda; gerçek modda program adresi ve ana anahtar zorunlu", () => {
  const mk = (over) => ({ db: openDb(":memory:"), now: () => 0, config: { ...baseConfig, ...over } });
  assert.throws(() => custody.init(mk({ demoMode: false, chain: { ...baseConfig.chain, mode: "sim" } })), /DEMO_MODE/);
  assert.throws(() => custody.init(mk({ chain: { ...baseConfig.chain, mode: "solana", programId: "" } })), /SOLANA_PROGRAM_ID/);
  assert.throws(
    () => custody.init(mk({ chain: { ...baseConfig.chain, mode: "solana", programId: "4CJmhwVj423Nhwz1p8FVBAZZt8bd1gm31PmdNXvi546v" }, custody: { ...baseConfig.custody, masterSeed: "kisa" } })),
    /CUSTODY_MASTER_SEED/,
  );
});
