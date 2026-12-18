// Üyeler adına Solana programıyla yapılan işlemler.
//
// - Her üyenin kendine ait bir Solana adresi vardır; adresler CUSTODY_MASTER_SEED'den üye numarasıyla
//   türetilir (ayrı anahtar saklanmaz). Üye bu adrese USDT (Solana ağında) gönderir; para orada durur.
// - Al: USDT üyenin adresinden programın likidite kasasına gider, program MST basar (%1 ücret).
//   Sat: MST yakılır, USDT kasadan üyenin adresine döner. Stake, ödül ve stake bitirme de programdadır.
// - Çekim: üye dış adres ve tutar yazar; yönetici onaylayınca para üyenin adresinden gönderilir.
// - Bakiyelerin tek doğru kaynağı zincirdir; veritabanı yalnızca talepleri ve işlem geçmişini tutar.
const crypto = require("crypto");
const C = require("./chain/curve");
const referrals = require("./referrals");
const { AppError, bad, notFound } = require("./errors");

const ASSETS = ["USDT", "MST"];
const SOL_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const TRON_ADDRESS = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/**
 * Üyenin kayıtlı USDT adresi. Simülasyonda Tron (TRC20), BNB Chain/Ethereum (BEP20/ERC20) ve Solana biçimleri kabul edilir;
 * gerçek ağda çekimler Solana'dan gönderildiği için yalnızca Solana adresi.
 */
// Kayıtlı USDT adresinin ağı: simülasyonda Solana, BNB Smart Chain (BEP20) ya da TRON (TRC20); gerçek zincirde yalnızca Solana.
const NETWORKS = {
  SOL: { name: "Solana", re: SOL_ADDRESS, hint: "Solana adresi 32-44 karakterlidir (ör. 7xKX…)." },
  BSC: { name: "BNB Smart Chain (BEP20)", re: EVM_ADDRESS, hint: "BEP20 adresi 0x ile başlar ve 42 karakterlidir." },
  TRX: { name: "TRON (TRC20)", re: TRON_ADDRESS, hint: "TRC20 adresi T ile başlar ve 34 karakterlidir." },
};
const networksFor = (ctx) => (ctx.chain.kind === "sim" ? ["SOL", "BSC", "TRX"] : ["SOL"]);
// Biçimden ağ tahmini: TRON adresleri (T + 33 karakter) Solana biçimine de uyduğu için önce TRON ve BSC denenir.
const guessNetwork = (ctx, a) => ["TRX", "BSC", "SOL"].find((n) => networksFor(ctx).includes(n) && NETWORKS[n].re.test(a)) ?? null;
/** Adres ve ağ birlikte doğrulanır; ağ seçilmezse gerçek zincirde Solana kabul edilir. */
function payoutAddressInput(ctx, v, net) {
  const s = String(v ?? "").trim();
  const allowed = networksFor(ctx);
  // Ağ gönderilmezse (eski istemciler, testler) adresin biçiminden bulunur; arayüz ağı her zaman seçtirir.
  const guess = guessNetwork(ctx, s) ?? "";
  const n = String(net || guess).trim().toUpperCase();
  if (!allowed.includes(n)) throw bad(allowed.length > 1 ? "USDT adresinizin ağını seçin: Solana, BSC (BEP20) ya da TRON (TRC20)." : "Yalnızca Solana ağı desteklenir.");
  if (!s) throw bad("USDT çekim adresinizi girin.");
  if (!NETWORKS[n].re.test(s)) throw bad(`Bu adres ${NETWORKS[n].name} ağına ait değil. ${NETWORKS[n].hint}`);
  return { address: s, network: n };
}
const payoutAddressOf = (ctx, userId) => ctx.db.prepare("SELECT payout_address FROM users WHERE id = ?").get(userId)?.payout_address ?? null;
const payoutNetworkOf = (ctx, userId) => ctx.db.prepare("SELECT payout_network FROM users WHERE id = ?").get(userId)?.payout_network ?? null;

/** Kayıtlı adresi olmayan eski hesaplar için: adres yalnızca bir kez yazılabilir. */
function setPayoutAddress(ctx, userId, input) {
  const { address: addr, network } = payoutAddressInput(ctx, input?.address, input?.network);
  if (addr === addressOf(ctx, userId)) throw bad("Bu adres size ait site adresi; kendi cüzdanınızın adresini girin.");
  if (ctx.db.prepare("SELECT 1 FROM users WHERE payout_address = ? AND id <> ?").get(addr, userId)) throw bad("Bu USDT adresi başka bir hesapta kayıtlı.");
  const r = ctx.db.prepare("UPDATE users SET payout_address = ?, payout_network = ? WHERE id = ? AND payout_address IS NULL").run(addr, network, userId);
  if (!r.changes) throw bad("Kayıtlı adresiniz değiştirilemez.");
  return { payoutAddress: addr, payoutNetwork: network };
}
const DEMO_SEED = "6d73742d64656d6f2d6d61737465722d736565642d6e6f742d666f722d7265616c"; // yalnızca taklit

// ---------------------------------------------------------------- Anahtarlar

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(buf) {
  let n = BigInt("0x" + (Buffer.from(buf).toString("hex") || "0"));
  let out = "";
  while (n > 0n) {
    out = B58[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of buf) {
    if (b !== 0) break;
    out = "1" + out;
  }
  return out;
}

function seedHex(ctx) {
  return ctx.config.custody?.masterSeed || (ctx.chain?.kind === "sim" ? DEMO_SEED : "");
}
const derivedSeed = (ctx, label) => crypto.createHmac("sha256", Buffer.from(seedHex(ctx), "hex")).update(label).digest();

const signers = new Map();
/** Üyenin imzalayıcısı: { address, keypair? }. Taklitte anahtar çifti gerekmez. */
function signerFor(ctx, userId) {
  const key = `${seedHex(ctx)}:${userId}`;
  if (!signers.has(key)) {
    const seed = derivedSeed(ctx, `mst-deposit:${userId}`);
    if (ctx.chain.kind === "sim") {
      signers.set(key, { address: base58(crypto.createHash("sha256").update(seed).digest()) });
    } else {
      const kp = require("@solana/web3.js").Keypair.fromSeed(seed);
      signers.set(key, { address: kp.publicKey.toBase58(), keypair: kp });
    }
  }
  return signers.get(key);
}
const addressOf = (ctx, userId) => signerFor(ctx, userId).address;

// ---------------------------------------------------------------- Kurulum

/** ctx.chain'i kurar. Gerçek modda eksik ayar varsa hata verir. */
function init(ctx) {
  const c = ctx.config.chain;
  const token = require("./token");
  token.load(ctx);
  if (c.mode === "sim") {
    if (!ctx.config.demoMode) throw new Error("CHAIN_MODE=sim yalnızca DEMO_MODE=true ile kullanılabilir (gerçek para yoktur).");
    // setupDemo: token kurulum sihirbazını denemek için boş başlar
    const blank = !ctx.token && !!ctx.config.setupDemo;
    const sm = ctx.config.simMarket;
    const units = (v) => BigInt(Math.round(Number(v) * 1e6));
    const initial = !sm ? undefined
      : sm.poolTokens != null
        ? { supply: units(sm.supply), reserve: units(sm.reserve), poolTokens: units(sm.poolTokens), rewardMint: sm.rewards !== "reserve", adminTokens: (units(sm.supply) * BigInt(Math.round(Number(sm.adminSharePct || 0) * 100))) / 10000n }
        : { supply: units(sm.supply), reserve: units(sm.reserve), virtualSupply: units(sm.virtualSupply ?? 0) };
    ctx.chain = require("./chain/sim").createSimChain(ctx, { blank, initial });
    if (!blank) token.adopt(ctx, "sim");
    // Yalnızca test: bakiye okumasına ağ gecikmesi ekler (yarış durumlarını denemek için)
    const lag = Number(process.env.SIM_LATENCY_MS || 0);
    if (lag > 0) {
      const accounts = ctx.chain.accounts.bind(ctx.chain);
      ctx.chain.accounts = async (o) => { const r = await accounts(o); await new Promise((ok) => setTimeout(ok, lag)); return r; };
    }
    return ctx.chain;
  }
  if (c.mode !== "solana") throw new Error(`Geçersiz CHAIN_MODE: ${c.mode}`);
  if (!c.programId) throw new Error("SOLANA_PROGRAM_ID girilmemiş.");
  if (!/^[0-9a-f]{64}$/i.test(ctx.config.custody.masterSeed)) throw new Error("CUSTODY_MASTER_SEED 64 karakterlik hex olmalı (openssl rand -hex 32).");
  const { Keypair } = require("@solana/web3.js");
  ctx.chain = { kind: "solana" }; // seedHex için
  const feePayer = Keypair.fromSeed(derivedSeed(ctx, "mst-fee-payer"));
  // Davet kayıtlarına ortak imza atan anahtar; yalnızca bu yetkiye sahiptir (para hareket ettiremez)
  const referralAuthority = Keypair.fromSeed(derivedSeed(ctx, "mst-referral-authority"));
  if (!ctx.token && c.market) token.adopt(ctx, c.market);
  ctx.chain = require("./chain/rpc").createRpcChain({ rpcUrl: c.rpcUrl, programId: c.programId, market: ctx.token?.market ?? null, feePayer, referralAuthority });
  return ctx.chain;
}

// Aynı üyenin işlemleri sırayla yürür (ör. aynı anda alım ve çekim talebi aynı parayı iki kez kullanamaz).
// İki katman: süreç içinde bellek sırası, süreçler arasında veritabanı kilidi (user_locks). Böylece aynı
// veritabanıyla birden fazla sunucu süreci çalışsa da bir üyenin aynı anda tek para işlemi yürür.
const LOCK_TTL_MS = 60_000; // kilit bu süre yenilenmezse düşer (süreç çökerse); çalışırken 15 sn'de bir yenilenir
const LOCK_WAIT_MS = 45_000; // bu kadar beklenip kilit alınamazsa işlem reddedilir
async function withUserLock(ctx, userId, fn) {
  const token = crypto.randomBytes(12).toString("hex");
  const take = ctx.db.prepare(
    `INSERT INTO user_locks (user_id, token, expires_at) VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET token = excluded.token, expires_at = excluded.expires_at
     WHERE user_locks.expires_at < ?`,
  );
  const start = Date.now();
  for (let wait = 15; ; wait = Math.min(wait * 2, 250)) {
    const now = Date.now();
    if (take.run(userId, token, now + LOCK_TTL_MS, now).changes === 1) break;
    if (now - start > LOCK_WAIT_MS) throw new AppError(503, "Başka bir işleminiz sürüyor. Biraz sonra tekrar deneyin.");
    await new Promise((r) => setTimeout(r, wait + Math.floor(Math.random() * wait)));
  }
  // Uzun süren zincir işlemlerinde kilidi canlı tut
  const renew = setInterval(() => {
    try { ctx.db.prepare("UPDATE user_locks SET expires_at = ? WHERE user_id = ? AND token = ?").run(Date.now() + LOCK_TTL_MS, userId, token); } catch { /* sonraki turda */ }
  }, LOCK_TTL_MS / 4);
  renew.unref?.();
  try {
    return await fn();
  } finally {
    clearInterval(renew);
    ctx.db.prepare("DELETE FROM user_locks WHERE user_id = ? AND token = ?").run(userId, token);
  }
}

const queues = new Map();
function serial(ctx, userId, fn) {
  const prev = queues.get(userId) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(() => withUserLock(ctx, userId, fn));
  const tail = run.catch(() => {});
  queues.set(userId, tail);
  tail.then(() => queues.get(userId) === tail && queues.delete(userId));
  return run;
}

/** Zincirden gelen hatayı kullanıcıya gösterilecek 400 hatasına çevirir. */
async function onChain(fn) {
  try {
    return await fn();
  } catch (e) {
    if (e.status) throw e;
    throw bad(String(e.message || e).replace(/\.$/, "") + ".");
  }
}

// ---------------------------------------------------------------- Biçimlendirme

const units = (text, field = "Tutar") => {
  const u = C.toUnits(text);
  if (u === null) throw bad(`${field} geçerli bir sayı olmalı (en fazla 6 ondalık).`);
  if (u <= 0n) throw bad(`${field} sıfırdan büyük olmalı.`);
  return u;
};
const F = C.fromUnits;

function fmtPlan(p) {
  return {
    index: p.index,
    lockDays: p.lockDays,
    dailyPct: p.dailyBps / 100,
    earlyPenaltyPct: p.penaltyBps / 100,
    minAmount: F(p.minAmount),
    active: p.active,
  };
}
function fmtPosition(p, now) {
  const pending = C.pendingReward(p, now);
  const early = now < p.unlockTs;
  const penalty = early ? (p.amount * BigInt(p.penaltyBps)) / C.BPS : 0n;
  return {
    address: p.address,
    planIndex: p.planIndex,
    amount: F(p.amount),
    dailyPct: p.dailyBps / 100,
    dailyReward: F(C.dailyReward(p.amount, p.dailyBps)),
    earlyPenaltyPct: p.penaltyBps / 100,
    pendingReward: F(pending),
    claimed: F(p.claimed),
    startedAt: p.startTs,
    unlockAt: p.unlockTs,
    matured: !early,
    // Referans ödülü: vade dolmadan bozdurulamaz
    referral: !!p.locked,
    canUnstake: !(early && p.locked),
    // Şimdi bitirilirse cüzdana dönecek MST (stake - cayma bedeli + vade sonrası ödül)
    unstakeReturn: F(p.amount - penalty + (early ? 0n : pending)),
    // Ödülün saniyelik artışı (arayüzde canlı sayaç için)
    rewardPerSecond: now < p.unlockTs || p.unlockTs <= p.startTs ? Number(p.amount) * p.dailyBps / 1e4 / 86400 / 1e6 : 0,
  };
}

// ---------------------------------------------------------------- Kayıt

function log(ctx, userId, kind, { usdt = 0n, mst = 0n, fee = 0n, price = null, signature = null } = {}) {
  ctx.db
    .prepare("INSERT INTO activity (user_id, kind, usdt, mst, fee, price, signature, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(userId, kind, Number(usdt), Number(mst), Number(fee), price, signature, ctx.chain.now());
}

function pendingPayouts(ctx, userId) {
  const out = { USDT: 0n, MST: 0n };
  for (const r of ctx.db.prepare("SELECT asset, SUM(amount) AS t FROM payouts WHERE user_id = ? AND status IN ('pending', 'sending') GROUP BY asset").all(userId))
    out[r.asset] = BigInt(r.t);
  return out;
}

// ---------------------------------------------------------------- Piyasa

async function market(ctx) {
  const st = await ctx.chain.state();
  const now = ctx.chain.now();
  const hist = ctx.db
    .prepare("SELECT created_at AS t, price AS p, CASE WHEN kind IN ('buy', 'sell', 'claim_usdt') THEN usdt ELSE 0 END AS v FROM activity WHERE price IS NOT NULL AND created_at >= ? ORDER BY id")
    .all(now - 7 * 86400)
    .map((h) => ({ t: h.t, p: h.p, v: Number(h.v) / 1e6 }));
  const day = hist.filter((h) => h.t >= now - 86400);
  const before = ctx.db.prepare("SELECT price FROM activity WHERE price IS NOT NULL AND created_at < ? ORDER BY id DESC LIMIT 1").get(now - 86400)?.price;
  const open = before ?? day[0]?.p ?? st.price;
  const vol = ctx.db.prepare("SELECT COALESCE(SUM(usdt), 0) AS v, COUNT(*) AS n FROM activity WHERE kind IN ('buy', 'sell', 'claim_usdt') AND created_at >= ?").get(now - 86400);
  const trades = ctx.db
    .prepare("SELECT kind, usdt, mst, price, created_at FROM activity WHERE kind IN ('buy', 'sell', 'claim_usdt') ORDER BY id DESC LIMIT 20")
    .all()
    .map((r) => ({ side: r.kind === "buy" ? "buy" : "sell", usdt: F(BigInt(r.usdt)), mst: F(BigInt(r.mst)), price: r.price, t: r.created_at }));
  return {
    now,
    price: st.price,
    change24h: open ? (st.price - open) / open : 0,
    high24h: Math.max(st.price, ...day.map((h) => h.p)),
    low24h: Math.min(st.price, ...day.map((h) => h.p)),
    volume24h: F(BigInt(vol.v)),
    trades24h: vol.n,
    reserve: F(st.reserve),
    supply: F(st.supply),
    virtualSupply: F(st.virtualSupply),
    // Sabit arzlı havuz (simülasyon): havuzdaki token, ödül deposu ve dolaşımdaki token
    pool: st.poolTokens !== undefined
      ? { tokens: F(st.poolTokens), rewardReserve: st.rewardReserve === null ? null : F(st.rewardReserve), rewardMint: st.rewardReserve === null, circulating: F(st.supply - st.poolTokens - (st.rewardReserve ?? 0n)) }
      : null,
    totalStaked: F(st.totalStaked),
    feePct: st.feeBps / 100,
    paused: st.paused,
    plans: st.plans.map(fmtPlan),
    // Geliştirici payı: kilitli, kilit açılınca pay + kilit boyunca biriken ödül basılır (herkese açık)
    dev: st.founder
      ? { wallet: st.founder.beneficiary, amount: F(st.founder.amount), reward: F(st.founder.reward), total: F(st.founder.total), dailyPct: st.founder.dailyBps / 100, startTs: st.founder.startTs, unlockTs: st.founder.unlockTs, released: !!st.founder.released, rewardClaimed: F(st.founder.rewardClaimed ?? 0n), principalMinted: F(st.founder.principalMinted ?? 0n), lastMintTs: st.founder.lastMintTs ?? 0, mintCap: F((st.supply * 100n) / 10000n), mintInterval: 3600 }
      : null,
    history: hist,
    trades,
    // Tarayıcının fiyat hesabı (curve.js) için birim cinsinden durum
    curve: { reserve: String(st.reserve), supply: String(st.supply), virtualSupply: String(st.virtualSupply), feeBps: st.feeBps, ...(st.poolTokens !== undefined ? { poolTokens: String(st.poolTokens) } : {}) },
  };
}

// ---------------------------------------------------------------- Üye hesabı

async function accountRaw(ctx, userId) {
  const addr = addressOf(ctx, userId);
  return (await ctx.chain.accounts([addr])).get(addr);
}

async function account(ctx, userId) {
  const a = await accountRaw(ctx, userId);
  const now = ctx.chain.now();
  const held = pendingPayouts(ctx, userId);
  let staked = 0n, pending = 0n, perSec = 0;
  const positions = a.positions.map((p) => {
    staked += p.amount;
    pending += C.pendingReward(p, now);
    const f = fmtPosition(p, now);
    perSec += f.rewardPerSecond;
    return f;
  });
  const avail = (k, v) => (v - held[k] > 0n ? v - held[k] : 0n);
  return {
    now,
    address: a ? addressOf(ctx, userId) : null,
    network: ctx.chain.kind === "sim" ? "Solana (demo)" : `Solana${ctx.config.chain.cluster === "mainnet-beta" ? "" : ` (${ctx.config.chain.cluster})`}`,
    balances: {
      USDT: { total: F(a.usdt), available: F(avail("USDT", a.usdt)), pendingPayout: F(held.USDT) },
      MST: { total: F(a.mst), available: F(avail("MST", a.mst)), pendingPayout: F(held.MST) },
    },
    staking: { staked: F(staked), pendingReward: F(pending), rewardPerSecond: perSec, positions },
  };
}

async function history(ctx, userId) {
  const acts = ctx.db
    .prepare("SELECT id, kind, usdt, mst, fee, price, signature, created_at FROM activity WHERE user_id = ? ORDER BY id DESC LIMIT 100")
    .all(userId)
    .map((r) => ({ ...r, usdt: F(BigInt(r.usdt)), mst: F(BigInt(r.mst)), fee: F(BigInt(r.fee)) }));
  const payouts = ctx.db.prepare("SELECT * FROM payouts WHERE user_id = ? ORDER BY id DESC LIMIT 50").all(userId).map(fmtPayout);
  const deposits = ctx.db.prepare("SELECT * FROM deposits WHERE user_id = ? ORDER BY id DESC LIMIT 50").all(userId).map(fmtDeposit);
  return { activity: acts, payouts, deposits, payoutAddress: payoutAddressOf(ctx, userId), payoutNetwork: payoutNetworkOf(ctx, userId) };
}

/** İşlemden önce ve sonra bakiyeye bakarak gerçekleşen miktarları bulur. */
async function measured(ctx, userId, fn) {
  const before = await accountRaw(ctx, userId);
  const signature = await onChain(fn);
  const after = await accountRaw(ctx, userId);
  const st = await ctx.chain.state();
  return { signature, dUsdt: after.usdt - before.usdt, dMst: after.mst - before.mst, price: st.price, st };
}

async function freeBalance(ctx, userId, asset) {
  const a = await accountRaw(ctx, userId);
  const held = pendingPayouts(ctx, userId)[asset];
  const v = (asset === "USDT" ? a.usdt : a.mst) - held;
  return v > 0n ? v : 0n;
}

// ---------------------------------------------------------------- Al / Sat

function slip(ctx, v) {
  return (v * BigInt(10_000 - ctx.config.custody.slippageBps)) / 10_000n;
}

function buy(ctx, userId, { usdt }) {
  const amount = units(usdt, "USDT tutarı");
  return serial(ctx, userId, async () => {
    if ((await freeBalance(ctx, userId, "USDT")) < amount) throw bad("USDT bakiyeniz yetersiz.");
    const st = await ctx.chain.state();
    if (st.paused) throw bad("Alım şu an durduruldu.");
    const q = C.quoteBuy(st, amount);
    if (q.tokens <= 0n) throw bad("Tutar çok küçük.");
    const signer = signerFor(ctx, userId);
    // Davetle gelen üyenin ilk alımı: program davet edene basılan MST'nin %10'unu kilitli stake olarak basar.
    const ref = referrals.pendingFor(ctx, userId);
    let refChain = null;
    if (ref) {
      refChain = await ctx.chain.referral(signer.address);
      if (refChain?.rewarded) referrals.markRewarded(ctx, userId, 0n, null); // zincirde zaten verilmiş
    }
    let referrerAddr = ref && !refChain?.rewarded ? (refChain?.referrer ?? addressOf(ctx, ref.referrer_id)) : null;
    // Zincirde referans yetkilisi bu sunucunun anahtarı değilse davet kaydı açılamaz: alım ödülsüz yapılır,
    // davet bekler (yönetim panelinde uyarı görünür). Alım hiçbir zaman bu yüzden başarısız olmaz.
    if (referrerAddr && !refChain && ctx.chain.referralReady && !(await ctx.chain.referralReady())) {
      console.warn(`Referans yetkilisi zincirde ayarlı değil (${ctx.chain.referralAuthority}); üye ${userId} için ödül verilmedi.`);
      referrerAddr = null;
    }
    const m = await measured(ctx, userId, () =>
      referrerAddr
        ? ctx.chain.buyReferred(signer, amount, slip(ctx, q.tokens), referrerAddr, !refChain)
        : ctx.chain.buy(signer, amount, slip(ctx, q.tokens)),
    );
    log(ctx, userId, "buy", { usdt: amount, mst: m.dMst, fee: q.fee, price: m.price, signature: m.signature });
    if (referrerAddr) {
      const bonus = referrals.bonusFor(m.dMst);
      referrals.markRewarded(ctx, userId, bonus, m.signature);
      if (bonus > 0n) log(ctx, ref.referrer_id, "referral", { mst: bonus, signature: m.signature });
    }
    return { signature: m.signature, spent: F(amount), received: F(m.dMst), price: m.price };
  });
}

function sell(ctx, userId, { mst }) {
  const amount = units(mst, "MST miktarı");
  return serial(ctx, userId, async () => {
    if ((await freeBalance(ctx, userId, "MST")) < amount) throw bad("MST bakiyeniz yetersiz.");
    const q = C.quoteSell(await ctx.chain.state(), amount);
    if (!q || q.out <= 0n) throw bad("Miktar çok küçük ya da kasa yetersiz.");
    const m = await measured(ctx, userId, () => ctx.chain.sell(signerFor(ctx, userId), amount, slip(ctx, q.out)));
    log(ctx, userId, "sell", { usdt: m.dUsdt, mst: amount, fee: q.fee, price: m.price, signature: m.signature });
    return { signature: m.signature, sold: F(amount), received: F(m.dUsdt), price: m.price };
  });
}

// ---------------------------------------------------------------- Stake

/**
 * Herkese açık RPC'ler yeni açılan ya da kapanan stake kayıtlarını birkaç saniye geç listeleyebilir.
 * İşlemden sonra kayıt listesi beklenen hale gelene kadar kısa bir süre bekler (en çok ~15 sn).
 */
async function settlePositions(ctx, userId, ok) {
  if (ctx.chain.kind === "sim") return;
  for (let i = 0; i < 20; i++) {
    const a = await accountRaw(ctx, userId).catch(() => null);
    if (a && ok(a.positions)) return;
    await new Promise((r) => setTimeout(r, 750));
  }
}

function stake(ctx, userId, { planIndex = 0, amount }) {
  const a = units(amount, "Stake miktarı");
  return serial(ctx, userId, async () => {
    const st = await ctx.chain.state();
    const plan = st.plans[Number(planIndex)];
    if (!plan || !plan.active) throw bad("Bu plan şu an açık değil.");
    if (a < plan.minAmount) throw bad(`Bu planda en az ${F(plan.minAmount)} ${ctx.config.token.symbol} stake edilebilir.`);
    if ((await freeBalance(ctx, userId, "MST")) < a) throw bad("MST bakiyeniz yetersiz.");
    const before = (await accountRaw(ctx, userId)).positions.length;
    const signature = await onChain(() => ctx.chain.stake(signerFor(ctx, userId), Number(planIndex), a));
    log(ctx, userId, "stake", { mst: a, signature });
    await settlePositions(ctx, userId, (ps) => ps.length > before);
    return { signature, staked: F(a) };
  });
}

async function ownPosition(ctx, userId, address) {
  const a = await accountRaw(ctx, userId);
  const p = a.positions.find((x) => x.address === address);
  if (!p) throw notFound("Stake bulunamadı.");
  return p;
}

/** mode: "token" (cüzdana MST), "compound" (stake'e ekle), "usdt" (USDT olarak) */
function claim(ctx, userId, address, mode = "token") {
  if (!["token", "compound", "usdt"].includes(mode)) throw bad("Geçersiz çekim şekli.");
  return serial(ctx, userId, async () => {
    const p = await ownPosition(ctx, userId, String(address));
    const reward = C.pendingReward(p, ctx.chain.now());
    if (reward <= 0n) throw bad("Çekilecek ödül yok.");
    const signer = signerFor(ctx, userId);
    if (mode === "usdt") {
      // Ödül işlem anında biraz daha artar; satılacak miktar şimdiki ödüldür, fazlası cüzdanda kalır.
      const q = C.quoteSell(await ctx.chain.state(), reward);
      if (!q || q.out <= 0n) throw bad("Ödül USDT'ye çevrilemeyecek kadar küçük.");
      const m = await measured(ctx, userId, () => ctx.chain.claimToUsdt(signer, p.address, reward, slip(ctx, q.out)));
      log(ctx, userId, "claim_usdt", { usdt: m.dUsdt, mst: reward, fee: q.fee, price: m.price, signature: m.signature });
      return { signature: m.signature, reward: F(reward), received: F(m.dUsdt), mode };
    }
    const m = await measured(ctx, userId, () => ctx.chain.claim(signer, p.address, mode === "compound"));
    const got = mode === "compound" ? reward : m.dMst;
    log(ctx, userId, mode === "compound" ? "compound" : "claim", { mst: got, signature: m.signature });
    return { signature: m.signature, reward: F(got), mode };
  });
}

function unstake(ctx, userId, address) {
  return serial(ctx, userId, async () => {
    const p = await ownPosition(ctx, userId, String(address));
    if (p.locked && ctx.now() < p.unlockTs) throw bad("Bu stake vade dolmadan bozdurulamaz.");
    const m = await measured(ctx, userId, () => ctx.chain.unstake(signerFor(ctx, userId), p.address));
    log(ctx, userId, "unstake", { mst: m.dMst, signature: m.signature });
    await settlePositions(ctx, userId, (ps) => !ps.some((x) => x.address === p.address));
    return { signature: m.signature, returned: F(m.dMst) };
  });
}

// ---------------------------------------------------------------- Demo

/** Üyenin kendi isteğiyle test USDT alması (MEMBER_FAUCET kapalıyken yalnızca simüle alıcılar kullanır) */
function memberFaucet(ctx, userId) {
  if (!ctx.config.memberFaucet) throw bad("USDT'yi yönetici aktarır.");
  return faucet(ctx, userId);
}

const simOnly = (ctx) => {
  if (!ctx.config.demoMode || ctx.chain.kind !== "sim") throw bad("Bu işlem yalnızca simülasyonda yapılabilir.");
};
function usdtUnits(v) {
  const u = C.toUnits(v);
  if (u === null || u <= 0n) throw bad("Geçerli bir USDT miktarı girin.");
  if (u > 100_000_000n * C.U) throw bad("Tek seferde en fazla 100.000.000 USDT.");
  return u;
}

/** Yöneticinin hayali USDT hazinesi: yöneticinin site adresindeki USDT */
async function treasury(ctx, adminId) {
  simOnly(ctx);
  const address = addressOf(ctx, adminId);
  const acc = (await ctx.chain.accounts([address])).get(address);
  return { address, usdt: F(acc.usdt) };
}

/** Hazineye hayali USDT ekler (simülasyon) */
function treasuryAdd(ctx, adminId, input) {
  simOnly(ctx);
  const amount = usdtUnits(input?.amount);
  return serial(ctx, adminId, async () => {
    await ctx.chain.faucet(addressOf(ctx, adminId), amount);
    return treasury(ctx, adminId);
  });
}

/** Yönetici hazinesinden bir üyeye USDT aktarır (simülasyon) */
function grantUsdt(ctx, adminId, userId, input) {
  simOnly(ctx);
  const user = ctx.db.prepare("SELECT id, role FROM users WHERE id = ?").get(userId);
  if (!user || user.role !== "user") throw bad("Üye bulunamadı.");
  const amount = usdtUnits(input?.amount);
  return serial(ctx, adminId, async () => {
    const signature = await onChain(() => ctx.chain.transfer(signerFor(ctx, adminId), "USDT", addressOf(ctx, userId), amount));
    log(ctx, userId, "faucet", { usdt: amount, signature });
    return { amount: F(amount), signature, treasury: await treasury(ctx, adminId) };
  });
}

/** Yöneticinin token cüzdanı: kurulumda ayrılan pay ve şu anki bakiye */
async function tokenWallet(ctx, adminId) {
  simOnly(ctx);
  const address = addressOf(ctx, adminId);
  const acc = (await ctx.chain.accounts([address])).get(address);
  const alloc = ctx.chain.adminAlloc ? ctx.chain.adminAlloc() : { amount: 0n, sharePct: 0 };
  const sent = ctx.db.prepare("SELECT COALESCE(SUM(mst), 0) AS t, COUNT(*) AS n FROM activity WHERE kind = 'airdrop'").get();
  return {
    address,
    mst: F(acc.mst),
    initial: F(alloc.amount),
    sharePct: alloc.sharePct,
    sent: F(BigInt(sent.t)),
    sentCount: sent.n,
  };
}

/**
 * Yönetici cüzdanından üyelere token aktarır (simülasyon). input.to: "all" ya da üye id listesi;
 * input.amount: üye başına miktar. Toplam, yöneticinin bakiyesini aşamaz.
 */
function sendTokens(ctx, adminId, input) {
  simOnly(ctx);
  const amount = C.toUnits(String(input?.amount ?? ""));
  if (amount === null || amount <= 0n) throw bad("Geçerli bir token miktarı girin.");
  const ids = input?.to === "all"
    ? ctx.db.prepare("SELECT id, email FROM users WHERE role = 'user' ORDER BY id").all().filter((r) => !ctx.hiddenUsers?.has(r.email)).map((r) => r.id)
    : [...new Set((Array.isArray(input?.to) ? input.to : []).map(Number))];
  if (!ids.length) throw bad("Alıcı seçin.");
  if (ids.length > 5000) throw bad("Tek seferde en fazla 5.000 üyeye gönderilebilir.");
  const valid = new Set(ctx.db.prepare(`SELECT id FROM users WHERE role = 'user' AND id IN (${ids.map(() => "?").join(",")})`).all(...ids).map((r) => r.id));
  if (valid.size !== ids.length) throw bad("Üye bulunamadı.");
  const total = amount * BigInt(ids.length);
  return serial(ctx, adminId, async () => {
    const me = addressOf(ctx, adminId);
    const have = (await ctx.chain.accounts([me])).get(me).mst;
    if (have < total) throw bad(`Cüzdanınızda yeterli token yok: ${ids.length} üye × ${F(amount)} = ${F(total)} gerekli, bakiyeniz ${F(have)}.`);
    for (const id of ids) {
      const signature = await onChain(() => ctx.chain.transfer(signerFor(ctx, adminId), "MST", addressOf(ctx, id), amount));
      log(ctx, id, "airdrop", { mst: amount, signature });
    }
    return { count: ids.length, amount: F(amount), total: F(total), wallet: await tokenWallet(ctx, adminId) };
  });
}

/** Stake planını değiştirir (simülasyon; gerçek ağda planı programın yönetici cüzdanı değiştirir) */
async function setPlan(ctx, index, input) {
  simOnly(ctx);
  const st = await ctx.chain.state();
  const cur = st.plans[index];
  if (!cur) throw bad("Plan bulunamadı.");
  const num = (v, lo, hi, msg) => {
    const n = Number(String(v ?? "").replace(",", "."));
    if (!Number.isFinite(n) || n < lo || n > hi) throw bad(msg);
    return n;
  };
  const dailyBps = Math.round(num(input.dailyPct, 0, 10, "Günlük oran %0 ile %10 arasında olmalı.") * 100);
  const lockDays = Math.round(num(input.lockDays, 0, 3650, "Kilit 0 ile 3650 gün arasında olmalı."));
  const penaltyBps = Math.round(num(input.earlyPenaltyPct, 0, 90, "Cayma bedeli %0 ile %90 arasında olmalı.") * 100);
  const minAmount = C.toUnits(String(input.minAmount ?? ""));
  if (minAmount === null) throw bad("En az stake miktarı geçersiz.");
  await ctx.chain.setPlan(index, { lockDays, dailyBps, penaltyBps, minAmount, active: input.active !== false });
  return fmtPlan({ index, lockDays, dailyBps, penaltyBps, minAmount, active: input.active !== false });
}

function faucet(ctx, userId) {
  if (!ctx.config.demoMode || ctx.chain.kind !== "sim") throw bad("Test USDT yalnızca demoda verilir.");
  return serial(ctx, userId, async () => {
    const amount = 1000n * C.U;
    const signature = await ctx.chain.faucet(addressOf(ctx, userId), amount);
    log(ctx, userId, "faucet", { usdt: amount, signature });
    return { amount: F(amount) };
  });
}

// ---------------------------------------------------------------- Çekim

function fmtPayout(r) {
  return { id: r.id, asset: r.asset, amount: F(BigInt(r.amount)), address: r.address, status: r.status, signature: r.signature, error: r.error, createdAt: r.created_at, reviewedAt: r.reviewed_at };
}

function requestPayout(ctx, userId, { asset = "USDT", amount, address }) {
  // Dışarıya yalnızca USDT çekilir; token site içinde kalır (satıp USDT olarak çekilebilir).
  if (asset !== "USDT") throw bad("Yalnızca USDT çekilebilir. Tokeninizi Piyasa'da satıp USDT olarak çekebilirsiniz.");
  const a = units(amount);
  // Çekim yalnızca üyenin kayıtlı adresine yapılır; başka adres yazılırsa talep reddedilir.
  const to = payoutAddressOf(ctx, userId);
  if (!to) throw bad("Önce USDT çekim adresinizi kaydedin.");
  if (address != null && String(address).trim() && String(address).trim() !== to) throw bad("Çekim yalnızca kayıtlı adresinize yapılabilir.");
  const min = C.toUnits(ctx.config.custody.minPayout[asset]);
  if (a < min) throw bad(`En az ${F(min)} ${asset === "MST" ? ctx.config.token.symbol : asset} çekebilirsiniz.`);
  return serial(ctx, userId, async () => {
    const acc = await accountRaw(ctx, userId);
    const have = asset === "USDT" ? acc.usdt : acc.mst;
    // Kontrol ve kayıt tek SQL komutunda: bekleyen çekimler + bu talep adresteki bakiyeyi aşarsa satır eklenmez.
    // SQLite bu komutu bütün sunucu süreçleri arasında bölünmeden çalıştırır.
    const r = ctx.db
      .prepare(
        `INSERT INTO payouts (user_id, asset, amount, address, status, created_at)
         SELECT ?, ?, ?, ?, 'pending', ?
         WHERE (SELECT COALESCE(SUM(amount), 0) FROM payouts WHERE user_id = ? AND asset = ? AND status IN ('pending', 'sending')) + ? <= ?`,
      )
      .run(userId, asset, Number(a), to, ctx.chain.now(), userId, asset, Number(a), Number(have));
    if (!r.changes) throw bad("Bakiyeniz yetersiz (bekleyen çekimler düşüldü).");
    return { id: Number(r.lastInsertRowid) };
  });
}

// ---------------------------------------------------------------- Yatırma bildirimi (simülasyon)

function fmtDeposit(r) {
  return { id: r.id, amount: F(BigInt(r.amount)), fromAddress: r.from_address, toAddress: r.to_address ?? null, depNetwork: r.network ?? null, txid: r.txid, status: r.status, signature: r.signature, createdAt: r.created_at, reviewedAt: r.reviewed_at };
}

/** Simülasyonda platformun yatırma adresi: yöneticinin hayali cüzdanının adresi. */
// Platformun yatırma adresleri: yönetici her ağ için bir adres kaydeder; üye kendi ağının adresini görür.
const depKey = (n) => `deposit_address_${n}`;
const getMeta = (ctx, k) => ctx.db.prepare("SELECT value FROM meta WHERE key = ?").get(k)?.value ?? null;
function depositAddresses(ctx) {
  return Object.fromEntries(networksFor(ctx).map((n) => [n, getMeta(ctx, depKey(n))]));
}
function setDepositAddresses(ctx, input) {
  simOnly(ctx);
  // Simülasyonda gerçek yatırma adresi gösterilmez: katılımcılar yanlışlıkla gerçek para göndermesin.
  throw bad("Bu bir simülasyondur: yatırma yapılmaz. Bakiyeyi yönetici hayali USDT olarak ekler; hiçbir adrese gerçek para göndermeyin.");
  const next = {};
  for (const n of networksFor(ctx)) {
    if (input?.[n] === undefined) continue;
    const v = String(input[n] ?? "").trim();
    if (v && !NETWORKS[n].re.test(v)) throw bad(`${NETWORKS[n].name} adresi geçersiz. ${NETWORKS[n].hint}`);
    next[n] = v || null;
  }
  const put = ctx.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  const del = ctx.db.prepare("DELETE FROM meta WHERE key = ?");
  for (const [n, v] of Object.entries(next)) (v ? put.run(depKey(n), v) : del.run(depKey(n)));
  return depositAddresses(ctx);
}
/** Üyenin ağı: kayıtta seçilen ağ; eski hesaplarda kayıtlı adresin biçiminden bulunur. */
function memberNetwork(ctx, userId) {
  const net = payoutNetworkOf(ctx, userId);
  if (net) return net;
  const a = payoutAddressOf(ctx, userId);
  return a ? guessNetwork(ctx, a) : null;
}
/** Simülasyonda üyenin göreceği yatırma adresi: yöneticinin, üyenin ağı için kaydettiği adres. */
function depositTarget(ctx, userId) {
  simOnly(ctx);
  throw bad("Bu bir simülasyondur: yatırma yapılmaz. Bakiyeyi yönetici hayali USDT olarak ekler; hiçbir adrese gerçek para göndermeyin.");
  const network = memberNetwork(ctx, userId);
  if (!network) throw bad("Önce USDT adresinizi ve ağını kaydedin.");
  return { network, networkName: NETWORKS[network].name, address: getMeta(ctx, depKey(network)) };
}

/** Üye, kayıtlı adresinden USDT gönderdiğini bildirir. Gönderen adres her zaman kayıtlı adrestir. */
function requestDeposit(ctx, userId, input) {
  simOnly(ctx);
  throw bad("Bu bir simülasyondur: yatırma yapılmaz. Bakiyeyi yönetici hayali USDT olarak ekler; hiçbir adrese gerçek para göndermeyin.");
  const from = payoutAddressOf(ctx, userId);
  if (!from) throw bad("Önce USDT adresinizi kaydedin; yatırmalar bu adresten tanınır.");
  const target = depositTarget(ctx, userId);
  if (!target.address) throw bad(`${target.networkName} ağı için yatırma adresi henüz ayarlanmadı. Yöneticiyle iletişime geçin.`);
  const amount = usdtUnits(input?.amount);
  const txid = String(input?.txid ?? "").trim().slice(0, 120) || null;
  if (txid && !/^[0-9A-Za-z]{16,120}$/.test(txid)) throw bad("İşlem kodu yalnızca harf ve rakamdan oluşmalı.");
  const open = ctx.db.prepare("SELECT COUNT(*) AS n FROM deposits WHERE user_id = ? AND status = 'pending'").get(userId).n;
  if (open >= 5) throw bad("Onay bekleyen en fazla 5 yatırma bildiriminiz olabilir.");
  if (txid && ctx.db.prepare("SELECT 1 FROM deposits WHERE txid = ? AND status <> 'rejected'").get(txid)) throw bad("Bu işlem kodu daha önce bildirilmiş.");
  const r = ctx.db
    .prepare("INSERT INTO deposits (user_id, amount, from_address, txid, status, created_at, network, to_address) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)")
    .run(userId, Number(amount), from, txid, ctx.chain.now(), target.network, target.address);
  return { id: Number(r.lastInsertRowid) };
}

function cancelDeposit(ctx, userId, id) {
  const r = ctx.db.prepare("UPDATE deposits SET status = 'rejected', reviewed_at = ? WHERE id = ? AND user_id = ? AND status = 'pending'").run(ctx.chain.now(), id, userId);
  if (!r.changes) throw notFound("Bekleyen yatırma bildirimi bulunamadı.");
}

/** Yönetici onayı: tutar yöneticinin hayali cüzdanından üyenin bakiyesine geçer. */
async function reviewDeposit(ctx, adminId, id, approve) {
  simOnly(ctx);
  const row = ctx.db.prepare("SELECT * FROM deposits WHERE id = ?").get(id);
  if (!row) throw notFound("Yatırma bildirimi bulunamadı.");
  if (row.status !== "pending") throw bad("Bu bildirim zaten işlenmiş.");
  const now = ctx.chain.now();
  if (!approve) {
    ctx.db.prepare("UPDATE deposits SET status = 'rejected', reviewed_at = ?, reviewed_by = ? WHERE id = ? AND status = 'pending'").run(now, adminId, id);
    return { status: "rejected" };
  }
  return serial(ctx, adminId, async () => {
    // Aynı bildirim iki kez onaylanamaz: önce durumu kilitle
    const claim = ctx.db.prepare("UPDATE deposits SET status = 'approved', reviewed_at = ?, reviewed_by = ? WHERE id = ? AND status = 'pending'").run(now, adminId, id);
    if (!claim.changes) throw bad("Bu bildirim zaten işlenmiş.");
    try {
      const amount = BigInt(row.amount);
      const signature = await onChain(() => ctx.chain.transfer(signerFor(ctx, adminId), "USDT", addressOf(ctx, row.user_id), amount));
      ctx.db.prepare("UPDATE deposits SET signature = ? WHERE id = ?").run(signature, id);
      log(ctx, row.user_id, "faucet", { usdt: amount, signature });
      return { status: "approved", signature };
    } catch (err) {
      ctx.db.prepare("UPDATE deposits SET status = 'pending', reviewed_at = NULL, reviewed_by = NULL WHERE id = ?").run(id);
      throw err;
    }
  });
}

function cancelPayout(ctx, userId, id) {
  const r = ctx.db.prepare("UPDATE payouts SET status = 'rejected', error = 'Üye iptal etti', reviewed_at = ? WHERE id = ? AND user_id = ? AND status = 'pending'").run(ctx.chain.now(), id, userId);
  if (!r.changes) throw notFound("Bekleyen çekim talebi bulunamadı.");
}

/** Yönetici onayı: para üyenin adresinden dış adrese gönderilir. Red: talep kapanır (para zaten üyede). */
async function reviewPayout(ctx, adminId, id, approve) {
  const row = ctx.db.prepare("SELECT * FROM payouts WHERE id = ?").get(id);
  if (!row) throw notFound("Çekim talebi bulunamadı.");
  if (row.status !== "pending") throw bad("Bu talep zaten işlenmiş.");
  const now = ctx.chain.now();
  if (!approve) {
    ctx.db.prepare("UPDATE payouts SET status = 'rejected', reviewed_at = ?, reviewed_by = ? WHERE id = ? AND status = 'pending'").run(now, adminId, id);
    return { status: "rejected" };
  }
  // Önce "sending" olarak işaretle: aynı talep iki kez gönderilemez
  const claimRow = ctx.db.prepare("UPDATE payouts SET status = 'sending', reviewed_by = ? WHERE id = ? AND status = 'pending'").run(adminId, id);
  if (!claimRow.changes) throw bad("Bu talep zaten işleniyor.");
  return serial(ctx, row.user_id, async () => {
    try {
      const a = await accountRaw(ctx, row.user_id);
      const have = row.asset === "USDT" ? a.usdt : a.mst;
      if (have < BigInt(row.amount)) throw bad("Üyenin adresinde yeterli bakiye yok (alım ya da stake yapmış olabilir).");
      const signature = await onChain(() => ctx.chain.transfer(signerFor(ctx, row.user_id), row.asset, row.address, BigInt(row.amount)));
      ctx.db.prepare("UPDATE payouts SET status = 'sent', signature = ?, error = NULL, reviewed_at = ? WHERE id = ?").run(signature, ctx.chain.now(), id);
      log(ctx, row.user_id, "payout", row.asset === "USDT" ? { usdt: BigInt(row.amount), signature } : { mst: BigInt(row.amount), signature });
      return { status: "sent", signature };
    } catch (e) {
      ctx.db.prepare("UPDATE payouts SET status = 'pending', error = ? WHERE id = ?").run(String(e.message), id);
      throw e;
    }
  });
}

module.exports = {
  init, signerFor, addressOf, serial, onChain, market, account, history, buy, sell, stake, claim, unstake, faucet,
  memberFaucet, treasury, treasuryAdd, grantUsdt, setPlan, tokenWallet, sendTokens,
  requestPayout, cancelPayout, reviewPayout, fmtPayout, payoutAddressInput, payoutAddressOf, payoutNetworkOf, setPayoutAddress, NETWORKS, networksFor,
  fmtDeposit, depositTarget, depositAddresses, setDepositAddresses, requestDeposit, cancelDeposit, reviewDeposit, fmtPosition, fmtPlan, accountRaw, base58,
};
