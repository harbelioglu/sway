const fs = require("fs");
const path = require("path");
const express = require("express");
const { AppError } = require("./errors");
const { fromUnits } = require("./money");
const { balancesOf } = require("./ledger");
const { tx } = require("./db");
const auth = require("./auth");
const exchange = require("./exchange");
const staking = require("./staking");
const wallet = require("./wallet");
const admin = require("./admin");
const solanaDeposits = require("./solana-deposits");

const fmtBalances = (b) =>
  Object.fromEntries(Object.entries(b).map(([a, v]) => [a, { available: fromUnits(v.available), locked: fromUnits(v.locked) }]));

function createApp(ctx) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", ctx.config.trustProxy);
  const loginLimit = auth.rateLimiter({ limit: 10, windowSec: 15 * 60 });
  const registerLimit = auth.rateLimiter({ limit: 20, windowSec: 60 * 60 });

  // Zincir ekranı tarayıcıdan doğrudan Solana RPC sunucusuna bağlanır; CSP buna izin vermeli.
  let rpcOrigins = "";
  if (ctx.config.chain?.programId) {
    const u = new URL(ctx.config.chain.rpcUrl);
    const ws = new URL(u);
    ws.protocol = u.protocol === "https:" ? "wss:" : "ws:";
    if (u.port) ws.port = String(Number(u.port) + 1); // web3.js abonelikleri bir üst portu kullanır
    rpcOrigins = ` ${u.origin} ${ws.origin}`;
  }
  const csp = `default-src 'self'; connect-src 'self'${rpcOrigins}; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; frame-ancestors 'none'`;

  app.use((req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "same-origin",
      "Content-Security-Policy": csp,
    });
    next();
  });
  app.use(express.json({ limit: "20kb" }));

  // Oturum + CSRF: durum değiştiren her API isteği özel başlık taşımalı (SameSite=Strict çerezle birlikte).
  app.use("/api", (req, res, next) => {
    if (req.method !== "GET" && req.get("X-Requested-With") !== "fetch")
      return next(new AppError(403, "Geçersiz istek."));
    req.token = auth.parseCookies(req.headers.cookie).sid;
    req.user = auth.userForToken(ctx, req.token);
    next();
  });

  const requireUser = (req, res, next) => (req.user ? next() : next(new AppError(401, "Lütfen giriş yapın.")));
  const requireAdmin = (req, res, next) =>
    req.user?.role === "admin" ? next() : next(new AppError(req.user ? 403 : 401, "Bu sayfa için yetkiniz yok."));
  const h = (fn) => (req, res, next) => {
    try {
      const out = fn(req, res);
      if (!res.headersSent) res.json(out ?? { ok: true });
    } catch (e) {
      next(e);
    }
  };
  const startSession = (res, userId) => {
    const token = auth.createSession(ctx, userId);
    res.set("Set-Cookie", auth.sessionCookie(ctx, token, ctx.config.sessionDays * 86400));
  };
  const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role });

  // --- Genel ---
  app.get("/api/config", h(() => ({ token: ctx.config.token, demoMode: ctx.config.demoMode, fees: ctx.config.fees, minOrderQty: ctx.config.minOrderQty,
    presale: ctx.config.presale?.start && ctx.config.presale?.end ? ctx.config.presale : null,
    chain: ctx.config.chain?.programId ? { rpcUrl: ctx.config.chain.rpcUrl, programId: ctx.config.chain.programId, cluster: ctx.config.chain.cluster } : null,
  })));
  app.get("/api/market", h(() => ({ ticker: exchange.ticker(ctx), book: exchange.orderBook(ctx), trades: exchange.recentTrades(ctx) })));
  app.get("/api/market/candles", h(() => exchange.candles(ctx)));
  app.get("/api/staking/plans", h(() => staking.listPlans(ctx)));

  // --- Üyelik ---
  app.post("/api/auth/register", h((req, res) => {
    registerLimit.check(req.ip, ctx.now());
    const input = auth.validateRegistration(req.body ?? {});
    const id = auth.createUser(ctx, input);
    startSession(res, id);
    return { user: publicUser({ id, ...input, role: "user" }) };
  }));
  app.post("/api/auth/login", h((req, res) => {
    const key = `${req.ip}|${String(req.body?.email ?? "").toLowerCase()}`;
    loginLimit.check(key, ctx.now());
    const id = auth.login(ctx, req.body?.email, req.body?.password);
    loginLimit.reset(key);
    startSession(res, id);
    return { user: publicUser(ctx.db.prepare("SELECT * FROM users WHERE id = ?").get(id)) };
  }));
  app.post("/api/auth/logout", h((req, res) => {
    auth.destroySession(ctx, req.token);
    res.set("Set-Cookie", auth.sessionCookie(ctx, "", 0));
  }));
  app.get("/api/auth/me", h((req) => ({ user: req.user ? publicUser(req.user) : null })));

  // --- Hesap ---
  app.get("/api/me/balances", requireUser, h((req) => fmtBalances(balancesOf(ctx, req.user.id))));
  app.get("/api/me/ledger", requireUser, h((req) =>
    ctx.db
      .prepare("SELECT id, asset, d_available, d_locked, reason, ref_type, ref_id, created_at FROM ledger WHERE user_id = ? ORDER BY id DESC LIMIT 100")
      .all(req.user.id)
      .map((l) => ({ ...l, d_available: fromUnits(l.d_available), d_locked: fromUnits(l.d_locked) }))
  ));

  // --- Alım-satım ---
  app.get("/api/orders", requireUser, h((req) => exchange.userOrders(ctx, req.user.id, req.query.status !== "closed")));
  app.post("/api/orders", requireUser, h((req) => exchange.placeOrder(ctx, req.user.id, req.body ?? {})));
  app.delete("/api/orders/:id", requireUser, h((req) => exchange.cancelOrder(ctx, req.user.id, Number(req.params.id))));
  app.get("/api/me/trades", requireUser, h((req) => exchange.userTrades(ctx, req.user.id)));

  // --- Stake ---
  app.get("/api/staking", requireUser, h((req) => staking.overview(ctx, req.user.id)));
  app.post("/api/staking", requireUser, h((req) => ({ id: staking.stake(ctx, req.user.id, req.body ?? {}) })));
  app.post("/api/staking/:id/claim", requireUser, h((req) => staking.claim(ctx, req.user.id, req.params.id, req.body?.mode)));
  app.post("/api/staking/:id/unstake", requireUser, h((req) => staking.unstake(ctx, req.user.id, req.params.id)));

  // --- Cüzdan ---
  app.get("/api/wallet", requireUser, h((req) => {
    const auto = solanaDeposits.enabled(ctx);
    return {
      ...wallet.listForUser(ctx, req.user.id),
      // Otomatik modda kullanıcıya özel USDT adresi; MST için elle bildirim ana cüzdana yapılır
      autoDeposit: auto ? { address: solanaDeposits.depositAddress(ctx, req.user.id), network: "Solana", minUsdt: ctx.config.deposit.minUsdt } : null,
      depositAddress: auto ? ctx.config.deposit.treasury : ctx.config.depositAddress,
      network: auto ? "Solana" : ctx.config.depositNetwork,
      withdrawFees: ctx.config.fees.withdraw,
    };
  }));
  app.post("/api/wallet/deposits", requireUser, h((req) => ({ id: wallet.createDeposit(ctx, req.user.id, req.body ?? {}) })));
  app.post("/api/wallet/withdrawals", requireUser, h((req) => ({ id: wallet.createWithdrawal(ctx, req.user.id, req.body ?? {}) })));
  app.post("/api/wallet/faucet", requireUser, h((req) => ({ amount: fromUnits(tx(ctx.db, () => wallet.faucet(ctx, req.user.id))) })));

  // --- Yönetim ---
  app.use("/api/admin", requireAdmin);
  app.get("/api/admin/overview", h(() => admin.overview(ctx)));
  app.get("/api/admin/requests", h(() => admin.pending(ctx)));
  app.get("/api/admin/users", h(() => admin.users(ctx)));
  app.get("/api/admin/users/:id/stakes", h((req) => admin.userStakes(ctx, Number(req.params.id))));
  app.get("/api/admin/deposit-status", (req, res, next) => {
    if (!solanaDeposits.enabled(ctx)) return res.json({ enabled: false });
    solanaDeposits.status(ctx).then((s) => res.json({ enabled: true, ...s }), next);
  });
  app.post("/api/admin/deposits/:id", h((req) => wallet.reviewDeposit(ctx, req.user.id, Number(req.params.id), !!req.body?.approve, req.body?.note ?? null)));
  app.post("/api/admin/withdrawals/:id", h((req) =>
    wallet.reviewWithdrawal(ctx, req.user.id, Number(req.params.id), !!req.body?.approve, { txHash: req.body?.txHash, note: req.body?.note ?? null })
  ));
  app.post("/api/admin/rewards/fund", h((req) => admin.fundRewards(ctx, req.user.id, req.body?.amount)));
  app.post("/api/admin/rewards/withdraw", h((req) => admin.withdrawRewards(ctx, req.user.id, req.body?.amount)));
  app.get("/api/admin/plans", h(() => staking.listPlans(ctx, true)));
  app.post("/api/admin/plans", h((req) => ({ id: staking.createPlan(ctx, req.body ?? {}) })));
  app.patch("/api/admin/plans/:id", h((req) => staking.updatePlan(ctx, Number(req.params.id), req.body ?? {})));

  app.use("/api", (req, res, next) => next(new AppError(404, "Bulunamadı.")));

  // --- Arayüz ---
  // Erken alım giriş sayfası: paylaşım kartının mutlak adresleri burada doldurulur.
  let landing = null;
  app.get(["/erken-alim", "/erken-alim.html"], (req, res) => {
    landing ??= fs.readFileSync(path.join(__dirname, "..", "public", "erken-alim.html"), "utf8");
    const site = (ctx.config.siteUrl || `${req.protocol}://${req.get("host")}`).replace(/\/+$/, "");
    const safe = site.replace(/[<>"'&]/g, "");
    res.type("html").send(landing.replaceAll("{{SITE_URL}}", safe));
  });
  app.use(express.static(path.join(__dirname, "..", "public"), { index: "index.html" }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof AppError) return res.status(err.status).json({ error: err.message });
    if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Geçersiz JSON." });
    console.error(err);
    res.status(500).json({ error: "Beklenmeyen bir hata oluştu. Lütfen tekrar deneyin." });
  });
  return app;
}

module.exports = { createApp };
