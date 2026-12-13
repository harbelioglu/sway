// Simülasyon: 1 milyar arz + 150.000 USDT kasa, yöneticinin hayali USDT hazinesi ve üyelere aktarım.
const test = require("node:test");
const assert = require("node:assert/strict");
const { startApp, client } = require("./helpers");

test("simülasyon: hazine, üyeye USDT aktarımı, alım-satım, plan değişikliği ve çekim talebi", async () => {
  const app = await startApp({
    simMarket: { supply: "1000000000", reserve: "150000", virtualSupply: "0" },
    simTreasury: "1000000",
    memberFaucet: false,
  });
  try {
    const anon = client(app.base);
    const m = (await anon.get("/api/market")).data;
    assert.ok(Math.abs(m.price - 0.0003) < 1e-9, String(m.price)); // 2 × 150.000 ÷ 1.000.000.000
    assert.equal(Number(m.supply), 1_000_000_000);

    const admin = client(app.base);
    assert.equal((await admin.post("/api/auth/login", { email: "admin@test.dev", password: "AdminPass123" })).status, 200);
    assert.equal(Number((await admin.get("/api/admin/treasury")).data.usdt), 1_000_000);

    const user = client(app.base);
    assert.equal((await user.post("/api/auth/register", { email: "u@test.dev", name: "Üye", password: "UyeSifre123", payoutAddress: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin" })).status, 200);
    assert.equal((await user.post("/api/wallet/faucet")).status, 400); // USDT'yi yalnızca yönetici aktarır
    const uid = (await admin.get("/api/admin/users")).data.find((u) => u.email === "u@test.dev").id;

    assert.equal((await user.post(`/api/admin/users/${uid}/usdt`, { amount: "500" })).status, 403);
    assert.equal((await admin.post(`/api/admin/users/${uid}/usdt`, { amount: "0" })).status, 400);
    const g = await admin.post(`/api/admin/users/${uid}/usdt`, { amount: "2500" });
    assert.equal(g.status, 200, JSON.stringify(g.data));
    assert.equal(Number(g.data.treasury.usdt), 997_500);
    assert.equal(Number((await user.get("/api/me/account")).data.balances.USDT.available), 2500);
    assert.equal((await admin.post(`/api/admin/users/${uid}/usdt`, { amount: "2000000" })).status, 400); // hazine yetmez

    const t = await admin.post("/api/admin/treasury", { amount: "5000000" });
    assert.equal(t.status, 200, JSON.stringify(t.data));
    assert.equal(Number(t.data.usdt), 5_997_500);

    // 500 USDT'lik alım fiyatı küçük oynatır
    const buy = await user.post("/api/trade/buy", { usdt: "500" });
    assert.equal(buy.status, 200, JSON.stringify(buy.data));
    const m2 = (await anon.get("/api/market")).data;
    const rise = m2.price / m.price - 1;
    assert.ok(rise > 0.001 && rise < 0.003, String(rise));

    // plan oranı değişir ve yeni stake'te kullanılır
    const pl = await admin.post("/api/admin/plans/0", { dailyPct: "1.5", lockDays: "60", earlyPenaltyPct: "30", minAmount: "100" });
    assert.equal(pl.status, 200, JSON.stringify(pl.data));
    assert.equal((await admin.post("/api/admin/plans/0", { dailyPct: "50", lockDays: "60", earlyPenaltyPct: "30", minAmount: "100" })).status, 400);
    const ov = (await admin.get("/api/admin/overview")).data;
    assert.equal(ov.plans[0].dailyPct, 1.5);
    assert.equal(ov.plans[0].lockDays, 60);
    const mst = Number((await user.get("/api/me/account")).data.balances.MST.available);
    const st = await user.post("/api/staking", { planIndex: 0, amount: String(Math.floor(mst / 2)) });
    assert.equal(st.status, 200, JSON.stringify(st.data));

    // çekim talebi yöneticiye düşer
    const pay = await user.post("/api/payouts", { asset: "USDT", amount: "1000", address: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin" });
    assert.equal(pay.status, 200, JSON.stringify(pay.data));
    const list = (await admin.get("/api/admin/payouts")).data;
    assert.equal(list[0].status, "pending");
    assert.equal(list[0].email, "u@test.dev");
  } finally {
    await app.close();
  }
});

test("kayıtlı USDT adresi: kayıtta zorunlu, çekim yalnızca bu adrese, yatırma bildirimleri bu adresten", async () => {
  const app = await startApp({
    simMarket: { supply: "1000000000", reserve: "150000", virtualSupply: "0" },
    simTreasury: "1000000",
    memberFaucet: false,
  });
  try {
    const TRON = "TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf";
    const reg = (c, email, payoutAddress) => c.post("/api/auth/register", { email, name: "Adres Üye", password: "Sifre12345", payoutAddress });
    assert.equal((await reg(client(app.base), "a1@test.dev")).status, 400); // adres zorunlu
    assert.equal((await reg(client(app.base), "a2@test.dev", "geçersiz-adres")).status, 400);
    const user = client(app.base);
    const r = await reg(user, "a3@test.dev", TRON);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.user.payoutAddress, TRON);
    assert.equal((await reg(client(app.base), "a4@test.dev", TRON)).status, 409); // aynı adres ikinci hesapta olamaz
    assert.equal((await user.post("/api/me/payout-address", { address: "0x52908400098527886E0F7030069857D2E4169EE7" })).status, 400); // değiştirilemez

    const admin = client(app.base);
    await admin.post("/api/auth/login", { email: "admin@test.dev", password: "AdminPass123" });
    const target = (await user.get("/api/deposits/target")).data.address;
    assert.equal(target, (await admin.get("/api/admin/treasury")).data.address);

    // yatırma bildirimi: gönderen adres her zaman kayıtlı adres
    const d = await user.post("/api/deposits", { amount: "750", txid: "abc123def456abc123def456", fromAddress: "başka" });
    assert.equal(d.status, 200, JSON.stringify(d.data));
    assert.equal((await user.post("/api/deposits", { amount: "10", txid: "abc123def456abc123def456" })).status, 400); // aynı işlem kodu
    const deps = (await admin.get("/api/admin/deposits")).data;
    assert.equal(deps[0].fromAddress, TRON);
    assert.equal(deps[0].registered, TRON);
    assert.equal((await admin.get("/api/admin/overview")).data.pendingDeposits, 1);
    assert.equal((await user.post(`/api/admin/deposits/${d.data.id}`, { approve: true })).status, 403);
    const ok = await admin.post(`/api/admin/deposits/${d.data.id}`, { approve: true });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.equal((await admin.post(`/api/admin/deposits/${d.data.id}`, { approve: true })).status, 400); // iki kez onaylanmaz
    assert.equal(Number((await user.get("/api/me/account")).data.balances.USDT.available), 750);
    assert.equal(Number((await admin.get("/api/admin/treasury")).data.usdt), 1_000_000 - 750);
    const h = (await user.get("/api/me/history")).data;
    assert.equal(h.deposits[0].status, "approved");
    assert.equal(h.payoutAddress, TRON);

    // çekim: başka adrese talep reddedilir, adres yazılmazsa kayıtlı adrese gider
    assert.equal((await user.post("/api/payouts", { asset: "USDT", amount: "100", address: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin" })).status, 400);
    const p = await user.post("/api/payouts", { asset: "USDT", amount: "100" });
    assert.equal(p.status, 200, JSON.stringify(p.data));
    const pl = (await admin.get("/api/admin/payouts")).data;
    assert.equal(pl[0].address, TRON);
    assert.equal(pl[0].registered, TRON);
    assert.equal((await admin.post(`/api/admin/payouts/${p.data.id}`, { approve: true })).data.status, "sent");
  } finally {
    await app.close();
  }
});
