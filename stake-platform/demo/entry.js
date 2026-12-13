import initSqlJs from "sql.js/dist/sql-wasm.js";
import wasm from "sql.js/dist/sql-wasm.wasm";
const config = require("../src/config.js");
const { openDb } = require("../src/db.js");
const { seed } = require("../src/seed.js");
const { createApp } = require("../src/app.js");
const auth = require("../src/auth.js");
const custody = require("../src/custody.js");
const referrals = require("../src/referrals.js");

const K = { db: "stakeDemo.db.v14", off: "stakeDemo.offset.v14", sid: "stakeDemo.sid.v14", blank: "stakeDemo.blank.v14" };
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
  // Demo yöneticisi: kullanıcı adı ve şifre "admin"
  admin: { email: "admin", password: "admin" },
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
/** Örnek TRC20 USDT adresi (simülasyon): her e-postaya ayrı ve sabit */
function fakeTron(seed) {
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let h = 2166136261;
  let out = "T";
  for (let i = 0; i < 33; i++) {
    for (const ch of seed + i) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
    out += A[h % 58];
  }
  return out;
}
const botIds = () => BOTS.map((e) => ctx.db.prepare("SELECT id FROM users WHERE email = ?").get(e)?.id).filter(Boolean);

/** Simüle alıcılar yoksa açar */
function ensureBots() {
  if (!botIds().length) for (const [i, e] of BOTS.entries()) auth.createUser(ctx, { email: e, name: `Simüle alıcı ${i + 1}`, password: "Simule12345", role: "user", payoutAddress: fakeTron(e), payoutNetwork: "TRX" });
  return botIds();
}
/** İşlem büyüklüğü havuzun derinliğine göre ölçeklenir (8,5 milyon USDT'lik havuz = 1) */
async function sizeScale() {
  const st = await ctx.chain.state();
  return Math.min(10, Math.max(1e-4, Number(st.reserve) / 1e6 / 8500000));
}

/**
 * Son 7 günün simüle işlemleri (grafik için). Son 3 saatte yaklaşık 30 saniyede bir işlem olur
 * ki 1 dakikalık mumlar dolu görünsün; daha eskisi ~7 dakikada bir. onStep(k) örnek üyeler için.
 */
async function seedHistory(onStep = async () => {}) {
  const now = Math.floor(Date.now() / 1000);
  const bots = ensureBots();
  const scale = await sizeScale();
  let rnd = 20261209;
  const r = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647);
  seedClock = now - 7 * 86400;
  for (const id of bots) await ctx.chain.faucet(custody.addressOf(ctx, id), BigInt(Math.ceil(6000 * scale * U)));
  const N1 = 1400, N2 = 360, RECENT = 3 * 3600;
  for (let k = 0; k < N1 + N2; k++) {
    seedClock = k < N1
      ? now - 7 * 86400 + Math.floor((k / N1) * (7 * 86400 - RECENT)) + Math.floor(r() * 300)
      : now - RECENT + Math.floor(((k - N1) / N2) * (RECENT - 60)) + Math.floor(r() * 25);
    const id = bots[k % bots.length];
    let acc = await custody.account(ctx, id);
    const sz = (150 + r() ** 2 * 4500) * scale;
    if (+acc.balances.USDT.available < sz + 50 * scale) { await ctx.chain.faucet(custody.addressOf(ctx, id), BigInt(Math.ceil((sz + 2000 * scale) * U))); acc = await custody.account(ctx, id); }
    try {
      if (r() < 0.6) await custody.buy(ctx, id, { usdt: sz.toFixed(2) });
      else if (+acc.balances.MST.available > 0) await custody.sell(ctx, id, { mst: (+acc.balances.MST.available * (0.1 + r() * 0.4)).toFixed(6) });
    } catch {}
    await onStep(k);
  }
  seedClock = null;
}

async function seedMarket() {
  ensureBots();
  const ayse = auth.createUser(ctx, { email: "demo@demo.dev", name: "Demo Üye", password: "Demo12345", role: "user", payoutAddress: "TDemoUyeX9k2Lw8Fq3VnRb7Hs5Ty4Pc6Ma", payoutNetwork: "TRX" });
  await seedHistory(async (k) => {
    // Örnek üye: 10 gün önce değil, grafiğin ortasında alıp stake etmiş olsun.
    if (k === 300) {
      await custody.faucet(ctx, ayse);
      await custody.buy(ctx, ayse, { usdt: "900" });
      seedClock += 600;
      const a = await custody.account(ctx, ayse);
      await custody.stake(ctx, ayse, { planIndex: 0, amount: String(Math.floor(+a.balances.MST.available * 0.8)) });
    }
    // Demo üyenin davet ettiği üye ilk alımını yapar: demo üyeye %10 kilitli referans stake'i açılır.
    if (k === 600) {
      const mehmet = auth.createUser(ctx, { email: "mehmet@demo.dev", name: "Mehmet Kara", password: "Demo12345", role: "user", payoutAddress: fakeTron("mehmet@demo.dev"), payoutNetwork: "TRX" });
      referrals.attach(ctx, mehmet, ayse);
      await custody.faucet(ctx, mehmet);
      await custody.buy(ctx, mehmet, { usdt: "1000" });
    }
  });
  // Yönetim panelinde örnek olsun: demo üyenin onay bekleyen bir yatırma bildirimi
  // Örnek platform yatırma adresleri (yönetici Ayarlar sekmesinden değiştirebilir); hayali adreslerdir.
  custody.setDepositAddresses(ctx, { SOL: "9vXm3QpLk7RtYbN2cW8sHdF4jZaG6eUyT1oKqB5nMhEr", BSC: "0x3f9c2a7b1d4e8f60a5c7b2e9d1f0a4c6b8e3d527", TRX: "TPLxM3hzwD8rQe7Hk2VbN5cYtJf9GaUs4R" });
  custody.requestDeposit(ctx, ayse, { amount: "250", txid: "9f3c2a71be04d58e6a1f0c7d3b29e84a5c6d7f80" });
}

// ---- Simülasyon: diğer alıcı ve satıcılar (yalnızca demo) ----
let lastSave = 0;
function saveSoon() { if (realNow() - lastSave > 20000) { lastSave = realNow(); save(); } }
// Simüle alıcılar (yalnızca demo): tahta canlı görünsün diye sürekli alıp satar.
// Her işlem fiyatı küçük ve rastgele bir oranda oynatır (%0,05–0,7); zaman zaman kısa yükseliş
// ya da düşüş dalgaları olur. Fiyat ortalamasından uzaklaştıkça ters yönde işlem olasılığı artar:
// fiyat inip çıkar ama hep dengeye çekilir. Alımda token basılır, satımda yakılır.
const C = require("../src/chain/curve.js");
let anchor = null, base = null, wave = 0;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const U = 1e6;

async function simStep() {
  if (!ctx.token) return; // token henüz kurulmadı
  let bots = botIds();
  // "Kendi tokenini kur" ile kurulan tokende simüle alıcılar ilk adımda açılır.
  if (!bots.length) {
    for (const [i, e] of BOTS.entries()) auth.createUser(ctx, { email: e, name: `Simüle alıcı ${i + 1}`, password: "Simule12345", role: "user", payoutAddress: fakeTron(e), payoutNetwork: "TRX" });
    bots = botIds();
  }
  const st = await ctx.chain.state();
  const S = BigInt(st.supply);
  const p = C.priceOf(st);
  if (!(p > 0)) return;
  if (base === null) base = anchor = p;
  anchor += (p - anchor) * 0.03; // yakın ortalama
  anchor += (base - anchor) * 0.004; // uzun vadede başlangıç düzeyine çekim
  if (Math.random() < 0.06) wave = (Math.random() - 0.5) * 0.4; // kısa dalga
  wave *= 0.88;
  const dev = p / anchor - 1;
  const buy = Math.random() < clamp(0.5 - dev * 60 + wave, 0.1, 0.9);
  // Gerçekçi işlem büyüklüğü (USDT): çoğu küçük, arada bir büyük. Fiyat etkisi havuzun derinliğinden gelir.
  const size = (40 + Math.random() ** 3 * 9000) * Math.min(10, Math.max(1e-4, Number(st.reserve) / 1e6 / 8500000));

  const accs = await Promise.all(bots.map(async (id) => ({ id, acc: await custody.account(ctx, id) })));
  try {
    if (!buy) {
      // Satış: fiyatı hedef oranda düşürecek token miktarı (küçük bir deneme satışından ölçeklenir)
      {
        const want = size / p;
        const seller = accs.sort((x, y) => +y.acc.balances.MST.available - +x.acc.balances.MST.available)[0];
        const held = +seller.acc.balances.MST.available;
        const qty = Math.min(want, held * 0.9, (Number(S) / U) * 0.2);
        if (qty > 0 && qty >= want * 0.25) {
          await custody.sell(ctx, seller.id, { mst: qty.toFixed(6) });
          return saveSoon();
        }
      }
    }
    // Alış: fiyatı hedef oranda yükseltecek USDT (deneme alımından ölçeklenir); alıcıya test USDT eklenir.
    const usdt = size;
    const buyer = accs[Math.floor(Math.random() * accs.length)];
    const have = +buyer.acc.balances.USDT.available;
    if (have < usdt * 1.05) await ctx.chain.faucet(custody.addressOf(ctx, buyer.id), BigInt(Math.ceil((usdt * 1.05 - have + 100) * U)));
    await custody.buy(ctx, buyer.id, { usdt: usdt.toFixed(2) });
  } catch {}
  saveSoon();
}
function simLoop() {
  simStep().catch(console.error).finally(() => setTimeout(simLoop, 700 + Math.random() * 1600));
}

const ready = (async () => {
  const SQL = await initSqlJs({ wasmBinary: wasm });
  globalThis.__SQL = SQL;
  const saved = store.get(K.db);
  if (saved) try { globalThis.__SAVED = fromB64(saved); } catch {}
  ctx = { db: openDb(":memory:"), config, now: () => seedClock ?? Math.floor(Date.now() / 1000), hiddenUsers: new Set(BOTS) };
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
  // Yeni kurulan token 1 hafta geriden başlar: son 7 günün simüle işlemleri üretilir.
  if (method === "POST" && url.pathname === "/api/admin/setup/complete" && res.statusCode < 400) await seedHistory();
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
