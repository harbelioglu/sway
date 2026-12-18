"use strict";
// Erken alım giriş sayfası: canlı fiyat, alım kutusu, kaydırmalı fiyat anlatımı, geri sayım ve geçişler.
// Zincir ayarı yoksa (önizleme) örnek bir kasa/arz ile çalışır ve bunu sayfada belirtir.
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const fmt = (v, max = 2, min = 0) => Number(v).toLocaleString(I18N.locale, { minimumFractionDigits: min, maximumFractionDigits: max });
  const fmtPrice = (v) => fmt(v, 6, 4);
  const pct = (v, d = 2) => (I18N.en ? `${fmt(v, d)}%` : `%${fmt(v, d)}`);
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (I18N.en) {
    $$("[data-en]").forEach((el) => (el.innerHTML = el.dataset.en));
    $$("[data-en-label]").forEach((el) => el.setAttribute("aria-label", el.dataset.enLabel));
    document.title = "MST early buy week";
    $('meta[name="description"]')?.setAttribute("content", "Buy MST at the start of its price curve. The price rises with every buy, the USDT you pay stays in the program's vault, and selling is always open.");
  }
  $("#langSlot")?.insertAdjacentHTML("afterend", I18N.button());
  $("#langSlot")?.remove();

  /** Sayıyı yumuşakça hedefe götürür; hareket azaltılmışsa doğrudan yazar. */
  function tween(from, to, ms, step) {
    if (calm || from === to) return step(to);
    const t0 = performance.Now();
    const ease = (t) => 1 - Math.pow(1 - t, 3);
    (function frame(now) {
      const t = Math.min(1, (now - t0) / ms);
      step(from + (to - from) * ease(t));
      if (t < 1) requestAnimationFrame(frame);
    })(t0);
  }
  function countTo(el, to, digits, ms = 900) {
    const from = el._v ?? 0;
    el._v = to;
    tween(from, to, ms, (v) => (el.textContent = fmt(v, digits, digits)));
  }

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
    themeBtn.setAttribute("aria-label", isDark() ? L("Aydınlık temaya geç", "Switch to light theme") : L("Koyu temaya geç", "Switch to dark theme"));
  };
  const repaint = () => { paintTheme(); if (S.state) { drawStory(); drawHeroCurve(); } };
  themeBtn.onclick = () => {
    const next = isDark() ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("theme", next); } catch { /* yalnızca bu oturum */ }
    repaint();
  };
  dq.addEventListener("change", repaint);

  const S = { cfg: null, state: null, M: null, preview: false, story: [], marker: 0, active: -1 };
  const css = () => { const c = getComputedStyle(document.documentElement); return (v) => c.getPropertyValue(v).trim(); };

  // ---- açılış ve kaydırma
  requestAnimationFrame(() => document.body.classList.add("ready"));
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }), { rootMargin: "0px 0px -12% 0px" });
  $$(".rv").forEach((el) => io.observe(el));
  const top = $("#top"), bar = $("#progress");
  const onScroll = () => {
    top.classList.toggle("scrolled", scrollY > 8);
    const max = document.documentElement.scrollHeight - innerHeight;
    bar.style.transform = `scaleX(${max > 0 ? scrollY / max : 0})`;
  };
  addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  // ---- hero: imleci izleyen ışık ve eğilen alım kartı
  const hero = $(".lp-hero"), card = $("#buy");
  if (!calm) {
    hero.addEventListener("pointermove", (e) => {
      const r = hero.getBoundingClientRect();
      hero.style.setProperty("--mx", `${e.clientX - r.left}px`);
      hero.style.setProperty("--my", `${e.clientY - r.top}px`);
    });
    card.addEventListener("pointermove", (e) => {
      if (e.pointerType !== "mouse") return;
      const r = card.getBoundingClientRect();
      const rx = ((e.clientY - r.top) / r.height - 0.5) * -5, ry = ((e.clientX - r.left) / r.width - 0.5) * 6;
      card.style.transform = `perspective(900px) rotateX(${rx}deg) rotateY(${ry}deg)`;
    });
    card.addEventListener("pointerleave", () => (card.style.transform = ""));
  }
  paintTheme();

  // ---- eğri matematiği (programla aynı): R = k·((S+V)² − V²), fiyat = 2k(S+V)
  // Sabit arzlı havuzda (simülasyon) s = havuzdan çıkmış token: havuzda Tf − s token, kasada K/(Tf − s) USDT, fiyat K/(Tf − s)².
  const POOL = () => S.state.poolTokens != null;
  const T0 = () => Number(S.state.poolTokens) / 1e6;
  const Tf = () => T0() + Number(S.state.circulating ?? 0);
  const KK = () => R0() * T0();
  const R0 = () => Number(S.state.reserve) / 1e6;
  const S0 = () => (POOL() ? Tf() - T0() : Number(S.state.supply) / 1e6);
  const V0 = () => Number(S.state.virtualSupply ?? 0n) / 1e6;
  const k = () => R0() / (S0() * (S0() + 2 * V0()));
  const priceAtS = (s) => (POOL() ? KK() / (Tf() - s) ** 2 : 2 * k() * (s + V0()));
  const reserveAtS = (s) => (POOL() ? KK() / (Tf() - s) : k() * s * (s + 2 * V0()));
  const supplyAfterNet = (net) => (POOL() ? Tf() - KK() / (R0() + net) : Math.sqrt((S0() + V0()) ** 2 + net / k()) - V0());
  const net = (usdt) => usdt * (1 - S.state.feeBps / 10000);
  const sellValue = (sFrom, tokens) => (reserveAtS(sFrom) - reserveAtS(sFrom - tokens)) * (1 - S.state.feeBps / 10000);

  // ---- hero eğrisi: x = bundan sonraki toplam alım (USDT), y = o alımlardan sonraki fiyat
  const priceAfterUsdt = (usdt) => priceAtS(supplyAfterNet(net(usdt)));
  S.scrub = null;
  function drawHeroCurve() {
    if (!S.state) return;
    const svg = $("#heroCurve");
    const W = Math.max(300, svg.clientWidth || 1000), H = W < 600 ? 170 : 220, T = 30, B = 28;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const nMax = R0() * 20;
    const pMax = priceAfterUsdt(nMax) * 1.05;
    const x = (n) => (n / nMax) * W;
    const y = (p) => T + (1 - p / pMax) * (H - T - B);
    const pts = [];
    for (let i = 0; i <= 80; i++) { const n = (nMax * i) / 80; pts.push(`${x(n).toFixed(1)},${y(priceAfterUsdt(n)).toFixed(1)}`); }
    const ticks = [0.25, 0.5, 0.75].map((f) => nMax * f);
    const n = S.scrub ?? nMax * 0.22, pn = priceAfterUsdt(n);
    svg.innerHTML = `
      <defs><linearGradient id="hcg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".22"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs>
      <polygon points="0,${H - B} ${pts.join(" ")} ${W},${H - B}" fill="url(#hcg)"/>
      <polyline points="${pts.join(" ")}" fill="none" stroke="#fff" stroke-width="2.5" class="hc-line"/>
      <line x1="0" y1="${H - B}" x2="${W}" y2="${H - B}" stroke="#fff" stroke-opacity=".25"/>
      ${ticks.map((t) => `<text x="${x(t)}" y="${H - 8}" text-anchor="middle" font-size="11" fill="#fff" fill-opacity=".6">+${fmt(t / 1000, 0)} bin USDT</text>`).join("")}
      <circle cx="6" cy="${y(S.state.price)}" r="6" fill="#fff"/>
      <text x="18" y="${y(S.state.price) - 10}" font-size="12" font-weight="600" fill="#fff">${L("Şu an", "Now")} ${fmtPrice(S.state.price)}</text>
      <line x1="${x(n)}" y1="${y(pn)}" x2="${x(n)}" y2="${H - B}" stroke="#fff" stroke-dasharray="3 4" stroke-opacity=".7"/>
      <circle cx="${x(n)}" cy="${y(pn)}" r="7" fill="var(--hero-bg)" stroke="#fff" stroke-width="2.5"/>`;
    const tip = $("#hcTip");
    tip.hidden = false;
    tip.innerHTML = `<span>${L(`+${fmt(n, 0)} USDT alımdan sonra`, `after +${fmt(n, 0)} USDT of buys`)}</span><b>${fmtPrice(pn)}</b><small>×${fmt(pn / S.state.price, 2, 2)}</small>`;
    const rect = svg.getBoundingClientRect(), k2 = rect.width / W;
    tip.style.left = `${svg.offsetLeft + Math.min(Math.max(x(n) * k2, 80), rect.width - 80)}px`;
    tip.style.top = `${svg.offsetTop + y(pn) * (rect.height / H) - 14}px`;
    if (!S.curveDrawn && !calm) {
      S.curveDrawn = true;
      const l = $(".hc-line", svg), len = l.getTotalLength();
      l.style.strokeDasharray = len; l.style.strokeDashoffset = len; l.getBoundingClientRect();
      l.style.transition = "stroke-dashoffset 1.6s cubic-bezier(.2,.7,.2,1) .3s"; l.style.strokeDashoffset = "0";
    }
  }
  const hc = $("#heroCurve");
  hc.addEventListener("pointermove", (e) => {
    if (!S.state) return;
    const r = hc.getBoundingClientRect();
    S.scrub = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * R0() * 20;
    drawHeroCurve();
  });
  addEventListener("resize", () => S.state && drawHeroCurve());

  // Simülasyonda kasa, havuz ve toplam arz yalnızca yöneticiye gösterilir; bu sayfa herkese açık.
  const hideVault = () => POOL();
  function fillMarquee() {
    const st = S.state;
    const sep = `<svg width="18" height="10" viewBox="0 0 18 10" aria-hidden="true"><path d="M1 9 Q 9 9 17 1" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>`;
    const items = [
      L(`Fiyat <b>${fmtPrice(st.price)} USDT</b>`, `Price <b>${fmtPrice(st.price)} USDT</b>`),
      hideVault() ? null : L(`Kasada <b>${fmt(R0(), 0)} USDT</b>`, `In the vault <b>${fmt(R0(), 0)} USDT</b>`),
      hideVault() ? null : L(`Dolaşımda <b>${fmt(S0(), 0)} MST</b>`, `Circulating <b>${fmt(S0(), 0)} MST</b>`),
      L(`Stake edilen <b>${fmt(Number(st.totalStaked) / 1e6, 0)} MST</b>`, `Staked <b>${fmt(Number(st.totalStaked) / 1e6, 0)} MST</b>`),
      POOL() && st.rewardMint
        ? L(`Alım-satımda basım <b>yok</b>`, `Minting on trades <b>none</b>`)
        : POOL()
        ? L(`Toplam arz <b>${fmt(Number(st.supply) / 1e6, 0)} MST, sabit</b>`, `Total supply <b>${fmt(Number(st.supply) / 1e6, 0)} MST, fixed</b>`)
        : L(`Basma yetkisi <b>programda</b>`, `Mint authority <b>held by the program</b>`),
      L(`Satış <b>her zaman açık</b>`, `Selling <b>always open</b>`),
      L(`İşlem ücreti <b>${pct(st.feeBps / 100, 2)}</b>`, `Trading fee <b>${pct(st.feeBps / 100, 2)}</b>`),
    ].filter(Boolean).map((t) => `<span>${t}</span>${sep}`).join("");
    $("#marquee").innerHTML = `<div>${items}</div><div>${items}</div>`;
    const vn = $("#vaultNum");
    if (hideVault()) { vn.textContent = "USDT"; if (vn.nextElementSibling) vn.nextElementSibling.textContent = ""; }
    else vn.textContent = fmt(R0(), 0);
  }

  // ---- alım kutusu
  function calc() {
    const raw = String($("#calcIn").value);
    const v = Number(I18N.en ? raw.replace(/,/g, "") : raw.replace(/\./g, "").replace(",", "."));
    const out = $("#calcOut"), tok = $("#calcTokens");
    if (!(v > 0)) { tok.textContent = "–"; tok._v = 0; out.innerHTML = ""; return; }
    const st = S.state;
    const q = S.M ? S.M.quoteBuy(st, BigInt(Math.floor(v * 1e6))) : null;
    const tokens = q ? Number(q.tokens) / 1e6 : supplyAfterNet(net(v)) - S0();
    const after = priceAtS(S0() + tokens);
    countTo(tok, tokens, 2, 500);
    out.innerHTML = `
      <div><dt>${L("Ortalama fiyat (ücret dahil)", "Average price (incl. fee)")}</dt><dd>${fmtPrice(v / tokens)} USDT</dd></div>
      <div><dt>${L("Alımınızdan sonra fiyat", "Price after your buy")}</dt><dd>${fmtPrice(after)} <small class="up">+${fmt((after / st.price - 1) * 100, 2)}%</small></dd></div>
      <div><dt>${L("İşlem ücreti", "Trading fee")}</dt><dd>${fmt((v * st.feeBps) / 10000, 2)} USDT</dd></div>`;
  }
  $("#buy").onsubmit = (e) => e.preventDefault();
  $("#presets").innerHTML = [50, 100, 500, 1000, 5000].map((v) => `<button type="button" data-v="${v}">${fmt(v, 0)}</button>`).join("");
  $("#presets").onclick = (e) => { const b = e.target.closest("[data-v]"); if (b && S.state) { $("#calcIn").value = b.dataset.v; calc(); } };
  $("#calcIn").oninput = () => S.state && calc();

  // ---- canlı rakamlar
  function renderStats(first) {
    const st = S.state;
    if (first) {
      $("#stats").innerHTML = `
        <div class="rv"><span>${L("Şu anki fiyat", "Current price")}</span><b data-n="price">0</b><small>USDT / MST</small></div>
        ${hideVault() ? "" : `<div class="rv"><span>${L("Kasadaki USDT", "USDT in vault")}</span><b data-n="reserve">0</b></div>
        <div class="rv"><span>${L("Dolaşımdaki MST", "MST in circulation")}</span><b data-n="supply">0</b></div>`}
        <div class="rv"><span>${L("Stake edilen MST", "MST staked")}</span><b data-n="staked">0</b></div>
        ${S.preview ? `<p class="lp-preview">${L("Önizleme: rakamlar örnek bir kasa ve arzla hesaplandı. Program yayına alınınca canlı veriler görünür.", "Preview: figures use a sample vault and supply. Live data appears once the program is deployed.")}</p>` : ""}`;
      $$("#stats .rv").forEach((el) => io.observe(el));
      $("#liveTag").hidden = S.preview;
    }
    const nums = { price: [st.price, 4], ...(hideVault() ? {} : { reserve: [R0(), 0], supply: [S0(), 0] }), staked: [Number(st.totalStaked) / 1e6, 0] };
    const show = () => Object.entries(nums).forEach(([n, [v, d]]) => countTo($(`[data-n="${n}"]`), v, d, 1400));
    if (first) {
      const o = new IntersectionObserver(([e]) => { if (e.isIntersecting) { show(); o.disconnect(); } }, { threshold: 0.4 });
      o.observe($("#stats"));
    } else show();
    $("#feeText").textContent = L(`Her alım ve satışta ${pct(st.feeBps / 100, 2)} işlem ücreti alınır. Ücret kasaya değil platformun ücret hesabına gider.`, `Every buy and sell pays a ${pct(st.feeBps / 100, 2)} trading fee. The fee goes to the platform's fee account, not the vault.`);
    const plan = st.plans?.find((p) => p.active);
    if (plan) {
      S.plan = plan;
      $("#stakeTerms").innerHTML = `
        <div><dt>${L("Kilit süresi", "Lock period")}</dt><dd>${plan.lockDays} ${L("gün", "days")}</dd></div>
        <div><dt>${L("Günlük ödül", "Daily reward")}</dt><dd class="up">${pct(plan.dailyBps / 100, 2)}</dd></div>
        <div><dt>${L("Erken çıkış", "Early exit")}</dt><dd>${pct(plan.penaltyBps / 100, 2)} ${L("bedel", "fee")}</dd></div>`;
      $("#stakeExample").textContent = L(`Vade sonunda ${fmt((1000 * plan.dailyBps * plan.lockDays) / 10000, 0)} MST ödül birikir. Ödülü dilediğiniz an çekebilir, stake'inize ekleyebilir ya da aynı işlemde USDT'ye çevirebilirsiniz.`, `By maturity ${fmt((1000 * plan.dailyBps * plan.lockDays) / 10000, 0)} MST of rewards accrue. Claim them anytime, add them to your stake, or swap them to USDT in the same transaction.`);
    }
    if (!S.preview && st.programId && S.cfg.chain?.kind === "solana") {
      const ex = (kind, id) => {
        const ch = S.cfg.chain;
        const q = ch.cluster === "mainnet-beta" ? "" : ch.cluster === "localnet" ? `?cluster=custom&customUrl=${encodeURIComponent(ch.rpcUrl)}` : `?cluster=${encodeURIComponent(ch.cluster)}`;
        return `https://explorer.solana.com/${kind}/${id}${q}`;
      };
      const links = `Program: <a href="${ex("address", st.programId)}" target="_blank" rel="noopener">${esc(st.programId)}</a>`;
      $("#addrs").innerHTML = `${L("Kasa ve arz herkes tarafından görülebilir.", "Anyone can see the vault and the supply.")}<br>${links}`;
      $("#footAddrs").innerHTML = links;
    }
  }

  // ---- kaydırmalı anlatım: her adım programın formülüyle hesaplanır
  function buildStory() {
    const s0 = S0(), you = 1000;
    const s1 = supplyAfterNet(net(you));
    const mine = s1 - s0;
    const s2 = supplyAfterNet(net(you * 51));
    const s3 = s2 - (s2 - s1) * 0.6;
    S.story = [
      POOL()
        ? { s: s0, t: L("Bugün", "Today"), d: L(`Fiyat ${fmtPrice(priceAtS(s0))} USDT. Alım-satım havuz üzerinden yapılır.`, `The price is ${fmtPrice(priceAtS(s0))} USDT. Trades go through the pool.`) }
        : { s: s0, t: L("Bugün", "Today"), d: L(`Kasada ${fmt(R0(), 0)} USDT, dolaşımda ${fmt(s0, 0)} MST var. Fiyat ${fmtPrice(priceAtS(s0))} USDT.`, `The vault holds ${fmt(R0(), 0)} USDT and ${fmt(s0, 0)} MST circulate. The price is ${fmtPrice(priceAtS(s0))} USDT.`) },
      POOL()
        ? { s: s1, t: L("Siz 1.000 USDT ile alıyorsunuz", "You buy with 1,000 USDT"), d: L(`Havuzdan ${fmt(mine, 0)} MST cüzdanınıza geçer, USDT kasaya girer. Fiyat ${fmtPrice(priceAtS(s1))} USDT'ye çıkar.`, `${fmt(mine, 0)} MST move from the pool to your wallet and the USDT goes into the vault. The price rises to ${fmtPrice(priceAtS(s1))} USDT.`) }
        : { s: s1, t: L("Siz 1.000 USDT ile alıyorsunuz", "You buy with 1,000 USDT"), d: L(`Program ${fmt(mine, 0)} MST basıp cüzdanınıza gönderir, USDT kasaya girer. Fiyat ${fmtPrice(priceAtS(s1))} USDT'ye çıkar.`, `The program mints ${fmt(mine, 0)} MST to your wallet and the USDT goes into the vault. The price rises to ${fmtPrice(priceAtS(s1))} USDT.`) },
      POOL()
        ? { s: s2, t: L("Sonra 50 kişi 1.000'er USDT ile alırsa", "If 50 more people then buy 1,000 USDT each"), d: L(`Havuzdan ${fmt(s2 - s0, 0)} MST çıkar, fiyat ${fmtPrice(priceAtS(s2))} USDT'ye çıkar. Bu noktada sizin ${fmt(mine, 0)} MST'nizin satış karşılığı yaklaşık ${fmt(sellValue(s2, mine), 0)} USDT olur.`, `${fmt(s2 - s0, 0)} MST leave the pool and the price rises to ${fmtPrice(priceAtS(s2))} USDT. Your ${fmt(mine, 0)} MST would then sell for about ${fmt(sellValue(s2, mine), 0)} USDT.`) }
        : { s: s2, t: L("Sonra 50 kişi 1.000'er USDT ile alırsa", "If 50 more people then buy 1,000 USDT each"), d: L(`Arz ${fmt(s2, 0)} MST'ye, fiyat ${fmtPrice(priceAtS(s2))} USDT'ye çıkar. Bu noktada sizin ${fmt(mine, 0)} MST'nizin satış karşılığı yaklaşık ${fmt(sellValue(s2, mine), 0)} USDT olur.`, `Supply grows to ${fmt(s2, 0)} MST and the price to ${fmtPrice(priceAtS(s2))} USDT. Your ${fmt(mine, 0)} MST would then sell for about ${fmt(sellValue(s2, mine), 0)} USDT.`) },
      POOL()
        ? { s: s3, t: L("Alanların bir kısmı satarsa", "If some of them sell"), d: L(`Satılan MST havuza döner, karşılığı kasadan ödenir ve fiyat ${fmtPrice(priceAtS(s3))} USDT'ye iner. Sizin MST'nizin karşılığı yaklaşık ${fmt(sellValue(s3, mine), 0)} USDT'ye düşer. Kasa her satışı karşılar.`, `Sold MST goes back into the pool, is paid out from the vault, and the price slides to ${fmtPrice(priceAtS(s3))} USDT. Your MST would sell for about ${fmt(sellValue(s3, mine), 0)} USDT. The vault covers every sale.`) }
        : { s: s3, t: L("Alanların bir kısmı satarsa", "If some of them sell"), d: L(`Satılan MST yakılır, karşılığı kasadan ödenir ve fiyat aynı eğriden ${fmtPrice(priceAtS(s3))} USDT'ye iner. Sizin MST'nizin karşılığı yaklaşık ${fmt(sellValue(s3, mine), 0)} USDT'ye düşer. Kasa her satışı karşılar.`, `Sold MST is burned, paid out from the vault, and the price slides back down the same curve to ${fmtPrice(priceAtS(s3))} USDT. Your MST would sell for about ${fmt(sellValue(s3, mine), 0)} USDT. The vault covers every sale.`) },
    ];
    S.sMax = s2 * 1.12;
    S.mine = [s0, s1];
    const box = $("#steps");
    $$(".lp-story-step", box).forEach((e) => e.remove());
    box.insertAdjacentHTML("beforeend", S.story.map((st, i) => `<article class="lp-story-step" data-i="${i}"><span class="lp-step-n">${i + 1}/${S.story.length}</span><h3>${st.t}</h3><p>${st.d}</p></article>`).join(""));
    const so = new IntersectionObserver((es) => es.forEach((e) => e.isIntersecting && setStep(+e.target.dataset.i)), { rootMargin: "-45% 0px -45% 0px" });
    $$(".lp-story-step", box).forEach((e) => so.observe(e));
    if (S.active < 0) { S.marker = s0; setStep(0); } else { const a = S.active; S.active = -1; setStep(a); }
  }
  function setStep(i) {
    if (i === S.active) return;
    S.active = i;
    $$(".lp-story-step").forEach((e) => e.classList.toggle("on", +e.dataset.i === i));
    const from = S.marker, to = S.story[i].s;
    tween(from, to, 900, (v) => { S.marker = v; drawStory(); });
  }
  function drawStory() {
    if (!S.story.length) return;
    const c = css();
    const svg = $("#storyChart");
    const W = 560, H = 320, PL = 10, R = 70, T = 18, B = 30;
    const pMax = priceAtS(S.sMax) * 1.05;
    const x = (s) => PL + (s / S.sMax) * (W - PL - R);
    const y = (p) => T + (1 - p / pMax) * (H - T - B);
    const m = S.marker, pm = priceAtS(m);
    const [a, b] = S.mine;
    const yTicks = [0.25, 0.5, 0.75, 1].map((f) => pMax * f);
    const showMine = S.active >= 1;
    svg.innerHTML = `
      ${yTicks.map((p) => `<line x1="${PL}" y1="${y(p)}" x2="${W - R}" y2="${y(p)}" stroke="${c("--line-2")}"/><text x="${W - R + 8}" y="${y(p) + 4}" font-size="11" fill="${c("--ink-3")}">${fmt(p, 3, 3)}</text>`).join("")}
      <line x1="${PL}" y1="${H - B}" x2="${W - R}" y2="${H - B}" stroke="${c("--line")}"/>
      <polygon points="${x(0)},${H - B} ${x(0)},${y(priceAtS(0))} ${x(m)},${y(pm)} ${x(m)},${H - B}" fill="${c("--brand-soft")}"/>
      ${showMine ? `<polygon points="${x(a)},${H - B} ${x(b)},${H - B} ${x(b)},${y(priceAtS(b))} ${x(a)},${y(priceAtS(a))}" fill="${c("--buy-soft")}" stroke="${c("--buy")}" stroke-width="1"/>
        <text x="${(x(a) + x(b)) / 2}" y="${H - B + 18}" text-anchor="middle" font-size="11" fill="${c("--buy")}">${L("sizin aldığınız", "your buy")}</text>` : ""}
      <line x1="${x(0)}" y1="${y(priceAtS(0))}" x2="${x(S.sMax)}" y2="${y(priceAtS(S.sMax))}" stroke="${c("--brand")}" stroke-width="2.5"/>
      <line x1="${x(m)}" y1="${y(pm)}" x2="${W - R}" y2="${y(pm)}" stroke="${c("--ink")}" stroke-dasharray="3 4" opacity=".5"/>
      <rect x="${W - R + 2}" y="${y(pm) - 10}" width="${R - 4}" height="20" rx="3" fill="${c("--ink")}"/>
      <text x="${W - R + 8}" y="${y(pm) + 4}" font-size="11" font-weight="600" fill="${c("--panel")}">${fmt(pm, 4, 4)}</text>
      <circle cx="${x(m)}" cy="${y(pm)}" r="7" fill="${c("--panel")}" stroke="${c("--ink")}" stroke-width="2.5"/>`;
    $("#storyPrice").textContent = fmtPrice(pm);
    $("#storySupply").textContent = fmt(m, 0);
  }

  // ---- stake ödülü sayacı (1.000 MST, sayfa açıldığından beri)
  const t0 = Date.now();
  function accrue() {
    const daily = S.plan ? S.plan.dailyBps / 10000 : 0.01;
    $("#accrue").textContent = fmt((1000 * daily * (Date.now() - t0)) / 86400000, 6, 6);
    requestAnimationFrame(accrue);
  }

  // ---- geri sayım
  function digits(box, ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const parts = [[Math.floor(s / 86400), L("gün", "days")], [Math.floor((s % 86400) / 3600), L("saat", "hours")], [Math.floor((s % 3600) / 60), L("dakika", "min")], [s % 60, L("saniye", "sec")]];
    let row = $(".lp-count", box);
    if (!row) {
      box.insertAdjacentHTML("beforeend", `<div class="lp-count">${parts.map(([, l]) => `<span><b></b>${l}</span>`).join("")}</div>`);
      row = $(".lp-count", box);
    }
    $$("b", row).forEach((b, i) => {
      const v = String(parts[i][0]).padStart(2, "0");
      if (b.textContent !== v) {
        b.textContent = v;
        if (!calm) { b.classList.remove("tick"); void b.offsetWidth; b.classList.add("tick"); }
      }
    });
  }
  function clock() {
    const ps = S.cfg?.presale;
    if (!ps) return;
    const start = Date.parse(ps.start), end = Date.parse(ps.end), now = Date.now();
    const day = (t) => new Date(t).toLocaleDateString(I18N.locale, { day: "numeric", month: "long" });
    const hm = (t) => new Date(t).toLocaleTimeString(I18N.locale, { hour: "2-digit", minute: "2-digit" });
    $("#when").textContent = L(`Erken alım haftası: ${day(start)} ${hm(start)} ile ${day(end)} ${hm(end)} arası`, `Early buy week: ${day(start)}, ${hm(start)} to ${day(end)}, ${hm(end)}`);
    for (const id of ["#clock", "#clock2"]) {
      const box = $(id);
      box.hidden = false;
      const label = now < start ? L("Başlamasına", "Starts in") : now < end ? L("Bitmesine", "Ends in") : "";
      if (!label) { box.innerHTML = `<p>${L("Erken alım haftası sona erdi. Alım-satım aynı kurallarla devam ediyor.", "Early buy week is over. Trading continues under the same rules.")}</p>`; continue; }
      if (box.dataset.label !== label) { box.innerHTML = `<p>${label}</p>`; box.dataset.label = label; }
      digits(box, (now < start ? start : end) - now);
    }
    $("#finalWhen").textContent = now < start ? L(`${day(start)}'da başlıyor`, `starts ${day(start)}`) : now < end ? L(`${day(end)}'a kadar sürüyor`, `runs until ${day(end)}`) : L("sona erdi", "has ended");
  }

  // ---- SSS: yumuşak açılıp kapanma
  $$(".lp-faq details").forEach((d) => {
    const sum = $("summary", d), body = $("div", d);
    sum.addEventListener("click", (e) => {
      if (calm) return;
      e.preventDefault();
      if (d.open) {
        body.animate([{ height: body.offsetHeight + "px", opacity: 1 }, { height: "0px", opacity: 0 }], { duration: 220, easing: "ease-in" }).onfinish = () => (d.open = false);
      } else {
        d.open = true;
        body.animate([{ height: "0px", opacity: 0 }, { height: body.offsetHeight + "px", opacity: 1 }], { duration: 260, easing: "ease-out" });
      }
    });
  });

  function loadScript(src) {
    return new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  }

  // Sitenin /api/market yanıtını programın durum biçimine çevirir (gerçek ağda ve demoda aynı).
  async function fetchState() {
    const m = await (await fetch("/api/market", { headers: { "X-Requested-With": "fetch" } })).json();
    if (!m.curve) throw new Error("no market");
    return {
      reserve: BigInt(m.curve.reserve), supply: BigInt(m.curve.supply), virtualSupply: BigInt(m.curve.virtualSupply), feeBps: m.curve.feeBps,
      ...(m.curve.poolTokens != null ? { poolTokens: BigInt(m.curve.poolTokens), circulating: Number(m.pool?.circulating ?? 0), rewardMint: !!m.pool?.rewardMint } : {}),
      price: m.price, totalStaked: S.M.toUnits(String(m.totalStaked)) ?? 0n, programId: S.cfg.chain?.programId || null,
      plans: m.plans.map((p) => ({ active: p.active, lockDays: p.lockDays, dailyBps: Math.round(p.dailyPct * 100), penaltyBps: Math.round(p.earlyPenaltyPct * 100) })),
    };
  }

  async function refresh() {
    if (S.preview) return;
    try {
      S.state = await fetchState();
      renderStats(false); calc(); fillMarquee(); drawHeroCurve();
    } catch { /* geçici ağ hatası: bir sonraki yenilemede tekrar denenir */ }
  }

  (async function boot() {
    try { S.cfg = window.__LP_CONFIG ?? (await (await fetch("/api/config")).json()); } catch { S.cfg = {}; }
    if (S.cfg.chain?.kind === "sim") $("#simBadge")?.removeAttribute("hidden");
    clock();
    setInterval(clock, 1000);
    try {
      if (!window.MstCurve) await loadScript("/curve.js");
      S.M = window.MstCurve;
      S.state = await fetchState();
    } catch { S.state = null; }
    if (!S.state) {
      S.preview = true;
      // Sunucusuz önizleme: simülasyonun başlangıç piyasası (1 milyar token 8.500.000 USDT ile havuzda, ödüller basılır)
      S.state = S.cfg.chain?.kind === "sim"
        ? { reserve: 8500000000000n, supply: 1000000000000000n, virtualSupply: 0n, poolTokens: 1000000000000000n, circulating: 0, rewardMint: true, price: 8500000 / 1000000000, feeBps: 100, totalStaked: 0n,
          plans: [{ active: true, lockDays: 90, dailyBps: 100, penaltyBps: 4500 }] }
        : { reserve: 9900000000n, supply: 100000000000n, virtualSupply: 4900000000000n, price: 0.1, feeBps: 100, totalStaked: 0n,
        plans: [{ active: true, lockDays: 90, dailyBps: 100, penaltyBps: 4500 }] };
    }
    // Sabit arzlı havuz (simülasyon): basım/yakım anlatan metinler havuz metinleriyle değişir, kurucu payı satırları gizlenir.
    if (S.state.poolTokens != null) {
      const mintMode = !!S.state.rewardMint;
      $$("[data-pool]").forEach((el) => {
        // Ödüllerin basıldığı modda: data-pool-mint yoksa sayfanın asıl (basım anlatan) metni doğrudur
        if (mintMode && el.dataset.poolMint === undefined) return;
        const v = mintMode ? (I18N.en ? el.dataset.poolMintEn : el.dataset.poolMint) : (I18N.en ? el.dataset.poolEn : el.dataset.pool);
        if (!v) el.hidden = true;
        else if (el instanceof SVGElement) el.textContent = v;
        else el.innerHTML = v;
      });
    }
    if (hideVault()) $("#storySupply").parentElement.hidden = true; // dolaşımdaki miktar da yalnızca yöneticiye
    if (window.MstRain) MstRain.mount(document.querySelector(".lp-hero"));
    renderStats(true); calc(); buildStory(); accrue(); fillMarquee(); drawHeroCurve();
    setInterval(refresh, 15000);
  })();
})();
