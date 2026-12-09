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
    staking.stake(ctx, ayseId, { planId: planId("30 gün"), amount: "4000" });
    staking.stake(ctx, ayseId, { planId: planId("Esnek"), amount: "1000" });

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
    for (const [price, qty] of [["0.1010", "15000"], ["0.1020", "25000"], ["0.1035", "40000"], ["0.1050", "60000"], ["0.1080", "90000"], ["0.1100", "150000"]])
      exchange.placeOrder(ctx, adminId, { side: "sell", type: "limit", price, qty });
    for (const [price, qty] of [["0.0990", "20000"], ["0.0980", "30000"], ["0.0965", "45000"], ["0.0950", "70000"], ["0.0920", "120000"]])
      exchange.placeOrder(ctx, adminId, { side: "buy", type: "limit", price, qty });
    seedClock = null;
  });
}

const ready = (async () => {
  const SQL = await initSqlJs({ wasmBinary: wasm });
  globalThis.__SQL = SQL;
  const saved = store.get(K.db);
  if (saved) try { globalThis.__SAVED = fromB64(saved); } catch {}
  ctx = { db: openDb(":memory:"), config, now: () => seedClock ?? Math.floor(Date.now() / 1000) };
  if (seed(ctx, () => {})) { seedMarket(); save(); }
  // Önceki demo sürümünden kalan veride planları günlük oranlara güncelle (mevcut stake'ler kendi koşullarını korur).
  if (!ctx.db.prepare("SELECT 1 FROM meta WHERE key = 'plans_daily'").get()) {
    for (const p of DEFAULT_PLANS) ctx.db.prepare("UPDATE plans SET apr_bps = ? WHERE name = ?").run(Math.round(p.dailyPct * 100) * 365, p.name);
    ctx.db.prepare("INSERT INTO meta (key, value) VALUES ('plans_daily', '1')").run();
    save();
  }
  app = createApp(ctx);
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
  if (method !== "GET" && res.statusCode < 400) save();
  await new Promise((r) => setTimeout(r, 40)); // gerçek ağ hissi
  return new Response(JSON.stringify(res.body ?? {}), { status: res.statusCode, headers: { "Content-Type": "application/json" } });
};

window.stakeDemo = {
  ready,
  advance(days) { return ready.then(() => { offset += days * 86400; save(); window.dispatchEvent(new HashChangeEvent("hashchange")); }); },
  reset() { store.del(K.db); store.del(K.off); store.del(K.sid); location.reload(); },
  now: () => Date.now(),
};
