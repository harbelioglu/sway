const test = require("node:test");
const assert = require("node:assert/strict");
const { startApp, registered, adminClient } = require("./helpers");

const HASH = (n) => "0x" + String(n).padStart(64, "a");
const ADDR = "0x" + "b".repeat(40);

test("yatırma talebi onaylanınca bakiyeye eklenir; aynı hash ikinci kez bildirilemez", async (t) => {
  const app = await startApp({ demoMode: false });
  t.after(app.close);
  const admin = await adminClient(app.base);
  const u = await registered(app.base, "dep@test.dev");
  assert.equal((await u.post("/api/wallet/faucet")).status, 400); // demo kapalı
  const d = await u.post("/api/wallet/deposits", { asset: "USDT", amount: "250.5", txHash: HASH(1) });
  assert.equal(d.status, 200);
  assert.equal((await u.post("/api/wallet/deposits", { asset: "USDT", amount: "1", txHash: HASH(1) })).status, 400);
  assert.equal((await u.get("/api/me/balances")).data.USDT.available, "0");
  assert.equal((await admin.post(`/api/admin/deposits/${d.data.id}`, { approve: true })).status, 200);
  assert.equal((await u.get("/api/me/balances")).data.USDT.available, "250.5");
  assert.equal((await admin.post(`/api/admin/deposits/${d.data.id}`, { approve: true })).status, 400);
});

test("çekim talebi bakiyeyi kilitler; red iade eder, onay düşer ve ücret alınır", async (t) => {
  const app = await startApp();
  t.after(app.close);
  const admin = await adminClient(app.base);
  const u = await registered(app.base, "wd@test.dev");
  await u.post("/api/wallet/faucet");
  assert.equal((await u.post("/api/wallet/withdrawals", { asset: "USDT", amount: "10", address: "0x123" })).status, 400);
  const w1 = await u.post("/api/wallet/withdrawals", { asset: "USDT", amount: "100", address: ADDR });
  let b = (await u.get("/api/me/balances")).data.USDT;
  assert.deepEqual(b, { available: "899", locked: "101" });
  await admin.post(`/api/admin/withdrawals/${w1.data.id}`, { approve: false, note: "test" });
  b = (await u.get("/api/me/balances")).data.USDT;
  assert.deepEqual(b, { available: "1000", locked: "0" });

  const w2 = await u.post("/api/wallet/withdrawals", { asset: "USDT", amount: "100", address: ADDR });
  assert.equal((await admin.post(`/api/admin/withdrawals/${w2.data.id}`, { approve: true })).status, 400); // tx hash yok
  assert.equal((await admin.post(`/api/admin/withdrawals/${w2.data.id}`, { approve: true, txHash: HASH(2) })).status, 200);
  b = (await u.get("/api/me/balances")).data.USDT;
  assert.deepEqual(b, { available: "899", locked: "0" });
  const ov = (await admin.get("/api/admin/overview")).data;
  assert.equal(ov.accounts.fees.USDT.available, "1");
  assert.ok(ov.audit.USDT.ok && ov.audit.TOKEN.ok, JSON.stringify(ov.audit));
});

test("yönetim para özeti: giren, çıkan, bekleyen ve kullanıcılara ait bakiye", async (t) => {
  const app = await startApp({ demoMode: false });
  t.after(app.close);
  const admin = await adminClient(app.base);
  const u = await registered(app.base, "money@test.dev");
  const d1 = await u.post("/api/wallet/deposits", { asset: "USDT", amount: "500", txHash: HASH(11) });
  await u.post("/api/wallet/deposits", { asset: "USDT", amount: "70", txHash: HASH(12) }); // bekliyor
  await admin.post(`/api/admin/deposits/${d1.data.id}`, { approve: true });
  const w1 = await u.post("/api/wallet/withdrawals", { asset: "USDT", amount: "100", address: ADDR });
  await admin.post(`/api/admin/withdrawals/${w1.data.id}`, { approve: true, txHash: HASH(13) });
  await u.post("/api/wallet/withdrawals", { asset: "USDT", amount: "50", address: ADDR }); // bekliyor
  const m = (await admin.get("/api/admin/overview")).data.money;
  assert.equal(m.depositsApproved.USDT, "500");
  assert.equal(m.withdrawalsSent.USDT, "100");
  assert.equal(m.depositsPending.USDT, "70");
  assert.equal(m.withdrawalsPending.USDT, "50");
  // 500 − 100 − 1 ücret = 399; bekleyen 50 + 1 ücret kilitli ama hâlâ kullanıcının
  assert.equal(m.userHoldings.USDT, "399");
  assert.equal(m.userHoldings.TOKEN, "0");
});
