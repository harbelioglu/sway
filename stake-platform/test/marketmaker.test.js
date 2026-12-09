const test = require("node:test");
const assert = require("node:assert/strict");
const { startApp, registered } = require("./helpers");
const marketMaker = require("../src/marketmaker");

const mmConfig = { enabled: true, email: "", startPrice: "0.1", levels: 4, spreadBps: 60, stepBps: 40, levelQty: "1000", sizeGrowth: 0.5, intervalSec: 5 };

test("piyasa yapıcı kademeleri kurar, alımlardan sonra fiyatla birlikte kayar", async (t) => {
  const app = await startApp({ marketMaker: mmConfig });
  t.after(app.close);
  // Yönetici hesabının USDT'si olsun ki alış kademeleri de kurulsun
  const { ctx } = app;
  const adminId = ctx.db.prepare("SELECT id FROM users WHERE role = 'admin'").get().id;
  require("../src/wallet").faucet(ctx, adminId);

  const r1 = marketMaker.tick(ctx);
  assert.equal(r1.placed, 8);
  const book = (await (await fetch(app.base + "/api/market")).json()).book;
  assert.equal(book.asks[0].price, "0.1003");
  assert.equal(book.bids[0].price, "0.0997");
  assert.equal(marketMaker.tick(ctx).placed, 0, "değişiklik yoksa yeniden emir girmez");

  const user = await registered(app.base, "alici@test.dev");
  await user.post("/api/wallet/faucet");
  const buy = await user.post("/api/orders", { side: "buy", type: "market", quote: "300" });
  assert.equal(buy.status, 200, JSON.stringify(buy.data));
  const r2 = marketMaker.tick(ctx);
  assert.ok(Number(r2.ref) > 0.1003, r2.ref);
  const after = (await (await fetch(app.base + "/api/market")).json()).book;
  assert.ok(Number(after.bids[0].price) > 0.0997 && Number(after.asks[0].price) > Number(after.bids[0].price));

  const audit = require("../src/ledger").audit(ctx);
  assert.ok(audit.USDT.ok && audit.TOKEN.ok);
});
