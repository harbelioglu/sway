// Simülasyon: 1 milyar arz + 150.000 USDT kasa, yöneticinin hayali USDT hazinesi ve üyelere aktarım.
const test = require("node:test");
const assert = require("node:assert/strict");
const { startApp, client } = require("./helpers");

test("simülasyon: hazine, üyeye USDT aktarımı, alım-satım, plan değişikliği ve çekim talebi", async () => {
  const app = await startApp({
    simMarket: { supply: "1000000000", poolTokens: "1000000000", reserve: "850000" },
    simTreasury: "1000000",
    memberFaucet: false,
  });
  try {
    const anon = client(app.base);
    const m = (await anon.get("/api/market")).data;
    assert.ok(Math.abs(m.price - 850000 / 1000000000) < 1e-12, String(m.price)); // kasa ÷ havuzdaki token = 0,00085
    assert.equal(Number(m.supply), 1_000_000_000);
    assert.equal(Number(m.pool.tokens), 1_000_000_000);
    assert.equal(m.pool.rewardReserve, null);
    assert.equal(m.pool.rewardMint, true);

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
    assert.ok(rise > 0.0008 && rise < 0.0015, String(rise)); // ≈ 2 × 495 ÷ 850.000
    // Toplam arz değişmez: token havuzdan çıkar, basılmaz
    assert.equal(Number(m2.supply), 1_000_000_000);
    const got = Number((await user.get("/api/me/account")).data.balances.MST.available);
    assert.ok(Math.abs(Number(m2.pool.tokens) - (1_000_000_000 - got)) < 1e-3);
    // Satışta token havuza döner, arz yine değişmez
    const sl = await user.post("/api/trade/sell", { mst: String(Math.floor(got / 10)) });
    assert.equal(sl.status, 200, JSON.stringify(sl.data));
    const m3 = (await anon.get("/api/market")).data;
    assert.equal(Number(m3.supply), 1_000_000_000);
    assert.ok(m3.price < m2.price);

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
    simMarket: { supply: "1000000000", poolTokens: "1000000000", reserve: "850000" },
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
    // Yönetici her ağ için yatırma adresi kaydeder; üye kendi ağının adresini görür.
    assert.equal((await user.get("/api/deposits/target")).data.address, null); // henüz ayarlanmadı
    assert.equal((await user.post("/api/deposits", { amount: "5" })).status, 400); // adres yokken bildirim yapılamaz
    assert.equal((await user.post("/api/admin/deposit-addresses", { TRX: "TPlatfrmTRXadres1111111111111111aa" })).status, 403);
    assert.equal((await admin.post("/api/admin/deposit-addresses", { TRX: "0x52908400098527886E0F7030069857D2E4169EE7" })).status, 400); // ağa uymayan adres
    const PLAT = { SOL: "9vXm3QpLk7RtYbN2cW8sHdF4jZaG6eUyT1oKqB5nMhEr", BSC: "0x3f9c2a7b1d4e8f60a5c7b2e9d1f0a4c6b8e3d527", TRX: "TPLxM3hzwD8rQe7Hk2VbN5cYtJf9GaUs4R" };
    const saved = await admin.post("/api/admin/deposit-addresses", PLAT);
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.deepEqual((await admin.get("/api/admin/deposit-addresses")).data, PLAT);
    const target = (await user.get("/api/deposits/target")).data;
    assert.equal(target.network, "TRX");
    assert.equal(target.address, PLAT.TRX); // TRON kayıtlı üye TRON adresini görür
    const bscUser = client(app.base);
    await reg(bscUser, "a5@test.dev", "0x1111111111111111111111111111111111111111");
    assert.equal((await bscUser.get("/api/deposits/target")).data.address, PLAT.BSC); // BSC kayıtlı üye BSC adresini görür

    // yatırma bildirimi: gönderen adres her zaman kayıtlı adres
    const d = await user.post("/api/deposits", { amount: "750", txid: "abc123def456abc123def456", fromAddress: "başka" });
    assert.equal(d.status, 200, JSON.stringify(d.data));
    assert.equal((await user.post("/api/deposits", { amount: "10", txid: "abc123def456abc123def456" })).status, 400); // aynı işlem kodu
    const deps = (await admin.get("/api/admin/deposits")).data;
    assert.equal(deps[0].fromAddress, TRON);
    assert.equal(deps[0].registered, TRON);
    assert.equal(deps[0].toAddress, PLAT.TRX);
    assert.equal(deps[0].depNetwork, "TRX");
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

test("ödül deposu modu: stake ödülü ve cayma bedeli ödül deposundan/deposuna, toplam arz hep 1 milyar", async () => {
  const app = await startApp({
    simMarket: { supply: "1000000000", poolTokens: "900000000", reserve: "850000", rewards: "reserve" },
    simTreasury: "1000000",
    memberFaucet: false,
  });
  try {
    const anon = client(app.base);
    const admin = client(app.base);
    await admin.post("/api/auth/login", { email: "admin@test.dev", password: "AdminPass123" });
    const user = client(app.base);
    await user.post("/api/auth/register", { email: "s@test.dev", name: "Stake Üye", password: "Sifre12345", payoutAddress: "TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf" });
    const uid = (await admin.get("/api/admin/users")).data.find((u) => u.email === "s@test.dev").id;
    await admin.post(`/api/admin/users/${uid}/usdt`, { amount: "1000" });
    await user.post("/api/trade/buy", { usdt: "1000" });
    const mst = Math.floor(Number((await user.get("/api/me/account")).data.balances.MST.available));
    assert.equal((await user.post("/api/staking", { planIndex: 0, amount: String(mst) })).status, 200);
    const pos = (await user.get("/api/me/account")).data.staking.positions[0];
    app.clock.t += 10 * 86400;
    const before = (await anon.get("/api/market")).data;
    const c = await user.post(`/api/staking/${pos.address}/claim`, {});
    assert.equal(c.status, 200, JSON.stringify(c.data));
    const after = (await anon.get("/api/market")).data;
    const reward = Number(before.pool.rewardReserve) - Number(after.pool.rewardReserve);
    assert.ok(Math.abs(reward - mst * 0.01 * 10) < 1, String(reward)); // 10 gün × %1, depodan ödendi
    assert.equal(Number(after.supply), 1_000_000_000);
    // vade dolmadan bitirme: %45 cayma bedeli depoya döner
    const un = await user.post(`/api/staking/${pos.address}/unstake`);
    assert.equal(un.status, 200, JSON.stringify(un.data));
    const end = (await anon.get("/api/market")).data;
    assert.ok(Math.abs(Number(end.pool.rewardReserve) - Number(after.pool.rewardReserve) - mst * 0.45) < 1);
    assert.equal(Number(end.supply), 1_000_000_000);
  } finally {
    await app.close();
  }
});

test("ödüller basılır: alım-satımda arz değişmez, stake ödülü yeni basılır, cayma bedeli yakılır", async () => {
  const app = await startApp({
    simMarket: { supply: "1000000000", poolTokens: "1000000000", reserve: "850000", rewards: "mint" },
    simTreasury: "1000000",
    memberFaucet: false,
  });
  try {
    const anon = client(app.base);
    const admin = client(app.base);
    await admin.post("/api/auth/login", { email: "admin@test.dev", password: "AdminPass123" });
    const user = client(app.base);
    await user.post("/api/auth/register", { email: "m@test.dev", name: "Basım Üye", password: "Sifre12345", payoutAddress: "TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf" });
    const uid = (await admin.get("/api/admin/users")).data.find((u) => u.email === "m@test.dev").id;
    await admin.post(`/api/admin/users/${uid}/usdt`, { amount: "1000" });
    await user.post("/api/trade/buy", { usdt: "1000" });
    const m1 = (await anon.get("/api/market")).data;
    assert.equal(Number(m1.supply), 1_000_000_000); // alımda basım yok
    const mst = Math.floor(Number((await user.get("/api/me/account")).data.balances.MST.available));
    await user.post("/api/staking", { planIndex: 0, amount: String(mst) });
    const pos = (await user.get("/api/me/account")).data.staking.positions[0];
    app.clock.t += 10 * 86400;
    assert.equal((await user.post(`/api/staking/${pos.address}/claim`, {})).status, 200);
    const m2 = (await anon.get("/api/market")).data;
    const minted = Number(m2.supply) - 1_000_000_000;
    assert.ok(Math.abs(minted - mst * 0.01 * 10) < 1, String(minted)); // ödül yeni basıldı
    assert.equal(m2.pool.tokens, m1.pool.tokens); // havuz etkilenmedi
    assert.equal(m2.price, m1.price);
    const un = await user.post(`/api/staking/${pos.address}/unstake`);
    assert.equal(un.status, 200, JSON.stringify(un.data));
    const m3 = (await anon.get("/api/market")).data;
    assert.ok(Math.abs(Number(m2.supply) - Number(m3.supply) - mst * 0.45) < 1); // cayma bedeli yakıldı
  } finally {
    await app.close();
  }
});

test("simülasyon: USDT adresi ağıyla birlikte kaydedilir; çekim yalnızca USDT", async () => {
  const app = await startApp({
    simMarket: { supply: "1000000000", poolTokens: "1000000000", reserve: "8500000" },
    simTreasury: "1000000",
    memberFaucet: false,
  });
  try {
    const TRON = "TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf";
    const BSC = "0x52908400098527886E0F7030069857D2E4169EE7";
    const reg = (c, email, payoutAddress, payoutNetwork) => c.post("/api/auth/register", { email, name: "Ağ Üye", password: "Sifre12345", payoutAddress, payoutNetwork });
    assert.equal((await reg(client(app.base), "n1@test.dev", TRON, "BSC")).status, 400); // TRON adresi BSC olarak işaretlenemez
    assert.equal((await reg(client(app.base), "n2@test.dev", BSC, "ETH")).status, 400); // desteklenmeyen ağ
    const user = client(app.base);
    const r = await reg(user, "n3@test.dev", BSC, "BSC");
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.user.payoutNetwork, "BSC");
    const cfg = (await user.get("/api/config")).data;
    assert.deepEqual(cfg.payoutNetworks, ["SOL", "BSC", "TRX"]);

    const admin = client(app.base);
    await admin.post("/api/auth/login", { email: "admin@test.dev", password: "AdminPass123" });
    const users = (await admin.get("/api/admin/users")).data;
    const m = (users.users ?? users).find((x) => x.email === "n3@test.dev");
    assert.equal(m.payoutNetwork, "BSC");
    assert.equal((await admin.post(`/api/admin/users/${r.data.user.id}/usdt`, { amount: "500" })).status, 200);
    assert.equal((await user.post("/api/trade/buy", { usdt: "100" })).status, 200);
    const mst = await user.post("/api/payouts", { asset: "MST", amount: "10" });
    assert.equal(mst.status, 400); // token dışarı aktarılamaz
    assert.match(mst.data.error, /Yalnızca USDT/);
  } finally {
    await app.close();
  }
});

test("yönetim: bütün stake'ler listesi üye bilgisiyle", async () => {
  const app = await startApp({ simMarket: { supply: "1000000000", poolTokens: "1000000000", reserve: "8500000" }, simTreasury: "1000000", memberFaucet: false });
  try {
    const user = client(app.base);
    const r = await user.post("/api/auth/register", { email: "st@test.dev", name: "Stake Üye", password: "Sifre12345", payoutAddress: "TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf", payoutNetwork: "TRX" });
    const admin = client(app.base);
    await admin.post("/api/auth/login", { email: "admin@test.dev", password: "AdminPass123" });
    await admin.post(`/api/admin/users/${r.data.user.id}/usdt`, { amount: "1000" });
    await user.post("/api/trade/buy", { usdt: "900" });
    const acc = (await user.get("/api/me/account")).data;
    assert.equal((await user.post("/api/staking", { planIndex: 0, amount: String(Math.floor(+acc.balances.MST.available)) })).status, 200);
    assert.equal((await user.get("/api/admin/stakes")).status, 403); // yalnızca yönetici
    const list = (await admin.get("/api/admin/stakes")).data;
    assert.equal(list.length, 1);
    assert.equal(list[0].user.email, "st@test.dev");
    assert.ok(+list[0].dailyReward > 0 && list[0].lockDays > 0);
  } finally {
    await app.close();
  }
});

test("yönetici payı: kurulumda arzın %10'u yöneticide kalır; üyeye ve tüm üyelere (airdrop) gönderilir", async () => {
  const app = await startApp({ simMarket: { supply: "1000000000", poolTokens: "900000000", reserve: "8500000", adminSharePct: "10" }, simTreasury: "1000000", memberFaucet: false });
  try {
    const admin = client(app.base);
    await admin.post("/api/auth/login", { email: "admin@test.dev", password: "AdminPass123" });
    let w = (await admin.get("/api/admin/tokens")).data;
    assert.equal(+w.mst, 100000000);
    assert.equal(+w.initial, 100000000);
    assert.equal(w.sharePct, 10);
    const st = await app.ctx.chain.state();
    assert.equal(st.supply, 1000000000n * 1000000n);
    assert.equal(st.poolTokens, 900000000n * 1000000n);

    const ids = [];
    const users = [];
    for (const [i, a] of ["TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf", "TJCnKsPa7y5okkXvQAidZBzqx3QyQ6sxMW"].entries()) {
      const u = client(app.base);
      const r = await u.post("/api/auth/register", { email: `ad${i}@test.dev`, name: `Üye ${i}`, password: "Sifre12345", payoutAddress: a, payoutNetwork: "TRX" });
      ids.push(r.data.user.id);
      users.push(u);
    }
    assert.equal((await users[0].post("/api/admin/tokens/send", { to: "all", amount: "1" })).status, 403);
    assert.equal((await admin.post("/api/admin/tokens/send", { to: [ids[0]], amount: "0" })).status, 400);
    assert.equal((await admin.post("/api/admin/tokens/send", { to: [999], amount: "5" })).status, 400);
    assert.equal((await admin.post("/api/admin/tokens/send", { to: "all", amount: "60000000" })).status, 400); // 2 × 60M > 100M

    let r = await admin.post("/api/admin/tokens/send", { to: [ids[0]], amount: "5000" });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await admin.post("/api/admin/tokens/send", { to: "all", amount: "1000" });
    assert.equal(r.data.count, 2);
    assert.equal(+r.data.total, 2000);
    assert.equal(+r.data.wallet.mst, 100000000 - 7000);
    assert.equal(+r.data.wallet.sent, 7000);

    const a0 = (await users[0].get("/api/me/account")).data;
    assert.equal(+a0.balances.MST.available, 6000);
    const h = (await users[1].get("/api/me/history")).data;
    assert.ok(h.activity.some((x) => x.kind === "airdrop" && +x.mst === 1000));
    // üye aldığı tokeni stake edebilir; arz değişmez
    assert.equal((await users[0].post("/api/staking", { planIndex: 0, amount: "6000" })).status, 200);
    assert.equal((await app.ctx.chain.state()).supply, 1000000000n * 1000000n);
  } finally {
    await app.close();
  }
});

test("kurulum (sabit arz): toplam arz, likidite ve yönetici payı seçilir", async () => {
  const app = await startApp({ setupDemo: true, simMarket: { supply: "1000000000", poolTokens: "1000000000", reserve: "8500000" } });
  try {
    const admin = client(app.base);
    await admin.post("/api/auth/login", { email: "admin@test.dev", password: "AdminPass123" });
    const input = { name: "Acme Coin", symbol: "ACME", totalSupply: "1000000000", liquidity: "8500000", adminSharePct: "15" };
    assert.equal((await admin.post("/api/admin/setup/prepare", { ...input, adminSharePct: "95" })).status, 400);
    const pre = await admin.post("/api/admin/setup/prepare", input);
    assert.equal(pre.status, 200, JSON.stringify(pre.data));
    const s = pre.data.summary;
    assert.equal(s.pool, true);
    assert.equal(s.adminTokens, 150000000);
    assert.equal(s.poolTokens, 850000000);
    assert.ok(Math.abs(s.startPrice - 0.01) < 1e-12);
    assert.equal((await admin.post("/api/admin/setup/complete", input)).status, 200);
    const w = (await admin.get("/api/admin/tokens")).data;
    assert.equal(+w.mst, 150000000);
    assert.equal(w.sharePct, 15);
    const st = await app.ctx.chain.state();
    assert.equal(st.poolTokens, 850000000n * 1000000n);
    assert.equal(st.reserve, 8500000n * 1000000n);
  } finally {
    await app.close();
  }
});

test("simüle alıcılar: tahtada alıp satar ama üye listesinde, airdrop'ta ve gelirde görünmez", async () => {
  const simbots = require("../src/simbots");
  const app = await startApp({ simMarket: { supply: "1000000000", poolTokens: "1000000000", reserve: "850000" }, simTreasury: "1000000", memberFaucet: false });
  try {
    app.ctx.hiddenUsers = new Set(simbots.BOTS);
    const p0 = (await client(app.base).get("/api/market")).data.price;
    let n = 0;
    for (let i = 0; i < 40; i++) if (await simbots.step(app.ctx)) n++;
    assert.equal(n, 40);
    const m = (await client(app.base).get("/api/market")).data;
    assert.ok(m.trades.length > 0);
    assert.notEqual(m.price, p0);

    const admin = client(app.base);
    await admin.post("/api/auth/login", { email: "admin@test.dev", password: "AdminPass123" });
    assert.equal((await admin.get("/api/config")).data.simBots, true);
    const users = (await admin.get("/api/admin/users")).data;
    assert.ok(!users.some((u) => simbots.BOTS.includes(u.email)));
    const ov = (await admin.get("/api/admin/overview")).data;
    assert.equal(Number(ov.feeIncome), 0);
    assert.equal(ov.trades24h, 0);
    const sim = (await admin.get("/api/admin/simbots")).data;
    assert.equal(sim.bots.length, 3);
    assert.ok(sim.day.trades >= 30);

    // Toplu airdrop simüle alıcılara gitmez
    const user = client(app.base);
    await user.post("/api/auth/register", { email: "u@test.dev", name: "Üye", password: "UyeSifre123", payoutAddress: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin" });
    const before = (await admin.get("/api/admin/tokens")).data;
    if (Number(before.mst) > 0) {
      const r = await admin.post("/api/admin/tokens/send", { to: "all", amount: "10" });
      assert.equal(r.status, 200);
      assert.equal(Number(before.mst) - Number((await admin.get("/api/admin/tokens")).data.mst), 10);
    }
    assert.equal((await client(app.base).get("/api/admin/simbots")).status, 401);
  } finally {
    await app.close();
  }
});
