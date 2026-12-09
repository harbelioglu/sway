const test = require("node:test");
const assert = require("node:assert/strict");
const { startApp, registered, adminClient } = require("./helpers");

const DAY = 86400;

async function setup(t) {
  const app = await startApp();
  t.after(app.close);
  const admin = await adminClient(app.base);
  const user = await registered(app.base, "staker@test.dev");
  await user.post("/api/wallet/faucet");
  await admin.post("/api/orders", { side: "sell", type: "limit", price: "0.1", qty: "100000" });
  await user.post("/api/orders", { side: "buy", type: "market", quote: "500" }); // ~4990 TOKEN
  // Varsayılan planların hepsi kilitli; kilitsiz plan mantığını test etmek için yönetici bir tane ekler.
  await admin.post("/api/admin/plans", { name: "Esnek", dailyPct: 0.5, lockDays: 0, earlyPenaltyPct: 0, minAmount: "10" });
  const plans = (await user.get("/api/staking/plans")).data;
  return { app, admin, user, plans, flex: plans.find((p) => p.lockDays === 0), d30: plans.find((p) => p.lockDays === 30) };
}
const num = (s) => Number(s);

test("esnek planda ödül birikir, token / USDT / compound olarak çekilir", async (t) => {
  const { app, admin, user, flex } = await setup(t);
  // Ödülü USDT'ye çevirebilmek için defterde alış emri olmalı
  await admin.post("/api/wallet/faucet");
  await admin.post("/api/orders", { side: "buy", type: "limit", price: "0.09", qty: "10000" });

  const s = await user.post("/api/staking", { planId: flex.id, amount: "1000" });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  app.clock.t += 10 * DAY;
  let ov = (await user.get("/api/staking")).data;
  assert.equal(ov.stakes[0].accrued, "50"); // günlük %0,5 × 10 gün
  assert.equal(ov.stakes[0].dailyPct, 0.5);

  const c1 = await user.post(`/api/staking/${s.data.id}/claim`, { mode: "token" });
  assert.equal(c1.data.paid, "50");

  app.clock.t += 10 * DAY;
  const c2 = await user.post(`/api/staking/${s.data.id}/claim`, { mode: "compound" });
  assert.equal(c2.data.paid, "50");
  ov = (await user.get("/api/staking")).data;
  assert.equal(ov.stakes[0].amount, "1050");

  app.clock.t += 10 * DAY;
  const c3 = await user.post(`/api/staking/${s.data.id}/claim`, { mode: "usdt" });
  assert.equal(c3.status, 200, JSON.stringify(c3.data));
  assert.equal(c3.data.paid, "52.5");
  assert.equal(c3.data.sold.qty, "52.5");
  assert.equal(c3.data.sold.usdt, "4.725"); // 52.5 * 0.09

  const audit = (await admin.get("/api/admin/overview")).data.audit;
  assert.ok(audit.USDT.ok && audit.TOKEN.ok, JSON.stringify(audit));
});

test("kilitli planda erken çıkış cezası ve ödül yanması; vade sonunda tam iade + ödül", async (t) => {
  const { app, user, d30 } = await setup(t);
  const before = num((await user.get("/api/me/balances")).data.TOKEN.available);
  const a = await user.post("/api/staking", { planId: d30.id, amount: "1000" });
  const b = await user.post("/api/staking", { planId: d30.id, amount: "1000" });

  app.clock.t += 10 * DAY;
  const early = await user.post(`/api/staking/${a.data.id}/unstake`);
  assert.equal(early.data.penalty, "100");
  assert.equal(early.data.returned, "900");
  assert.equal(early.data.reward, "0");

  app.clock.t += 20 * DAY;
  const done = await user.post(`/api/staking/${b.data.id}/unstake`);
  assert.equal(done.data.penalty, "0");
  assert.equal(done.data.returned, "1000");
  assert.equal(done.data.reward, "225"); // 1000 × günlük %0,75 × 30 gün

  const after = num((await user.get("/api/me/balances")).data.TOKEN.available);
  assert.equal(Math.round((after - before) * 1e6) / 1e6, Math.round((-100 + num(done.data.reward)) * 1e6) / 1e6);
  assert.equal((await user.post(`/api/staking/${b.data.id}/claim`, { mode: "token" })).status, 400);
});

test("ödül havuzu yetersizse kısmi ödeme; ana paraya dokunulmaz; plan alt sınırı", async (t) => {
  const { app, admin, user, flex, d30 } = await setup(t);
  await admin.post("/api/admin/rewards/withdraw", { amount: "99990" }); // havuzda 10 kaldı
  assert.equal((await user.post("/api/staking", { planId: d30.id, amount: "50" })).status, 400); // en az 100
  const s = await user.post("/api/staking", { planId: flex.id, amount: "1000" });
  app.clock.t += 10 * DAY;
  const c = await user.post(`/api/staking/${s.data.id}/claim`, { mode: "token" });
  assert.equal(c.data.paid, "10");
  assert.equal((await user.post(`/api/staking/${s.data.id}/claim`, { mode: "token" })).status, 400);
  const u = await user.post(`/api/staking/${s.data.id}/unstake`);
  assert.equal(u.data.returned, "1000");
  assert.equal(u.data.forfeited, "40"); // 50 birikti, 10 ödendi
});

test("varsayılan planlar günlük oranla tanımlı ve hepsi kilitli: %0,75 / %1 / %1,5", async (t) => {
  const app = await startApp();
  t.after(app.close);
  const admin = await adminClient(app.base);
  const plans = (await admin.get("/api/staking/plans")).data;
  assert.deepEqual(plans.map((p) => p.dailyPct), [0.75, 1, 1.5]);
  assert.ok(plans.every((p) => p.lockDays > 0));
  assert.equal((await admin.post("/api/admin/plans", { name: "Aşırı", dailyPct: 11, lockDays: 1 })).status, 400);
});

test("başkasının stake'ine dokunamaz; plan güncellemesi mevcut stake'i etkilemez", async (t) => {
  const { app, admin, user, flex } = await setup(t);
  const s = await user.post("/api/staking", { planId: flex.id, amount: "100" });
  const other = await registered(app.base, "other@test.dev");
  assert.equal((await other.post(`/api/staking/${s.data.id}/unstake`)).status, 404);
  assert.equal((await admin.patch(`/api/admin/plans/${flex.id}`, { dailyPct: 3 })).status, 200);
  assert.equal((await user.get("/api/staking/plans")).data.find((p) => p.id === flex.id).dailyPct, 3);
  app.clock.t += 10 * DAY;
  assert.equal((await user.get("/api/staking")).data.stakes[0].accrued, "5"); // eski oran: günlük %0,5
});
