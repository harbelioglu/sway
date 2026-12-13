// Yönetim paneli verileri: bekleyen çekimler, üyeler ve stake'leri, likidite kasası ve gelir.
// Bakiyeler zincirden okunur (tek seferde, tüm üye adresleri için).
const C = require("./chain/curve");
const custody = require("./custody");

const F = C.fromUnits;

function members(ctx) {
  const rows = ctx.db.prepare("SELECT id, email, name, role, created_at, payout_address AS payoutAddress, payout_network AS payoutNetwork FROM users WHERE role = 'user' ORDER BY id DESC LIMIT 1000").all();
  // Demodaki simüle alıcılar yönetim panelinde listelenmez
  return ctx.hiddenUsers ? rows.filter((u) => !ctx.hiddenUsers.has(u.email)) : rows;
}

/** Üyelerin zincirdeki hesapları: Map(userId -> { address, usdt, mst, positions }) */
async function memberAccounts(ctx, list = members(ctx)) {
  const addrs = list.map((u) => custody.addressOf(ctx, u.id));
  const accs = await ctx.chain.accounts(addrs);
  return new Map(list.map((u, i) => [u.id, { address: addrs[i], ...accs.get(addrs[i]) }]));
}

async function overview(ctx) {
  const [st, fees] = await Promise.all([ctx.chain.state(), ctx.chain.feeIncome()]);
  const accs = await memberAccounts(ctx);
  const now = ctx.chain.now();
  let usdt = 0n, mst = 0n, staked = 0n, daily = 0n, pendingRewards = 0n, stakers = 0;
  for (const a of accs.values()) {
    usdt += a.usdt;
    mst += a.mst;
    if (a.positions.length) stakers++;
    for (const p of a.positions) {
      staked += p.amount;
      if (now < p.unlockTs) daily += C.dailyReward(p.amount, p.dailyBps);
      pendingRewards += C.pendingReward(p, now);
    }
  }
  const count = (sql, ...a) => ctx.db.prepare(sql).get(...a).n;
  // Demodaki simüle alıcıların işlemleri gelir ve işlem sayılarına katılmaz
  const hidden = ctx.hiddenUsers?.size
    ? ctx.db.prepare(`SELECT id FROM users WHERE email IN (${[...ctx.hiddenUsers].map(() => "?").join(",")})`).all(...ctx.hiddenUsers).map((r) => r.id)
    : [];
  const notHidden = hidden.length ? ` AND (user_id IS NULL OR user_id NOT IN (${hidden.join(",")}))` : "";
  const feeIncome = hidden.length
    ? BigInt(ctx.db.prepare(`SELECT COALESCE(SUM(fee), 0) AS n FROM activity WHERE kind IN ('buy', 'sell', 'claim_usdt')${notHidden}`).get().n)
    : fees;
  return {
    chain: {
      kind: ctx.chain.kind,
      cluster: ctx.config.chain.cluster,
      programId: ctx.config.chain.programId || null,
      reserveVault: st.reserveVault ?? null,
      feeRecipient: st.feeRecipient ?? null,
      paused: st.paused,
    },
    pool: { reserve: F(st.reserve), supply: F(st.supply), price: st.price, totalStaked: F(st.totalStaked), feePct: st.feeBps / 100 },
    feeIncome: F(feeIncome),
    feePayer: ctx.chain.feePayer ? { address: ctx.chain.feePayer, sol: await ctx.chain.feePayerSol() } : null,
    referralAuthority: ctx.chain.referralAuthority ? { address: ctx.chain.referralAuthority, ready: await ctx.chain.referralReady() } : null,
    members: { count: accs.size, usdt: F(usdt), mst: F(mst), held: F(mst + staked) },
    staking: { stakers, staked: F(staked), dailyReward: F(daily), pendingRewards: F(pendingRewards) },
    pendingPayouts: count("SELECT COUNT(*) AS n FROM payouts WHERE status IN ('pending', 'sending')"),
    pendingDeposits: count("SELECT COUNT(*) AS n FROM deposits WHERE status = 'pending'"),
    referrals: (() => {
      const r = ctx.db.prepare("SELECT COUNT(*) AS invited, COUNT(rewarded_at) AS rewarded, COALESCE(SUM(bonus), 0) AS bonus FROM referrals").get();
      return { invited: r.invited, rewarded: r.rewarded, bonus: F(BigInt(r.bonus)) };
    })(),
    trades24h: count(`SELECT COUNT(*) AS n FROM activity WHERE kind IN ('buy', 'sell', 'claim_usdt') AND created_at >= ?${notHidden}`, now - 86400),
    plans: st.plans.map(custody.fmtPlan),
  };
}

function payouts(ctx) {
  return ctx.db
    .prepare(`SELECT p.*, u.email, u.name, u.payout_address, u.payout_network FROM payouts p JOIN users u ON u.id = p.user_id
      ORDER BY p.status IN ('pending', 'sending') DESC, p.id DESC LIMIT 100`)
    .all()
    .map((r) => ({ ...custody.fmtPayout(r), email: r.email, name: r.name, from: custody.addressOf(ctx, r.user_id), registered: r.payout_address, network: r.payout_network }));
}

function deposits(ctx) {
  return ctx.db
    .prepare(`SELECT d.*, u.email, u.name, u.payout_address, u.payout_network FROM deposits d JOIN users u ON u.id = d.user_id
      ORDER BY d.status = 'pending' DESC, d.id DESC LIMIT 100`)
    .all()
    .map((r) => ({ ...custody.fmtDeposit(r), email: r.email, name: r.name, registered: r.payout_address, network: r.payout_network }));
}

async function users(ctx) {
  const list = members(ctx);
  const accs = await memberAccounts(ctx, list);
  const now = ctx.chain.now();
  const refBy = new Map(ctx.db.prepare("SELECT r.user_id, u.email FROM referrals r JOIN users u ON u.id = r.referrer_id").all().map((r) => [r.user_id, r.email]));
  const invitedCount = new Map(ctx.db.prepare("SELECT referrer_id, COUNT(*) AS n FROM referrals GROUP BY referrer_id").all().map((r) => [r.referrer_id, r.n]));
  return list.map((u) => {
    const a = accs.get(u.id);
    let staked = 0n, daily = 0n, pending = 0n, claimed = 0n;
    for (const p of a.positions) {
      staked += p.amount;
      if (now < p.unlockTs) daily += C.dailyReward(p.amount, p.dailyBps);
      pending += C.pendingReward(p, now);
      claimed += p.claimed;
    }
    return {
      ...u,
      referredBy: refBy.get(u.id) ?? null,
      invited: invitedCount.get(u.id) ?? 0,
      address: a.address,
      usdt: F(a.usdt),
      mst: F(a.mst),
      staking: a.positions.length
        ? { staked: F(staked), dailyReward: F(daily), pendingReward: F(pending), claimed: F(claimed), count: a.positions.length }
        : null,
    };
  });
}

/** Bütün üyelerin bütün stake'leri (yönetim paneli için), üye bilgisiyle. */
async function allStakes(ctx) {
  const list = members(ctx);
  const accs = await memberAccounts(ctx, list);
  const now = ctx.chain.now();
  const out = [];
  for (const u of list) {
    for (const p of accs.get(u.id).positions) {
      out.push({ user: { id: u.id, name: u.name, email: u.email }, lockDays: Math.round((p.unlockTs - p.startTs) / 86400), ...custody.fmtPosition(p, now) });
    }
  }
  return out.sort((a, b) => +b.amount - +a.amount);
}

async function userStakes(ctx, userId) {
  const a = await custody.accountRaw(ctx, userId);
  const now = ctx.chain.now();
  return a.positions.map((p) => custody.fmtPosition(p, now));
}

/** Bütün davetler: kim kimi davet etti, ilk alım yapıldı mı, ödül ne kadar. */
function referralList(ctx) {
  return ctx.db
    .prepare(
      `SELECT r.created_at, r.rewarded_at, r.bonus, r.signature,
              a.name AS ref_name, a.email AS ref_email, b.name AS inv_name, b.email AS inv_email
       FROM referrals r JOIN users a ON a.id = r.referrer_id JOIN users b ON b.id = r.user_id
       ORDER BY r.created_at DESC LIMIT 1000`,
    )
    .all()
    .map((r) => ({
      referrer: { name: r.ref_name, email: r.ref_email },
      invited: { name: r.inv_name, email: r.inv_email },
      joinedAt: r.created_at,
      rewardedAt: r.rewarded_at,
      bonus: r.rewarded_at == null ? null : F(BigInt(r.bonus ?? 0)),
      signature: r.signature,
    }));
}

module.exports = { overview, payouts, deposits, users, userStakes, allStakes, referralList };
