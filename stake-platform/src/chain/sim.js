// Solana programının veritabanında çalışan taklidi: demo ve testler için.
// Formüller ve kurallar programla aynıdır (curve.js): alımda %ücret + basım, satımda yakım,
// stake ödülü saniye saniye birikir ve vade sonunda durur, vadesinden önce bitirilen stake'ten
// cayma bedeli yakılır. Sabit arzlı havuz modunda (simülasyon) alım-satım havuzdan yapılır, ödüller ödül deposundan ödenir.
// Referanslı ilk alımda davet edene basılan MST'nin %10'u kilitli stake olur. Gerçek para yoktur; demo modunda "Test USDT al" bu taklide USDT basar.
const crypto = require("crypto");
const C = require("./curve");
// Programdaki FOUNDER_MINT_CAP_BPS / FOUNDER_MINT_INTERVAL ile aynı
const FOUNDER_MINT_CAP_BPS = 100n;
const FOUNDER_MINT_INTERVAL = 3600;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sim_state (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sim_tokens (
  owner  TEXT NOT NULL,
  asset  TEXT NOT NULL CHECK (asset IN ('USDT', 'MST', 'SOL')),
  amount INTEGER NOT NULL CHECK (amount >= 0),
  PRIMARY KEY (owner, asset)
);
CREATE TABLE IF NOT EXISTS sim_positions (
  address     TEXT PRIMARY KEY,
  owner       TEXT NOT NULL,
  plan_index  INTEGER NOT NULL,
  amount      INTEGER NOT NULL,
  daily_bps   INTEGER NOT NULL,
  penalty_bps INTEGER NOT NULL,
  start_ts    INTEGER NOT NULL,
  unlock_ts   INTEGER NOT NULL,
  last_ts     INTEGER NOT NULL,
  claimed     INTEGER NOT NULL DEFAULT 0,
  locked      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS sim_positions_owner ON sim_positions(owner);
CREATE TABLE IF NOT EXISTS sim_referrals (
  buyer    TEXT PRIMARY KEY,
  referrer TEXT NOT NULL,
  rewarded INTEGER NOT NULL DEFAULT 0
);
`;

const VAULT = "SimVau1tReserveUSDT11111111111111111111111";
const FEES = "SimFeeRecipientUSDT1111111111111111111111";
const STAKE_VAULT = "SimStakeVau1tMST111111111111111111111111";
// Sabit arzlı havuz modu: alım-satım tokenleri havuzdan, ödüller ödül deposundan
const POOL = "SimPoo1TokensMST11111111111111111111111111";
const REWARDS = "SimRewardDeposuMST1111111111111111111111";
// Yönetici payı: kurulumda toplam arzın bir kısmı yöneticiye ayrılır (yönetici hesabı açılınca ona geçer)
const ADMIN_ALLOC = "SimYoneticiPayiMST11111111111111111111111";
const REFERRAL_BPS = 1000n; // programdaki REFERRAL_BPS ile aynı
const REFERRAL_PLAN = 0;

/** Programın kurulumdaki varsayılanları (devnet kurulumu ile aynı) */
const DEFAULTS = {
  reserve: 9_900_000_000n, // 9.900 USDT
  supply: 100_000_000_000n, // 100.000 MST
  virtualSupply: 4_900_000_000_000n,
  feeBps: 100,
  plans: [{ lockDays: 90, dailyBps: 100, penaltyBps: 4500, minAmount: "100000000", active: true }],
};

class ChainError extends Error {}
const fail = (msg) => {
  throw new ChainError(msg);
};

function createSimChain(ctx, opts = {}) {
  const db = ctx.db;
  db.exec(SCHEMA);
  const get = (k) => db.prepare("SELECT v FROM sim_state WHERE k = ?").get(k)?.v;
  const put = (k, v) => db.prepare("INSERT INTO sim_state (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(k, String(v));
  const bal = (owner, asset) => BigInt(db.prepare("SELECT amount FROM sim_tokens WHERE owner = ? AND asset = ?").get(owner, asset)?.amount ?? 0);
  const setBal = (owner, asset, v) => {
    if (v < 0n) fail("Bakiye yetersiz");
    db.prepare("INSERT INTO sim_tokens (owner, asset, amount) VALUES (?, ?, ?) ON CONFLICT(owner, asset) DO UPDATE SET amount = excluded.amount").run(owner, asset, Number(v));
  };
  const add = (owner, asset, v) => setBal(owner, asset, bal(owner, asset) + v);
  const sub = (owner, asset, v) => {
    const b = bal(owner, asset);
    if (b < v) fail("Bakiye yetersiz");
    setBal(owner, asset, b - v);
  };

  // opts.blank: token kurulum sihirbazı için boş başlar (launch ile kurulur)
  if (get("supply") === undefined && !opts.blank && opts.initial?.poolTokens !== undefined) {
    // Sabit arz: toplam arzın poolTokens kadarı kasadaki USDT ile havuza, kalanı ödül deposuna
    const d = { ...DEFAULTS, ...opts.initial };
    const adminTokens = d.adminTokens ?? 0n;
    if (d.poolTokens <= 0n || d.poolTokens + adminTokens > d.supply) throw new Error("Havuzdaki token ve yönetici payı toplam arzdan fazla olamaz");
    // rewardMint: ödüller yeni basılır (arz yalnızca ödüllerle artar); başlangıç arzı havuz + yönetici payıdır.
    if (d.rewardMint) d.supply = d.poolTokens + adminTokens;
    put("supply", d.supply);
    put("pool", 1);
    put("rewardMint", d.rewardMint ? 1 : 0);
    put("virtualSupply", 0);
    put("feeBps", d.feeBps);
    put("paused", 0);
    put("totalStaked", 0);
    put("plans", JSON.stringify(d.plans));
    setBal(VAULT, "USDT", d.reserve);
    setBal(POOL, "MST", d.poolTokens);
    setBal(ADMIN_ALLOC, "MST", adminTokens);
    put("adminAlloc", adminTokens);
    put("initialSupply", d.supply);
    setBal(REWARDS, "MST", d.supply - d.poolTokens - adminTokens);
  } else if (get("supply") === undefined && !opts.blank) {
    const d = { ...DEFAULTS, ...(opts.initial ?? {}) };
    put("supply", d.supply);
    put("virtualSupply", d.virtualSupply);
    put("feeBps", d.feeBps);
    put("paused", 0);
    put("totalStaked", 0);
    put("plans", JSON.stringify(d.plans));
    setBal(VAULT, "USDT", d.reserve);
  }

  const now = () => ctx.now();
  const sig = () => "sim" + crypto.randomBytes(30).toString("hex").slice(0, 60);
  const atomic = (fn) => {
    db.exec("SAVEPOINT sim");
    try {
      const r = fn();
      db.exec("RELEASE sim");
      return r;
    } catch (e) {
      db.exec("ROLLBACK TO sim; RELEASE sim");
      throw e;
    }
  };

  function founderInfo() {
    const f = get("founder") && JSON.parse(get("founder"));
    if (!f) return null;
    const amount = BigInt(f.amount);
    const reward = (amount * BigInt(f.dailyBps) * BigInt(Math.max(0, f.unlockTs - f.startTs))) / (10000n * 86400n);
    return { ...f, amount, reward, total: amount + reward, released: !!f.released, rewardClaimed: BigInt(f.rewardClaimed ?? 0), principalMinted: BigInt(f.principalMinted ?? 0), lastMintTs: Number(f.lastMintTs ?? 0) };
  }
  function state() {
    if (get("supply") === undefined) fail("Token henüz kurulmadı");
    const reserve = bal(VAULT, "USDT");
    const supply = BigInt(get("supply"));
    const virtualSupply = BigInt(get("virtualSupply"));
    const pool = get("pool") === "1";
    const poolTokens = pool ? bal(POOL, "MST") : undefined;
    return {
      kind: "sim",
      reserve,
      supply,
      virtualSupply,
      ...(pool ? { poolTokens, rewardReserve: get("rewardMint") === "1" ? null : bal(REWARDS, "MST") } : {}),
      feeBps: Number(get("feeBps")),
      paused: get("paused") === "1",
      totalStaked: BigInt(get("totalStaked")),
      price: pool ? C.priceOf({ reserve, poolTokens }) : C.spotPrice(reserve, supply, virtualSupply),
      feeRecipient: FEES,
      reserveVault: VAULT,
      founder: founderInfo(),
      plans: JSON.parse(get("plans")).map((p, index) => ({ index, ...p, minAmount: BigInt(p.minAmount) })),
    };
  }
  const posRow = (r) => ({
    address: r.address,
    owner: r.owner,
    planIndex: r.plan_index,
    amount: BigInt(r.amount),
    dailyBps: r.daily_bps,
    penaltyBps: r.penalty_bps,
    startTs: r.start_ts,
    unlockTs: r.unlock_ts,
    lastTs: r.last_ts,
    claimed: BigInt(r.claimed),
    locked: !!r.locked,
  });
  const position = (owner, address) => {
    const r = db.prepare("SELECT * FROM sim_positions WHERE address = ? AND owner = ?").get(address, owner);
    if (!r) fail("Stake bulunamadı");
    return posRow(r);
  };
  const openPosition = (owner, planIndex, plan, amount, locked) => {
    const t = now();
    const address = "SimPos" + crypto.randomBytes(18).toString("hex").slice(0, 36);
    db.prepare(`INSERT INTO sim_positions (address, owner, plan_index, amount, daily_bps, penalty_bps, start_ts, unlock_ts, last_ts, locked)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(address, owner, planIndex, Number(amount), plan.dailyBps, plan.penaltyBps, t, t + plan.lockDays * 86400, t, locked ? 1 : 0);
    put("totalStaked", BigInt(get("totalStaked")) + amount);
    return address;
  };
  const doBuy = (signer, usdt, minTokens) => {
    const st = state();
    if (st.paused) fail("Program duraklatıldı");
    if (usdt <= 0n) fail("Tutar sıfır olamaz");
    const q = C.quoteBuy(st, usdt);
    if (q.tokens <= 0n) fail("Tutar sıfır olamaz");
    if (q.tokens < minTokens) fail("Fiyat beklenenden fazla değişti");
    sub(signer.address, "USDT", usdt);
    add(VAULT, "USDT", usdt - q.fee);
    add(FEES, "USDT", q.fee);
    if (isPool()) {
      sub(POOL, "MST", q.tokens);
      add(signer.address, "MST", q.tokens);
    } else mint(signer.address, q.tokens);
    return q.tokens;
  };
  const isPool = () => get("pool") === "1";
  /** Havuz modunda ödüller depodan mı ödenir (true) yoksa yeni mi basılır (false) */
  const fromReserve = () => isPool() && get("rewardMint") !== "1";
  /** Ödül öder: havuz modunda ödül deposundan aktarılır (arz değişmez), eğri modunda basılır. */
  const mint = (owner, v) => {
    if (fromReserve()) {
      if (bal(REWARDS, "MST") < v) fail("Ödül deposu yetersiz");
      sub(REWARDS, "MST", v);
      add(owner, "MST", v);
      return;
    }
    add(owner, "MST", v);
    put("supply", BigInt(get("supply")) + v);
  };
  /** Satılan token: havuz modunda havuza döner, eğri modunda yakılır. */
  const takeSold = (owner, v) => {
    sub(owner, "MST", v);
    if (isPool()) add(POOL, "MST", v);
    else put("supply", BigInt(get("supply")) - v);
  };

  return {
    kind: "sim",
    get configured() {
      return get("supply") !== undefined;
    },
    /** Token kurulumu (programdaki initialize + create_founder_stake + seed_liquidity ile aynı sonuç) */
    async launch(admin, p) {
      return atomic(() => {
        if (get("supply") !== undefined) fail("Token zaten kurulu");
        sub(admin, "USDT", p.reserve);
        setBal(VAULT, "USDT", p.reserve);
        put("supply", p.supply);
        add(admin, "MST", p.supply);
        put("virtualSupply", p.virtualSupply);
        put("feeBps", p.feeBps);
        put("paused", 0);
        put("totalStaked", 0);
        put("plans", JSON.stringify(p.plans.map((x) => ({ ...x, minAmount: String(x.minAmount) }))));
        if (p.founder && BigInt(p.founder.amount) > 0n) {
          const t = now();
          put("founder", JSON.stringify({ beneficiary: p.founder.beneficiary, amount: String(p.founder.amount), dailyBps: p.founder.dailyBps, startTs: t, unlockTs: t + p.founder.lockDays * 86400, released: false }));
        }
        return [sig(), sig()];
      });
    },
    /** Sabit arzlı havuz kurulumu (simülasyon): toplam arzın havuz kısmı kasadaki USDT ile havuza, yönetici payı yöneticiye */
    async launchPool(admin, p) {
      return atomic(() => {
        if (get("supply") !== undefined) fail("Token zaten kurulu");
        sub(admin, "USDT", p.reserve);
        setBal(VAULT, "USDT", p.reserve);
        put("supply", p.poolTokens + p.adminTokens);
        put("pool", 1);
        put("rewardMint", 1);
        put("virtualSupply", 0);
        put("feeBps", p.feeBps);
        put("paused", 0);
        put("totalStaked", 0);
        put("adminAlloc", p.adminTokens);
        put("initialSupply", p.poolTokens + p.adminTokens);
        put("plans", JSON.stringify(p.plans.map((x) => ({ ...x, minAmount: String(x.minAmount) }))));
        setBal(POOL, "MST", p.poolTokens);
        add(admin, "MST", p.adminTokens);
        if (p.founder && BigInt(p.founder.amount) > 0n) {
          const t = now();
          put("founder", JSON.stringify({ beneficiary: p.founder.beneficiary, amount: String(p.founder.amount), dailyBps: p.founder.dailyBps, startTs: t, unlockTs: t + p.founder.lockDays * 86400, released: false }));
        }
        return [sig(), sig()];
      });
    },
    /** Kurulumda ayrılan yönetici payını yöneticinin adresine aktarır (bir kez) */
    async claimAdminAlloc(to) {
      return atomic(() => {
        const v = bal(ADMIN_ALLOC, "MST");
        if (v > 0n) {
          sub(ADMIN_ALLOC, "MST", v);
          add(to, "MST", v);
        }
        return v;
      });
    },
    /** Kurulumda yöneticiye ayrılan toplam pay */
    adminAlloc() {
      const a = BigInt(get("adminAlloc") ?? 0), s = BigInt(get("initialSupply") ?? 0);
      return { amount: a, sharePct: s > 0n ? Number((a * 1000000n) / s) / 10000 : 0 };
    },
    /** Geliştirici payı: kilit açılınca pay + kilit boyunca biriken ödül basılır (bir kez) */
    async founderAction(kind, signer) {
      const beneficiary = signer.address;
      return atomic(() => {
        const f = founderInfo();
        if (!f) fail("Geliştirici payı yok");
        if (f.beneficiary !== beneficiary) fail("Yetkisiz işlem");
        if (f.released) fail("Geliştirici payı zaten basıldı");
        // Programdaki founder_mint ile aynı: önce ödül, kilit açıldıysa pay; tek seferde arzın en fazla %1'i, saatte bir.
        if (kind === "release" && now() < f.unlockTs) fail("Geliştirici payının kilidi henüz açılmadı");
        if (now() < f.lastMintTs + FOUNDER_MINT_INTERVAL) fail("Geliştirici payından saatte bir basım yapılabilir");
        const accrued = (f.amount * BigInt(f.dailyBps) * BigInt(Math.max(0, Math.min(now(), f.unlockTs) - f.startTs))) / (10000n * 86400n);
        const rewardDue = accrued - f.rewardClaimed;
        const principalDue = kind === "release" ? f.amount - f.principalMinted : 0n;
        if (rewardDue <= 0n && principalDue <= 0n) fail("Çekilecek ödül yok");
        const supply = BigInt(get("supply"));
        let cap = (supply * FOUNDER_MINT_CAP_BPS) / 10000n;
        if (cap < 1n) cap = 1n;
        const reward = rewardDue < cap ? rewardDue : cap;
        const principal = principalDue < cap - reward ? principalDue : cap - reward;
        const mint = reward + principal;
        add(beneficiary, "MST", mint);
        put("supply", supply + mint);
        const raw = JSON.parse(get("founder"));
        const rewardClaimed = f.rewardClaimed + reward, principalMinted = f.principalMinted + principal;
        const released = now() >= f.unlockTs && principalMinted >= f.amount && rewardClaimed >= f.reward;
        put("founder", JSON.stringify({ ...raw, rewardClaimed: String(rewardClaimed), principalMinted: String(principalMinted), lastMintTs: now(), released }));
        return sig();
      });
    },
    now,
    async state() {
      return state();
    },
    async accounts(owners) {
      const out = new Map();
      for (const o of owners) out.set(o, { usdt: bal(o, "USDT"), mst: bal(o, "MST"), sol: Number(bal(o, "SOL")) / 1e9, positions: [] });
      const rows = db.prepare("SELECT * FROM sim_positions ORDER BY start_ts").all();
      for (const r of rows) out.get(r.owner)?.positions.push(posRow(r));
      return out;
    },
    async allPositions() {
      return db.prepare("SELECT * FROM sim_positions ORDER BY start_ts").all().map(posRow);
    },
    async feeIncome() {
      return bal(FEES, "USDT");
    },
    /** Demo: adrese test USDT basar */
    async faucet(owner, usdt) {
      add(owner, "USDT", usdt);
      return sig();
    },
    async buy(signer, usdt, minTokens) {
      return atomic(() => {
        doBuy(signer, usdt, minTokens);
        return sig();
      });
    },
    async referral(owner) {
      const r = db.prepare("SELECT * FROM sim_referrals WHERE buyer = ?").get(owner);
      return r ? { referrer: r.referrer, rewarded: !!r.rewarded } : null;
    },
    /** Referanslı alım (programdaki register_referrer + buy_referred ile aynı kurallar) */
    async buyReferred(signer, usdt, minTokens, referrer, register) {
      return atomic(() => {
        if (register) {
          if (referrer === signer.address) fail("Kendinizi davet edemezsiniz");
          if (db.prepare("SELECT 1 FROM sim_referrals WHERE buyer = ?").get(signer.address)) fail("Davet kaydı zaten var");
          db.prepare("INSERT INTO sim_referrals (buyer, referrer) VALUES (?, ?)").run(signer.address, referrer);
        }
        const r = db.prepare("SELECT * FROM sim_referrals WHERE buyer = ?").get(signer.address);
        if (!r) fail("Davet kaydı bulunamadı");
        if (r.rewarded) fail("Bu üyenin referans ödülü zaten verildi");
        const minted = doBuy(signer, usdt, minTokens);
        const bonus = (minted * REFERRAL_BPS) / C.BPS;
        db.prepare("UPDATE sim_referrals SET rewarded = 1 WHERE buyer = ?").run(signer.address);
        if (bonus > 0n) {
          mint(STAKE_VAULT, bonus);
          openPosition(r.referrer, REFERRAL_PLAN, state().plans[REFERRAL_PLAN], bonus, true);
        }
        return sig();
      });
    },
    async sell(signer, tokens, minUsdt) {
      return atomic(() => {
        if (tokens <= 0n) fail("Tutar sıfır olamaz");
        const q = C.quoteSell(state(), tokens);
        if (!q || q.out <= 0n) fail("Tutar sıfır olamaz");
        if (q.out < minUsdt) fail("Fiyat beklenenden fazla değişti");
        takeSold(signer.address, tokens);
        sub(VAULT, "USDT", q.gross);
        add(signer.address, "USDT", q.out);
        add(FEES, "USDT", q.fee);
        return sig();
      });
    },
    async stake(signer, planIndex, amount) {
      return atomic(() => {
        const st = state();
        if (st.paused) fail("Program duraklatıldı");
        const plan = st.plans[planIndex];
        if (!plan || !plan.active) fail("Plan bulunamadı");
        if (amount <= 0n || amount < plan.minAmount) fail("Tutar planın en az tutarından küçük");
        sub(signer.address, "MST", amount);
        add(STAKE_VAULT, "MST", amount);
        openPosition(signer.address, planIndex, plan, amount, false);
        return sig();
      });
    },
    async claim(signer, address, compound) {
      return atomic(() => {
        const p = position(signer.address, address);
        const t = now();
        const reward = C.pendingReward(p, t);
        if (reward <= 0n) fail("Çekilecek ödül yok");
        const lastTs = p.unlockTs > p.startTs ? Math.min(t, p.unlockTs) : t;
        if (compound) {
          mint(STAKE_VAULT, reward);
          put("totalStaked", BigInt(get("totalStaked")) + reward);
        } else mint(signer.address, reward);
        db.prepare("UPDATE sim_positions SET last_ts = ?, claimed = claimed + ?, amount = amount + ? WHERE address = ?")
          .run(lastTs, Number(reward), compound ? Number(reward) : 0, address);
        return { signature: sig(), reward };
      }).signature;
    },
    /** Ödülü bas ve aynı işlemde USDT'ye çevir (programda tek işlem). */
    async claimToUsdt(signer, address, tokens, minUsdt) {
      return atomic(() => {
        const p = position(signer.address, address);
        const reward = C.pendingReward(p, now());
        if (reward <= 0n) fail("Çekilecek ödül yok");
        if (tokens > reward) tokens = reward;
        const lastTs = p.unlockTs > p.startTs ? Math.min(now(), p.unlockTs) : now();
        mint(signer.address, reward);
        db.prepare("UPDATE sim_positions SET last_ts = ?, claimed = claimed + ? WHERE address = ?").run(lastTs, Number(reward), address);
        const q = C.quoteSell(state(), tokens);
        if (!q || q.out <= 0n) fail("Tutar sıfır olamaz");
        if (q.out < minUsdt) fail("Fiyat beklenenden fazla değişti");
        takeSold(signer.address, tokens);
        sub(VAULT, "USDT", q.gross);
        add(signer.address, "USDT", q.out);
        add(FEES, "USDT", q.fee);
        return sig();
      });
    },
    async unstake(signer, address) {
      return atomic(() => {
        const p = position(signer.address, address);
        const t = now();
        const early = t < p.unlockTs;
        if (early && p.locked) fail("Bu stake vade dolmadan bozdurulamaz");
        const penalty = early ? (p.amount * BigInt(p.penaltyBps)) / C.BPS : 0n;
        const reward = early ? 0n : C.pendingReward(p, t);
        sub(STAKE_VAULT, "MST", p.amount);
        if (penalty > 0n) {
          // Havuz modunda cayma bedeli ödül deposuna döner; eğri modunda yakılır
          if (fromReserve()) add(REWARDS, "MST", penalty);
          else put("supply", BigInt(get("supply")) - penalty);
        }
        add(signer.address, "MST", p.amount - penalty);
        if (reward > 0n) mint(signer.address, reward);
        put("totalStaked", BigInt(get("totalStaked")) - p.amount);
        db.prepare("DELETE FROM sim_positions WHERE address = ?").run(address);
        return sig();
      });
    },
    async transfer(signer, asset, to, amount) {
      return atomic(() => {
        if (!["USDT", "MST"].includes(asset)) fail("Geçersiz varlık");
        sub(signer.address, asset, amount);
        add(to, asset, amount);
        return sig();
      });
    },
    /** Programdaki yönetici ayarları (yalnızca taklitte; gerçekte program yöneticisi cüzdanıyla yapılır) */
    async setPlan(index, plan) {
      const plans = JSON.parse(get("plans"));
      plans[index] = { ...plan, minAmount: String(plan.minAmount) };
      put("plans", JSON.stringify(plans));
    },
    async setPaused(paused) {
      put("paused", paused ? 1 : 0);
    },
  };
}

module.exports = { createSimChain, ChainError, VAULT, FEES, POOL, REWARDS };
