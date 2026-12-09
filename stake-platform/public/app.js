"use strict";
// Tek sayfa uygulama: #/giris, #/piyasa, #/stake, #/cuzdan, #/yonetim

const S = { me: null, config: null, balances: null, timers: [], gen: 0 };
/** Sayfa değiştiyse geç gelen yanıtların eski ekrana yazmasını engeller. */
const viewGuard = () => {
  const gen = S.gen;
  return () => gen === S.gen;
};
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const pct = (v, d = 2) => (I18N.en ? `${fmt(v, d)}%` : `%${fmt(v, d)}`);
const inNum = (x) => (I18N.en ? String(x) : String(x).replace(".", ","));
const sym = () => S.config?.token.symbol ?? "TOKEN";
const assetName = (a) => (a === "TOKEN" ? sym() : a);

function fmt(v, max = 6, min = 0) {
  const n = Number(v);
  if (v === null || v === undefined || Number.isNaN(n)) return "–";
  return n.toLocaleString(I18N.locale, { minimumFractionDigits: min, maximumFractionDigits: max });
}
const fmtPrice = (v) => fmt(v, 6, 4);
const fmtAmt = (v) => fmt(v, 4, 2);
const fmtDate = (t) => new Date(t * 1000).toLocaleString(I18N.locale, { dateStyle: "short", timeStyle: "short" });
const fmtDay = (t) => new Date(t * 1000).toLocaleDateString(I18N.locale, { day: "numeric", month: "long", year: "numeric" });
/** Ondalık sayıyı API'nin beklediği "12.5" biçimine getirir (virgülü noktaya çevirir, 6 basamağa kısaltır). */
const toApi = (n, d = 6) => {
  const s = (I18N.en ? String(n).replace(/,/g, "") : String(n).replace(",", ".")).trim();
  if (!s) return "";
  const x = Number(s);
  if (!Number.isFinite(x)) return s;
  return (Math.floor(x * 10 ** d) / 10 ** d).toFixed(d).replace(/\.?0+$/, "");
};

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: { "Content-Type": "application/json", "X-Requested-With": "fetch" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && S.me && !path.startsWith("/api/auth")) {
    S.me = null;
    location.hash = "#/giris";
  }
  if (!res.ok) throw new Error(I18N.tx(data.error) || L("Bir hata oluştu. Lütfen tekrar deneyin.", "Something went wrong. Please try again."));
  return data;
}

function toast(msg, err = false) {
  const el = document.createElement("div");
  el.className = "toast" + (err ? " err" : "");
  el.textContent = I18N.tx(msg);
  $("#toasts").append(el);
  setTimeout(() => el.remove(), err ? 6000 : 4000);
}

/** Basit onay diyaloğu. Onaylanırsa true döner. */
function confirmDialog({ title, body, confirm, danger = false }) {
  const d = $("#dialog");
  d.innerHTML = `<form method="dialog" class="dlg">
    <h2>${esc(title)}</h2>${body}
    <div class="dlg-actions"><button class="btn ghost" value="no">${L("Vazgeç", "Cancel")}</button>
    <button class="btn ${danger ? "sell" : ""}" value="yes">${esc(confirm)}</button></div></form>`;
  d.showModal();
  return new Promise((resolve) => d.addEventListener("close", () => resolve(d.returnValue === "yes"), { once: true }));
}

/** Bir butonun işlemi sürerken tekrar tıklanmasını engeller. */
async function busy(btn, fn) {
  if (btn.disabled) return;
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = L("İşleniyor…", "Working\u2026");
  try {
    return await fn();
  } catch (e) {
    console.error(e);
    toast(e.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

function every(ms, fn) {
  S.timers.push(setInterval(() => !document.hidden && fn(), ms));
}
function clearTimers() {
  S.timers.forEach((t) => (typeof t === "object" && t.clear ? t.clear() : clearInterval(t)));
  S.timers = [];
}

async function refreshBalances() {
  if (!S.me) return;
  S.balances = await api("GET", "/api/me/balances");
  const el = $("#topBal");
  if (el)
    el.innerHTML = `<span>USDT <b class="num">${fmtAmt(S.balances.USDT.available)}</b></span>
      <span>${esc(sym())} <b class="num">${fmtAmt(S.balances.TOKEN.available)}</b></span>`;
  return S.balances;
}

// ---------------------------------------------------------------- Üst çubuk

const LOGO = `<svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true"><rect width="26" height="26" rx="7" fill="currentColor"/><path d="M7 18V8l6 6 6-6v10" fill="none" stroke="var(--bg)" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/></svg>`;

// Tema: kayıtlı seçim varsa onu, yoksa sistem ayarını kullanır.
const SUN = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>`;
const MOON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z"/></svg>`;
const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
function savedTheme() {
  try {
    return localStorage.getItem("theme");
  } catch {
    return null;
  }
}
const isDark = () => (document.documentElement.dataset.theme || (darkQuery.matches ? "dark" : "light")) === "dark";
function applyTheme(t) {
  if (t === "dark" || t === "light") document.documentElement.dataset.theme = t;
}
applyTheme(savedTheme());
function themeButton() {
  const dark = isDark();
  return `<button type="button" class="theme-btn" data-theme-toggle aria-label="${dark ? L("Aydınlık temaya geç", "Switch to light theme") : L("Koyu temaya geç", "Switch to dark theme")}" title="${dark ? L("Aydınlık tema", "Light theme") : L("Koyu tema", "Dark theme")}">${dark ? SUN : MOON}</button>`;
}
document.addEventListener("click", (e) => {
  if (!e.target.closest("[data-theme-toggle]")) return;
  const next = isDark() ? "light" : "dark";
  applyTheme(next);
  try {
    localStorage.setItem("theme", next);
  } catch {
    /* depolama kapalıysa seçim yalnızca bu oturumda geçerli */
  }
  router();
});
darkQuery.addEventListener("change", () => {
  if (!savedTheme()) router();
});

function renderTopbar(route) {
  const bar = $("#topbar");
  if (!S.me) return (bar.hidden = true);
  bar.hidden = false;
  const links = [
    ["piyasa", L("Piyasa", "Market")],
    ["stake", "Stake"],
    ...(S.config.chain ? [["zincir", L("Zincir", "On-chain")]] : []),
    ["cuzdan", L("Cüzdan", "Wallet")],
    ...(S.me.role === "admin" ? [["yonetim", L("Yönetim", "Admin")]] : []),
  ];
  bar.innerHTML = `<div class="topbar-in">
    <a class="brand" href="#/piyasa">${LOGO}<span>${esc(sym())}</span></a>
    <nav class="nav">${links.map(([r, l]) => `<a href="#/${r}" ${r === route ? 'aria-current="page"' : ""}>${l}</a>`).join("")}</nav>
    <div class="top-right">
      <div class="top-bal" id="topBal" ${route === "zincir" ? "hidden" : ""}></div>
      ${I18N.button()}${themeButton()}
      <div class="user-menu"><span class="name">${esc(I18N.tx(S.me.name))}</span><button class="linkbtn" id="logout">${L("Çıkış", "Log out")}</button></div>
    </div></div>`;
  $("#logout").onclick = async () => {
    await api("POST", "/api/auth/logout").catch(() => {});
    S.me = null;
    location.hash = "#/giris";
  };
  refreshBalances().catch(() => {});
}

// ---------------------------------------------------------------- Giriş / kayıt

async function viewAuth(app, params) {
  const mode = params.get("mod") === "kayit" ? "kayit" : "giris";
  const ps = S.config.presale;
  const psOpen = ps && Date.now() < Date.parse(ps.end);
  app.innerHTML = `<section class="auth">
    <div class="auth-hero"><div class="auth-spot" aria-hidden="true"></div>
      <div class="auth-top"><span class="brand">${LOGO}<span>${esc(sym())}</span></span>
        <span class="auth-links">${psOpen ? `<a href="/erken-alim">${L("Erken alım haftası", "Early buy week")}</a>` : ""}${I18N.button()}${themeButton()}</span></div>
      <div class="auth-intro">
        <h1>${L(`${esc(sym())} alın, stake edin, ödülünüzü USDT olarak çekin.`, `Buy ${esc(sym())}, stake it, take your rewards in USDT.`)}</h1>
        <p>${L(`${esc(S.config.token.name)} tahtadan alınır ve stake edilir. Ödül saniye saniye birikir; dilediğiniz an USDT olarak çekebilir ya da stake'inize ekleyebilirsiniz.`, `Buy ${esc(S.config.token.name)} on the order book and stake it. Rewards accrue every second; take them in USDT whenever you like, or add them to your stake.`)}</p>
        <div class="quote" id="authTicker"></div>
        <dl class="terms" id="authTerms"></dl>
      </div>
    </div>
    <div class="auth-side">
    <div class="panel auth-card">
      <div class="seg" role="group" aria-label="${L("Giriş veya kayıt", "Log in or sign up")}">
        <button type="button" data-mode="giris" aria-pressed="${mode === "giris"}">${L(L("Giriş yap", "Log in"), "Log in")}</button>
        <button type="button" data-mode="kayit" aria-pressed="${mode === "kayit"}">${L("Kayıt ol", "Sign up")}</button>
      </div>
      <div class="panel-b">
        <form id="authForm" novalidate>
          ${mode === "kayit" ? `<label class="field"><span>${L("Ad soyad", "Full name")}</span><div class="input"><input class="text" name="name" autocomplete="name" required></div></label>` : ""}
          <label class="field"><span>${L("E-posta", "Email")}</span><div class="input"><input class="text" name="email" type="email" autocomplete="email" required></div></label>
          <label class="field"><span>${L("Şifre", "Password")}</span><div class="input"><input class="text" name="password" type="password" autocomplete="${mode === "kayit" ? "new-password" : "current-password"}" required></div></label>
          ${mode === "kayit" ? `<p class="note">${L("En az 8 karakter; en az bir harf ve bir rakam.", "At least 8 characters, with a letter and a number.")}</p>` : ""}
          <p class="error-text" id="authErr" hidden></p>
          <button class="btn block" type="submit">${mode === "kayit" ? L("Hesap oluştur", "Create account") : L("Giriş yap", "Log in")}</button>
        </form>
      </div>
    </div></div></section>`;
  const hero = $(".auth-hero", app);
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
    hero.onpointermove = (e) => {
      const r = hero.getBoundingClientRect();
      hero.style.setProperty("--mx", `${e.clientX - r.left}px`);
      hero.style.setProperty("--my", `${e.clientY - r.top}px`);
    };
  $$("[data-mode]", app).forEach((b) => (b.onclick = () => (location.hash = b.dataset.mode === "kayit" ? "#/giris?mod=kayit" : "#/giris")));
  $("#authForm").onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const btn = $("button[type=submit]", e.target);
    $("#authErr").hidden = true;
    await busy(btn, async () => {
      try {
        const body = Object.fromEntries(f);
        const { user } = await api("POST", mode === "kayit" ? "/api/auth/register" : "/api/auth/login", body);
        S.me = user;
        location.hash = params.get("geri") || "#/piyasa";
      } catch (err) {
        $("#authErr").textContent = err.message;
        $("#authErr").hidden = false;
      }
    });
  };
  try {
    const { ticker } = await api("GET", "/api/market");
    const plans = await api("GET", "/api/staking/plans");
    if (!$("#authTicker")) return;
    const maxDaily = Math.max(0, ...plans.map((p) => p.dailyPct));
    $("#authTicker").innerHTML = `
      <span class="q-label">${esc(sym())}/USDT ${L("son fiyat", "last price")}</span>
      <b class="q-price">${ticker.last ? fmtPrice(ticker.last) : "–"}</b>
      <span class="q-chg ${ticker.changePct >= 0 ? "up" : "down"}">${ticker.changePct >= 0 ? "+" : ""}${fmt(ticker.changePct, 2)}%<small>${L("son 24 saat", "last 24 hours")}</small></span>`;
    const p = plans.length === 1 ? plans[0] : null;
    $("#authTerms").innerHTML = p
      ? `<div><dt>${L("Kilit süresi", "Lock period")}</dt><dd>${p.lockDays} ${L("gün", "days")}</dd></div>
         <div><dt>${L("Günlük ödül", "Daily reward")}</dt><dd class="up">${pct(p.dailyPct, 2)}</dd></div>
         <div><dt>${L("Erken çıkış", "Early exit")}</dt><dd>${pct(p.earlyPenaltyPct, 2)} ${L("bedel", "fee")}</dd></div>`
      : plans.length
        ? `<div><dt>${L("Plan sayısı", "Plans")}</dt><dd>${plans.length}</dd></div>
           <div><dt>${L("En yüksek günlük ödül", "Highest daily reward")}</dt><dd class="up">${pct(maxDaily, 2)}</dd></div>`
        : "";
  } catch {
    /* tahta verisi yoksa bu alan boş kalır */
  }
}

// ---------------------------------------------------------------- Piyasa (alım-satım tahtası)

function drawChart(canvas, candles) {
  const css = getComputedStyle(document.documentElement);
  const color = (v) => css.getPropertyValue(v).trim();
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const g = canvas.getContext("2d");
  g.scale(dpr, dpr);
  g.clearRect(0, 0, w, h);
  if (!candles.length) return;
  const padR = 64, padT = 12, padB = 24;
  const lows = candles.map((c) => +c.l), highs = candles.map((c) => +c.h);
  let lo = Math.min(...lows), hi = Math.max(...highs);
  if (hi === lo) { hi *= 1.01; lo *= 0.99; }
  const pad = (hi - lo) * 0.08; hi += pad; lo -= pad;
  const y = (p) => padT + (1 - (p - lo) / (hi - lo)) * (h - padT - padB);
  const step = (w - padR) / candles.length;
  g.font = `11px ${color("--f-mono")}`;
  g.fillStyle = color("--ink-3");
  g.strokeStyle = color("--line");
  g.lineWidth = 1;
  const tick = (p) => p.toLocaleString(I18N.locale, { minimumFractionDigits: p < 1 ? 4 : 2, maximumFractionDigits: p < 1 ? 4 : 2 });
  const last = +candles[candles.length - 1].c;
  const ly = Math.round(y(last)) + 0.5;
  for (let i = 0; i <= 4; i++) {
    const p = lo + ((hi - lo) * i) / 4;
    const yy = Math.round(y(p)) + 0.5;
    g.beginPath(); g.moveTo(0, yy); g.lineTo(w - padR, yy); g.stroke();
    // Son fiyat etiketiyle çakışan ölçek etiketini atla
    if (Math.abs(yy - ly) > 16) g.fillText(tick(p), w - padR + 8, yy + 4);
  }
  for (let i = 0; i < candles.length; i += Math.ceil(candles.length / 6)) {
    const d = new Date(candles[i].t * 1000);
    g.fillText(d.toLocaleTimeString(I18N.locale, { hour: "2-digit", minute: "2-digit" }), i * step + 2, h - 6);
  }
  candles.forEach((c, i) => {
    const up = +c.c >= +c.o;
    g.strokeStyle = g.fillStyle = color(up ? "--buy" : "--sell");
    const x = i * step + step / 2;
    g.beginPath(); g.moveTo(Math.round(x) + 0.5, y(+c.h)); g.lineTo(Math.round(x) + 0.5, y(+c.l)); g.stroke();
    const top = y(Math.max(+c.o, +c.c)), bot = y(Math.min(+c.o, +c.c));
    g.fillRect(x - Math.max(1, step * 0.32), top, Math.max(2, step * 0.64), Math.max(1, bot - top));
  });
  g.setLineDash([3, 3]); g.strokeStyle = color("--ink-3");
  g.beginPath(); g.moveTo(0, ly); g.lineTo(w - padR, ly); g.stroke(); g.setLineDash([]);
  g.fillStyle = color("--ink"); g.fillRect(w - padR + 2, ly - 9, padR - 4, 18);
  g.fillStyle = color("--panel"); g.fillText(tick(last), w - padR + 8, ly + 4);
}

async function viewMarket(app) {
  const st = { side: "buy", type: "limit", tab: "open", lastBuy: null, market: null };
  const live = viewGuard();
  app.innerHTML = `
    <div class="ticker" id="ticker"></div>
    <div class="trade-grid">
      <div class="col">
        <div class="panel"><div class="panel-h"><h2>${L("Fiyat grafiği", "Price chart")}</h2><span class="note">${L("15 dakikalık mumlar, son 24 saat", "15-minute candles, last 24 hours")}</span></div>
          <div class="chart-box"><canvas id="chart"></canvas><div class="empty" id="chartEmpty" hidden>${L("Henüz işlem yok. İlk işlem gerçekleştiğinde grafik burada görünecek.", "No trades yet. The chart appears after the first trade.")}</div></div></div>
        <div class="panel">
          <div class="tabs" role="tablist">
            <button role="tab" data-tab="open" aria-selected="true">${L("Açık emirlerim", "Open orders")}</button>
            <button role="tab" data-tab="closed" aria-selected="false">${L("Emir geçmişim", "Order history")}</button>
            <button role="tab" data-tab="trades" aria-selected="false">${L("İşlemlerim", "My trades")}</button>
          </div>
          <div id="myTable"></div>
        </div>
      </div>
      <div class="col book-col">
        <div class="panel book"><div class="panel-h"><h2>${L("Emir defteri", "Order book")}</h2></div>
          <div class="book-h"><span>${L("Fiyat (USDT)", "Price (USDT)")}</span><span>${L("Miktar", "Amount")}</span><span>${L("Toplam", "Total")}</span></div>
          <div id="asks"></div><div class="spread" id="spread"></div><div id="bids"></div></div>
      </div>
      <div class="col form-col">
        <div class="panel"><div class="panel-b" id="orderForm"></div></div>
        <div class="panel"><div class="panel-h"><h2>${L("Son işlemler", "Recent trades")}</h2></div>
          <div class="book"><div class="book-h"><span>${L("Fiyat", "Price")}</span><span>${L("Miktar", "Amount")}</span><span>${L("Saat", "Time")}</span></div><div class="trades-list" id="trades"></div></div></div>
      </div>
    </div>`;

  const bal = () => S.balances ?? { USDT: { available: "0" }, TOKEN: { available: "0" } };

  function renderForm() {
    const buy = st.side === "buy";
    const limit = st.type === "limit";
    const avail = buy ? bal().USDT.available : bal().TOKEN.available;
    const marketBuy = buy && !limit;
    $("#orderForm").innerHTML = `
      <div class="seg side" role="group" aria-label="${L("Al veya sat", "Buy or sell")}">
        <button type="button" data-side="buy" aria-pressed="${buy}">${L(L("Al", "Buy"), "Buy")}</button>
        <button type="button" data-side="sell" aria-pressed="${!buy}">${L(L("Sat", "Sell"), "Sell")}</button>
      </div>
      <div class="seg" role="group" aria-label="${L("Emir tipi", "Order type")}">
        <button type="button" data-type="limit" aria-pressed="${limit}">Limit</button>
        <button type="button" data-type="market" aria-pressed="${!limit}">${L("Piyasa", "Market")}</button>
      </div>
      <div class="rows"><div><span>${L("Kullanılabilir", "Available")}</span><span class="num">${fmtAmt(avail)} ${buy ? "USDT" : esc(sym())}</span></div></div>
      ${limit ? `<label class="field"><span>${L("Fiyat", "Price")}</span><div class="input"><input id="fPrice" inputmode="decimal" autocomplete="off" placeholder="${L("0,00", "0.00")}"><span class="unit">USDT</span></div></label>` : ""}
      ${marketBuy
        ? `<label class="field"><span>${L("Harcanacak tutar", "Amount to spend")}</span><div class="input"><input id="fQuote" inputmode="decimal" autocomplete="off" placeholder="${L("0,00", "0.00")}"><span class="unit">USDT</span></div></label>`
        : `<label class="field"><span>${L("Miktar", "Amount")}</span><div class="input"><input id="fQty" inputmode="decimal" autocomplete="off" placeholder="${L("0,00", "0.00")}"><span class="unit">${esc(sym())}</span></div></label>`}
      <div class="pcts">${[25, 50, 75, 100].map((p) => `<button type="button" data-pct="${p}">${pct(p, 0)}</button>`).join("")}</div>
      <div class="rows" id="fSummary"></div>
      <button class="btn block ${buy ? "buy" : "sell"}" id="fSubmit">${buy ? L("Al", "Buy") : L("Sat", "Sell")} ${esc(sym())}</button>
      <div id="fResult"></div>`;
    $$("[data-side]", $("#orderForm")).forEach((b) => (b.onclick = () => { st.side = b.dataset.side; renderForm(); }));
    $$("[data-type]", $("#orderForm")).forEach((b) => (b.onclick = () => { st.type = b.dataset.type; renderForm(); }));
    const t = st.market?.ticker;
    if (limit && t) $("#fPrice").value = (buy ? t.bestAsk : t.bestBid) ?? t.last ?? "";
    $$("input", $("#orderForm")).forEach((i) => (i.oninput = summary));
    $$("[data-pct]", $("#orderForm")).forEach((b) => (b.onclick = () => applyPct(+b.dataset.pct)));
    $("#fSubmit").onclick = submit;
    summary();
    if (st.lastBuy) showBuySuccess(st.lastBuy);
  }

  function refPrice() {
    const t = st.market?.ticker;
    if (st.type === "limit") return Number(toApi($("#fPrice")?.value || "0"));
    return Number((st.side === "buy" ? t?.bestAsk : t?.bestBid) ?? t?.last ?? 0);
  }

  function applyPct(p) {
    const buy = st.side === "buy";
    const avail = Number(buy ? bal().USDT.available : bal().TOKEN.available) * (p / 100);
    if (buy && st.type === "market") $("#fQuote").value = toApi(avail, 2);
    else if (buy) {
      const price = refPrice();
      if (price > 0) $("#fQty").value = toApi(avail / price / (1 + 1e-9), 4);
    } else $("#fQty").value = toApi(avail, 6);
    summary();
  }

  function summary() {
    const fees = S.config.fees;
    const buy = st.side === "buy";
    const price = refPrice();
    const feePct = (st.type === "market" ? fees.takerBps : fees.makerBps) / 100;
    const takerPct = fees.takerBps / 100;
    let rows = "";
    if (buy && st.type === "market") {
      const quote = Number(toApi($("#fQuote").value || "0"));
      const est = price > 0 ? quote / price : 0;
      rows = `<div><span>${L("Tahmini alınacak", "Estimated amount")}</span><span class="num">≈ ${fmtAmt(est * (1 - takerPct / 100))} ${esc(sym())}</span></div>`;
    } else {
      const qty = Number(toApi($("#fQty").value || "0"));
      const total = qty * price;
      rows = `<div><span>${L("Toplam", "Total")}</span><span class="num">${price ? "≈ " : ""}${fmtAmt(total)} USDT</span></div>
        <div><span>${buy ? L("Alacağınız", "You receive") : L("Eline geçecek", "You get")}</span><span class="num">≈ ${buy ? `${fmtAmt(qty * (1 - takerPct / 100))} ${esc(sym())}` : `${fmtAmt(total * (1 - takerPct / 100))} USDT`}</span></div>`;
    }
    rows += `<div><span>${L(L("İşlem ücreti", "Trading fee"), "Trading fee")}</span><span>${pct(feePct, 2)}${st.type === "limit" ? ` (${L("hemen eşleşirse", "if filled at once")} ${pct(takerPct, 2)})` : ""}</span></div>`;
    $("#fSummary").innerHTML = rows;
  }

  function showBuySuccess(r) {
    $("#fResult").innerHTML = `<div class="success">
      <div>${L("", "You bought ")}<b class="num">${fmtAmt(r.qty)} ${esc(sym())}</b>${L(" aldınız. Ortalama fiyat ", " at an average price of ")}<span class="num">${fmtPrice(r.avg)}</span> USDT.</div>
      <div class="note">${L("Stake ederek her gün getiri kazanmaya başlayabilirsiniz.", "Stake it to start earning rewards every day.")}</div>
      <a class="btn buy block" href="#/stake?miktar=${encodeURIComponent(r.received)}">${L("Stake ekranına geç", "Go to staking")}</a></div>`;
  }

  async function submit() {
    const btn = $("#fSubmit");
    const body = { side: st.side, type: st.type };
    if (st.type === "limit") body.price = toApi($("#fPrice").value);
    if (st.side === "buy" && st.type === "market") body.quote = toApi($("#fQuote").value, 2);
    else body.qty = toApi($("#fQty").value);
    await busy(btn, async () => {
      const r = await api("POST", "/api/orders", body);
      const o = r.order;
      const filled = Number(o.filled);
      if (filled > 0) {
        toast(`${st.side === "buy" ? L("Alındı", "Bought") : L("Satıldı", "Sold")}: ${fmtAmt(o.filled)} ${sym()}, ${L("ortalama", "avg.")} ${fmtPrice(o.avgPrice)} USDT`);
      }
      if (o.status === "open") toast(filled > 0 ? L("Emrin kalanı deftere yazıldı.", "The rest of your order was placed in the book.") : L("Emriniz deftere yazıldı. Eşleştiğinde gerçekleşecek.", "Your order is in the book. It fills when matched."));
      if (st.side === "buy" && filled > 0) {
        const fee = S.config.fees.takerBps / 10000;
        st.lastBuy = { qty: o.filled, avg: o.avgPrice, received: toApi(filled * (1 - fee)) };
      } else st.lastBuy = null;
      await refreshBalances();
      if (!live()) return;
      renderForm();
      await loadMarket();
      await loadMine();
    });
  }

  function renderBook(m) {
    const { asks, bids } = m.book;
    const max = Math.max(1, ...asks.map((a) => +a.qty), ...bids.map((b) => +b.qty));
    const row = (l, cls) => `<div class="book-row ${cls}" data-price="${esc(l.price)}"><i class="bar" data-w="${(+l.qty / max) * 100}"></i>
      <span>${fmtPrice(l.price)}</span><span>${fmtAmt(l.qty)}</span><span>${fmtAmt(+l.qty * +l.price)}</span></div>`;
    $("#asks").innerHTML = asks.length ? asks.slice().reverse().map((a) => row(a, "ask")).join("") : `<div class="empty">${L("Satış emri yok", "No sell orders")}</div>`;
    $("#bids").innerHTML = bids.length ? bids.map((b) => row(b, "bid")).join("") : `<div class="empty">${L("Alış emri yok", "No buy orders")}</div>`;
    $$(".bar", app).forEach((b) => (b.style.width = b.dataset.w + "%"));
    const t = m.ticker;
    const spread = t.bestAsk && t.bestBid ? +t.bestAsk - +t.bestBid : null;
    $("#spread").innerHTML = `<span class="num ${t.changePct >= 0 ? "up" : "down"}">${t.last ? fmtPrice(t.last) : "–"}</span>
      <small>${spread !== null ? `${L("Fark", "Spread")} ${fmtPrice(spread)}` : ""}</small>`;
    $$(".book-row", app).forEach((r) => (r.onclick = () => {
      if (st.type !== "limit") { st.type = "limit"; renderForm(); }
      $("#fPrice").value = r.dataset.price;
      summary();
    }));
  }

  function renderTicker(t) {
    $("#ticker").innerHTML = `
      <div class="pair">${esc(sym())}<small> / USDT</small></div>
      <div class="last ${t.changePct >= 0 ? "up" : "down"}">${t.last ? fmtPrice(t.last) : "–"}</div>
      <dl>
        <div><dt>${L("24s değişim", "24h change")}</dt><dd class="${t.changePct >= 0 ? "up" : "down"}">${t.changePct >= 0 ? "+" : ""}${fmt(t.changePct, 2)}%</dd></div>
        <div><dt>${L("24s en yüksek", "24h high")}</dt><dd>${t.high24h ? fmtPrice(t.high24h) : "–"}</dd></div>
        <div><dt>${L("24s en düşük", "24h low")}</dt><dd>${t.low24h ? fmtPrice(t.low24h) : "–"}</dd></div>
        <div><dt>${L("24s hacim", "24h volume")} (${esc(sym())})</dt><dd>${fmt(t.volume24h, 0)}</dd></div>
        <div><dt>${L("24s hacim (USDT)", "24h volume (USDT)")}</dt><dd>${fmt(t.quoteVolume24h, 2)}</dd></div>
      </dl>`;
  }

  async function loadMarket() {
    const [m, candles] = await Promise.all([api("GET", "/api/market"), api("GET", "/api/market/candles")]);
    if (!live()) return;
    const first = !st.market;
    st.market = m;
    renderTicker(m.ticker);
    renderBook(m);
    // Fiyat değiştiyse kısa bir renk vurgusu
    const last = m.ticker.last;
    if (st.prevLast && last && last !== st.prevLast) {
      const cls = +last > +st.prevLast ? "flash-up" : "flash-down";
      $$("#ticker .last, #spread .num", app).forEach((el) => el.classList.add(cls));
    }
    st.prevLast = last;
    const topTrade = m.trades[0] ? `${m.trades[0].createdAt}|${m.trades[0].price}|${m.trades[0].qty}` : "";
    const newTrade = st.topTrade !== undefined && topTrade !== st.topTrade;
    st.topTrade = topTrade;
    $("#trades").innerHTML = m.trades.length
      ? m.trades.map((t) => `<div class="book-row ${t.side === "buy" ? "bid" : "ask"}"><span>${fmtPrice(t.price)}</span><span>${fmtAmt(t.qty)}</span><span class="muted">${new Date(t.createdAt * 1000).toLocaleTimeString(I18N.locale)}</span></div>`).join("")
      : `<div class="empty">${L("Henüz işlem yok", "No trades yet")}</div>`;
    if (newTrade) $("#trades .book-row")?.classList.add("flash-row");
    $("#chartEmpty").hidden = candles.length > 0;
    drawChart($("#chart"), candles);
    if (first) renderForm();
  }

  async function loadMine() {
    const box = $("#myTable");
    if (st.tab === "trades") {
      const rows = await api("GET", "/api/me/trades");
      if (!live()) return;
      box.innerHTML = rows.length
        ? `<div class="table-wrap"><table><thead><tr><th>${L("Tarih", "Date")}</th><th>${L("Yön", "Side")}</th><th class="r">${L("Fiyat", "Price")}</th><th class="r">${L("Miktar", "Amount")}</th><th class="r">${L("Tutar", "Value")}</th><th class="r">${L("Ücret", "Fee")}</th></tr></thead><tbody>
          ${rows.map((t) => `<tr><td>${fmtDate(t.createdAt)}</td><td class="${t.side === "buy" ? "up" : "down"}">${t.side === "buy" ? L("Alış", "Buy") : L("Satış", "Sell")}</td>
            <td class="r num">${fmtPrice(t.price)}</td><td class="r num">${fmtAmt(t.qty)}</td><td class="r num">${fmtAmt(t.quote)}</td><td class="r num">${fmt(t.fee)} ${esc(assetName(t.feeAsset))}</td></tr>`).join("")}
          </tbody></table></div>`
        : `<div class="empty">${L("Henüz işleminiz yok.", "You have no trades yet.")}</div>`;
      return;
    }
    const rows = await api("GET", `/api/orders?status=${st.tab}`);
    if (!live()) return;
    if (!rows.length) {
      box.innerHTML = `<div class="empty">${st.tab === "open" ? L("Açık emriniz yok.", "You have no open orders.") : L("Kapanmış emriniz yok.", "You have no closed orders.")}</div>`;
      return;
    }
    const statusTag = { open: `<span class="tag">${L("Açık", "Open")}</span>`, filled: `<span class="tag ok">${L("Gerçekleşti", "Filled")}</span>`, cancelled: `<span class="tag">${L("İptal", "Cancelled")}</span>` };
    box.innerHTML = `<div class="table-wrap"><table><thead><tr><th>${L("Tarih", "Date")}</th><th>${L("Yön", "Side")}</th><th>${L("Tip", "Type")}</th><th class="r">${L("Fiyat", "Price")}</th><th class="r">${L("Miktar", "Amount")}</th><th class="r">${L("Gerçekleşen", "Filled")}</th><th>${L("Durum", "Status")}</th><th></th></tr></thead><tbody>
      ${rows.map((o) => `<tr><td>${fmtDate(o.createdAt)}</td><td class="${o.side === "buy" ? "up" : "down"}">${o.side === "buy" ? L("Alış", "Buy") : L("Satış", "Sell")}</td>
        <td>${o.type === "limit" ? "Limit" : L("Piyasa", "Market")}</td><td class="r num">${o.price ? fmtPrice(o.price) : o.avgPrice ? fmtPrice(o.avgPrice) : "–"}</td>
        <td class="r num">${o.qty ? fmtAmt(o.qty) : `${fmtAmt(o.quoteBudget)} USDT`}</td><td class="r num">${fmtAmt(o.filled)}</td>
        <td>${statusTag[o.status]}</td><td class="r">${o.status === "open" ? `<button class="btn ghost sm" data-cancel="${o.id}">${L("İptal et", "Cancel")}</button>` : ""}</td></tr>`).join("")}
      </tbody></table></div>`;
    $$("[data-cancel]", box).forEach((b) => (b.onclick = () => busy(b, async () => {
      await api("DELETE", `/api/orders/${b.dataset.cancel}`);
      toast(L("Emir iptal edildi, kilitli bakiye serbest bırakıldı.", "Order cancelled; the locked balance was released."));
      await Promise.all([refreshBalances(), loadMarket(), loadMine()]);
      renderForm();
    })));
  }

  $$("[data-tab]", app).forEach((b) => (b.onclick = () => {
    st.tab = b.dataset.tab;
    $$("[data-tab]", app).forEach((x) => x.setAttribute("aria-selected", String(x === b)));
    loadMine();
  }));

  await refreshBalances();
  await loadMarket();
  await loadMine();
  every(1500, () => loadMarket().catch(() => {}));
  every(10000, () => { refreshBalances().catch(() => {}); loadMine().catch(() => {}); });
  const onResize = () => st.market && api("GET", "/api/market/candles").then((c) => drawChart($("#chart"), c));
  window.addEventListener("resize", onResize);
  S.timers.push({ clear: () => window.removeEventListener("resize", onResize) });
}

// ---------------------------------------------------------------- Stake

async function viewStake(app, params) {
  const st = { planId: null, data: null, plans: [], fetchedAt: 0 };
  const live = viewGuard();
  app.innerHTML = `
    <div class="page-head"><div><h1>Stake</h1><p>${L(`${esc(sym())} stake edin, ödülünüz her saniye birikir.`, `Stake ${esc(sym())} and your reward grows every second.`)}</p></div></div>
    <div class="panel stake-sum" id="sum"></div>
    <div class="stake-grid">
      <div class="panel"><div class="panel-h"><h2>${L("Yeni stake", "New stake")}</h2></div><div class="panel-b" id="newStake"></div></div>
      <div class="panel"><div class="panel-h"><h2>${L("Stake'lerim", "My stakes")}</h2><span class="note" id="activeCount"></span></div><div id="myStakes"></div></div>
    </div>`;

  const liveAccrued = (s) => {
    if (s.status !== "active") return +s.accrued;
    const dt = (Date.now() - st.fetchedAt) / 1000;
    return +s.accrued + (+s.amount * s.aprPct) / 100 / (365 * 86400) * dt;
  };

  function renderSummary() {
    const d = st.data;
    const dt = (Date.now() - st.fetchedAt) / 1000;
    $("#sum").innerHTML = `
      <div><span>${L("Toplam stake", "Total staked")}</span><b>${fmtAmt(d.totalStaked)}</b></div>
      <div><span>${L("Biriken ödül", "Accrued reward")}</span><b class="up" id="liveTotal">${fmt(+d.totalAccrued + d.rewardPerSecond * dt, 6, 6)}</b></div>
      <div><span>${L("Cüzdandaki", "Wallet")} ${esc(sym())}</span><b>${fmtAmt(S.balances?.TOKEN.available ?? 0)}</b></div>
      <div><span>${L("Platform ödül havuzu", "Platform reward pool")}</span><b>${fmt(d.pool.rewards, 0)}</b></div>`;
  }

  function renderNew() {
    const box = $("#newStake");
    const avail = S.balances?.TOKEN.available ?? "0";
    if (!st.plans.length) {
      box.innerHTML = `<div class="empty">${L("Şu an açık stake planı yok.", "There are no open staking plans right now.")}</div>`;
      return;
    }
    if (!st.planId) st.planId = st.plans[0].id;
    const plan = st.plans.find((p) => p.id === st.planId) ?? st.plans[0];
    box.innerHTML = `
      <div class="plans" role="group" aria-label="${L("Plan seçin", "Choose a plan")}">
        ${st.plans.map((p) => `<button type="button" class="plan" data-plan="${p.id}" aria-pressed="${p.id === plan.id}">
          <b>${esc(I18N.tx(p.name))}</b><span class="apr">${pct(p.dailyPct, 2)}<i>${L("/gün", "/day")}</i></span>
          <small>${p.lockDays ? L(`${p.lockDays} gün kilit, erken çıkışta ${pct(p.earlyPenaltyPct, 2)} cayma bedeli`, `${p.lockDays}-day lock, ${pct(p.earlyPenaltyPct, 2)} fee on early exit`) : L("Kilitsiz, istediğiniz zaman çıkın", "No lock, exit anytime")}. ${L("En az", "Min.")} ${fmtAmt(p.minAmount)} ${esc(sym())}</small>
        </button>`).join("")}
      </div>
      <label class="field"><span>${L("Miktar", "Amount")}</span><div class="input"><input id="sAmount" inputmode="decimal" autocomplete="off" placeholder="${L("0,00", "0.00")}" value="${esc(params.get("miktar") ?? "")}"><span class="unit">${esc(sym())}</span>
        <button type="button" class="linkbtn" id="sMax">${L("Tümü", "Max")}</button></div></label>
      <div class="rows"><div><span>${L("Kullanılabilir", "Available")}</span><span class="num">${fmtAmt(avail)} ${esc(sym())}</span></div></div>
      <div class="rows" id="sEst"></div>
      <button class="btn block" id="sSubmit">${L(L("Stake et", "Stake"), "Stake")}</button>
      ${+avail === 0 ? `<p class="note">${L(`Cüzdanınızda ${esc(sym())} yok.`, `You have no ${esc(sym())}.`)} <a href="#/piyasa">${L("Piyasa ekranından satın alın.", "Buy some on the Market page.")}</a></p>` : ""}`;
    $$("[data-plan]", box).forEach((b) => (b.onclick = () => { st.planId = +b.dataset.plan; const v = $("#sAmount").value; renderNew(); $("#sAmount").value = v; est(); }));
    $("#sMax").onclick = () => { $("#sAmount").value = toApi(avail); est(); };
    $("#sAmount").oninput = est;
    $("#sSubmit").onclick = () => busy($("#sSubmit"), async () => {
      await api("POST", "/api/staking", { planId: plan.id, amount: toApi($("#sAmount").value) });
      toast(`${fmtAmt(toApi($("#sAmount").value))} ${sym()} ${L("stake edildi.", "staked.")}`);
      params.delete("miktar");
      history.replaceState(null, "", "#/stake");
      await reload();
    });
    est();
  }

  function est() {
    const plan = st.plans.find((p) => p.id === st.planId);
    const amt = Number(toApi($("#sAmount").value || "0"));
    const daily = (amt * plan.dailyPct) / 100;
    const unlock = plan.lockDays ? Date.now() / 1000 + plan.lockDays * 86400 : null;
    $("#sEst").innerHTML = `
      <div><span>${L("Günlük kazanç", "Daily earnings")}</span><span class="num up">${fmt(daily, 4, 2)} ${esc(sym())}</span></div>
      ${plan.lockDays ? `<div><span>${L("Vade sonunda kazanç", "Earnings at maturity")} (${plan.lockDays} ${L("gün", "days")})</span><span class="num">${fmtAmt(daily * plan.lockDays)} ${esc(sym())}</span></div>
      <div><span>${L(L("Kilit bitişi", "Lock ends"), "Lock ends")}</span><span>${fmtDay(unlock)}</span></div>` : `<div><span>${L("30 günde kazanç", "Earnings in 30 days")}</span><span class="num">${fmtAmt(daily * 30)} ${esc(sym())}</span></div>`}`;
  }

  function renderStakes() {
    const box = $("#myStakes");
    const active = st.data.stakes.filter((s) => s.status === "active");
    const closed = st.data.stakes.filter((s) => s.status !== "active");
    $("#activeCount").textContent = active.length ? `${active.length} ${L("aktif", "active")}` : "";
    if (!st.data.stakes.length) {
      box.innerHTML = `<div class="empty">${L("Henüz stake'iniz yok. Soldan bir plan seçip başlayın.", "You have no stakes yet. Pick a plan to start.")}</div>`;
      return;
    }
    box.innerHTML =
      active.map((s) => {
        const remaining = s.unlockAt - Date.now() / 1000;
        return `<div class="stake-card">
          <div class="stake-top"><div><div class="amt">${fmtAmt(s.amount)} ${esc(sym())}</div>
            <span class="note">${esc(I18N.tx(s.planName))}, ${L("günlük", "daily")} ${pct(s.dailyPct, 2)}. ${L(`${fmtDay(s.startedAt)} tarihinde başladı`, `Started ${fmtDay(s.startedAt)}`)}</span></div>
            ${s.locked ? `<span class="tag warn">${Math.ceil(remaining / 86400)} ${L("gün kilitli", "days locked")}</span>` : `<span class="tag ok">${s.lockDays ? L("Vade doldu", "Matured") : L("Esnek", "Flexible")}</span>`}</div>
          <div class="stake-meta">
            <div><span>${L("Biriken ödül", "Accrued reward")}</span><b class="live" data-live="${s.id}">${fmt(liveAccrued(s), 6, 6)}</b></div>
            <div><span>${L("Çekilen ödül", "Claimed reward")}</span><b>${fmtAmt(s.claimed)}</b></div>
            <div><span>${s.lockDays ? L("Kilit bitişi", "Lock ends") : L("Kilit", "Lock")}</span><b>${s.lockDays ? fmtDay(s.unlockAt) : L("Yok", "None")}</b></div>
          </div>
          <div class="stake-actions">
            <button class="btn sm" data-claim="token" data-id="${s.id}">${L("Ödülü çek", "Claim reward")}</button>
            <button class="btn ghost sm" data-claim="usdt" data-id="${s.id}">${L("USDT olarak çek", "Claim as USDT")}</button>
            <button class="btn ghost sm" data-claim="compound" data-id="${s.id}">${L("Stake'e ekle", "Add to stake")}</button>
            <button class="btn ghost sm" data-unstake="${s.id}">${L(L("Stake'i bitir", "End stake"), "End stake")}</button>
          </div></div>`;
      }).join("") +
      (closed.length
        ? `<div class="panel-h"><h2>${L("Kapanmış", "Closed")}</h2></div><div class="table-wrap"><table><thead><tr><th>Plan</th><th class="r">${L("Miktar", "Amount")}</th><th class="r">${L("Toplam ödül", "Total reward")}</th><th>${L("Kapanış", "Closed at")}</th></tr></thead><tbody>
          ${closed.map((s) => `<tr><td>${esc(I18N.tx(s.planName))}</td><td class="r num">${fmtAmt(s.amount)}</td><td class="r num">${fmtAmt(s.claimed)}</td><td>${fmtDate(s.closedAt)}</td></tr>`).join("")}</tbody></table></div>`
        : "");

    $$("[data-claim]", box).forEach((b) => (b.onclick = () => busy(b, async () => {
      const r = await api("POST", `/api/staking/${b.dataset.id}/claim`, { mode: b.dataset.claim });
      if (r.mode === "usdt") toast(`${fmtAmt(r.paid)} ${sym()} ${L("ödül satıldı:", "reward sold:")} ${fmtAmt(r.sold.usdt)} USDT ${L("cüzdanınıza geçti.", "sent to your wallet.")}`);
      else if (r.mode === "compound") toast(`${fmtAmt(r.paid)} ${sym()} ${L("ödül stake'inize eklendi.", "reward added to your stake.")}`);
      else toast(`${fmtAmt(r.paid)} ${sym()} ${L("ödül cüzdanınıza geçti.", "reward sent to your wallet.")}`);
      await reload();
    })));
    $$("[data-unstake]", box).forEach((b) => (b.onclick = async () => {
      const s = active.find((x) => x.id === +b.dataset.unstake);
      const penalty = s.locked ? (+s.amount * s.earlyPenaltyPct) / 100 : 0;
      const body = s.locked
        ? `<p>${L("Kilit süresi dolmadı. Şimdi çıkarsanız ", "The lock hasn't ended. If you exit now, a ")}<b class="num">${pct(s.earlyPenaltyPct, 2)}</b>${L(" cayma bedeli kesilir ve biriken ödül yanar.", " early-exit fee is taken and the accrued reward is forfeited.")}</p>
           <div class="rows"><div><span>${L(L("Cayma bedeli", "Early-exit fee"), "Early-exit fee")}</span><span class="num down">${fmtAmt(penalty)} ${esc(sym())}</span></div>
           <div><span>${L("Yanacak ödül", "Forfeited reward")}</span><span class="num down">${fmt(liveAccrued(s), 6)} ${esc(sym())}</span></div>
           <div><span>${L("Cüzdanınıza geçecek", "To your wallet")}</span><span class="num">${fmtAmt(+s.amount - penalty)} ${esc(sym())}</span></div></div>`
        : `<p>${L("Ana paranız ve biriken ödülünüz cüzdanınıza geçecek.", "Your principal and accrued reward go to your wallet.")}</p>
           <div class="rows"><div><span>${L("Ana para", "Principal")}</span><span class="num">${fmtAmt(s.amount)} ${esc(sym())}</span></div>
           <div><span>${L("Ödül", "Reward")}</span><span class="num up">${fmt(liveAccrued(s), 6)} ${esc(sym())}</span></div></div>`;
      const ok = await confirmDialog({ title: L("Stake'i bitir", "End stake"), body, confirm: s.locked ? L("Cayma bedelini öde ve çık", "Pay the fee and exit") : L("Stake'i bitir", "End stake"), danger: s.locked });
      if (!ok) return;
      await busy(b, async () => {
        const r = await api("POST", `/api/staking/${s.id}/unstake`);
        toast(`${fmtAmt(r.returned)} ${sym()} ${L("cüzdanınıza geçti", "sent to your wallet")}${+r.reward ? `, ${fmtAmt(r.reward)} ${L("ödülle birlikte", "including reward")}` : ""}.`);
        await reload();
      });
    }));
  }

  async function reload() {
    const [data, plans] = await Promise.all([api("GET", "/api/staking"), api("GET", "/api/staking/plans"), refreshBalances()]);
    if (!live()) return;
    st.data = data;
    st.plans = plans;
    st.fetchedAt = Date.now();
    renderSummary();
    renderNew();
    renderStakes();
  }

  await reload();
  every(1000, () => {
    if (!st.data) return;
    const dt = (Date.now() - st.fetchedAt) / 1000;
    const total = $("#liveTotal");
    if (total) total.textContent = fmt(+st.data.totalAccrued + st.data.rewardPerSecond * dt, 6, 6);
    for (const s of st.data.stakes) {
      const el = $(`[data-live="${s.id}"]`);
      if (el) el.textContent = fmt(liveAccrued(s), 6, 6);
    }
  });
  every(30000, () => api("GET", "/api/staking").then((d) => { st.data = d; st.fetchedAt = Date.now(); renderSummary(); }).catch(() => {}));
}

// ---------------------------------------------------------------- Cüzdan

const REASONS = {
  deposit: L("Yatırma", "Deposit"), faucet: "Test USDT", mint: L("Token basımı", "Token mint"), withdrawal_lock: L("Çekim talebi (kilit)", "Withdrawal request (locked)"),
  withdrawal_sent: L("Çekim gönderildi", "Withdrawal sent"), withdrawal_fee: L("Çekim ücreti", "Withdrawal fee"), withdrawal_rejected: L("Çekim iadesi", "Withdrawal refund"),
  order_lock: L("Emir (kilit)", "Order (locked)"), order_release: L("Emir (kilit çözüldü)", "Order (released)"), trade: L("Alım-satım", "Trade"), trade_fee: L("İşlem ücreti", "Trading fee"),
  stake: "Stake", unstake: L("Stake bitti", "Stake ended"), reward: L("Stake ödülü", "Staking reward"), reward_compound: L("Ödül stake'e eklendi", "Reward added to stake"),
  early_penalty: L("Cayma bedeli", "Early-exit fee"), reward_fund: L("Ödül havuzuna aktarım", "Transfer to reward pool"), reward_withdraw: L("Ödül havuzundan çekim", "Withdrawal from reward pool"),
};

async function viewWallet(app) {
  const st = { tab: "deposits", data: null };
  const live = viewGuard();
  app.innerHTML = `
    <div class="page-head"><div><h1>${L("Cüzdan", "Wallet")}</h1><p>${L("Bakiyeleriniz, yatırma ve çekme işlemleriniz.", "Your balances, deposits and withdrawals.")}</p></div><div id="faucetBox"></div></div>
    <div class="wallet-grid">
      <div class="stack">
        <div class="panel"><div class="table-wrap" id="balTable"></div></div>
        <div class="panel">
          <div class="tabs" role="tablist">
            <button role="tab" data-tab="deposits" aria-selected="true">${L("Yatırmalar", "Deposits")}</button>
            <button role="tab" data-tab="withdrawals" aria-selected="false">${L("Çekimler", "Withdrawals")}</button>
            <button role="tab" data-tab="ledger" aria-selected="false">${L("Hesap hareketleri", "Account activity")}</button>
          </div><div id="history"></div></div>
      </div>
      <div class="stack">
        <div class="panel"><div class="panel-h"><h2>${L("Yatır", "Deposit")}</h2></div><div class="panel-b" id="depositBox"></div></div>
        <div class="panel"><div class="panel-h"><h2>${L("Çek", "Withdraw")}</h2></div><div class="panel-b" id="withdrawBox"></div></div>
      </div>
    </div>`;

  function renderBalances() {
    const b = S.balances;
    $("#balTable").innerHTML = `<table><thead><tr><th>${L("Varlık", "Asset")}</th><th class="r">${L("Kullanılabilir", "Available")}</th><th class="r">${L("Kilitli", "Locked")}</th><th class="r">${L("Toplam", "Total")}</th></tr></thead><tbody>
      ${["USDT", "TOKEN"].map((a) => `<tr><td><b>${esc(assetName(a))}</b></td><td class="r num">${fmtAmt(b[a].available)}</td>
        <td class="r num">${fmtAmt(b[a].locked)}</td><td class="r num">${fmtAmt(+b[a].available + +b[a].locked)}</td></tr>`).join("")}
      </tbody></table>`;
  }

  function renderForms() {
    const d = st.data;
    const auto = d.autoDeposit;
    const autoHtml = auto
      ? `<p class="note">${L(`Bu adres size özeldir. Buraya yalnızca <b>Solana ağı</b> üzerinden <b>USDT</b> gönderin; birkaç dakika içinde bakiyenize kendiliğinden eklenir. İşlem kodu girmeniz gerekmez.`, `This address is yours alone. Send only <b>USDT</b> on the <b>Solana network</b> to it; it's added to your balance automatically within a few minutes. No transaction hash needed.`)}</p>
        <div class="addr"><span id="autoAddr">${esc(auto.address)}</span><button class="btn ghost sm" id="copyAuto" type="button">${L("Kopyala", "Copy")}</button></div>
        <div class="rows"><div><span>${L("Ağ", "Network")}</span><span>Solana (SPL)</span></div><div><span>${L("Varlık", "Asset")}</span><span>USDT</span></div>
          <div><span>${L("En az", "Minimum")}</span><span class="num">${fmtAmt(auto.minUsdt)} USDT</span></div></div>
        <p class="note warn">${L("Başka ağdan (BNB Chain, Tron, Ethereum) ya da başka bir token gönderirseniz bakiyenize eklenmez ve geri alınamayabilir. En az tutarın altındaki gönderimler adreste birikir, toplam en az tutara ulaşınca eklenir.", "Sending on another network (BNB Chain, Tron, Ethereum) or another token won't be credited and may be lost. Amounts below the minimum wait at the address and are credited once the total reaches it.")}</p>
        ${d.depositAddress ? `<details class="manual-dep"><summary>${L(`${esc(sym())} yatırmak için`, `To deposit ${esc(sym())}`)}</summary>` : ""}`
      : "";
    $("#depositBox").innerHTML = autoHtml + (d.depositAddress
      ? `<p class="note">${L(`Yalnızca <b>${esc(d.network)}</b> ağından gönderin. Gönderdikten sonra işlem hash'ini aşağıya girin; kontrol edildikten sonra bakiyenize eklenir.`, `Send only on the <b>${esc(d.network)}</b> network. Then enter the transaction hash below; it's added to your balance once checked.`)}</p>
        <div class="addr"><span>${esc(d.depositAddress)}</span><button class="btn ghost sm" id="copyAddr" type="button">${L("Kopyala", "Copy")}</button></div>
        <form id="depForm" class="form-stack" novalidate>
          <label class="field"><span>${L("Varlık", "Asset")}</span><div class="input"><select name="asset">${auto ? "" : `<option value="USDT">USDT</option>`}<option value="TOKEN">${esc(sym())}</option></select></div></label>
          <label class="field"><span>${L("Gönderdiğiniz miktar", "Amount sent")}</span><div class="input"><input name="amount" inputmode="decimal" autocomplete="off"></div></label>
          <label class="field"><span>${L("İşlem hash'i (tx hash)", "Transaction hash")}</span><div class="input"><input name="txHash" autocomplete="off" placeholder="${auto ? "5h…" : "0x…"}"></div></label>
          <button class="btn block" type="submit">${L("Yatırmayı bildir", "Report deposit")}</button></form>${auto ? "</details>" : ""}`
      : auto ? "" : `<p class="note">${L("Yatırma adresi henüz tanımlanmadı. Yönetici <code>DEPOSIT_ADDRESS</code> ayarını yaptığında burada görünecek.", "No deposit address yet. It appears here once the admin sets <code>DEPOSIT_ADDRESS</code>.")}</p>`);
    $("#copyAuto")?.addEventListener("click", () => navigator.clipboard.writeText(auto.address).then(() => toast(L("Adres kopyalandı.", "Address copied.")), () => toast(L("Kopyalanamadı, adresi elle seçin.", "Couldn't copy; select the address manually."), true)));
    const depForm = $("#depForm");
    if (depForm) {
      $("#copyAddr").onclick = () => navigator.clipboard.writeText(d.depositAddress).then(() => toast(L("Adres kopyalandı.", "Address copied.")), () => toast(L("Kopyalanamadı, adresi elle seçin.", "Couldn't copy; select the address manually."), true));
      depForm.onsubmit = (e) => {
        e.preventDefault();
        const f = Object.fromEntries(new FormData(depForm));
        busy($("button[type=submit]", depForm), async () => {
          await api("POST", "/api/wallet/deposits", { ...f, amount: toApi(f.amount) });
          toast(L("Yatırma bildiriminiz alındı. Onaylandığında bakiyenize eklenecek.", "Deposit reported. It's added to your balance once approved."));
          depForm.reset();
          await load();
        });
      };
    }
    $("#withdrawBox").innerHTML = `<form id="wdForm" class="form-stack" novalidate>
      <label class="field"><span>${L("Varlık", "Asset")}</span><div class="input"><select name="asset"><option value="USDT">USDT</option><option value="TOKEN">${esc(sym())}</option></select></div></label>
      <label class="field"><span>${L("Miktar", "Amount")}</span><div class="input"><input name="amount" inputmode="decimal" autocomplete="off"><button type="button" class="linkbtn" id="wdMax">${L("Tümü", "Max")}</button></div></label>
      <label class="field"><span>${L("Alıcı cüzdan adresi", "Recipient wallet address")} (${esc(d.network)})</span><div class="input"><input name="address" autocomplete="off" placeholder="${auto ? L("Solana adresi", "Solana address") : "0x…"}"></div></label>
      <div class="rows" id="wdSum"></div>
      <button class="btn block" type="submit">${L("Çekim talebi oluştur", "Request withdrawal")}</button>
      <p class="note">${L("Talepler güvenlik kontrolünden sonra gönderilir. O sırada tutar bakiyenizde kilitli görünür.", "Requests are sent after a security check. Until then the amount shows as locked.")}</p></form>`;
    const wd = $("#wdForm");
    const sum = () => {
      const asset = wd.asset.value;
      const fee = +d.withdrawFees[asset];
      const amt = Number(toApi(wd.amount.value || "0"));
      $("#wdSum").innerHTML = `<div><span>${L("Kullanılabilir", "Available")}</span><span class="num">${fmtAmt(S.balances[asset].available)} ${esc(assetName(asset))}</span></div>
        <div><span>${L("Ağ ücreti", "Network fee")}</span><span class="num">${fmtAmt(fee)} ${esc(assetName(asset))}</span></div>
        <div><span>${L("Bakiyeden düşecek", "Deducted from balance")}</span><span class="num">${fmtAmt(amt + fee)} ${esc(assetName(asset))}</span></div>`;
    };
    wd.asset.onchange = sum;
    wd.amount.oninput = sum;
    $("#wdMax").onclick = () => { wd.amount.value = toApi(Math.max(0, +S.balances[wd.asset.value].available - +d.withdrawFees[wd.asset.value])); sum(); };
    sum();
    wd.onsubmit = (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(wd));
      busy($("button[type=submit]", wd), async () => {
        await api("POST", "/api/wallet/withdrawals", { ...f, amount: toApi(f.amount) });
        toast(L("Çekim talebiniz alındı.", "Withdrawal request received."));
        wd.reset();
        await load();
      });
    };
  }

  async function renderHistory() {
    const box = $("#history");
    const statusTag = (s) => ({ pending: `<span class="tag warn">${L("Bekliyor", "Pending")}</span>`, approved: `<span class="tag ok">${L("Onaylandı", "Approved")}</span>`, sent: `<span class="tag ok">${L("Gönderildi", "Sent")}</span>`, rejected: `<span class="tag bad">${L("Reddedildi", "Rejected")}</span>` })[s];
    if (st.tab === "ledger") {
      const rows = await api("GET", "/api/me/ledger");
      if (!live()) return;
      box.innerHTML = rows.length
        ? `<div class="table-wrap"><table><thead><tr><th>${L("Tarih", "Date")}</th><th>${L("İşlem", "Type")}</th><th>${L("Varlık", "Asset")}</th><th class="r">${L("Kullanılabilir", "Available")}</th><th class="r">${L("Kilitli", "Locked")}</th></tr></thead><tbody>
          ${rows.map((l) => `<tr><td>${fmtDate(l.created_at)}</td><td>${esc(REASONS[l.reason] ?? l.reason)}</td><td>${esc(assetName(l.asset))}</td>
            <td class="r num ${+l.d_available > 0 ? "up" : +l.d_available < 0 ? "down" : "muted"}">${+l.d_available > 0 ? "+" : ""}${fmt(l.d_available)}</td>
            <td class="r num muted">${+l.d_locked ? (+l.d_locked > 0 ? "+" : "") + fmt(l.d_locked) : ""}</td></tr>`).join("")}</tbody></table></div>`
        : `<div class="empty">${L("Henüz hesap hareketi yok.", "No account activity yet.")}</div>`;
      return;
    }
    const rows = st.data[st.tab];
    if (!rows.length) {
      box.innerHTML = `<div class="empty">${st.tab === "deposits" ? L("Henüz yatırma işleminiz yok.", "You have no deposits yet.") : L("Henüz çekim talebiniz yok.", "You have no withdrawals yet.")}</div>`;
      return;
    }
    box.innerHTML = `<div class="table-wrap"><table><thead><tr><th>${L("Tarih", "Date")}</th><th>${L("Varlık", "Asset")}</th><th class="r">${L("Miktar", "Amount")}</th><th>${st.tab === "deposits" ? L("İşlem hash'i", "Tx hash") : L("Adres", "Address")}</th><th>${L("Durum", "Status")}</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td>${fmtDate(r.created_at)}</td><td>${esc(assetName(r.asset))}</td><td class="r num">${fmtAmt(r.amount)}</td>
        <td><span class="mono-cut" title="${esc(r.tx_hash ?? r.address)}">${esc(st.tab === "deposits" ? r.tx_hash : r.address)}</span></td>
        <td>${statusTag(r.status)}${r.note ? ` <span class="note">${esc(I18N.tx(r.note))}</span>` : ""}</td></tr>`).join("")}</tbody></table></div>`;
  }

  async function load() {
    const [data] = await Promise.all([api("GET", "/api/wallet"), refreshBalances()]);
    if (!live()) return;
    st.data = data;
    renderBalances();
    renderForms();
    await renderHistory();
  }

  if (S.config.demoMode) {
    $("#faucetBox").innerHTML = `<button class="btn ghost" id="faucet">${L("Test USDT al (demo)", "Get test USDT (demo)")}</button>`;
    $("#faucet").onclick = () => busy($("#faucet"), async () => {
      const r = await api("POST", "/api/wallet/faucet");
      toast(`${fmtAmt(r.amount)} ${L("test USDT hesabınıza eklendi.", "test USDT added to your account.")}`);
      await load();
    });
  }
  $$("[data-tab]", app).forEach((b) => (b.onclick = () => {
    st.tab = b.dataset.tab;
    $$("[data-tab]", app).forEach((x) => x.setAttribute("aria-selected", String(x === b)));
    renderHistory();
  }));
  await load();
}

// ---------------------------------------------------------------- Yönetim

async function viewAdmin(app) {
  if (S.me.role !== "admin") return (app.innerHTML = `<div class="empty">${L("Bu sayfa için yetkiniz yok.", "You don't have access to this page.")}</div>`);
  const TABS = [
    ["todo", L("Bekleyenler", "To do")],
    ["users", L("Üyeler ve stake", "Members and stakes")],
    ["money", L("Para", "Money")],
    ["settings", L("Ayarlar", "Settings")],
  ];
  let tab = TABS.some(([k]) => k === S.adminTab) ? S.adminTab : "todo";
  const D = { ov: null, req: null, plans: null, users: null, auto: null, open: new Set(), q: "" };

  app.innerHTML = `
    <div class="page-head"><div><h1>${L("Yönetim", "Admin")}</h1></div><div id="auditTag"></div></div>
    <div class="panel adm">
      <div class="tabs adm-tabs" role="tablist">${TABS.map(([k, t]) => `<button role="tab" data-tab="${k}" aria-selected="${k === tab}">${t}<span class="adm-count" data-count="${k}"></span></button>`).join("")}</div>
      <div id="admBody"><div class="empty">${L("Yükleniyor…", "Loading…")}</div></div>
    </div>`;
  $$("[data-tab]", app).forEach((b) => (b.onclick = () => {
    tab = S.adminTab = b.dataset.tab;
    $$("[data-tab]", app).forEach((x) => x.setAttribute("aria-selected", x === b));
    render();
  }));

  const live = viewGuard();
  const body = () => $("#admBody");
  const T = sym();
  const short = (a) => (a && a.length > 12 ? `${a.slice(0, 5)}…${a.slice(-5)}` : a ?? "");
  const addr = (a) => (S.config.chain ? `<a href="${explorerUrl("address", a)}" target="_blank" rel="noopener" title="${esc(a)}">${esc(short(a))}</a>` : `<span title="${esc(a)}">${esc(short(a))}</span>`);
  const daysTxt = (d) => (d > 3650 ? L("10 yıldan fazla", "Over 10 years") : L(`${fmt(d, 0)} gün`, `${fmt(d, 0)} days`));
  const big = (label, value, sub = "", cls = "") => `<div class="adm-big ${cls}"><span>${label}</span><b class="num">${value}</b>${sub ? `<small>${sub}</small>` : ""}</div>`;

  async function load() {
    const [ov, req, plans, users] = await Promise.all([
      api("GET", "/api/admin/overview"), api("GET", "/api/admin/requests"), api("GET", "/api/admin/plans"), api("GET", "/api/admin/users"),
    ]);
    D.auto = await api("GET", "/api/admin/deposit-status").catch(() => null);
    if (!live()) return false;
    Object.assign(D, { ov, req, plans, users });
    const ok = Object.values(ov.audit).every((a) => a.ok);
    $("#auditTag").innerHTML = ok ? `<span class="tag ok">${L("Defter tutarlı", "Ledger balanced")}</span>` : `<span class="tag bad">${L("Defter tutarsız, kontrol edin", "Ledger mismatch, check it")}</span>`;
    const todo = ov.pendingDeposits + ov.pendingWithdrawals;
    $('[data-count="todo"]').textContent = todo ? String(todo) : "";
    return true;
  }

  // Formda yazılmış bir şey varsa otomatik yenileme ekranı yeniden çizmez
  const typing = () => $$("#admBody input").some((i) => i.value.trim() !== "" && i.dataset.keep !== "1") || app.contains(document.activeElement) && document.activeElement.matches("input");

  function render() {
    if (!D.ov) return;
    ({ todo: renderTodo, users: renderUsers, money: renderMoney, settings: renderSettings })[tab]();
  }

  // ---------------------------------------------------------------- Bekleyenler
  function renderTodo() {
    const deps = D.req.deposits.filter((d) => d.status === "pending");
    const wds = D.req.withdrawals.filter((w) => w.status === "pending");
    const done = [...D.req.deposits.map((d) => ({ ...d, kind: "dep" })), ...D.req.withdrawals.map((w) => ({ ...w, kind: "wd" }))]
      .filter((r) => r.status !== "pending").sort((a, b) => b.created_at - a.created_at).slice(0, 20);
    const statusTxt = (s) => ({ approved: [L("Onaylandı", "Approved"), "ok"], sent: [L("Gönderildi", "Sent"), "ok"], rejected: [L("Reddedildi", "Rejected"), "bad"] })[s];

    body().innerHTML = `
      ${!deps.length && !wds.length ? `<div class="empty"><b>${L("Bekleyen işlem yok.", "Nothing waiting.")}</b>${L("Yeni yatırma ve çekim talepleri burada görünür.", "New deposit and withdrawal requests show up here.")}</div>` : ""}
      ${wds.length ? `<section class="adm-sec"><h2>${L("Çekim talepleri", "Withdrawals")} <span class="tag warn">${wds.length}</span></h2>
        <p class="note">${L("Tutarı kullanıcının adresine kendi cüzdanınızdan gönderin, işlem kodunu yapıştırıp “Gönderildi”ye basın. Reddederseniz tutar kullanıcının bakiyesine geri döner.", "Send the amount from your wallet to the user's address, paste the transaction ID and press “Sent”. Rejecting returns the amount to the user's balance.")}</p>
        ${wds.map((w) => `<div class="adm-item">
          <div class="adm-what"><b class="num">${fmtAmt(w.amount)} ${esc(assetName(w.asset))}</b><span>${esc(w.email)} · ${fmtDate(w.created_at)}</span></div>
          <div class="adm-addr"><span>${L("Gönderilecek adres", "Send to")}</span><code>${esc(w.address)}</code><button class="btn ghost sm" data-copy="${esc(w.address)}">${L("Kopyala", "Copy")}</button></div>
          <div class="adm-act"><input class="cell" data-txh="${w.id}" placeholder="${L("İşlem kodu", "Transaction ID")}" aria-label="${L("İşlem kodu", "Transaction ID")}">
            <button class="btn buy sm" data-wd="${w.id}" data-ok="1">${L("Gönderildi", "Sent")}</button><button class="btn ghost sm" data-wd="${w.id}" data-ok="0">${L("Reddet", "Reject")}</button></div>
        </div>`).join("")}</section>` : ""}
      ${deps.length ? `<section class="adm-sec"><h2>${L("Yatırma talepleri", "Deposits")} <span class="tag warn">${deps.length}</span></h2>
        <p class="note">${L("Onaylamadan önce işlem kodunu blokzincir gezgininde açın: para sizin adresinize gelmiş ve miktar aynı olmalı.", "Before approving, open the transaction ID in a block explorer: the money must have reached your address and the amount must match.")}</p>
        ${deps.map((d) => `<div class="adm-item">
          <div class="adm-what"><b class="num">${fmtAmt(d.amount)} ${esc(assetName(d.asset))}</b><span>${esc(d.email)} · ${fmtDate(d.created_at)}</span></div>
          <div class="adm-addr"><span>${L("İşlem kodu", "Transaction ID")}</span><code>${esc(d.tx_hash)}</code><button class="btn ghost sm" data-copy="${esc(d.tx_hash)}">${L("Kopyala", "Copy")}</button></div>
          <div class="adm-act"><button class="btn buy sm" data-dep="${d.id}" data-ok="1">${L("Onayla", "Approve")}</button><button class="btn ghost sm" data-dep="${d.id}" data-ok="0">${L("Reddet", "Reject")}</button></div>
        </div>`).join("")}</section>` : ""}
      ${D.auto?.enabled ? `<p class="note pad">${L("Solana'dan gelen USDT yatırmaları burada beklemez; birkaç saniye içinde bakiyeye kendiliğinden geçer.", "USDT deposits on Solana don't wait here; they're credited automatically within seconds.")}</p>` : ""}
      ${done.length ? `<details class="adm-more"><summary>${L("Son işlenenler", "Recently handled")}</summary><div class="table-wrap"><table><tbody>
        ${done.map((r) => { const [t, c] = statusTxt(r.status); return `<tr><td>${fmtDate(r.created_at)}</td><td>${r.kind === "dep" ? L("Yatırma", "Deposit") : L("Çekim", "Withdrawal")}</td><td>${esc(r.email)}</td>
          <td class="r num">${fmtAmt(r.amount)} ${esc(assetName(r.asset))}</td><td><span class="tag ${c}">${t}</span>${r.note ? ` <span class="note">${esc(I18N.tx(r.note))}</span>` : ""}</td></tr>`; }).join("")}
        </tbody></table></div></details>` : ""}`;

    $$("[data-copy]", body()).forEach((b) => (b.onclick = async () => { await navigator.clipboard?.writeText(b.dataset.copy).catch(() => {}); toast(L("Kopyalandı.", "Copied.")); }));
    $$("[data-dep]", body()).forEach((b) => (b.onclick = () => busy(b, async () => {
      await api("POST", `/api/admin/deposits/${b.dataset.dep}`, { approve: b.dataset.ok === "1" });
      toast(b.dataset.ok === "1" ? L("Yatırma onaylandı, bakiye eklendi.", "Deposit approved, balance credited.") : L("Yatırma reddedildi.", "Deposit rejected."));
      if (await load()) render();
    })));
    $$("[data-wd]", body()).forEach((b) => (b.onclick = () => busy(b, async () => {
      const approve = b.dataset.ok === "1";
      await api("POST", `/api/admin/withdrawals/${b.dataset.wd}`, { approve, txHash: $(`[data-txh="${b.dataset.wd}"]`).value.trim() });
      toast(approve ? L("Çekim gönderildi olarak işaretlendi.", "Withdrawal marked as sent.") : L("Çekim reddedildi, tutar kullanıcıya iade edildi.", "Withdrawal rejected; the amount was refunded."));
      if (await load()) render();
    })));
  }

  // ---------------------------------------------------------------- Üyeler ve stake
  function renderUsers() {
    const st = D.ov.staking;
    const members = D.users.filter((u) => u.role !== "admin");
    const q = D.q.toLocaleLowerCase(I18N.locale);
    const list = members
      .filter((u) => !q || `${u.name} ${u.email}`.toLocaleLowerCase(I18N.locale).includes(q))
      .sort((a, b) => +(b.staking?.staked ?? 0) - +(a.staking?.staked ?? 0) || b.id - a.id);
    const stakers = members.filter((u) => u.staking).length;
    const days = st.poolDays;
    const total = (b) => +b.available + +b.locked;

    body().innerHTML = `
      <div class="adm-bigs">
        ${big(L("Toplam stake", "Total staked"), `${fmtAmt(st.staked)} <small>${esc(T)}</small>`, L(`${stakers} üye stake ediyor`, `${stakers} members staking`))}
        ${big(L("Her gün ödenen ödül", "Paid out per day"), `${fmtAmt(st.dailyReward)} <small>${esc(T)}</small>`, L("Bugünkü stake'lerle", "With today's stakes"))}
        ${big(L("Ödül deposu", "Reward reserve"), days === null ? `${fmtAmt(st.pool)} <small>${esc(T)}</small>` : daysTxt(days),
          days === null ? L("Stake yok", "No stakes") : L(`${fmtAmt(st.pool)} ${esc(T)} kaldı`, `${fmtAmt(st.pool)} ${esc(T)} left`), days !== null && days < 30 ? "warn" : "")}
      </div>
      <div class="adm-tools"><label class="field"><div class="input"><input id="admQ" data-keep="1" placeholder="${L("Ad veya e-posta ara", "Search name or email")}" value="${esc(D.q)}" aria-label="${L("Üye ara", "Search members")}"></div></label>
        <span class="note">${L(`${members.length} üye`, `${members.length} members`)}</span></div>
      ${list.length ? `<div class="table-wrap"><table class="adm-users"><thead><tr>
          <th>${L("Üye", "Member")}</th><th class="r">${L("Stake", "Staked")}</th><th class="r">${L("Günlük ödül", "Daily reward")}</th><th class="r">${L("Birikmiş ödül", "Unclaimed")}</th><th class="r">${L("Çektiği ödül", "Claimed")}</th><th class="r">USDT</th><th class="r">${esc(T)}</th></tr></thead><tbody>
        ${list.map((u) => { const s = u.staking; const open = D.open.has(u.id); return `
          <tr class="adm-user${s ? " has" : ""}" ${s ? `data-user="${u.id}" tabindex="0" aria-expanded="${open}"` : ""}>
            <td><b>${esc(I18N.tx(u.name))}</b><small>${esc(u.email)}</small></td>
            <td class="r num">${s ? `${fmtAmt(s.staked)}` : `<span class="dim">—</span>`}</td>
            <td class="r num up">${s ? `+${fmtAmt(s.dailyReward)}` : ""}</td>
            <td class="r num">${s ? fmtAmt(s.pendingReward) : ""}</td>
            <td class="r num">${s ? fmtAmt(s.claimed) : ""}</td>
            <td class="r num">${fmtAmt(total(u.balances.USDT))}</td>
            <td class="r num">${fmtAmt(total(u.balances.TOKEN))}</td></tr>
          ${open ? `<tr class="adm-detail"><td colspan="7" data-stakes="${u.id}"><span class="note">${L("Yükleniyor…", "Loading…")}</span></td></tr>` : ""}`; }).join("")}
        </tbody></table></div>
        <p class="note pad">${L(`Stake ve ödüller ${esc(T)} cinsindendir. Stake eden bir üyenin satırına tıklayınca stake'leri tek tek açılır.`, `Stakes and rewards are in ${esc(T)}. Click a staking member's row to see each stake.`)}</p>`
      : `<div class="empty">${members.length ? L("Aramaya uyan üye yok.", "No members match.") : L("Henüz üye yok.", "No members yet.")}</div>`}`;

    const q$ = $("#admQ");
    q$.oninput = () => { D.q = q$.value; const pos = q$.selectionStart; renderUsers(); const n = $("#admQ"); n.focus(); n.setSelectionRange(pos, pos); };
    $$("[data-user]", body()).forEach((r) => {
      const toggle = () => { const id = +r.dataset.user; D.open.has(id) ? D.open.delete(id) : D.open.add(id); renderUsers(); };
      r.onclick = toggle;
      r.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } };
    });
    for (const id of D.open) loadStakes(id);
  }

  async function loadStakes(id) {
    const rows = await api("GET", `/api/admin/users/${id}/stakes`).catch(() => null);
    const cell = $(`[data-stakes="${id}"]`);
    if (!cell || !live()) return;
    if (!rows) return (cell.innerHTML = `<span class="note">${L("Stake'ler yüklenemedi.", "Couldn't load stakes.")}</span>`);
    const now = Date.now() / 1000;
    cell.innerHTML = `<table class="adm-stakes"><thead><tr><th>${L("Plan", "Plan")}</th><th>${L("Başlangıç", "Started")}</th><th>${L("Vade", "Unlocks")}</th><th class="r">${L("Miktar", "Amount")}</th><th class="r">${L("Günlük", "Daily")}</th><th class="r">${L("Birikmiş", "Unclaimed")}</th><th class="r">${L("Çekilen", "Claimed")}</th></tr></thead><tbody>
      ${rows.map((s) => `<tr class="${s.status === "active" ? "" : "dim"}"><td>${esc(s.plan)} <span class="note">${pct(s.dailyPct, 2)}/${L("gün", "day")}</span></td><td>${fmtDay(s.startedAt)}</td>
        <td>${s.status !== "active" ? L("Bitti", "Ended") : s.unlockAt <= now ? `<span class="tag ok">${L("Vade doldu", "Matured")}</span>` : fmtDay(s.unlockAt)}</td>
        <td class="r num">${fmtAmt(s.amount)}</td><td class="r num up">${s.status === "active" ? `+${fmtAmt(s.dailyReward)}` : ""}</td><td class="r num">${s.status === "active" ? fmtAmt(s.pendingReward) : ""}</td><td class="r num">${fmtAmt(s.claimed)}</td></tr>`).join("")}
      </tbody></table>`;
  }

  // ---------------------------------------------------------------- Para
  function renderMoney() {
    const m = D.ov.money, a = D.ov.accounts, n = (v) => +v;
    const owed = n(m.userHoldings.USDT);
    const held = n(m.depositsApproved.USDT) - n(m.withdrawalsSent.USDT);
    const auto = D.auto?.enabled ? D.auto : null;
    const have = auto ? n(auto.treasuryUsdt) : null;
    const short = have !== null && have + 1e-9 < owed;
    const row = (label, key) => `<tr><td>${label}</td><td class="r num">${fmtAmt(m[key].USDT)}</td><td class="r num">${fmtAmt(m[key].TOKEN)}</td></tr>`;

    body().innerHTML = `
      <div class="adm-bigs">
        ${big(L("Üyelere borcunuz", "Owed to members"), `${fmtAmt(owed)} <small>USDT</small>`, L("Üyelerin sitedeki USDT bakiyelerinin toplamı", "Total of members' USDT balances on the site"))}
        ${have !== null
          ? big(L("Ana cüzdanınızda", "In your treasury"), `${fmtAmt(have)} <small>USDT</small>`, short ? L(`Borcunuzdan ${fmtAmt(owed - have)} USDT eksik`, `${fmtAmt(owed - have)} USDT short of what you owe`) : L("Borcunuzu karşılıyor", "Covers what you owe"), short ? "bad" : "good")
          : big(L("Cüzdanınızda olmalı", "Should be in your wallet"), `${fmtAmt(held)} <small>USDT</small>`, L("Onaylanan yatırmalar eksi gönderilen çekimler", "Approved deposits minus sent withdrawals"))}
        ${big(L("Ücret geliri", "Fee income"), `${fmtAmt(a.fees.USDT.available)} <small>USDT</small>`, L(`ve ${fmtAmt(a.fees.TOKEN.available)} ${esc(T)} · sitedeki alım-satım ve çekim ücretleri`, `and ${fmtAmt(a.fees.TOKEN.available)} ${esc(T)} · trading and withdrawal fees on the site`), "good")}
      </div>
      ${auto ? `<div class="adm-line"><span>${L("Otomatik yatırma", "Automatic deposits")}</span>
          ${auto.lastError ? `<span class="tag bad">${L("Hata", "Error")}</span>` : `<span class="tag ok">${L("Çalışıyor", "Running")}</span>`}
          <span class="note">${L(`Ücret cüzdanı ${fmt(auto.feePayerSol, 4)} SOL`, `Fee wallet ${fmt(auto.feePayerSol, 4)} SOL`)}${auto.feePayerSol < 0.01 ? ` · <b class="down">${L("SOL gönderin", "send SOL")}</b> ${addr(auto.feePayer)}` : ""}</span></div>
        ${auto.lastError ? `<p class="note warn pad">${L("Son hata:", "Last error:")} ${esc(auto.lastError)}</p>` : ""}` : ""}
      ${S.config.chain ? `<div class="adm-line" id="admChain"><span>${L("Solana programı", "Solana program")}</span><span class="note">${L("Yükleniyor…", "Loading…")}</span></div>` : ""}
      <details class="adm-more"><summary>${L("Ayrıntılı döküm", "Full breakdown")}</summary>
        <div class="table-wrap"><table><thead><tr><th></th><th class="r">USDT</th><th class="r">${esc(T)}</th></tr></thead><tbody>
          ${row(L("Onaylanan yatırmalar (giren)", "Approved deposits (in)"), "depositsApproved")}
          ${row(L("Gönderilen çekimler (çıkan)", "Sent withdrawals (out)"), "withdrawalsSent")}
          ${row(L("Üyelerin sitedeki bakiyesi", "Members' balances on the site"), "userHoldings")}
          ${row(L("Bekleyen yatırmalar", "Pending deposits"), "depositsPending")}
          ${row(L("Bekleyen çekimler", "Pending withdrawals"), "withdrawalsPending")}
          <tr><td>${L("Ödül deposu", "Reward reserve")}</td><td class="r num">${fmtAmt(a.rewardPool.USDT.available)}</td><td class="r num">${fmtAmt(a.rewardPool.TOKEN.available)}</td></tr>
          <tr><td>${L("Stake emaneti (üyelerin stake ettiği)", "Staking custody (members' stakes)")}</td><td class="r num">${fmtAmt(a.stakingCustody.USDT.available)}</td><td class="r num">${fmtAmt(a.stakingCustody.TOKEN.available)}</td></tr>
        </tbody></table></div>
        ${auto ? `<div class="rows pad"><div><span>${L("Ana cüzdan", "Treasury")}</span>${addr(auto.treasury)}</div><div><span>${L("Ücret cüzdanı", "Fee wallet")}</span>${addr(auto.feePayer)}</div>
          <div><span>${L("Otomatik aktarımlar", "Automatic transfers")}</span><span>${L(`${auto.confirmed} tamam, ${auto.pending} onay bekliyor`, `${auto.confirmed} done, ${auto.pending} confirming`)}</span></div></div>` : ""}
      </details>`;
    if (S.config.chain) loadChain();
  }

  async function loadChain() {
    try {
      const M = await loadChainLib();
      const client = (S.chainClient ??= M.createClient(S.config.chain));
      const s = await client.state();
      const fees = await client.tokenBalance(s.feeRecipient);
      const el = $("#admChain");
      if (!el || !live()) return;
      const U = (u) => M.fromUnits(u);
      el.innerHTML = `<span>${L("Solana programı", "Solana program")}</span>${s.paused ? `<span class="tag bad">${L("Alım durduruldu", "Buying paused")}</span>` : `<span class="tag ok">${L("Alım açık", "Buying open")}</span>`}
        <span class="note">${L(`Kasada ${fmtAmt(U(s.reserve))} USDT · fiyat ${fmtPrice(s.price)} · ücret hesabınızda ${fmtAmt(U(fees))} USDT`, `${fmtAmt(U(s.reserve))} USDT in the vault · price ${fmtPrice(s.price)} · ${fmtAmt(U(fees))} USDT in your fee account`)}</span>`;
      el.title = L("Kasadaki USDT yalnızca satış yapan kullanıcılara ödenir; siz dahil kimse çekemez.", "Vault USDT is only paid to users who sell; nobody, you included, can withdraw it.");
    } catch (e) {
      const el = $("#admChain");
      if (el && live()) el.innerHTML = `<span>${L("Solana programı", "Solana program")}</span><span class="note">${L("Ağa ulaşılamadı:", "Can't reach the network:")} ${esc(e.message)}</span>`;
    }
  }

  // ---------------------------------------------------------------- Ayarlar
  function renderSettings() {
    const st = D.ov.staking;
    const mine = S.balances?.TOKEN.available ?? 0;
    body().innerHTML = `
      <section class="adm-sec"><h2>${L("Ödül deposu", "Reward reserve")}</h2>
        <p class="note">${L(`Üyelerin stake ödülleri bu depodaki ${esc(T)}'den ödenir. Depo biterse üyeler ödül çekemez. Kendi ${esc(T)} bakiyenizden depoya ekleyebilir, fazlasını geri alabilirsiniz. Üyelerin stake ettiği ${esc(T)} ayrı tutulur; ona dokunulmaz.`,
          `Members' staking rewards are paid from the ${esc(T)} in this reserve. If it runs out, members can't claim rewards. You can top it up from your own ${esc(T)} balance or take the excess back. Members' staked ${esc(T)} is kept separately and never touched.`)}</p>
        <div class="rows adm-rows">
          <div><span>${L("Depoda", "In reserve")}</span><span class="num">${fmtAmt(st.pool)} ${esc(T)}</span></div>
          <div><span>${L("Her gün ödenen", "Paid out per day")}</span><span class="num">${fmtAmt(st.dailyReward)} ${esc(T)}</span></div>
          <div><span>${L("Yeter", "Lasts")}</span><span class="num ${st.poolDays !== null && st.poolDays < 30 ? "down" : ""}">${st.poolDays === null ? L("stake yok", "no stakes") : daysTxt(st.poolDays)}</span></div>
          <div><span>${L("Sizin bakiyeniz", "Your balance")}</span><span class="num">${fmtAmt(mine)} ${esc(T)}</span></div>
        </div>
        <div class="inline-form"><label class="field"><span>${L("Miktar", "Amount")} (${esc(T)})</span><div class="input"><input id="poolAmt" inputmode="decimal"></div></label>
          <button class="btn" id="poolFund">${L("Depoya ekle", "Add to reserve")}</button><button class="btn ghost" id="poolTake">${L("Depodan geri al", "Take back")}</button></div>
      </section>
      <section class="adm-sec"><h2>${L("Stake planları", "Staking plans")}</h2>
        <p class="note">${L("Değişiklikler yalnızca yeni stake'lere uygulanır; başlamış stake'ler başladığı koşullarla devam eder.", "Changes apply to new stakes only; running stakes keep the terms they started with.")}</p>
        <div class="table-wrap"><table><thead><tr><th>${L("Ad", "Name")}</th><th>${L("Günlük %", "Daily %")}</th><th>${L("Kilit (gün)", "Lock (days)")}</th><th>${L("Cayma bedeli %", "Early-exit fee %")}</th><th>${L("En az", "Minimum")}</th><th></th></tr></thead><tbody>
          ${D.plans.map((p) => `<tr data-plan-row="${p.id}"><td><input class="cell" name="name" data-keep="1" value="${esc(p.name)}"></td>
            <td><input class="cell" name="dailyPct" data-keep="1" value="${p.dailyPct}" inputmode="decimal"></td><td><input class="cell" name="lockDays" data-keep="1" value="${p.lockDays}" inputmode="numeric"></td>
            <td><input class="cell" name="earlyPenaltyPct" data-keep="1" value="${p.earlyPenaltyPct}" inputmode="decimal"></td><td><input class="cell" name="minAmount" data-keep="1" value="${esc(p.minAmount)}" inputmode="decimal"></td>
            <td class="r"><div class="actions">${p.active ? "" : `<span class="tag">${L("Kapalı", "Closed")}</span>`}<button class="btn ghost sm" data-save="${p.id}">${L("Kaydet", "Save")}</button><button class="btn ghost sm" data-toggle="${p.id}" data-active="${p.active ? 1 : 0}">${p.active ? L("Kapat", "Close") : L("Aç", "Open")}</button></div></td></tr>`).join("")}
          </tbody></table></div>
        <details class="adm-more"><summary>${L("Yeni plan ekle", "Add a plan")}</summary>
          <div class="table-wrap"><table><tbody><tr data-plan-row="new"><td><input class="cell" name="name" placeholder="${L("Plan adı", "Plan name")}"></td><td><input class="cell" name="dailyPct" placeholder="${L("Günlük %", "Daily %")}" inputmode="decimal"></td>
            <td><input class="cell" name="lockDays" placeholder="${L("Kilit (gün)", "Lock (days)")}" inputmode="numeric"></td><td><input class="cell" name="earlyPenaltyPct" placeholder="${L("Cayma %", "Exit fee %")}" inputmode="decimal"></td>
            <td><input class="cell" name="minAmount" placeholder="${L("En az", "Minimum")}" inputmode="decimal"></td><td class="r"><button class="btn sm" data-save="new">${L("Plan ekle", "Add plan")}</button></td></tr></tbody></table></div>
        </details>
      </section>`;

    const pool = (path, msg) => async () => {
      await api("POST", path, { amount: toApi($("#poolAmt").value) });
      toast(msg);
      await refreshBalances();
      if (await load()) renderSettings();
    };
    $("#poolFund").onclick = () => busy($("#poolFund"), pool("/api/admin/rewards/fund", L("Ödül deposuna eklendi.", "Added to the reward reserve.")));
    $("#poolTake").onclick = () => busy($("#poolTake"), pool("/api/admin/rewards/withdraw", L("Ödül deposundan geri alındı.", "Taken back from the reward reserve.")));
    const rowData = (row) => Object.fromEntries($$("input", row).map((i) => [i.name, i.value.trim().replace(",", ".")]));
    $$("[data-save]", body()).forEach((b) => (b.onclick = () => busy(b, async () => {
      const id = b.dataset.save;
      const data = rowData($(`[data-plan-row="${id}"]`));
      if (id === "new") await api("POST", "/api/admin/plans", data);
      else await api("PATCH", `/api/admin/plans/${id}`, data);
      toast(id === "new" ? L("Plan eklendi.", "Plan added.") : L("Plan kaydedildi.", "Plan saved."));
      if (await load()) renderSettings();
    })));
    $$("[data-toggle]", body()).forEach((b) => (b.onclick = () => busy(b, async () => {
      await api("PATCH", `/api/admin/plans/${b.dataset.toggle}`, { active: b.dataset.active !== "1" });
      if (await load()) renderSettings();
    })));
  }

  if (await load()) render();
  // Ayarlar sekmesi yazarken bozulmasın diye kendiliğinden yenilenmez
  every(15000, async () => {
    if (!(await load().catch(() => false))) return;
    if (tab !== "settings" && !typing()) render();
  });
}

// ---------------------------------------------------------------- Yönlendirme

// ---------------------------------------------------------------- Zincir (Solana programı, cüzdanla)

let chainLib = null;
function loadChainLib() {
  chainLib ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "/chain.js";
    s.onload = () => resolve(window.MstChain);
    s.onerror = () => { chainLib = null; reject(new Error(L("Zincir kütüphanesi yüklenemedi. Sayfayı yenileyin.", "Couldn't load the chain library. Reload the page."))); };
    document.head.append(s);
  });
  return chainLib;
}

function explorerUrl(kind, id) {
  const ch = S.config.chain;
  const q = ch.cluster === "mainnet-beta" ? "" : ch.cluster === "localnet" ? `?cluster=custom&customUrl=${encodeURIComponent(ch.rpcUrl)}` : `?cluster=${encodeURIComponent(ch.cluster)}`;
  return `https://explorer.solana.com/${kind}/${id}${q}`;
}

async function viewChain(app) {
  const live = viewGuard();
  const st = { side: "buy", slip: 100, plan: 0, state: null, user: null, fetchedAt: 0, lastSig: null };
  const short = (a) => `${a.slice(0, 4)}…${a.slice(-4)}`;
  app.innerHTML = `
    <div class="page-head"><div><h1>${L("Zincir", "On-chain")}</h1>
      <p>${L(`Solana cüzdanınızla doğrudan MST programıyla işlem yapın. ${esc(sym())} alımda program tarafından basılır, satımda yakılır; kimse elle token basamaz. Tek istisna aşağıda gösterilen kilitli kurucu payıdır.`, `Trade directly with the MST program from your Solana wallet. The program mints ${esc(sym())} when you buy and burns it when you sell; nobody can mint tokens by hand. The only exception is the locked founder allocation shown below.`)}</p></div>
      <div id="cWallet"></div></div>
    <div class="panel stake-sum" id="cSum"><div><span>${L("Yükleniyor…", "Loading\u2026")}</span></div></div>
    <div class="chain-grid">
      <div class="stack">
        <div class="panel" id="cTrade"></div>
        <div class="panel"><div class="panel-h"><h2>${L("Yeni stake", "New stake")}</h2></div><div class="panel-b" id="cStake"></div></div>
      </div>
      <div class="stack">
        <div class="panel"><div class="panel-h"><h2>${L("Cüzdanım", "My wallet")}</h2><span class="note" id="cAddr"></span></div><div class="panel-b" id="cBal"></div></div>
        <div class="panel"><div class="panel-h"><h2>${L("Stake'lerim", "My stakes")}</h2><span class="note" id="cCount"></span></div><div id="cPos"></div></div>
        <div class="panel" id="cFounder" hidden></div>
        <p class="note" id="cInfo"></p>
      </div>
    </div>`;

  let M;
  try {
    M = await loadChainLib();
  } catch (e) {
    $("#cSum").innerHTML = `<div class="empty">${esc(e.message)}</div>`;
    return;
  }
  const client = (S.chainClient ??= M.createClient(S.config.chain));
  const U = (u) => M.fromUnits(u);
  const wallet = () => (S.wallet?.publicKey ? S.wallet : null);
  const nowSec = () => Math.floor((Date.now() - st.fetchedAt) / 1000 + st.chainNow);

  function renderWallet() {
    const w = wallet();
    $("#cWallet").innerHTML = w
      ? `<button class="btn ghost" id="cDisc">${L("Bağlantıyı kes", "Disconnect")}</button>`
      : `<button class="btn" id="cConn">${L("Cüzdan bağla", "Connect wallet")}</button>`;
    if (w) $("#cDisc").onclick = async () => { await S.wallet.disconnect?.().catch(() => {}); S.wallet = null; await reload(); };
    else $("#cConn").onclick = () => busy($("#cConn"), connect);
  }

  async function connect() {
    const w = M.findWallet();
    if (!w) {
      toast(L("Solana cüzdanı bulunamadı. Phantom ya da Solflare eklentisini kurup sayfayı yenileyin.", "No Solana wallet found. Install Phantom or Solflare and reload the page."), true);
      return;
    }
    try {
      await w.connect();
    } catch {
      toast(L("Cüzdan bağlantısı onaylanmadı.", "The wallet connection wasn't approved."), true);
      return;
    }
    S.wallet = w;
    w.on?.("accountChanged", () => router());
    await reload();
  }

  function renderSum() {
    const s = st.state;
    $("#cSum").innerHTML = `
      <div><span>${L(`${esc(sym())} fiyatı`, `${esc(sym())} price`)}</span><b>${fmtPrice(s.price)}</b></div>
      <div><span>${L("Toplam arz", "Total supply")}</span><b>${fmt(U(s.supply), 2, 2)}</b></div>
      <div><span>${L("Kasadaki USDT", "USDT in vault")}</span><b>${fmt(U(s.reserve), 2, 2)}</b></div>
      <div><span>${L("Stake edilen", "Staked")}</span><b>${fmt(U(s.totalStaked), 2, 2)}</b></div>`;
    $("#cInfo").innerHTML = `Program: <a href="${explorerUrl("address", s.programId)}" target="_blank" rel="noopener">${short(s.programId)}</a>,
      token: <a href="${explorerUrl("address", s.mint)}" target="_blank" rel="noopener">${short(s.mint)}</a>.
      ${L(`İşlem ücreti ${pct(s.feeBps / 100, 2)}, kasaya değil ücret hesabına gider.`, `The ${pct(s.feeBps / 100, 2)} trading fee goes to the fee account, not the vault.`)}${s.paused ? L(" <b class=\"down\">Alım ve yeni stake şu an durduruldu; satış ve stake bitirme açık.</b>", " <b class=\"down\">Buying and new stakes are paused; selling and ending stakes still work.</b>") : ""}
      ${s.adminRenounced ? L(" Yönetici yetkisi kalıcı olarak bırakıldı; ayarlar artık değiştirilemez.", " Admin rights were renounced for good; settings can no longer change.") : ""}`;
  }

  function renderBal() {
    const w = wallet();
    if (!w) {
      $("#cAddr").textContent = "";
      $("#cBal").innerHTML = `<p class="note">${L("İşlem yapmak için Solana cüzdanınızı bağlayın. İşlem ücreti için cüzdanda biraz SOL bulunmalı.", "Connect your Solana wallet to trade. Keep a little SOL in it for network fees.")}</p>`;
      return;
    }
    const a = w.publicKey.toBase58();
    $("#cAddr").innerHTML = `<a href="${explorerUrl("address", a)}" target="_blank" rel="noopener">${short(a)}</a>`;
    const u = st.user;
    $("#cBal").innerHTML = `<div class="rows">
      <div><span>USDT</span><span class="num">${fmtAmt(U(u.usdt))}</span></div>
      <div><span>${esc(sym())}</span><span class="num">${fmtAmt(U(u.mst))}</span></div>
      <div><span>${L("SOL (işlem ücreti)", "SOL (network fee)")}</span><span class="num ${u.sol < 0.005 ? "down" : ""}">${fmt(u.sol, 4)}</span></div></div>
      ${u.sol < 0.005 ? `<p class="note warn">${L("Cüzdanda işlem ücreti için yeterli SOL yok.", "Not enough SOL in the wallet for network fees.")}</p>` : ""}
      ${st.lastSig ? `<p class="note">${L("Son işlem:", "Last transaction:")} <a href="${explorerUrl("tx", st.lastSig)}" target="_blank" rel="noopener">${short(st.lastSig)}</a></p>` : ""}`;
  }

  function renderTrade() {
    const s = st.state, w = wallet(), buy = st.side === "buy";
    const avail = w ? (buy ? st.user.usdt : st.user.mst) : 0n;
    $("#cTrade").innerHTML = `
      <div class="tabs" role="tablist">
        <button role="tab" data-cside="buy" aria-selected="${buy}">${L(L("Al", "Buy"), "Buy")}</button>
        <button role="tab" data-cside="sell" aria-selected="${!buy}">${L(L("Sat", "Sell"), "Sell")}</button></div>
      <div class="panel-b">
        <label class="field"><span>${buy ? L("Ödeyeceğiniz", "You pay") : L("Satacağınız", "You sell")}</span><div class="input">
          <input id="cAmt" inputmode="decimal" autocomplete="off" placeholder="${L("0,00", "0.00")}"><span class="unit">${buy ? "USDT" : esc(sym())}</span>
          ${w ? `<button type="button" class="linkbtn" id="cMax">${L("Tümü", "Max")}</button>` : ""}</div></label>
        <div class="rows">
          ${w ? `<div><span>${L("Kullanılabilir", "Available")}</span><span class="num">${fmtAmt(U(avail))} ${buy ? "USDT" : esc(sym())}</span></div>` : ""}
          <div><span>${L("Fiyat kayması sınırı", "Slippage limit")}</span><span><span class="pcts slip">${[50, 100, 300].map((b) => `<button type="button" data-slip="${b}" aria-pressed="${st.slip === b}">${pct(b / 100, 1)}</button>`).join("")}</span></span></div>
        </div>
        <div class="rows" id="cQuote"></div>
        <button class="btn block ${buy ? "buy" : "sell"}" id="cGo" ${!w ? "disabled" : ""}>${!w ? L("Önce cüzdan bağlayın", "Connect a wallet first") : buy ? L(`${esc(sym())} al`, `Buy ${esc(sym())}`) : L(`${esc(sym())} sat`, `Sell ${esc(sym())}`)}</button>
        <p class="note">${buy ? L("Ödediğiniz USDT programın kasasına girer, karşılığında yeni MST basılır ve fiyat yükselir.", "The USDT you pay goes into the program's vault, new MST is minted for you and the price rises.") : L("Sattığınız MST yakılır, karşılığı USDT kasadan ödenir ve fiyat düşer.", "The MST you sell is burned, you're paid USDT from the vault and the price falls.")}</p>
      </div>`;
    $$("[data-cside]").forEach((b) => (b.onclick = () => { st.side = b.dataset.cside; renderTrade(); }));
    $$("[data-slip]").forEach((b) => (b.onclick = () => { st.slip = +b.dataset.slip; const v = $("#cAmt").value; renderTrade(); $("#cAmt").value = v; quote(); }));
    if ($("#cMax")) $("#cMax").onclick = () => { $("#cAmt").value = inNum(U(avail)); quote(); };
    $("#cAmt").oninput = quote;
    $("#cGo").onclick = () => busy($("#cGo"), trade);
    quote();
  }

  function calc() {
    const amt = M.toUnits(toApi($("#cAmt")?.value ?? ""));
    if (!amt) return null;
    const minOf = (x) => (x * BigInt(10000 - st.slip)) / 10000n;
    if (st.side === "buy") {
      const q = M.quoteBuy(st.state, amt);
      return { amt, get: q.tokens, fee: q.fee, min: minOf(q.tokens), avg: Number(amt) / Number(q.tokens || 1n) };
    }
    const q = M.quoteSell(st.state, amt);
    if (!q) return { amt, error: L("Bu miktar satılamaz.", "This amount can't be sold.") };
    return { amt, get: q.out, fee: q.fee, min: minOf(q.out), avg: Number(q.out) / Number(amt) };
  }

  function quote() {
    const box = $("#cQuote");
    if (!box) return;
    const c = calc();
    const buy = st.side === "buy";
    if (!c) { box.innerHTML = ""; return; }
    if (c.error) { box.innerHTML = `<div><span class="down">${c.error}</span></div>`; return; }
    box.innerHTML = `
      <div><span>${L("Alacağınız (tahmini)", "You receive (est.)")}</span><span class="num">${fmtAmt(U(c.get))} ${buy ? esc(sym()) : "USDT"}</span></div>
      <div><span>${L("En az", "Minimum")}</span><span class="num">${fmtAmt(U(c.min))} ${buy ? esc(sym()) : "USDT"}</span></div>
      <div><span>${L("Ortalama fiyat", "Average price")}</span><span class="num">${fmtPrice(c.avg)} USDT</span></div>
      <div><span>${L(L("İşlem ücreti", "Trading fee"), "Trading fee")}</span><span class="num">${fmtAmt(U(c.fee))} USDT</span></div>`;
  }

  async function trade() {
    const c = calc();
    const buy = st.side === "buy";
    if (c && c.amt > (buy ? st.user.usdt : st.user.mst)) return toast(L("Bakiyeniz yetersiz.", "Insufficient balance."), true);
    if (!c || c.error || c.get <= 0n) return toast(c?.error ?? L("Geçerli bir miktar girin.", "Enter a valid amount."), true);
    try {
      st.lastSig = buy ? await client.buy(S.wallet, c.amt, c.min) : await client.sell(S.wallet, c.amt, c.min);
    } catch (e) {
      return toast(client.explain(e), true);
    }
    $("#cAmt").value = "";
    toast(buy ? `${fmtAmt(U(c.get))} ${sym()} ${L("civarında token basıldı ve cüzdanınıza geçti.", "(approx.) minted and sent to your wallet.")}` : `${fmtAmt(U(c.amt))} ${sym()} ${L("yakıldı, USDT cüzdanınıza geçti.", "burned; USDT sent to your wallet.")}`);
    await reload();
    if (buy) toast(L("Aldığınız token'ı aşağıdaki Yeni stake bölümünden stake edebilirsiniz.", "You can stake your tokens in the New stake section below."));
  }

  function renderStake() {
    const s = st.state, w = wallet();
    const plans = s.plans.filter((p) => p.active);
    const box = $("#cStake");
    if (!plans.length) { box.innerHTML = `<div class="empty">${L("Şu an açık stake planı yok.", "There are no open staking plans right now.")}</div>`; return; }
    if (!plans.some((p) => p.index === st.plan)) st.plan = plans[0].index;
    const plan = plans.find((p) => p.index === st.plan);
    box.innerHTML = `
      <div class="plans" role="group" aria-label="${L("Plan seçin", "Choose a plan")}">
        ${plans.map((p) => `<button type="button" class="plan" data-cplan="${p.index}" aria-pressed="${p.index === plan.index}">
          <b>${p.lockDays ? `${p.lockDays} ${L("gün", "days")}` : L("Esnek", "Flexible")}</b><span class="apr">${pct(p.dailyBps / 100, 2)}<i>${L("/gün", "/day")}</i></span>
          <small>${p.lockDays ? L(`${p.lockDays} gün kilit, erken çıkışta ${pct(p.penaltyBps / 100, 2)} cayma bedeli`, `${p.lockDays}-day lock, ${pct(p.penaltyBps / 100, 2)} fee on early exit`) : L("Kilitsiz", "No lock")}. ${L("En az", "Min.")} ${fmtAmt(U(p.minAmount))} ${esc(sym())}</small></button>`).join("")}
      </div>
      <label class="field"><span>${L("Miktar", "Amount")}</span><div class="input"><input id="csAmt" inputmode="decimal" autocomplete="off" placeholder="${L("0,00", "0.00")}"><span class="unit">${esc(sym())}</span>
        ${w ? `<button type="button" class="linkbtn" id="csMax">${L("Tümü", "Max")}</button>` : ""}</div></label>
      <div class="rows" id="csEst"></div>
      <button class="btn block" id="csGo" ${!w || s.paused ? "disabled" : ""}>${!w ? L("Önce cüzdan bağlayın", "Connect a wallet first") : s.paused ? L("Yeni stake durduruldu", "New stakes are paused") : L("Stake et", "Stake")}</button>`;
    $$("[data-cplan]", box).forEach((b) => (b.onclick = () => { st.plan = +b.dataset.cplan; renderStake(); }));
    const est = () => {
      const a = M.toUnits(toApi($("#csAmt").value ?? "")) ?? 0n;
      const daily = (a * BigInt(plan.dailyBps)) / 10000n;
      $("#csEst").innerHTML = `
        ${w ? `<div><span>${L("Kullanılabilir", "Available")}</span><span class="num">${fmtAmt(U(st.user.mst))} ${esc(sym())}</span></div>` : ""}
        <div><span>${L("Günlük kazanç", "Daily earnings")}</span><span class="num up">${fmtAmt(U(daily))} ${esc(sym())}</span></div>
        ${plan.lockDays ? `<div><span>${L("Vade sonunda kazanç", "Earnings at maturity")} (${plan.lockDays} ${L("gün", "days")})</span><span class="num up">${fmtAmt(U(daily * BigInt(plan.lockDays)))} ${esc(sym())}</span></div>` : ""}`;
    };
    $("#csAmt").oninput = est;
    if ($("#csMax")) $("#csMax").onclick = () => { $("#csAmt").value = inNum(U(st.user.mst)); est(); };
    $("#csGo").onclick = () => busy($("#csGo"), async () => {
      const a = M.toUnits(toApi($("#csAmt").value ?? ""));
      if (!a) return toast(L("Geçerli bir miktar girin.", "Enter a valid amount."), true);
      if (a < plan.minAmount) return toast(L(`Bu plan için en az ${fmtAmt(U(plan.minAmount))} ${sym()} gerekir.`, `This plan needs at least ${fmtAmt(U(plan.minAmount))} ${sym()}.`), true);
      if (a > st.user.mst) return toast(L("Bakiyeniz yetersiz.", "Insufficient balance."), true);
      try {
        st.lastSig = await client.stake(S.wallet, plan.index, a);
      } catch (e) {
        return toast(client.explain(e), true);
      }
      toast(`${fmtAmt(U(a))} ${sym()} ${L("stake edildi.", "staked.")}`);
      await reload();
    });
    est();
  }

  function renderPositions() {
    const box = $("#cPos"), w = wallet();
    if (!w) { box.innerHTML = `<div class="empty">${L("Stake'lerinizi görmek için cüzdan bağlayın.", "Connect a wallet to see your stakes.")}</div>`; $("#cCount").textContent = ""; return; }
    const ps = st.user.positions;
    $("#cCount").textContent = ps.length ? `${ps.length} ${L("aktif", "active")}` : "";
    if (!ps.length) { box.innerHTML = `<div class="empty">${L("Henüz stake'iniz yok.", "You have no stakes yet.")}</div>`; return; }
    const now = nowSec();
    box.innerHTML = ps.map((p) => {
      const locked = now < p.unlockTs;
      const days = Math.ceil((p.unlockTs - now) / 86400);
      return `<div class="stake-card">
        <div class="stake-top"><div><div class="amt num">${fmtAmt(U(p.amount))} ${esc(sym())}</div>
          <span class="note">${L("Günlük", "Daily")} ${pct(p.dailyBps / 100, 2)}. ${L(`${fmtDay(p.startTs)} tarihinde başladı`, `Started ${fmtDay(p.startTs)}`)}</span></div>
          ${locked ? `<span class="tag warn">${days} ${L("gün kilitli", "days locked")}</span>` : `<span class="tag ok">${L("Vade doldu", "Matured")}</span>`}</div>
        <div class="stake-meta">
          <div><span>${L("Biriken ödül", "Accrued reward")}</span><b class="live num" data-cpos="${p.address}">${fmt(U(M.pendingReward(p, now)), 6, 6)}</b></div>
          <div><span>${L("Çekilen ödül", "Claimed reward")}</span><b class="num">${fmtAmt(U(p.claimed))}</b></div>
          <div><span>${L(L("Kilit bitişi", "Lock ends"), "Lock ends")}</span><b>${fmtDay(p.unlockTs)}</b></div></div>
        <div class="stake-actions">
          <button class="btn sm" data-cclaim="wallet" data-addr="${p.address}">${L("Ödülü çek", "Claim reward")}</button>
          <button class="btn sm ghost" data-cclaim="usdt" data-addr="${p.address}">${L("USDT olarak çek", "Claim as USDT")}</button>
          <button class="btn sm ghost" data-cclaim="compound" data-addr="${p.address}">${L("Stake'e ekle", "Add to stake")}</button>
          <button class="btn sm ghost" data-cun="${p.address}">${L(L("Stake'i bitir", "End stake"), "End stake")}</button></div></div>`;
    }).join("");
    const find = (a) => ps.find((p) => p.address === a);
    $$("[data-cclaim]", box).forEach((b) => (b.onclick = () => busy(b, async () => {
      const p = find(b.dataset.addr);
      const reward = M.pendingReward(p, nowSec());
      if (reward <= 0n) return toast(L("Çekilecek ödül yok.", "There's no reward to claim."), true);
      try {
        if (b.dataset.cclaim === "usdt") {
          const q = M.quoteSell(st.state, reward);
          if (!q) return toast(L("Bu ödül şu an satılamıyor.", "This reward can't be sold right now."), true);
          st.lastSig = await client.claimToUsdt(S.wallet, p, reward, (q.out * BigInt(10000 - st.slip)) / 10000n);
          toast(`${fmtAmt(U(reward))} ${sym()} ${L("ödül basılıp satıldı, yaklaşık", "reward minted and sold; about")} ${fmtAmt(U(q.out))} USDT ${L("cüzdanınıza geçti.", "sent to your wallet.")}`);
        } else {
          st.lastSig = await client.claim(S.wallet, p, b.dataset.cclaim === "compound");
          toast(b.dataset.cclaim === "compound" ? `${fmtAmt(U(reward))} ${sym()} ${L("ödül stake'inize eklendi.", "reward added to your stake.")}` : `${fmtAmt(U(reward))} ${sym()} ${L("ödül cüzdanınıza geçti.", "reward sent to your wallet.")}`);
        }
      } catch (e) {
        return toast(client.explain(e), true);
      }
      await reload();
    })));
    $$("[data-cun]", box).forEach((b) => (b.onclick = async () => {
      const p = find(b.dataset.cun);
      const now = nowSec();
      const locked = now < p.unlockTs;
      const penalty = locked ? (p.amount * BigInt(p.penaltyBps)) / 10000n : 0n;
      const reward = M.pendingReward(p, now);
      const body = locked
        ? `<p>${L("Kilit süresi dolmadı. Şimdi çıkarsanız ", "The lock hasn't ended. If you exit now, a ")}<b class="num">${pct(p.penaltyBps / 100, 2)}</b>${L(" cayma bedeli kesilip yakılır ve biriken ödül iptal olur.", " early-exit fee is taken and burned, and the accrued reward is cancelled.")}</p>
           <div class="rows"><div><span>${L(L("Cayma bedeli", "Early-exit fee"), "Early-exit fee")}</span><span class="num down">${fmtAmt(U(penalty))} ${esc(sym())}</span></div>
           <div><span>${L("İptal olacak ödül", "Cancelled reward")}</span><span class="num down">${fmt(U(reward), 6)} ${esc(sym())}</span></div>
           <div><span>${L("Cüzdanınıza geçecek", "To your wallet")}</span><span class="num">${fmtAmt(U(p.amount - penalty))} ${esc(sym())}</span></div></div>`
        : `<p>${L("Ana paranız ve biriken ödülünüz cüzdanınıza geçecek.", "Your principal and accrued reward go to your wallet.")}</p>
           <div class="rows"><div><span>${L("Ana para", "Principal")}</span><span class="num">${fmtAmt(U(p.amount))} ${esc(sym())}</span></div>
           <div><span>${L("Ödül", "Reward")}</span><span class="num up">${fmt(U(reward), 6)} ${esc(sym())}</span></div></div>`;
      if (!(await confirmDialog({ title: L("Stake'i bitir", "End stake"), body, confirm: locked ? L("Cayma bedelini öde ve çık", "Pay the fee and exit") : L("Stake'i bitir", "End stake"), danger: locked }))) return;
      await busy(b, async () => {
        try {
          st.lastSig = await client.unstake(S.wallet, p);
        } catch (e) {
          return toast(client.explain(e), true);
        }
        toast(`${fmtAmt(U(p.amount - penalty))} ${sym()} ${L("cüzdanınıza geçti.", "sent to your wallet.")}`);
        await reload();
      });
    }));
  }

  // Kurucu payı: zincirdeki kilitli kayıt herkese gösterilir; kilit açılınca yalnızca kurucu alabilir.
  function renderFounder() {
    const f = st.state.founder, box = $("#cFounder");
    box.hidden = !f;
    if (!f) return;
    const unlocked = nowSec() >= f.unlockTs;
    const mine = wallet()?.publicKey.toBase58() === f.beneficiary;
    const status = f.released ? L("Serbest bırakıldı", "Released") : unlocked ? L("Kilit açıldı", "Unlocked") : L("Kilitli", "Locked");
    box.innerHTML = `<div class="panel-h"><h2>${L("Kurucu payı", "Founder allocation")}</h2><span class="note">${status}</span></div>
      <div class="panel-b"><div class="rows">
        <div><span>${L("Kilitli pay", "Locked amount")}</span><span class="num">${fmtAmt(U(f.amount))} ${esc(sym())}</span></div>
        <div><span>${L("Günlük ödül", "Daily reward")}</span><span>${pct(f.dailyBps / 100, 2)}</span></div>
        <div><span>${L("Kilit bitişi", "Lock ends")}</span><span>${fmtDay(f.unlockTs)}</span></div>
        <div><span>${L("Kilit açılınca basılacak", "Minted at unlock")}</span><span class="num">${fmtAmt(U(f.total))} ${esc(sym())}</span></div>
        <div><span>${L("Kurucu cüzdanı", "Founder wallet")}</span><a href="${explorerUrl("address", f.beneficiary)}" target="_blank" rel="noopener">${short(f.beneficiary)}</a></div></div>
        <p class="note">${L(`Kilit bitene kadar bu tokenler basılmaz, arzı ve fiyatı etkilemez. Kilit açılınca pay ve ödül birlikte basılır; o anda arz artar ve fiyat düşer.`, `Until the lock ends these tokens are not minted and don't affect supply or price. At unlock the amount and reward are minted together; supply rises and the price falls at that moment.`)}</p>
        ${mine && unlocked && !f.released ? `<button class="btn block" id="cFounderGo">${L("Kurucu payını cüzdana al", "Claim founder allocation")}</button>` : ""}</div>`;
    $("#cFounderGo")?.addEventListener("click", (e) => busy(e.currentTarget, async () => {
      try {
        st.lastSig = await client.releaseFounder(wallet());
      } catch (err) {
        return toast(client.explain(err), true);
      }
      toast(`${fmtAmt(U(f.total))} ${sym()} ${L("cüzdanınıza geçti.", "sent to your wallet.")}`);
      await reload();
    }));
  }

  async function reload() {
    const w = wallet();
    const [state, user, slot] = await Promise.all([
      client.state(),
      w ? client.user(w.publicKey.toBase58()) : null,
      client.connection.getSlot().then((s) => client.connection.getBlockTime(s)).catch(() => null),
    ]);
    if (!live()) return;
    st.state = state;
    st.user = user;
    st.chainNow = slot ?? Math.floor(Date.now() / 1000);
    st.fetchedAt = Date.now();
    renderWallet();
    renderSum();
    renderBal();
    const keep = { amt: $("#cAmt")?.value };
    renderTrade();
    if (keep.amt) { $("#cAmt").value = keep.amt; quote(); }
    renderStake();
    renderPositions();
    renderFounder();
  }

  if (!S.wallet) {
    // Daha önce onay verilmiş cüzdan varsa sessizce bağlan
    const w = M.findWallet();
    if (w) await w.connect({ onlyIfTrusted: true }).then(() => (S.wallet = w)).catch(() => {});
  }
  try {
    await reload();
  } catch (e) {
    $("#cSum").innerHTML = `<div class="empty">${L("Solana ağına ulaşılamadı:", "Can't reach the Solana network:")} ${esc(e.message)}</div>`;
    return;
  }
  every(1000, () => {
    if (!st.user) return;
    const now = nowSec();
    for (const p of st.user.positions) {
      const el = $(`[data-cpos="${p.address}"]`);
      if (el) el.textContent = fmt(U(M.pendingReward(p, now)), 6, 6);
    }
  });
  every(15000, () => reload().catch(() => {}));
}

const ROUTES = { giris: viewAuth, piyasa: viewMarket, stake: viewStake, zincir: viewChain, cuzdan: viewWallet, yonetim: viewAdmin };

async function router() {
  clearTimers();
  S.gen++;
  const [path, query] = (location.hash.replace(/^#\/?/, "") || "piyasa").split("?");
  const params = new URLSearchParams(query);
  let route = ROUTES[path] && (path !== "zincir" || S.config.chain) ? path : "piyasa";
  if (!S.me && route !== "giris") {
    location.hash = `#/giris?geri=${encodeURIComponent("#/" + path + (query ? "?" + query : ""))}`;
    return;
  }
  if (S.me && route === "giris") route = "piyasa";
  renderTopbar(route);
  const app = $("#app");
  app.dataset.route = route;
  try {
    await ROUTES[route](app, params);
  } catch (e) {
    app.innerHTML = `<div class="empty">${esc(e.message)}<button class="btn ghost" id="retry">${L("Tekrar dene", "Try again")}</button></div>`;
    $("#retry").onclick = router;
  }
}

(async function boot() {
  try {
    [S.config, { user: S.me }] = await Promise.all([api("GET", "/api/config"), api("GET", "/api/auth/me")]);
    document.title = `${S.config.token.symbol} Stake`;
  } catch {
    $("#app").innerHTML = `<div class="empty">${L("Sunucuya ulaşılamadı. Sayfayı yenileyin.", "Can't reach the server. Reload the page.")}</div>`;
    return;
  }
  window.addEventListener("hashchange", router);
  router();
})();
