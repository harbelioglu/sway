// Fiyat grafiği: mum ya da çizgi, zaman aralığı, hacim çubukları, artı imleci (OHLC ve yüzde değişim),
// fare tekerleği / iki parmakla yakınlaştırma, sürükleyerek kaydırma (sağda boşluk bırakılabilir),
// fiyat ekseninden dikey sürükleyerek dikey ölçek; "Oto" kapalıyken grafik dikeyde de kaydırılır. Bağımlılık yok; renkler CSS değişkenlerinden.
(function () {
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function create(canvas, opts) {
    const o = Object.assign({ mode: "candle", interval: 900, fmtPrice: (p) => p.toFixed(5), fmtTime: (t) => new Date(t * 1000).toISOString(), fmtVol: (v) => v.toFixed(0), labels: {} }, opts);
    const st = { mode: o.mode, iv: o.interval, points: [], price: 0, now: 0, candles: [], count: 70, offset: -6, auto: true, yr: null, onAuto: null, hover: null, drag: null, pinch: null, pointers: new Map() };

    // ---- Veri -> mumlar
    function build() {
      const iv = st.iv, pts = st.points;
      const now = st.now;
      const first = pts.length ? pts[0].t : now - 86400;
      const startB = Math.floor(first / iv) * iv;
      const endB = Math.floor(now / iv) * iv;
      const out = [];
      let j = 0, prev = pts.length ? pts[0].p : st.price;
      for (let b = startB; b <= endB; b += iv) {
        const c = { t: b, o: prev, h: prev, l: prev, c: prev, v: 0, n: 0 };
        while (j < pts.length && pts[j].t < b + iv) {
          const p = pts[j].p;
          if (!c.n) { c.o = prev; c.h = Math.max(prev, p); c.l = Math.min(prev, p); }
          c.h = Math.max(c.h, p); c.l = Math.min(c.l, p); c.c = p; c.v += pts[j].v || 0; c.n++;
          prev = p; j++;
        }
        out.push(c);
      }
      const last = out[out.length - 1];
      if (last && st.price) { last.c = st.price; last.h = Math.max(last.h, st.price); last.l = Math.min(last.l, st.price); }
      const grew = st.candles.length ? out.length - st.candles.length : 0;
      // Kullanıcı geçmişe kaydırdıysa yeni mum gelince görünüm yerinde kalır; canlı izlemede son mum yerinde kalır.
      if (grew > 0 && st.offset > 0) st.offset += grew;
      st.candles = out;
      st.offset = clampOff(st.offset);
    }

    // Sağda boşluk bırakılabilir (negatif kaydırma): son mum ortaya alınabilir.
    function clampOff(v) { const n = st.candles.length; return clamp(v, -Math.round(st.count * 0.85), Math.max(0, n - 8)); }

    // ---- Çizim
    const css = () => getComputedStyle(document.documentElement);
    let lay = null;
    function render() {
      const cs = css();
      const col = (v) => cs.getPropertyValue(v).trim();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w || !h) return;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
      const g = canvas.getContext("2d");
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      const mono = col("--f-mono") || "monospace";
      const UP = col("--buy"), DN = col("--sell"), LINE = col("--line"), MUTED = col("--ink-3"), INK = col("--ink"), PANEL = col("--panel"), BRAND = col("--brand");

      const padR = 74, padT = 34, padB = 24;
      const plotW = w - padR, plotH = h - padT - padB;
      const volH = Math.round(plotH * 0.18);
      const priceH = plotH - volH - 6;
      const C = st.candles, n = C.length;
      const count = clamp(Math.round(st.count), 12, Math.max(12, Math.min(n, 400)));
      const endV = n - st.offset; // görünen sağ kenar (mum sırası, kesirli olabilir; n'yi aşarsa sağda boşluk)
      const end = Math.min(n, Math.ceil(endV));
      const start = Math.max(0, Math.floor(endV - count));
      const vis = C.slice(start, end);
      const cw = plotW / count;
      const xOf = (i) => plotW - (endV - i - 0.5) * cw; // i: mutlak mum sırası
      let hi = -Infinity, lo = Infinity, vmax = 0;
      for (const c of vis) { hi = Math.max(hi, st.mode === "candle" ? c.h : c.c); lo = Math.min(lo, st.mode === "candle" ? c.l : c.c); vmax = Math.max(vmax, c.v); }
      if (!isFinite(hi)) { hi = lo = st.price || 1; }
      if (hi - lo < hi * 0.002) { const m = (hi + lo) / 2; hi = m * 1.001; lo = m * 0.999; }
      const pad = (hi - lo) * 0.1; hi += pad; lo -= pad;
      if (st.auto) st.yr = { hi, lo }; else ({ hi, lo } = st.yr);
      const yOf = (p) => padT + (1 - (p - lo) / (hi - lo)) * priceH;
      const pOfY = (y) => lo + (1 - (y - padT) / priceH) * (hi - lo);
      lay = { padR, padT, padB, plotW, plotH, priceH, volH, cw, start, end, xOf, yOf, pOfY, w, h, count };

      // Izgara ve fiyat ekseni
      g.font = `11px ${mono}`; g.lineWidth = 1;
      const steps = Math.max(3, Math.floor(priceH / 56));
      for (let i = 0; i <= steps; i++) {
        const p = lo + ((hi - lo) * i) / steps, yy = Math.round(yOf(p)) + 0.5;
        g.strokeStyle = LINE; g.globalAlpha = 0.6; g.beginPath(); g.moveTo(0, yy); g.lineTo(plotW, yy); g.stroke(); g.globalAlpha = 1;
        g.fillStyle = MUTED; g.fillText(o.fmtPrice(p), plotW + 8, yy + 4);
      }
      // Zaman ekseni
      const every = Math.max(1, Math.ceil(110 / cw));
      g.fillStyle = MUTED;
      for (let i = start; i < end; i++) {
        if ((i - start) % every) continue;
        const xx = Math.round(xOf(i)) + 0.5;
        g.strokeStyle = LINE; g.globalAlpha = 0.35; g.beginPath(); g.moveTo(xx, padT); g.lineTo(xx, padT + plotH); g.stroke(); g.globalAlpha = 1;
        const lab = o.fmtTime(C[i].t, st.iv);
        const tw = g.measureText(lab).width;
        if (xx - tw / 2 > 0 && xx + tw / 2 < plotW) g.fillText(lab, xx - tw / 2, h - 7);
      }

      // Hacim
      const vy0 = padT + plotH;
      for (let i = start; i < end; i++) {
        const c = C[i]; if (!c.v || !vmax) continue;
        const bh = Math.max(1, (c.v / vmax) * volH);
        g.fillStyle = c.c >= c.o ? UP : DN; g.globalAlpha = 0.28;
        g.fillRect(xOf(i) - Math.max(1, cw * 0.36), vy0 - bh, Math.max(1, cw * 0.72), bh);
        g.globalAlpha = 1;
      }

      // Fiyat
      g.save(); g.beginPath(); g.rect(0, padT - 2, plotW, priceH + 4); g.clip();
      if (st.mode === "candle") {
        const bw = Math.max(1, Math.min(cw * 0.7, 18));
        for (let i = start; i < end; i++) {
          const c = C[i], up = c.c >= c.o, x = Math.round(xOf(i));
          g.strokeStyle = g.fillStyle = up ? UP : DN;
          g.beginPath(); g.moveTo(x + 0.5, yOf(c.h)); g.lineTo(x + 0.5, yOf(c.l)); g.stroke();
          const y1 = yOf(Math.max(c.o, c.c)), y2 = yOf(Math.min(c.o, c.c));
          g.fillRect(Math.round(x - bw / 2) + 0.5, y1, Math.max(1, bw), Math.max(1, y2 - y1));
        }
      } else if (vis.length) {
        const up = vis[vis.length - 1].c >= vis[0].o;
        const lc = up ? UP : DN;
        g.beginPath();
        for (let i = start; i < end; i++) { const X = xOf(i), Y = yOf(C[i].c); i === start ? g.moveTo(X, Y) : g.lineTo(X, Y); }
        g.strokeStyle = lc; g.lineWidth = 2; g.lineJoin = "round"; g.stroke();
        g.lineTo(xOf(end - 1), padT + priceH); g.lineTo(xOf(start), padT + priceH); g.closePath();
        const gr = g.createLinearGradient(0, padT, 0, padT + priceH);
        gr.addColorStop(0, up ? col("--buy-soft") : col("--sell-soft")); gr.addColorStop(1, "transparent");
        g.fillStyle = gr; g.fill(); g.lineWidth = 1;
      }
      g.restore();

      // Son fiyat çizgisi
      const lastC = C[n - 1];
      if (lastC) {
        const ly = Math.round(yOf(st.price)) + 0.5, lc = lastC.c >= lastC.o ? UP : DN;
        if (ly > padT - 2 && ly < padT + priceH + 2) {
          g.setLineDash([4, 4]); g.strokeStyle = lc; g.beginPath(); g.moveTo(0, ly); g.lineTo(plotW, ly); g.stroke(); g.setLineDash([]);
        }
        const by = clamp(ly, padT + 9, padT + priceH - 9);
        g.fillStyle = lc; g.fillRect(plotW + 2, by - 10, padR - 4, 20);
        g.fillStyle = "#fff"; g.fillText(o.fmtPrice(st.price), plotW + 7, by + 4);
      }

      // Artı imleci
      const hv = st.hover;
      let shown = lastC, idx = n - 1;
      if (hv && hv.x < plotW && hv.y > padT && hv.y < padT + plotH) {
        idx = clamp(Math.round(endV - 0.5 - (plotW - hv.x) / cw), start, end - 1);
        shown = C[idx];
        const xx = Math.round(xOf(idx)) + 0.5, yy = Math.round(hv.y) + 0.5;
        g.setLineDash([3, 4]); g.strokeStyle = MUTED; g.beginPath(); g.moveTo(xx, padT); g.lineTo(xx, padT + plotH); g.moveTo(0, yy); g.lineTo(plotW, yy); g.stroke(); g.setLineDash([]);
        if (hv.y < padT + priceH) {
          g.fillStyle = INK; g.fillRect(plotW + 2, yy - 10, padR - 4, 20);
          g.fillStyle = PANEL; g.fillText(o.fmtPrice(pOfY(hv.y)), plotW + 7, yy + 4);
        }
        const tl = o.fmtTime(shown.t, st.iv, true), tw = g.measureText(tl).width + 12;
        const tx = clamp(xx - tw / 2, 0, plotW - tw);
        g.fillStyle = INK; g.fillRect(tx, h - padB + 3, tw, 19);
        g.fillStyle = PANEL; g.fillText(tl, tx + 6, h - 8);
      }

      // Üst bilgi satırı: O H L C, değişim, hacim
      if (shown) {
        const ch = shown.o ? (shown.c - shown.o) / shown.o * 100 : 0;
        const upc = ch >= 0 ? UP : DN;
        const L = o.labels;
        const parts = st.mode === "candle"
          ? [[L.o || "O", o.fmtPrice(shown.o)], [L.h || "H", o.fmtPrice(shown.h)], [L.l || "L", o.fmtPrice(shown.l)], [L.c || "C", o.fmtPrice(shown.c)]]
          : [[L.price || "", o.fmtPrice(shown.c)]];
        let x = 8; const y = 18;
        g.font = `12px ${mono}`;
        for (const [k, v] of parts) {
          if (k) { g.fillStyle = MUTED; g.fillText(k, x, y); x += g.measureText(k + " ").width; }
          g.fillStyle = upc; g.fillText(v, x, y); x += g.measureText(v).width + 12;
        }
        const chs = `${ch >= 0 ? "+" : ""}${ch.toFixed(2)}%`;
        g.fillStyle = upc; g.fillText(chs, x, y); x += g.measureText(chs).width + 12;
        if (shown.v && x < plotW - 60) { const vs = `${L.vol || "Vol"} ${o.fmtVol(shown.v)}`; g.fillStyle = MUTED; g.fillText(vs, x, y); }
      }
      void BRAND;
    }

    // ---- Etkileşim
    const rect = () => canvas.getBoundingClientRect();
    function zoomAt(f, px) {
      if (!lay) return;
      const n = st.candles.length;
      const old = st.count;
      const next = clamp(old * f, 12, Math.max(12, Math.min(n, 400)));
      if (px != null && px < lay.plotW) {
        // İmlecin altındaki mum yerinde kalsın
        const fromRight = (lay.plotW - px) / lay.cw; // sağ kenardan mum sayısı
        st.offset = st.offset + fromRight - fromRight * (next / old);
      }
      st.count = next;
      st.offset = clampOff(st.offset);
      render();
    }
    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      const r = rect();
      zoomAt(e.deltaY > 0 ? 1.12 : 1 / 1.12, e.clientX - r.left);
    }, { passive: false });
    canvas.addEventListener("pointerdown", (e) => {
      canvas.setPointerCapture(e.pointerId);
      const r = rect();
      st.pointers.set(e.pointerId, { x: e.clientX - r.left, y: e.clientY - r.top });
      if (st.pointers.size === 2) {
        const [a, b] = [...st.pointers.values()];
        st.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), count: st.count };
        st.drag = null;
      } else {
        const onAxis = lay && e.clientX - r.left > lay.plotW;
        st.drag = { x: e.clientX, y: e.clientY, offset: st.offset, yr: st.yr && { ...st.yr }, axis: onAxis, moved: false };
        st.hover = { x: e.clientX - r.left, y: e.clientY - r.top };
        render();
      }
    });
    canvas.addEventListener("pointermove", (e) => {
      const r = rect();
      const p = { x: e.clientX - r.left, y: e.clientY - r.top };
      if (lay && !st.drag) canvas.style.cursor = p.x > lay.plotW ? "ns-resize" : "crosshair";
      if (st.pointers.has(e.pointerId)) st.pointers.set(e.pointerId, p);
      if (st.pinch && st.pointers.size === 2) {
        const [a, b] = [...st.pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (d > 10) { const target = st.pinch.count * (st.pinch.d / d); zoomAt(target / st.count, (a.x + b.x) / 2); }
        return;
      }
      if (st.drag && lay) {
        const dx = e.clientX - st.drag.x, dy = e.clientY - st.drag.y;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) st.drag.moved = true;
        const y0 = st.drag.yr;
        if (st.drag.moved && st.drag.axis && y0) {
          // Fiyat ekseninden dikey sürükleme: mumları dikeyde büyütür / küçültür.
          const f = Math.exp(dy * 0.008), m = (y0.hi + y0.lo) / 2, half = ((y0.hi - y0.lo) / 2) * f;
          st.yr = { hi: m + half, lo: m - half }; setAuto(false);
        } else if (st.drag.moved) {
          st.offset = clampOff(st.drag.offset + dx / lay.cw);
          if (!st.auto && y0) { const k = (dy / lay.priceH) * (y0.hi - y0.lo); st.yr = { hi: y0.hi + k, lo: y0.lo + k }; }
        }
      }
      st.hover = p;
      render();
    });
    const up = (e) => {
      st.pointers.delete(e.pointerId);
      if (st.pointers.size < 2) st.pinch = null;
      st.drag = null;
      if (e.pointerType !== "mouse" && e.type !== "pointerleave") return; // dokunmatikte imleç ekranda kalır
    };
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);
    canvas.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") { st.hover = null; render(); } });
    canvas.addEventListener("dblclick", () => api.reset());
    function setAuto(v) { if (st.auto !== v) { st.auto = v; st.onAuto && st.onAuto(v); } }

    const api = {
      setData(points, price, now) { st.points = points; st.price = price; st.now = now; build(); render(); },
      setMode(m) { st.mode = m; render(); },
      setInterval(iv) { st.iv = iv; st.candles = []; st.offset = -6; st.count = 70; build(); render(); },
      zoom(f) { zoomAt(f, lay ? lay.plotW : null); },
      reset() { st.offset = -6; st.count = 70; setAuto(true); render(); },
      setAuto(v) { setAuto(v); render(); },
      onAuto(fn) { st.onAuto = fn; },
      get auto() { return st.auto; },
      render,
      get mode() { return st.mode; },
      get interval() { return st.iv; },
    };
    return api;
  }

  window.MstChart = { create };
})();
