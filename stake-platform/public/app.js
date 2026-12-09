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
const sym = () => S.config?.token.symbol ?? "TOKEN";
const assetName = (a) => (a === "TOKEN" ? sym() : a);

function fmt(v, max = 6, min = 0) {
  const n = Number(v);
  if (v === null || v === undefined || Number.isNaN(n)) return "–";
  return n.toLocaleString("tr-TR", { minimumFractionDigits: min, maximumFractionDigits: max });
}
const fmtPrice = (v) => fmt(v, 6, 4);
const fmtAmt = (v) => fmt(v, 4, 2);
const fmtDate = (t) => new Date(t * 1000).toLocaleString("tr-TR", { dateStyle: "short", timeStyle: "short" });
const fmtDay = (t) => new Date(t * 1000).toLocaleDateString("tr-TR", { day: "numeric", month: "long", year: "numeric" });
/** Ondalık sayıyı API'nin beklediği "12.5" biçimine getirir (virgülü noktaya çevirir, 6 basamağa kısaltır). */
const toApi = (n, d = 6) => {
  const s = String(n).trim().replace(",", ".");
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
  if (!res.ok) throw new Error(data.error || "Bir hata oluştu. Lütfen tekrar deneyin.");
  return data;
}

function toast(msg, err = false) {
  const el = document.createElement("div");
  el.className = "toast" + (err ? " err" : "");
  el.textContent = msg;
  $("#toasts").append(el);
  setTimeout(() => el.remove(), err ? 6000 : 4000);
}

/** Basit onay diyaloğu. Onaylanırsa true döner. */
function confirmDialog({ title, body, confirm, danger = false }) {
  const d = $("#dialog");
  d.innerHTML = `<form method="dialog" class="dlg">
    <h2>${esc(title)}</h2>${body}
    <div class="dlg-actions"><button class="btn ghost" value="no">Vazgeç</button>
    <button class="btn ${danger ? "sell" : ""}" value="yes">${esc(confirm)}</button></div></form>`;
  d.showModal();
  return new Promise((resolve) => d.addEventListener("close", () => resolve(d.returnValue === "yes"), { once: true }));
}

/** Bir butonun işlemi sürerken tekrar tıklanmasını engeller. */
async function busy(btn, fn) {
  if (btn.disabled) return;
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = "İşleniyor…";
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
  return `<button type="button" class="theme-btn" data-theme-toggle aria-label="${dark ? "Aydınlık temaya geç" : "Koyu temaya geç"}" title="${dark ? "Aydınlık tema" : "Koyu tema"}">${dark ? SUN : MOON}</button>`;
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
    ["piyasa", "Piyasa"],
    ["stake", "Stake"],
    ...(S.config.chain ? [["zincir", "Zincir"]] : []),
    ["cuzdan", "Cüzdan"],
    ...(S.me.role === "admin" ? [["yonetim", "Yönetim"]] : []),
  ];
  bar.innerHTML = `<div class="topbar-in">
    <a class="brand" href="#/piyasa">${LOGO}<span>${esc(sym())}</span></a>
    <nav class="nav">${links.map(([r, l]) => `<a href="#/${r}" ${r === route ? 'aria-current="page"' : ""}>${l}</a>`).join("")}</nav>
    <div class="top-right">
      <div class="top-bal" id="topBal" ${route === "zincir" ? "hidden" : ""}></div>
      ${themeButton()}
      <div class="user-menu"><span class="name">${esc(S.me.name)}</span><button class="linkbtn" id="logout">Çıkış</button></div>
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
  app.innerHTML = `<div class="auth-top"><span class="brand">${LOGO}<span>${esc(sym())}</span></span>
    <span class="auth-links">${psOpen ? `<a href="/erken-alim">Erken alım haftası</a>` : ""}${themeButton()}</span></div>
    <section class="auth">
    <div class="auth-intro">
      <h1>${esc(sym())} alın, stake edin, ödülünüzü USDT olarak çekin.</h1>
      <p>${esc(S.config.token.name)} tahtadan alınır ve stake edilir. Ödül saniye saniye birikir; dilediğiniz an USDT olarak çekebilir ya da stake'inize ekleyebilirsiniz.</p>
      <div class="quote" id="authTicker"></div>
      <dl class="terms" id="authTerms"></dl>
    </div>
    <div class="panel auth-card">
      <div class="seg" role="group" aria-label="Giriş veya kayıt">
        <button type="button" data-mode="giris" aria-pressed="${mode === "giris"}">Giriş yap</button>
        <button type="button" data-mode="kayit" aria-pressed="${mode === "kayit"}">Kayıt ol</button>
      </div>
      <div class="panel-b">
        <form id="authForm" novalidate>
          ${mode === "kayit" ? `<label class="field"><span>Ad soyad</span><div class="input"><input class="text" name="name" autocomplete="name" required></div></label>` : ""}
          <label class="field"><span>E-posta</span><div class="input"><input class="text" name="email" type="email" autocomplete="email" required></div></label>
          <label class="field"><span>Şifre</span><div class="input"><input class="text" name="password" type="password" autocomplete="${mode === "kayit" ? "new-password" : "current-password"}" required></div></label>
          ${mode === "kayit" ? `<p class="note">En az 8 karakter; en az bir harf ve bir rakam.</p>` : ""}
          <p class="error-text" id="authErr" hidden></p>
          <button class="btn block" type="submit">${mode === "kayit" ? "Hesap oluştur" : "Giriş yap"}</button>
        </form>
      </div>
    </div></section>`;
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
      <span class="q-label">${esc(sym())}/USDT son fiyat</span>
      <b class="q-price">${ticker.last ? fmtPrice(ticker.last) : "–"}</b>
      <span class="q-chg ${ticker.changePct >= 0 ? "up" : "down"}">${ticker.changePct >= 0 ? "+" : ""}${fmt(ticker.changePct, 2)}%<small>son 24 saat</small></span>`;
    const p = plans.length === 1 ? plans[0] : null;
    $("#authTerms").innerHTML = p
      ? `<div><dt>Kilit süresi</dt><dd>${p.lockDays} gün</dd></div>
         <div><dt>Günlük ödül</dt><dd class="up">%${fmt(p.dailyPct, 2)}</dd></div>
         <div><dt>Erken çıkış</dt><dd>%${fmt(p.earlyPenaltyPct, 2)} bedel</dd></div>`
      : plans.length
        ? `<div><dt>Plan sayısı</dt><dd>${plans.length}</dd></div>
           <div><dt>En yüksek günlük ödül</dt><dd class="up">%${fmt(maxDaily, 2)}</dd></div>`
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
  const tick = (p) => p.toLocaleString("tr-TR", { minimumFractionDigits: p < 1 ? 4 : 2, maximumFractionDigits: p < 1 ? 4 : 2 });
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
    g.fillText(d.toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" }), i * step + 2, h - 6);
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
        <div class="panel"><div class="panel-h"><h2>Fiyat grafiği</h2><span class="note">15 dakikalık mumlar, son 24 saat</span></div>
          <div class="chart-box"><canvas id="chart"></canvas><div class="empty" id="chartEmpty" hidden>Henüz işlem yok. İlk işlem gerçekleştiğinde grafik burada görünecek.</div></div></div>
        <div class="panel">
          <div class="tabs" role="tablist">
            <button role="tab" data-tab="open" aria-selected="true">Açık emirlerim</button>
            <button role="tab" data-tab="closed" aria-selected="false">Emir geçmişim</button>
            <button role="tab" data-tab="trades" aria-selected="false">İşlemlerim</button>
          </div>
          <div id="myTable"></div>
        </div>
      </div>
      <div class="col book-col">
        <div class="panel book"><div class="panel-h"><h2>Emir defteri</h2></div>
          <div class="book-h"><span>Fiyat (USDT)</span><span>Miktar</span><span>Toplam</span></div>
          <div id="asks"></div><div class="spread" id="spread"></div><div id="bids"></div></div>
      </div>
      <div class="col form-col">
        <div class="panel"><div class="panel-b" id="orderForm"></div></div>
        <div class="panel"><div class="panel-h"><h2>Son işlemler</h2></div>
          <div class="book"><div class="book-h"><span>Fiyat</span><span>Miktar</span><span>Saat</span></div><div class="trades-list" id="trades"></div></div></div>
      </div>
    </div>`;

  const bal = () => S.balances ?? { USDT: { available: "0" }, TOKEN: { available: "0" } };

  function renderForm() {
    const buy = st.side === "buy";
    const limit = st.type === "limit";
    const avail = buy ? bal().USDT.available : bal().TOKEN.available;
    const marketBuy = buy && !limit;
    $("#orderForm").innerHTML = `
      <div class="seg side" role="group" aria-label="Al veya sat">
        <button type="button" data-side="buy" aria-pressed="${buy}">Al</button>
        <button type="button" data-side="sell" aria-pressed="${!buy}">Sat</button>
      </div>
      <div class="seg" role="group" aria-label="Emir tipi">
        <button type="button" data-type="limit" aria-pressed="${limit}">Limit</button>
        <button type="button" data-type="market" aria-pressed="${!limit}">Piyasa</button>
      </div>
      <div class="rows"><div><span>Kullanılabilir</span><span class="num">${fmtAmt(avail)} ${buy ? "USDT" : esc(sym())}</span></div></div>
      ${limit ? `<label class="field"><span>Fiyat</span><div class="input"><input id="fPrice" inputmode="decimal" autocomplete="off" placeholder="0,00"><span class="unit">USDT</span></div></label>` : ""}
      ${marketBuy
        ? `<label class="field"><span>Harcanacak tutar</span><div class="input"><input id="fQuote" inputmode="decimal" autocomplete="off" placeholder="0,00"><span class="unit">USDT</span></div></label>`
        : `<label class="field"><span>Miktar</span><div class="input"><input id="fQty" inputmode="decimal" autocomplete="off" placeholder="0,00"><span class="unit">${esc(sym())}</span></div></label>`}
      <div class="pcts">${[25, 50, 75, 100].map((p) => `<button type="button" data-pct="${p}">%${p}</button>`).join("")}</div>
      <div class="rows" id="fSummary"></div>
      <button class="btn block ${buy ? "buy" : "sell"}" id="fSubmit">${buy ? "Al" : "Sat"} ${esc(sym())}</button>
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
      rows = `<div><span>Tahmini alınacak</span><span class="num">≈ ${fmtAmt(est * (1 - takerPct / 100))} ${esc(sym())}</span></div>`;
    } else {
      const qty = Number(toApi($("#fQty").value || "0"));
      const total = qty * price;
      rows = `<div><span>Toplam</span><span class="num">${price ? "≈ " : ""}${fmtAmt(total)} USDT</span></div>
        <div><span>${buy ? "Alacağınız" : "Eline geçecek"}</span><span class="num">≈ ${buy ? `${fmtAmt(qty * (1 - takerPct / 100))} ${esc(sym())}` : `${fmtAmt(total * (1 - takerPct / 100))} USDT`}</span></div>`;
    }
    rows += `<div><span>İşlem ücreti</span><span>%${fmt(feePct, 2)}${st.type === "limit" ? ` (hemen eşleşirse %${fmt(takerPct, 2)})` : ""}</span></div>`;
    $("#fSummary").innerHTML = rows;
  }

  function showBuySuccess(r) {
    $("#fResult").innerHTML = `<div class="success">
      <div><b class="num">${fmtAmt(r.qty)} ${esc(sym())}</b> aldınız. Ortalama fiyat <span class="num">${fmtPrice(r.avg)}</span> USDT.</div>
      <div class="note">Stake ederek her gün getiri kazanmaya başlayabilirsiniz.</div>
      <a class="btn buy block" href="#/stake?miktar=${encodeURIComponent(r.received)}">Stake ekranına geç</a></div>`;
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
        toast(`${st.side === "buy" ? "Alındı" : "Satıldı"}: ${fmtAmt(o.filled)} ${sym()}, ortalama ${fmtPrice(o.avgPrice)} USDT`);
      }
      if (o.status === "open") toast(filled > 0 ? "Emrin kalanı deftere yazıldı." : "Emriniz deftere yazıldı. Eşleştiğinde gerçekleşecek.");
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
    $("#asks").innerHTML = asks.length ? asks.slice().reverse().map((a) => row(a, "ask")).join("") : `<div class="empty">Satış emri yok</div>`;
    $("#bids").innerHTML = bids.length ? bids.map((b) => row(b, "bid")).join("") : `<div class="empty">Alış emri yok</div>`;
    $$(".bar", app).forEach((b) => (b.style.width = b.dataset.w + "%"));
    const t = m.ticker;
    const spread = t.bestAsk && t.bestBid ? +t.bestAsk - +t.bestBid : null;
    $("#spread").innerHTML = `<span class="num ${t.changePct >= 0 ? "up" : "down"}">${t.last ? fmtPrice(t.last) : "–"}</span>
      <small>${spread !== null ? `Fark ${fmtPrice(spread)}` : ""}</small>`;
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
        <div><dt>24s değişim</dt><dd class="${t.changePct >= 0 ? "up" : "down"}">${t.changePct >= 0 ? "+" : ""}${fmt(t.changePct, 2)}%</dd></div>
        <div><dt>24s en yüksek</dt><dd>${t.high24h ? fmtPrice(t.high24h) : "–"}</dd></div>
        <div><dt>24s en düşük</dt><dd>${t.low24h ? fmtPrice(t.low24h) : "–"}</dd></div>
        <div><dt>24s hacim (${esc(sym())})</dt><dd>${fmt(t.volume24h, 0)}</dd></div>
        <div><dt>24s hacim (USDT)</dt><dd>${fmt(t.quoteVolume24h, 2)}</dd></div>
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
      ? m.trades.map((t) => `<div class="book-row ${t.side === "buy" ? "bid" : "ask"}"><span>${fmtPrice(t.price)}</span><span>${fmtAmt(t.qty)}</span><span class="muted">${new Date(t.createdAt * 1000).toLocaleTimeString("tr-TR")}</span></div>`).join("")
      : `<div class="empty">Henüz işlem yok</div>`;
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
        ? `<div class="table-wrap"><table><thead><tr><th>Tarih</th><th>Yön</th><th class="r">Fiyat</th><th class="r">Miktar</th><th class="r">Tutar</th><th class="r">Ücret</th></tr></thead><tbody>
          ${rows.map((t) => `<tr><td>${fmtDate(t.createdAt)}</td><td class="${t.side === "buy" ? "up" : "down"}">${t.side === "buy" ? "Alış" : "Satış"}</td>
            <td class="r num">${fmtPrice(t.price)}</td><td class="r num">${fmtAmt(t.qty)}</td><td class="r num">${fmtAmt(t.quote)}</td><td class="r num">${fmt(t.fee)} ${esc(assetName(t.feeAsset))}</td></tr>`).join("")}
          </tbody></table></div>`
        : `<div class="empty">Henüz işleminiz yok.</div>`;
      return;
    }
    const rows = await api("GET", `/api/orders?status=${st.tab}`);
    if (!live()) return;
    if (!rows.length) {
      box.innerHTML = `<div class="empty">${st.tab === "open" ? "Açık emriniz yok." : "Kapanmış emriniz yok."}</div>`;
      return;
    }
    const statusTag = { open: `<span class="tag">Açık</span>`, filled: `<span class="tag ok">Gerçekleşti</span>`, cancelled: `<span class="tag">İptal</span>` };
    box.innerHTML = `<div class="table-wrap"><table><thead><tr><th>Tarih</th><th>Yön</th><th>Tip</th><th class="r">Fiyat</th><th class="r">Miktar</th><th class="r">Gerçekleşen</th><th>Durum</th><th></th></tr></thead><tbody>
      ${rows.map((o) => `<tr><td>${fmtDate(o.createdAt)}</td><td class="${o.side === "buy" ? "up" : "down"}">${o.side === "buy" ? "Alış" : "Satış"}</td>
        <td>${o.type === "limit" ? "Limit" : "Piyasa"}</td><td class="r num">${o.price ? fmtPrice(o.price) : o.avgPrice ? fmtPrice(o.avgPrice) : "–"}</td>
        <td class="r num">${o.qty ? fmtAmt(o.qty) : `${fmtAmt(o.quoteBudget)} USDT`}</td><td class="r num">${fmtAmt(o.filled)}</td>
        <td>${statusTag[o.status]}</td><td class="r">${o.status === "open" ? `<button class="btn ghost sm" data-cancel="${o.id}">İptal et</button>` : ""}</td></tr>`).join("")}
      </tbody></table></div>`;
    $$("[data-cancel]", box).forEach((b) => (b.onclick = () => busy(b, async () => {
      await api("DELETE", `/api/orders/${b.dataset.cancel}`);
      toast("Emir iptal edildi, kilitli bakiye serbest bırakıldı.");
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
    <div class="page-head"><div><h1>Stake</h1><p>${esc(sym())} stake edin, ödülünüz her saniye birikir.</p></div></div>
    <div class="panel stake-sum" id="sum"></div>
    <div class="stake-grid">
      <div class="panel"><div class="panel-h"><h2>Yeni stake</h2></div><div class="panel-b" id="newStake"></div></div>
      <div class="panel"><div class="panel-h"><h2>Stake'lerim</h2><span class="note" id="activeCount"></span></div><div id="myStakes"></div></div>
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
      <div><span>Toplam stake</span><b>${fmtAmt(d.totalStaked)}</b></div>
      <div><span>Biriken ödül</span><b class="up" id="liveTotal">${fmt(+d.totalAccrued + d.rewardPerSecond * dt, 6, 6)}</b></div>
      <div><span>Cüzdandaki ${esc(sym())}</span><b>${fmtAmt(S.balances?.TOKEN.available ?? 0)}</b></div>
      <div><span>Platform ödül havuzu</span><b>${fmt(d.pool.rewards, 0)}</b></div>`;
  }

  function renderNew() {
    const box = $("#newStake");
    const avail = S.balances?.TOKEN.available ?? "0";
    if (!st.plans.length) {
      box.innerHTML = `<div class="empty">Şu an açık stake planı yok.</div>`;
      return;
    }
    if (!st.planId) st.planId = st.plans[0].id;
    const plan = st.plans.find((p) => p.id === st.planId) ?? st.plans[0];
    box.innerHTML = `
      <div class="plans" role="group" aria-label="Plan seçin">
        ${st.plans.map((p) => `<button type="button" class="plan" data-plan="${p.id}" aria-pressed="${p.id === plan.id}">
          <b>${esc(p.name)}</b><span class="apr">%${fmt(p.dailyPct, 2)}<i>/gün</i></span>
          <small>${p.lockDays ? `${p.lockDays} gün kilit, erken çıkışta %${fmt(p.earlyPenaltyPct, 2)} cayma bedeli` : "Kilitsiz, istediğiniz zaman çıkın"}. En az ${fmtAmt(p.minAmount)} ${esc(sym())}</small>
        </button>`).join("")}
      </div>
      <label class="field"><span>Miktar</span><div class="input"><input id="sAmount" inputmode="decimal" autocomplete="off" placeholder="0,00" value="${esc(params.get("miktar") ?? "")}"><span class="unit">${esc(sym())}</span>
        <button type="button" class="linkbtn" id="sMax">Tümü</button></div></label>
      <div class="rows"><div><span>Kullanılabilir</span><span class="num">${fmtAmt(avail)} ${esc(sym())}</span></div></div>
      <div class="rows" id="sEst"></div>
      <button class="btn block" id="sSubmit">Stake et</button>
      ${+avail === 0 ? `<p class="note">Cüzdanınızda ${esc(sym())} yok. <a href="#/piyasa">Piyasa ekranından satın alın.</a></p>` : ""}`;
    $$("[data-plan]", box).forEach((b) => (b.onclick = () => { st.planId = +b.dataset.plan; const v = $("#sAmount").value; renderNew(); $("#sAmount").value = v; est(); }));
    $("#sMax").onclick = () => { $("#sAmount").value = toApi(avail); est(); };
    $("#sAmount").oninput = est;
    $("#sSubmit").onclick = () => busy($("#sSubmit"), async () => {
      await api("POST", "/api/staking", { planId: plan.id, amount: toApi($("#sAmount").value) });
      toast(`${fmtAmt(toApi($("#sAmount").value))} ${sym()} stake edildi.`);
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
      <div><span>Günlük kazanç</span><span class="num up">${fmt(daily, 4, 2)} ${esc(sym())}</span></div>
      ${plan.lockDays ? `<div><span>Vade sonunda kazanç (${plan.lockDays} gün)</span><span class="num">${fmtAmt(daily * plan.lockDays)} ${esc(sym())}</span></div>
      <div><span>Kilit bitişi</span><span>${fmtDay(unlock)}</span></div>` : `<div><span>30 günde kazanç</span><span class="num">${fmtAmt(daily * 30)} ${esc(sym())}</span></div>`}`;
  }

  function renderStakes() {
    const box = $("#myStakes");
    const active = st.data.stakes.filter((s) => s.status === "active");
    const closed = st.data.stakes.filter((s) => s.status !== "active");
    $("#activeCount").textContent = active.length ? `${active.length} aktif` : "";
    if (!st.data.stakes.length) {
      box.innerHTML = `<div class="empty">Henüz stake'iniz yok. Soldan bir plan seçip başlayın.</div>`;
      return;
    }
    box.innerHTML =
      active.map((s) => {
        const remaining = s.unlockAt - Date.now() / 1000;
        return `<div class="stake-card">
          <div class="stake-top"><div><div class="amt">${fmtAmt(s.amount)} ${esc(sym())}</div>
            <span class="note">${esc(s.planName)}, günlük %${fmt(s.dailyPct, 2)}. ${fmtDay(s.startedAt)} tarihinde başladı</span></div>
            ${s.locked ? `<span class="tag warn">${Math.ceil(remaining / 86400)} gün kilitli</span>` : `<span class="tag ok">${s.lockDays ? "Vade doldu" : "Esnek"}</span>`}</div>
          <div class="stake-meta">
            <div><span>Biriken ödül</span><b class="live" data-live="${s.id}">${fmt(liveAccrued(s), 6, 6)}</b></div>
            <div><span>Çekilen ödül</span><b>${fmtAmt(s.claimed)}</b></div>
            <div><span>${s.lockDays ? "Kilit bitişi" : "Kilit"}</span><b>${s.lockDays ? fmtDay(s.unlockAt) : "Yok"}</b></div>
          </div>
          <div class="stake-actions">
            <button class="btn sm" data-claim="token" data-id="${s.id}">Ödülü çek</button>
            <button class="btn ghost sm" data-claim="usdt" data-id="${s.id}">USDT olarak çek</button>
            <button class="btn ghost sm" data-claim="compound" data-id="${s.id}">Stake'e ekle</button>
            <button class="btn ghost sm" data-unstake="${s.id}">Stake'i bitir</button>
          </div></div>`;
      }).join("") +
      (closed.length
        ? `<div class="panel-h"><h2>Kapanmış</h2></div><div class="table-wrap"><table><thead><tr><th>Plan</th><th class="r">Miktar</th><th class="r">Toplam ödül</th><th>Kapanış</th></tr></thead><tbody>
          ${closed.map((s) => `<tr><td>${esc(s.planName)}</td><td class="r num">${fmtAmt(s.amount)}</td><td class="r num">${fmtAmt(s.claimed)}</td><td>${fmtDate(s.closedAt)}</td></tr>`).join("")}</tbody></table></div>`
        : "");

    $$("[data-claim]", box).forEach((b) => (b.onclick = () => busy(b, async () => {
      const r = await api("POST", `/api/staking/${b.dataset.id}/claim`, { mode: b.dataset.claim });
      if (r.mode === "usdt") toast(`${fmtAmt(r.paid)} ${sym()} ödül satıldı: ${fmtAmt(r.sold.usdt)} USDT cüzdanınıza geçti.`);
      else if (r.mode === "compound") toast(`${fmtAmt(r.paid)} ${sym()} ödül stake'inize eklendi.`);
      else toast(`${fmtAmt(r.paid)} ${sym()} ödül cüzdanınıza geçti.`);
      await reload();
    })));
    $$("[data-unstake]", box).forEach((b) => (b.onclick = async () => {
      const s = active.find((x) => x.id === +b.dataset.unstake);
      const penalty = s.locked ? (+s.amount * s.earlyPenaltyPct) / 100 : 0;
      const body = s.locked
        ? `<p>Kilit süresi dolmadı. Şimdi çıkarsanız <b class="num">%${fmt(s.earlyPenaltyPct, 2)}</b> cayma bedeli kesilir ve biriken ödül yanar.</p>
           <div class="rows"><div><span>Cayma bedeli</span><span class="num down">${fmtAmt(penalty)} ${esc(sym())}</span></div>
           <div><span>Yanacak ödül</span><span class="num down">${fmt(liveAccrued(s), 6)} ${esc(sym())}</span></div>
           <div><span>Cüzdanınıza geçecek</span><span class="num">${fmtAmt(+s.amount - penalty)} ${esc(sym())}</span></div></div>`
        : `<p>Ana paranız ve biriken ödülünüz cüzdanınıza geçecek.</p>
           <div class="rows"><div><span>Ana para</span><span class="num">${fmtAmt(s.amount)} ${esc(sym())}</span></div>
           <div><span>Ödül</span><span class="num up">${fmt(liveAccrued(s), 6)} ${esc(sym())}</span></div></div>`;
      const ok = await confirmDialog({ title: "Stake'i bitir", body, confirm: s.locked ? "Cayma bedelini öde ve çık" : "Stake'i bitir", danger: s.locked });
      if (!ok) return;
      await busy(b, async () => {
        const r = await api("POST", `/api/staking/${s.id}/unstake`);
        toast(`${fmtAmt(r.returned)} ${sym()} cüzdanınıza geçti${+r.reward ? `, ${fmtAmt(r.reward)} ödülle birlikte` : ""}.`);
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
  deposit: "Yatırma", faucet: "Test USDT", mint: "Token basımı", withdrawal_lock: "Çekim talebi (kilit)",
  withdrawal_sent: "Çekim gönderildi", withdrawal_fee: "Çekim ücreti", withdrawal_rejected: "Çekim iadesi",
  order_lock: "Emir (kilit)", order_release: "Emir (kilit çözüldü)", trade: "Alım-satım", trade_fee: "İşlem ücreti",
  stake: "Stake", unstake: "Stake bitti", reward: "Stake ödülü", reward_compound: "Ödül stake'e eklendi",
  early_penalty: "Cayma bedeli", reward_fund: "Ödül havuzuna aktarım", reward_withdraw: "Ödül havuzundan çekim",
};

async function viewWallet(app) {
  const st = { tab: "deposits", data: null };
  const live = viewGuard();
  app.innerHTML = `
    <div class="page-head"><div><h1>Cüzdan</h1><p>Bakiyeleriniz, yatırma ve çekme işlemleriniz.</p></div><div id="faucetBox"></div></div>
    <div class="wallet-grid">
      <div class="stack">
        <div class="panel"><div class="table-wrap" id="balTable"></div></div>
        <div class="panel">
          <div class="tabs" role="tablist">
            <button role="tab" data-tab="deposits" aria-selected="true">Yatırmalar</button>
            <button role="tab" data-tab="withdrawals" aria-selected="false">Çekimler</button>
            <button role="tab" data-tab="ledger" aria-selected="false">Hesap hareketleri</button>
          </div><div id="history"></div></div>
      </div>
      <div class="stack">
        <div class="panel"><div class="panel-h"><h2>Yatır</h2></div><div class="panel-b" id="depositBox"></div></div>
        <div class="panel"><div class="panel-h"><h2>Çek</h2></div><div class="panel-b" id="withdrawBox"></div></div>
      </div>
    </div>`;

  function renderBalances() {
    const b = S.balances;
    $("#balTable").innerHTML = `<table><thead><tr><th>Varlık</th><th class="r">Kullanılabilir</th><th class="r">Kilitli</th><th class="r">Toplam</th></tr></thead><tbody>
      ${["USDT", "TOKEN"].map((a) => `<tr><td><b>${esc(assetName(a))}</b></td><td class="r num">${fmtAmt(b[a].available)}</td>
        <td class="r num">${fmtAmt(b[a].locked)}</td><td class="r num">${fmtAmt(+b[a].available + +b[a].locked)}</td></tr>`).join("")}
      </tbody></table>`;
  }

  function renderForms() {
    const d = st.data;
    $("#depositBox").innerHTML = d.depositAddress
      ? `<p class="note">Yalnızca <b>${esc(d.network)}</b> ağından gönderin. Gönderdikten sonra işlem hash'ini aşağıya girin; kontrol edildikten sonra bakiyenize eklenir.</p>
        <div class="addr"><span>${esc(d.depositAddress)}</span><button class="btn ghost sm" id="copyAddr" type="button">Kopyala</button></div>
        <form id="depForm" class="form-stack" novalidate>
          <label class="field"><span>Varlık</span><div class="input"><select name="asset"><option value="USDT">USDT</option><option value="TOKEN">${esc(sym())}</option></select></div></label>
          <label class="field"><span>Gönderdiğiniz miktar</span><div class="input"><input name="amount" inputmode="decimal" autocomplete="off"></div></label>
          <label class="field"><span>İşlem hash'i (tx hash)</span><div class="input"><input name="txHash" autocomplete="off" placeholder="0x…"></div></label>
          <button class="btn block" type="submit">Yatırmayı bildir</button></form>`
      : `<p class="note">Yatırma adresi henüz tanımlanmadı. Yönetici <code>DEPOSIT_ADDRESS</code> ayarını yaptığında burada görünecek.</p>`;
    const depForm = $("#depForm");
    if (depForm) {
      $("#copyAddr").onclick = () => navigator.clipboard.writeText(d.depositAddress).then(() => toast("Adres kopyalandı."), () => toast("Kopyalanamadı, adresi elle seçin.", true));
      depForm.onsubmit = (e) => {
        e.preventDefault();
        const f = Object.fromEntries(new FormData(depForm));
        busy($("button[type=submit]", depForm), async () => {
          await api("POST", "/api/wallet/deposits", { ...f, amount: toApi(f.amount) });
          toast("Yatırma bildiriminiz alındı. Onaylandığında bakiyenize eklenecek.");
          depForm.reset();
          await load();
        });
      };
    }
    $("#withdrawBox").innerHTML = `<form id="wdForm" class="form-stack" novalidate>
      <label class="field"><span>Varlık</span><div class="input"><select name="asset"><option value="USDT">USDT</option><option value="TOKEN">${esc(sym())}</option></select></div></label>
      <label class="field"><span>Miktar</span><div class="input"><input name="amount" inputmode="decimal" autocomplete="off"><button type="button" class="linkbtn" id="wdMax">Tümü</button></div></label>
      <label class="field"><span>Alıcı cüzdan adresi (${esc(d.network)})</span><div class="input"><input name="address" autocomplete="off" placeholder="0x…"></div></label>
      <div class="rows" id="wdSum"></div>
      <button class="btn block" type="submit">Çekim talebi oluştur</button>
      <p class="note">Talepler güvenlik kontrolünden sonra gönderilir. O sırada tutar bakiyenizde kilitli görünür.</p></form>`;
    const wd = $("#wdForm");
    const sum = () => {
      const asset = wd.asset.value;
      const fee = +d.withdrawFees[asset];
      const amt = Number(toApi(wd.amount.value || "0"));
      $("#wdSum").innerHTML = `<div><span>Kullanılabilir</span><span class="num">${fmtAmt(S.balances[asset].available)} ${esc(assetName(asset))}</span></div>
        <div><span>Ağ ücreti</span><span class="num">${fmtAmt(fee)} ${esc(assetName(asset))}</span></div>
        <div><span>Bakiyeden düşecek</span><span class="num">${fmtAmt(amt + fee)} ${esc(assetName(asset))}</span></div>`;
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
        toast("Çekim talebiniz alındı.");
        wd.reset();
        await load();
      });
    };
  }

  async function renderHistory() {
    const box = $("#history");
    const statusTag = (s) => ({ pending: `<span class="tag warn">Bekliyor</span>`, approved: `<span class="tag ok">Onaylandı</span>`, sent: `<span class="tag ok">Gönderildi</span>`, rejected: `<span class="tag bad">Reddedildi</span>` })[s];
    if (st.tab === "ledger") {
      const rows = await api("GET", "/api/me/ledger");
      if (!live()) return;
      box.innerHTML = rows.length
        ? `<div class="table-wrap"><table><thead><tr><th>Tarih</th><th>İşlem</th><th>Varlık</th><th class="r">Kullanılabilir</th><th class="r">Kilitli</th></tr></thead><tbody>
          ${rows.map((l) => `<tr><td>${fmtDate(l.created_at)}</td><td>${esc(REASONS[l.reason] ?? l.reason)}</td><td>${esc(assetName(l.asset))}</td>
            <td class="r num ${+l.d_available > 0 ? "up" : +l.d_available < 0 ? "down" : "muted"}">${+l.d_available > 0 ? "+" : ""}${fmt(l.d_available)}</td>
            <td class="r num muted">${+l.d_locked ? (+l.d_locked > 0 ? "+" : "") + fmt(l.d_locked) : ""}</td></tr>`).join("")}</tbody></table></div>`
        : `<div class="empty">Henüz hesap hareketi yok.</div>`;
      return;
    }
    const rows = st.data[st.tab];
    if (!rows.length) {
      box.innerHTML = `<div class="empty">${st.tab === "deposits" ? "Henüz yatırma işleminiz yok." : "Henüz çekim talebiniz yok."}</div>`;
      return;
    }
    box.innerHTML = `<div class="table-wrap"><table><thead><tr><th>Tarih</th><th>Varlık</th><th class="r">Miktar</th><th>${st.tab === "deposits" ? "İşlem hash'i" : "Adres"}</th><th>Durum</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td>${fmtDate(r.created_at)}</td><td>${esc(assetName(r.asset))}</td><td class="r num">${fmtAmt(r.amount)}</td>
        <td><span class="mono-cut" title="${esc(r.tx_hash ?? r.address)}">${esc(st.tab === "deposits" ? r.tx_hash : r.address)}</span></td>
        <td>${statusTag(r.status)}${r.note ? ` <span class="note">${esc(r.note)}</span>` : ""}</td></tr>`).join("")}</tbody></table></div>`;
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
    $("#faucetBox").innerHTML = `<button class="btn ghost" id="faucet">Test USDT al (demo)</button>`;
    $("#faucet").onclick = () => busy($("#faucet"), async () => {
      const r = await api("POST", "/api/wallet/faucet");
      toast(`${fmtAmt(r.amount)} test USDT hesabınıza eklendi.`);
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
  if (S.me.role !== "admin") return (app.innerHTML = `<div class="empty">Bu sayfa için yetkiniz yok.</div>`);
  app.innerHTML = `
    <div class="page-head"><div><h1>Yönetim</h1><p>Talepler, ödül havuzu, stake planları ve kullanıcılar.</p></div><div id="auditTag"></div></div>
    <div class="stat-row" id="stats"></div>
    <div class="admin-grid">
      <div class="panel wide"><div class="panel-h"><h2>Yatırma talepleri</h2></div><div id="deps"></div></div>
      <div class="panel wide"><div class="panel-h"><h2>Çekim talepleri</h2></div><div id="wds"></div></div>
      <div class="panel"><div class="panel-h"><h2>Ödül havuzu</h2></div><div class="panel-b" id="pool"></div></div>
      <div class="panel"><div class="panel-h"><h2>Platform hesapları</h2></div><div id="accounts"></div></div>
      <div class="panel wide"><div class="panel-h"><h2>Stake planları</h2><span class="note">Değişiklikler yalnızca yeni stake'lere uygulanır.</span></div><div id="plans"></div></div>
      <div class="panel wide"><div class="panel-h"><h2>Kullanıcılar</h2></div><div id="users"></div></div>
    </div>`;

  const live = viewGuard();
  async function load() {
    const [ov, req, plans, users] = await Promise.all([
      api("GET", "/api/admin/overview"), api("GET", "/api/admin/requests"), api("GET", "/api/admin/plans"), api("GET", "/api/admin/users"),
    ]);
    if (!live()) return;
    const auditOk = Object.values(ov.audit).every((a) => a.ok);
    $("#auditTag").innerHTML = auditOk ? `<span class="tag ok">Defter tutarlı</span>` : `<span class="tag bad">Defter tutarsız, kontrol edin</span>`;
    $("#stats").innerHTML = [
      ["Kullanıcı", ov.users], ["Bekleyen yatırma", ov.pendingDeposits], ["Bekleyen çekim", ov.pendingWithdrawals],
      ["Aktif stake", ov.activeStakes], ["24s işlem", ov.trades24h],
    ].map(([l, v]) => `<div class="panel stat"><span>${l}</span><b>${fmt(v, 0)}</b></div>`).join("");

    const statusTag = (s) => ({ pending: `<span class="tag warn">Bekliyor</span>`, approved: `<span class="tag ok">Onaylandı</span>`, sent: `<span class="tag ok">Gönderildi</span>`, rejected: `<span class="tag bad">Reddedildi</span>` })[s];
    $("#deps").innerHTML = req.deposits.length
      ? `<div class="table-wrap"><table><thead><tr><th>Tarih</th><th>Kullanıcı</th><th>Varlık</th><th class="r">Miktar</th><th>İşlem hash'i</th><th>Durum</th><th></th></tr></thead><tbody>
        ${req.deposits.map((d) => `<tr><td>${fmtDate(d.created_at)}</td><td>${esc(d.email)}</td><td>${esc(assetName(d.asset))}</td><td class="r num">${fmtAmt(d.amount)}</td>
          <td><span class="mono-cut" title="${esc(d.tx_hash)}">${esc(d.tx_hash)}</span></td><td>${statusTag(d.status)}</td>
          <td class="r">${d.status === "pending" ? `<div class="actions"><button class="btn buy sm" data-dep="${d.id}" data-ok="1">Onayla</button><button class="btn ghost sm" data-dep="${d.id}" data-ok="0">Reddet</button></div>` : ""}</td></tr>`).join("")}
        </tbody></table></div><p class="note pad">Onaylamadan önce işlemi blokzincir gezgininde (ör. BscScan) kontrol edin: alıcı adres, miktar ve onay durumu.</p>`
      : `<div class="empty">Yatırma talebi yok.</div>`;
    $("#wds").innerHTML = req.withdrawals.length
      ? `<div class="table-wrap"><table><thead><tr><th>Tarih</th><th>Kullanıcı</th><th>Varlık</th><th class="r">Miktar</th><th>Adres</th><th>Durum</th><th>Gönderim hash'i</th><th></th></tr></thead><tbody>
        ${req.withdrawals.map((w) => `<tr><td>${fmtDate(w.created_at)}</td><td>${esc(w.email)}</td><td>${esc(assetName(w.asset))}</td><td class="r num">${fmtAmt(w.amount)}</td>
          <td><span class="mono-cut" title="${esc(w.address)}">${esc(w.address)}</span></td><td>${statusTag(w.status)}</td>
          <td>${w.status === "pending" ? `<input class="cell wide" data-txh="${w.id}" placeholder="0x… (gönderdikten sonra)" aria-label="Gönderim hash'i">` : `<span class="mono-cut">${esc(w.tx_hash ?? "")}</span>`}</td>
          <td class="r">${w.status === "pending" ? `<div class="actions"><button class="btn buy sm" data-wd="${w.id}" data-ok="1">Gönderildi</button><button class="btn ghost sm" data-wd="${w.id}" data-ok="0">Reddet</button></div>` : ""}</td></tr>`).join("")}
        </tbody></table></div>`
      : `<div class="empty">Çekim talebi yok.</div>`;

    const a = ov.accounts;
    $("#pool").innerHTML = `
      <div class="rows"><div><span>Havuzdaki ödül</span><span class="num">${fmtAmt(a.rewardPool.TOKEN.available)} ${esc(sym())}</span></div>
        <div><span>Kullanıcıların stake ettiği</span><span class="num">${fmtAmt(a.stakingCustody.TOKEN.available)} ${esc(sym())}</span></div>
        <div><span>Sizin bakiyeniz</span><span class="num">${fmtAmt(S.balances?.TOKEN.available ?? 0)} ${esc(sym())}</span></div></div>
      <div class="inline-form"><label class="field"><span>Miktar (${esc(sym())})</span><div class="input"><input id="poolAmt" inputmode="decimal"></div></label>
        <button class="btn" id="poolFund">Havuza ekle</button><button class="btn ghost" id="poolTake">Havuzdan çek</button></div>
      <p class="note">Havuzdan yalnızca ödül bakiyesi çekilebilir; kullanıcıların stake ettiği tokenler ayrı hesapta tutulur.</p>`;
    $("#accounts").innerHTML = `<div class="table-wrap"><table><thead><tr><th>Hesap</th><th class="r">USDT</th><th class="r">${esc(sym())}</th></tr></thead><tbody>
      <tr><td>İşlem ve çekim ücretleri</td><td class="r num">${fmtAmt(a.fees.USDT.available)}</td><td class="r num">${fmtAmt(a.fees.TOKEN.available)}</td></tr>
      <tr><td>Ödül havuzu</td><td class="r num">${fmtAmt(a.rewardPool.USDT.available)}</td><td class="r num">${fmtAmt(a.rewardPool.TOKEN.available)}</td></tr>
      <tr><td>Stake emaneti</td><td class="r num">${fmtAmt(a.stakingCustody.USDT.available)}</td><td class="r num">${fmtAmt(a.stakingCustody.TOKEN.available)}</td></tr>
      </tbody></table></div>`;

    $("#plans").innerHTML = `<div class="table-wrap"><table><thead><tr><th>Ad</th><th>Günlük %</th><th>Kilit (gün)</th><th>Cayma bedeli %</th><th>En az</th><th>Durum</th><th></th></tr></thead><tbody>
      ${plans.map((p) => `<tr data-plan-row="${p.id}"><td><input class="cell" name="name" value="${esc(p.name)}"></td>
        <td><input class="cell" name="dailyPct" value="${p.dailyPct}" inputmode="decimal"></td><td><input class="cell" name="lockDays" value="${p.lockDays}" inputmode="numeric"></td>
        <td><input class="cell" name="earlyPenaltyPct" value="${p.earlyPenaltyPct}" inputmode="decimal"></td><td><input class="cell" name="minAmount" value="${esc(p.minAmount)}" inputmode="decimal"></td>
        <td>${p.active ? `<span class="tag ok">Açık</span>` : `<span class="tag">Kapalı</span>`}</td>
        <td class="r"><div class="actions"><button class="btn ghost sm" data-save="${p.id}">Kaydet</button><button class="btn ghost sm" data-toggle="${p.id}" data-active="${p.active ? 1 : 0}">${p.active ? "Kapat" : "Aç"}</button></div></td></tr>`).join("")}
      <tr data-plan-row="new"><td><input class="cell" name="name" placeholder="Yeni plan"></td><td><input class="cell" name="dailyPct" placeholder="1" inputmode="decimal"></td>
        <td><input class="cell" name="lockDays" placeholder="60" inputmode="numeric"></td><td><input class="cell" name="earlyPenaltyPct" placeholder="10" inputmode="decimal"></td>
        <td><input class="cell" name="minAmount" placeholder="100" inputmode="decimal"></td><td></td><td class="r"><button class="btn sm" data-save="new">Plan ekle</button></td></tr>
      </tbody></table></div>`;

    $("#users").innerHTML = `<div class="table-wrap"><table><thead><tr><th>#</th><th>Ad</th><th>E-posta</th><th>Rol</th><th>Kayıt</th><th class="r">USDT</th><th class="r">${esc(sym())}</th></tr></thead><tbody>
      ${users.map((u) => `<tr><td class="num">${u.id}</td><td>${esc(u.name)}</td><td>${esc(u.email)}</td><td>${u.role === "admin" ? `<span class="tag">Yönetici</span>` : "Üye"}</td>
        <td>${fmtDate(u.created_at)}</td><td class="r num">${fmtAmt(+u.balances.USDT.available + +u.balances.USDT.locked)}</td><td class="r num">${fmtAmt(+u.balances.TOKEN.available + +u.balances.TOKEN.locked)}</td></tr>`).join("")}
      </tbody></table></div>`;
    bind();
  }

  function bind() {
    $$("[data-dep]", app).forEach((b) => (b.onclick = () => busy(b, async () => {
      await api("POST", `/api/admin/deposits/${b.dataset.dep}`, { approve: b.dataset.ok === "1" });
      toast(b.dataset.ok === "1" ? "Yatırma onaylandı, bakiye eklendi." : "Yatırma reddedildi.");
      await load();
    })));
    $$("[data-wd]", app).forEach((b) => (b.onclick = () => busy(b, async () => {
      const approve = b.dataset.ok === "1";
      const txHash = $(`[data-txh="${b.dataset.wd}"]`).value.trim();
      await api("POST", `/api/admin/withdrawals/${b.dataset.wd}`, { approve, txHash });
      toast(approve ? "Çekim gönderildi olarak işaretlendi." : "Çekim reddedildi, tutar kullanıcıya iade edildi.");
      await load();
    })));
    $("#poolFund").onclick = () => busy($("#poolFund"), async () => {
      await api("POST", "/api/admin/rewards/fund", { amount: toApi($("#poolAmt").value) });
      toast("Ödül havuzuna eklendi.");
      await refreshBalances();
      await load();
    });
    $("#poolTake").onclick = () => busy($("#poolTake"), async () => {
      await api("POST", "/api/admin/rewards/withdraw", { amount: toApi($("#poolAmt").value) });
      toast("Ödül havuzundan çekildi.");
      await refreshBalances();
      await load();
    });
    const rowData = (row) => Object.fromEntries($$("input", row).map((i) => [i.name, i.value.trim().replace(",", ".")]));
    $$("[data-save]", app).forEach((b) => (b.onclick = () => busy(b, async () => {
      const id = b.dataset.save;
      const body = rowData($(`[data-plan-row="${id}"]`));
      if (id === "new") await api("POST", "/api/admin/plans", body);
      else await api("PATCH", `/api/admin/plans/${id}`, body);
      toast(id === "new" ? "Plan eklendi." : "Plan kaydedildi.");
      await load();
    })));
    $$("[data-toggle]", app).forEach((b) => (b.onclick = () => busy(b, async () => {
      await api("PATCH", `/api/admin/plans/${b.dataset.toggle}`, { active: b.dataset.active !== "1" });
      await load();
    })));
  }

  await load();
  every(15000, () => load().catch(() => {}));
}

// ---------------------------------------------------------------- Yönlendirme

// ---------------------------------------------------------------- Zincir (Solana programı, cüzdanla)

let chainLib = null;
function loadChainLib() {
  chainLib ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "/chain.js";
    s.onload = () => resolve(window.MstChain);
    s.onerror = () => { chainLib = null; reject(new Error("Zincir kütüphanesi yüklenemedi. Sayfayı yenileyin.")); };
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
    <div class="page-head"><div><h1>Zincir</h1>
      <p>Solana cüzdanınızla doğrudan MST programıyla işlem yapın. ${esc(sym())} alımda program tarafından basılır, satımda yakılır; kimse elle token basamaz.</p></div>
      <div id="cWallet"></div></div>
    <div class="panel stake-sum" id="cSum"><div><span>Yükleniyor…</span></div></div>
    <div class="chain-grid">
      <div class="stack">
        <div class="panel" id="cTrade"></div>
        <div class="panel"><div class="panel-h"><h2>Yeni stake</h2></div><div class="panel-b" id="cStake"></div></div>
      </div>
      <div class="stack">
        <div class="panel"><div class="panel-h"><h2>Cüzdanım</h2><span class="note" id="cAddr"></span></div><div class="panel-b" id="cBal"></div></div>
        <div class="panel"><div class="panel-h"><h2>Stake'lerim</h2><span class="note" id="cCount"></span></div><div id="cPos"></div></div>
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
      ? `<button class="btn ghost" id="cDisc">Bağlantıyı kes</button>`
      : `<button class="btn" id="cConn">Cüzdan bağla</button>`;
    if (w) $("#cDisc").onclick = async () => { await S.wallet.disconnect?.().catch(() => {}); S.wallet = null; await reload(); };
    else $("#cConn").onclick = () => busy($("#cConn"), connect);
  }

  async function connect() {
    const w = M.findWallet();
    if (!w) {
      toast("Solana cüzdanı bulunamadı. Phantom ya da Solflare eklentisini kurup sayfayı yenileyin.", true);
      return;
    }
    try {
      await w.connect();
    } catch {
      toast("Cüzdan bağlantısı onaylanmadı.", true);
      return;
    }
    S.wallet = w;
    w.on?.("accountChanged", () => router());
    await reload();
  }

  function renderSum() {
    const s = st.state;
    $("#cSum").innerHTML = `
      <div><span>${esc(sym())} fiyatı</span><b>${fmtPrice(s.price)}</b></div>
      <div><span>Toplam arz</span><b>${fmt(U(s.supply), 2, 2)}</b></div>
      <div><span>Kasadaki USDT</span><b>${fmt(U(s.reserve), 2, 2)}</b></div>
      <div><span>Stake edilen</span><b>${fmt(U(s.totalStaked), 2, 2)}</b></div>`;
    $("#cInfo").innerHTML = `Program: <a href="${explorerUrl("address", s.programId)}" target="_blank" rel="noopener">${short(s.programId)}</a>,
      token: <a href="${explorerUrl("address", s.mint)}" target="_blank" rel="noopener">${short(s.mint)}</a>.
      İşlem ücreti %${fmt(s.feeBps / 100, 2)}, kasaya değil ücret hesabına gider.${s.paused ? " <b class=\"down\">Alım ve yeni stake şu an durduruldu; satış ve stake bitirme açık.</b>" : ""}
      ${s.adminRenounced ? " Yönetici yetkisi kalıcı olarak bırakıldı; ayarlar artık değiştirilemez." : ""}`;
  }

  function renderBal() {
    const w = wallet();
    if (!w) {
      $("#cAddr").textContent = "";
      $("#cBal").innerHTML = `<p class="note">İşlem yapmak için Solana cüzdanınızı bağlayın. İşlem ücreti için cüzdanda biraz SOL bulunmalı.</p>`;
      return;
    }
    const a = w.publicKey.toBase58();
    $("#cAddr").innerHTML = `<a href="${explorerUrl("address", a)}" target="_blank" rel="noopener">${short(a)}</a>`;
    const u = st.user;
    $("#cBal").innerHTML = `<div class="rows">
      <div><span>USDT</span><span class="num">${fmtAmt(U(u.usdt))}</span></div>
      <div><span>${esc(sym())}</span><span class="num">${fmtAmt(U(u.mst))}</span></div>
      <div><span>SOL (işlem ücreti)</span><span class="num ${u.sol < 0.005 ? "down" : ""}">${fmt(u.sol, 4)}</span></div></div>
      ${u.sol < 0.005 ? `<p class="note warn">Cüzdanda işlem ücreti için yeterli SOL yok.</p>` : ""}
      ${st.lastSig ? `<p class="note">Son işlem: <a href="${explorerUrl("tx", st.lastSig)}" target="_blank" rel="noopener">${short(st.lastSig)}</a></p>` : ""}`;
  }

  function renderTrade() {
    const s = st.state, w = wallet(), buy = st.side === "buy";
    const avail = w ? (buy ? st.user.usdt : st.user.mst) : 0n;
    $("#cTrade").innerHTML = `
      <div class="tabs" role="tablist">
        <button role="tab" data-cside="buy" aria-selected="${buy}">Al</button>
        <button role="tab" data-cside="sell" aria-selected="${!buy}">Sat</button></div>
      <div class="panel-b">
        <label class="field"><span>${buy ? "Ödeyeceğiniz" : "Satacağınız"}</span><div class="input">
          <input id="cAmt" inputmode="decimal" autocomplete="off" placeholder="0,00"><span class="unit">${buy ? "USDT" : esc(sym())}</span>
          ${w ? `<button type="button" class="linkbtn" id="cMax">Tümü</button>` : ""}</div></label>
        <div class="rows">
          ${w ? `<div><span>Kullanılabilir</span><span class="num">${fmtAmt(U(avail))} ${buy ? "USDT" : esc(sym())}</span></div>` : ""}
          <div><span>Fiyat kayması sınırı</span><span><span class="pcts slip">${[50, 100, 300].map((b) => `<button type="button" data-slip="${b}" aria-pressed="${st.slip === b}">%${fmt(b / 100, 1)}</button>`).join("")}</span></span></div>
        </div>
        <div class="rows" id="cQuote"></div>
        <button class="btn block ${buy ? "buy" : "sell"}" id="cGo" ${!w ? "disabled" : ""}>${!w ? "Önce cüzdan bağlayın" : buy ? `${esc(sym())} al` : `${esc(sym())} sat`}</button>
        <p class="note">${buy ? "Ödediğiniz USDT programın kasasına girer, karşılığında yeni MST basılır ve fiyat yükselir." : "Sattığınız MST yakılır, karşılığı USDT kasadan ödenir ve fiyat düşer."}</p>
      </div>`;
    $$("[data-cside]").forEach((b) => (b.onclick = () => { st.side = b.dataset.cside; renderTrade(); }));
    $$("[data-slip]").forEach((b) => (b.onclick = () => { st.slip = +b.dataset.slip; const v = $("#cAmt").value; renderTrade(); $("#cAmt").value = v; quote(); }));
    if ($("#cMax")) $("#cMax").onclick = () => { $("#cAmt").value = String(U(avail)).replace(".", ","); quote(); };
    $("#cAmt").oninput = quote;
    $("#cGo").onclick = () => busy($("#cGo"), trade);
    quote();
  }

  function calc() {
    const amt = M.toUnits($("#cAmt")?.value);
    if (!amt) return null;
    const minOf = (x) => (x * BigInt(10000 - st.slip)) / 10000n;
    if (st.side === "buy") {
      const q = M.quoteBuy(st.state, amt);
      return { amt, get: q.tokens, fee: q.fee, min: minOf(q.tokens), avg: Number(amt) / Number(q.tokens || 1n) };
    }
    const q = M.quoteSell(st.state, amt);
    if (!q) return { amt, error: "Bu miktar satılamaz." };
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
      <div><span>Alacağınız (tahmini)</span><span class="num">${fmtAmt(U(c.get))} ${buy ? esc(sym()) : "USDT"}</span></div>
      <div><span>En az</span><span class="num">${fmtAmt(U(c.min))} ${buy ? esc(sym()) : "USDT"}</span></div>
      <div><span>Ortalama fiyat</span><span class="num">${fmtPrice(c.avg)} USDT</span></div>
      <div><span>İşlem ücreti</span><span class="num">${fmtAmt(U(c.fee))} USDT</span></div>`;
  }

  async function trade() {
    const c = calc();
    const buy = st.side === "buy";
    if (c && c.amt > (buy ? st.user.usdt : st.user.mst)) return toast("Bakiyeniz yetersiz.", true);
    if (!c || c.error || c.get <= 0n) return toast(c?.error ?? "Geçerli bir miktar girin.", true);
    try {
      st.lastSig = buy ? await client.buy(S.wallet, c.amt, c.min) : await client.sell(S.wallet, c.amt, c.min);
    } catch (e) {
      return toast(client.explain(e), true);
    }
    $("#cAmt").value = "";
    toast(buy ? `${fmtAmt(U(c.get))} ${sym()} civarında token basıldı ve cüzdanınıza geçti.` : `${fmtAmt(U(c.amt))} ${sym()} yakıldı, USDT cüzdanınıza geçti.`);
    await reload();
    if (buy) toast("Aldığınız token'ı aşağıdaki Yeni stake bölümünden stake edebilirsiniz.");
  }

  function renderStake() {
    const s = st.state, w = wallet();
    const plans = s.plans.filter((p) => p.active);
    const box = $("#cStake");
    if (!plans.length) { box.innerHTML = `<div class="empty">Şu an açık stake planı yok.</div>`; return; }
    if (!plans.some((p) => p.index === st.plan)) st.plan = plans[0].index;
    const plan = plans.find((p) => p.index === st.plan);
    box.innerHTML = `
      <div class="plans" role="group" aria-label="Plan seçin">
        ${plans.map((p) => `<button type="button" class="plan" data-cplan="${p.index}" aria-pressed="${p.index === plan.index}">
          <b>${p.lockDays ? `${p.lockDays} gün` : "Esnek"}</b><span class="apr">%${fmt(p.dailyBps / 100, 2)}<i>/gün</i></span>
          <small>${p.lockDays ? `${p.lockDays} gün kilit, erken çıkışta %${fmt(p.penaltyBps / 100, 2)} cayma bedeli` : "Kilitsiz"}. En az ${fmtAmt(U(p.minAmount))} ${esc(sym())}</small></button>`).join("")}
      </div>
      <label class="field"><span>Miktar</span><div class="input"><input id="csAmt" inputmode="decimal" autocomplete="off" placeholder="0,00"><span class="unit">${esc(sym())}</span>
        ${w ? `<button type="button" class="linkbtn" id="csMax">Tümü</button>` : ""}</div></label>
      <div class="rows" id="csEst"></div>
      <button class="btn block" id="csGo" ${!w || s.paused ? "disabled" : ""}>${!w ? "Önce cüzdan bağlayın" : s.paused ? "Yeni stake durduruldu" : "Stake et"}</button>`;
    $$("[data-cplan]", box).forEach((b) => (b.onclick = () => { st.plan = +b.dataset.cplan; renderStake(); }));
    const est = () => {
      const a = M.toUnits($("#csAmt").value) ?? 0n;
      const daily = (a * BigInt(plan.dailyBps)) / 10000n;
      $("#csEst").innerHTML = `
        ${w ? `<div><span>Kullanılabilir</span><span class="num">${fmtAmt(U(st.user.mst))} ${esc(sym())}</span></div>` : ""}
        <div><span>Günlük kazanç</span><span class="num up">${fmtAmt(U(daily))} ${esc(sym())}</span></div>
        ${plan.lockDays ? `<div><span>Vade sonunda kazanç (${plan.lockDays} gün)</span><span class="num up">${fmtAmt(U(daily * BigInt(plan.lockDays)))} ${esc(sym())}</span></div>` : ""}`;
    };
    $("#csAmt").oninput = est;
    if ($("#csMax")) $("#csMax").onclick = () => { $("#csAmt").value = String(U(st.user.mst)).replace(".", ","); est(); };
    $("#csGo").onclick = () => busy($("#csGo"), async () => {
      const a = M.toUnits($("#csAmt").value);
      if (!a) return toast("Geçerli bir miktar girin.", true);
      if (a < plan.minAmount) return toast(`Bu plan için en az ${fmtAmt(U(plan.minAmount))} ${sym()} gerekir.`, true);
      if (a > st.user.mst) return toast("Bakiyeniz yetersiz.", true);
      try {
        st.lastSig = await client.stake(S.wallet, plan.index, a);
      } catch (e) {
        return toast(client.explain(e), true);
      }
      toast(`${fmtAmt(U(a))} ${sym()} stake edildi.`);
      await reload();
    });
    est();
  }

  function renderPositions() {
    const box = $("#cPos"), w = wallet();
    if (!w) { box.innerHTML = `<div class="empty">Stake'lerinizi görmek için cüzdan bağlayın.</div>`; $("#cCount").textContent = ""; return; }
    const ps = st.user.positions;
    $("#cCount").textContent = ps.length ? `${ps.length} aktif` : "";
    if (!ps.length) { box.innerHTML = `<div class="empty">Henüz stake'iniz yok.</div>`; return; }
    const now = nowSec();
    box.innerHTML = ps.map((p) => {
      const locked = now < p.unlockTs;
      const days = Math.ceil((p.unlockTs - now) / 86400);
      return `<div class="stake-card">
        <div class="stake-top"><div><div class="amt num">${fmtAmt(U(p.amount))} ${esc(sym())}</div>
          <span class="note">Günlük %${fmt(p.dailyBps / 100, 2)}. ${fmtDay(p.startTs)} tarihinde başladı</span></div>
          ${locked ? `<span class="tag warn">${days} gün kilitli</span>` : `<span class="tag ok">Vade doldu</span>`}</div>
        <div class="stake-meta">
          <div><span>Biriken ödül</span><b class="live num" data-cpos="${p.address}">${fmt(U(M.pendingReward(p, now)), 6, 6)}</b></div>
          <div><span>Çekilen ödül</span><b class="num">${fmtAmt(U(p.claimed))}</b></div>
          <div><span>Kilit bitişi</span><b>${fmtDay(p.unlockTs)}</b></div></div>
        <div class="stake-actions">
          <button class="btn sm" data-cclaim="wallet" data-addr="${p.address}">Ödülü çek</button>
          <button class="btn sm ghost" data-cclaim="usdt" data-addr="${p.address}">USDT olarak çek</button>
          <button class="btn sm ghost" data-cclaim="compound" data-addr="${p.address}">Stake'e ekle</button>
          <button class="btn sm ghost" data-cun="${p.address}">Stake'i bitir</button></div></div>`;
    }).join("");
    const find = (a) => ps.find((p) => p.address === a);
    $$("[data-cclaim]", box).forEach((b) => (b.onclick = () => busy(b, async () => {
      const p = find(b.dataset.addr);
      const reward = M.pendingReward(p, nowSec());
      if (reward <= 0n) return toast("Çekilecek ödül yok.", true);
      try {
        if (b.dataset.cclaim === "usdt") {
          const q = M.quoteSell(st.state, reward);
          if (!q) return toast("Bu ödül şu an satılamıyor.", true);
          st.lastSig = await client.claimToUsdt(S.wallet, p, reward, (q.out * BigInt(10000 - st.slip)) / 10000n);
          toast(`${fmtAmt(U(reward))} ${sym()} ödül basılıp satıldı, yaklaşık ${fmtAmt(U(q.out))} USDT cüzdanınıza geçti.`);
        } else {
          st.lastSig = await client.claim(S.wallet, p, b.dataset.cclaim === "compound");
          toast(b.dataset.cclaim === "compound" ? `${fmtAmt(U(reward))} ${sym()} ödül stake'inize eklendi.` : `${fmtAmt(U(reward))} ${sym()} ödül cüzdanınıza geçti.`);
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
        ? `<p>Kilit süresi dolmadı. Şimdi çıkarsanız <b class="num">%${fmt(p.penaltyBps / 100, 2)}</b> cayma bedeli kesilip yakılır ve biriken ödül iptal olur.</p>
           <div class="rows"><div><span>Cayma bedeli</span><span class="num down">${fmtAmt(U(penalty))} ${esc(sym())}</span></div>
           <div><span>İptal olacak ödül</span><span class="num down">${fmt(U(reward), 6)} ${esc(sym())}</span></div>
           <div><span>Cüzdanınıza geçecek</span><span class="num">${fmtAmt(U(p.amount - penalty))} ${esc(sym())}</span></div></div>`
        : `<p>Ana paranız ve biriken ödülünüz cüzdanınıza geçecek.</p>
           <div class="rows"><div><span>Ana para</span><span class="num">${fmtAmt(U(p.amount))} ${esc(sym())}</span></div>
           <div><span>Ödül</span><span class="num up">${fmt(U(reward), 6)} ${esc(sym())}</span></div></div>`;
      if (!(await confirmDialog({ title: "Stake'i bitir", body, confirm: locked ? "Cayma bedelini öde ve çık" : "Stake'i bitir", danger: locked }))) return;
      await busy(b, async () => {
        try {
          st.lastSig = await client.unstake(S.wallet, p);
        } catch (e) {
          return toast(client.explain(e), true);
        }
        toast(`${fmtAmt(U(p.amount - penalty))} ${sym()} cüzdanınıza geçti.`);
        await reload();
      });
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
  }

  if (!S.wallet) {
    // Daha önce onay verilmiş cüzdan varsa sessizce bağlan
    const w = M.findWallet();
    if (w) await w.connect({ onlyIfTrusted: true }).then(() => (S.wallet = w)).catch(() => {});
  }
  try {
    await reload();
  } catch (e) {
    $("#cSum").innerHTML = `<div class="empty">Solana ağına ulaşılamadı: ${esc(e.message)}</div>`;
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
    app.innerHTML = `<div class="empty">${esc(e.message)}<button class="btn ghost" id="retry">Tekrar dene</button></div>`;
    $("#retry").onclick = router;
  }
}

(async function boot() {
  try {
    [S.config, { user: S.me }] = await Promise.all([api("GET", "/api/config"), api("GET", "/api/auth/me")]);
    document.title = `${S.config.token.symbol} Stake`;
  } catch {
    $("#app").innerHTML = `<div class="empty">Sunucuya ulaşılamadı. Sayfayı yenileyin.</div>`;
    return;
  }
  window.addEventListener("hashchange", router);
  router();
})();
