// Turuncu "dijital yağmur": koyu üst bölümlerin arka planında akan karakter sütunları.
// Hareketi azalt açıksa tek bir sabit kare çizilir. Sekme gizliyken durur.
(function () {
  const GLYPHS = "ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ0123456789$%+-<>=MST";
  const pick = () => GLYPHS[(Math.random() * GLYPHS.length) | 0];

  function mount(host) {
    if (!host || host.querySelector(":scope > canvas.rain")) return;
    const cv = document.createElement("canvas");
    cv.className = "rain";
    cv.setAttribute("aria-hidden", "true");
    host.prepend(cv);
    const ctx = cv.getContext("2d");
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const SIZE = 15;
    let w = 0, h = 0, cols = [], raf = 0, last = 0;

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = host.clientWidth; h = host.clientHeight;
      cv.width = w * dpr; cv.height = h * dpr;
      cv.style.width = w + "px"; cv.style.height = h + "px";
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const n = Math.ceil(w / SIZE);
      cols = Array.from({ length: n }, () => ({ y: Math.random() * h * 1.4 - h * 0.2, v: 0.5 + Math.random() * 1.1, trail: 12 + ((Math.random() * 22) | 0), chars: [] }));
    }

    function draw() {
      ctx.clearRect(0, 0, w, h);
      ctx.font = `${SIZE - 2}px "JetBrains Mono", ui-monospace, monospace`;
      ctx.textBaseline = "top";
      const light = getComputedStyle(host).getPropertyValue("--rain-mode").trim() === "light";
      cols.forEach((c, i) => {
        const x = i * SIZE;
        const head = Math.floor(c.y / SIZE);
        for (let k = 0; k < c.trail; k++) {
          const row = head - k;
          if (row < 0 || row * SIZE > h) continue;
          if (!c.chars[k] || Math.random() < 0.02) c.chars[k] = pick();
          const a = 1 - k / c.trail;
          if (light) ctx.fillStyle = k === 0 ? "rgba(200,70,0,.75)" : `rgba(${(225 + 30 * a) | 0},${(90 + 60 * a) | 0},0,${(0.05 + a * 0.32).toFixed(3)})`;
          else if (k === 0) { ctx.fillStyle = "#fff3dc"; ctx.shadowColor = "rgba(255,150,30,.95)"; ctx.shadowBlur = 10; }
          else { ctx.shadowBlur = 0; ctx.fillStyle = `rgba(255,${(90 + 90 * a) | 0},0,${(0.12 + a * 0.78).toFixed(3)})`; }
          ctx.fillText(c.chars[k], x, row * SIZE);
          ctx.shadowBlur = 0;
        }
      });
    }

    function step(t) {
      raf = requestAnimationFrame(step);
      if (t - last < 33) return; // ~30 kare/sn yeter
      const dt = last ? Math.min(t - last, 100) : 33;
      last = t;
      cols.forEach((c) => {
        c.y += c.v * dt * 0.12;
        if ((c.y / SIZE - c.trail) * SIZE > h) { c.y = Math.random() * -h * 0.3; c.v = 0.5 + Math.random() * 1.1; }
      });
      draw();
    }

    resize();
    if (still) { cols.forEach((c) => (c.y = Math.random() * h * 1.2)); draw(); }
    else raf = requestAnimationFrame(step);

    const ro = new ResizeObserver(() => { resize(); if (still) { cols.forEach((c) => (c.y = Math.random() * h * 1.2)); draw(); } });
    ro.observe(host);
    document.addEventListener("visibilitychange", () => {
      if (still) return;
      if (document.hidden) { cancelAnimationFrame(raf); raf = 0; }
      else if (!raf) { last = 0; raf = requestAnimationFrame(step); }
    });
    // Host DOM'dan çıkınca (sayfa değişince) dur.
    const mo = new MutationObserver(() => {
      if (!host.isConnected) { cancelAnimationFrame(raf); ro.disconnect(); mo.disconnect(); }
    });
    mo.observe(document.body, { childList: true, subtree: true });
  }

  window.MstRain = { mount };
})();
