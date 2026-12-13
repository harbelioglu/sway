// Simüle alıcılar (yalnızca simülasyon modu): tahta canlı görünsün diye arka planda sürekli alıp satar.
// Bu hesaplar yönetim panelinde üye listesinde, airdrop'ta, ücret gelirinde ve işlem sayılarında görünmez;
// yalnızca yönetim panelindeki "Simülasyon" sekmesinde listelenir.
//
// Her işlem fiyatı küçük ve rastgele bir oranda oynatır; zaman zaman kısa yükseliş ya da düşüş dalgaları
// olur. Fiyat ortalamasından uzaklaştıkça ters yönde işlem olasılığı artar: fiyat inip çıkar ama hep
// dengeye çekilir.

const auth = require("./auth");
const custody = require("./custody");
const C = require("./chain/curve");

const BOTS = ["alici1@demo.dev", "alici2@demo.dev", "alici3@demo.dev"];
const U = 1e6;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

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

const botIds = (ctx) => BOTS.map((e) => ctx.db.prepare("SELECT id FROM users WHERE email = ?").get(e)?.id).filter(Boolean);

/** Simüle alıcılar yoksa açar */
function ensureBots(ctx) {
  if (!botIds(ctx).length)
    for (const [i, e] of BOTS.entries())
      auth.createUser(ctx, { email: e, name: `Simüle alıcı ${i + 1}`, password: `Simule-${Math.random().toString(36).slice(2)}A1`, role: "user", payoutAddress: fakeTron(e), payoutNetwork: "TRX" });
  return botIds(ctx);
}

/** İşlem büyüklüğü havuzun derinliğine göre ölçeklenir (8,5 milyon USDT'lik havuz = 1) */
const scaleOf = (st) => clamp(Number(st.reserve) / U / 8500000, 1e-4, 10);

/**
 * Son 7 günün simüle işlemleri (grafik için). Son 3 saatte yaklaşık 30 saniyede bir işlem olur ki
 * 1 dakikalık mumlar dolu görünsün; daha eskisi ~7 dakikada bir.
 * setClock(t) işlemlerin zamanını geriye alır, setClock(null) gerçek saate döndürür.
 */
async function seedHistory(ctx, { setClock, onStep = async () => {} }) {
  const now = Math.floor(Date.now() / 1000);
  const bots = ensureBots(ctx);
  const scale = scaleOf(await ctx.chain.state());
  let rnd = 20261209;
  const r = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647);
  try {
    setClock(now - 7 * 86400);
    for (const id of bots) await ctx.chain.faucet(custody.addressOf(ctx, id), BigInt(Math.ceil(6000 * scale * U)));
    const N1 = 1400, N2 = 360, RECENT = 3 * 3600;
    for (let k = 0; k < N1 + N2; k++) {
      setClock(k < N1
        ? now - 7 * 86400 + Math.floor((k / N1) * (7 * 86400 - RECENT)) + Math.floor(r() * 300)
        : now - RECENT + Math.floor(((k - N1) / N2) * (RECENT - 60)) + Math.floor(r() * 25));
      const id = bots[k % bots.length];
      let acc = await custody.account(ctx, id);
      const sz = (150 + r() ** 2 * 4500) * scale;
      if (+acc.balances.USDT.available < sz + 50 * scale) {
        await ctx.chain.faucet(custody.addressOf(ctx, id), BigInt(Math.ceil((sz + 2000 * scale) * U)));
        acc = await custody.account(ctx, id);
      }
      try {
        if (r() < 0.6) await custody.buy(ctx, id, { usdt: sz.toFixed(2) });
        else if (+acc.balances.MST.available > 0) await custody.sell(ctx, id, { mst: (+acc.balances.MST.available * (0.1 + r() * 0.4)).toFixed(6) });
      } catch {}
      await onStep(k);
    }
  } finally {
    setClock(null);
  }
}

const state = new WeakMap();

/** Tek bir simüle işlem */
async function step(ctx) {
  if (!ctx.token) return false; // token henüz kurulmadı
  const bots = ensureBots(ctx);
  const st = await ctx.chain.state();
  const p = C.priceOf(st);
  if (!(p > 0)) return false;
  const s = state.get(ctx) ?? { anchor: p, base: p, wave: 0 };
  state.set(ctx, s);
  s.anchor += (p - s.anchor) * 0.03; // yakın ortalama
  s.anchor += (s.base - s.anchor) * 0.004; // uzun vadede başlangıç düzeyine çekim
  if (Math.random() < 0.06) s.wave = (Math.random() - 0.5) * 0.4; // kısa dalga
  s.wave *= 0.88;
  const dev = p / s.anchor - 1;
  const buy = Math.random() < clamp(0.5 - dev * 60 + s.wave, 0.1, 0.9);
  // Gerçekçi işlem büyüklüğü (USDT): çoğu küçük, arada bir büyük.
  const size = (40 + Math.random() ** 3 * 9000) * scaleOf(st);
  const accs = await Promise.all(bots.map(async (id) => ({ id, acc: await custody.account(ctx, id) })));
  try {
    if (!buy) {
      const seller = accs.sort((x, y) => +y.acc.balances.MST.available - +x.acc.balances.MST.available)[0];
      const want = size / p;
      const qty = Math.min(want, +seller.acc.balances.MST.available * 0.9, (Number(BigInt(st.supply)) / U) * 0.2);
      if (qty > 0 && qty >= want * 0.25) {
        await custody.sell(ctx, seller.id, { mst: qty.toFixed(6) });
        return true;
      }
    }
    const buyer = accs[Math.floor(Math.random() * accs.length)];
    const have = +buyer.acc.balances.USDT.available;
    if (have < size * 1.05) await ctx.chain.faucet(custody.addressOf(ctx, buyer.id), BigInt(Math.ceil((size * 1.05 - have + 100) * U)));
    await custody.buy(ctx, buyer.id, { usdt: size.toFixed(2) });
  } catch {}
  return true;
}

/**
 * Sunucuda simüle alıcıları başlatır. Kurulu token için geçmiş işlemler bir kez üretilir
 * (grafik 7 gün geriden başlar), sonra 0,7–2,3 saniyede bir işlem yapılır.
 */
function start(ctx, { log = console.log } = {}) {
  ctx.hiddenUsers = new Set(BOTS);
  const realNow = ctx.now;
  const meta = (k) => ctx.db.prepare("SELECT value FROM meta WHERE key = ?").get(k)?.value;
  const setMeta = (k, v) => ctx.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v);
  let stopped = false;
  let timer = null;
  const loop = async () => {
    try {
      if (ctx.token) {
        const tag = String(ctx.token.launchedAt ?? ctx.token.market ?? "token");
        if (meta("simbots_seeded") !== tag) {
          log("Simüle alıcılar: son 7 günün işlemleri üretiliyor…");
          await seedHistory(ctx, { setClock: (t) => (ctx.now = t == null ? realNow : () => t) });
          setMeta("simbots_seeded", tag);
          log("Simüle alıcılar: hazır.");
        }
        await step(ctx);
      }
    } catch (e) {
      log(`Simüle alıcı hatası: ${e.message}`);
    }
    if (!stopped) timer = setTimeout(loop, 700 + Math.random() * 1600);
  };
  timer = setTimeout(loop, 1000);
  return () => { stopped = true; clearTimeout(timer); };
}

/** Yönetim panelindeki "Simülasyon" sekmesi: simüle alıcılar, bakiyeleri ve işlemleri */
async function info(ctx) {
  const ids = botIds(ctx);
  const rows = ids.length ? ctx.db.prepare(`SELECT id, email, name FROM users WHERE id IN (${ids.join(",")}) ORDER BY id`).all() : [];
  const accs = await Promise.all(rows.map((u) => custody.account(ctx, u.id)));
  const now = ctx.now();
  const where = ids.length ? `user_id IN (${ids.join(",")}) AND kind IN ('buy', 'sell')` : "0";
  const agg = ctx.db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(usdt), 0) AS v, COALESCE(SUM(fee), 0) AS f FROM activity WHERE ${where} AND created_at >= ?`).get(now - 86400);
  const all = ctx.db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(fee), 0) AS f FROM activity WHERE ${where}`).get();
  const trades = ctx.db
    .prepare(`SELECT a.kind, a.usdt, a.mst, a.price, a.created_at, u.name FROM activity a JOIN users u ON u.id = a.user_id WHERE ${where.replace(/user_id/, "a.user_id").replace(/kind/, "a.kind")} ORDER BY a.id DESC LIMIT 50`)
    .all();
  const f = (v) => (Number(v) / U).toFixed(6);
  return {
    enabled: !!ctx.hiddenUsers,
    bots: rows.map((u, i) => ({ name: u.name, email: u.email, usdt: accs[i].balances.USDT.available, mst: accs[i].balances.MST.available })),
    day: { trades: agg.n, volume: f(agg.v), fees: f(agg.f) },
    total: { trades: all.n, fees: f(all.f) },
    trades: trades.map((t) => ({ side: t.kind, usdt: f(t.usdt), mst: f(t.mst), price: t.price, t: t.created_at, name: t.name })),
  };
}

module.exports = { BOTS, botIds, ensureBots, fakeTron, seedHistory, step, start, info };
