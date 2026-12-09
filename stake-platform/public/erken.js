"use strict";
// Erken alım giriş sayfası: canlı fiyat, fiyat eğrisi, geri sayım ve alım hesaplayıcısı.
// Zincir ayarı yoksa (önizleme) örnek bir kasa/arz ile çalışır ve bunu sayfada belirtir.
(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const fmt = (v, max = 2, min = 0) => Number(v).toLocaleString("tr-TR", { minimumFractionDigits: min, maximumFractionDigits: max });
  const fmtPrice = (v) => fmt(v, 6, 4);

  // ---- tema (ana uygulamayla aynı anahtar)
  const dq = matchMedia("(prefers-color-scheme: dark)");
  const saved = () => { try { return localStorage.getItem("theme"); } catch { return null; } };
  const isDark = () => (document.documentElement.dataset.theme || (dq.matches ? "dark" : "light")) === "dark";
  const SUN = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  const MOON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z"/></svg>';
  if (saved() === "dark" || saved() === "light") document.documentElement.dataset.theme = saved();
  const themeBtn = $("#themeBtn");
  const paintTheme = () => {
    themeBtn.innerHTML = isDark() ? SUN : MOON;
    themeBtn.setAttribute("aria-label", isDark() ? "Aydınlık temaya geç" : "Koyu temaya geç");
  };
  themeBtn.onclick = () => {
    const next = isDark() ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("theme", next); } catch { /* yalnızca bu oturum */ }
    paintTheme();
    if (S.state) drawCurve();
  };
  dq.addEventListener("change", () => { paintTheme(); if (S.state) drawCurve(); });
  paintTheme();

  const S = { cfg: null, state: null, M: null, preview: false };

  // ---- fiyat eğrisi: R = k·S², fiyat = 2R/S = 2kS (arzla doğrusal)
  const priceAt = (supply) => (2 * Number(S.state.reserve)) / Number(S.state.supply) * (supply / Number(S.state.supply));
  function supplyAfterBuy(usdt) {
    const net = usdt * (1 - S.state.feeBps / 10000);
    const r = Number(S.state.reserve) / 1e6, s = Number(S.state.supply) / 1e6;
    return s * Math.sqrt((r + net) / r);
  }

  function drawCurve() {
    const svg = $("#curve");
    const css = getComputedStyle(document.documentElement);
    const c = (v) => css.getPropertyValue(v).trim();
    const W = Math.max(320, Math.min(560, Math.round(svg.clientWidth) || 560)), H = W < 450 ? 270 : 300, L = 8, R = 16, T = 16, B = 46;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const sNow = Number(S.state.supply) / 1e6;
    const sMax = sNow * 2.2;
    const pMax = priceAt(sMax * 1e6) * 1.04;
    const x = (s) => L + (s / sMax) * (W - L - R);
    const y = (p) => T + (1 - p / pMax) * (H - T - B);
    const p = (s) => priceAt(s * 1e6);
    const s1000 = supplyAfterBuy(1000);
    const ticks = (W < 450 ? [1, 2] : [0.5, 1, 1.5, 2]).map((m) => sNow * m);
    svg.innerHTML = `
      <line x1="${L}" y1="${H - B}" x2="${W - R}" y2="${H - B}" stroke="${c("--line")}"/>
      ${ticks.map((s) => `<text x="${x(s)}" y="${H - B + 18}" text-anchor="middle" font-size="11" fill="${c("--ink-3")}">${fmt(s / 1000, 0)} bin</text>`).join("")}
      <polygon points="${x(0)},${H - B} ${x(sNow)},${H - B} ${x(sNow)},${y(p(sNow))}" fill="${c("--brand-soft")}"/>
      <line x1="${x(0)}" y1="${y(0)}" x2="${x(sMax)}" y2="${y(p(sMax))}" stroke="${c("--brand")}" stroke-width="2.5"/>
      <line x1="${x(sNow)}" y1="${y(p(sNow))}" x2="${x(sNow)}" y2="${H - B}" stroke="${c("--ink")}" stroke-dasharray="3 3"/>
      <circle cx="${x(sNow)}" cy="${y(p(sNow))}" r="5.5" fill="${c("--panel")}" stroke="${c("--ink")}" stroke-width="2"/>
      <text x="${x(sNow) - 10}" y="${y(p(sNow)) - 12}" text-anchor="end" font-size="13" font-weight="600" fill="${c("--ink")}">Şu an ${fmtPrice(p(sNow))}</text>
      <circle cx="${x(s1000)}" cy="${y(p(s1000))}" r="3.5" fill="${c("--brand")}"/>
      <text x="${x(s1000) + 8}" y="${y(p(s1000)) + 18}" font-size="12" fill="${c("--ink-2")}">${W < 450 ? "1.000 USDT alımdan sonra" : `1.000 USDT alımdan sonra ${fmtPrice(p(s1000))}`}</text>
      <text x="${W - R}" y="${H - 4}" text-anchor="end" font-size="11" fill="${c("--ink-3")}">Dolaşımdaki MST</text>`;
    $("#curveNote").textContent = `Taralı alan şimdiye kadar basılan MST. Arz iki katına çıkarsa fiyat da iki katına, ${fmtPrice(p(sNow * 2))} USDT'ye çıkar.`;
  }

  function renderStats() {
    const st = S.state;
    $("#price").textContent = fmtPrice(st.price);
    $("#stats").innerHTML = `
      <div><span>Kasadaki USDT</span><b>${fmt(Number(st.reserve) / 1e6, 0)}</b></div>
      <div><span>Dolaşımdaki MST</span><b>${fmt(Number(st.supply) / 1e6, 0)}</b></div>
      <div><span>Stake edilen MST</span><b>${fmt(Number(st.totalStaked) / 1e6, 0)}</b></div>
      <div><span>İşlem ücreti</span><b>%${fmt(st.feeBps / 100, 2)}</b></div>
      ${S.preview ? `<p class="lp-preview">Önizleme: rakamlar örnek bir kasa ve arzla hesaplandı. Program yayına alınınca canlı veriler görünür.</p>` : ""}`;
    $("#feeText").textContent = `Her alım ve satışta %${fmt(st.feeBps / 100, 2)} işlem ücreti alınır. Ücret kasaya değil platformun ücret hesabına gider.`;
    const plan = st.plans?.find((p) => p.active);
    if (plan) {
      $("#stakeTerms").innerHTML = `
        <div><dt>Kilit süresi</dt><dd>${plan.lockDays} gün</dd></div>
        <div><dt>Günlük ödül</dt><dd class="up">%${fmt(plan.dailyBps / 100, 2)}</dd></div>
        <div><dt>Erken çıkış</dt><dd>%${fmt(plan.penaltyBps / 100, 2)} bedel</dd></div>`;
      $("#stakeExample").textContent = `1.000 MST'yi ${plan.lockDays} gün stake ederseniz vade sonunda ${fmt((1000 * plan.dailyBps * plan.lockDays) / 10000, 0)} MST ödül birikir. Ödülü dilediğiniz an çekebilir, stake'inize ekleyebilir ya da aynı işlemde USDT'ye çevirebilirsiniz.`;
    }
    if (!S.preview) {
      const ex = (kind, id) => {
        const ch = S.cfg.chain;
        const q = ch.cluster === "mainnet-beta" ? "" : ch.cluster === "localnet" ? `?cluster=custom&customUrl=${encodeURIComponent(ch.rpcUrl)}` : `?cluster=${encodeURIComponent(ch.cluster)}`;
        return `https://explorer.solana.com/${kind}/${id}${q}`;
      };
      const links = `Program: <a href="${ex("address", st.programId)}" target="_blank" rel="noopener">${esc(st.programId)}</a><br>Token: <a href="${ex("address", st.mint)}" target="_blank" rel="noopener">${esc(st.mint)}</a>`;
      $("#addrs").innerHTML = `Kasa ve arz herkes tarafından görülebilir.<br>${links}`;
      $("#footAddrs").innerHTML = links;
    }
  }

  // ---- hesaplayıcı
  function calc() {
    const v = Number(String($("#calcIn").value).replace(/\./g, "").replace(",", "."));
    const out = $("#calcOut");
    if (!(v > 0)) { out.innerHTML = `<div><dt>Alacağınız</dt><dd>–</dd></div>`; return; }
    const st = S.state;
    const units = BigInt(Math.floor(v * 1e6));
    const q = S.M ? S.M.quoteBuy(st, units) : null;
    const tokens = q ? Number(q.tokens) / 1e6 : supplyAfterBuy(v) - Number(st.supply) / 1e6;
    const after = priceAt(Number(st.supply) + tokens * 1e6);
    out.innerHTML = `
      <div><dt>Alacağınız</dt><dd class="big">${fmt(tokens, 2)} MST</dd></div>
      <div><dt>Ortalama fiyatınız (ücret dahil)</dt><dd>${fmtPrice(v / tokens)} USDT</dd></div>
      <div><dt>Alımınızdan sonra fiyat</dt><dd>${fmtPrice(after)} USDT <small class="up">+${fmt((after / st.price - 1) * 100, 2)}%</small></dd></div>
      <div><dt>İşlem ücreti</dt><dd>${fmt((v * st.feeBps) / 10000, 2)} USDT</dd></div>`;
  }
  $("#presets").innerHTML = [50, 100, 500, 1000, 5000].map((v) => `<button type="button" data-v="${v}">${fmt(v, 0)} USDT</button>`).join("");
  $("#presets").onclick = (e) => { const b = e.target.closest("[data-v]"); if (b) { $("#calcIn").value = b.dataset.v; calc(); } };
  $("#calcIn").oninput = () => S.state && calc();

  // ---- geri sayım
  function clock() {
    const ps = S.cfg?.presale;
    const box = $("#clock");
    if (!ps) return;
    const start = Date.parse(ps.start), end = Date.parse(ps.end), now = Date.now();
    const day = (t) => new Date(t).toLocaleDateString("tr-TR", { day: "numeric", month: "long" });
    const hm = (t) => new Date(t).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });
    $("#when").textContent = `Erken alım haftası: ${day(start)} ${hm(start)} ile ${day(end)} ${hm(end)} arası`;
    const left = (ms) => {
      const s = Math.max(0, Math.floor(ms / 1000));
      return [[Math.floor(s / 86400), "gün"], [Math.floor((s % 86400) / 3600), "saat"], [Math.floor((s % 3600) / 60), "dakika"], [s % 60, "saniye"]]
        .map(([n, l]) => `<span><b>${String(n).padStart(2, "0")}</b>${l}</span>`).join("");
    };
    box.hidden = false;
    if (now < start) box.innerHTML = `<p>Başlamasına</p><div class="lp-count">${left(start - now)}</div>`;
    else if (now < end) box.innerHTML = `<p>Bitmesine</p><div class="lp-count">${left(end - now)}</div>`;
    else box.innerHTML = `<p>Erken alım haftası sona erdi. Alım-satım aynı kurallarla devam ediyor.</p>`;
  }

  function loadScript(src) {
    return new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  }

  async function refresh() {
    if (S.preview) return;
    try {
      S.state = await S.client.state();
      renderStats(); drawCurve(); calc();
    } catch { /* geçici ağ hatası: bir sonraki yenilemede tekrar denenir */ }
  }

  (async function boot() {
    try { S.cfg = window.__LP_CONFIG ?? (await (await fetch("/api/config")).json()); } catch { S.cfg = {}; }
    clock();
    setInterval(clock, 1000);
    if (S.cfg.chain) {
      try {
        await loadScript("/chain.js");
        S.M = window.MstChain;
        S.client = S.M.createClient(S.cfg.chain);
        S.state = await S.client.state();
      } catch { S.state = null; }
    }
    if (!S.state) {
      S.preview = true;
      S.state = { reserve: 5000000000n, supply: 100000000000n, price: 0.1, feeBps: 100, totalStaked: 0n,
        plans: [{ active: true, lockDays: 90, dailyBps: 100, penaltyBps: 4500 }] };
    }
    renderStats(); drawCurve(); calc();
    setInterval(refresh, 15000);
    let rz;
    addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(drawCurve, 150); });
  })();
})();
