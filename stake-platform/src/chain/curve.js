// MST fiyat eğrisi ve ödül formülü: Solana programındaki tam sayı hesaplarının birebir kopyası.
// Sunucu (require), tarayıcı (window.MstCurve, /curve.js) ve programın JS istemcisi aynı dosyayı kullanır.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MstCurve = api;
})(typeof self !== "undefined" ? self : this, function () {
  const U = 1000000n;
  const BPS = 10000n;
  const DAY = 86400n;

  /** "12,5" ya da "12.5" -> 12500000n (6 ondalık). Geçersizse null. */
  function toUnits(text) {
    const s = String(text ?? "").trim().replace(",", ".");
    if (!/^\d+(\.\d{0,6})?$/.test(s)) return null;
    const [i, f = ""] = s.split(".");
    return BigInt(i) * U + BigInt((f + "000000").slice(0, 6));
  }
  /** 12500000n -> "12.5" */
  function fromUnits(u) {
    u = BigInt(u);
    const neg = u < 0n;
    if (neg) u = -u;
    const f = (u % U).toString().padStart(6, "0").replace(/0+$/, "");
    return (neg ? "-" : "") + (u / U).toString() + (f ? "." + f : "");
  }

  function isqrt(n) {
    if (n < 2n) return n;
    let x = 1n << BigInt(Math.ceil((n.toString(2).length + 1) / 2));
    for (;;) {
      const y = (x + n / x) / 2n;
      if (y >= x) return x;
      x = y;
    }
  }
  const divUp = (a, c) => (a + c - 1n) / c;
  const area = (s, v) => s * (s + 2n * v);

  /** Programdaki tokens_for_reserve: (S'+V)² = (S+V)² + net × S(S+2V) / R */
  function tokensForReserve(r, s, v, net) {
    if (r <= 0n || s <= 0n) return 0n;
    const w = s + v;
    return isqrt(w * w + (net * area(s, v)) / r) - w;
  }
  /** Programdaki reserve_for_tokens: R' = R × S'(S'+2V) / (S(S+2V)), R' yukarı yuvarlanır */
  function reserveForTokens(r, s, v, tokens) {
    if (r <= 0n || s <= 0n || tokens >= s) return null;
    let newR = divUp(r * area(s - tokens, v), area(s, v));
    if (newR > r) newR = r;
    if (newR <= 0n) return null;
    return r - newR;
  }
  /** Anlık fiyat (USDT / MST): 2R(S+V) / (S(S+2V)) */
  function spotPrice(r, s, v) {
    if (s <= 0n) return 0;
    const [R, S, V] = [Number(r), Number(s), Number(v)];
    return (2 * R * (S + V)) / (S * (S + 2 * V));
  }
  /** st: { reserve, supply, virtualSupply, feeBps } (BigInt) */
  function quoteBuy(st, usdt) {
    const fee = (usdt * BigInt(st.feeBps)) / BPS;
    const tokens = tokensForReserve(st.reserve, st.supply, st.virtualSupply ?? 0n, usdt - fee);
    return { fee, tokens };
  }
  function quoteSell(st, tokens) {
    const gross = reserveForTokens(st.reserve, st.supply, st.virtualSupply ?? 0n, tokens);
    if (gross === null) return null;
    const fee = (gross * BigInt(st.feeBps)) / BPS;
    return { gross, fee, out: gross - fee };
  }
  /** Son ödemeden bu yana biriken ödül; kilitli planlarda vade sonunda durur. p: { amount, dailyBps, startTs, unlockTs, lastTs } */
  function pendingReward(p, nowSec) {
    const end = p.unlockTs > p.startTs ? Math.min(nowSec, p.unlockTs) : nowSec;
    if (end <= p.lastTs) return 0n;
    return (BigInt(p.amount) * BigInt(p.dailyBps) * BigInt(end - p.lastTs)) / (BPS * DAY);
  }
  /** Günlük ödül (birim) */
  const dailyReward = (amount, dailyBps) => (BigInt(amount) * BigInt(dailyBps)) / BPS;

  return { U, BPS, DAY, toUnits, fromUnits, isqrt, tokensForReserve, reserveForTokens, spotPrice, quoteBuy, quoteSell, pendingReward, dailyReward };
});
