const test = require("node:test");
const assert = require("node:assert/strict");
const { startApp, registered, adminClient } = require("./helpers");

async function setup(t) {
  const app = await startApp({ fees: { makerBps: 10, takerBps: 20, withdraw: { USDT: "1", TOKEN: "10" } } });
  t.after(app.close);
  const admin = await adminClient(app.base);
  const buyer = await registered(app.base, "buyer@test.dev");
  await buyer.post("/api/wallet/faucet"); // 1000 USDT
  return { app, admin, buyer };
}
const bal = async (c) => (await c.get("/api/me/balances")).data;

test("limit satış + piyasa alış eşleşir, ücretler doğru kesilir", async (t) => {
  const { app, admin, buyer } = await setup(t);
  const sell = await admin.post("/api/orders", { side: "sell", type: "limit", price: "0.1", qty: "5000" });
  assert.equal(sell.status, 200, JSON.stringify(sell.data));
  assert.equal(sell.data.order.status, "open");

  const buy = await buyer.post("/api/orders", { side: "buy", type: "market", quote: "100" });
  assert.equal(buy.status, 200, JSON.stringify(buy.data));
  assert.equal(buy.data.order.filled, "1000");
  assert.equal(buy.data.order.status, "filled");

  const b = await bal(buyer);
  assert.equal(b.USDT.available, "900");
  assert.equal(b.TOKEN.available, "998"); // 1000 - %0,2 alıcı (taker) ücreti

  const book = (await buyer.get("/api/market")).data;
  assert.deepEqual(book.book.asks[0], { price: "0.1", qty: "4000", orders: 1 });
  assert.equal(book.ticker.last, "0.1");

  const audit = (await admin.get("/api/admin/overview")).data.audit;
  assert.ok(audit.USDT.ok && audit.TOKEN.ok, JSON.stringify(audit));
  assert.equal((await admin.get("/api/admin/overview")).data.accounts.fees.TOKEN.available, "2");
  void app;
});

test("limit alış daha iyi fiyattan dolarsa fazla kilit iade edilir; kalan defterde bekler", async (t) => {
  const { admin, buyer } = await setup(t);
  await admin.post("/api/orders", { side: "sell", type: "limit", price: "0.1", qty: "1000" });
  const r = await buyer.post("/api/orders", { side: "buy", type: "limit", price: "0.12", qty: "2000" });
  assert.equal(r.data.order.status, "open");
  assert.equal(r.data.order.filled, "1000");
  const b = await bal(buyer);
  // 1000 * 0.1 ödendi, kalan 1000 * 0.12 = 120 kilitli
  assert.equal(b.USDT.locked, "120"); // fazla kilit hemen serbest bırakılır
  assert.equal(b.USDT.available, "780");

  const orders = (await buyer.get("/api/orders")).data;
  assert.equal(orders.length, 1);
  const c = await buyer.del(`/api/orders/${orders[0].id}`);
  assert.equal(c.status, 200);
  const after = await bal(buyer);
  assert.equal(after.USDT.locked, "0");
  assert.equal(after.USDT.available, "900");
});

test("fiyat-zaman önceliği ve kendi emriyle eşleşmeme", async (t) => {
  const { app, admin, buyer } = await setup(t);
  const other = await registered(app.base, "seller2@test.dev");
  await admin.post("/api/orders", { side: "sell", type: "limit", price: "0.11", qty: "100" }); // önce ama pahalı
  await admin.transfer?.();
  // ikinci satıcıya token ver
  await buyer.post("/api/orders", { side: "buy", type: "limit", price: "0.05", qty: "10" }); // eşleşmeyecek alış
  const s = await other.post("/api/orders", { side: "sell", type: "limit", price: "0.1", qty: "50" });
  assert.equal(s.status, 400); // bakiyesi yok
  await admin.post("/api/orders", { side: "sell", type: "limit", price: "0.1", qty: "100" });
  const r = await buyer.post("/api/orders", { side: "buy", type: "limit", price: "0.11", qty: "150" });
  assert.equal(r.data.trades[0].price, "0.1");
  assert.equal(r.data.trades[1].price, "0.11");

  // admin kendi alış emrine satış yapsa da kendi emriyle eşleşmez
  await admin.post("/api/orders", { side: "sell", type: "limit", price: "0.2", qty: "10" });
  const selfBuy = await admin.raw("POST", "/api/orders", { side: "buy", type: "market", quote: "1" });
  assert.equal(selfBuy.status, 400);
});

test("başka kullanıcının emrini iptal edemez; yetersiz bakiye reddedilir", async (t) => {
  const { admin, buyer } = await setup(t);
  const s = await admin.post("/api/orders", { side: "sell", type: "limit", price: "0.1", qty: "100" });
  assert.equal((await buyer.del(`/api/orders/${s.data.order.id}`)).status, 404);
  const tooMuch = await buyer.post("/api/orders", { side: "buy", type: "limit", price: "1", qty: "5000" });
  assert.equal(tooMuch.status, 400);
  assert.equal((await bal(buyer)).USDT.available, "1000");
  const badInput = await buyer.post("/api/orders", { side: "buy", type: "limit", price: "0.1234567", qty: "10" });
  assert.equal(badInput.status, 400);
});
