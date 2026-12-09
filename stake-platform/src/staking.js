// Stake planları ve pozisyonları. Ödüller saniye bazında birikir ve ödül havuzundan ödenir;
// kullanıcıların stake ettiği ana para (emanet hesabı) asla ödül olarak dağıtılmaz.
const { tx } = require("./db");
const { bad, notFound } = require("./errors");
const { BPS, toUnits, fromUnits, mulDiv } = require("./money");
const { getBalance, transfer } = require("./ledger");
const { systemIds } = require("./system");
const exchange = require("./exchange");

const DAY = 86400;
const YEAR = 365 * DAY;

/** Son kayıttan bu yana biriken ödül dahil toplam ödül (birim). */
function accruedNow(stake, now) {
  if (stake.status !== "active") return stake.accrued;
  const dt = Math.max(0, now - stake.accrued_at);
  return stake.accrued + mulDiv(stake.amount * 1, stake.apr_bps * dt, BPS * YEAR);
}

function persistAccrual(ctx, stake) {
  const now = ctx.now();
  stake.accrued = accruedNow(stake, now);
  stake.accrued_at = now;
  ctx.db.prepare("UPDATE stakes SET accrued = ?, accrued_at = ? WHERE id = ?").run(stake.accrued, now, stake.id);
}

function poolBalance(ctx) {
  return getBalance(ctx, systemIds(ctx).rewards, "TOKEN").available;
}

// Oranlar günlük olarak tanımlanır; içeride yıllık baz puan (günlük × 365) saklanır.
const dailyPct = (aprBps) => Number((aprBps / 36500).toFixed(4));

function fmtPlan(p) {
  return {
    id: p.id,
    name: p.name,
    dailyPct: dailyPct(p.apr_bps),
    aprPct: p.apr_bps / 100,
    lockDays: p.lock_days,
    earlyPenaltyPct: p.early_penalty_bps / 100,
    minAmount: fromUnits(p.min_amount),
    active: !!p.active,
  };
}

function listPlans(ctx, includeInactive = false) {
  const sql = includeInactive
    ? "SELECT * FROM plans ORDER BY lock_days, id"
    : "SELECT * FROM plans WHERE active = 1 ORDER BY lock_days, id";
  return ctx.db.prepare(sql).all().map(fmtPlan);
}

function parsePlan({ name, dailyPct, aprPct, lockDays, earlyPenaltyPct = 0, minAmount = "0" }) {
  name = String(name ?? "").trim();
  if (name.length < 2 || name.length > 40) throw bad("Plan adı 2–40 karakter olmalı.");
  let apr;
  if (dailyPct !== undefined && dailyPct !== null && dailyPct !== "") {
    const daily = Math.round(Number(dailyPct) * 100);
    if (!Number.isInteger(daily) || daily < 0 || daily > 1000) throw bad("Günlük getiri %0 ile %10 arasında olmalı (en fazla 2 ondalık).");
    apr = daily * 365;
  } else {
    apr = Math.round(Number(aprPct) * 100);
    if (!Number.isInteger(apr) || apr < 0 || apr > 365000) throw bad("Getiri oranı geçersiz.");
  }
  const lock = Number(lockDays);
  const pen = Math.round(Number(earlyPenaltyPct) * 100);
  if (!Number.isInteger(lock) || lock < 0 || lock > 1825) throw bad("Kilit süresi 0–1825 gün olmalı.");
  if (!Number.isInteger(pen) || pen < 0 || pen > 5000) throw bad("Erken çıkış cezası %0 ile %50 arasında olmalı.");
  return { name, apr, lock, pen, min: toUnits(minAmount, "En az miktar") };
}

function createPlan(ctx, input) {
  const p = parsePlan(input);
  const { lastInsertRowid } = ctx.db
    .prepare(
      "INSERT INTO plans (name, apr_bps, lock_days, early_penalty_bps, min_amount, active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)"
    )
    .run(p.name, p.apr, p.lock, p.pen, p.min, ctx.now());
  return Number(lastInsertRowid);
}

/** Plan güncellemesi yalnızca yeni stake'leri etkiler; mevcut pozisyonlar kendi koşullarını korur. */
function updatePlan(ctx, planId, input) {
  const current = ctx.db.prepare("SELECT * FROM plans WHERE id = ?").get(planId);
  if (!current) throw notFound("Plan bulunamadı.");
  const merged = { ...fmtPlan(current), ...input };
  if (input.aprPct !== undefined && input.dailyPct === undefined) delete merged.dailyPct;
  const p = parsePlan(merged);
  ctx.db
    .prepare("UPDATE plans SET name = ?, apr_bps = ?, lock_days = ?, early_penalty_bps = ?, min_amount = ?, active = ? WHERE id = ?")
    .run(p.name, p.apr, p.lock, p.pen, p.min, merged.active ? 1 : 0, planId);
}

function stake(ctx, userId, { planId, amount }) {
  const units = toUnits(amount, "Miktar");
  return tx(ctx.db, () => {
    const plan = ctx.db.prepare("SELECT * FROM plans WHERE id = ? AND active = 1").get(Number(planId));
    if (!plan) throw bad("Bu plan şu an kullanılamıyor.");
    if (units <= 0) throw bad("Miktar sıfırdan büyük olmalı.");
    if (units < plan.min_amount) throw bad(`Bu plan için en az ${fromUnits(plan.min_amount)} stake etmelisiniz.`);
    const now = ctx.now();
    const { lastInsertRowid } = ctx.db
      .prepare(
        `INSERT INTO stakes (user_id, plan_id, amount, apr_bps, lock_days, early_penalty_bps, started_at, unlock_at,
         accrued_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`
      )
      .run(userId, plan.id, units, plan.apr_bps, plan.lock_days, plan.early_penalty_bps, now, now + plan.lock_days * DAY, now);
    const id = Number(lastInsertRowid);
    transfer(ctx, userId, systemIds(ctx).custody, "TOKEN", units, "stake", "stake", id);
    return id;
  });
}

function ownActiveStake(ctx, userId, stakeId) {
  const s = ctx.db.prepare("SELECT * FROM stakes WHERE id = ? AND user_id = ?").get(Number(stakeId), userId);
  if (!s) throw notFound("Stake bulunamadı.");
  if (s.status !== "active") throw bad("Bu stake kapatılmış.");
  return s;
}

/**
 * Ödül çekme. mode:
 *  - "token":    ödül TOKEN olarak cüzdana
 *  - "compound": ödül aynı stake'e eklenir
 *  - "usdt":     ödül TOKEN olarak cüzdana geçer ve hemen piyasa emriyle USDT'ye satılır
 */
function claim(ctx, userId, stakeId, mode = "token") {
  if (!["token", "compound", "usdt"].includes(mode)) throw bad("Geçersiz çekim şekli.");
  return tx(ctx.db, () => {
    const s = ownActiveStake(ctx, userId, stakeId);
    persistAccrual(ctx, s);
    const pay = Math.min(s.accrued, poolBalance(ctx));
    if (pay <= 0) throw bad(s.accrued > 0 ? "Ödül havuzu şu an boş. Lütfen daha sonra tekrar deneyin." : "Çekilecek ödül yok.");
    const sys = systemIds(ctx);
    s.accrued -= pay;
    s.claimed += pay;
    let sold = null;
    if (mode === "compound") {
      transfer(ctx, sys.rewards, sys.custody, "TOKEN", pay, "reward_compound", "stake", s.id);
      s.amount += pay;
    } else {
      transfer(ctx, sys.rewards, userId, "TOKEN", pay, "reward", "stake", s.id);
    }
    ctx.db.prepare("UPDATE stakes SET amount = ?, accrued = ?, claimed = ? WHERE id = ?").run(s.amount, s.accrued, s.claimed, s.id);
    if (mode === "usdt") {
      const { order } = exchange.placeOrder(ctx, userId, { side: "sell", type: "market", qty: fromUnits(pay) });
      sold = { qty: order.filled, usdt: order.quoteFilled };
    }
    return { paid: fromUnits(pay), mode, sold };
  });
}

/** Stake'i kapatır. Kilit dolmadan çıkışta ceza kesilir ve birikmiş ödül yanar (ödül havuzunda kalır). */
function unstake(ctx, userId, stakeId) {
  return tx(ctx.db, () => {
    const s = ownActiveStake(ctx, userId, stakeId);
    persistAccrual(ctx, s);
    const sys = systemIds(ctx);
    const early = ctx.now() < s.unlock_at;
    const penalty = early ? mulDiv(s.amount, s.early_penalty_bps, BPS) : 0;
    let reward = 0;
    if (!early) reward = Math.min(s.accrued, poolBalance(ctx));
    transfer(ctx, sys.custody, userId, "TOKEN", s.amount - penalty, "unstake", "stake", s.id);
    if (penalty) transfer(ctx, sys.custody, sys.rewards, "TOKEN", penalty, "early_penalty", "stake", s.id);
    if (reward) transfer(ctx, sys.rewards, userId, "TOKEN", reward, "reward", "stake", s.id);
    ctx.db
      .prepare("UPDATE stakes SET status = 'closed', closed_at = ?, accrued = 0, claimed = claimed + ? WHERE id = ?")
      .run(ctx.now(), reward, s.id);
    return {
      returned: fromUnits(s.amount - penalty),
      penalty: fromUnits(penalty),
      reward: fromUnits(reward),
      forfeited: fromUnits(early ? s.accrued : s.accrued - reward),
    };
  });
}

function fmtStake(ctx, s, plans) {
  const now = ctx.now();
  return {
    id: s.id,
    planId: s.plan_id,
    planName: plans.get(s.plan_id)?.name ?? "-",
    amount: fromUnits(s.amount),
    dailyPct: dailyPct(s.apr_bps),
    aprPct: s.apr_bps / 100,
    lockDays: s.lock_days,
    earlyPenaltyPct: s.early_penalty_bps / 100,
    startedAt: s.started_at,
    unlockAt: s.unlock_at,
    locked: s.status === "active" && now < s.unlock_at,
    accrued: fromUnits(accruedNow(s, now)),
    claimed: fromUnits(s.claimed),
    status: s.status,
    closedAt: s.closed_at,
  };
}

function overview(ctx, userId) {
  const plans = new Map(ctx.db.prepare("SELECT id, name FROM plans").all().map((p) => [p.id, p]));
  const rows = ctx.db.prepare("SELECT * FROM stakes WHERE user_id = ? ORDER BY status, id DESC LIMIT 100").all(userId);
  const now = ctx.now();
  let staked = 0;
  let accrued = 0;
  let perSecondNum = 0; // birim * bps, saniyelik ödül hızını istemci tarafında canlı göstermek için
  for (const s of rows) {
    if (s.status !== "active") continue;
    staked += s.amount;
    accrued += accruedNow(s, now);
    perSecondNum += s.amount * s.apr_bps;
  }
  const sys = systemIds(ctx);
  return {
    now,
    totalStaked: fromUnits(staked),
    totalAccrued: fromUnits(accrued),
    rewardPerSecond: perSecondNum / BPS / YEAR / 1_000_000,
    stakes: rows.map((s) => fmtStake(ctx, s, plans)),
    pool: {
      rewards: fromUnits(poolBalance(ctx)),
      staked: fromUnits(getBalance(ctx, sys.custody, "TOKEN").available),
    },
  };
}

module.exports = { listPlans, createPlan, updatePlan, stake, claim, unstake, overview, poolBalance, accruedNow, YEAR, DAY };
