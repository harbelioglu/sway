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

    // geliştirici payı: ödül kilit sürerken çekilir ve satılabilir; her basım arzın en fazla %1'i, saatte bir
    assert.equal((await admin.post("/api/admin/dev/release", {})).status, 400);
    assert.equal((await user.post("/api/admin/dev/claim", {})).status, 403);
    const bal = async () => Number((await admin.get("/api/me/account")).data.balances.MST.available);
    const mk = async () => (await anon.get("/api/market")).data;
    const b0 = await bal();
    app.clock.t += 10 * 86400;
    const pre1 = await mk();
    const cl = await admin.post("/api/admin/dev/claim", {});
    assert.equal(cl.status, 200, JSON.stringify(cl.data));
    const got = (await bal()) - b0;
    assert.ok(got > 0 && got <= Number(pre1.supply) * 0.01 + 1e-6, `tek basım arzın %1'ini aşmaz: ${got}`);
    const post = await mk();
    assert.ok(post.price / pre1.price > 0.985, `fiyat tek basımda sert düşmez: ${post.price / pre1.price}`);
    assert.equal((await admin.post("/api/admin/dev/claim", {})).status, 400); // aynı saat içinde tekrar yok
    const sold = await admin.post("/api/trade/sell", { mst: (got / 2).toFixed(6) });
    assert.equal(sold.status, 200, JSON.stringify(sold.data));
    assert.ok(Math.abs(Number(post.dev.rewardClaimed) - got) < 1e-6);
    // kilit açıldı: kalan ödül ve pay saatte bir, parça parça basılır; toplam pay + 90 günlük ödül
    app.clock.t += 80 * 86400;
    let minted = got, rounds = 0, worst = 1;
    for (;;) {
      const m0 = await mk();
      const r = await admin.post("/api/admin/dev/release", {});
      assert.equal(r.status, 200, JSON.stringify(r.data));
      const m1 = await mk();
      const d = Number(m1.supply) - Number(m0.supply);
      assert.ok(d <= Number(m0.supply) * 0.01 + 1e-6, `basım ${d} arz ${m0.supply}`);
      worst = Math.min(worst, m1.price / m0.price);
      minted += d;
      rounds++;
      if (m1.dev.released) break;
      assert.equal((await admin.post("/api/admin/dev/release", {})).status, 400); // saatte bir
      app.clock.t += 3600;
    }
    assert.ok(rounds > 10, String(rounds));
    assert.ok(worst > 0.985, `her basımda fiyat en fazla ~%1 düşer: ${worst}`);
    assert.ok(Math.abs(minted - 950000) < 0.01, `toplam ${minted}`);
    app.clock.t += 3600;
    assert.equal((await admin.post("/api/admin/dev/claim", {})).status, 400);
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
