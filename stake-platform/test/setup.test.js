// Token kurulum sihirbazı (white label): boş başlayan site, yönetici kurulumu tamamlayınca çalışır.
const test = require("node:test");
const assert = require("node:assert/strict");
const { startApp, client, adminClient, registered } = require("./helpers");

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

test("kurulum: boş site, önizleme, kurulum, sonra alım ve geliştirici payı görünür", async () => {
  const app = await startApp({ setupDemo: true });
  try {
    const anon = client(app.base);
    let cfg = (await anon.get("/api/config")).data;
    assert.equal(cfg.setupNeeded, true);
    assert.equal((await anon.get("/token.json")).status, 404);

    const user = await registered(app.base, "uye@test.dev");
    assert.equal((await user.post("/api/admin/setup/prepare", { name: "Acme Coin", symbol: "ACME" })).status, 403);

    const admin = await adminClient(app.base);
    // hatalı girişler
    assert.equal((await admin.post("/api/admin/setup/prepare", { name: "A", symbol: "ACME", price: "0.1", initialSupply: "1000" })).status, 400);
    assert.equal((await admin.post("/api/admin/setup/prepare", { name: "Acme Coin", symbol: "AC ME", price: "0.1", initialSupply: "1000" })).status, 400);
    assert.equal((await admin.post("/api/admin/setup/prepare", { name: "Acme Coin", symbol: "ACME", price: "0", initialSupply: "1000" })).status, 400);
    assert.equal((await admin.post("/api/admin/setup/prepare", { name: "Acme Coin", symbol: "ACME", price: "0.1", initialSupply: "1000", logo: "data:image/svg+xml;base64,PHN2Zy8+" })).status, 400);

    const input = { name: "Acme Coin", symbol: "acme", logo: PNG, price: "0.05", initialSupply: "20000", motion: "low", devAmount: "500000" };
    const pre = await admin.post("/api/admin/setup/prepare", input);
    assert.equal(pre.status, 200, JSON.stringify(pre.data));
    const s = pre.data.summary;
    assert.equal(s.symbol, "ACME");
    assert.ok(Math.abs(s.startPrice - 0.05) / 0.05 < 1e-6, String(s.startPrice));
    assert.ok(s.impact500 > 0.0009 && s.impact500 < 0.0011, String(s.impact500));
    assert.ok(s.reserveUsdt > 0 && s.reserveUsdt <= 20000 * 0.05, String(s.reserveUsdt));
    assert.equal(s.dev.amount, 500000);
    assert.equal(s.dev.reward, 450000); // 90 gün × günlük %1
    assert.equal(s.dev.lockDays, 90);

    const done = await admin.post("/api/admin/setup/complete", input);
    assert.equal(done.status, 200, JSON.stringify(done.data));
    cfg = (await anon.get("/api/config")).data;
    assert.equal(cfg.setupNeeded, false);
    assert.equal(cfg.token.symbol, "ACME");
    assert.equal(cfg.token.name, "Acme Coin");
    assert.ok(cfg.token.logo);
    const meta = (await anon.get("/token.json")).data;
    assert.equal(meta.symbol, "ACME");
    const logo = await fetch(app.base + "/token-logo");
    assert.equal(logo.headers.get("content-type"), "image/png");

    // ikinci kez kurulamaz
    assert.equal((await admin.post("/api/admin/setup/complete", input)).status, 400);

    const m = (await anon.get("/api/market")).data;
    assert.ok(Math.abs(m.price - 0.05) / 0.05 < 1e-6);
    assert.equal(Number(m.dev.amount), 500000);
    assert.equal(Number(m.dev.total), 950000);
    assert.equal(m.dev.unlockTs - m.dev.startTs, 90 * 86400);

    // site normal çalışır: üye test USDT alıp token alır
    await user.post("/api/wallet/faucet");
    const buy = await user.post("/api/trade/buy", { usdt: "500" });
    assert.equal(buy.status, 200, JSON.stringify(buy.data));
    const after = (await anon.get("/api/market")).data;
    const rise = after.price / m.price - 1;
    assert.ok(rise > 0.0008 && rise < 0.0012, String(rise));

    // geliştirici payı: kilit sürerken ödül çekilir ve sitede satılabilir; pay kilit açılınca basılır
    assert.equal((await admin.post("/api/admin/dev/release", {})).status, 400);
    assert.equal((await user.post("/api/admin/dev/claim", {})).status, 403);
    const bal = async () => Number((await admin.get("/api/me/account")).data.balances.MST.available);
    const supply0 = Number((await anon.get("/api/market")).data.supply);
    const b0 = await bal();
    app.clock.t += 10 * 86400;
    const cl = await admin.post("/api/admin/dev/claim", {});
    assert.equal(cl.status, 200, JSON.stringify(cl.data));
    assert.ok(Math.abs((await bal()) - b0 - 50000) < 0.001, "10 gün × %1 × 500.000");
    assert.equal((await admin.post("/api/admin/dev/claim", {})).status, 400); // aynı anda tekrar yok
    const sold = await admin.post("/api/trade/sell", { mst: "20000" });
    assert.equal(sold.status, 200, JSON.stringify(sold.data));
    assert.equal(Number((await anon.get("/api/market")).data.dev.rewardClaimed), 50000);
    app.clock.t += 80 * 86400;
    const s1 = Number((await anon.get("/api/market")).data.supply);
    const rel = await admin.post("/api/admin/dev/release", {});
    assert.equal(rel.status, 200, JSON.stringify(rel.data));
    const m2 = (await anon.get("/api/market")).data;
    // pay (500.000) + kalan ödül (450.000 − 50.000)
    assert.ok(Math.abs(Number(m2.supply) - s1 - 900000) < 0.001, `${m2.supply} ${s1}`);
    assert.ok(Number(m2.supply) - supply0 > 0);
    assert.equal((await admin.post("/api/admin/dev/claim", {})).status, 400);
    assert.equal(m2.dev.released, true);
    assert.ok(m2.price < after.price);
    assert.equal((await admin.post("/api/admin/dev/release", {})).status, 400);
  } finally {
    await app.close();
  }
});

test("kurulmamış sitede piyasa verisi yok, kurulu sitede sihirbaz kapalı", async () => {
  const app = await startApp();
  try {
    const cfg = (await client(app.base).get("/api/config")).data;
    assert.equal(cfg.setupNeeded, false);
    const admin = await adminClient(app.base);
    assert.equal((await admin.post("/api/admin/setup/prepare", { name: "Acme Coin", symbol: "ACME", price: "0.1", initialSupply: "1000" })).status, 400);
  } finally {
    await app.close();
  }
});
