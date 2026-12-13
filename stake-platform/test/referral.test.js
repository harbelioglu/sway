// Referans: davetle gelen üyenin ilk alımında, basılan MST'nin %10'u davet edene kilitli stake olur.
const test = require("node:test");
const assert = require("node:assert/strict");
const { startApp, registered, adminClient } = require("./helpers");
const C = require("../src/chain/curve");

const DAY = 86400;
const acct = async (c) => (await c.get("/api/me/account")).data;

test("davet kodu: geçersiz kodla hesap açılmaz, kendi kodu ve davet listesi görünür", async (t) => {
  const app = await startApp();
  t.after(app.close);
  const ali = await registered(app.base, "ali@test.dev", "Ali Kaya");
  const r = (await ali.get("/api/me/referrals")).data;
  assert.match(r.code, /^[A-Z2-9]{8}$/);
  assert.equal(r.bonusPct, 10);
  assert.deepEqual(r.invited, []);
  assert.equal((await ali.get("/api/me/referrals")).data.code, r.code); // kod kalıcı

  await assert.rejects(registered(app.base, "x@test.dev", "Xavi Test", "YANLIS99"), /Davet kodu bulunamadı/);
  const veli = await registered(app.base, "veli@test.dev", "Veli Demir Çelik", r.code.toLowerCase());
  const list = (await ali.get("/api/me/referrals")).data.invited;
  assert.equal(list.length, 1);
  assert.equal(list[0].name, "Veli Ç."); // ad gizlenir
  assert.equal(list[0].bonus, null); // henüz alım yok
  void veli;
});

test("ilk alımda davet edene %10 kilitli stake; ikinci alımda yok; vade dolmadan bozdurulamaz", async (t) => {
  const app = await startApp();
  t.after(app.close);
  const admin = await adminClient(app.base);
  const ali = await registered(app.base, "ali@test.dev", "Ali Kaya");
  const code = (await ali.get("/api/me/referrals")).data.code;
  const veli = await registered(app.base, "veli@test.dev", "Veli Demir", code);
  await veli.post("/api/wallet/faucet");

  const b1 = await veli.post("/api/trade/buy", { usdt: "500" });
  assert.equal(b1.status, 200, JSON.stringify(b1.data));
  const bonus = C.fromUnits((C.toUnits(b1.data.received) * 1000n) / 10000n);
  let a = await acct(ali);
  assert.equal(a.staking.positions.length, 1);
  const p = a.staking.positions[0];
  assert.equal(p.amount, bonus);
  assert.equal(p.referral, true);
  assert.equal(p.canUnstake, false);
  assert.equal(p.unlockAt - p.startedAt, 90 * DAY);
  assert.equal(a.balances.MST.total, "0"); // cüzdana değil, stake'e eklenir

  const r = (await ali.get("/api/me/referrals")).data;
  assert.equal(r.invited[0].bonus, bonus);
  assert.equal(r.totalBonus, bonus);
  const hist = (await ali.get("/api/me/history")).data.activity;
  assert.equal(hist[0].kind, "referral");

  // İkinci alım ödül vermez
  await veli.post("/api/trade/buy", { usdt: "200" });
  assert.equal((await acct(ali)).staking.positions.length, 1);

  // Vade dolmadan bozdurulamaz; ödülü çekilebilir
  app.clock.t += 10 * DAY;
  const u = await ali.post(`/api/staking/${p.address}/unstake`);
  assert.equal(u.status, 400);
  assert.match(u.data.error, /bozdurulamaz/);
  const c = await ali.post(`/api/staking/${p.address}/claim`, { mode: "token" });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  assert.ok(Math.abs(Number(c.data.reward) - Number(bonus) * 0.1) < 1e-5);

  // Vade dolunca serbest
  app.clock.t += 81 * DAY;
  const u2 = await ali.post(`/api/staking/${p.address}/unstake`);
  assert.equal(u2.status, 200, JSON.stringify(u2.data));
  assert.equal((await acct(ali)).staking.positions.length, 0);

  const ov = (await admin.get("/api/admin/overview")).data;
  assert.deepEqual(ov.referrals, { invited: 1, rewarded: 1, bonus });
  const users = (await admin.get("/api/admin/users")).data;
  assert.equal(users.find((x) => x.email === "veli@test.dev").referredBy, "ali@test.dev");
  assert.equal(users.find((x) => x.email === "ali@test.dev").invited, 1);
  const refs = (await admin.get("/api/admin/referrals")).data;
  assert.equal(refs.length, 1);
  assert.equal(refs[0].referrer.email, "ali@test.dev");
  assert.equal(refs[0].invited.email, "veli@test.dev");
  assert.equal(refs[0].bonus, bonus);
  assert.equal((await ali.get("/api/admin/referrals")).status, 403);
});
