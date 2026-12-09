const { tx } = require("./db");
const { bad } = require("./errors");
const { toUnits, fromUnits } = require("./money");
const { balancesOf, transfer, audit } = require("./ledger");
const { systemIds } = require("./system");
const wallet = require("./wallet");
const staking = require("./staking");
const { BPS } = require("./money");

/** Aktif stake'lerin üye başına özeti: stake edilen, günlük ödül, bekleyen ve çekilen ödül (birim). */
function stakeStats(ctx) {
  const now = ctx.now();
  const per = new Map();
  let staked = 0, daily = 0;
  for (const s of ctx.db.prepare("SELECT * FROM stakes WHERE status = 'active'").all()) {
    const d = (s.amount * s.apr_bps * staking.DAY) / (BPS * staking.YEAR);
    const u = per.get(s.user_id) ?? { staked: 0, daily: 0, pending: 0, claimed: 0, count: 0, nextUnlock: null };
    u.staked += s.amount; u.daily += d; u.pending += staking.accruedNow(s, now); u.claimed += s.claimed; u.count++;
    if (s.unlock_at > now && (u.nextUnlock === null || s.unlock_at < u.nextUnlock)) u.nextUnlock = s.unlock_at;
    per.set(s.user_id, u);
    staked += s.amount; daily += d;
  }
  return { per, staked, daily };
}

const fmtBal = (b) => Object.fromEntries(Object.entries(b).map(([a, v]) => [a, { available: fromUnits(v.available), locked: fromUnits(v.locked) }]));

/** Varlık başına toplam: { USDT: "12.5", TOKEN: "0" } */
function sumByAsset(ctx, sql) {
  const out = { USDT: "0", TOKEN: "0" };
  for (const r of ctx.db.prepare(sql).all()) if (r.asset in out) out[r.asset] = fromUnits(r.t);
  return out;
}

/** Sitenin para özeti: giren, çıkan, bekleyen ve kullanıcılara ait bakiye. */
function money(ctx) {
  return {
    // Kullanıcıların sitedeki bakiyeleri (kilitli dahil): sitenin kullanıcılara borcu
    userHoldings: sumByAsset(ctx, `SELECT b.asset, SUM(b.available + b.locked) AS t FROM balances b
      JOIN users u ON u.id = b.user_id WHERE u.role = 'user' GROUP BY b.asset`),
    depositsApproved: sumByAsset(ctx, "SELECT asset, SUM(amount) AS t FROM deposits WHERE status = 'approved' GROUP BY asset"),
    withdrawalsSent: sumByAsset(ctx, "SELECT asset, SUM(amount) AS t FROM withdrawals WHERE status = 'sent' GROUP BY asset"),
    depositsPending: sumByAsset(ctx, "SELECT asset, SUM(amount) AS t FROM deposits WHERE status = 'pending' GROUP BY asset"),
    withdrawalsPending: sumByAsset(ctx, "SELECT asset, SUM(amount) AS t FROM withdrawals WHERE status = 'pending' GROUP BY asset"),
  };
}

function overview(ctx) {
  const sys = systemIds(ctx);
  const count = (sql, ...a) => ctx.db.prepare(sql).get(...a).n;
  const st = stakeStats(ctx);
  const pool = staking.poolBalance(ctx);
  return {
    staking: {
      staked: fromUnits(st.staked),
      dailyReward: fromUnits(Math.round(st.daily)),
      pool: fromUnits(pool),
      // Bugünkü stake'lerle deponun kaç gün yeteceği; stake yoksa null
      poolDays: st.daily > 0 ? Math.floor(pool / st.daily) : null,
    },
    money: money(ctx),
    users: count("SELECT COUNT(*) AS n FROM users WHERE role != 'system'"),
    pendingDeposits: count("SELECT COUNT(*) AS n FROM deposits WHERE status = 'pending'"),
    pendingWithdrawals: count("SELECT COUNT(*) AS n FROM withdrawals WHERE status = 'pending'"),
    activeStakes: count("SELECT COUNT(*) AS n FROM stakes WHERE status = 'active'"),
    trades24h: count("SELECT COUNT(*) AS n FROM trades WHERE created_at >= ?", ctx.now() - 86400),
    accounts: {
      fees: fmtBal(balancesOf(ctx, sys.fees)),
      rewardPool: fmtBal(balancesOf(ctx, sys.rewards)),
      stakingCustody: fmtBal(balancesOf(ctx, sys.custody)),
    },
    audit: Object.fromEntries(Object.entries(audit(ctx)).map(([a, r]) => [a, { ...r, balances: fromUnits(r.balances), ledger: fromUnits(r.ledger), external: fromUnits(r.external) }])),
  };
}

function pending(ctx) {
  const q = (table, fmt) =>
    ctx.db
      .prepare(`SELECT t.*, u.email FROM ${table} t JOIN users u ON u.id = t.user_id ORDER BY t.status = 'pending' DESC, t.id DESC LIMIT 100`)
      .all()
      .map(fmt);
  return { deposits: q("deposits", wallet.fmtDeposit), withdrawals: q("withdrawals", wallet.fmtWithdrawal) };
}

function users(ctx) {
  const st = stakeStats(ctx);
  return ctx.db
    .prepare("SELECT id, email, name, role, created_at FROM users WHERE role != 'system' ORDER BY id DESC LIMIT 200")
    .all()
    .map((u) => {
      const s = st.per.get(u.id);
      return {
        ...u,
        balances: fmtBal(balancesOf(ctx, u.id)),
        staking: s
          ? { staked: fromUnits(s.staked), dailyReward: fromUnits(Math.round(s.daily)), pendingReward: fromUnits(Math.max(0, Math.round(s.pending))), claimed: fromUnits(s.claimed), count: s.count, nextUnlock: s.nextUnlock }
          : null,
      };
    });
}

/** Bir üyenin stake'leri (yönetici görünümü). */
function userStakes(ctx, userId) {
  const plans = new Map(ctx.db.prepare("SELECT id, name FROM plans").all().map((p) => [p.id, p.name]));
  const now = ctx.now();
  return ctx.db.prepare("SELECT * FROM stakes WHERE user_id = ? ORDER BY status, id DESC LIMIT 100").all(userId).map((s) => ({
    id: s.id,
    plan: plans.get(s.plan_id) ?? "",
    amount: fromUnits(s.amount),
    dailyReward: fromUnits(Math.round((s.amount * s.apr_bps * staking.DAY) / (BPS * staking.YEAR))),
    dailyPct: Number((s.apr_bps / 36500).toFixed(4)),
    pendingReward: fromUnits(staking.accruedNow(s, now)),
    claimed: fromUnits(s.claimed),
    startedAt: s.started_at,
    unlockAt: s.unlock_at,
    status: s.status,
  }));
}

/** Yönetici kendi TOKEN bakiyesinden ödül havuzuna aktarır. */
function fundRewards(ctx, adminId, amount) {
  const units = toUnits(amount, "Miktar");
  if (units <= 0) throw bad("Miktar sıfırdan büyük olmalı.");
  tx(ctx.db, () => transfer(ctx, adminId, systemIds(ctx).rewards, "TOKEN", units, "reward_fund"));
}

function withdrawRewards(ctx, adminId, amount) {
  const units = toUnits(amount, "Miktar");
  if (units <= 0) throw bad("Miktar sıfırdan büyük olmalı.");
  tx(ctx.db, () => transfer(ctx, systemIds(ctx).rewards, adminId, "TOKEN", units, "reward_withdraw"));
}

module.exports = { overview, pending, users, userStakes, fundRewards, withdrawRewards, staking, wallet };
