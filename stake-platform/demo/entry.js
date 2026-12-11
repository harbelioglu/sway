import initSqlJs from "sql.js/dist/sql-wasm.js";
import wasm from "sql.js/dist/sql-wasm.wasm";
const config = require("../src/config.js");
const { openDb } = require("../src/db.js");
const { seed } = require("../src/seed.js");
const { createApp } = require("../src/app.js");
const auth = require("../src/auth.js");
const custody = require("../src/custody.js");
const referrals = require("../src/referrals.js");

const K = { db: "stakeDemo.db.v5", off: "stakeDemo.offset.v5", sid: "stakeDemo.sid.v5", blank: "stakeDemo.blank.v5" };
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
  chain: { ...config.chain, mode: "sim", programId: "", cluster: "demo" },
  custody: { ...config.custody, masterSeed: "" },
  // Vercel yayınında erken alım sayfası da var; tarihleri derleme ayarlar (DEMO_PRESALE_START/END).
  presale: __DEMO_PRESALE__ || config.presale,
  // "Kendi tokenini kur" ile boş başlar: kurulum sihirbazı açılır.
  setupDemo: store.get(K.blank) === "1",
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

const BOTS = ["alici1@demo.dev", "alici2@demo.dev", "alici3@demo.dev"];
const botIds = () => BOTS.map((e) => ctx.db.prepare("SELECT id FROM users WHERE email = ?").get(e)?.id).filter(Boolean);

async function seedMarket() {
  const now = Math.floor(Date.now() / 1000);
  for (const [i, e] of BOTS.entries()) auth.createUser(ctx, { email: e, name: `Simüle alıcı ${i + 1}`, password: "Simule12345", role: "user" });
  const ayse = auth.createUser(ctx, { email: "demo@demo.dev", name: "Demo Üye", password: "Demo12345", role: "user" });
  const bots = botIds();
  let rnd = 20261209;
  const r = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647);

  // Son 7 günün işlemleri (grafik için): simüle alıcılar eğriden alıp satar.
  seedClock = now - 7 * 86400;
  for (const id of bots) for (let k = 0; k < 6; k++) await custody.faucet(ctx, id);
  const N = 1400; // ~7 dakikada bir işlem: mum grafiği dolu görünsün
  for (let k = 0; k < N; k++) {
    seedClock = now - 7 * 86400 + Math.floor((k / N) * (7 * 86400 - 3600)) + Math.floor(r() * 300);
    const id = bots[k % bots.length];
    let acc = await custody.account(ctx, id);
    if (+acc.balances.USDT.available < 300) { await custody.faucet(ctx, id); acc = await custody.account(ctx, id); }
    try {
      if (r() < 0.6 && +acc.balances.USDT.available > 40) await custody.buy(ctx, id, { usdt: (20 + r() ** 2 * 260).toFixed(2) });
      else if (+acc.balances.MST.available > 300) await custody.sell(ctx, id, { mst: String(Math.round(200 + r() * 2000)) });
    } catch {}
    // Örnek üye: 10 gün önce değil, grafiğin ortasında alıp stake etmiş olsun.
    if (k === 300) {
      await custody.faucet(ctx, ayse);
      await custody.buy(ctx, ayse, { usdt: "900" });
      seedClock += 600;
      const a = await custody.account(ctx, ayse);
      await custody.stake(ctx, ayse, { planIndex: 0, amount: String(Math.floor(+a.balances.MST.available * 0.8)) });
    }
    // Demo üyenin davet ettiği üye ilk alımını yapar: demo üyeye %2 kilitli referans stake'i açılır.
    if (k === 600) {
      const mehmet = auth.createUser(ctx, { email: "mehmet@demo.dev", name: "Mehmet Kara", password: "Demo12345", role: "user" });
      referrals.attach(ctx, mehmet, ayse);
      await custody.faucet(ctx, mehmet);
      await custody.buy(ctx, mehmet, { usdt: "1000" });
    }
  }
  seedClock = null;
}

// ---- Simülasyon: diğer alıcı ve satıcılar (yalnızca demo) ----
let lastSave = 0;
function saveSoon() { if (realNow() - lastSave > 20000) { lastSave = realNow(); save(); } }
async function simStep() {
  if (!ctx.token) return; // token henüz kurulmadı
  let bots = botIds();
  // "Kendi tokenini kur" ile kurulan tokende simüle alıcılar ilk adımda açılır; tahta hep hareketli kalır.
  if (!bots.length) {
    for (const [i, e] of BOTS.entries()) auth.createUser(ctx, { email: e, name: `Simüle alıcı ${i + 1}`, password: "Simule12345", role: "user" });
    bots = botIds();
  }
  const id = bots[Math.floor(Math.random() * bots.length)];
  const acc = await custody.account(ctx, id);
  if (+acc.balances.USDT.available < 200) await custody.faucet(ctx, id);
  const held = +acc.balances.MST.available;
  try {
    // Alım USDT ile, satım elde tutulanın bir kısmı: her fiyat düzeyindeki tokende ölçek doğru kalır.
    if ((Math.random() < 0.55 || held <= 0) && +acc.balances.USDT.available > 30) await custody.buy(ctx, id, { usdt: (15 + Math.random() ** 2 * 220).toFixed(2) });
    else if (held > 0) await custody.sell(ctx, id, { mst: (held * (0.1 + Math.random() * 0.4)).toFixed(6) });
  } catch {}
  saveSoon();
}
function simLoop() {
  simStep().catch(console.error).finally(() => setTimeout(simLoop, 1500 + Math.random() * 3500));
}

const ready = (async () => {
  const SQL = await initSqlJs({ wasmBinary: wasm });
  globalThis.__SQL = SQL;
  const saved = store.get(K.db);
  if (saved) try { globalThis.__SAVED = fromB64(saved); } catch {}
  ctx = { db: openDb(":memory:"), config, now: () => seedClock ?? Math.floor(Date.now() / 1000) };
  custody.init(ctx);
  // Eski demo hesabı (ayse@demo.dev) verisiyle birlikte yeni adına taşınır.
  try { ctx.db.prepare("UPDATE users SET email = 'demo@demo.dev', name = 'Demo Üye' WHERE email = 'ayse@demo.dev'").run(); } catch {}
  if (seed(ctx, () => {})) { if (!config.setupDemo) await seedMarket(); save(); }
  app = createApp(ctx);
  setTimeout(simLoop, 3000);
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
  reset(blank = false) { store.del(K.db); store.del(K.off); store.del(K.sid); if (blank) store.set(K.blank, "1"); else store.del(K.blank); location.reload(); },
  blank: () => config.setupDemo,
  now: () => Date.now(),
};
