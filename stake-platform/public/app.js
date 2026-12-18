"use strict";
// Tek sayfa uygulama: #/giris, #/piyasa, #/stake, #/cuzdan, #/davet, #/yonetim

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

function fmt(v, max = 6, min = 0) {
  const n = Number(v);
  if (v === null || v === undefined || Number.isNaN(n)) return "–";
  return n.toLocaleString(I18N.locale, { minimumFractionDigits: min, maximumFractionDigits: max });
}
/** Fiyatın gösterim basamağı: küçük fiyatlarda (0,0003 gibi) hareket görünsün diye en az 4 anlamlı basamak */
const priceDec = (v) => (v > 0 && v < 0.01 ? Math.min(10, Math.ceil(-Math.log10(v)) + 4) : 6);
const fmtPrice = (v) => (v > 0 && v < 0.01 ? fmt(v, priceDec(v), priceDec(v)) : fmt(v, 6, 4));
const fmtAmt = (v) => fmt(v, 4, 2);
const fmtDate = (t) => new Date(t * 1000).toLocaleString(I18N.locale, { dateStyle: "short", timeStyle: "short" });
const fmtDay = (t) => new Date(t * 1000).toLocaleDateString(I18N.locale, { day: "numeric", month: "long", year: "numeric" });
/** Simülasyon modunda (gerçek blokzincir yok) her sayfanın sol üstünde görünen uyarı */
const simBadge = () => (S.config?.chain?.kind === "sim" ? `<span class="sim-badge" title="${L("Gerçek para ve gerçek token yok; tüm işlemler simülasyondur.", "No real money or real tokens; every transaction is simulated.")}">${L("Bu bir simülasyondur", "This is a simulation")}</span>` : "");
const fmtTime = (t) => new Date(t * 1000).toLocaleString(I18N.locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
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
function confirmDialog({ title, body, confirm, danger = false, onOpen }) {
  const d = $("#dialog");
  d.innerHTML = `<form method="dialog" class="dlg">
    <h2>${esc(title)}</h2>${body}
    <div class="dlg-actions"><button class="btn ghost" value="no">${L("Vazgeç", "Cancel")}</button>
    <button class="btn ${danger ? "sell" : ""}" value="yes">${esc(confirm)}</button></div></form>`;
  d.showModal();
  onOpen?.();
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
  const acct = await api("GET", "/api/me/account");
  S.balances = acct.balances;
  const el = $("#topBal");
  if (el)
    el.innerHTML = `<span>USDT <b class="num">${fmtAmt(acct.balances.USDT.available)}</b></span>
      <span>${esc(sym())} <b class="num">${fmtAmt(acct.balances.MST.available)}</b></span>`;
  return acct;
}

// ---------------------------------------------------------------- Üst çubuk

const brandMark = () => (S.config?.token.logo ? `<img class="brand-logo" src="${esc(S.config.token.logo)}" alt="" width="26" height="26">` : LOGO);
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
applyTheme(savedTheme() || "light");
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
  const links = S.config.setupNeeded ? (S.me.role === "admin" ? [["kurulum", L("Yönetim", "Admin")]] : []) : [
    ["piyasa", L("Piyasa", "Market")],
    ["stake", "Stake"],
    ["cuzdan", L("Cüzdan", "Wallet")],
    ...(S.me.role === "admin" ? [] : [["davet", L("Davet et", "Invite")]]),
    ...(S.me.role === "admin" ? [["yonetim", L("Yönetim", "Admin")]] : []),
  ];
  bar.innerHTML = `<div class="topbar-in">
    <a class="brand" href="#/piyasa">${brandMark()}<span>${esc(sym())}</span></a>${simBadge()}
    <nav class="nav">${links.map(([r, l]) => `<a href="#/${r}" ${r === route ? 'aria-current="page"' : ""}>${l}</a>`).join("")}</nav>
    <div class="top-right">
      <div class="top-bal" id="topBal"></div>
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
  if (params.get("ref")) { try { sessionStorage.setItem("refCode", params.get("ref")); } catch { /* yok */ } }
  let refCode = params.get("ref") || "";
  if (!refCode) { try { refCode = sessionStorage.getItem("refCode") || ""; } catch { /* yok */ } }
  const mode = params.get("mod") === "kayit" || params.get("ref") ? "kayit" : "giris";
  const ps = S.config.presale;
  const psOpen = ps && Date.now() < Date.parse(ps.end);
  app.innerHTML = `<section class="auth">
    <div class="auth-hero"><div class="auth-spot" aria-hidden="true"></div>
      <div class="auth-top"><span class="brand-wrap"><span class="brand">${brandMark()}<span>${esc(sym())}</span></span>${simBadge()}</span>
        <span class="auth-links">${psOpen ? `<a href="/erken-alim">${L("Erken alım haftası", "Early buy week")}</a>` : ""}${I18N.button()}${themeButton()}</span></div>
      <div class="auth-intro">
        <h1>${L(`${esc(sym())} alın, stake edin, ödülünüzü USDT olarak çekin.`, `Buy ${esc(sym())}, stake it, take your rewards in USDT.`)}</h1>
        <p>${L(`${esc(S.config.token.name)} size özel Solana adresinizden alınır ve stake edilir. Ödül saniye saniye birikir; dilediğiniz an USDT olarak çekebilir ya da stake'inize ekleyebilirsiniz.`, `Buy ${esc(S.config.token.name)} from your own Solana address and stake it. Rewards accrue every second; take them in USDT whenever you like, or add them to your stake.`)}</p>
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
          ${mode === "kayit"
            ? `<label class="field"><span>${L("E-posta", "Email")}</span><div class="input"><input class="text" name="email" type="email" autocomplete="email" required></div></label>`
            : `<label class="field"><span>${L("E-posta ya da kullanıcı adı", "Email or username")}</span><div class="input"><input class="text" name="email" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" required></div></label>`}
          <label class="field"><span>${L("Şifre", "Password")}</span><div class="input"><input class="text" name="password" type="password" autocomplete="${mode === "kayit" ? "new-password" : "current-password"}" required></div></label>
          ${mode === "kayit" ? `<p class="note">${L("En az 8 karakter; en az bir harf ve bir rakam.", "At least 8 characters, with a letter and a number.")}</p>
          ${netPickHtml("payoutNetwork")}
          <label class="field"><span>${L("USDT çekim adresiniz", "Your USDT withdrawal address")}</span><div class="input"><input class="text mono" name="payoutAddress" autocomplete="off" spellcheck="false" required placeholder="${(S.config.payoutNetworks || ["SOL"]).length > 1 ? L("Solana, BEP20 (0x…) ya da TRC20 (T…) adresi", "Solana, BEP20 (0x…) or TRC20 (T…) address") : L("Solana cüzdan adresi", "Solana wallet address")}"></div></label>
          ${netWarnHtml()}
          <p class="note">${L("Çekimleriniz yalnızca bu adrese gönderilir, yatırmalarınız da bu adresten tanınır. Kayıttan sonra değiştirilemez; kendi cüzdanınızın adresini dikkatle girin.", "Withdrawals go only to this address, and your deposits are recognised by it. It can't be changed after sign-up, so enter your own wallet's address carefully.")}</p>
          <label class="field"><span>${L("Davet kodu (isteğe bağlı)", "Invite code (optional)")}</span><div class="input"><input class="text" name="refCode" autocomplete="off" maxlength="8" value="${esc(refCode)}" style="text-transform:uppercase"></div></label>` : ""}
          <p class="error-text" id="authErr" hidden></p>
          ${window.stakeDemo ? `<p class="note">${L("Demo: hesaplar yalnızca bu tarayıcıda saklanır. Başka bir telefonda, bilgisayarda ya da tarayıcıda açtıysanız orada yeniden kayıt olun.", "Demo: accounts are stored only in this browser. On another phone, computer or browser, sign up again there.")}</p>` : ""}
          <button class="btn block" type="submit">${mode === "kayit" ? L("Hesap oluştur", "Create account") : L("Giriş yap", "Log in")}</button>
        </form>
      </div>
    </div></div></section>`;
  const hero = $(".auth-hero", app);
  if (window.MstRain) MstRain.mount(hero);
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
    hero.onpointermove = (e) => {
      const r = hero.getBoundingClientRect();
      hero.style.setProperty("--mx", `${e.clientX - r.left}px`);
      hero.style.setProperty("--my", `${e.clientY - r.top}px`);
    };
  $$("[data-mode]", app).forEach((b) => (b.onclick = () => (location.hash = b.dataset.mode === "kayit" ? "#/giris?mod=kayit" : "#/giris")));
  if (mode === "kayit") wireNetPick($("#authForm"), $("#authForm [name=payoutAddress]"), "payoutNetwork");
  $("#authForm").onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const btn = $("button[type=submit]", e.target);
    $("#authErr").hidden = true;
    await busy(btn, async () => {
      try {
        const body = Object.fromEntries(f);
        if (!body.refCode) delete body.refCode;
        if (mode === "kayit") body.payoutNetwork = checkNet(e.target, "payoutNetwork", String(body.payoutAddress || "").trim());
        const { user } = await api("POST", mode === "kayit" ? "/api/auth/register" : "/api/auth/login", body);
        S.me = user;
        try { sessionStorage.removeItem("refCode"); } catch { /* yok */ }
        location.hash = params.get("geri") || "#/piyasa";
      } catch (err) {
        $("#authErr").textContent = err.message + (window.stakeDemo && mode !== "kayit" ? " " + L("Bu hesap bu tarayıcıda açılmamış olabilir; demo hesapları cihazlar arasında paylaşılmaz.", "This account may not have been created in this browser; demo accounts aren't shared between devices.") : "");
        $("#authErr").hidden = false;
      }
    });
  };
  if (S.config.setupNeeded) return;
  try {
    const m = await api("GET", "/api/market");
    const ticker = { last: m.price, changePct: m.change24h * 100 };
    const plans = m.plans.filter((p) => p.active);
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
         <div><dt>${L("Erken çıkış", "Early exit")}</dt><dd>${pct(p.earlyPenaltyPct, 2)} ${L("bedel", "fee")}</dd></div>
         <div><dt>${L("Davet ödülü", "Invite reward")}</dt><dd class="up">${pct(10, 0)}</dd></div>`
      : plans.length
        ? `<div><dt>${L("Plan sayısı", "Plans")}</dt><dd>${plans.length}</dd></div>
           <div><dt>${L("En yüksek günlük ödül", "Highest daily reward")}</dt><dd class="up">${pct(maxDaily, 2)}</dd></div>`
        : "";
  } catch {
    /* tahta verisi yoksa bu alan boş kalır */
  }
}

// ---------------------------------------------------------------- Ortak: zincir ve fiyat

const CV = window.MstCurve;
/** Sunucunun gönderdiği eğri durumu -> BigInt */
const curveState = (m) => ({ reserve: BigInt(m.curve.reserve), supply: BigInt(m.curve.supply), virtualSupply: BigInt(m.curve.virtualSupply), feeBps: m.curve.feeBps, ...(m.curve.poolTokens != null ? { poolTokens: BigInt(m.curve.poolTokens) } : {}) });
const uIn = (text) => CV.toUnits(toApi(text) || "0") ?? 0n;
const uNum = (u) => Number(u) / 1e6;
function txLink(sig) {
  const c = S.config.chain;
  if (!sig || c.kind === "sim") return "";
  const q = c.cluster === "mainnet-beta" ? "" : `?cluster=${encodeURIComponent(c.cluster)}`;
  return `<a href="https://explorer.solana.com/tx/${encodeURIComponent(sig)}${q}" target="_blank" rel="noopener">${L("İşlemi gör", "View transaction")}</a>`;
}
// Kayıtlı USDT adresinin ağı
const NET_NAME = { SOL: "Solana", BSC: "BSC (BEP20)", TRX: "TRON (TRC20)" };
const NET_RE = { SOL: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, BSC: /^0x[0-9a-fA-F]{40}$/, TRX: /^T[1-9A-HJ-NP-Za-km-z]{33}$/ };
const netTag = (n) => (n && NET_NAME[n] ? `<span class="tag net">${NET_NAME[n]}</span>` : "");
function netPickHtml(name) {
  const list = S.config.payoutNetworks || ["SOL"];
  return `<div class="field"><span>${L("USDT adresinizin ağı", "Your USDT address's network")}</span>
    <div class="net-pick" role="radiogroup" aria-label="${L("Ağ", "Network")}">${list.map((k) => `<label class="net-opt"><input type="radio" name="${name}" value="${k}"${list.length === 1 ? " checked" : ""}><span>${NET_NAME[k]}</span></label>`).join("")}</div></div>`;
}
const netWarnHtml = () => `<p class="note warn net-warn">${L("Dikkat: Yalnızca işaretlediğiniz ağdaki USDT adresini girin. Para başka bir ağdan gönderilirse ya da adres başka bir ağa aitse kaybolur ve geri alınamaz. Borsadan çekiyorsanız borsada da aynı ağı seçin.", "Warning: enter a USDT address on the network you selected only. If money is sent over another network, or the address belongs to another network, it's lost and can't be recovered. When withdrawing from an exchange, pick the same network there.")}</p>`;
/** Adres yazılınca biçiminden ağ bulunur ve işaretlenir (üye değiştirebilir). */
function wireNetPick(root, input, name) {
  input.addEventListener("input", () => {
    const v = input.value.trim();
    // TRON adresleri Solana biçimine de uyar: önce TRON ve BSC denenir.
    const k = ["TRX", "BSC", "SOL"].find((n) => NET_RE[n].test(v) && $(`input[name=${name}][value=${n}]`, root));
    if (k) $(`input[name=${name}][value=${k}]`, root).checked = true;
  });
}
function checkNet(root, name, addr) {
  const n = $(`input[name=${name}]:checked`, root)?.value;
  if (!n) throw new Error(L("USDT adresinizin ağını işaretleyin: Solana, BSC (BEP20) ya da TRON (TRC20).", "Select your USDT address's network: Solana, BSC (BEP20) or TRON (TRC20)."));
  if (!NET_RE[n].test(addr)) throw new Error(L(`Bu adres ${NET_NAME[n]} ağına ait görünmüyor. Ağı ya da adresi kontrol edin.`, `This address doesn't look like a ${NET_NAME[n]} address. Check the network or the address.`));
  return n;
}

function addrLink(a) {
  const c = S.config.chain;
  const short = a && a.length > 12 ? `${a.slice(0, 5)}…${a.slice(-5)}` : a ?? "";
  if (!a || c.kind === "sim") return `<span title="${esc(a)}">${esc(short)}</span>`;
  const q = c.cluster === "mainnet-beta" ? "" : `?cluster=${encodeURIComponent(c.cluster)}`;
  return `<a href="https://explorer.solana.com/address/${encodeURIComponent(a)}${q}" target="_blank" rel="noopener" title="${esc(a)}">${esc(short)}</a>`;
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); toast(L("Kopyalandı.", "Copied.")); } catch { toast(L("Kopyalanamadı; elle seçip kopyalayın.", "Couldn't copy; select and copy it manually."), true); }
}
const KIND = {
  buy: () => L("Alım", "Buy"), sell: () => L("Satım", "Sell"), stake: () => "Stake", claim: () => L("Ödül", "Reward"), compound: () => L("Ödül stake'e eklendi", "Reward restaked"),
  claim_usdt: () => L("Ödül USDT olarak", "Reward as USDT"), unstake: () => L("Stake bitti", "Stake ended"), payout: () => L("Çekim gönderildi", "Withdrawal sent"), faucet: () => L("USDT yüklendi", "USDT added"),
  referral: () => L("Referans ödülü (stake)", "Referral reward (staked)"),
  airdrop: () => L("Airdrop (yöneticiden)", "Airdrop (from admin)"),
};

// ---------------------------------------------------------------- Piyasa

const IVS = [[60, () => L("1dk", "1m")], [300, () => L("5dk", "5m")], [900, () => L("15dk", "15m")], [3600, () => L("1s", "1h")], [14400, () => L("4s", "4h")], [86400, () => L("1g", "1D")]];
function makeChart(canvas) {
  const pad2 = (n) => String(n).padStart(2, "0");
  return window.MstChart.create(canvas, {
    mode: "candle", interval: 60,
    fmtPrice: (p) => { const d = Math.max(5, priceDec(p) - 1); return p.toLocaleString(I18N.locale, { minimumFractionDigits: d, maximumFractionDigits: d }); },
    fmtVol: (v) => v.toLocaleString(I18N.locale, { maximumFractionDigits: v < 100 ? 2 : 0 }),
    fmtTime: (t, iv, full) => {
      const d = new Date(t * 1000);
      const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
      const dm = d.toLocaleDateString(I18N.locale, { day: "numeric", month: "short" });
      if (full) return iv >= 86400 ? dm : `${dm} ${hm}`;
      return iv >= 86400 || (d.getHours() === 0 && d.getMinutes() === 0) ? dm : hm;
    },
    labels: { o: L("A", "O"), h: L("Y", "H"), l: L("D", "L"), c: L("K", "C"), vol: L("Hacim", "Vol"), price: "" },
  });
}

/** Emir defteri kademeleri fiyatın büyüklüğüne göre: 0,1 için 0,00001 / 0,0001 / 0,001 */
const obTicks = (p) => { const e = Math.floor(Math.log10(p > 0 ? p : 0.1)) - 3; return [e - 1, e, e + 1].map((k) => +(10 ** k).toPrecision(1)); };
/** Sabit arzlı havuz derinliği (x·y = k): fiyat p iken havuzda √(k/p) token ve √(k·p) USDT bulunur. */
function poolDepth(m, tick, n) {
  const R = Number(m.curve.reserve) / 1e6, T = Number(m.curve.poolTokens) / 1e6;
  if (!(R > 0 && T > 0)) return { asks: [], bids: [], price: 0 };
  const k = R * T, price = R / T;
  const tAt = (p) => Math.sqrt(k / p), rAt = (p) => Math.sqrt(k * p);
  const asks = [], bids = [];
  let p = Math.floor(price / tick + 1e-9) * tick + tick, prev = price, cum = 0;
  for (let i = 0; i < n; i++, p += tick) {
    const usdt = rAt(p) - rAt(prev);
    cum += usdt;
    asks.push({ price: p, mst: tAt(prev) - tAt(p), usdt, cum, cumMst: T - tAt(p) });
    prev = p;
  }
  p = Math.ceil(price / tick - 1e-9) * tick - tick; prev = price; cum = 0;
  for (let i = 0; i < n && p > 0; i++, p -= tick) {
    const usdt = rAt(prev) - rAt(p);
    cum += usdt;
    bids.push({ price: p, mst: tAt(p) - tAt(prev), usdt, cum, cumMst: tAt(p) - T });
    prev = p;
  }
  return { asks, bids, price };
}
/** Eğri derinliği: R(S) = k·S(S+2V), fiyat p(S) = 2k(S+V) doğrusal olduğundan kademe başına arz farkı = Δp / 2k. */
function curveDepth(m, tick, n) {
  if (m.curve.poolTokens != null) return poolDepth(m, tick, n);
  const R = Number(m.curve.reserve) / 1e6, S = Number(m.curve.supply) / 1e6, V = Number(m.curve.virtualSupply) / 1e6;
  if (!(R > 0 && S > 0)) return { asks: [], bids: [], price: 0 };
  const k = R / (S * (S + 2 * V));
  const price = 2 * k * (S + V);
  const sAt = (p) => p / (2 * k) - V;
  const rAt = (s) => k * s * (s + 2 * V);
  const asks = [], bids = [];
  let p = Math.floor(price / tick + 1e-9) * tick + tick, prevS = S, cum = 0;
  for (let i = 0; i < n; i++, p += tick) {
    const s2 = sAt(p);
    const usdt = rAt(s2) - rAt(prevS);
    cum += usdt;
    asks.push({ price: p, mst: s2 - prevS, usdt, cum, cumMst: s2 - S });
    prevS = s2;
  }
  p = Math.ceil(price / tick - 1e-9) * tick - tick; prevS = S; cum = 0;
  for (let i = 0; i < n && p > 0; i++, p -= tick) {
    const s2 = sAt(p);
    if (s2 <= 0) break;
    const usdt = rAt(prevS) - rAt(s2);
    cum += usdt;
    bids.push({ price: p, mst: prevS - s2, usdt, cum, cumMst: S - s2 });
    prevS = s2;
  }
  return { asks, bids, price };
}

async function viewMarket(app, params) {
  const st = { side: params.get("yon") === "sat" ? "sell" : "buy", m: null, acct: null, last: null };
  const live = viewGuard();
  app.innerHTML = `
    <div class="ticker" id="ticker"></div>
    <div class="mk-grid">
      <div class="col book-col">
        <div class="panel ob-panel"><div class="panel-h ob-head"><h2>${L("Emir defteri", "Order book")}</h2>
          <div class="ob-tools"><div class="seg mini ob-view" role="group" aria-label="${L("Görünüm", "View")}">
            <button type="button" data-obv="both" aria-pressed="true" title="${L("Alış ve satış", "Bids and asks")}"><i class="ob-ic both"></i></button><button type="button" data-obv="bid" aria-pressed="false" title="${L("Yalnız alış", "Bids only")}"><i class="ob-ic bid"></i></button><button type="button" data-obv="ask" aria-pressed="false" title="${L("Yalnız satış", "Asks only")}"><i class="ob-ic ask"></i></button></div>
            <select id="obTick" aria-label="${L("Fiyat kademesi", "Price step")}"></select></div></div>
          <div class="book ob"><div class="book-h"><span>${L("Fiyat", "Price")}</span><span>${esc(sym())}</span><span>${L("Toplam", "Total")} USDT</span></div>
          <div id="obAsks" class="ob-side asks"></div><div id="obMid" class="ob-mid"></div><div id="obBids" class="ob-side bids"></div></div>
          <p class="note pad ob-note">${S.config.demoMode && S.config.chain.kind === "sim"
            ? L("Kademeler havuz derinliğinden hesaplanır; demoda miktarlar simüle piyasa yapıcı emirleriyle dalgalanır. Satıra tıklayınca tutar forma gelir, gerçekleşecek tutar alım özetinde yazar. %1 ücret hariç.", "Levels come from the pool's depth; in the demo, sizes move with simulated market-maker orders. Click a row to fill the form; the summary shows what you'd actually get. Excludes the 1% fee.")
            : L("Kademeler programın fiyat eğrisinden hesaplanır: her satır, fiyatı o seviyeye taşıyan alım ya da satım miktarıdır. Satıra tıklayınca tutar forma gelir. %1 ücret hariç.", "Levels are computed from the program's price curve: each row is the buy or sell size that moves the price to that level. Click a row to fill the form. Excludes the 1% fee.")}</p></div>
      </div>
      <div class="col">
        <div class="panel chart-panel"><div class="chart-tools">
          <div class="seg mini" role="group" aria-label="${L("Grafik türü", "Chart type")}"><button type="button" data-mode="candle" aria-pressed="true">${L("Mum", "Candles")}</button><button type="button" data-mode="line" aria-pressed="false">${L("Çizgi", "Line")}</button></div>
          <div class="seg mini" role="group" aria-label="${L("Mum aralığı", "Candle interval")}">${IVS.map(([s, l]) => `<button type="button" data-iv="${s}" aria-pressed="${s === 60}">${l()}</button>`).join("")}</div>
          <div class="zoom" role="group" aria-label="${L("Yakınlaştırma", "Zoom")}"><button type="button" data-zoom="out" aria-label="${L("Uzaklaştır", "Zoom out")}">−</button><button type="button" data-zoom="in" aria-label="${L("Yakınlaştır", "Zoom in")}">+</button><button type="button" data-zoom="reset" aria-label="${L("Sıfırla", "Reset")}">⟲</button><button type="button" class="auto-btn" data-zoom="auto" aria-pressed="true" title="${L("Açıkken fiyat ekseni görünen mumlara göre kendiliğinden ayarlanır. Fiyat ekseninden yukarı-aşağı sürükleyince kapanır.", "When on, the price axis fits the visible candles. Dragging the price axis turns it off.")}">${L("Oto", "Auto")}</button></div>
          </div>
          <div class="chart-box tall"><canvas id="chart" aria-label="${L("Fiyat grafiği", "Price chart")}"></canvas></div>
          ${S.me?.role === "admin" ? `<p class="note pad chart-hint">${L("Tekerlekle ya da iki parmakla yakınlaştırın. Grafiği sürükleyerek geçmişe gidin ya da son mumu ortaya alın. Sağdaki fiyat ekseninden yukarı-aşağı sürükleyerek mumları dikeyde büyütün; Oto kapalıyken grafik dikeyde de kayar. Çift tıklayınca başa döner.", "Zoom with the wheel or two fingers. Drag the chart to go back in time or bring the last candle to the middle. Drag the price axis up or down to stretch candles vertically; with Auto off the chart also moves vertically. Double-click to reset.")}</p>` : ""}
          ${S.me?.role === "admin" ? `<p class="note pad">${S.config.rewardMint
            ? L(`Alım-satımda token basılmaz ve yakılmaz: alımda ${esc(sym())} havuzdan alınır ve fiyat yükselir, satışta havuza döner ve fiyat düşer. Fiyat = kasadaki USDT ÷ havuzdaki ${esc(sym())}. Arz yalnızca stake ve davet ödülleri basıldıkça artar.`, `Nothing is minted or burned on trades: buying takes ${esc(sym())} from the pool and lifts the price; selling returns it and lowers the price. Price = USDT in the vault ÷ ${esc(sym())} in the pool. Supply only grows as staking and invite rewards are minted.`)
            : S.config.fixedSupply
            ? L(`Toplam arz sabittir; token basılmaz ve yakılmaz. Alımda ${esc(sym())} havuzdan alınır ve fiyat yükselir, satışta havuza döner ve fiyat düşer. Fiyat = kasadaki USDT ÷ havuzdaki ${esc(sym())}.`, `Total supply is fixed; nothing is minted or burned. Buying takes ${esc(sym())} from the pool and lifts the price; selling returns it and lowers the price. Price = USDT in the vault ÷ ${esc(sym())} in the pool.`)
            : L(`Fiyatı Solana programındaki formül belirler: alımda ${esc(sym())} basılır ve fiyat yükselir, satımda yakılır ve fiyat düşer. Kasadaki USDT her satışı karşılar.`, `Price comes from the Solana program's formula: buying mints ${esc(sym())} and lifts the price, selling burns it and lowers the price. The vault's USDT covers every sale.`)}</p>` : ""}</div>
        <div class="panel dev-panel" id="devPanel" hidden></div>
        <div class="panel"><div class="panel-h"><h2>${L("İşlemlerim", "My trades")}</h2></div><div id="myTrades"></div></div>
      </div>
      <div class="col form-col">
        <div class="panel"><div class="panel-b" id="orderForm"></div></div>
        <div class="panel"><div class="panel-h"><h2>${L("Son işlemler", "Recent trades")}</h2></div>
          <div class="book"><div class="book-h"><span>${L("Fiyat", "Price")}</span><span>${esc(sym())}</span><span>${L("Saat", "Time")}</span></div><div class="trades-list" id="trades"></div></div></div>
      </div>
    </div>`;

  const bal = (a) => Number(st.acct?.balances[a].available ?? 0);

  function renderTicker() {
    const m = st.m;
    const ch = m.change24h * 100;
    $("#ticker").innerHTML = `
      <div class="t-main"><span class="t-pair">${esc(sym())} / USDT</span><b class="t-last num">${fmtPrice(m.price)}</b><span class="num ${ch >= 0 ? "up" : "down"}">${ch >= 0 ? "+" : ""}${fmt(ch, 2, 2)}%</span></div>
      <div class="t-stat"><span>${L("24s en yüksek", "24h high")}</span><b class="num">${fmtPrice(m.high24h)}</b></div>
      <div class="t-stat"><span>${L("24s en düşük", "24h low")}</span><b class="num">${fmtPrice(m.low24h)}</b></div>
      <div class="t-stat"><span>${L("24s hacim", "24h volume")}</span><b class="num">${fmtAmt(m.volume24h)} USDT</b></div>
      ${S.me?.role !== "admin" ? `<div class="t-stat"><span>${L("24s işlem", "24h trades")}</span><b class="num">${fmt(m.trades24h || 0, 0)}</b></div>` : `<div class="t-stat"><span>${L("Kasadaki USDT", "USDT in vault")}</span><b class="num">${fmtAmt(m.reserve)}</b></div>
      ${m.pool
        ? `<div class="t-stat"><span>${L("Havuzdaki", "In pool")} ${esc(sym())}</span><b class="num">${fmt(m.pool.tokens, 0)}</b></div>
          <div class="t-stat"><span>${m.pool.rewardMint ? L("Toplam arz", "Total supply") : L("Toplam arz (sabit)", "Total supply (fixed)")}</span><b class="num">${fmt(m.supply, 0)}</b></div>`
        : `<div class="t-stat"><span>${L("Dolaşımdaki", "Supply")} ${esc(sym())}</span><b class="num">${fmt(m.supply, 0)}</b></div>`}`}`;
  }

  let chart = null;
  function renderChart() {
    if (!chart) { chart = makeChart($("#chart")); chart.onAuto((v) => { const b = $("[data-zoom=auto]"); if (b) b.setAttribute("aria-pressed", v); }); }
    chart.setData(st.m.history, st.m.price, st.m.now);
  }

  let seenTrade = null;
  function renderTrades() {
    const t = st.m.trades;
    const key = (x) => `${x.t}|${x.price}|${x.mst}`;
    const idx = seenTrade === null ? 0 : t.findIndex((x) => key(x) === seenTrade);
    const newCount = idx === -1 ? t.length : idx;
    seenTrade = t.length ? key(t[0]) : seenTrade;
    $("#trades").innerHTML = t.length
      ? t.map((x, i) => `<div class="tr ${x.side}${i < newCount ? " fresh" : ""}"><span class="num">${fmtPrice(x.price)}</span><span class="num">${fmtAmt(x.mst)}</span><span>${new Date(x.t * 1000).toLocaleTimeString(I18N.locale, { hour: "2-digit", minute: "2-digit" })}</span></div>`).join("")
      : `<div class="empty">${L("Henüz işlem yok.", "No trades yet.")}</div>`;
  }

  const ob = { view: "both", tick: 0.0001, prev: null, scale: null, noise: new Map(), key: "" };
  // Demo: kademe miktarları simüle piyasa yapıcı emirleriyle dalgalanır (gerçek sitede yalnızca havuz derinliği gösterilir).
  const obJitter = () => S.config.demoMode && S.config.chain.kind === "sim";
  function noiseAt(price) {
    const k = price.toPrecision(10);
    let f = ob.noise.get(k) ?? 0.5 + Math.random();
    if (f > 2.2) f *= 0.8; // büyük emir duvarı yavaşça erir
    else f = Math.min(2.2, Math.max(0.12, f * (1 + (Math.random() - 0.5) * 0.8)));
    if (Math.random() < 0.14) f = 0.12 + Math.random() * 1.9; // emir eklenir / çekilir
    if (Math.random() < 0.015) f = 3 + Math.random() * 3; // arada bir büyük emir (duvar)
    ob.noise.set(k, f);
    return f;
  }
  function renderBook() {
    // Kademeler fiyatın büyüklüğüne göre seçilir (fiyat basamak değiştirirse yenilenir)
    const ticks = obTicks(st.m.price);
    if (ob.scale !== ticks[1]) {
      ob.scale = ob.tick = ticks[1];
      $("#obTick").innerHTML = ticks.map((t) => `<option value="${t}"${t === ob.tick ? " selected" : ""}>${fmt(t, 12, 0)}</option>`).join("");
    }
    const narrow = window.matchMedia("(max-width: 900px)").matches;
    const n = ob.view === "both" ? (narrow ? 7 : 12) : (narrow ? 14 : 24);
    const d = curveDepth(st.m, ob.tick, n);
    if (obJitter()) {
      // Her kademe miktarı dalgalanır; birikimli toplamlar yeniden hesaplanır.
      for (const side of [d.asks, d.bids]) {
        let cum = 0, cumMst = 0;
        for (const x of side) { const f = noiseAt(x.price); x.mst *= f; cumMst += x.mst; cum += x.mst * x.price; x.cum = cum; x.cumMst = cumMst; }
      }
    }
    const dec = Math.max(0, Math.round(-Math.log10(ob.tick)));
    const fp = (v) => fmt(v, dec, dec);
    const max = Math.max(d.asks.at(-1)?.cum || 0, d.bids.at(-1)?.cum || 0) || 1;
    const row = (x, side) => `<div class="book-row ${side}" role="button" tabindex="0" data-ob="${side}" data-usdt="${x.cum}" data-mst="${x.cumMst}" data-q="${x.mst}"><i class="bar" style="width:${Math.min(100, (x.cum / max) * 100).toFixed(1)}%"></i><span class="num">${fp(x.price)}</span><span class="num">${fmt(x.mst, 2, 2)}</span><span class="num">${fmt(x.cum, 2, 2)}</span></div>`;
    const asks = ob.view === "bid" ? [] : d.asks.slice().reverse(), bids = ob.view === "ask" ? [] : d.bids;
    const key = `${ob.view}|${ob.tick}|${n}|${asks.map((x) => x.price).join(",")}|${bids.map((x) => x.price).join(",")}`;
    if (key !== ob.key) {
      $("#obAsks").innerHTML = asks.map((x) => row(x, "ask")).join("");
      $("#obBids").innerHTML = bids.map((x) => row(x, "bid")).join("");
      ob.key = key;
    } else {
      // Kademeler aynı: satırlar yerinde güncellenir, değişen miktar kısa süre yanıp söner, çubuk kayarak uzar/kısalır.
      const upd = (el, list) => [...el.children].forEach((r, i) => {
        const x = list[i]; if (!x) return;
        const old = +r.dataset.q, ch = old ? Math.abs(x.mst / old - 1) : 1;
        r.dataset.usdt = x.cum; r.dataset.mst = x.cumMst; r.dataset.q = x.mst;
        r.querySelector(".bar").style.width = `${Math.min(100, (x.cum / max) * 100).toFixed(1)}%`;
        const sp = r.querySelectorAll("span");
        sp[1].textContent = fmt(x.mst, 2, 2); sp[2].textContent = fmt(x.cum, 2, 2);
        if (ch > 0.02) { r.classList.remove("chg"); void r.offsetWidth; r.classList.add("chg"); }
      });
      upd($("#obAsks"), asks); upd($("#obBids"), bids);
    }
    const dir = ob.prev == null || d.price === ob.prev ? "" : d.price > ob.prev ? "up" : "down";
    $("#obMid").innerHTML = `<b class="num ${dir || (st.m.change24h >= 0 ? "up" : "down")}${dir ? " flash-" + dir : ""}">${fmtPrice(d.price)}</b><span class="arrow ${dir}">${dir === "up" ? "▲" : dir === "down" ? "▼" : ""}</span><span class="ob-spread">${L("Kademe", "Step")} ${fp(ob.tick)}</span>`;
    ob.prev = d.price;
    $$("[data-ob]", app).forEach((r) => {
      const pick = () => {
        const buy = r.dataset.ob === "ask";
        st.side = buy ? "buy" : "sell"; st.last = null; renderForm();
        const fee = (st.m.curve.feeBps || 0) / 10000;
        $("#fAmt").value = inNum(toApi(buy ? Number(r.dataset.usdt) / (1 - fee) : Number(r.dataset.mst), buy ? 2 : 6));
        summary();
        $("#fAmt").focus({ preventScroll: true });
        if (narrow) $("#orderForm").scrollIntoView({ behavior: "smooth", block: "center" });
      };
      r.onclick = pick;
      r.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } };
    });
  }

  function renderDev() {
    const d = st.m.dev, el = $("#devPanel");
    if (!d || !el || S.me?.role !== "admin") return; // geliştirici payı yalnızca yöneticiye görünür
    el.hidden = false;
    const days = Math.max(0, Math.ceil((d.unlockTs - st.m.now) / 86400));
    el.innerHTML = `<div class="panel-h"><h2>${L("Geliştirici payı", "Developer allocation")}</h2><span class="tag">${d.released ? L("Basıldı", "Minted") : L(`${days} gün kilitli`, `Locked ${days} days`)}</span></div>
      <div class="panel-b"><div class="rows">
        <div><span>${L("Pay", "Allocation")}</span><span class="num">${fmtAmt(d.amount)} ${esc(sym())}</span></div>
        <div><span>${L("Kilit boyunca ödül", "Reward over the lock")} (${L("günlük", "daily")} ${pct(d.dailyPct, 0)})</span><span class="num">${fmtAmt(d.reward)} ${esc(sym())}</span></div>
        <div><span>${L("Kilit açılınca basılacak", "Minted when unlocked")}</span><b class="num">${fmtAmt(d.total)} ${esc(sym())}</b></div>
        <div><span>${L("Açılış", "Unlocks")}</span><span>${fmtDay(d.unlockTs)}</span></div>
        <div><span>${L("Cüzdan", "Wallet")}</span><code class="wrap">${esc(d.wallet)}</code></div></div>
        <p class="note">${L("Kilit açılınca bu tokenler basılır ve arz artar; satılırlarsa fiyat düşer. Kurallar Solana programında, herkes doğrulayabilir.", "When unlocked these tokens are minted and supply grows; if sold, the price falls. The rules live in the Solana program for anyone to verify.")}</p></div>`;
  }

  async function renderMine() {
    const h = await api("GET", "/api/me/history");
    if (!live()) return;
    const rows = h.activity.filter((a) => ["buy", "sell", "claim_usdt"].includes(a.kind)).slice(0, 15);
    $("#myTrades").innerHTML = rows.length
      ? `<div class="table-wrap"><table><thead><tr><th>${L("Tarih", "Date")}</th><th>${L("İşlem", "Type")}</th><th class="r">USDT</th><th class="r">${esc(sym())}</th><th class="r">${L("Fiyat (sonra)", "Price (after)")}</th><th></th></tr></thead><tbody>
        ${rows.map((a) => `<tr><td>${fmtDate(a.created_at)}</td><td class="${a.kind === "buy" ? "up" : "down"}">${KIND[a.kind]()}</td><td class="r num">${a.kind === "buy" ? "−" : "+"}${fmtAmt(a.usdt)}</td>
          <td class="r num">${a.kind === "buy" ? "+" : "−"}${fmtAmt(a.mst)}</td><td class="r num">${fmtPrice(a.price)}</td><td class="r">${txLink(a.signature)}</td></tr>`).join("")}</tbody></table></div>`
      : `<div class="empty">${L("Henüz alım ya da satım yapmadınız.", "You haven't bought or sold yet.")}</div>`;
  }

  function renderForm() {
    const buy = st.side === "buy";
    const unit = buy ? "USDT" : esc(sym());
    const avail = buy ? bal("USDT") : bal("MST");
    $("#orderForm").innerHTML = `
      <div class="seg side" role="group" aria-label="${L("Al veya sat", "Buy or sell")}">
        <button type="button" data-side="buy" aria-pressed="${buy}">${L("Al", "Buy")}</button>
        <button type="button" data-side="sell" aria-pressed="${!buy}">${L("Sat", "Sell")}</button>
      </div>
      <div class="rows"><div><span>${L("Kullanılabilir", "Available")}</span><span class="num">${fmtAmt(avail)} ${unit}</span></div></div>
      <label class="field"><span>${buy ? L("Ödeyeceğiniz", "You pay") : L("Satacağınız", "You sell")}</span><div class="input"><input id="fAmt" inputmode="decimal" autocomplete="off" placeholder="${L("0,00", "0.00")}"><span class="unit">${unit}</span></div></label>
      <div class="pcts">${[25, 50, 75, 100].map((p) => `<button type="button" data-pct="${p}">${pct(p, 0)}</button>`).join("")}</div>
      <div class="rows" id="fSummary"></div>
      <button class="btn block ${buy ? "buy" : "sell"}" id="fSubmit">${buy ? L(`${esc(sym())} al`, `Buy ${esc(sym())}`) : L(`${esc(sym())} sat`, `Sell ${esc(sym())}`)}</button>
      ${buy && avail === 0 ? `<p class="note">${L("Bakiyenizde USDT yok. ", "You have no USDT. ")}<a href="#/cuzdan">${L("Cüzdan ekranındaki adresinize USDT gönderin.", "Send USDT to your address on the Wallet page.")}</a></p>` : ""}
      <div id="fResult"></div>`;
    $$("[data-side]", $("#orderForm")).forEach((b) => (b.onclick = () => { st.side = b.dataset.side; st.last = null; renderForm(); }));
    $("#fAmt").oninput = summary;
    $$("[data-pct]", $("#orderForm")).forEach((b) => (b.onclick = () => { $("#fAmt").value = inNum(toApi(avail * (+b.dataset.pct / 100), buy ? 2 : 6)); summary(); }));
    $("#fSubmit").onclick = submit;
    summary();
    if (st.last) showResult(st.last);
  }

  function summary() {
    const buy = st.side === "buy";
    const amt = uIn($("#fAmt").value);
    const cs = curveState(st.m);
    const slip = S.config.slippagePct;
    let rows = "";
    if (amt > 0n) {
      if (buy) {
        const q = CV.quoteBuy(cs, amt);
        const after = CV.priceOf(CV.afterBuy(cs, amt));
        rows = `<div><span>${L("Alacağınız", "You get")}</span><b class="num">≈ ${fmtAmt(uNum(q.tokens))} ${esc(sym())}</b></div>
          <div><span>${L("Ortalama fiyat", "Average price")}</span><span class="num">${q.tokens > 0n ? fmtPrice(uNum(amt - q.fee) / uNum(q.tokens)) : "–"}</span></div>
          <div><span>${L("Alımdan sonra fiyat", "Price after")}</span><span class="num up">${fmtPrice(after)}</span></div>
          <div><span>${L("İşlem ücreti", "Fee")} (${pct(cs.feeBps / 100, 2)})</span><span class="num">${fmtAmt(uNum(q.fee))} USDT</span></div>`;
      } else {
        const q = CV.quoteSell(cs, amt);
        rows = q
          ? `<div><span>${L("Alacağınız", "You get")}</span><b class="num">≈ ${fmtAmt(uNum(q.out))} USDT</b></div>
            <div><span>${L("Ortalama fiyat", "Average price")}</span><span class="num">${fmtPrice(uNum(q.gross) / uNum(amt))}</span></div>
            <div><span>${L("Satıştan sonra fiyat", "Price after")}</span><span class="num down">${fmtPrice(CV.priceOf(CV.afterSell(cs, amt)))}</span></div>
            <div><span>${L("İşlem ücreti", "Fee")} (${pct(cs.feeBps / 100, 2)})</span><span class="num">${fmtAmt(uNum(q.fee))} USDT</span></div>`
          : `<div><span class="down">${L("Bu miktar kasadan karşılanamaz.", "The vault can't cover this amount.")}</span></div>`;
      }
      rows += `<div><span>${L("Fiyat kayması sınırı", "Max. price slippage")}</span><span>${pct(slip, 2)}</span></div>`;
    }
    $("#fSummary").innerHTML = rows;
  }

  function showResult(r) {
    $("#fResult").innerHTML = r.side === "buy"
      ? `<div class="success"><div>${L("", "You bought ")}<b class="num">${fmtAmt(r.received)} ${esc(sym())}</b>${L(" aldınız. Yeni fiyat ", ". New price ")}<span class="num">${fmtPrice(r.price)}</span> USDT.</div>
        <div class="note">${L("Stake ederek her gün ödül kazanmaya başlayabilirsiniz.", "Stake it to start earning rewards every day.")} ${txLink(r.signature)}</div>
        <a class="btn buy block" href="#/stake?miktar=${encodeURIComponent(r.received)}">${L("Stake ekranına geç", "Go to staking")}</a></div>`
      : `<div class="success"><div><b class="num">${fmtAmt(r.sold)} ${esc(sym())}</b> ${L("sattınız;", "sold;")} <b class="num">${fmtAmt(r.received)} USDT</b> ${L("adresinize geçti.", "added to your address.")}</div><div class="note">${txLink(r.signature)}</div></div>`;
  }

  async function submit() {
    const buy = st.side === "buy";
    const v = toApi($("#fAmt").value);
    if (!v || Number(v) <= 0) return toast(L("Bir tutar girin.", "Enter an amount."), true);
    await busy($("#fSubmit"), async () => {
      const r = await api("POST", buy ? "/api/trade/buy" : "/api/trade/sell", buy ? { usdt: v } : { mst: v });
      st.last = { ...r, side: st.side };
      $("#fAmt").value = "";
      toast(buy ? L(`${fmtAmt(r.received)} ${sym()} aldınız.`, `You bought ${fmtAmt(r.received)} ${sym()}.`) : L(`${fmtAmt(r.received)} USDT adresinize geçti.`, `${fmtAmt(r.received)} USDT added to your address.`));
      await load();
    });
  }

  async function load() {
    const [m, acct] = await Promise.all([api("GET", "/api/market"), refreshBalances()]);
    if (!live()) return;
    st.m = m; st.acct = acct;
    renderTicker(); renderChart(); renderTrades(); renderBook(); renderDev();
    const typed = $("#fAmt")?.value;
    renderForm();
    if (typed) { $("#fAmt").value = typed; summary(); }
    renderMine().catch(() => {});
  }

  $$("[data-obv]", app).forEach((b) => (b.onclick = () => {
    $$("[data-obv]", app).forEach((x) => x.setAttribute("aria-pressed", x === b));
    ob.view = b.dataset.obv; renderBook();
  }));
  $("#obTick").onchange = (e) => { ob.tick = +e.target.value; renderBook(); };
  $$("[data-mode]", app).forEach((b) => (b.onclick = () => {
    $$("[data-mode]", app).forEach((x) => x.setAttribute("aria-pressed", x === b));
    chart?.setMode(b.dataset.mode);
  }));
  $$("[data-iv]", app).forEach((b) => (b.onclick = () => {
    $$("[data-iv]", app).forEach((x) => x.setAttribute("aria-pressed", x === b));
    chart?.setInterval(+b.dataset.iv);
  }));
  $$("[data-zoom]", app).forEach((b) => (b.onclick = () => {
    const z = b.dataset.zoom;
    if (z === "reset") chart?.reset(); else if (z === "auto") chart?.setAuto(!chart.auto); else chart?.zoom(z === "in" ? 1 / 1.3 : 1.3);
  }));
  await load();
  const onResize = () => chart?.render();
  window.addEventListener("resize", onResize);
  S.timers.push({ clear: () => window.removeEventListener("resize", onResize) });
  every(450, () => { if (obJitter() && live()) renderBook(); });
  every(3000, async () => {
    const m = await api("GET", "/api/market").catch(() => null);
    if (!m || !live()) return;
    const prev = st.m.price;
    st.m = m; renderTicker(); renderChart(); renderTrades(); renderBook(); summary();
    if (m.price !== prev) {
      const el = $("#ticker .t-last");
      el?.classList.add(m.price > prev ? "flash-up" : "flash-down");
    }
  });
}

// ---------------------------------------------------------------- Stake

function inviteStrip() {
  if (S.me.role === "admin") return "";
  return `<a class="invite-strip" href="#/davet"><b>${L("Davet edin, %10 kazanın", "Invite friends, earn 10%")}</b><span>${L(`Davet ettiğiniz kişinin ilk alımının %10'u kadar ${esc(sym())} sizin adınıza stake edilir.`, `10% of the ${esc(sym())} your friend buys first is staked in your name.`)}</span><span class="go">${L("Davet bağlantınızı alın", "Get your invite link")}</span></a>`;
}

async function viewStake(app, params) {
  const st = { plan: 0, m: null, acct: null, at: 0 };
  const live = viewGuard();
  app.innerHTML = `
    <div class="page-head"><div><h1>Stake</h1><p>${S.config.rewardMint
      ? L(`${esc(sym())} stake edin; ödülünüz her saniye birikir ve çektiğinizde yeni basılır.`, `Stake ${esc(sym())}; your reward grows every second and is newly minted when you claim it.`)
      : S.config.fixedSupply
      ? L(`${esc(sym())} stake edin; ödülünüz her saniye birikir ve ödül deposundan ödenir.`, `Stake ${esc(sym())}; your reward grows every second and is paid from the reward reserve.`)
      : L(`${esc(sym())} stake edin; ödülünüz her saniye birikir ve Solana programı tarafından basılır.`, `Stake ${esc(sym())}; your reward grows every second and is minted by the Solana program.`)}</p></div></div>
    ${inviteStrip()}
    <div class="panel stake-sum" id="sum"></div>
    <div id="devSlot"></div>
    <div class="stake-grid">
      <div class="panel"><div class="panel-h"><h2>${L("Yeni stake", "New stake")}</h2></div><div class="panel-b" id="newStake"></div></div>
      <div class="panel"><div class="panel-h"><h2>${L("Stake'lerim", "My stakes")}</h2><span class="note" id="activeCount"></span></div><div id="myStakes"></div></div>
    </div>`;

  const elapsed = () => (Date.now() - st.at) / 1000;
  const liveReward = (p) => {
    const t = elapsed();
    const end = p.matured ? 0 : Math.min(t, Math.max(0, p.unlockAt - st.acct.now));
    return +p.pendingReward + p.rewardPerSecond * end;
  };

  // Ödüllerin USDT karşılığı: o anki piyasa fiyatıyla (fiyat değiştikçe değişir).
  const px = () => +st.m?.price || 0;
  const usd = (tokens) => `≈ ${fmt(tokens * px(), 2, 2)} USDT`;
  function renderSummary() {
    const s = st.acct.staking;
    const daily = s.positions.filter((p) => !p.matured).reduce((a, p) => a + +p.dailyReward, 0);
    const acc = st.acct.staking.positions.reduce((a, p) => a + liveReward(p), 0);
    $("#sum").innerHTML = `
      <div><span>${L("Toplam stake", "Total staked")}</span><b>${fmtAmt(s.staked)}</b><small class="usd">${usd(+s.staked)}</small></div>
      <div><span>${L("Biriken ödül", "Accrued reward")}</span><b class="up" id="liveTotal">${fmt(acc, 6, 6)}</b><small class="usd" id="liveTotalUsd">${usd(acc)}</small></div>
      <div><span>${L("Günlük ödül", "Daily reward")}</span><b>${fmtAmt(daily)}</b><small class="usd">${usd(daily)} ${L("/ gün", "/ day")}</small></div>
      <div><span>${L("Cüzdandaki", "In wallet")} ${esc(sym())}</span><b>${fmtAmt(st.acct.balances.MST.available)}</b></div>`;
  }

  function renderNew() {
    const box = $("#newStake");
    const plans = st.m.plans.filter((p) => p.active);
    const avail = st.acct.balances.MST.available;
    if (!plans.length) return (box.innerHTML = `<div class="empty">${L("Şu an açık stake planı yok.", "There are no open staking plans right now.")}</div>`);
    const plan = plans.find((p) => p.index === st.plan) ?? plans[0];
    st.plan = plan.index;
    box.innerHTML = `
      <div class="plans" role="group" aria-label="${L("Plan seçin", "Choose a plan")}">
        ${plans.map((p) => `<button type="button" class="plan" data-plan="${p.index}" aria-pressed="${p.index === plan.index}">
          <b>${p.lockDays ? L(`${p.lockDays} gün`, `${p.lockDays} days`) : L("Esnek", "Flexible")}</b><span class="apr">${pct(p.dailyPct, 2)}<i>${L("/gün", "/day")}</i></span>
          <small>${p.lockDays ? L(`${p.lockDays} gün kilit; vadeden önce çıkışta ${pct(p.earlyPenaltyPct, 2)} cayma bedeli, ödül ödenmez`, `${p.lockDays}-day lock; leaving early costs ${pct(p.earlyPenaltyPct, 2)} and forfeits the reward`) : L("Kilitsiz", "No lock")}. ${L("En az", "Min.")} ${fmtAmt(p.minAmount)} ${esc(sym())}</small>
        </button>`).join("")}
      </div>
      <label class="field"><span>${L("Miktar", "Amount")}</span><div class="input"><input id="sAmount" inputmode="decimal" autocomplete="off" placeholder="${L("0,00", "0.00")}" value="${esc(params.get("miktar") ? inNum(params.get("miktar")) : "")}"><span class="unit">${esc(sym())}</span>
        <button type="button" class="linkbtn" id="sMax">${L("Tümü", "Max")}</button></div></label>
      <div class="rows"><div><span>${L("Kullanılabilir", "Available")}</span><span class="num">${fmtAmt(avail)} ${esc(sym())}</span></div></div>
      <div class="rows" id="sEst"></div>
      <button class="btn block" id="sSubmit">${L("Stake et", "Stake")}</button>
      ${+avail === 0 ? `<p class="note">${L(`Cüzdanınızda ${esc(sym())} yok.`, `You have no ${esc(sym())}.`)} <a href="#/piyasa">${L("Piyasa ekranından alın.", "Buy some on the Market page.")}</a></p>` : ""}`;
    $$("[data-plan]", box).forEach((b) => (b.onclick = () => { st.plan = +b.dataset.plan; const v = $("#sAmount").value; renderNew(); $("#sAmount").value = v; est(); }));
    $("#sMax").onclick = () => { $("#sAmount").value = inNum(toApi(avail)); est(); };
    $("#sAmount").oninput = est;
    $("#sSubmit").onclick = () => busy($("#sSubmit"), async () => {
      const amount = toApi($("#sAmount").value);
      await api("POST", "/api/staking", { planIndex: plan.index, amount });
      toast(L(`${fmtAmt(amount)} ${sym()} stake edildi.`, `${fmtAmt(amount)} ${sym()} staked.`));
      history.replaceState(null, "", "#/stake");
      params.delete("miktar");
      await reload();
    });
    est();
  }

  function est() {
    const plan = st.m.plans.find((p) => p.index === st.plan);
    const amt = Number(toApi($("#sAmount").value || "0"));
    const daily = (amt * plan.dailyPct) / 100;
    $("#sEst").innerHTML = `
      <div><span>${L("Günlük kazanç", "Daily earnings")}</span><span class="num up">${fmt(daily, 4, 2)} ${esc(sym())} <small class="dim">${usd(daily)}</small></span></div>
      ${plan.lockDays ? `<div><span>${L(`Vade sonunda kazanç (${plan.lockDays} gün)`, `Earnings at maturity (${plan.lockDays} days)`)}</span><span class="num">${fmtAmt(daily * plan.lockDays)} ${esc(sym())} <small class="dim">${usd(daily * plan.lockDays)}</small></span></div>
      <div><span>${L("Vade", "Matures")}</span><span>${fmtDay(Date.now() / 1000 + plan.lockDays * 86400)}</span></div>` : ""}`;
  }

  function renderStakes() {
    const box = $("#myStakes");
    const ps = st.acct.staking.positions;
    $("#activeCount").textContent = ps.length ? L(`${ps.length} stake`, `${ps.length} active`) : "";
    if (!ps.length) return (box.innerHTML = `<div class="empty">${L("Henüz stake'iniz yok. Soldan bir plan seçip başlayın.", "You have no stakes yet. Pick a plan to start.")}</div>`);
    box.innerHTML = ps.map((p, i) => {
      const left = Math.ceil((p.unlockAt - Date.now() / 1000) / 86400);
      return `<div class="stake-card">
        <div class="stake-top"><div><div class="amt">${fmtAmt(p.amount)} ${esc(sym())}</div>
          <span class="note">${L("Günlük", "Daily")} ${pct(p.dailyPct, 2)} = ${fmtAmt(p.dailyReward)} ${esc(sym())} (${usd(+p.dailyReward)}). ${L(`${fmtDay(p.startedAt)} tarihinde başladı`, `Started ${fmtDay(p.startedAt)}`)}</span></div>
          <span class="tags">${p.referral ? `<span class="tag">${L("Referans ödülü", "Referral reward")}</span>` : ""}${p.matured ? `<span class="tag ok">${L("Vade doldu", "Matured")}</span>` : `<span class="tag warn">${L(`${left} gün kaldı`, `${left} days left`)}</span>`}</span></div>
        <div class="stake-meta">
          <div><span>${L("Biriken ödül", "Accrued reward")}</span><b class="live" data-live="${i}">${fmt(liveReward(p), 6, 6)}</b><small class="dim" data-live-usd="${i}">${usd(liveReward(p))}</small></div>
          <div><span>${L("Çekilen ödül", "Claimed reward")}</span><b>${fmtAmt(p.claimed)}</b></div>
          <div><span>${L("Vade", "Matures")}</span><b>${fmtDay(p.unlockAt)}</b></div>
        </div>
        <div class="stake-actions">
          <button class="btn sm" data-claim="token" data-i="${i}">${L("Ödülü çek", "Claim reward")}</button>
          <button class="btn ghost sm" data-claim="usdt" data-i="${i}">${L("USDT olarak çek", "Claim as USDT")}</button>
          <button class="btn ghost sm" data-claim="compound" data-i="${i}">${L("Stake'e ekle", "Add to stake")}</button>
          ${p.canUnstake ? `<button class="btn ghost sm" data-unstake="${i}">${L("Stake'i bitir", "End stake")}</button>` : `<span class="note">${L("Referans ödülü vade dolmadan bozdurulamaz.", "A referral reward can't be ended before it matures.")}</span>`}
        </div></div>`;
    }).join("");

    $$("[data-claim]", box).forEach((b) => (b.onclick = () => busy(b, async () => {
      const p = ps[+b.dataset.i];
      const r = await api("POST", `/api/staking/${encodeURIComponent(p.address)}/claim`, { mode: b.dataset.claim });
      if (r.mode === "usdt") toast(L(`${fmtAmt(r.reward)} ${sym()} ödül satıldı; ${fmtAmt(r.received)} USDT adresinize geçti.`, `${fmtAmt(r.reward)} ${sym()} reward sold; ${fmtAmt(r.received)} USDT added to your address.`));
      else if (r.mode === "compound") toast(L(`${fmtAmt(r.reward)} ${sym()} ödül stake'inize eklendi.`, `${fmtAmt(r.reward)} ${sym()} reward added to your stake.`));
      else toast(L(`${fmtAmt(r.reward)} ${sym()} ödül cüzdanınıza geçti.`, `${fmtAmt(r.reward)} ${sym()} reward sent to your wallet.`));
      await reload();
    })));
    $$("[data-unstake]", box).forEach((b) => (b.onclick = async () => {
      const p = ps[+b.dataset.unstake];
      const penalty = p.matured ? 0 : (+p.amount * p.earlyPenaltyPct) / 100;
      const body = p.matured
        ? `<p>${L("Stake'iniz ve biriken ödülünüz cüzdanınıza geçecek.", "Your stake and accrued reward go to your wallet.")}</p>
           <div class="rows"><div><span>${L("Stake", "Stake")}</span><span class="num">${fmtAmt(p.amount)} ${esc(sym())}</span></div>
           <div><span>${L("Ödül", "Reward")}</span><span class="num up">${fmt(liveReward(p), 6)} ${esc(sym())}</span></div></div>`
        : `<p>${L("Vade dolmadı. Şimdi bitirirseniz ", "It hasn't matured. Ending now takes a ")}<b class="num">${pct(p.earlyPenaltyPct, 2)}</b>${L(" cayma bedeli kesilir (yakılır) ve biriken ödül ödenmez.", " early-exit fee (burned) and the accrued reward is not paid.")}</p>
           <div class="rows"><div><span>${L("Cayma bedeli", "Early-exit fee")}</span><span class="num down">${fmtAmt(penalty)} ${esc(sym())}</span></div>
           <div><span>${L("Ödenmeyecek ödül", "Forfeited reward")}</span><span class="num down">${fmt(liveReward(p), 6)} ${esc(sym())}</span></div>
           <div><span>${L("Cüzdanınıza geçecek", "To your wallet")}</span><span class="num">${fmtAmt(p.unstakeReturn)} ${esc(sym())}</span></div></div>`;
      const ok = await confirmDialog({ title: L("Stake'i bitir", "End stake"), body, confirm: p.matured ? L("Stake'i bitir", "End stake") : L("Cayma bedelini öde ve bitir", "Pay the fee and end"), danger: !p.matured });
      if (!ok) return;
      await busy(b, async () => {
        const r = await api("POST", `/api/staking/${encodeURIComponent(p.address)}/unstake`);
        toast(L(`${fmtAmt(r.returned)} ${sym()} cüzdanınıza geçti.`, `${fmtAmt(r.returned)} ${sym()} sent to your wallet.`));
        await reload();
      });
    }));
  }

  async function reload() {
    const [m, acct] = await Promise.all([api("GET", "/api/market"), refreshBalances()]);
    if (!live()) return;
    st.m = m; st.acct = acct; st.at = Date.now();
    renderSummary(); renderNew(); renderStakes();
    st.dev = S.me.role === "admin" ? devStakeCard(m, { manage: true }) : null;
    $("#devSlot").innerHTML = st.dev ? st.dev.html : "";
    st.dev?.bind(reload);
  }

  await reload();
  every(1000, () => {
    if (!st.acct) return;
    st.dev?.tick();
    const ps = st.acct.staking.positions;
    const total = $("#liveTotal");
    const acc = ps.reduce((a, p) => a + liveReward(p), 0);
    if (total) total.textContent = fmt(acc, 6, 6);
    const tu = $("#liveTotalUsd"); if (tu) tu.textContent = usd(acc);
    ps.forEach((p, i) => {
      const el = $(`[data-live="${i}"]`); if (el) el.textContent = fmt(liveReward(p), 6, 6);
      const u = $(`[data-live-usd="${i}"]`); if (u) u.textContent = usd(liveReward(p));
    });
  });
  every(30000, async () => {
    const [acct, m] = await Promise.all([refreshBalances().catch(() => null), api("GET", "/api/market").catch(() => null)]);
    if (!acct || !live()) return;
    if (m) st.m = m;
    const same = acct.staking.positions.map((p) => p.address).join() === st.acct.staking.positions.map((p) => p.address).join();
    st.acct = acct; st.at = Date.now();
    renderSummary();
    if (!same) renderStakes();
  });
}

// ---------------------------------------------------------------- Cüzdan

async function viewWallet(app) {
  const st = { asset: "USDT", acct: null, hist: null };
  const live = viewGuard();
  app.innerHTML = `
    <div class="page-head"><div><h1>${L("Cüzdan", "Wallet")}</h1><p>${L("Size özel Solana adresiniz, bakiyeleriniz ve çekimleriniz.", "Your own Solana address, balances and withdrawals.")}</p></div><div id="faucetBox"></div></div>
    ${inviteStrip()}
    <div class="wallet-grid">
      <div class="stack">
        <div class="panel"><div class="panel-h"><h2>${L("Para yatır", "Deposit")}</h2></div><div class="panel-b" id="depositBox"></div></div>
        <div class="panel"><div class="table-wrap" id="balTable"></div></div>
        <div class="panel"><div class="panel-h"><h2>${L("Hareketler", "Activity")}</h2></div><div id="histBox"></div></div>
      </div>
      <div class="stack">
        <div class="panel"><div class="panel-h"><h2>${L("Para çek", "Withdraw")}</h2></div><div class="panel-b" id="withdrawBox"></div></div>
        <div class="panel"><div class="panel-h"><h2>${L("Çekim taleplerim", "My withdrawals")}</h2></div><div id="payoutBox"></div></div>
        ${S.config.chain.kind === "sim" ? `<div class="panel"><div class="panel-h"><h2>${L("Yatırma bildirimlerim", "My deposit reports")}</h2></div><div id="depListBox"></div></div>` : ""}
      </div>
    </div>`;

  const SIMW = S.config.chain.kind === "sim";
  const myAddr = () => st.hist?.payoutAddress ?? S.me.payoutAddress ?? null;

  function renderAddrSetup(box) {
    box.innerHTML = `
      <p class="note warn">${L("Hesabınızda kayıtlı bir USDT adresi yok. Çekim ve yatırma için önce kendi cüzdanınızın adresini kaydedin; kayıttan sonra değiştirilemez.", "Your account has no USDT address on file. Save your own wallet's address first to deposit or withdraw; it can't be changed afterwards.")}</p>
      ${netPickHtml("setNet")}
      <label class="field"><span>${L("USDT adresiniz", "Your USDT address")}</span><div class="input"><input class="text mono" id="setAddr" autocomplete="off" spellcheck="false"></div></label>
      ${netWarnHtml()}
      <button class="btn block" id="setAddrBtn">${L("Adresi kaydet", "Save address")}</button>`;
    wireNetPick(box, $("#setAddr", box), "setNet");
    $("#setAddrBtn", box).onclick = () => busy($("#setAddrBtn", box), async () => {
      const address = $("#setAddr", box).value.trim();
      const network = checkNet(box, "setNet", address);
      const ok = await confirmDialog({
        title: L("Adresi kaydet", "Save address"),
        body: `<div class="rows"><div><span>${L("Ağ", "Network")}</span><b>${NET_NAME[network]}</b></div><div><span>${L("Adres", "Address")}</span><code class="wrap">${esc(address)}</code></div></div><p class="note">${L("Bu adres sonradan değiştirilemez.", "This address can't be changed later.")}</p>`,
        confirm: L("Kaydet", "Save"),
      });
      if (!ok) return;
      const r = await api("POST", "/api/me/payout-address", { address, network });
      S.me.payoutAddress = r.payoutAddress; S.me.payoutNetwork = r.payoutNetwork;
      toast(L("Adresiniz kaydedildi.", "Address saved."));
      $("#depositBox").innerHTML = "";
      await reload(true);
    });
  }

  function renderSimDeposit() {
    const box = $("#depositBox");
    if (!myAddr()) return renderAddrSetup(box);
    box.innerHTML = `
      <div id="depNet"></div>
      <p class="note">${L("Kayıtlı adresinizden aşağıdaki platform adresine USDT gönderin, sonra tutarı bildirin. Yönetici, gönderen adresin sizin kayıtlı adresiniz olduğunu kontrol edip onaylayınca tutar bakiyenize geçer.", "Send USDT from your registered address to the platform address below, then report the amount. Once an admin checks it came from your registered address and approves, it's added to your balance.")}</p>
      <div class="rows">
        <div><span>${L("Platform yatırma adresi", "Platform deposit address")} ${netTag(st.hist?.payoutNetwork ?? S.me.payoutNetwork)}</span><span class="addr-inline"><code class="wrap" id="depTarget">…</code><button class="btn ghost sm" id="copyTarget" type="button">${L("Kopyala", "Copy")}</button></span></div>
        <div><span>${L("Göndereceğiniz adres (kayıtlı)", "Send from (registered)")}</span><code class="wrap">${esc(myAddr())}</code></div>
      </div>
      <label class="field"><span>${L("Gönderdiğiniz tutar", "Amount you sent")}</span><div class="input"><input id="dAmt" inputmode="decimal" autocomplete="off" placeholder="${L("0,00", "0.00")}"><span class="unit">USDT</span></div></label>
      <label class="field"><span>${L("İşlem kodu (isteğe bağlı)", "Transaction ID (optional)")}</span><div class="input"><input class="text mono" id="dTx" autocomplete="off" spellcheck="false" placeholder="${L("Cüzdanınızın gösterdiği işlem kodu", "The transaction ID your wallet shows")}"></div></label>
      <button class="btn block" id="dSubmit">${L("Yatırmayı bildir", "Report deposit")}</button>
      <p class="note warn">${L("Simülasyon: gerçek para göndermeyin. Bildirim, yönetici onayından sonra bakiyenize hayali USDT olarak geçer.", "Simulation: don't send real money. Once approved, the amount is added to your balance as imaginary USDT.")}</p>`;
    api("GET", "/api/deposits/target").then((r) => {
      if (!$("#depTarget")) return;
      const nm = NET_NAME[r.network] || r.networkName;
      $("#depNet").innerHTML = `<div class="dep-net"><span>${L("Yatırma ağınız", "Your deposit network")}</span><b>${esc(nm)}</b><small>${L("Kayıt olurken seçtiğiniz ağ", "The network you chose at sign-up")}</small></div>
        <p class="note warn dep-warn">${L(`Yalnızca <b>${esc(nm)}</b> ağında USDT gönderin. Başka bir ağdan (ör. ${esc(Object.keys(NET_NAME).filter((k) => k !== r.network).map((k) => NET_NAME[k]).join(", "))}) ya da USDT dışında bir token gönderirseniz gönderdiğiniz tutar kaybolur ve geri alınamaz.`, `Send USDT on <b>${esc(nm)}</b> only. If you send from another network (e.g. ${esc(Object.keys(NET_NAME).filter((k) => k !== r.network).map((k) => NET_NAME[k]).join(", "))}) or send a token other than USDT, the amount is lost and can't be recovered.`)}</p>`;
      if (!r.address) {
        $("#depTarget").textContent = L("Henüz ayarlanmadı", "Not set yet");
        $("#copyTarget").hidden = true;
        $("#dSubmit").disabled = true;
        $("#depNet").insertAdjacentHTML("beforeend", `<p class="note warn">${L(`${esc(nm)} ağı için yatırma adresi henüz ayarlanmadı. Yöneticiyle iletişime geçin.`, `No deposit address is set for ${esc(nm)} yet. Contact the admin.`)}</p>`);
        return;
      }
      $("#depTarget").textContent = r.address;
      $("#copyTarget").onclick = () => copyText(r.address);
    }).catch(() => {});
    $("#dSubmit").onclick = () => busy($("#dSubmit"), async () => {
      const amount = toApi($("#dAmt").value);
      const txid = $("#dTx").value.trim();
      const ok = await confirmDialog({
        title: L("Yatırma bildirimi", "Deposit report"),
        body: `<div class="rows"><div><span>${L("Tutar", "Amount")}</span><b class="num">${fmtAmt(amount)} USDT</b></div><div><span>${L("Gönderen adres", "From address")}</span><code class="wrap">${esc(myAddr())}</code></div>${txid ? `<div><span>${L("İşlem kodu", "Transaction ID")}</span><code class="wrap">${esc(txid)}</code></div>` : ""}</div>`,
        confirm: L("Bildir", "Report"),
      });
      if (!ok) return;
      await api("POST", "/api/deposits", { amount, txid });
      toast(L("Bildiriminiz alındı. Onaylanınca bakiyenize geçecek.", "Reported. It's added to your balance once approved."));
      $("#dAmt").value = $("#dTx").value = "";
      await reload();
    });
  }

  function renderDeposit() {
    if (SIMW) return renderSimDeposit();
    const a = st.acct;
    $("#depositBox").innerHTML = `
      <p class="note">${L(`Bu adres yalnızca size ait. <b>Solana ağında USDT</b> gönderin; birkaç saniye içinde bakiyenizde görünür. Aynı adrese ${esc(sym())} da gönderebilirsiniz.`, `This address is yours alone. Send <b>USDT on Solana</b>; it shows in your balance within seconds. You can send ${esc(sym())} to it too.`)}</p>
      <div class="addr big"><span id="myAddr">${esc(a.address)}</span><button class="btn ghost sm" id="copyAddr" type="button">${L("Kopyala", "Copy")}</button></div>
      <div class="rows"><div><span>${L("Ağ", "Network")}</span><span>${esc(a.network)}</span></div><div><span>${L("Varlık", "Asset")}</span><span>USDT (SPL), ${esc(sym())}</span></div></div>
      <p class="note warn">${L("Başka bir ağdan (BNB Chain, Tron, Ethereum) gönderilen para bu adrese ulaşmaz ve kaybolabilir.", "Money sent on another network (BNB Chain, Tron, Ethereum) won't arrive and may be lost.")}</p>`;
    $("#copyAddr").onclick = () => copyText(a.address);
  }

  function renderBalances() {
    const b = st.acct.balances;
    $("#balTable").innerHTML = `<table><thead><tr><th>${L("Varlık", "Asset")}</th><th class="r">${L("Kullanılabilir", "Available")}</th><th class="r">${L("Çekim bekleyen", "Pending withdrawal")}</th><th class="r">${L("Adresteki toplam", "Total at address")}</th></tr></thead><tbody>
      ${[["USDT", "USDT"], ["MST", sym()]].map(([k, n]) => `<tr><td><b>${esc(n)}</b></td><td class="r num">${fmtAmt(b[k].available)}</td><td class="r num">${fmtAmt(b[k].pendingPayout)}</td><td class="r num">${fmtAmt(b[k].total)}</td></tr>`).join("")}
      <tr><td>${L("Stake'te", "Staked")}</td><td></td><td></td><td class="r num">${fmtAmt(st.acct.staking.staked)} ${esc(sym())}</td></tr>
      </tbody></table>`;
  }

  function renderWithdraw() {
    const b = st.acct.balances;
    const asset = "USDT", name = "USDT"; // dışarıya yalnızca USDT çekilir
    const min = S.config.minPayout[asset];
    const net = st.hist?.payoutNetwork ?? S.me.payoutNetwork ?? null;
    if (!myAddr()) {
      $("#withdrawBox").innerHTML = `<p class="note">${L("Çekim yapabilmek için önce “Para yatır” bölümünden USDT adresinizi kaydedin.", "To withdraw, first save your USDT address in the “Deposit” section.")}</p>`;
      return;
    }
    $("#withdrawBox").innerHTML = `
      <p class="note">${L(`Yalnızca USDT çekilebilir. ${esc(sym())} dışarıya aktarılmaz; tokeninizi Piyasa'da satıp USDT olarak çekebilirsiniz.`, `Only USDT can be withdrawn. ${esc(sym())} can't be sent out; sell it on the Market and withdraw USDT.`)}</p>
      <div class="locked-addr"><span>${L("Gönderilecek adres (kayıtlı, değiştirilemez)", "Send to (registered, can't be changed)")} ${netTag(net)}</span><code class="wrap" id="wAddr">${esc(myAddr())}</code></div>
      <label class="field"><span>${L("Tutar", "Amount")}</span><div class="input"><input id="wAmt" inputmode="decimal" autocomplete="off" placeholder="${L("0,00", "0.00")}"><span class="unit">${esc(name)}</span><button type="button" class="linkbtn" id="wMax">${L("Tümü", "Max")}</button></div></label>
      <div class="rows"><div><span>${L("Kullanılabilir", "Available")}</span><span class="num">${fmtAmt(b[asset].available)} ${esc(name)}</span></div>
        <div><span>${L("En az", "Minimum")}</span><span class="num">${fmtAmt(min)} ${esc(name)}</span></div></div>
      <button class="btn block" id="wSubmit">${L("Çekim talebi gönder", "Request withdrawal")}</button>
      <p class="note">${SIMW ? L(`Talebiniz yönetici onayından sonra ${net ? NET_NAME[net] + " ağında " : ""}bu adrese gönderilir. Onaya kadar tutar bakiyenizde ayrılmış durur; isterseniz talebi iptal edebilirsiniz.`, `After an admin approves it, the amount is sent to this address${net ? " on " + NET_NAME[net] : ""}. Until then it's set aside in your balance; you can cancel the request.`) : L("Talebiniz yönetici onayından sonra Solana ağında bu adrese gönderilir. Onaya kadar tutar bakiyenizde ayrılmış durur; isterseniz talebi iptal edebilirsiniz.", "After an admin approves it, the amount is sent to this address on Solana. Until then it's set aside in your balance; you can cancel the request.")}</p>
      <p class="note">${L("Güvenliğiniz için çekimler yalnızca kayıt olurken girdiğiniz adrese yapılır; başka bir adrese talep oluşturulamaz.", "For your safety, withdrawals go only to the address you entered at sign-up; you can't request one to any other address.")}</p>`;
    $("#wMax").onclick = () => ($("#wAmt").value = inNum(toApi(b[asset].available)));
    $("#wSubmit").onclick = () => busy($("#wSubmit"), async () => {
      const address = myAddr();
      const amount = toApi($("#wAmt").value);
      const ok = await confirmDialog({
        title: L("Çekim talebi", "Withdrawal request"),
        body: `<div class="rows"><div><span>${L("Tutar", "Amount")}</span><b class="num">${fmtAmt(amount)} ${esc(name)}</b></div>${net ? `<div><span>${L("Ağ", "Network")}</span><b>${NET_NAME[net]}</b></div>` : ""}<div><span>${L("Adres", "Address")}</span><code class="wrap">${esc(address)}</code></div></div>
          <p class="note">${L("Adresin doğru olduğundan emin olun.", "Make sure the address is right.")}</p>`,
        confirm: L("Talebi gönder", "Send request"),
      });
      if (!ok) return;
      await api("POST", "/api/payouts", { asset, amount });
      toast(L("Çekim talebiniz alındı. Onaylanınca adresinize gönderilecek.", "Withdrawal requested. It's sent once approved."));
      $("#wAmt").value = "";
      await reload();
    });
  }

  const PST = {
    pending: () => `<span class="tag warn">${L("Onay bekliyor", "Awaiting approval")}</span>`,
    sending: () => `<span class="tag warn">${L("Gönderiliyor", "Sending")}</span>`,
    sent: () => `<span class="tag ok">${L("Gönderildi", "Sent")}</span>`,
    rejected: () => `<span class="tag bad">${L("İptal / red", "Cancelled / rejected")}</span>`,
  };

  function renderHistory() {
    const h = st.hist;
    $("#payoutBox").innerHTML = h.payouts.length
      ? `<div class="table-wrap"><table><thead><tr><th>${L("Tarih", "Date")}</th><th class="r">${L("Tutar", "Amount")}</th><th>${L("Adres", "Address")}</th><th>${L("Durum", "Status")}</th><th></th></tr></thead><tbody>
        ${h.payouts.map((p) => `<tr><td>${fmtDate(p.createdAt)}</td><td class="r num">${fmtAmt(p.amount)} ${esc(p.asset === "MST" ? sym() : "USDT")}</td><td>${addrLink(p.address)}</td><td>${PST[p.status]()}</td>
          <td class="r">${p.status === "pending" ? `<button class="btn ghost sm" data-cancel="${p.id}">${L("İptal et", "Cancel")}</button>` : txLink(p.signature)}</td></tr>`).join("")}</tbody></table></div>`
      : `<div class="empty">${L("Henüz çekim talebiniz yok.", "No withdrawals yet.")}</div>`;
    const DST = {
      pending: () => `<span class="tag warn">${L("Onay bekliyor", "Awaiting approval")}</span>`,
      approved: () => `<span class="tag ok">${L("Bakiyeye geçti", "Added to balance")}</span>`,
      rejected: () => `<span class="tag bad">${L("İptal / red", "Cancelled / rejected")}</span>`,
    };
    if ($("#depListBox")) {
      const ds = h.deposits ?? [];
      $("#depListBox").innerHTML = ds.length
        ? `<div class="table-wrap"><table><thead><tr><th>${L("Tarih", "Date")}</th><th class="r">${L("Tutar", "Amount")}</th><th>${L("Gönderen adres", "From")}</th><th>${L("Durum", "Status")}</th><th></th></tr></thead><tbody>
          ${ds.map((d) => `<tr><td>${fmtDate(d.createdAt)}</td><td class="r num">${fmtAmt(d.amount)} USDT</td><td>${addrLink(d.fromAddress)}</td><td>${DST[d.status]()}</td>
            <td class="r">${d.status === "pending" ? `<button class="btn ghost sm" data-dcancel="${d.id}">${L("İptal et", "Cancel")}</button>` : ""}</td></tr>`).join("")}</tbody></table></div>`
        : `<div class="empty">${L("Henüz yatırma bildiriminiz yok.", "No deposit reports yet.")}</div>`;
      $$("[data-dcancel]", $("#depListBox")).forEach((b) => (b.onclick = () => busy(b, async () => {
        await api("DELETE", `/api/deposits/${b.dataset.dcancel}`);
        toast(L("Bildirim iptal edildi.", "Report cancelled."));
        await reload();
      })));
    }
    $$("[data-cancel]", $("#payoutBox")).forEach((b) => (b.onclick = () => busy(b, async () => {
      await api("DELETE", `/api/payouts/${b.dataset.cancel}`);
      toast(L("Çekim talebi iptal edildi.", "Withdrawal cancelled."));
      await reload();
    })));
    $("#histBox").innerHTML = h.activity.length
      ? `<div class="table-wrap"><table><thead><tr><th>${L("Tarih", "Date")}</th><th>${L("İşlem", "Type")}</th><th class="r">USDT</th><th class="r">${esc(sym())}</th><th></th></tr></thead><tbody>
        ${h.activity.slice(0, 30).map((a) => `<tr><td>${fmtDate(a.created_at)}</td><td>${KIND[a.kind]()}</td><td class="r num">${+a.usdt ? fmtAmt(a.usdt) : ""}</td><td class="r num">${+a.mst ? fmtAmt(a.mst) : ""}</td><td class="r">${txLink(a.signature)}</td></tr>`).join("")}</tbody></table></div>`
      : `<div class="empty">${L("Henüz hareket yok.", "No activity yet.")}</div>`;
  }

  async function reload(force) {
    const [acct, hist] = await Promise.all([refreshBalances(), api("GET", "/api/me/history")]);
    if (!live()) return;
    st.acct = acct; st.hist = hist;
    if (hist.payoutAddress) S.me.payoutAddress = hist.payoutAddress;
    if (force || !$("#depositBox").innerHTML) renderDeposit();
    renderBalances(); renderHistory();
    const typing = $("#wAmt")?.value || $("#dAmt")?.value || $("#dTx")?.value || $("#setAddr")?.value;
    if (!typing) renderWithdraw();
  }

  if (S.config.demoMode && S.config.chain.kind === "sim" && S.config.memberFaucet) {
    $("#faucetBox").innerHTML = `<button class="btn ghost" id="faucet">${L("Test USDT al (demo)", "Get test USDT (demo)")}</button>`;
    $("#faucet").onclick = () => busy($("#faucet"), async () => {
      const r = await api("POST", "/api/wallet/faucet");
      toast(L(`${fmtAmt(r.amount)} test USDT adresinize geldi.`, `${fmtAmt(r.amount)} test USDT arrived at your address.`));
      await reload();
    });
  }
  await reload();
  every(10000, () => reload().catch(() => {}));
}

// ---------------------------------------------------------------- Yönetim

async function viewAdmin(app) {
  if (S.me.role !== "admin") return (app.innerHTML = `<div class="empty">${L("Bu sayfa için yetkiniz yok.", "You don't have access to this page.")}</div>`);
  const TABS = [
    ["todo", L("Talepler", "Requests")],
    ["users", L("Üyeler ve stake", "Members and stakes")],
    ["refs", L("Referanslar", "Referrals")],
    ["money", L("Kasa ve gelir", "Vault and income")],
    ["settings", L("Ayarlar", "Settings")],
    ["token", L("Token kurulumu", "Token setup")],
    ...(S.config.simBots ? [["sim", L("Simülasyon", "Simulation")]] : []),
  ];
  let tab = TABS.some(([k]) => k === S.adminTab) ? S.adminTab : "todo";
  const D = { ov: null, pay: null, dep: [], users: null, stakes: [], open: new Set(), q: "", sf: "active" };
  app.innerHTML = `
    <div class="page-head"><div><h1>${L("Yönetim", "Admin")}</h1></div><div id="chainTag"></div></div>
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
  const aName = (a) => (a === "MST" ? T : a);
  const big = (label, value, sub = "", cls = "") => `<div class="adm-big ${cls}"><span>${label}</span><b class="num">${value}</b>${sub ? `<small>${sub}</small>` : ""}</div>`;

  const SIM = S.config.chain.kind === "sim";
  async function load() {
    const [ov, pay, users, refs, m, tr, dep, stakes, depAddr] = await Promise.all([api("GET", "/api/admin/overview"), api("GET", "/api/admin/payouts"), api("GET", "/api/admin/users"), api("GET", "/api/admin/referrals"), api("GET", "/api/market"), SIM ? api("GET", "/api/admin/treasury") : null, SIM ? api("GET", "/api/admin/deposits") : [], api("GET", "/api/admin/stakes").catch(() => []), SIM ? api("GET", "/api/admin/deposit-addresses").catch(() => ({})) : {}]);
    const tk = SIM ? await api("GET", "/api/admin/tokens").catch(() => null) : null;
    if (!live()) return false;
    Object.assign(D, { ov, pay, users, refs, m, tr, dep, stakes, depAddr, tk });
    $("#chainTag").innerHTML = ov.chain.kind === "sim"
      ? `<span class="tag warn">${L("Simülasyon", "Simulation")}</span>`
      : `<span class="tag ok">Solana ${esc(ov.chain.cluster)}</span>`;
    const todo = (ov.pendingPayouts || 0) + (SIM ? ov.pendingDeposits || 0 : 0);
    $('[data-count="todo"]').textContent = todo ? String(todo) : "";
    return true;
  }
  const typing = () => app.contains(document.activeElement) && document.activeElement.matches("input");
  function render() {
    if (!D.ov) return;
    ({ todo: renderTodo, users: renderUsers, refs: renderRefs, money: renderMoney, settings: renderSettings, token: renderToken, sim: renderSim })[tab]();
  }

  /** Simüle alıcılar: diğer sekmelerde görünmezler; bakiyeleri ve işlemleri yalnızca burada listelenir */
  async function renderSim() {
    const s = await api("GET", "/api/admin/simbots").catch(() => null);
    if (!live() || tab !== "sim" || !s) return;
    const t = (ts) => new Intl.DateTimeFormat(I18N.locale, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(ts * 1000));
    body().innerHTML = `
      <div class="adm-bigs">
        ${big(L("Son 24 saatte işlem", "Trades in 24h"), fmt(s.day.trades, 0), L(`Hacim ${fmtAmt(s.day.volume)} USDT`, `Volume ${fmtAmt(s.day.volume)} USDT`))}
        ${big(L("Simüle işlemlerden ücret", "Fees from simulated trades"), `${fmtAmt(s.total.fees)} <small>USDT</small>`, L("Ücret gelirinize sayılmaz", "Not counted in your fee income"))}
      </div>
      <p class="note pad">${L("Bu hesaplar tahtanın hareketli kalması için arka planda alıp satar. Üye listesinde, airdrop'ta, ücret gelirinde ve işlem sayılarında görünmezler. Kasa, fiyat ve havuz bu işlemlerle birlikte değişir.", "These accounts trade in the background to keep the market moving. They don't appear in the member list, airdrops, fee income or trade counts. The vault, price and pool change with these trades.")}</p>
      <h3 class="adm-h pad">${L("Simüle alıcılar", "Simulated traders")}</h3>
      <div class="table-wrap"><table class="adm-stakes"><thead><tr><th>${L("Hesap", "Account")}</th><th class="r">USDT</th><th class="r">${esc(T)}</th></tr></thead><tbody>
        ${s.bots.map((b) => `<tr><td>${esc(b.name)}</td><td class="r num">${fmtAmt(b.usdt)}</td><td class="r num">${fmtAmt(b.mst)}</td></tr>`).join("")}
      </tbody></table></div>
      <h3 class="adm-h pad">${L("Son simüle işlemler", "Latest simulated trades")}</h3>
      ${s.trades.length ? `<div class="table-wrap"><table class="adm-stakes"><thead><tr><th>${L("Zaman", "Time")}</th><th>${L("Hesap", "Account")}</th><th>${L("İşlem", "Side")}</th><th class="r">${esc(T)}</th><th class="r">USDT</th><th class="r">${L("Fiyat", "Price")}</th></tr></thead><tbody>
        ${s.trades.map((x) => `<tr><td class="num">${t(x.t)}</td><td>${esc(x.name)}</td><td class="${x.side === "buy" ? "up" : "down"}">${x.side === "buy" ? L("Alış", "Buy") : L("Satış", "Sell")}</td><td class="r num">${fmtAmt(x.mst)}</td><td class="r num">${fmtAmt(x.usdt)}</td><td class="r num">${fmtPrice(x.price)}</td></tr>`).join("")}
      </tbody></table></div>` : `<p class="note pad">${L("Henüz işlem yok.", "No trades yet.")}</p>`}
      </div>`;
  }

  /** Kurulu token ve (demoda) simülasyon araçları: zamanı ileri alma, yeni token kurma, sıfırlama */
  function renderToken() {
    const t = S.config.token || {};
    const o = D.ov;
    const demo = window.stakeDemo;
    const when = (ts) => new Intl.DateTimeFormat(I18N.locale, { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(ts * 1000));
    body().innerHTML = `
      <div class="tok-card pad">
        <span class="logo-img" style="${S.config.token?.logo ? `background-image:url(${esc(S.config.token.logo)})` : ""}">${S.config.token?.logo ? "" : brandMark()}</span>
        <div><b>${esc(t.name || sym())}</b> <span class="note">${esc(sym())}</span>
          ${S.config.token?.launchedAt ? `<small class="note">${L("Kuruldu", "Launched")}: ${when(S.config.token.launchedAt)}</small>` : ""}</div>
      </div>
      <div class="rows adm-rows pad">
        <div><span>${L("Fiyat", "Price")}</span><span class="num">${fmtPrice(o.pool.price)} USDT</span></div>
        <div><span>${L("Likidite (kasadaki USDT)", "Liquidity (USDT in the vault)")}</span><span class="num">${fmtAmt(o.pool.reserve)} USDT</span></div>
        <div><span>${L("Toplam arz", "Total supply")}</span><span class="num">${fmtAmt(o.pool.supply)} ${esc(T)}</span></div>
        ${D.m?.pool ? `<div><span>${L("Havuzdaki", "In the pool")}</span><span class="num">${fmtAmt(D.m.pool.tokens)} ${esc(T)}</span></div>` : ""}
        ${D.tk ? `<div><span>${L("Yönetici payı (kurulumda)", "Admin share (at launch)")}</span><span class="num">${fmtAmt(D.tk.initial)} ${esc(T)} · ${pct(D.tk.sharePct, 2)}</span></div>
        <div><span>${L("Yönetici cüzdanında şu an", "In the admin wallet now")}</span><span class="num">${fmtAmt(D.tk.mst)} ${esc(T)}</span></div>` : ""}
        <div><span>${L("İşlem ücreti", "Trading fee")}</span><span>${pct(o.pool.feePct, 2)}</span></div>
      </div>
      <p class="note pad">${L("Token bir kez kurulur; ad, sembol, arz, likidite ve yönetici payı sonradan değiştirilemez. Stake planlarını Ayarlar sekmesinden değiştirebilirsiniz.", "A token is set up once; its name, symbol, supply, liquidity and admin share can't be changed later. Staking plans can be changed on the Settings tab.")}</p>
      ${demo ? `<h3 class="adm-h">${L("Simülasyon araçları", "Simulation tools")}</h3>
      <div class="sim-tools pad">
        <div class="sim-clock"><span>${L("Simülasyon saati", "Simulation time")}</span><b class="num" id="simNow">${when(Math.floor(demo.now() / 1000))}</b></div>
        <div class="sim-btns">
          <button class="btn ghost" data-adv="1">${L("+1 gün", "+1 day")}</button>
          <button class="btn ghost" data-adv="30">${L("+30 gün", "+30 days")}</button>
        </div>
        <p class="note">${L("Zamanı ileri alarak stake ödüllerinin birikmesini ve vadelerin dolmasını deneyebilirsiniz.", "Move time forward to watch stake rewards accrue and stakes mature.")}</p>
        <div class="sim-btns">
          <button class="btn" id="newToken">${L("Yeni token kur", "Set up a new token")}</button>
          <button class="btn ghost sell" id="simReset">${L("Simülasyonu sıfırla", "Reset the simulation")}</button>
        </div>
        <p class="note">${L("Yeni token kurmak ve sıfırlamak bu tarayıcıdaki bütün simülasyon verisini (üyeler, bakiyeler, işlemler) siler.", "Setting up a new token or resetting deletes all simulation data in this browser (members, balances, trades).")}</p>
      </div>` : ""}`;
    if (!demo) return;
    $$("[data-adv]", body()).forEach((b) => (b.onclick = () => busy(b, async () => {
      await demo.advance(Number(b.dataset.adv));
      toast(L(`Zaman ${b.dataset.adv} gün ileri alındı.`, `Moved forward ${b.dataset.adv} days.`));
    })));
    $("#newToken").onclick = async () => {
      if (await confirmDialog({ title: L("Yeni token kurulsun mu?", "Set up a new token?"), body: `<p>${L("Mevcut simülasyon silinir ve token kurulum ekranı açılır. Bu işlem geri alınamaz.", "The current simulation is deleted and the token setup screen opens. This can't be undone.")}</p>`, confirm: L("Sil ve kur", "Delete and set up"), danger: true })) demo.reset(true);
    };
    $("#simReset").onclick = async () => {
      if (await confirmDialog({ title: L("Simülasyon sıfırlansın mı?", "Reset the simulation?"), body: `<p>${L("Bütün üyeler, bakiyeler ve işlemler silinir; hazır demo baştan kurulur.", "All members, balances and trades are deleted; the sample demo is rebuilt.")}</p>`, confirm: L("Sıfırla", "Reset"), danger: true })) demo.reset();
    };
  }

  function renderRefs() {
    const r = D.ov.referrals ?? { invited: 0, rewarded: 0, bonus: "0" };
    const pc = pct((S.config.referral?.bonusPct ?? 10), 0);
    const ra = D.ov.referralAuthority;
    body().innerHTML = `
      ${ra && !ra.ready ? `<p class="note warn pad">${L(`Referans yetkilisi Solana programında ayarlı değil; davetli üyelerin ilk alımları şu an ödülsüz yapılıyor. Yönetici cüzdanıyla şunu çalıştırın: <code class="wrap">node scripts/set-referral-authority.js &lt;yönetici-anahtar-dosyası&gt; ${esc(ra.address)}</code>`, `The referral authority isn't set in the Solana program, so invited members' first buys get no reward right now. Run this with the admin wallet: <code class="wrap">node scripts/set-referral-authority.js &lt;admin-key-file&gt; ${esc(ra.address)}</code>`)}</p>` : ""}
      <div class="adm-bigs">
        ${big(L("Davetle gelen üye", "Invited members"), `${r.invited}`, L(`${r.rewarded} tanesi ilk alımını yaptı`, `${r.rewarded} made their first buy`))}
        ${big(L("Verilen referans ödülü", "Referral rewards given"), `${fmtAmt(r.bonus)} <small>${esc(T)}</small>`, L("Program bastı, 90 gün kilitli stake", "Minted by the program, locked 90-day stake"))}
      </div>
      <p class="note pad">${L(`Davetle gelen üye ilk alımını yapınca, aldığı ${esc(T)} miktarının ${pc}'u davet edenin adına 90 günlük kilitli stake olarak açılır. Her davetli için bir kez verilir.`, `When an invited member makes their first buy, ${pc} of the ${esc(T)} they get is staked for the inviter, locked for 90 days. Once per invited member.`)}</p>
      ${D.refs.length ? `<div class="table-wrap"><table><thead><tr><th>${L("Davet eden", "Inviter")}</th><th>${L("Davetli", "Invited")}</th><th>${L("Kayıt", "Joined")}</th><th class="r">${L("Ödül", "Reward")}</th></tr></thead><tbody>
        ${D.refs.map((x) => `<tr><td><b>${esc(I18N.tx(x.referrer.name))}</b><small class="block">${esc(x.referrer.email)}</small></td>
          <td><b>${esc(I18N.tx(x.invited.name))}</b><small class="block">${esc(x.invited.email)}</small></td>
          <td>${fmtDate(x.joinedAt)}</td>
          <td class="r num">${x.bonus == null ? `<span class="dim">${L("İlk alım bekleniyor", "Waiting for first buy")}</span>` : `<span class="up">+${fmtAmt(x.bonus)} ${esc(T)}</span>${x.signature ? `<small class="block">${txLink(x.signature)}</small>` : ""}`}</td></tr>`).join("")}
      </tbody></table></div>` : `<div class="empty"><b>${L("Henüz davetle gelen üye yok.", "No invited members yet.")}</b>${L("Üyeler menüdeki “Davet et” sayfasından bağlantılarını paylaşınca burada görünür.", "They'll show up here once members share their link from the “Invite” page.")}</div>`}`;
  }

  function depositSection() {
    if (!SIM) return "";
    const open = D.dep.filter((d) => d.status === "pending");
    const done = D.dep.filter((d) => d.status !== "pending").slice(0, 30);
    const match = (d) => d.fromAddress === d.registered
      ? `<span class="tag ok">${L("Kayıtlı adresle eşleşiyor", "Matches registered address")}</span>`
      : `<span class="tag bad">${L("Kayıtlı adresle eşleşmiyor", "Doesn't match registered address")}</span>`;
    return `<h3 class="adm-h">${L("Yatırma bildirimleri", "Deposit reports")}</h3>
      ${open.length ? `<section class="adm-sec">
        <p class="note">${L("Üye, kayıtlı adresinden platform adresine USDT gönderdiğini bildirdi. Gönderen adresi kontrol edin; onaylarsanız tutar hayali USDT cüzdanınızdan üyenin bakiyesine geçer.", "The member reports sending USDT from their registered address to the platform address. Check the sender; if you approve, the amount moves from your imaginary USDT wallet to the member's balance.")}</p>
        ${open.map((d) => `<div class="adm-item">
          <div class="adm-what"><b class="num">${fmtAmt(d.amount)} USDT</b><span>${esc(I18N.tx(d.name))}, ${esc(d.email)}, ${fmtDate(d.createdAt)}</span></div>
          <div class="adm-addr"><span>${L("Gönderen adres", "From address")}</span><code>${esc(d.fromAddress)}</code>${netTag(d.network)}${match(d)}</div>
          ${d.toAddress ? `<div class="adm-addr"><span>${L("Gönderildiği platform adresi", "Sent to platform address")}</span><code>${esc(d.toAddress)}</code>${netTag(d.depNetwork)}</div>` : ""}
          ${d.txid ? `<div class="adm-addr"><span>${L("İşlem kodu", "Transaction ID")}</span><code>${esc(d.txid)}</code></div>` : ""}
          <div class="adm-act"><button class="btn buy sm" data-dep="${d.id}" data-ok="1">${L("Onayla ve bakiyeye ekle", "Approve and credit")}</button><button class="btn ghost sm" data-dep="${d.id}" data-ok="0">${L("Reddet", "Reject")}</button></div>
        </div>`).join("")}</section>`
      : `<div class="empty"><b>${L("Bekleyen yatırma bildirimi yok.", "No deposit reports waiting.")}</b></div>`}
      ${done.length ? `<details class="adm-more"><summary>${L("Son işlenen yatırmalar", "Recently handled deposits")}</summary><div class="table-wrap"><table><tbody>
        ${done.map((d) => `<tr><td>${fmtDate(d.reviewedAt ?? d.createdAt)}</td><td>${esc(d.email)}</td><td>${addrLink(d.fromAddress)}</td><td class="r num">${fmtAmt(d.amount)} USDT</td>
          <td>${d.status === "approved" ? `<span class="tag ok">${L("Onaylandı", "Approved")}</span>` : `<span class="tag bad">${L("Reddedildi / iptal", "Rejected / cancelled")}</span>`}</td></tr>`).join("")}
        </tbody></table></div></details>` : ""}
      <h3 class="adm-h">${L("Çekim talepleri", "Withdrawal requests")}</h3>`;
  }

  function renderTodo() {
    const open = D.pay.filter((p) => p.status === "pending" || p.status === "sending");
    const done = D.pay.filter((p) => p.status === "sent" || p.status === "rejected").slice(0, 30);
    body().innerHTML = `${depositSection()}
      ${open.length ? `<section class="adm-sec">
        <p class="note">${L("“Onayla ve gönder” dediğinizde tutar, üyenin site adresinden yazdığı adrese Solana ağında hemen gönderilir. Reddederseniz tutar üyenin bakiyesinde kalır.", "“Approve and send” sends the amount on Solana right away, from the member's site address to the address they entered. Rejecting leaves the amount in their balance.")}</p>
        ${open.map((p) => `<div class="adm-item">
          <div class="adm-what"><b class="num">${fmtAmt(p.amount)} ${esc(aName(p.asset))}</b><span>${esc(p.email)}, ${fmtDate(p.createdAt)}</span></div>
          <div class="adm-addr"><span>${L("Gönderilecek adres (üyenin kayıtlı adresi)", "Send to (member's registered address)")}</span><code>${esc(p.address)}</code>${netTag(p.network)}${p.registered && p.registered === p.address ? `<span class="tag ok">${L("Kayıtlı adres", "Registered address")}</span>` : ""}</div>
          ${p.error ? `<p class="note warn">${L("Son deneme başarısız:", "Last attempt failed:")} ${esc(I18N.tx(p.error))}</p>` : ""}
          <div class="adm-act">${p.status === "sending" ? `<span class="tag warn">${L("Gönderiliyor", "Sending")}</span>` : `
            <button class="btn buy sm" data-pay="${p.id}" data-ok="1">${L("Onayla ve gönder", "Approve and send")}</button><button class="btn ghost sm" data-pay="${p.id}" data-ok="0">${L("Reddet", "Reject")}</button>`}</div>
        </div>`).join("")}</section>`
      : `<div class="empty"><b>${L("Bekleyen çekim yok.", "No withdrawals waiting.")}</b>${L("Üyelerin çekim talepleri burada görünür. Yatırmalar beklemez; üyenin adresine gelen para hemen bakiyesinde görünür.", "Members' withdrawal requests show up here. Deposits don't wait: money sent to a member's address shows in their balance right away.")}</div>`}
      ${done.length ? `<details class="adm-more"><summary>${L("Son işlenenler", "Recently handled")}</summary><div class="table-wrap"><table><tbody>
        ${done.map((p) => `<tr><td>${fmtDate(p.reviewedAt ?? p.createdAt)}</td><td>${esc(p.email)}</td><td class="r num">${fmtAmt(p.amount)} ${esc(aName(p.asset))}</td>
          <td>${p.status === "sent" ? `<span class="tag ok">${L("Gönderildi", "Sent")}</span>` : `<span class="tag bad">${L("Reddedildi / iptal", "Rejected / cancelled")}</span>`}</td><td class="r">${txLink(p.signature)}</td></tr>`).join("")}
        </tbody></table></div></details>` : ""}`;
    $$("[data-dep]", body()).forEach((b) => (b.onclick = async () => {
      const d = D.dep.find((x) => x.id === +b.dataset.dep);
      const approve = b.dataset.ok === "1";
      const ok = await confirmDialog({
        title: approve ? L("Yatırmayı onayla", "Approve deposit") : L("Yatırmayı reddet", "Reject deposit"),
        body: `<div class="rows"><div><span>${L("Üye", "Member")}</span><span>${esc(d.email)}</span></div><div><span>${L("Tutar", "Amount")}</span><b class="num">${fmtAmt(d.amount)} USDT</b></div>
          <div><span>${L("Gönderen adres", "From address")}</span><code class="wrap">${esc(d.fromAddress)}</code></div></div>
          <p class="note">${approve ? L("Tutar hayali USDT cüzdanınızdan üyenin bakiyesine geçer.", "The amount moves from your imaginary USDT wallet to the member's balance.") : L("Üyenin bakiyesine bir şey eklenmez.", "Nothing is added to the member's balance.")}</p>`,
        confirm: approve ? L("Onayla", "Approve") : L("Reddet", "Reject"),
        danger: !approve,
      });
      if (!ok) return;
      await busy(b, async () => {
        try {
          await api("POST", `/api/admin/deposits/${d.id}`, { approve });
          toast(approve ? L("Yatırma onaylandı; tutar üyenin bakiyesine geçti.", "Deposit approved and credited.") : L("Yatırma reddedildi.", "Deposit rejected."));
        } finally {
          if (await load()) render();
        }
      });
    }));
    $$("[data-pay]", body()).forEach((b) => (b.onclick = async () => {
      const p = D.pay.find((x) => x.id === +b.dataset.pay);
      const approve = b.dataset.ok === "1";
      const ok = await confirmDialog({
        title: approve ? L("Çekimi gönder", "Send withdrawal") : L("Çekimi reddet", "Reject withdrawal"),
        body: `<div class="rows"><div><span>${L("Üye", "Member")}</span><span>${esc(p.email)}</span></div><div><span>${L("Tutar", "Amount")}</span><b class="num">${fmtAmt(p.amount)} ${esc(aName(p.asset))}</b></div>
          <div><span>${L("Adres", "Address")}</span><code class="wrap">${esc(p.address)}</code></div></div>
          <p class="note">${approve ? L("Gönderilen para geri alınamaz.", "Sent money can't be recalled.") : L("Tutar üyenin bakiyesinde kalır.", "The amount stays in the member's balance.")}</p>`,
        confirm: approve ? L("Gönder", "Send") : L("Reddet", "Reject"),
        danger: !approve,
      });
      if (!ok) return;
      await busy(b, async () => {
        try {
          await api("POST", `/api/admin/payouts/${p.id}`, { approve });
          toast(approve ? L("Çekim gönderildi.", "Withdrawal sent.") : L("Çekim reddedildi.", "Withdrawal rejected."));
        } finally {
          if (await load()) render();
        }
      });
    }));
  }

  // Token miktarının o anki fiyatla USDT karşılığı
  const usdOf = (t) => `≈ ${fmt(+t * (+D.m?.price || 0), 2, 2)} USDT`;
  function stakesTable(q) {
    const now = Date.now() / 1000;
    const rows = D.stakes
      .filter((p) => D.sf === "all" || (D.sf === "active" ? !p.matured : p.matured))
      .filter((p) => !q || `${p.user.name} ${p.user.email}`.toLocaleLowerCase(I18N.locale).includes(q));
    const sum = (k, f = () => true) => rows.filter(f).reduce((a, p) => a + +p[k], 0);
    const daily = sum("dailyReward", (p) => !p.matured);
    const seg = [["active", L("Süren", "Running")], ["matured", L("Vadesi dolan", "Matured")], ["all", L("Tümü", "All")]];
    return `<h3 class="adm-h">${L("Bütün stake'ler", "All stakes")}</h3>
      <div class="adm-tools"><div class="seg mini" role="group" aria-label="${L("Stake durumu", "Stake status")}">${seg.map(([k, t]) => `<button type="button" data-sf="${k}" aria-pressed="${D.sf === k}">${t}</button>`).join("")}</div>
        <span class="note">${L(`${rows.length} stake`, `${rows.length} stakes`)}</span></div>
      ${rows.length ? `<div class="table-wrap"><table class="adm-stakes"><thead><tr>
        <th>${L("Üye", "Member")}</th><th>${L("Plan", "Plan")}</th><th class="r">${L("Stake", "Staked")}</th><th class="r">${L("Günlük ödül", "Daily reward")}</th>
        <th class="r">${L("Birikmiş", "Unclaimed")}</th><th class="r">${L("Çekilen", "Claimed")}</th><th>${L("Başlangıç", "Started")}</th><th>${L("Vade", "Matures")}</th></tr></thead><tbody>
        ${rows.map((p) => { const left = Math.max(0, Math.ceil((p.unlockAt - now) / 86400)); return `<tr>
          <td><b>${esc(I18N.tx(p.user.name))}</b><small>${esc(p.user.email)}</small></td>
          <td>${p.lockDays ? L(`${p.lockDays} gün`, `${p.lockDays} days`) : L("Esnek", "Flexible")}, ${pct(p.dailyPct, 2)}${L("/gün", "/day")}${p.referral ? ` <span class="tag">${L("Referans", "Referral")}</span>` : ""}</td>
          <td class="r num">${fmtAmt(p.amount)}<small>${usdOf(p.amount)}</small></td>
          <td class="r num up">${p.matured ? `<span class="dim">—</span>` : `+${fmtAmt(p.dailyReward)}<small>${usdOf(p.dailyReward)}</small>`}</td>
          <td class="r num">${fmtAmt(p.pendingReward)}<small>${usdOf(p.pendingReward)}</small></td>
          <td class="r num">${fmtAmt(p.claimed)}</td>
          <td>${fmtDay(p.startedAt)}</td>
          <td>${fmtDay(p.unlockAt)}<small>${p.matured ? `<span class="tag ok">${L("Vade doldu", "Matured")}</span>` : L(`${left} gün kaldı`, `${left} days left`)}</small></td></tr>`; }).join("")}
        </tbody><tfoot><tr><th>${L("Toplam", "Total")}</th><th></th>
          <th class="r num">${fmtAmt(sum("amount"))}<small>${usdOf(sum("amount"))}</small></th>
          <th class="r num up">+${fmtAmt(daily)}<small>${usdOf(daily)} ${L("/ gün", "/ day")}</small></th>
          <th class="r num">${fmtAmt(sum("pendingReward"))}<small>${usdOf(sum("pendingReward"))}</small></th>
          <th class="r num">${fmtAmt(sum("claimed"))}</th><th></th><th></th></tr></tfoot></table></div>`
      : `<div class="empty">${L("Bu filtrede stake yok.", "No stakes in this filter.")}</div>`}`;
  }

  function renderUsers() {
    const st = D.ov.staking;
    const q = D.q.toLocaleLowerCase(I18N.locale);
    const list = D.users
      .filter((u) => !q || `${u.name} ${u.email} ${u.address} ${u.payoutAddress ?? ""}`.toLocaleLowerCase(I18N.locale).includes(q))
      .sort((a, b) => +(b.staking?.staked ?? 0) - +(a.staking?.staked ?? 0) || b.id - a.id);
    const dev = devStakeCard(D.m, { manage: true });
    body().innerHTML = `
      ${D.tr ? `<div class="adm-treasury">
        <div><span>${L("Hayali USDT cüzdanınız", "Your imaginary USDT wallet")}</span><b class="num">${fmtAmt(D.tr.usdt)} <small>USDT</small></b>
          <small>${L("Üyelere aktardığınız USDT buradan düşer. Simülasyondur, gerçek para değildir.", "USDT you send to members comes from here. It's a simulation, not real money.")}</small></div>
        <button class="btn ghost" id="trAdd">${L("Cüzdana USDT ekle", "Add USDT to wallet")}</button></div>` : ""}
      ${D.tk ? `<div class="adm-treasury tk">
        <div><span>${L(`${esc(T)} cüzdanınız`, `Your ${esc(T)} wallet`)}</span><b class="num">${fmtAmt(D.tk.mst)} <small>${esc(T)}</small></b>
          <small>${+D.tk.initial > 0 ? L(`Kurulumda size ayrılan pay: ${fmtAmt(D.tk.initial)} ${esc(T)} (pay oranı: ${pct(D.tk.sharePct, 2)}).`, `Allocated to you at launch: ${fmtAmt(D.tk.initial)} ${esc(T)} (${pct(D.tk.sharePct, 2)} of supply).`) : L("Kurulumda size pay ayrılmadı.", "No allocation was set at launch.")}
          ${+D.tk.sent > 0 ? L(` Bugüne kadar üyelere ${fmtAmt(D.tk.sent)} ${esc(T)} gönderdiniz.`, ` You've sent ${fmtAmt(D.tk.sent)} ${esc(T)} to members so far.`) : ""}
          ${L(" Üyelere tek tek ya da hepsine birden (airdrop) gönderebilirsiniz.", " Send to members one by one, or to all of them at once (airdrop).")}</small></div>
        <button class="btn" id="tkAll"${D.users.length ? "" : " disabled"}>${L("Tüm üyelere airdrop", "Airdrop to all members")}</button></div>` : ""}
      ${dev ? `<div class="adm-dev">${dev.html}</div>` : ""}
      <div class="adm-bigs">
        ${big(L("Bugün ödenecek toplam ödül", "Total reward due today"), `${fmtAmt(st.dailyReward)} <small>${esc(T)}</small>`, `${usdOf(st.dailyReward)}. ${L("Süren bütün stake'lerin günlük ödülü", "Daily reward of all running stakes")}`, "accent")}
        ${big(L("Toplam stake", "Total staked"), `${fmtAmt(st.staked)} <small>${esc(T)}</small>`, `${usdOf(st.staked)}. ${L(`${st.stakers} üye stake ediyor`, `${st.stakers} members staking`)}`)}
        ${S.config.fixedSupply && !S.config.rewardMint
          ? `
             ${big(L("Birikmiş, çekilmemiş ödül", "Accrued, unclaimed"), `${fmtAmt(st.pendingRewards)} <small>${esc(T)}</small>`, L("Çekildiğinde depodan ödenecek", "Paid from the reserve when claimed"))}
             ${D.m?.pool ? big(L("Ödül deposu", "Reward reserve"), `${fmtAmt(D.m.pool.rewardReserve)} <small>${esc(T)}</small>`, +st.dailyReward > 0 ? L(`Bugünkü hızla yaklaşık ${fmt(+D.m.pool.rewardReserve / +st.dailyReward, 0)} gün yeter`, `About ${fmt(+D.m.pool.rewardReserve / +st.dailyReward, 0)} days at today's rate`) : L("Henüz stake yok", "No stakes yet"), +st.dailyReward > 0 && +D.m.pool.rewardReserve / +st.dailyReward < 30 ? "bad" : "") : ""}`
          : `${big(L("Birikmiş, çekilmemiş ödül", "Accrued, unclaimed"), `${fmtAmt(st.pendingRewards)} <small>${esc(T)}</small>`, `${usdOf(st.pendingRewards)}. ${L("Çekildiğinde basılacak", "Minted when claimed")}`)}`}
        ${D.ov.referrals ? big(L("Referans ödülleri", "Referral rewards"), `${fmtAmt(D.ov.referrals.bonus)} <small>${esc(T)}</small>`, L(`${D.ov.referrals.invited} davetli, ${D.ov.referrals.rewarded} tanesi alım yaptı`, `${D.ov.referrals.invited} invited, ${D.ov.referrals.rewarded} bought`)) : ""}
      </div>
      ${stakesTable(q)}
      <h3 class="adm-h">${L("Üyeler", "Members")}</h3>
      <div class="adm-tools"><label class="field"><div class="input"><input id="admQ" placeholder="${L("Ad, e-posta veya adres ara", "Search name, email or address")}" value="${esc(D.q)}" aria-label="${L("Üye ara", "Search members")}"></div></label>
        <span class="note">${L(`${D.users.length} üye`, `${D.users.length} members`)}</span></div>
      ${list.length ? `<div class="table-wrap"><table class="adm-users"><thead><tr>
          <th>${L("Üye", "Member")}</th><th class="r">${L("Stake", "Staked")}</th><th class="r">${L("Günlük ödül", "Daily reward")}</th><th class="r">${L("Birikmiş ödül", "Unclaimed")}</th><th class="r">${L("Çektiği ödül", "Claimed")}</th><th class="r">USDT</th><th class="r">${esc(T)}</th>${D.tr ? "<th></th>" : ""}</tr></thead><tbody>
        ${list.map((u) => { const s = u.staking; const open = D.open.has(u.id); return `
          <tr class="adm-user${s ? " has" : ""}" ${s ? `data-user="${u.id}" tabindex="0" aria-expanded="${open}"` : ""}>
            <td><b>${esc(I18N.tx(u.name))}</b><small>${esc(u.email)} ${addrLink(u.address)}</small><small class="reg-addr">${u.payoutAddress ? `${L("USDT adresi", "USDT address")}: <code title="${esc(u.payoutAddress)}">${esc(u.payoutAddress)}</code> ${netTag(u.payoutNetwork)}` : `<span class="dim">${L("Kayıtlı USDT adresi yok", "No USDT address on file")}</span>`}</small>${u.referredBy || u.invited ? `<small>${u.referredBy ? L(`Davet eden: ${esc(u.referredBy)}`, `Invited by ${esc(u.referredBy)}`) : ""}${u.referredBy && u.invited ? ". " : ""}${u.invited ? L(`${u.invited} kişiyi davet etti`, `Invited ${u.invited}`) : ""}</small>` : ""}</td>
            <td class="r num">${s ? fmtAmt(s.staked) : `<span class="dim">—</span>`}</td>
            <td class="r num up">${s ? `+${fmtAmt(s.dailyReward)}` : ""}</td>
            <td class="r num">${s ? fmtAmt(s.pendingReward) : ""}</td>
            <td class="r num">${s ? fmtAmt(s.claimed) : ""}</td>
            <td class="r num">${fmtAmt(u.usdt)}</td><td class="r num">${fmtAmt(u.mst)}</td>${D.tr ? `<td class="r"><div class="adm-acts"><button class="btn buy sm" data-grant="${u.id}">${L("USDT gönder", "Send USDT")}</button>${D.tk ? `<button class="btn ghost sm" data-tok="${u.id}">${L(`${esc(T)} gönder`, `Send ${esc(T)}`)}</button>` : ""}</div></td>` : ""}</tr>
          ${open ? `<tr class="adm-detail"><td colspan="${D.tr ? 8 : 7}" data-stakes="${u.id}"><span class="note">${L("Yükleniyor…", "Loading…")}</span></td></tr>` : ""}`; }).join("")}
        </tbody></table></div>
        <p class="note pad">${L(`Stake ve ödüller ${esc(T)} cinsindendir. Bakiyeler üyenin Solana adresinden okunur. Stake eden bir üyenin satırına tıklayınca stake'leri açılır.`, `Stakes and rewards are in ${esc(T)}. Balances are read from each member's Solana address. Click a staking member's row to see each stake.`)}</p>`
      : `<div class="empty">${D.users.length ? L("Aramaya uyan üye yok.", "No members match.") : L("Henüz üye yok.", "No members yet.")}</div>`}`;
    $$("[data-sf]", body()).forEach((b) => (b.onclick = () => { D.sf = b.dataset.sf; renderUsers(); }));
    if (dev) {
      dev.bind(async () => { if (await load()) render(); });
      clearInterval(D.devTimer);
      D.devTimer = setInterval(() => (live() && tab === "users" ? dev.tick() : clearInterval(D.devTimer)), 1000);
    }
    $("#trAdd") && ($("#trAdd").onclick = () => askAmount({
      title: L("Cüzdana USDT ekle", "Add USDT to wallet"),
      note: L("Hayali USDT'dir; yalnızca bu simülasyonda geçerlidir.", "Imaginary USDT, valid only in this simulation."),
      confirm: L("Ekle", "Add"),
      run: async (amount) => {
        D.tr = await api("POST", "/api/admin/treasury", { amount });
        toast(L(`${fmtAmt(amount)} USDT eklendi.`, `Added ${fmtAmt(amount)} USDT.`));
      },
    }));
    $$("[data-grant]", body()).forEach((b) => (b.onclick = (e) => {
      e.stopPropagation();
      const u = D.users.find((x) => x.id === +b.dataset.grant);
      askAmount({
        title: L("Üyeye USDT gönder", "Send USDT to member"),
        head: `<div class="rows"><div><span>${L("Üye", "Member")}</span><span>${esc(I18N.tx(u.name))} <small class="dim">${esc(u.email)}</small></span></div>
          <div><span>${L("Cüzdanınızda", "In your wallet")}</span><span class="num">${fmtAmt(D.tr.usdt)} USDT</span></div></div>`,
        note: L("Tutar üyenin USDT bakiyesine hemen geçer; üye bununla token alıp satabilir ve stake edebilir.", "The amount lands in the member's USDT balance right away; they can buy, sell and stake with it."),
        confirm: L("Gönder", "Send"),
        run: async (amount) => {
          const r = await api("POST", `/api/admin/users/${u.id}/usdt`, { amount });
          D.tr = r.treasury;
          toast(L(`${esc(u.email)} hesabına ${fmtAmt(r.amount)} USDT gönderildi.`, `Sent ${fmtAmt(r.amount)} USDT to ${esc(u.email)}.`));
        },
      });
    }));
    $$("[data-tok]", body()).forEach((b) => (b.onclick = (e) => {
      e.stopPropagation();
      const u = D.users.find((x) => x.id === +b.dataset.tok);
      askAmount({
        unit: T, chips: [1000, 10000, 100000, 1000000],
        title: L(`Üyeye ${T} gönder`, `Send ${T} to member`),
        head: `<div class="rows"><div><span>${L("Üye", "Member")}</span><span>${esc(I18N.tx(u.name))} <small class="dim">${esc(u.email)}</small></span></div>
          <div><span>${L("Cüzdanınızda", "In your wallet")}</span><span class="num">${fmtAmt(D.tk.mst)} ${esc(T)}</span></div></div>`,
        note: L(`Tokenler sizin ${esc(T)} cüzdanınızdan üyenin bakiyesine hemen geçer; üye satabilir ya da stake edebilir.`, `The tokens move from your ${esc(T)} wallet to the member's balance right away; they can sell or stake them.`),
        confirm: L("Gönder", "Send"),
        run: async (amount) => {
          const r = await api("POST", "/api/admin/tokens/send", { to: [u.id], amount });
          D.tk = r.wallet;
          toast(L(`${esc(u.email)} hesabına ${fmtAmt(r.amount)} ${esc(T)} gönderildi.`, `Sent ${fmtAmt(r.amount)} ${esc(T)} to ${esc(u.email)}.`));
        },
      });
    }));
    $("#tkAll") && ($("#tkAll").onclick = () => {
      const n = D.users.length;
      askAmount({
        unit: T, chips: [100, 1000, 10000, 100000],
        title: L("Tüm üyelere airdrop", "Airdrop to all members"),
        head: `<div class="rows"><div><span>${L("Alıcı", "Recipients")}</span><span>${L(`${n} üye`, `${n} members`)}</span></div>
          <div><span>${L("Cüzdanınızda", "In your wallet")}</span><span class="num">${fmtAmt(D.tk.mst)} ${esc(T)}</span></div></div>`,
        label: L("Üye başına miktar", "Amount per member"),
        live: (v) => (+v > 0 ? L(`Toplam: ${fmtAmt(v * n)} ${esc(T)}`, `Total: ${fmtAmt(v * n)} ${esc(T)}`) : ""),
        note: L("Her üyeye aynı miktar gönderilir ve toplam cüzdanınızdan düşer. Geri alınamaz.", "Every member gets the same amount and the total comes out of your wallet. This can't be undone."),
        confirm: L("Gönder", "Send"),
        run: async (amount) => {
          const r = await api("POST", "/api/admin/tokens/send", { to: "all", amount });
          D.tk = r.wallet;
          toast(L(`${r.count} üyeye ${fmtAmt(r.amount)} ${esc(T)} gönderildi (toplam ${fmtAmt(r.total)}).`, `Sent ${fmtAmt(r.amount)} ${esc(T)} to ${r.count} members (total ${fmtAmt(r.total)}).`));
        },
      });
    });
    const q$ = $("#admQ");
    q$.oninput = () => { D.q = q$.value; const pos = q$.selectionStart; renderUsers(); const n = $("#admQ"); n.focus(); n.setSelectionRange(pos, pos); };
    $$("[data-user]", body()).forEach((r) => {
      const toggle = (e) => { if (e.target.closest("a")) return; const id = +r.dataset.user; D.open.has(id) ? D.open.delete(id) : D.open.add(id); renderUsers(); };
      r.onclick = toggle;
      r.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(e); } };
    });
    for (const id of D.open) loadStakes(id);
  }

  /** Tutar soran pencere; onaylanınca run(amount) çalışır ve liste yenilenir */
  async function askAmount({ title, head = "", note, confirm, run, unit = "USDT", chips = [100, 500, 1000, 5000], label, live: preview }) {
    const ok = await confirmDialog({
      title,
      body: `${head}<label class="field"><span>${label || L("Tutar", "Amount")}</span><div class="input"><input id="dlgAmt" inputmode="decimal" placeholder="0" autocomplete="off"><span class="unit">${esc(unit)}</span></div></label>
        <div class="chips">${chips.map((v) => `<button type="button" class="chip" data-amt="${v}">${fmtAmt(v)}</button>`).join("")}</div>
        ${preview ? `<p class="note dlg-live" id="dlgLive"></p>` : ""}
        <p class="note">${note}</p>`,
      onOpen: preview ? () => { const i = $("#dlgAmt"), o = $("#dlgLive"); const up = () => (o.textContent = preview(+toApi(i.value) || 0)); i.addEventListener("input", up); $("#dialog .dlg").addEventListener("click", (e) => { if (e.target.closest("[data-amt]")) setTimeout(up); }); } : undefined,
      confirm,
    });
    if (!ok) return;
    const amount = toApi($("#dlgAmt").value);
    if (!amount || !(+amount > 0)) return toast(L("Geçerli bir tutar girin.", "Enter a valid amount."), true);
    try { await run(amount); } catch (e) { return toast(e.message, true); }
    if (await load()) render();
  }
  document.addEventListener("click", (e) => { const c = e.target.closest("#dialog [data-amt]"); if (c) $("#dlgAmt").value = inNum(c.dataset.amt); });

  async function loadStakes(id) {
    const rows = await api("GET", `/api/admin/users/${id}/stakes`).catch(() => null);
    const cell = $(`[data-stakes="${id}"]`);
    if (!cell || !live()) return;
    if (!rows) return (cell.innerHTML = `<span class="note">${L("Stake'ler yüklenemedi.", "Couldn't load stakes.")}</span>`);
    cell.innerHTML = `<table class="adm-stakes"><thead><tr><th>${L("Plan", "Plan")}</th><th>${L("Başlangıç", "Started")}</th><th>${L("Vade", "Unlocks")}</th><th class="r">${L("Miktar", "Amount")}</th><th class="r">${L("Günlük", "Daily")}</th><th class="r">${L("Birikmiş", "Unclaimed")}</th><th class="r">${L("Çekilen", "Claimed")}</th></tr></thead><tbody>
      ${rows.map((s) => `<tr><td>${pct(s.dailyPct, 2)}/${L("gün", "day")}</td><td>${fmtDay(s.startedAt)}</td>
        <td>${s.matured ? `<span class="tag ok">${L("Vade doldu", "Matured")}</span>` : fmtDay(s.unlockAt)}</td>
        <td class="r num">${fmtAmt(s.amount)}</td><td class="r num up">${s.matured ? "" : `+${fmtAmt(s.dailyReward)}`}</td><td class="r num">${fmtAmt(s.pendingReward)}</td><td class="r num">${fmtAmt(s.claimed)}</td></tr>`).join("")}
      </tbody></table>`;
  }

  function renderMoney() {
    const o = D.ov;
    const fp = o.feePayer;
    body().innerHTML = `
      <div class="adm-bigs">
        ${big(L("Likidite kasası", "Liquidity vault"), `${fmtAmt(o.pool.reserve)} <small>USDT</small>`, L("Satışlar buradan ödenir; siz dahil kimse çekemez", "Sales are paid from here; nobody, you included, can withdraw it"))}
        ${big(L("Ücret geliriniz", "Your fee income"), `${fmtAmt(o.feeIncome)} <small>USDT</small>`, L(`Alım ve satışlardan ${pct(o.pool.feePct, 2)}`, `${pct(o.pool.feePct, 2)} of buys and sells`), "good")}
        ${big(L("Üyelerin adreslerinde", "In members' addresses"), `${fmtAmt(o.members.usdt)} <small>USDT</small>`, L(`ve ${fmtAmt(o.members.mst)} ${esc(T)}`, `and ${fmtAmt(o.members.mst)} ${esc(T)}`))}
      </div>
      <div class="rows adm-rows pad">
        <div><span>${L("Fiyat", "Price")}</span><span class="num">${fmtPrice(o.pool.price)} USDT</span></div>
        ${D.m?.pool ? `<div><span>${D.m.pool.rewardMint ? L("Toplam arz (ödüllerle artar)", "Total supply (grows with rewards)") : L("Toplam arz (sabit)", "Total supply (fixed)")}</span><span class="num">${fmtAmt(o.pool.supply)} ${esc(T)}</span></div>
          <div><span>${L("Havuzdaki", "In the pool")}</span><span class="num">${fmtAmt(D.m.pool.tokens)} ${esc(T)}</span></div>
          ${D.m.pool.rewardReserve != null ? `<div><span>${L("Ödül deposu", "Reward reserve")}</span><span class="num">${fmtAmt(D.m.pool.rewardReserve)} ${esc(T)}</span></div>` : ""}
          ${D.tk ? `<div><span>${L("Yönetici cüzdanında", "In the admin wallet")}</span><span class="num">${fmtAmt(D.tk.mst)} ${esc(T)}</span></div>` : ""}
          <div><span>${D.tk ? L("Üyelerin elinde ve stake'te", "Held and staked by members") : L("Havuz dışında", "Outside the pool")}</span><span class="num">${fmtAmt(o.members?.held ?? (D.tk ? Math.max(0, +D.m.pool.circulating - +D.tk.mst) : D.m.pool.circulating))} ${esc(T)}</span></div>`
        : `<div><span>${L("Dolaşımdaki", "Supply")} ${esc(T)}</span><span class="num">${fmtAmt(o.pool.supply)}</span></div>`}
        <div><span>${L("Stake edilen", "Staked")}</span><span class="num">${fmtAmt(o.pool.totalStaked)} ${esc(T)}</span></div>
        <div><span>${L("Son 24 saatteki işlem", "Trades in 24h")}</span><span class="num">${o.trades24h}</span></div>
        <div><span>${L("Alım", "Buying")}</span>${o.chain.paused ? `<span class="tag bad">${L("Durduruldu", "Paused")}</span>` : `<span class="tag ok">${L("Açık", "Open")}</span>`}</div>
        ${fp ? `<div><span>${L("Ağ ücreti cüzdanı", "Network fee wallet")}</span><span>${addrLink(fp.address)} <b class="num ${fp.sol < 0.05 ? "down" : ""}">${fmt(fp.sol, 4)} SOL</b></span></div>` : ""}
        ${o.chain.reserveVault ? `<div><span>${L("Kasa adresi", "Vault address")}</span>${addrLink(o.chain.reserveVault)}</div>` : ""}
        ${o.chain.feeRecipient ? `<div><span>${L("Ücret hesabı", "Fee account")}</span>${addrLink(o.chain.feeRecipient)}</div>` : ""}
        ${o.chain.programId ? `<div><span>${L("Program", "Program")}</span>${addrLink(o.chain.programId)}</div>` : ""}
      </div>
      ${fp && fp.sol < 0.05 ? `<p class="note warn pad">${L("Ağ ücreti cüzdanında SOL azaldı. Üyelerin işlemleri bu cüzdandan ödenir; yukarıdaki adrese SOL gönderin.", "The network fee wallet is low on SOL. Members' transactions are paid from it; send SOL to the address above.")}</p>` : ""}
      <p class="note pad">${L("Üyelerin parası kendi adreslerinde durur; bu adreslerin anahtarları sunucudaki ana anahtardan (CUSTODY_MASTER_SEED) türetilir.", "Members' money sits at their own addresses; their keys derive from the server's master key (CUSTODY_MASTER_SEED).")}</p>`;
  }

  function renderSettings() {
    if (SIM) return renderSimPlans();
    body().innerHTML = `<section class="adm-sec">
      <p class="note">${L("Planlar, işlem ücreti ve alımı durdurma Solana programında tutulur. Bunları yalnızca programın yönetici cüzdanı değiştirebilir; site yalnızca gösterir. Değişiklik yalnızca yeni stake'lere uygulanır.", "Plans, the trading fee and pausing live in the Solana program. Only the program's admin wallet can change them; the site only shows them. Changes apply to new stakes only.")}</p>
      <div class="table-wrap"><table><thead><tr><th>${L("Plan", "Plan")}</th><th class="r">${L("Günlük", "Daily")}</th><th class="r">${L("Kilit", "Lock")}</th><th class="r">${L("Cayma bedeli", "Early-exit fee")}</th><th class="r">${L("En az", "Minimum")}</th><th>${L("Durum", "Status")}</th></tr></thead><tbody>
        ${D.ov.plans.map((p) => `<tr><td>#${p.index + 1}</td><td class="r num">${pct(p.dailyPct, 2)}</td><td class="r">${p.lockDays ? L(`${p.lockDays} gün`, `${p.lockDays} days`) : L("Yok", "None")}</td>
          <td class="r num">${pct(p.earlyPenaltyPct, 2)}</td><td class="r num">${fmtAmt(p.minAmount)} ${esc(T)}</td><td>${p.active ? `<span class="tag ok">${L("Açık", "Open")}</span>` : `<span class="tag">${L("Kapalı", "Closed")}</span>`}</td></tr>`).join("")}
      </tbody></table></div></section>`;
  }

  function depAddrSection() {
    const A = D.depAddr || {};
    const nets = S.config.payoutNetworks || ["SOL", "BSC", "TRX"];
    const ph = { SOL: L("Solana adresi (32-44 karakter)", "Solana address (32-44 chars)"), BSC: L("0x ile başlayan BEP20 adresi", "BEP20 address starting with 0x"), TRX: L("T ile başlayan TRC20 adresi", "TRC20 address starting with T") };
    return `<h3 class="adm-h">${L("Yatırma adresleri", "Deposit addresses")}</h3>
      <section class="adm-sec dep-addrs">
        <p class="note">${L("Her ağ için platformun USDT yatırma adresini girin. Üye, kayıt olurken hangi ağı seçtiyse cüzdan ekranında o ağın adresini görür. Adresi boş bırakılan ağdaki üyeler yatırma bildirimi yapamaz.", "Enter the platform's USDT deposit address for each network. Each member sees the address for the network they chose at sign-up. Members on a network left empty can't report deposits.")}</p>
        ${nets.map((n) => `<label class="field"><span>${NET_NAME[n]} ${A[n] ? `<span class="tag ok">${L("Ayarlı", "Set")}</span>` : `<span class="tag warn">${L("Ayarlanmadı", "Not set")}</span>`}</span><div class="input"><input class="text mono" data-dep-net="${n}" value="${esc(A[n] ?? "")}" placeholder="${ph[n]}" autocomplete="off" spellcheck="false"></div></label>`).join("")}
        <p class="note warn">${L("Adresleri dikkatle kontrol edin: üyeler bu adreslere para gönderir. Her adres yalnızca kendi ağında kullanılmalı; yanlış ağa gönderilen para kaybolur.", "Check the addresses carefully: members send money to them. Each address works only on its own network; money sent over the wrong network is lost.")}</p>
        <p class="error-text" id="depAddrErr" hidden></p>
        <button class="btn" id="depAddrSave">${L("Adresleri kaydet", "Save addresses")}</button>
      </section>`;
  }
  function bindDepAddr() {
    const btn = $("#depAddrSave");
    if (!btn) return;
    btn.onclick = () => busy(btn, async () => {
      const vals = {};
      $$("[data-dep-net]", body()).forEach((i) => (vals[i.dataset.depNet] = i.value.trim()));
      $("#depAddrErr").hidden = true;
      for (const [n, v] of Object.entries(vals)) {
        if (v && !NET_RE[n].test(v)) { $("#depAddrErr").textContent = L(`${NET_NAME[n]} adresi bu ağa ait görünmüyor.`, `The ${NET_NAME[n]} address doesn't look right for that network.`); $("#depAddrErr").hidden = false; return; }
      }
      const ok = await confirmDialog({
        title: L("Yatırma adreslerini kaydet", "Save deposit addresses"),
        body: `<div class="rows">${Object.entries(vals).map(([n, v]) => `<div><span>${NET_NAME[n]}</span>${v ? `<code class="wrap">${esc(v)}</code>` : `<span class="dim">${L("Boş", "Empty")}</span>`}</div>`).join("")}</div><p class="note">${L("Üyeler bundan sonra bu adresleri görecek.", "Members will see these addresses from now on.")}</p>`,
        confirm: L("Kaydet", "Save"),
      });
      if (!ok) return;
      D.depAddr = await api("POST", "/api/admin/deposit-addresses", vals);
      toast(L("Yatırma adresleri kaydedildi.", "Deposit addresses saved."));
      render();
    });
  }

  function renderSimPlans() {
    body().innerHTML = `${depAddrSection()}<h3 class="adm-h">${L("Stake planları", "Staking plans")}</h3><section class="adm-sec">
      <p class="note">${L("Stake planlarını buradan değiştirebilirsiniz. Değişiklik yalnızca bundan sonra açılan stake'lere uygulanır; açık stake'ler başladıkları koşulla devam eder.", "Change the staking plans here. Changes apply only to stakes opened from now on; open stakes keep the terms they started with.")}</p>
      ${D.ov.plans.map((p) => `<form class="plan-edit" data-plan="${p.index}">
        <b>${L("Plan", "Plan")} #${p.index + 1}</b>
        <label class="field"><span>${L("Günlük oran", "Daily rate")}</span><div class="input"><input name="dailyPct" inputmode="decimal" value="${inNum(String(p.dailyPct))}"><span class="unit">%</span></div></label>
        <label class="field"><span>${L("Kilit", "Lock")}</span><div class="input"><input name="lockDays" inputmode="numeric" value="${p.lockDays}"><span class="unit">${L("gün", "days")}</span></div></label>
        <label class="field"><span>${L("Cayma bedeli", "Early-exit fee")}</span><div class="input"><input name="earlyPenaltyPct" inputmode="decimal" value="${inNum(String(p.earlyPenaltyPct))}"><span class="unit">%</span></div></label>
        <label class="field"><span>${L("En az stake", "Minimum stake")}</span><div class="input"><input name="minAmount" inputmode="decimal" value="${inNum(String(p.minAmount))}"><span class="unit">${esc(T)}</span></div></label>
        <label class="check"><input type="checkbox" name="active"${p.active ? " checked" : ""}> ${L("Açık", "Open")}</label>
        <button class="btn buy">${L("Kaydet", "Save")}</button>
      </form>`).join("")}</section>`;
    bindDepAddr();
    $$("[data-plan]", body()).forEach((f) => (f.onsubmit = (e) => {
      e.preventDefault();
      const d = new FormData(f);
      busy($("button", f), async () => {
        await api("POST", `/api/admin/plans/${f.dataset.plan}`, {
          dailyPct: toApi(d.get("dailyPct")), lockDays: d.get("lockDays"), earlyPenaltyPct: toApi(d.get("earlyPenaltyPct")), minAmount: toApi(d.get("minAmount")), active: d.get("active") === "on",
        });
        toast(L("Plan kaydedildi.", "Plan saved."));
        if (await load()) render();
      });
    }));
  }

  if (await load()) render();
  every(15000, async () => {
    if (!(await load().catch(() => false))) return;
    if (!typing()) render();
  });
}

// ---------------------------------------------------------------- Davet

async function viewInvite(app) {
  const r = await api("GET", "/api/me/referrals");
  const link = `${location.origin}${location.pathname}#/giris?mod=kayit&ref=${encodeURIComponent(r.code)}`;
  const pc = pct(r.bonusPct, 0);
  app.innerHTML = `<div class="page-head"><h1>${L("Davet et", "Invite")}</h1></div>
  <div class="invite">
    <section class="panel"><div class="panel-b">
      <p class="lead">${L(`Davet ettiğiniz kişi ilk alımını yaptığında, aldığı ${esc(sym())} miktarının ${pc}'u kadar ${esc(sym())} sizin adınıza otomatik stake edilir.`, `When someone you invite makes their first purchase, ${pc} of the ${esc(sym())} they buy is staked in your name automatically.`)}</p>
      <label class="field"><span>${L("Davet bağlantınız", "Your invite link")}</span><div class="input"><input class="text" id="refLink" readonly value="${esc(link)}"></div></label>
      <div class="row-btns"><button class="btn" id="copyLink">${L("Bağlantıyı kopyala", "Copy link")}</button>
        <span class="note">${L("Davet kodunuz", "Your invite code")}: <b class="num">${esc(r.code)}</b> <button class="linkbtn" id="copyCode">${L("Kopyala", "Copy")}</button></span></div>
      <ul class="rules">
        <li>${L("Ödül her davetli için bir kez, yalnızca ilk alımında verilir.", "The reward is given once per person, on their first purchase only.")}</li>
        <li>${S.config.fixedSupply && !S.config.rewardMint
          ? L("Ödül, ödül deposundan ödenir ve 90 günlük plana kilitlenir: günlük %1 kazandırır, kazancını istediğiniz an çekebilirsiniz.", "The reward is paid from the reward reserve and locked in the 90-day plan: it earns 1% a day and you can claim those earnings any time.")
          : L("Ödülü Solana programı basar ve 90 günlük plana kilitler: günlük %1 kazandırır, kazancını istediğiniz an çekebilirsiniz.", "The Solana program mints it and locks it in the 90-day plan: it earns 1% a day and you can claim those earnings any time.")}</li>
        <li>${L("Ödülün kendisi 90 gün dolmadan bozdurulamaz ve satılamaz. Vade dolunca serbest kalır.", "The reward itself can't be ended or sold before the 90 days are up. After that it's yours to keep or sell.")}</li>
      </ul>
    </div></section>
    <section class="panel"><div class="panel-h"><h2>${L("Davet ettikleriniz", "People you invited")}</h2>
      <span class="note">${L("Toplam ödül", "Total reward")}: <b class="num up">${fmtAmt(r.totalBonus)} ${esc(sym())}</b></span></div>
      ${r.invited.length ? `<div class="table-wrap"><table><thead><tr><th>${L("Üye", "Member")}</th><th>${L("Katıldı", "Joined")}</th><th class="r">${L("Ödülünüz", "Your reward")}</th></tr></thead><tbody>
        ${r.invited.map((x) => `<tr><td>${esc(x.name)}</td><td>${fmtDay(x.joinedAt)}</td><td class="r num">${x.bonus == null ? `<span class="dim">${L("Alım bekleniyor", "Waiting for first buy")}</span>` : `<span class="up">+${fmtAmt(x.bonus)} ${esc(sym())}</span>`}</td></tr>`).join("")}
      </tbody></table></div>` : `<div class="empty">${L("Henüz kimse bağlantınızla kayıt olmadı. Bağlantıyı paylaşarak başlayın.", "Nobody has signed up with your link yet. Share it to get started.")}</div>`}
    </section>
  </div>`;
  $("#copyLink").onclick = () => copyText(link);
  $("#copyCode").onclick = () => copyText(r.code);
}

// ---------------------------------------------------------------- Geliştirici payı kartı

/** Kilitli geliştirici payı; m: /api/market yanıtı. Döner: { html, tick, bind } */
function devStakeCard(m, { manage = false } = {}) {
  const d = m.dev;
  if (!d) return null;
  const at = Date.now();
  const nowS = () => m.now + (Date.now() - at) / 1000;
  const lock = d.unlockTs - d.startTs;
  const earned = () => +d.amount * (d.dailyPct / 100) * Math.min(Math.max(0, nowS() - d.startTs), lock) / 86400;
  const claimed = +(d.rewardClaimed ?? 0);
  const claimable = () => Math.max(0, earned() - claimed);
  const remaining = Math.max(0, +d.amount - +(d.principalMinted ?? 0)) + Math.max(0, +d.reward - claimed);
  // Tek basım arzın en fazla %1'i ve saatte bir: büyük pay fiyatı bir anda değil kademeli etkiler.
  const cap = +(d.mintCap ?? Infinity);
  const nextAt = (d.lastMintTs ?? 0) + (d.mintInterval ?? 0);
  const cooling = () => nowS() < nextAt;
  const claimNow = () => Math.min(claimable(), cap);
  const releaseNow = () => Math.min(remaining, cap);
  const nextTxt = () => fmtTime(nextAt);
  const daysLeft = () => Math.max(0, Math.ceil((d.unlockTs - nowS()) / 86400));
  const unlocked = () => nowS() >= d.unlockTs;
  const T = esc(sym());
  const html = `<div class="panel dev-stake" id="devStake">
    <div class="panel-h"><h2>${L("Geliştirici payı", "Developer allocation")}</h2>
      <span class="tag ${d.released ? "ok" : unlocked() ? "warn" : ""}" id="devTag">${d.released ? L("Basıldı", "Minted") : unlocked() ? L("Kilit açıldı", "Unlocked") : L(`${daysLeft()} gün kilitli`, `Locked ${daysLeft()} days`)}</span></div>
    <div class="panel-b">
      <div class="dev-figs">
        <div><span>${L("Kilitli stake", "Locked stake")}</span><b class="num">${fmtAmt(d.amount)} <small>${T}</small></b></div>
        <div><span>${L("Çekilebilir ödül", "Claimable reward")} (${L("günlük", "daily")} ${pct(d.dailyPct, 0)})</span><b class="num up" id="devEarned">${fmt(d.released ? 0 : claimable(), 4, 4)} <small>${T}</small></b></div>
        <div><span>${d.released ? L("Toplam basılan", "Total minted") : L("Kilit açılınca basılacak", "Minted at unlock")}</span><b class="num">${fmtAmt(d.released ? d.total : remaining)} <small>${T}</small></b></div>
      </div>
      <div class="dev-bar" aria-hidden="true"><i id="devBar" style="width:${Math.min(100, ((nowS() - d.startTs) / lock) * 100).toFixed(2)}%"></i></div>
      <div class="rows">
        <div><span>${L("Başlangıç", "Started")}</span><span>${fmtDay(d.startTs)}</span></div>
        <div><span>${L("Kilit açılışı", "Unlocks")}</span><span>${fmtDay(d.unlockTs)}</span></div>
        <div><span>${L("Çekilen ödül", "Reward claimed")}</span><span class="num">${fmtAmt(claimed)} ${T}</span></div>
        ${d.released ? "" : `<div><span>${L("Tek basımda en fazla", "Most per mint")}</span><span class="num">${fmtAmt(cap)} ${T} <small>(${L("arzın %1'i, saatte bir", "1% of supply, hourly")})</small></span></div>`}
        ${!d.released && cooling() ? `<div><span>${L("Sonraki basım", "Next mint")}</span><span>${nextTxt()}</span></div>` : ""}
        <div><span>${L("Cüzdan", "Wallet")}</span>${addrLink(d.wallet)}</div>
      </div>
      ${manage && !d.released ? `<div class="dev-act">
        <button class="btn buy" id="devClaim"${cooling() ? " disabled" : ""}>${cooling() ? L(`Sonraki çekim ${nextTxt()}`, `Next claim ${nextTxt()}`) : L("Ödülü çek", "Claim reward")}</button>
        <button class="btn${unlocked() && !cooling() ? "" : " ghost"}" id="devRelease"${unlocked() && !cooling() ? "" : " disabled"}>${!unlocked() ? L(`Pay ${daysLeft()} gün sonra basılır`, `Allocation mints in ${daysLeft()} days`) : cooling() ? L(`Sonraki basım ${nextTxt()}`, `Next mint ${nextTxt()}`) : L(`Payı bas (${fmtAmt(releaseNow())} ${T})`, `Mint allocation (${fmtAmt(releaseNow())} ${T})`)}</button></div>` : ""}
      <p class="note">${d.released
        ? L("Pay ve ödülü geliştirici cüzdanına basıldı.", "The allocation and its reward were minted to the developer wallet.")
        : L(`Pay ${lock / 86400} gün kilitli kalır, bozdurulamaz ve satılamaz. Ödülü diğer stake'ler gibi çekebilirsiniz; çekilen ödül geliştirici cüzdanına basılır ve satılabilir. Kilit açılınca pay ve kalan ödül basılır. Fiyat sert düşmesin diye her basım arzın en fazla %1'i kadardır ve saatte bir yapılabilir.`, `The allocation stays locked for ${lock / 86400} days and can't be withdrawn or sold. Like any stake, you can claim the reward; it's minted to the developer wallet and can be sold. At unlock the allocation and any remaining reward are minted. So the price doesn't drop sharply, each mint is at most 1% of supply and can happen once an hour.`)}</p>
    </div></div>`;
  const tick = () => {
    const e = $("#devEarned");
    if (!e) return;
    e.innerHTML = `${fmt(d.released ? 0 : claimable(), 4, 4)} <small>${T}</small>`;
    const bar = $("#devBar");
    if (bar) bar.style.width = `${Math.min(100, ((nowS() - d.startTs) / lock) * 100).toFixed(2)}%`;
  };
  // Geliştirici cüzdanı sitedeki adresse sunucu imzalar; dış cüzdansa işlem orada imzalanır.
  async function act(kind) {
    const path = `/api/admin/dev/${kind}`;
    const r = await api("POST", path, {});
    if (!r.needWallet) return;
    await loadScript("/chain.js");
    const w = window.MstChain.findWallet();
    if (!w) throw new Error(L("Geliştirici cüzdanı bu sitede değil. Phantom ya da Solflare ile bağlanın.", "The developer wallet isn't on this site. Connect with Phantom or Solflare."));
    await w.connect();
    const { tx } = await api("POST", path, { wallet: w.publicKey.toString() });
    const signed = await w.signTransaction(window.MstChain.txFromBase64(tx));
    await api("POST", path, { signed: window.MstChain.txToBase64(signed, true) });
  }
  const bind = (onDone) => {
    const c = $("#devClaim");
    if (c) c.onclick = () => busy(c, async () => {
      const amt = claimNow();
      if (amt <= 0) throw new Error(L("Çekilecek ödül yok.", "No reward to claim."));
      await act("claim");
      toast(L(`${fmtAmt(amt)} ${T} ödül çekildi.`, `Claimed ${fmtAmt(amt)} ${T}.`));
      refreshBalances().catch(() => {});
      onDone?.();
    });
    const b = $("#devRelease");
    if (b) b.onclick = () => busy(b, async () => {
      const ok = await confirmDialog({
        title: L("Geliştirici payını bas", "Mint the developer allocation"),
        body: `<div class="rows"><div><span>${L("Bu seferde basılacak", "Minted now")}</span><b class="num">${fmtAmt(releaseNow())} ${T}</b></div><div><span>${L("Kalan", "Remaining")}</span><span class="num">${fmtAmt(remaining - releaseNow())} ${T}</span></div><div><span>${L("Cüzdan", "Wallet")}</span><code class="wrap">${esc(d.wallet)}</code></div></div>
          <p class="note">${L("Arz bu kadar artar ve fiyat en fazla yaklaşık %1 düşer. Kalan kısım saatte bir, her seferinde arzın en fazla %1'i olarak basılır.", "Supply grows by this much and the price falls by about 1% at most. The rest mints hourly, at most 1% of supply each time.")}</p>`,
        confirm: L("Bas", "Mint"),
      });
      if (!ok) return;
      const amt = releaseNow();
      await act("release");
      toast(L(`${fmtAmt(amt)} ${T} basıldı.`, `Minted ${fmtAmt(amt)} ${T}.`));
      refreshBalances().catch(() => {});
      onDone?.();
    });
  };
  return { html, tick, bind };
}

// ---------------------------------------------------------------- Token kurulumu (white label)

function viewNotReady(app) {
  app.innerHTML = `<div class="page-head"><div><h1>${L("Site hazırlanıyor", "Getting ready")}</h1>
    <p>${L("Token henüz kurulmadı. Yönetici kurulumu tamamlayınca alım ve stake burada açılacak.", "The token isn't set up yet. Buying and staking open here once the admin finishes setup.")}</p></div></div>`;
}

function loadScript(src) {
  return new Promise((ok, fail) => {
    if ([...document.scripts].some((x) => x.src.endsWith(src))) return ok();
    const el = document.createElement("script");
    el.src = src;
    el.onload = ok;
    el.onerror = () => fail(new Error(L("Cüzdan modülü yüklenemedi", "Couldn't load the wallet module")));
    document.head.append(el);
  });
}

/** Logoyu 256 px kare PNG'ye küçültür (en fazla 256 KB). */
function readLogo(file) {
  return new Promise((ok, fail) => {
    const type = file.type || ({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" })[(file.name.split(".").pop() || "").toLowerCase()] || "";
    if (!/^image\/(png|jpeg|webp)$/.test(type)) return fail(new Error(L("Logo PNG, JPEG ya da WebP olmalı", "The logo must be PNG, JPEG or WebP")));
    const img = new Image();
    img.onload = () => {
      const n = 256, c = document.createElement("canvas");
      c.width = c.height = n;
      const k = Math.max(n / img.width, n / img.height);
      const w = img.width * k, h = img.height * k;
      c.getContext("2d").drawImage(img, (n - w) / 2, (n - h) / 2, w, h);
      URL.revokeObjectURL(img.src);
      // Fotoğraf gibi ayrıntılı görsellerde PNG 256 KB'ı aşabilir; o zaman WebP/JPEG olarak küçültülür.
      const big = (u) => u.length * 0.75 > 240 * 1024;
      let url = c.toDataURL("image/png");
      if (big(url)) url = c.toDataURL("image/webp", 0.9);
      if (big(url) || !/^data:image\/(png|webp)/.test(url)) url = c.toDataURL("image/jpeg", 0.9);
      ok(url);
    };
    img.onerror = () => fail(new Error(L("Görsel okunamadı", "Couldn't read the image")));
    img.src = URL.createObjectURL(file);
  });
}

async function viewSetup(app) {
  const sim = S.config.chain.kind === "sim";
  // Simülasyon (sabit arz): toplam arz, likidite ve yönetici payı seçilir; alım-satım havuzdan yapılır.
  const POOL = sim && !!S.config.fixedSupply;
  const st = { wallet: null, provider: null, logo: null, summary: null, err: null };
  const MOTIONS = [
    ["mid", L("Dengeli", "Balanced"), L("500 USDT'lik alım ya da satım fiyatı ~%0,5 oynatır", "A 500 USDT buy or sell moves the price ~0.5%")],
    ["high", L("Hareketli", "Lively"), L("500 USDT'lik alım ya da satım fiyatı ~%1 oynatır", "A 500 USDT buy or sell moves the price ~1%")],
    ["low", L("Sakin", "Calm"), L("500 USDT'lik alım ya da satım fiyatı ~%0,1 oynatır", "A 500 USDT buy or sell moves the price ~0.1%")],
  ];
  app.innerHTML = `
    <div class="page-head"><div><h1>${L("Yönetim", "Admin")}</h1><h2 class="sub-h">${L("Token kurulumu", "Token setup")}</h2>
      <p>${POOL
        ? L("Bir kez yapılır. Toplam arzın yönetici payı dışında kalanı, koyduğunuz likiditeyle havuza girer; alım ve satımlar bu havuzdan yapılır, stake ve davet ödülleri kendiliğinden işler.", "You do this once. Everything except the admin share goes into the pool with the liquidity you add; buys and sells trade against it, and staking and invite rewards run on their own.")
        : L("Bir kez yapılır. Cüzdanınız imzalar ve ağ ücretlerini öder; sonrasında alımda basım, satımda yakım, stake ve davet ödülleri kendiliğinden işler.", "You do this once. Your wallet signs and pays the network fees; after that, minting on buys, burning on sells, staking and invite rewards run on their own.")}</p></div></div>
    <div class="setup">
      <form class="setup-form" id="setupForm" autocomplete="off" novalidate>
        <section class="panel setup-step"><h2>${L("Cüzdan", "Wallet")}</h2>
          ${sim
            ? `<p class="note">${L("Demo: gerçek cüzdan yerine yönetici hesabınızın adresi kullanılır; kasaya konacak test USDT otomatik eklenir.", "Demo: your admin account's address stands in for a wallet; the test USDT for the vault is added automatically.")}</p>`
            : `<div class="wallet-row"><button type="button" class="btn" id="connect">${L("Cüzdanı bağla", "Connect wallet")}</button><code id="walletAddr" class="wrap"></code></div>
               <p class="note">${L("Phantom ya da Solflare. Bu cüzdan tokenin yöneticisi olur; kasaya konacak USDT ve yaklaşık 0,05 SOL bulunmalı.", "Phantom or Solflare. This wallet becomes the token's admin; it needs the vault's USDT and about 0.05 SOL.")}</p>`}
        </section>
        <section class="panel setup-step"><h2>${L("Token", "Token")}</h2>
          <div class="setup-id">
            <label class="logo-pick" id="logoPick"><input type="file" id="logoFile" accept="image/png,image/jpeg,image/webp"><span class="logo-img" id="logoImg">${L("Logo", "Logo")}</span></label>
            <div class="setup-fields">
              <label class="field"><span>${L("Ad", "Name")}</span><div class="input"><input name="name" maxlength="32" placeholder="${L("Ör. Acme Coin", "e.g. Acme Coin")}"></div></label>
              <label class="field"><span>${L("Sembol", "Symbol")}</span><div class="input"><input name="symbol" maxlength="10" placeholder="ACME" style="text-transform:uppercase"></div></label>
            </div>
          </div>
          <p class="note">${L("Logo kare olarak 256 px'e küçültülür. Ad, sembol ve logo Solana'daki token bilgisine yazılır.", "The logo is cropped square to 256 px. Name, symbol and logo are written to the token's Solana metadata.")}</p>
        </section>
        ${POOL ? `<section class="panel setup-step"><h2>${L("Arz, likidite ve yönetici payı", "Supply, liquidity and admin share")}</h2>
          <div class="grid2">
            <label class="field"><span>${L("Toplam arz", "Total supply")}</span><div class="input"><input name="totalSupply" inputmode="decimal" value="${inNum("1000000000")}"><span class="unit" data-sym>TOKEN</span></div></label>
            <label class="field"><span>${L("Likidite (kasaya konacak)", "Liquidity (into the vault)")}</span><div class="input"><input name="liquidity" inputmode="decimal" value="${inNum("8500000")}"><span class="unit">USDT</span></div></label>
          </div>
          <label class="field share-field"><span>${L("Yönetici payı (toplam arzın yüzdesi)", "Admin share (percent of total supply)")}</span>
            <div class="share-row"><input type="range" id="shareRange" min="0" max="50" step="1" value="10" aria-label="${L("Yönetici payı", "Admin share")}"><div class="input"><input name="adminSharePct" inputmode="decimal" value="10"><span class="unit">%</span></div></div></label>
          <p class="note">${L("Yönetici payı sizin token cüzdanınızda kalır; yönetim panelinden üyelere tek tek ya da hepsine birden (airdrop) gönderebilir, satabilir ya da stake edebilirsiniz. Kalan arz likiditeyle havuza girer ve başlangıç fiyatı likidite ÷ havuzdaki token olur. Pay büyüdükçe havuz küçülür: fiyat yükselir ama işlemler fiyatı daha çok oynatır.", "The admin share stays in your token wallet; from the admin panel you can send it to members one by one or all at once (airdrop), sell it or stake it. The rest goes into the pool with the liquidity, and the starting price is liquidity ÷ tokens in the pool. A larger share means a smaller pool: a higher price, but trades move it more.")}</p>
        </section>` : `<section class="panel setup-step"><h2>${L("Fiyat ve başlangıç arzı", "Price and starting supply")}</h2>
          <div class="grid2">
            <label class="field"><span>${L("Başlangıç fiyatı", "Starting price")}</span><div class="input"><input name="price" inputmode="decimal" value="${inNum("0.1")}"><span class="unit">USDT</span></div></label>
            <label class="field"><span>${L("Başlangıç arzı (size verilir)", "Starting supply (yours)")}</span><div class="input"><input name="initialSupply" inputmode="decimal" value="${inNum("1000")}"><span class="unit" data-sym>TOKEN</span></div></label>
          </div>
          <fieldset class="motion"><legend>${L("Fiyat hareketi", "Price movement")}</legend>
            ${MOTIONS.map(([v, t, d], i) => `<label><input type="radio" name="motion" value="${v}"${i === 0 ? " checked" : ""}><b>${t}</b><span>${d}</span></label>`).join("")}</fieldset>
          <p class="note">${L("Başlangıç arzı alıcıların alabileceği miktarı sınırlamaz: her alımda yeni token basılır, her satışta yakılır. Bu tokenler size verilir ve karşılığı olan USDT'yi siz kasaya koyarsınız; düşük tutarsanız (ör. 1.000) kasaya daha az USDT koyarsınız. Fiyatın ne kadar oynayacağını başlangıç arzı değil, “Fiyat hareketi” seçimi belirler.", "The starting supply doesn't limit how much buyers can get: every buy mints new tokens, every sale burns them. These tokens are yours and you put the matching USDT into the vault; keep it low (e.g. 1,000) and you put in less USDT. How much the price moves is set by “Price movement”, not by the starting supply.")}</p>
        </section>`}
        <section class="panel setup-step"><h2>${L("Geliştirici payı", "Developer allocation")}</h2>
          <div class="grid2">
            <label class="field"><span>${L("Miktar", "Amount")}</span><div class="input"><input name="devAmount" inputmode="decimal" value="0"><span class="unit" data-sym>TOKEN</span></div></label>
            ${sim ? "" : `<label class="field"><span>${L("Cüzdan (isteğe bağlı)", "Wallet (optional)")}</span><div class="input"><input name="devWallet" placeholder="${L("Boşsa sitedeki adresiniz", "Your site address if empty")}"></div></label>`}
          </div>
          <p class="note">${L("90 günlük planda kilitli stake olarak başlar ve günlük %1 kazanır. Ödülü diğer stake'ler gibi her an çekebilirsiniz; pay kilit açılınca basılır. Cüzdanı boş bırakırsanız pay ve ödüller sitedeki yönetici adresinize gelir: sitede satabilir, stake edebilir ya da kendi cüzdanınıza çekebilirsiniz. Pay herkese açık olarak Piyasa sayfasında görünür.", "Starts as a stake locked in the 90-day plan, earning 1% a day. Like any stake you can claim the reward at any time; the allocation mints at unlock. Leave the wallet empty and the allocation and rewards go to your admin address on this site: sell, stake or withdraw them to your own wallet. It's shown publicly on the Market page.")}</p>
        </section>
      </form>
      <aside class="panel setup-sum"><div class="panel-b">
        <div class="sum-head"><span class="logo-img sm" id="sumLogo"></span><div><b id="sumName">–</b><span id="sumSym" class="note"></span></div></div>
        <div class="rows" id="sumRows"><div><span>${L("Bilgileri girin", "Fill in the details")}</span><span></span></div></div>
        <div id="sumWarn"></div>
        <button class="btn block" id="launch" type="button">${L("Tokeni oluştur", "Create token")}</button>
        <p class="note" id="launchNote">${POOL ? L("Simülasyon: kasaya konacak hayali USDT otomatik eklenir.", "Simulation: the imaginary USDT for the vault is added automatically.") : sim ? L("Demo: işlem gerçekleşmez, taklit zincirde kurulur.", "Demo: nothing real happens; it's set up on the simulated chain.") : L("İki işlem imzalanır: tokeni oluşturma ve ilk likidite. Ağ ücreti yaklaşık 0,03 SOL.", "You'll sign two transactions: creating the token and the first liquidity. Network fee about 0.03 SOL.")}</p>
      </div></aside>
    </div>`;

  const form = $("#setupForm");
  const input = () => {
    const f = new FormData(form);
    return {
      name: String(f.get("name") || "").trim(),
      symbol: String(f.get("symbol") || "").trim().toUpperCase(),
      logo: st.logo,
      price: toApi(f.get("price") || ""),
      initialSupply: toApi(f.get("initialSupply") || ""),
      totalSupply: toApi(f.get("totalSupply") || ""),
      liquidity: toApi(f.get("liquidity") || ""),
      adminSharePct: toApi(f.get("adminSharePct") || "0") || "0",
      motion: f.get("motion"),
      devAmount: toApi(f.get("devAmount") || "0") || "0",
      devWallet: String(f.get("devWallet") || "").trim() || undefined,
      wallet: st.wallet,
    };
  };

  function renderSum() {
    const x = input();
    $("#sumName").textContent = x.name || L("Token adı", "Token name");
    $("#sumSym").textContent = x.symbol ? ` ${x.symbol}` : "";
    $$("[data-sym]", app).forEach((e) => (e.textContent = x.symbol || "TOKEN"));
    $("#sumLogo").style.backgroundImage = st.logo ? `url(${st.logo})` : "";
    const s = st.summary;
    if (!s) {
      $("#sumRows").innerHTML = `<div><span>${esc(st.err || L("Bilgileri girin", "Fill in the details"))}</span><span></span></div>`;
      $("#sumWarn").innerHTML = "";
      return;
    }
    const sy = esc(s.symbol);
    if (s.pool) {
      $("#sumRows").innerHTML = `
        <div><span>${L("Başlangıç fiyatı", "Starting price")}</span><b class="num">${fmtPrice(s.startPrice)} USDT</b></div>
        <div><span>${L("Toplam arz", "Total supply")}</span><span class="num">${fmtAmt(s.totalSupply)} ${sy}</span></div>
        <div><span>${L("Havuza giren", "Into the pool")}</span><span class="num">${fmtAmt(s.poolTokens)} ${sy}</span></div>
        <div><span>${L(`Yönetici payı (${pct(s.adminSharePct, 2)})`, `Admin share (${pct(s.adminSharePct, 2)})`)}</span><b class="num">${fmtAmt(s.adminTokens)} ${sy}</b></div>
        <div><span>${L("Kasaya konacak", "Into the vault")}</span><b class="num">${fmtAmt(s.reserveUsdt)} USDT</b></div>
        <div><span>${L("500 USDT alımın etkisi", "Impact of a 500 USDT buy")}</span><span class="num">+${pct(s.impact500 * 100, 3)}</span></div>
        <div><span>${L("İşlem ücreti", "Trading fee")}</span><span>${pct(s.feePct, 0)}</span></div>
        <div><span>${L("Stake planı", "Staking plan")}</span><span>${s.plan.lockDays} ${L("gün", "days")}, ${L("günlük", "daily")} ${pct(s.plan.dailyPct, 0)}</span></div>
        ${s.dev ? `<div><span>${L("Geliştirici payı", "Developer allocation")}</span><span class="num">${fmtAmt(s.dev.amount)} ${sy}</span></div>
        <div><span>${L(`${s.dev.lockDays} gün sonra basılacak`, `Minted after ${s.dev.lockDays} days`)}</span><b class="num">${fmtAmt(s.dev.total)} ${sy}</b></div>` : ""}`;
      $("#sumWarn").innerHTML = s.adminSharePct > 20
        ? `<div class="warn">${L(`Yönetici payı yüksek (toplam arzın ${pct(s.adminSharePct, 0)} kadarı). Bu tokenler havuza satılırsa ödeme alıcıların kasaya koyduğu USDT'den yapılır ve fiyat sert düşer.`, `The admin share is ${pct(s.adminSharePct, 0)} of supply. If it's sold into the pool, payment comes from the buyers' USDT in the vault and the price drops sharply.`)}</div>`
        : "";
      return;
    }
    $("#sumRows").innerHTML = `
      <div><span>${L("Başlangıç fiyatı", "Starting price")}</span><b class="num">${fmtPrice(s.startPrice)} USDT</b></div>
      <div><span>${L("Size verilecek", "You receive")}</span><span class="num">${fmtAmt(s.initialSupply)} ${sy}</span></div>
      <div><span>${L("Kasaya konacak", "Into the vault")}</span><b class="num">${fmtAmt(s.reserveUsdt)} USDT</b></div>
      <div><span>${L("500 USDT alımın etkisi", "Impact of a 500 USDT buy")}</span><span class="num">+${pct(s.impact500 * 100, 2)}</span></div>
      <div><span>${L("İşlem ücreti", "Trading fee")}</span><span>${pct(s.feePct, 0)}</span></div>
      <div><span>${L("Stake planı", "Staking plan")}</span><span>${s.plan.lockDays} ${L("gün", "days")}, ${L("günlük", "daily")} ${pct(s.plan.dailyPct, 0)}</span></div>
      ${s.dev ? `<div><span>${L("Geliştirici payı", "Developer allocation")}</span><span class="num">${fmtAmt(s.dev.amount)} ${sy}</span></div>
      <div><span>${L(`${s.dev.lockDays} gün sonra basılacak`, `Minted after ${s.dev.lockDays} days`)}</span><b class="num">${fmtAmt(s.dev.total)} ${sy}</b></div>` : ""}
      ${st.walletInfo ? `<div><span>${L("Cüzdanda", "In wallet")}</span><span class="num">${fmtAmt(st.walletInfo.usdt)} USDT · ${fmt(st.walletInfo.sol, 3)} SOL</span></div>` : ""}`;
    const devShare = s.dev ? s.dev.total / (s.initialSupply + s.dev.total) : 0;
    $("#sumWarn").innerHTML = s.dev && devShare > 0.2
      ? `<div class="warn">${L(`Kilit açıldığında arz birden ${fmtAmt(s.dev.total)} ${sy} artar. Bu tokenler satılırsa ödeme alıcıların kasaya koyduğu USDT'den yapılır ve fiyat sert düşer. Alıcılar bunu Piyasa sayfasında görür.`, `When the lock ends, supply jumps by ${fmtAmt(s.dev.total)} ${sy}. If they're sold, payment comes from the USDT buyers put in the vault and the price drops sharply. Buyers see this on the Market page.`)}</div>`
      : "";
  }

  let t = null, seq = 0;
  const refresh = () => {
    clearTimeout(t);
    renderSum();
    t = setTimeout(async () => {
      const my = ++seq;
      const x = input();
      if (!x.name || !x.symbol || (POOL ? !x.totalSupply || !x.liquidity : !x.price || !x.initialSupply)) { st.summary = null; st.err = null; return renderSum(); }
      try {
        const r = await api("POST", "/api/admin/setup/prepare", { ...x, logo: undefined });
        if (my !== seq) return;
        st.summary = r.summary; st.err = null; st.walletInfo = r.wallet || null;
      } catch (e) {
        if (my !== seq) return;
        st.summary = null; st.err = e.message;
      }
      renderSum();
    }, 350);
  };
  form.addEventListener("input", refresh);
  if (POOL) {
    const r = $("#shareRange"), n = form.elements.adminSharePct;
    r.oninput = () => { n.value = inNum(r.value); refresh(); };
    n.addEventListener("input", () => { const v = +toApi(n.value); if (v >= 0 && v <= 50) r.value = String(v); });
  }
  $("#logoFile").onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      st.logo = await readLogo(f);
      $("#logoImg").style.backgroundImage = `url(${st.logo})`;
      $("#logoImg").textContent = "";
      renderSum();
    } catch (err) {
      toast(err.message, true);
    }
  };

  if (!sim) {
    $("#connect").onclick = () => busy($("#connect"), async () => {
      await loadScript("/chain.js");
      const w = window.MstChain.findWallet();
      if (!w) throw new Error(L("Solana cüzdanı bulunamadı. Phantom ya da Solflare eklentisini kurun.", "No Solana wallet found. Install the Phantom or Solflare extension."));
      await w.connect();
      st.provider = w;
      st.wallet = w.publicKey.toString();
      $("#walletAddr").textContent = st.wallet;
      $("#connect").textContent = L("Bağlandı", "Connected");
      refresh();
    });
  }

  $("#launch").onclick = () => busy($("#launch"), async () => {
    const x = input();
    if (!sim && !st.wallet) throw new Error(L("Önce cüzdanı bağlayın.", "Connect your wallet first."));
    const s = st.summary;
    if (!s) throw new Error(st.err || L("Bilgileri tamamlayın.", "Complete the details."));
    const ok = await confirmDialog({
      title: L(`${s.symbol} oluşturulsun mu?`, `Create ${s.symbol}?`),
      body: `<p>${POOL ? L(`Bu işlem geri alınamaz. Ad, sembol, toplam arz, likidite ve yönetici payı (${fmtAmt(s.adminTokens)} ${esc(s.symbol)}) sonradan değiştirilemez.`, `This can't be undone. Name, symbol, total supply, liquidity and the admin share (${fmtAmt(s.adminTokens)} ${esc(s.symbol)}) can't be changed later.`) : L("Bu işlem geri alınamaz. Ad, sembol, başlangıç fiyatı ve geliştirici payı sonradan değiştirilemez.", "This can't be undone. Name, symbol, starting price and the developer allocation can't be changed later.")}</p>`,
      confirm: L("Oluştur", "Create"),
    });
    if (!ok) return;
    let done;
    if (sim) {
      done = await api("POST", "/api/admin/setup/complete", x);
    } else {
      const prep = await api("POST", "/api/admin/setup/prepare", { ...x, build: true });
      const txs = prep.txs.map((b) => window.MstChain.txFromBase64(b));
      const signed = st.provider.signAllTransactions ? await st.provider.signAllTransactions(txs) : await Promise.all(txs.map((tx) => st.provider.signTransaction(tx)));
      $("#launchNote").textContent = L("İşlemler gönderiliyor, onay bekleniyor…", "Sending transactions, waiting for confirmation…");
      done = await api("POST", "/api/admin/setup/complete", { market: prep.market, signed: signed.map((tx) => window.MstChain.txToBase64(tx, true)) });
    }
    S.config = await api("GET", "/api/config");
    document.title = `${S.config.token.symbol} Stake`;
    toast(L(`${done.token.symbol} oluşturuldu.`, `${done.token.symbol} created.`));
    location.hash = "#/piyasa";
    router();
  });
  renderSum();
}

const ROUTES = { kurulum: viewSetup, hazirlaniyor: viewNotReady, giris: viewAuth, piyasa: viewMarket, stake: viewStake, cuzdan: viewWallet, davet: viewInvite, yonetim: viewAdmin };

// Üye ekranlarında sayfa başlığını ve özet rakamları erken alım sayfasındaki gibi
// koyu, tam genişlikte bir üst bölüme taşır ve arkasına dijital yağmuru ekler.
function heroize(app, route) {
  if (route === "giris" || app.querySelector(":scope > .app-hero")) return;
  const parts = [];
  for (const el of app.children) {
    if (el.matches(".page-head, .ticker, .stake-sum")) parts.push(el);
    else if (!el.matches(".invite-strip")) break;
  }
  if (!parts.length) return;
  const hero = document.createElement("section");
  hero.className = "app-hero";
  hero.innerHTML = '<div class="app-hero-bg" aria-hidden="true"></div>';
  app.insertBefore(hero, parts[0]);
  parts.forEach((el) => hero.appendChild(el));
  if (window.MstRain) MstRain.mount(hero.firstChild);
}

async function router() {
  clearTimers();
  S.gen++;
  const [path, query] = (location.hash.replace(/^#\/?/, "") || "piyasa").split("?");
  const params = new URLSearchParams(query);
  let route = ROUTES[path] ? path : "piyasa";
  if (!S.me && route !== "giris") {
    location.hash = `#/giris?geri=${encodeURIComponent("#/" + path + (query ? "?" + query : ""))}`;
    return;
  }
  if (S.me && route === "giris") route = "piyasa";
  if (S.config.setupNeeded && S.me) route = S.me.role === "admin" ? "kurulum" : "hazirlaniyor";
  if (!S.config.setupNeeded && (route === "kurulum" || route === "hazirlaniyor")) route = "piyasa";
  renderTopbar(route);
  const app = $("#app");
  if (app.dataset.route !== route) window.scrollTo(0, 0);
  app.dataset.route = route;
  try {
    await ROUTES[route](app, params);
    heroize(app, route);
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
