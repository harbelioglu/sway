const fs = require("fs");
const path = require("path");
const express = require("express");
const { AppError } = require("./errors");
const auth = require("./auth");
const custody = require("./custody");
const admin = require("./admin");
const referrals = require("./referrals");
const token = require("./token");
const C = require("./chain/curve");
const { tx } = require("./db");

function createApp(ctx) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", ctx.config.trustProxy);
  const loginLimit = auth.rateLimiter({ db: ctx.db, name: "login", limit: 10, windowSec: 15 * 60 });
  const registerLimit = auth.rateLimiter({ db: ctx.db, name: "register", limit: 20, windowSec: 60 * 60 });

  const csp = "default-src 'self'; connect-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; frame-ancestors 'none'";

  app.use((req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "same-origin",
      "Content-Security-Policy": csp,
    });
    next();
  });
  // Token kurulumunda logo gönderildiği için o rotada sınır daha geniş
  const jsonSmall = express.json({ limit: "20kb" });
  const jsonSetup = express.json({ limit: "400kb" });
  app.use((req, res, next) => (req.path.startsWith("/api/admin/setup") ? jsonSetup : jsonSmall)(req, res, next));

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
  // Hem eşzamanlı hem async işleyiciler: sonuç JSON olarak döner, hata hata işleyicisine gider.
  const h = (fn) => (req, res, next) => {
    Promise.resolve()
      .then(() => fn(req, res))
      .then((out) => { if (!res.headersSent) res.json(out ?? { ok: true }); }, next);
  };
  const startSession = (res, userId) => {
    const token = auth.createSession(ctx, userId);
    res.set("Set-Cookie", auth.sessionCookie(ctx, token, ctx.config.sessionDays * 86400));
  };
  const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, payoutAddress: u.payout_address ?? u.payoutAddress ?? null, payoutNetwork: u.payout_network ?? u.payoutNetwork ?? null });

  // --- Genel ---
  app.get("/api/config", h(() => ({
    token: token.needsSetup(ctx) ? { name: "Token", symbol: "TOKEN", logo: null } : { ...ctx.config.token, ...token.publicInfo(ctx) },
    setupNeeded: token.needsSetup(ctx),
    demoMode: ctx.config.demoMode,
    simBots: !!ctx.hiddenUsers,
    memberFaucet: !!ctx.config.memberFaucet,
    // Sabit arzlı havuz (simülasyon): alım-satımda basım/yakım yok, ödüller ödül deposundan
    fixedSupply: ctx.chain?.kind === "sim" && ctx.config.simMarket?.poolTokens != null,
    rewardMint: ctx.chain?.kind === "sim" && ctx.config.simMarket?.poolTokens != null && ctx.config.simMarket?.rewards !== "reserve",
    chain: { kind: ctx.chain.kind, cluster: ctx.config.chain.cluster, programId: ctx.config.chain.programId || null },
    slippagePct: ctx.config.custody.slippageBps / 100,
    minPayout: ctx.config.custody.minPayout,
    payoutNetworks: custody.networksFor(ctx),
    presale: ctx.config.presale?.start && ctx.config.presale?.end ? ctx.config.presale : null,
  })));
  app.get("/api/market", h(() => custody.market(ctx)));
  // Token bilgi dosyası ve logosu (zincirdeki token bu adresi gösterir)
  app.get("/token.json", (req, res) => {
    const j = token.metadataJson(ctx);
    if (!j) return res.status(404).json({ error: "Token henüz kurulmadı." });
    res.set("Cache-Control", "public, max-age=300").json(j);
  });
  app.get("/token-logo", (req, res) => {
    const l = token.logo(ctx);
    if (!l) return res.status(404).end();
    res.set({ "Content-Type": l.type, "Cache-Control": "public, max-age=86400", "Content-Security-Policy": "default-src 'none'" }).send(l.data);
  });

  // --- Üyelik ---
  app.post("/api/auth/register", h((req, res) => {
    registerLimit.check(req.ip, ctx.now());
    const input = auth.validateRegistration(req.body ?? {});
    const pa = custody.payoutAddressInput(ctx, req.body?.payoutAddress, req.body?.payoutNetwork);
    input.payoutAddress = pa.address; input.payoutNetwork = pa.network;
    const referrerId = referrals.referrerByCode(ctx, req.body?.refCode); // geçersiz kodda hesap açılmaz
    const id = tx(ctx.db, () => {
      const uid = auth.createUser(ctx, input);
      referrals.attach(ctx, uid, referrerId);
      return uid;
    });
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

  // --- Hesap (bakiyeler ve stake'ler zincirden) ---
  app.get("/api/me/account", requireUser, h((req) => custody.account(ctx, req.user.id)));
  app.get("/api/me/history", requireUser, h((req) => custody.history(ctx, req.user.id)));
  app.get("/api/me/referrals", requireUser, h((req) => {
    const invited = referrals.list(ctx, req.user.id);
    const total = invited.reduce((a, r) => a + BigInt(r.bonus ?? 0), 0n);
    return {
      code: referrals.codeOf(ctx, req.user.id),
      bonusPct: Number(referrals.BONUS_BPS) / 100,
      invited: invited.map((r) => ({ ...r, bonus: r.bonus === null ? null : C.fromUnits(BigInt(r.bonus)) })),
      totalBonus: C.fromUnits(total),
    };
  }));

  // --- Al / Sat (Solana programı: alımda MST basılır, satımda yakılır) ---
  app.post("/api/trade/buy", requireUser, h((req) => custody.buy(ctx, req.user.id, req.body ?? {})));
  app.post("/api/trade/sell", requireUser, h((req) => custody.sell(ctx, req.user.id, req.body ?? {})));

  // --- Stake ---
  app.post("/api/staking", requireUser, h((req) => custody.stake(ctx, req.user.id, req.body ?? {})));
  app.post("/api/staking/:address/claim", requireUser, h((req) => custody.claim(ctx, req.user.id, req.params.address, req.body?.mode)));
  app.post("/api/staking/:address/unstake", requireUser, h((req) => custody.unstake(ctx, req.user.id, req.params.address)));

  // --- Çekim ---
  app.post("/api/payouts", requireUser, h((req) => custody.requestPayout(ctx, req.user.id, req.body ?? {})));
  app.post("/api/me/payout-address", requireUser, h((req) => custody.setPayoutAddress(ctx, req.user.id, req.body ?? {})));
  app.get("/api/deposits/target", requireUser, h((req) => custody.depositTarget(ctx, req.user.id)));
  app.post("/api/deposits", requireUser, h((req) => custody.requestDeposit(ctx, req.user.id, req.body ?? {})));
  app.delete("/api/deposits/:id", requireUser, h((req) => custody.cancelDeposit(ctx, req.user.id, Number(req.params.id))));
  app.delete("/api/payouts/:id", requireUser, h((req) => custody.cancelPayout(ctx, req.user.id, Number(req.params.id))));
  app.post("/api/wallet/faucet", requireUser, h((req) => custody.memberFaucet(ctx, req.user.id)));

  // --- Yönetim ---
  app.use("/api/admin", requireAdmin);
  // Token kurulumu (yalnızca token henüz yokken): önizleme/işlem hazırlama ve gönderme
  app.post("/api/admin/dev/release", h((req) => token.releaseDev(ctx, req.body ?? {}, req.user.id, "release")));
  app.post("/api/admin/dev/claim", h((req) => token.releaseDev(ctx, req.body ?? {}, req.user.id, "claim")));
  app.post("/api/admin/setup/prepare", h((req) => token.prepare(ctx, req.body ?? {}, req.user.id)));
  app.post("/api/admin/setup/complete", h((req) => token.complete(ctx, req.body ?? {}, req.user.id)));
  app.get("/api/admin/overview", h(() => admin.overview(ctx)));
  app.get("/api/admin/payouts", h(() => admin.payouts(ctx)));
  app.get("/api/admin/deposits", h(() => admin.deposits(ctx)));
  app.post("/api/admin/deposits/:id", h((req) => custody.reviewDeposit(ctx, req.user.id, Number(req.params.id), !!req.body?.approve)));
  app.get("/api/admin/users", h(() => admin.users(ctx)));
  app.get("/api/admin/referrals", h(() => admin.referralList(ctx)));
  app.get("/api/admin/stakes", h(() => admin.allStakes(ctx)));
  app.get("/api/admin/simbots", h(() => require("./simbots").info(ctx)));
  app.get("/api/admin/deposit-addresses", h(() => custody.depositAddresses(ctx)));
  app.post("/api/admin/deposit-addresses", h((req) => custody.setDepositAddresses(ctx, req.body ?? {})));
  app.get("/api/admin/users/:id/stakes", h((req) => admin.userStakes(ctx, Number(req.params.id))));
  app.get("/api/admin/treasury", h((req) => custody.treasury(ctx, req.user.id)));
  app.post("/api/admin/treasury", h((req) => custody.treasuryAdd(ctx, req.user.id, req.body ?? {})));
  app.get("/api/admin/tokens", h((req) => custody.tokenWallet(ctx, req.user.id)));
  app.post("/api/admin/tokens/send", h((req) => custody.sendTokens(ctx, req.user.id, req.body ?? {})));
  app.post("/api/admin/users/:id/usdt", h((req) => custody.grantUsdt(ctx, req.user.id, Number(req.params.id), req.body ?? {})));
  app.post("/api/admin/plans/:index", h((req) => custody.setPlan(ctx, Number(req.params.index), req.body ?? {})));
  app.post("/api/admin/payouts/:id", h((req) => custody.reviewPayout(ctx, req.user.id, Number(req.params.id), !!req.body?.approve)));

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
  // Fiyat formülü tarayıcıya da aynı dosyadan verilir
  app.get("/curve.js", (req, res) => res.type("js").sendFile(path.join(__dirname, "chain", "curve.js")));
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
