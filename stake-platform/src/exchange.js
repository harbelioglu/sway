// TOKEN/USDT emir defteri ve eşleştirme motoru (fiyat-zaman önceliği).
// Fiyat: 1 TOKEN'ın USDT birimi cinsinden değeri. Tutar (quote) = miktar * fiyat / UNIT.
const { tx } = require("./db");
const { bad, notFound } = require("./errors");
const { UNIT, BPS, toUnits, fromUnits, mulDiv } = require("./money");
const { move } = require("./ledger");
const { systemIds } = require("./system");

const lockAsset = (side) => (side === "buy" ? "USDT" : "TOKEN");

function parseOrderInput(ctx, { side, type, price, qty, quote }) {
  if (side !== "buy" && side !== "sell") throw bad("Emir yönü 'buy' veya 'sell' olmalı.");
  if (type !== "limit" && type !== "market") throw bad("Emir tipi 'limit' veya 'market' olmalı.");
  const minQty = toUnits(ctx.config.minOrderQty);
  const out = { side, type, price: null, qty: null, quoteBudget: null };
  if (type === "limit") {
    out.price = toUnits(price, "Fiyat");
    out.qty = toUnits(qty, "Miktar");
    if (out.price <= 0) throw bad("Fiyat sıfırdan büyük olmalı.");
  } else if (side === "buy") {
    out.quoteBudget = toUnits(quote, "Tutar");
    if (out.quoteBudget <= 0) throw bad("Harcanacak USDT tutarını girin.");
  } else {
    out.qty = toUnits(qty, "Miktar");
  }
  if (out.qty !== null && out.qty < minQty) throw bad(`En az ${ctx.config.minOrderQty} ${ctx.config.token.symbol} girin.`);
  return out;
}

function bestMaker(ctx, order) {
  if (order.side === "buy") {
    return ctx.db
      .prepare(
        `SELECT * FROM orders WHERE status = 'open' AND side = 'sell' AND user_id != ?
         AND (? IS NULL OR price <= ?) ORDER BY price ASC, id ASC LIMIT 1`
      )
      .get(order.user_id, order.price, order.price);
  }
  return ctx.db
    .prepare(
      `SELECT * FROM orders WHERE status = 'open' AND side = 'buy' AND user_id != ?
       AND (? IS NULL OR price >= ?) ORDER BY price DESC, id ASC LIMIT 1`
    )
    .get(order.user_id, order.price, order.price);
}

function saveOrder(ctx, o) {
  ctx.db
    .prepare("UPDATE orders SET filled = ?, quote_filled = ?, locked = ?, status = ?, updated_at = ? WHERE id = ?")
    .run(o.filled, o.quote_filled, o.locked, o.status, ctx.now(), o.id);
}

/** Emir kapandığında (dolduğunda veya iptal edildiğinde) kilitli kalan bakiyeyi serbest bırakır. */
function closeOrder(ctx, o, status) {
  if (o.locked > 0) {
    move(ctx, o.user_id, lockAsset(o.side), o.locked, -o.locked, "order_release", "order", o.id);
    o.locked = 0;
  }
  o.status = status;
  saveOrder(ctx, o);
}

function settle(ctx, taker, maker, qty, price) {
  const fees = ctx.config.fees;
  const buy = taker.side === "buy" ? taker : maker;
  const sell = taker.side === "sell" ? taker : maker;
  const quote = mulDiv(qty, price, UNIT);
  const buyerFee = mulDiv(qty, buy === taker ? fees.takerBps : fees.makerBps, BPS);
  const sellerFee = mulDiv(quote, sell === taker ? fees.takerBps : fees.makerBps, BPS);
  const feeAcc = systemIds(ctx).fees;

  const { lastInsertRowid } = ctx.db
    .prepare(
      `INSERT INTO trades (buy_order_id, sell_order_id, buyer_id, seller_id, taker_side, price, qty, quote,
       buyer_fee, seller_fee, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(buy.id, sell.id, buy.user_id, sell.user_id, taker.side, price, qty, quote, buyerFee, sellerFee, ctx.now());
  const tradeId = Number(lastInsertRowid);

  // Alıcı: kilitli USDT'den öder, TOKEN alır (ücret düşülerek)
  move(ctx, buy.user_id, "USDT", 0, -quote, "trade", "trade", tradeId);
  move(ctx, buy.user_id, "TOKEN", qty - buyerFee, 0, "trade", "trade", tradeId);
  // Satıcı: kilitli TOKEN'dan verir, USDT alır (ücret düşülerek)
  move(ctx, sell.user_id, "TOKEN", 0, -qty, "trade", "trade", tradeId);
  move(ctx, sell.user_id, "USDT", quote - sellerFee, 0, "trade", "trade", tradeId);
  if (buyerFee) move(ctx, feeAcc, "TOKEN", buyerFee, 0, "trade_fee", "trade", tradeId);
  if (sellerFee) move(ctx, feeAcc, "USDT", sellerFee, 0, "trade_fee", "trade", tradeId);

  buy.locked -= quote;
  sell.locked -= qty;
  for (const o of [buy, sell]) {
    o.filled += qty;
    o.quote_filled += quote;
  }
  // Limit alış daha iyi fiyattan dolduysa, kalan miktar için gerekenden fazla kilitli USDT'yi hemen serbest bırak
  if (buy.type === "limit") {
    const need = mulDiv(buy.qty - buy.filled, buy.price, UNIT, true);
    if (buy.locked > need) {
      move(ctx, buy.user_id, "USDT", buy.locked - need, need - buy.locked, "order_release", "order", buy.id);
      buy.locked = need;
    }
  }
  if (maker.filled === maker.qty) closeOrder(ctx, maker, "filled");
  else saveOrder(ctx, maker);
  return { id: tradeId, price, qty, quote };
}

/** Emri kaydeder, karşı emirlerle eşleştirir. Limit emrin kalanı deftere yazılır. */
function placeOrder(ctx, userId, input) {
  const p = parseOrderInput(ctx, input);
  return tx(ctx.db, () => {
    const now = ctx.now();
    let lock;
    if (p.side === "sell") lock = p.qty;
    else lock = p.type === "limit" ? mulDiv(p.qty, p.price, UNIT, true) : p.quoteBudget;
    if (lock <= 0) throw bad("Emir tutarı çok küçük.");

    const { lastInsertRowid } = ctx.db
      .prepare(
        `INSERT INTO orders (user_id, side, type, price, qty, quote_budget, locked, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`
      )
      .run(userId, p.side, p.type, p.price, p.qty, p.quoteBudget, lock, now, now);
    const order = ctx.db.prepare("SELECT * FROM orders WHERE id = ?").get(Number(lastInsertRowid));
    move(ctx, userId, lockAsset(p.side), -lock, lock, "order_lock", "order", order.id);

    const trades = [];
    for (;;) {
      const maker = bestMaker(ctx, order);
      if (!maker) break;
      const makerLeft = maker.qty - maker.filled;
      const qty =
        order.type === "market" && order.side === "buy"
          ? Math.min(makerLeft, mulDiv(order.quote_budget - order.quote_filled, UNIT, maker.price))
          : Math.min(order.qty - order.filled, makerLeft);
      if (qty <= 0 || mulDiv(qty, maker.price, UNIT) === 0) break;
      trades.push(settle(ctx, order, maker, qty, maker.price));
      if (order.qty !== null && order.filled === order.qty) break;
    }

    if (order.type === "limit" && order.filled < order.qty) saveOrder(ctx, order);
    else if (order.type === "market" && order.filled === 0) {
      closeOrder(ctx, order, "cancelled");
      throw bad("Defterde karşı emir yok, piyasa emri gerçekleşmedi.");
    } else closeOrder(ctx, order, order.qty === null || order.filled === order.qty ? "filled" : "cancelled");

    return { order: fmtOrder(ctx.db.prepare("SELECT * FROM orders WHERE id = ?").get(order.id)), trades: trades.map(fmtTrade) };
  });
}

function cancelOrder(ctx, userId, orderId) {
  return tx(ctx.db, () => {
    const o = ctx.db.prepare("SELECT * FROM orders WHERE id = ? AND user_id = ?").get(orderId, userId);
    if (!o) throw notFound("Emir bulunamadı.");
    if (o.status !== "open") throw bad("Bu emir artık açık değil.");
    closeOrder(ctx, o, "cancelled");
    return fmtOrder(o);
  });
}

function fmtOrder(o) {
  return {
    id: o.id,
    side: o.side,
    type: o.type,
    price: o.price === null ? null : fromUnits(o.price),
    qty: o.qty === null ? null : fromUnits(o.qty),
    quoteBudget: o.quote_budget === null ? null : fromUnits(o.quote_budget),
    filled: fromUnits(o.filled),
    quoteFilled: fromUnits(o.quote_filled),
    avgPrice: o.filled ? fromUnits(mulDiv(o.quote_filled, UNIT, o.filled)) : null,
    status: o.status,
    createdAt: o.created_at,
  };
}

const fmtTrade = (t) => ({
  id: t.id,
  price: fromUnits(t.price),
  qty: fromUnits(t.qty),
  quote: fromUnits(t.quote),
  side: t.taker_side ?? t.side,
  createdAt: t.created_at,
});

function orderBook(ctx, depth = 15) {
  const levels = (side, dir) =>
    ctx.db
      .prepare(
        `SELECT price, SUM(qty - filled) AS qty, COUNT(*) AS n FROM orders
         WHERE status = 'open' AND side = ? GROUP BY price ORDER BY price ${dir} LIMIT ?`
      )
      .all(side, depth)
      .map((l) => ({ price: fromUnits(l.price), qty: fromUnits(l.qty), orders: l.n }));
  return { asks: levels("sell", "ASC"), bids: levels("buy", "DESC") };
}

function ticker(ctx) {
  const now = ctx.now();
  const last = ctx.db.prepare("SELECT price FROM trades ORDER BY id DESC LIMIT 1").get();
  const day = ctx.db
    .prepare(
      `SELECT MIN(price) AS low, MAX(price) AS high, COALESCE(SUM(qty), 0) AS vol, COALESCE(SUM(quote), 0) AS quoteVol,
       (SELECT price FROM trades WHERE created_at >= ? ORDER BY id ASC LIMIT 1) AS open
       FROM trades WHERE created_at >= ?`
    )
    .get(now - 86400, now - 86400);
  const bid = ctx.db.prepare("SELECT MAX(price) AS p FROM orders WHERE status = 'open' AND side = 'buy'").get().p;
  const ask = ctx.db.prepare("SELECT MIN(price) AS p FROM orders WHERE status = 'open' AND side = 'sell'").get().p;
  const lastPrice = last?.price ?? null;
  return {
    last: lastPrice === null ? null : fromUnits(lastPrice),
    changePct: day.open && lastPrice ? Math.round(((lastPrice - day.open) / day.open) * 10000) / 100 : 0,
    high24h: day.high === null ? null : fromUnits(day.high),
    low24h: day.low === null ? null : fromUnits(day.low),
    volume24h: fromUnits(day.vol),
    quoteVolume24h: fromUnits(day.quoteVol),
    bestBid: bid === null ? null : fromUnits(bid),
    bestAsk: ask === null ? null : fromUnits(ask),
  };
}

/** Son işlemlerden mum grafiği verisi (varsayılan 15 dakikalık, son 24 saat). */
function candles(ctx, intervalSec = 900, count = 96) {
  const now = ctx.now();
  const start = Math.floor(now / intervalSec) * intervalSec - (count - 1) * intervalSec;
  const rows = ctx.db.prepare("SELECT price, qty, created_at FROM trades WHERE created_at >= ? ORDER BY id").all(start);
  const prev = ctx.db.prepare("SELECT price FROM trades WHERE created_at < ? ORDER BY id DESC LIMIT 1").get(start);
  const out = [];
  let lastClose = prev?.price ?? null;
  let r = 0;
  for (let i = 0; i < count; i++) {
    const t = start + i * intervalSec;
    let c = null;
    while (r < rows.length && rows[r].created_at < t + intervalSec) {
      const { price, qty } = rows[r++];
      if (!c) c = { o: price, h: price, l: price, c: price, v: 0 };
      c.h = Math.max(c.h, price);
      c.l = Math.min(c.l, price);
      c.c = price;
      c.v += qty;
    }
    if (c) lastClose = c.c;
    else if (lastClose !== null) c = { o: lastClose, h: lastClose, l: lastClose, c: lastClose, v: 0 };
    if (c) out.push({ t, o: fromUnits(c.o), h: fromUnits(c.h), l: fromUnits(c.l), c: fromUnits(c.c), v: fromUnits(c.v) });
  }
  return out;
}

function recentTrades(ctx, limit = 40) {
  return ctx.db.prepare("SELECT * FROM trades ORDER BY id DESC LIMIT ?").all(limit).map(fmtTrade);
}

function userOrders(ctx, userId, open = true) {
  const sql = open
    ? "SELECT * FROM orders WHERE user_id = ? AND status = 'open' ORDER BY id DESC LIMIT 100"
    : "SELECT * FROM orders WHERE user_id = ? AND status != 'open' ORDER BY id DESC LIMIT 100";
  return ctx.db.prepare(sql).all(userId).map(fmtOrder);
}

function userTrades(ctx, userId) {
  return ctx.db
    .prepare("SELECT * FROM trades WHERE buyer_id = ? OR seller_id = ? ORDER BY id DESC LIMIT 100")
    .all(userId, userId)
    .map((t) => ({
      ...fmtTrade(t),
      side: t.buyer_id === userId ? "buy" : "sell",
      fee: fromUnits(t.buyer_id === userId ? t.buyer_fee : t.seller_fee),
      feeAsset: t.buyer_id === userId ? "TOKEN" : "USDT",
    }));
}

module.exports = { placeOrder, cancelOrder, orderBook, ticker, candles, recentTrades, userOrders, userTrades, fmtOrder };
