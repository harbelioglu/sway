// Token kurulumu (white label): sitenin her kopyası ilk açılışta kendi tokenini kurar.
// Yönetici cüzdanını bağlar; ad, sembol, logo, başlangıç fiyatı, başlangıç arzı ve geliştirici payını
// seçer. Sunucu işlemleri hazırlar, yönetici cüzdanı imzalar ve ağ ücretlerini öder, sunucu gönderir.
// Bundan sonra alımda basım, satımda yakım, stake ve referans programın kurallarıyla otomatik yürür.
const crypto = require("crypto");

const U = 1_000_000n; // 6 ondalık
const MAX_VIRTUAL = 10_000_000_000n * U; // programdaki MAX_VIRTUAL_SUPPLY
const MAX_FOUNDER = 1_000_000_000n * U; // programdaki MAX_FOUNDER_AMOUNT
const LOGO_MAX = 256 * 1024;
const LOGO_TYPES = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
// 500 USDT'lik alımın fiyatı ne kadar oynatacağı
const MOTION = { low: 0.001, mid: 0.005, high: 0.01 };
// Varsayılan plan (bugünkü sistemle aynı): 90 gün, günlük %1, erken çıkışta %45 cayma bedeli
const PLANS = [{ lockDays: 90, dailyBps: 100, penaltyBps: 4500, minAmount: 100n * U, active: true }];
const FEE_BPS = 100;
const USDT_MAINNET = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";

const { AppError } = require("./errors");
const bad = (m) => {
  throw new AppError(400, m);
};

const getMeta = (ctx, k) => ctx.db.prepare("SELECT value FROM meta WHERE key = ?").get(k)?.value;
const setMeta = (ctx, k, v) => ctx.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v);

/** Kurulu tokeni yükler (yoksa null). ctx.config.token ad ve sembolü buradan alır. */
function load(ctx) {
  const raw = getMeta(ctx, "token");
  ctx.token = raw ? JSON.parse(raw) : null;
  if (ctx.token) ctx.config.token = { ...ctx.config.token, name: ctx.token.name, symbol: ctx.token.symbol };
  return ctx.token;
}
/** Eski kurulumlar ve demo: token ayarı yoksa zincirdeki hazır tokeni kayıt altına alır. */
function adopt(ctx, market) {
  if (ctx.token) return ctx.token;
  const t = { name: ctx.config.token.name, symbol: ctx.config.token.symbol, market: market ?? null, logo: false, launchedAt: ctx.now() };
  setMeta(ctx, "token", JSON.stringify(t));
  return load(ctx);
}
const needsSetup = (ctx) => !ctx.token;

function publicInfo(ctx) {
  const t = ctx.token;
  if (!t) return null;
  return { name: t.name, symbol: t.symbol, market: t.market, logo: t.logo ? (ctx.config.demoMode ? logoDataUrl(ctx) : `/token-logo?v=${t.launchedAt}`) : null, launchedAt: t.launchedAt };
}

function reserveMint(ctx) {
  const m = ctx.config.chain.reserveMint || (ctx.config.chain.cluster === "mainnet-beta" ? USDT_MAINNET : "");
  if (!m) bad("SOLANA_USDT_MINT ayarlı değil (kullanılacak USDT token adresi)");
  return m;
}

const decimalUnits = (v, what) => {
  const s = String(v ?? "").trim().replace(",", ".");
  if (!/^\d+(\.\d{1,6})?$/.test(s)) bad(`${what} geçersiz`);
  const [i, f = ""] = s.split(".");
  return BigInt(i) * U + BigInt((f + "000000").slice(0, 6));
};

/** Formdaki değerleri doğrular ve programa gidecek eğri değerlerini hesaplar. */
function plan(ctx, input, adminWallet) {
  const name = String(input.name ?? "").trim();
  const symbol = String(input.symbol ?? "").trim().toUpperCase();
  if (name.length < 2 || Buffer.byteLength(name) > 32) bad("Token adı 2–32 karakter olmalı");
  if (!/^[A-Z0-9]{2,10}$/.test(symbol)) bad("Sembol 2–10 harf ya da rakam olmalı");

  let logo = null;
  if (input.logo) {
    const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(input.logo));
    if (!m) bad("Logo PNG, JPEG ya da WebP olmalı");
    const buf = Buffer.from(m[2], "base64");
    if (buf.length > LOGO_MAX) bad("Logo en fazla 256 KB olabilir");
    logo = { type: m[1], data: m[2] };
  }

  const price = Number(String(input.price ?? "").replace(",", "."));
  if (!(price >= 0.000001 && price <= 1000)) bad("Başlangıç fiyatı 0,000001 ile 1000 USDT arasında olmalı");
  const supply = decimalUnits(input.initialSupply, "Başlangıç arzı");
  if (supply < U) bad("Başlangıç arzı en az 1 token olmalı");
  if (supply > 1_000_000_000n * U) bad("Başlangıç arzı en fazla 1 milyar token olabilir");
  const motion = MOTION[input.motion] ?? MOTION.mid;

  // Fiyat eğrisi: p = 2R(S+V) / (S(S+2V)). 500 USDT'lik alımın fiyatı ~`motion` oranında oynatması için
  // S + V ≈ 500 / (p × motion). Kasaya konacak USDT: R = p × S(S+2V) / (2(S+V)).
  const S = Number(supply) / 1e6;
  let V = Math.max(0, 500 / (price * motion) - S);
  const vUnits = BigInt(Math.min(Math.floor(V * 1e6), Number(MAX_VIRTUAL)));
  V = Number(vUnits) / 1e6;
  const R = (price * S * (S + 2 * V)) / (2 * (S + V));
  const reserve = BigInt(Math.ceil(R * 1e6));
  if (reserve < 1n) bad("Bu fiyat ve arzla kasaya konacak USDT çok küçük; arzı ya da fiyatı artırın");
  const startPrice = (2 * Number(reserve) / 1e6 * (S + V)) / (S * (S + 2 * V));

  const devAmount = input.devAmount ? decimalUnits(input.devAmount, "Geliştirici payı") : 0n;
  if (devAmount > MAX_FOUNDER) bad("Geliştirici payı en fazla 1 milyar token olabilir");
  const devWallet = String(input.devWallet || adminWallet || (ctx.chain.kind === "sim" ? "yönetici adresi" : "")).trim();
  if (devAmount > 0n && !devWallet) bad("Geliştirici cüzdanı gerekli");
  if (devWallet && ctx.chain.kind === "solana" && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(devWallet)) bad("Geliştirici cüzdan adresi geçersiz");
  const p0 = PLANS[0];
  const devReward = (devAmount * BigInt(p0.dailyBps) * BigInt(p0.lockDays)) / 10000n;

  return {
    name, symbol, logo, motion: input.motion in MOTION ? input.motion : "low",
    seed: { reserve, tokens: supply, virtualSupply: vUnits },
    startPrice,
    feeBps: FEE_BPS,
    plans: PLANS,
    founder: devAmount > 0n ? { beneficiary: devWallet, amount: devAmount, lockDays: p0.lockDays, dailyBps: p0.dailyBps, reward: devReward } : null,
  };
}

/**
 * Sabit arzlı havuz (simülasyon) kurulumu: toplam arz, kasaya konacak USDT (likidite) ve yönetici payı.
 * Yönetici payı toplam arzın yüzdesidir ve yöneticinin cüzdanında kalır; kalanı likiditeyle havuza girer.
 * Fiyat = likidite ÷ havuzdaki token.
 */
function planPool(ctx, input) {
  const name = String(input.name ?? "").trim();
  const symbol = String(input.symbol ?? "").trim().toUpperCase();
  if (name.length < 2 || Buffer.byteLength(name) > 32) bad("Token adı 2–32 karakter olmalı");
  if (!/^[A-Z0-9]{2,10}$/.test(symbol)) bad("Sembol 2–10 harf ya da rakam olmalı");
  let logo = null;
  if (input.logo) {
    const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(input.logo));
    if (!m) bad("Logo PNG, JPEG ya da WebP olmalı");
    if (Buffer.from(m[2], "base64").length > LOGO_MAX) bad("Logo en fazla 256 KB olabilir");
    logo = { type: m[1], data: m[2] };
  }
  const supply = decimalUnits(input.totalSupply, "Toplam arz");
  if (supply < 1000n * U) bad("Toplam arz en az 1.000 token olmalı");
  if (supply > 1_000_000_000_000n * U) bad("Toplam arz en fazla 1 trilyon token olabilir");
  const reserve = decimalUnits(input.liquidity, "Likidite");
  if (reserve < 100n * U) bad("Likidite en az 100 USDT olmalı");
  if (reserve > 10_000_000_000n * U) bad("Likidite en fazla 10 milyar USDT olabilir");
  const share = Number(String(input.adminSharePct ?? "0").replace(",", "."));
  if (!Number.isFinite(share) || share < 0 || share > 90) bad("Yönetici payı %0 ile %90 arasında olmalı");
  const shareBps = BigInt(Math.round(share * 100));
  const adminTokens = (supply * shareBps) / 10000n;
  const poolTokens = supply - adminTokens;
  const devAmount = input.devAmount ? decimalUnits(input.devAmount, "Geliştirici payı") : 0n;
  if (devAmount > MAX_FOUNDER) bad("Geliştirici payı en fazla 1 milyar token olabilir");
  const p0 = PLANS[0];
  const devReward = (devAmount * BigInt(p0.dailyBps) * BigInt(p0.lockDays)) / 10000n;
  return {
    pool: true, name, symbol, logo,
    seed: { reserve, tokens: supply, poolTokens, adminTokens, virtualSupply: 0n },
    sharePct: Number(shareBps) / 100,
    startPrice: Number(reserve) / Number(poolTokens),
    feeBps: FEE_BPS,
    plans: PLANS,
    founder: devAmount > 0n ? { beneficiary: String(input.devWallet || "yönetici adresi"), amount: devAmount, lockDays: p0.lockDays, dailyBps: p0.dailyBps, reward: devReward } : null,
  };
}

const summary = (pl) => pl.pool ? {
  pool: true,
  name: pl.name,
  symbol: pl.symbol,
  startPrice: pl.startPrice,
  totalSupply: Number(pl.seed.tokens) / 1e6,
  poolTokens: Number(pl.seed.poolTokens) / 1e6,
  adminTokens: Number(pl.seed.adminTokens) / 1e6,
  adminSharePct: pl.sharePct,
  reserveUsdt: Number(pl.seed.reserve) / 1e6,
  feePct: pl.feeBps / 100,
  plan: { lockDays: pl.plans[0].lockDays, dailyPct: pl.plans[0].dailyBps / 100, penaltyPct: pl.plans[0].penaltyBps / 100 },
  dev: pl.founder ? { wallet: pl.founder.beneficiary, amount: Number(pl.founder.amount) / 1e6, reward: Number(pl.founder.reward) / 1e6, total: Number(pl.founder.amount + pl.founder.reward) / 1e6, lockDays: pl.founder.lockDays } : null,
  // 500 USDT'lik alımın fiyat etkisi (x·y=k): fiyat (1 + net/R)² katına çıkar
  impact500: (1 + (500 * (1 - pl.feeBps / 10000)) / (Number(pl.seed.reserve) / 1e6)) ** 2 - 1,
} : ({
  name: pl.name,
  symbol: pl.symbol,
  startPrice: pl.startPrice,
  initialSupply: Number(pl.seed.tokens) / 1e6,
  reserveUsdt: Number(pl.seed.reserve) / 1e6,
  virtualSupply: Number(pl.seed.virtualSupply) / 1e6,
  feePct: pl.feeBps / 100,
  plan: { lockDays: pl.plans[0].lockDays, dailyPct: pl.plans[0].dailyBps / 100, penaltyPct: pl.plans[0].penaltyBps / 100 },
  dev: pl.founder ? { wallet: pl.founder.beneficiary, amount: Number(pl.founder.amount) / 1e6, reward: Number(pl.founder.reward) / 1e6, total: Number(pl.founder.amount + pl.founder.reward) / 1e6, lockDays: pl.founder.lockDays } : null,
  // 500 USDT'lik alımın tahmini fiyat etkisi
  impact500: 500 / (pl.startPrice * (Number(pl.seed.tokens + pl.seed.virtualSupply) / 1e6)),
});

const pending = new Map(); // market -> { plan, adminWallet, at }

/** Adım 1: önizleme ve (gerçek zincirde) imzalanacak işlemler */
async function prepare(ctx, input, userId) {
  if (!needsSetup(ctx)) bad("Token zaten kurulu");
  const sim = ctx.chain.kind === "sim";
  const adminWallet = sim ? null : String(input.wallet ?? "").trim();
  if (!sim && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(adminWallet)) bad("Önce yönetici cüzdanını bağlayın");
  // Geliştirici payı varsayılan olarak yöneticinin sitedeki adresine gider: ödülü çekip sitede
  // satabilir, stake edebilir ya da kendi cüzdanına çekebilir.
  const siteAddr = userId ? require("./custody").addressOf(ctx, userId) : null;
  if (sim && ctx.config.simMarket) return { summary: summary(planPool(ctx, { ...input, devWallet: siteAddr || undefined })), sim };
  const pl = plan(ctx, { ...input, devWallet: input.devWallet || siteAddr || undefined }, adminWallet);
  const out = { summary: summary(pl), sim };
  if (sim) return out;

  const usdtMint = reserveMint(ctx);
  const bal = await ctx.chain.walletBalances(adminWallet, usdtMint);
  out.wallet = { sol: bal.sol, usdt: Number(bal.usdt) / 1e6 };
  if (bal.usdt < pl.seed.reserve) bad(`Cüzdanda kasaya konacak ${(Number(pl.seed.reserve) / 1e6).toLocaleString("tr-TR")} USDT yok (bakiye ${(Number(bal.usdt) / 1e6).toLocaleString("tr-TR")} USDT)`);
  if (bal.sol < 0.05) bad("Cüzdanda ağ ücretleri için en az 0,05 SOL olmalı");
  if (!input.build) return out;

  const market = ctx.chain.newMarket();
  const base = (ctx.config.siteUrl || "").replace(/\/$/, "");
  const built = await ctx.chain.buildLaunch(market, {
    admin: adminWallet,
    reserveMint: usdtMint,
    name: pl.name,
    symbol: pl.symbol,
    uri: base ? `${base}/token.json` : "",
    feeBps: pl.feeBps,
    plans: pl.plans,
    founder: pl.founder,
    seed: pl.seed,
    referralAuthority: ctx.chain.referralAuthority,
  });
  pending.set(market, { pl, adminWallet, at: Date.now() });
  for (const [k, v] of pending) if (Date.now() - v.at > 30 * 60_000) pending.delete(k);
  return { ...out, market, txs: built.txs, mint: built.mint };
}

function save(ctx, pl, market, extra = {}) {
  if (pl.logo) setMeta(ctx, "token_logo", JSON.stringify(pl.logo));
  const t = {
    name: pl.name, symbol: pl.symbol, market, logo: !!pl.logo, launchedAt: ctx.now(),
    dev: pl.founder ? { wallet: pl.founder.beneficiary, amount: String(pl.founder.amount) } : null,
    ...extra,
  };
  setMeta(ctx, "token", JSON.stringify(t));
  load(ctx);
}

/** Adım 2: cüzdanın imzaladığı işlemleri gönderir ve tokeni sitenin tokeni olarak kaydeder. */
async function complete(ctx, input, adminUserId) {
  if (!needsSetup(ctx)) bad("Token zaten kurulu");
  if (ctx.chain.kind === "sim" && ctx.config.simMarket) {
    // Simülasyon (sabit arz): kasaya konacak hayali USDT eklenir, yönetici payı yöneticinin cüzdanına geçer.
    const custody = require("./custody");
    const addr = custody.addressOf(ctx, adminUserId);
    const pl = planPool(ctx, { ...input, devWallet: addr });
    await ctx.chain.faucet(addr, pl.seed.reserve);
    const sigs = await ctx.chain.launchPool(addr, { reserve: pl.seed.reserve, poolTokens: pl.seed.poolTokens, adminTokens: pl.seed.adminTokens, feeBps: pl.feeBps, plans: pl.plans, founder: pl.founder });
    save(ctx, pl, "sim-" + crypto.randomBytes(6).toString("hex"));
    return { ok: true, signatures: sigs, token: publicInfo(ctx) };
  }
  if (ctx.chain.kind === "sim") {
    // Demo: yönetici cüzdanı yerine yöneticinin sitedeki adresi kullanılır; kasaya konacak test USDT eklenir.
    const pl = plan(ctx, input, null);
    const custody = require("./custody");
    const addr = custody.addressOf(ctx, adminUserId);
    if (pl.founder && !input.devWallet) pl.founder.beneficiary = addr;
    await ctx.chain.faucet(addr, pl.seed.reserve);
    const sigs = await ctx.chain.launch(addr, { reserve: pl.seed.reserve, supply: pl.seed.tokens, virtualSupply: pl.seed.virtualSupply, feeBps: pl.feeBps, plans: pl.plans, founder: pl.founder });
    save(ctx, pl, "sim-" + crypto.randomBytes(6).toString("hex"));
    return { ok: true, signatures: sigs, token: publicInfo(ctx) };
  }
  const market = String(input.market ?? "");
  const p = pending.get(market);
  if (!p) bad("Kurulum süresi doldu; önizlemeyi yeniden oluşturun");
  if (!Array.isArray(input.signed) || input.signed.length < 1 || input.signed.length > 3) bad("İmzalı işlemler eksik");
  const sigs = await ctx.chain.sendLaunch(market, input.signed.map(String));
  const onChain = await ctx.chain.launchedAdmin(market);
  if (!onChain || onChain.admin !== p.adminWallet || !onChain.seeded) bad("Token zincirde beklendiği gibi kurulmadı");
  pending.delete(market);
  save(ctx, p.pl, market, { admin: p.adminWallet });
  ctx.chain.setMarket(market);
  return { ok: true, signatures: sigs, token: publicInfo(ctx) };
}

/** Token bilgi dosyası (Solana cüzdanları ve gezginler ad/sembol/logoyu buradan okur) */
function metadataJson(ctx) {
  const t = ctx.token;
  if (!t) return null;
  const base = (ctx.config.siteUrl || "").replace(/\/$/, "");
  return { name: t.name, symbol: t.symbol, description: `${t.name} (${t.symbol})`, image: t.logo && base ? `${base}/token-logo` : undefined, external_url: base || undefined };
}
// Demo sunucusuz çalışır; logo doğrudan veri olarak verilir.
function logoDataUrl(ctx) {
  const raw = getMeta(ctx, "token_logo");
  if (!raw) return null;
  const l = JSON.parse(raw);
  return `data:${l.type};base64,${l.data}`;
}
function logo(ctx) {
  const raw = getMeta(ctx, "token_logo");
  if (!raw) return null;
  const l = JSON.parse(raw);
  return { type: l.type, data: Buffer.from(l.data, "base64") };
}

/**
 * Geliştirici payını bas (kilit açıldıktan sonra, bir kez).
 * Demo: doğrudan basılır. Solana: önce imzalanacak işlem döner ({ tx }), geliştirici cüzdanı
 * imzalayınca { signed } ile gönderilir. Tokenler geliştirici cüzdanına basılır.
 */
async function releaseDev(ctx, input = {}, userId, kind = "release") {
  if (!ctx.token) bad("Token henüz kurulmadı");
  const st = await ctx.chain.state();
  const f = st.founder;
  if (!f) bad("Geliştirici payı yok");
  if (f.released) bad("Geliştirici payı zaten basıldı");
  if (kind === "release" && ctx.chain.now() < f.unlockTs) bad("Geliştirici payının kilidi henüz açılmadı");
  // Geliştirici cüzdanı yöneticinin sitedeki adresiyse sunucu imzalar; tokenler site bakiyesine gelir.
  const custody = require("./custody");
  if (userId && custody.addressOf(ctx, userId) === f.beneficiary) {
    const signature = await custody.serial(ctx, userId, () => custody.onChain(() => ctx.chain.founderAction(kind, custody.signerFor(ctx, userId))));
    return { signature, site: true };
  }
  if (ctx.chain.kind === "sim") bad("Geliştirici cüzdanı bu sitede değil");
  if (!input.signed && !input.wallet) return { needWallet: true, wallet: f.beneficiary };
  if (!input.signed) {
    const w = String(input.wallet ?? "").trim();
    if (w !== f.beneficiary) bad(`Geliştirici cüzdanını bağlayın (${f.beneficiary})`);
    return { tx: await ctx.chain.buildFounder(kind, f.beneficiary) };
  }
  return { signature: await custody.onChain(() => ctx.chain.sendRelease(String(input.signed))) };
}

module.exports = { load, adopt, needsSetup, publicInfo, prepare, complete, releaseDev, metadataJson, logo, plan, planPool, LOGO_TYPES };
