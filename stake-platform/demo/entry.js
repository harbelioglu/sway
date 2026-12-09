import initSqlJs from "sql.js/dist/sql-wasm.js";
import wasm from "sql.js/dist/sql-wasm.wasm";
const config = require("../src/config.js");
const { openDb, tx } = require("../src/db.js");
const { seed, DEFAULT_PLANS } = require("../src/seed.js");
const { createApp } = require("../src/app.js");
const auth = require("../src/auth.js");
const wallet = require("../src/wallet.js");
const exchange = require("../src/exchange.js");
const staking = require("../src/staking.js");
const { balancesOf } = require("../src/ledger.js");
const { fromUnits } = require("../src/money.js");
const marketMaker = require("../src/marketmaker.js");

const K = { db: "stakeDemo.db.v1", off: "stakeDemo.offset.v1", sid: "stakeDemo.sid.v1" };
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};

// Demo saati: zamanı ileri alabilmek için Date.now'a bir fark eklenir.
const realNow = Date.now.bind(Date);
let offset = Number(store.get(K.off)) || 0;
Date.now = () => realNow() + offset * 1000;
let seedClock = null;

Object.assign(config, {
  demoMode: true,
  sessionDays: 3650,
  admin: { email: "admin@demo.dev", password: "Admin12345" },
  depositAddress: "0x8f3a21c94b7e5d06a1f2c3b4d5e6f708192a3b4c",
  // Tahtayı son fiyatın iki yanında dolu tutan piyasa yapıcı (yönetici hesabıyla)
  marketMaker: { enabled: true, email: "", startPrice: "0.1", levels: 9, spreadBps: 50, stepBps: 35, levelQty: "4000", sizeGrowth: 0.45, intervalSec: 3 },
});

let ctx, app, sid = store.get(K.sid) || "";

const toB64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

function save() {
  const bytes = ctx.db.raw.export();
  ctx.db.cache.clear(); // export() hazırlanmış sorguları kapatır
  ctx.db.exec("PRAGMA foreign_keys = ON;");
  store.set(K.db, toB64(bytes));
  store.set(K.off, String(offset));
}

function seedMarket() {
  const now = Math.floor(Date.now() / 1000);
  const adminId = ctx.db.prepare("SELECT id FROM users WHERE role = 'admin'").get().id;
  const botId = auth.createUser(ctx, { email: "piyasa@demo.dev", name: "Piyasa Yapıcı", password: "Piyasa12345", role: "user" });
  const ayseId = auth.createUser(ctx, { email: "ayse@demo.dev", name: "Ayşe Yılmaz", password: "Demo12345", role: "user" });
  const plans = staking.listPlans(ctx);
  const planId = (name) => plans.find((p) => p.name === name).id;
  let rnd = 20261209;
  const r = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647);

  tx(ctx.db, () => {
    for (let i = 0; i < 150; i++) wallet.faucet(ctx, adminId);
    for (let i = 0; i < 150; i++) wallet.faucet(ctx, botId);

    // Örnek üye: 10 gün önce MST almış ve stake etmiş.
    seedClock = now - 10 * 86400;
    wallet.faucet(ctx, ayseId); wallet.faucet(ctx, ayseId);
    exchange.placeOrder(ctx, adminId, { side: "sell", type: "limit", price: "0.085", qty: "6000" });
    exchange.placeOrder(ctx, ayseId, { side: "buy", type: "market", quote: "510" });
    seedClock += 600;
    staking.stake(ctx, ayseId, { planId: planId("90 gün"), amount: "4000" });
    staking.stake(ctx, ayseId, { planId: planId("90 gün"), amount: "1000" });

    // Son 24 saatin işlemleri (grafik için).
    let p = 0.088;
    for (let k = 0; k < 96; k++) {
      for (let j = 0; j < 3; j++) {
        seedClock = now - 86400 + k * 900 + j * 280 + Math.floor(r() * 240);
        p += (0.1 - p) * 0.018 + (r() - 0.5) * 0.0013;
        const last = k === 95 && j === 2;
        if (last) p = 0.1;
        const price = p.toFixed(4);
        const qty = String(Math.round((800 + r() * 7200) / 10) * 10);
        const botTok = balancesOf(ctx, botId).TOKEN.available / 1e6;
        if (r() < 0.6 || botTok < Number(qty) || last) {
          exchange.placeOrder(ctx, adminId, { side: "sell", type: "limit", price, qty });
          exchange.placeOrder(ctx, botId, { side: "buy", type: "limit", price, qty });
        } else {
          exchange.placeOrder(ctx, adminId, { side: "buy", type: "limit", price, qty });
          exchange.placeOrder(ctx, botId, { side: "sell", type: "limit", price, qty });
        }
      }
    }
    seedClock = now - 120;
    marketMaker.tick(ctx);
    seedClock = null;
  });
}

// ---- Simülasyon: piyasadaki diğer alıcı ve satıcılar (yalnızca demo) ----
let sentiment = 0;
let lastSave = 0;
function saveSoon() { if (realNow() - lastSave > 20000) { lastSave = realNow(); save(); } }

function simStep() {
  const bot = ctx.db.prepare("SELECT id FROM users WHERE email = 'piyasa@demo.dev'").get();
  if (!bot) return;
  const last = Number(exchange.ticker(ctx).last || 0.1);
  // Yavaş değişen bir piyasa havası; fiyat çok uzaklaşırsa geri çeker
  sentiment = Math.max(-1, Math.min(1, sentiment * 0.93 + (Math.random() - 0.5) * 0.5 + (0.1 - last) * 4));
  const buyProb = 0.5 + sentiment * 0.3;
  const bal = balancesOf(ctx, bot.id);
  const tok = bal.TOKEN.available / 1e6;
  const usdt = bal.USDT.available / 1e6;
  try {
    const r = Math.random();
    if (r < 0.7) {
      // Piyasa emri
      if (Math.random() < buyProb && usdt > 50) {
        const quote = Math.min(usdt * 0.5, 40 + Math.random() ** 2 * 900).toFixed(2);
        exchange.placeOrder(ctx, bot.id, { side: "buy", type: "market", quote });
      } else if (tok > 500) {
        const qty = String(Math.min(Math.floor(tok * 0.5), Math.round(400 + Math.random() ** 2 * 9000)));
        exchange.placeOrder(ctx, bot.id, { side: "sell", type: "market", qty });
      }
    } else if (r < 0.9) {
      // Fiyata yakın limit emir (bir kısmı hemen eşleşir, bir kısmı defterde bekler)
      const side = Math.random() < buyProb ? "buy" : "sell";
      const price = (last * (1 + (side === "buy" ? -1 : 1) * (Math.random() * 0.006 - 0.0015))).toFixed(4);
      const qty = String(Math.round(300 + Math.random() * 5000));
      if (side === "sell" ? tok > Number(qty) : usdt > Number(qty) * Number(price)) exchange.placeOrder(ctx, bot.id, { side, type: "limit", price, qty });
    } else {
      // Bekleyen eski emirlerden birini iptal et
      const o = ctx.db.prepare("SELECT id FROM orders WHERE user_id = ? AND status = 'open' ORDER BY id LIMIT 1").get(bot.id);
      if (o) exchange.cancelOrder(ctx, bot.id, o.id);
    }
  } catch { /* yetersiz bakiye veya karşı emir yoksa bu turu atla */ }
  marketMaker.tick(ctx);
  pruneOld();
  saveSoon();
}

// Tarayıcı deposu dolmasın: eşleşmeden iptal edilmiş eski emirleri ve net sıfır defter kayıtlarını temizle
function pruneOld() {
  if (Math.random() > 0.05) return;
  const cutoff = Math.floor(Date.now() / 1000) - 1800;
  tx(ctx.db, () => {
    ctx.db.prepare(`DELETE FROM ledger WHERE ref_type = 'order' AND ref_id IN
      (SELECT id FROM orders WHERE status = 'cancelled' AND filled = 0 AND updated_at < ?)`).run(cutoff);
    ctx.db.prepare("DELETE FROM orders WHERE status = 'cancelled' AND filled = 0 AND updated_at < ?").run(cutoff);
  });
}

function simLoop() {
  try { simStep(); } catch (e) { console.error(e); }
  setTimeout(simLoop, 1200 + Math.random() * 2600);
}

const ready = (async () => {
  const SQL = await initSqlJs({ wasmBinary: wasm });
  globalThis.__SQL = SQL;
  const saved = store.get(K.db);
  if (saved) try { globalThis.__SAVED = fromB64(saved); } catch {}
  ctx = { db: openDb(":memory:"), config, now: () => seedClock ?? Math.floor(Date.now() / 1000) };
  if (seed(ctx, () => {})) { seedMarket(); save(); }
  // Önceki demo sürümünden kalan veride planları günlük oranlara güncelle (mevcut stake'ler kendi koşullarını korur).
  if (!ctx.db.prepare("SELECT 1 FROM meta WHERE key = 'plans_daily_v2'").get()) {
    for (const p of DEFAULT_PLANS) ctx.db.prepare("UPDATE plans SET apr_bps = ? WHERE name = ?").run(Math.round(p.dailyPct * 100) * 365, p.name);
    ctx.db.prepare("INSERT INTO meta (key, value) VALUES ('plans_daily_v2', '1')").run();
    save();
  }
  // Yalnızca 90 günlük plan: diğerlerini kapat, cayma bedeli %45 (mevcut stake'ler kendi koşullarıyla sürer).
  if (!ctx.db.prepare("SELECT 1 FROM meta WHERE key = 'only_90'").get()) {
    ctx.db.prepare("UPDATE plans SET active = 0 WHERE lock_days <> 90").run();
    ctx.db.prepare("UPDATE plans SET early_penalty_bps = 4500, apr_bps = 36500 WHERE lock_days = 90").run();
    ctx.db.prepare("INSERT INTO meta (key, value) VALUES ('only_90', '1')").run();
    save();
  }
  // Esnek plan kaldırıldı: yeni stake'e kapat (mevcut esnek stake'ler kendi koşullarıyla sürer).
  if (!ctx.db.prepare("SELECT 1 FROM meta WHERE key = 'no_flex'").get()) {
    ctx.db.prepare("UPDATE plans SET active = 0 WHERE lock_days = 0").run();
    ctx.db.prepare("INSERT INTO meta (key, value) VALUES ('no_flex', '1')").run();
    save();
  }
  app = createApp(ctx);
  marketMaker.tick(ctx);
  setTimeout(simLoop, 1500);
})();

const origFetch = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url, location.href);
  if (!url.pathname.startsWith("/api/")) return origFetch(input, init);
  await ready;
  const method = (init.method || "GET").toUpperCase();
  const hdrs = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
  hdrs.cookie = sid ? "sid=" + sid : "";
  const req = {
    method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: hdrs, ip: "demo",
    body: init.body ? JSON.parse(init.body) : undefined, get: (n) => hdrs[n.toLowerCase()],
  };
  const res = {
    statusCode: 200, headersSent: false,
    set(a, b) {
      const o = typeof a === "string" ? { [a]: b } : a;
      const c = o["Set-Cookie"];
      if (c) { const m = /^sid=([^;]*)/.exec(c); sid = /Max-Age=0\b/.test(c) ? "" : m ? m[1] : sid; sid ? store.set(K.sid, sid) : store.del(K.sid); }
      return res;
    },
    status(n) { res.statusCode = n; return res; },
    json(o) { res.headersSent = true; res.body = o; res._done(); },
  };
  await app.handle(req, res);
  if (method !== "GET" && res.statusCode < 400) { lastSave = realNow(); save(); }
  await new Promise((r) => setTimeout(r, 40)); // gerçek ağ hissi
  return new Response(JSON.stringify(res.body ?? {}), { status: res.statusCode, headers: { "Content-Type": "application/json" } });
};

window.stakeDemo = {
  ready,
  advance(days) { return ready.then(() => { offset += days * 86400; save(); window.dispatchEvent(new HashChangeEvent("hashchange")); }); },
  reset() { store.del(K.db); store.del(K.off); store.del(K.sid); location.reload(); },
  now: () => Date.now(),
};
