// Üye adresleri üzerinden Solana programı (taklit) ile alım, satım, stake ve çekim akışı.
const test = require("node:test");
const assert = require("node:assert/strict");
const { startApp, registered, adminClient } = require("./helpers");
const C = require("../src/chain/curve");

const DAY = 86400;
const num = Number;

async function setup(t) {
  const app = await startApp();
  t.after(app.close);
  const admin = await adminClient(app.base);
  const user = await registered(app.base, "uye@test.dev");
  await user.post("/api/wallet/faucet"); // 1000 test USDT üyenin adresine
  return { app, admin, user };
}
const acct = async (c) => (await c.get("/api/me/account")).data;

test("her üyenin kendi Solana adresi var; bakiye o adresteki USDT", async (t) => {
  const { app, user } = await setup(t);
  const other = await registered(app.base, "diger@test.dev");
  const a = await acct(user), b = await acct(other);
  assert.match(a.address, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  assert.notEqual(a.address, b.address);
  assert.equal(num(a.balances.USDT.total), 1000);
  assert.equal(num(b.balances.USDT.total), 0);
  // Adres kalıcıdır
  assert.equal((await acct(user)).address, a.address);
});

test("alımda MST basılır, USDT kasaya ve ücret hesabına gider; fiyat yükselir", async (t) => {
  const { app, user, admin } = await setup(t);
  const m0 = (await user.get("/api/market")).data;
  assert.equal(m0.price, 0.1);
  const st = { reserve: BigInt(m0.curve.reserve), supply: BigInt(m0.curve.supply), virtualSupply: BigInt(m0.curve.virtualSupply), feeBps: m0.curve.feeBps };
  const q = C.quoteBuy(st, C.toUnits("500"));

  const r = await user.post("/api/trade/buy", { usdt: "500" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.received, C.fromUnits(q.tokens)); // tahminle birebir
  const m1 = (await user.get("/api/market")).data;
  assert.ok(m1.price > 0.1 && m1.price < 0.1002, String(m1.price)); // ~%0,1 oynar
  assert.equal(num(m1.supply), 100000 + num(r.data.received));
  assert.equal(num(m1.reserve), 9900 + 495);
  const a = await acct(user);
  assert.equal(num(a.balances.USDT.total), 500);
  assert.equal(num(a.balances.MST.total), num(r.data.received));
  const ov = (await admin.get("/api/admin/overview")).data;
  assert.equal(num(ov.feeIncome), 5);

  // Bakiyeden fazlası alınamaz
  assert.equal((await user.post("/api/trade/buy", { usdt: "600" })).status, 400);
  void app;
});

test("satımda MST yakılır, USDT kasadan üyeye döner; fiyat düşer", async (t) => {
  const { user } = await setup(t);
  const b = await user.post("/api/trade/buy", { usdt: "500" });
  const before = (await user.get("/api/market")).data;
  const s = await user.post("/api/trade/sell", { mst: "1000" });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  const after = (await user.get("/api/market")).data;
  assert.ok(after.price < before.price);
  assert.equal(num(after.supply), num(before.supply) - 1000);
  const a = await acct(user);
  assert.equal(a.balances.MST.total, C.fromUnits(C.toUnits(b.data.received) - C.toUnits("1000")));
  assert.ok(num(a.balances.USDT.total) > 500 + 98 && num(a.balances.USDT.total) < 500 + 100);
  assert.equal((await user.post("/api/trade/sell", { mst: "999999" })).status, 400);
  // Geçmiş ve grafik
  const h = (await user.get("/api/me/history")).data;
  assert.deepEqual(h.activity.map((x) => x.kind), ["sell", "buy", "faucet"]);
  assert.equal(after.trades.length, 2);
});

test("stake: günlük %1 ödül, ödülü çek / stake'e ekle / USDT olarak al, vadeden önce bitirince %45 kesinti", async (t) => {
  const { app, user, admin } = await setup(t);
  await user.post("/api/trade/buy", { usdt: "600" });
  const plans = (await user.get("/api/market")).data.plans;
  assert.deepEqual(plans[0], { index: 0, lockDays: 90, dailyPct: 1, earlyPenaltyPct: 45, minAmount: "100", active: true });
  assert.equal((await user.post("/api/staking", { planIndex: 0, amount: "50" })).status, 400); // en az 100
  const s = await user.post("/api/staking", { planIndex: 0, amount: "1000" });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  let a = await acct(user);
  const pos = a.staking.positions[0];
  assert.equal(num(pos.amount), 1000);
  assert.equal(num(pos.dailyReward), 10);

  app.clock.t += 2 * DAY;
  a = await acct(user);
  assert.equal(num(a.staking.positions[0].pendingReward), 20);
  const mstBefore = num(a.balances.MST.total);
  const c = await user.post(`/api/staking/${pos.address}/claim`, { mode: "token" });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  assert.equal(num(c.data.reward), 20);
  assert.equal(num((await acct(user)).balances.MST.total), mstBefore + 20);
  assert.equal((await user.post(`/api/staking/${pos.address}/claim`, {})).status, 400); // ödül kalmadı

  app.clock.t += DAY;
  const cp = await user.post(`/api/staking/${pos.address}/claim`, { mode: "compound" });
  assert.equal(num(cp.data.reward), 10);
  assert.equal(num((await acct(user)).staking.positions[0].amount), 1010);

  app.clock.t += DAY;
  const usdtBefore = num((await acct(user)).balances.USDT.total);
  const cu = await user.post(`/api/staking/${pos.address}/claim`, { mode: "usdt" });
  assert.equal(cu.status, 200, JSON.stringify(cu.data));
  assert.ok(num((await acct(user)).balances.USDT.total) > usdtBefore + 0.9);

  // Yönetim: üye başına stake ve günlük ödül
  const users = (await admin.get("/api/admin/users")).data;
  const u = users.find((x) => x.email === "uye@test.dev");
  assert.equal(num(u.staking.staked), 1010);
  assert.equal(num(u.staking.dailyReward), 10.1);

  // Vadeden önce bitir: %45 yakılır, ödül yok
  const mst0 = num((await acct(user)).balances.MST.total);
  const un = await user.post(`/api/staking/${pos.address}/unstake`);
  assert.equal(un.status, 200, JSON.stringify(un.data));
  assert.equal(num(un.data.returned), 555.5);
  a = await acct(user);
  assert.equal(num(a.balances.MST.total), mst0 + 555.5);
  assert.equal(a.staking.positions.length, 0);
});

test("vade dolunca stake + 90 günlük ödül birlikte döner, ödül vadede durur", async (t) => {
  const { app, user } = await setup(t);
  await user.post("/api/trade/buy", { usdt: "200" });
  await user.post("/api/staking", { planIndex: 0, amount: "1000" });
  const pos = (await acct(user)).staking.positions[0];
  app.clock.t += 120 * DAY;
  const a = await acct(user);
  assert.equal(num(a.staking.positions[0].pendingReward), 900);
  assert.equal(a.staking.positions[0].matured, true);
  const un = await user.post(`/api/staking/${pos.address}/unstake`);
  assert.equal(num(un.data.returned), 1900);
});

test("başkasının stake'ine dokunulamaz", async (t) => {
  const { app, user } = await setup(t);
  await user.post("/api/trade/buy", { usdt: "200" });
  await user.post("/api/staking", { planIndex: 0, amount: "1000" });
  const pos = (await acct(user)).staking.positions[0];
  const other = await registered(app.base, "x@test.dev");
  assert.equal((await other.post(`/api/staking/${pos.address}/unstake`)).status, 404);
  assert.equal((await other.post(`/api/staking/${pos.address}/claim`, {})).status, 404);
});

test("çekim: üye adres ve tutar yazar, bakiye ayrılır; yönetici onaylayınca para dış adrese gider", async (t) => {
  const { user, admin } = await setup(t);
  const dest = (await user.get("/api/auth/me")).data.user.payoutAddress;
  assert.ok(dest);
  // Kayıtlı adres dışındaki bir adrese çekim yapılamaz
  assert.equal((await user.post("/api/payouts", { asset: "USDT", amount: "100", address: "5dXCDxqj97jfjErenaM71WQKXiEY682YBocM7ZJzaiq2" })).status, 400);
  assert.equal((await user.post("/api/payouts", { asset: "USDT", amount: "2000", address: dest })).status, 400);
  assert.equal((await user.post("/api/payouts", { asset: "USDT", amount: "1", address: dest })).status, 400); // en az 5
  const r = await user.post("/api/payouts", { asset: "USDT", amount: "300", address: dest });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  let a = await acct(user);
  assert.equal(num(a.balances.USDT.total), 1000);
  assert.equal(num(a.balances.USDT.available), 700);
  // Bekleyen çekimdeki para alımda kullanılamaz
  assert.equal((await user.post("/api/trade/buy", { usdt: "800" })).status, 400);

  const list = (await admin.get("/api/admin/payouts")).data;
  assert.equal(list[0].status, "pending");
  assert.equal(list[0].from, a.address);
  const ok = await admin.post(`/api/admin/payouts/${r.data.id}`, { approve: true });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.status, "sent");
  a = await acct(user);
  assert.equal(num(a.balances.USDT.total), 700);
  assert.equal(num(a.balances.USDT.available), 700);
  // Aynı talep ikinci kez gönderilemez
  assert.equal((await admin.post(`/api/admin/payouts/${r.data.id}`, { approve: true })).status, 400);
  const h = (await user.get("/api/me/history")).data;
  assert.equal(h.payouts[0].status, "sent");
  assert.ok(h.payouts[0].signature);
});

test("çekim reddi ve üyenin kendi iptali bakiyeyi serbest bırakır", async (t) => {
  const { user, admin } = await setup(t);
  const dest = (await user.get("/api/auth/me")).data.user.payoutAddress;
  const r1 = await user.post("/api/payouts", { asset: "USDT", amount: "100", address: dest });
  const r2 = await user.post("/api/payouts", { asset: "USDT", amount: "200", address: dest });
  assert.equal(num((await acct(user)).balances.USDT.available), 700);
  assert.equal((await admin.post(`/api/admin/payouts/${r1.data.id}`, { approve: false })).data.status, "rejected");
  assert.equal((await user.del(`/api/payouts/${r2.data.id}`)).status, 200);
  const a = await acct(user);
  assert.equal(num(a.balances.USDT.available), 1000);
  assert.equal(num(a.balances.USDT.total), 1000);
});

test("yönetim özeti: kasa, ücret geliri, üyelerin toplam bakiyesi ve stake", async (t) => {
  const { app, user, admin } = await setup(t);
  await user.post("/api/trade/buy", { usdt: "500" });
  await user.post("/api/staking", { planIndex: 0, amount: "1000" });
  await (await registered(app.base, "b@test.dev")).post("/api/wallet/faucet");
  const ov = (await admin.get("/api/admin/overview")).data;
  assert.equal(num(ov.pool.reserve), 9900 + 495);
  assert.equal(num(ov.members.usdt), 1500);
  assert.equal(ov.members.count, 2);
  assert.equal(num(ov.staking.staked), 1000);
  assert.equal(num(ov.staking.dailyReward), 10);
  assert.equal(ov.staking.stakers, 1);
  assert.equal((await user.get("/api/admin/payouts")).status, 403);
  assert.equal((await user.get(`/api/admin/users/1/stakes`)).status, 403);
});
