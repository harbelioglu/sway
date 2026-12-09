// Piyasa yapıcı: tahtada son işlem fiyatının iki yanında kademeli alış/satış emirleri tutar.
// Fiyat gerçek alım-satımla hareket eder: alımlar satış kademelerini tüketince son fiyat yükselir,
// bir sonraki turda kademeler yeni fiyatın etrafına taşınır (satışlarda tersi).
// Not: Bu modül sahte işlem üretmez; yalnızca likidite sağlar.
const { tx } = require("./db");
const { toUnits, fromUnits, UNIT, BPS } = require("./money");
const { getBalance } = require("./ledger");
const exchange = require("./exchange");

const TICK = 100; // 0,0001 USDT

function refPrice(ctx) {
  const last = ctx.db.prepare("SELECT price FROM trades ORDER BY id DESC LIMIT 1").get();
  return last ? last.price : toUnits(ctx.config.marketMaker.startPrice, "Başlangıç fiyatı");
}

function desiredQuotes(ref, mm) {
  const base = toUnits(mm.levelQty, "Kademe miktarı");
  const out = [];
  for (let i = 0; i < mm.levels; i++) {
    const off = mm.spreadBps / 2 + i * mm.stepBps;
    const qty = Math.round((base * (1 + i * mm.sizeGrowth)) / UNIT) * UNIT;
    const bid = Math.floor((ref * (BPS - off)) / BPS / TICK) * TICK;
    const ask = Math.ceil((ref * (BPS + off)) / BPS / TICK) * TICK;
    if (bid > 0) out.push({ side: "buy", price: bid, qty });
    out.push({ side: "sell", price: ask, qty });
  }
  return out;
}

/** Bir tur: uymayan emirleri iptal eder, eksik kademeleri yerleştirir. */
function tick(ctx) {
  const mm = ctx.config.marketMaker;
  if (!mm?.enabled) return null;
  return tx(ctx.db, () => {
    const email = (mm.email || ctx.config.admin.email || "").toLowerCase();
    const user = ctx.db.prepare("SELECT id FROM users WHERE email = ?").get(email);
    if (!user) return null;
    const ref = refPrice(ctx);
    const want = desiredQuotes(ref, mm);
    const key = (side, price) => `${side}:${price}`;
    const wanted = new Map(want.map((w) => [key(w.side, w.price), w]));
    const kept = new Set();
    let cancelled = 0;
    let placed = 0;
    const open = ctx.db.prepare("SELECT * FROM orders WHERE user_id = ? AND status = 'open' AND type = 'limit'").all(user.id);
    for (const o of open) {
      const k = key(o.side, o.price);
      const w = wanted.get(k);
      if (w && !kept.has(k) && (o.qty - o.filled) * 2 >= w.qty) kept.add(k);
      else { exchange.cancelOrder(ctx, user.id, o.id); cancelled++; }
    }
    for (const w of want) {
      if (kept.has(key(w.side, w.price))) continue;
      const need = w.side === "sell" ? w.qty : Math.ceil((w.qty * w.price) / UNIT);
      if (getBalance(ctx, user.id, w.side === "sell" ? "TOKEN" : "USDT").available < need) continue;
      exchange.placeOrder(ctx, user.id, { side: w.side, type: "limit", price: fromUnits(w.price), qty: fromUnits(w.qty) });
      placed++;
    }
    return { ref: fromUnits(ref), placed, cancelled };
  });
}

function start(ctx, log = console.error) {
  const mm = ctx.config.marketMaker;
  if (!mm?.enabled) return null;
  const run = () => { try { tick(ctx); } catch (e) { log("Piyasa yapıcı hatası:", e.message); } };
  run();
  const timer = setInterval(run, Math.max(1, mm.intervalSec) * 1000);
  timer.unref?.();
  return timer;
}

module.exports = { tick, start, desiredQuotes };
