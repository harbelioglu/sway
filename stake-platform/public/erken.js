"use strict";
// Erken alım giriş sayfası: canlı fiyat, alım kutusu, kaydırmalı fiyat anlatımı, geri sayım ve geçişler.
// Zincir ayarı yoksa (önizleme) örnek bir kasa/arz ile çalışır ve bunu sayfada belirtir.
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const fmt = (v, max = 2, min = 0) => Number(v).toLocaleString("tr-TR", { minimumFractionDigits: min, maximumFractionDigits: max });
  const fmtPrice = (v) => fmt(v, 6, 4);
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

  /** Sayıyı yumuşakça hedefe götürür; hareket azaltılmışsa doğrudan yazar. */
  function tween(from, to, ms, step) {
    if (calm || from === to) return step(to);
    const t0 = performance.now();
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
    themeBtn.setAttribute("aria-label", isDark() ? "Aydınlık temaya geç" : "Koyu temaya geç");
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

  // ---- eğri matematiği (programla aynı): R = k·S², fiyat = 2R/S
  const R0 = () => Number(S.state.reserve) / 1e6;
  const S0 = () => Number(S.state.supply) / 1e6;
  const k = () => R0() / (S0() * S0());
  const priceAtS = (s) => 2 * k() * s;
  const supplyAfterNet = (net) => S0() * Math.sqrt((R0() + net) / R0());
  const net = (usdt) => usdt * (1 - S.state.feeBps / 10000);
  const sellValue = (sFrom, tokens) => { const r = k() * sFrom * sFrom, r2 = k() * (sFrom - tokens) ** 2; return (r - r2) * (1 - S.state.feeBps / 10000); };

  // ---- hero eğrisi: x = bundan sonraki toplam alım (USDT), y = fiyat = p0·√(1 + net/R0)
  const priceAfterUsdt = (usdt) => S.state.price * Math.sqrt(1 + net(usdt) / R0());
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
      <text x="18" y="${y(S.state.price) - 10}" font-size="12" font-weight="600" fill="#fff">Şu an ${fmtPrice(S.state.price)}</text>
      <line x1="${x(n)}" y1="${y(pn)}" x2="${x(n)}" y2="${H - B}" stroke="#fff" stroke-dasharray="3 4" stroke-opacity=".7"/>
      <circle cx="${x(n)}" cy="${y(pn)}" r="7" fill="var(--hero-bg)" stroke="#fff" stroke-width="2.5"/>`;
    const tip = $("#hcTip");
    tip.hidden = false;
    tip.innerHTML = `<span>+${fmt(n, 0)} USDT alımdan sonra</span><b>${fmtPrice(pn)}</b><small>×${fmt(pn / S.state.price, 2, 2)}</small>`;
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

  function fillMarquee() {
    const st = S.state;
    const sep = `<svg width="18" height="10" viewBox="0 0 18 10" aria-hidden="true"><path d="M1 9 Q 9 9 17 1" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>`;
    const items = [
      `Fiyat <b>${fmtPrice(st.price)} USDT</b>`,
      `Kasada <b>${fmt(R0(), 0)} USDT</b>`,
      `Dolaşımda <b>${fmt(S0(), 0)} MST</b>`,
      `Stake edilen <b>${fmt(Number(st.totalStaked) / 1e6, 0)} MST</b>`,
      `Basma yetkisi <b>programda</b>`,
      `Satış <b>her zaman açık</b>`,
      `İşlem ücreti <b>%${fmt(st.feeBps / 100, 2)}</b>`,
    ].map((t) => `<span>${t}</span>${sep}`).join("");
    $("#marquee").innerHTML = `<div>${items}</div><div>${items}</div>`;
    $("#vaultNum").textContent = fmt(R0(), 0);
  }

  // ---- alım kutusu
  function calc() {
    const v = Number(String($("#calcIn").value).replace(/\./g, "").replace(",", "."));
    const out = $("#calcOut"), tok = $("#calcTokens");
    if (!(v > 0)) { tok.textContent = "–"; tok._v = 0; out.innerHTML = ""; return; }
    const st = S.state;
    const q = S.M ? S.M.quoteBuy(st, BigInt(Math.floor(v * 1e6))) : null;
    const tokens = q ? Number(q.tokens) / 1e6 : supplyAfterNet(net(v)) - S0();
    const after = priceAtS(S0() + tokens);
    countTo(tok, tokens, 2, 500);
    out.innerHTML = `
      <div><dt>Ortalama fiyat (ücret dahil)</dt><dd>${fmtPrice(v / tokens)} USDT</dd></div>
      <div><dt>Alımınızdan sonra fiyat</dt><dd>${fmtPrice(after)} <small class="up">+${fmt((after / st.price - 1) * 100, 2)}%</small></dd></div>
      <div><dt>İşlem ücreti</dt><dd>${fmt((v * st.feeBps) / 10000, 2)} USDT</dd></div>`;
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
        <div class="rv"><span>Şu anki fiyat</span><b data-n="price">0</b><small>USDT / MST</small></div>
        <div class="rv"><span>Kasadaki USDT</span><b data-n="reserve">0</b></div>
        <div class="rv"><span>Dolaşımdaki MST</span><b data-n="supply">0</b></div>
        <div class="rv"><span>Stake edilen MST</span><b data-n="staked">0</b></div>
        ${S.preview ? `<p class="lp-preview">Önizleme: rakamlar örnek bir kasa ve arzla hesaplandı. Program yayına alınınca canlı veriler görünür.</p>` : ""}`;
      $$("#stats .rv").forEach((el) => io.observe(el));
      $("#liveTag").hidden = S.preview;
    }
    const nums = { price: [st.price, 4], reserve: [R0(), 0], supply: [S0(), 0], staked: [Number(st.totalStaked) / 1e6, 0] };
    const show = () => Object.entries(nums).forEach(([n, [v, d]]) => countTo($(`[data-n="${n}"]`), v, d, 1400));
    if (first) {
      const o = new IntersectionObserver(([e]) => { if (e.isIntersecting) { show(); o.disconnect(); } }, { threshold: 0.4 });
      o.observe($("#stats"));
    } else show();
    $("#feeText").textContent = `Her alım ve satışta %${fmt(st.feeBps / 100, 2)} işlem ücreti alınır. Ücret kasaya değil platformun ücret hesabına gider.`;
    const plan = st.plans?.find((p) => p.active);
    if (plan) {
      S.plan = plan;
      $("#stakeTerms").innerHTML = `
        <div><dt>Kilit süresi</dt><dd>${plan.lockDays} gün</dd></div>
        <div><dt>Günlük ödül</dt><dd class="up">%${fmt(plan.dailyBps / 100, 2)}</dd></div>
        <div><dt>Erken çıkış</dt><dd>%${fmt(plan.penaltyBps / 100, 2)} bedel</dd></div>`;
      $("#stakeExample").textContent = `Vade sonunda ${fmt((1000 * plan.dailyBps * plan.lockDays) / 10000, 0)} MST ödül birikir. Ödülü dilediğiniz an çekebilir, stake'inize ekleyebilir ya da aynı işlemde USDT'ye çevirebilirsiniz.`;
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

  // ---- kaydırmalı anlatım: her adım programın formülüyle hesaplanır
  function buildStory() {
    const s0 = S0(), you = 1000;
    const s1 = supplyAfterNet(net(you));
    const mine = s1 - s0;
    const s2 = supplyAfterNet(net(you * 51));
    const s3 = s2 - (s2 - s1) * 0.6;
    S.story = [
      { s: s0, t: "Bugün", d: `Kasada ${fmt(R0(), 0)} USDT, dolaşımda ${fmt(s0, 0)} MST var. Fiyat ${fmtPrice(priceAtS(s0))} USDT.` },
      { s: s1, t: "Siz 1.000 USDT ile alıyorsunuz", d: `Program ${fmt(mine, 0)} MST basıp cüzdanınıza gönderir, USDT kasaya girer. Fiyat ${fmtPrice(priceAtS(s1))} USDT'ye çıkar.` },
      { s: s2, t: "Sonra 50 kişi 1.000'er USDT ile alırsa", d: `Arz ${fmt(s2, 0)} MST'ye, fiyat ${fmtPrice(priceAtS(s2))} USDT'ye çıkar. Bu noktada sizin ${fmt(mine, 0)} MST'nizin satış karşılığı yaklaşık ${fmt(sellValue(s2, mine), 0)} USDT olur.` },
      { s: s3, t: "Alanların bir kısmı satarsa", d: `Satılan MST yakılır, karşılığı kasadan ödenir ve fiyat aynı eğriden ${fmtPrice(priceAtS(s3))} USDT'ye iner. Sizin MST'nizin karşılığı yaklaşık ${fmt(sellValue(s3, mine), 0)} USDT'ye düşer. Kasa her satışı karşılar.` },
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
    const W = 560, H = 320, L = 10, R = 70, T = 18, B = 30;
    const pMax = priceAtS(S.sMax) * 1.05;
    const x = (s) => L + (s / S.sMax) * (W - L - R);
    const y = (p) => T + (1 - p / pMax) * (H - T - B);
    const m = S.marker, pm = priceAtS(m);
    const [a, b] = S.mine;
    const yTicks = [0.25, 0.5, 0.75, 1].map((f) => pMax * f);
    const showMine = S.active >= 1;
    svg.innerHTML = `
      ${yTicks.map((p) => `<line x1="${L}" y1="${y(p)}" x2="${W - R}" y2="${y(p)}" stroke="${c("--line-2")}"/><text x="${W - R + 8}" y="${y(p) + 4}" font-size="11" fill="${c("--ink-3")}">${fmt(p, 3, 3)}</text>`).join("")}
      <line x1="${L}" y1="${H - B}" x2="${W - R}" y2="${H - B}" stroke="${c("--line")}"/>
      <polygon points="${x(0)},${H - B} ${x(m)},${H - B} ${x(m)},${y(pm)}" fill="${c("--brand-soft")}"/>
      ${showMine ? `<polygon points="${x(a)},${H - B} ${x(b)},${H - B} ${x(b)},${y(priceAtS(b))} ${x(a)},${y(priceAtS(a))}" fill="${c("--buy-soft")}" stroke="${c("--buy")}" stroke-width="1"/>
        <text x="${(x(a) + x(b)) / 2}" y="${H - B + 18}" text-anchor="middle" font-size="11" fill="${c("--buy")}">sizin aldığınız</text>` : ""}
      <line x1="${x(0)}" y1="${y(0)}" x2="${x(S.sMax)}" y2="${y(priceAtS(S.sMax))}" stroke="${c("--brand")}" stroke-width="2.5"/>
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
    const parts = [[Math.floor(s / 86400), "gün"], [Math.floor((s % 86400) / 3600), "saat"], [Math.floor((s % 3600) / 60), "dakika"], [s % 60, "saniye"]];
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
    const day = (t) => new Date(t).toLocaleDateString("tr-TR", { day: "numeric", month: "long" });
    const hm = (t) => new Date(t).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });
    $("#when").textContent = `Erken alım haftası: ${day(start)} ${hm(start)} ile ${day(end)} ${hm(end)} arası`;
    for (const id of ["#clock", "#clock2"]) {
      const box = $(id);
      box.hidden = false;
      const label = now < start ? "Başlamasına" : now < end ? "Bitmesine" : "";
      if (!label) { box.innerHTML = `<p>Erken alım haftası sona erdi. Alım-satım aynı kurallarla devam ediyor.</p>`; continue; }
      if (box.dataset.label !== label) { box.innerHTML = `<p>${label}</p>`; box.dataset.label = label; }
      digits(box, (now < start ? start : end) - now);
    }
    $("#finalWhen").textContent = now < start ? `${day(start)}'da başlıyor` : now < end ? `${day(end)}'a kadar sürüyor` : "sona erdi";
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

  async function refresh() {
    if (S.preview) return;
    try {
      S.state = await S.client.state();
      renderStats(false); calc(); fillMarquee(); drawHeroCurve();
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
    renderStats(true); calc(); buildStory(); accrue(); fillMarquee(); drawHeroCurve();
    setInterval(refresh, 15000);
  })();
})();
