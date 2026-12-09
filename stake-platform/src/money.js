// Tüm tutarlar 6 ondalıklı tam sayı "birim" olarak tutulur: 1 TOKEN = 1_000_000 birim.
const { bad } = require("./errors");

const DECIMALS = 6;
const UNIT = 1_000_000;
const BPS = 10_000;

function assertSafe(n) {
  if (!Number.isSafeInteger(n)) throw bad("Tutar çok büyük.");
  return n;
}

/** "12.5" -> 12500000. Negatif, 6'dan fazla ondalık veya geçersiz metni reddeder. */
function toUnits(value, field = "Tutar") {
  const s = String(value ?? "").trim().replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(s)) throw bad(`${field} geçerli bir sayı olmalı.`);
  const [whole, frac = ""] = s.split(".");
  if (frac.length > DECIMALS) throw bad(`${field} en fazla ${DECIMALS} ondalık basamak içerebilir.`);
  const units = BigInt(whole) * BigInt(UNIT) + BigInt(frac.padEnd(DECIMALS, "0"));
  if (units > BigInt(Number.MAX_SAFE_INTEGER)) throw bad(`${field} çok büyük.`);
  return Number(units);
}

/** 12500000 -> "12.5" */
function fromUnits(units) {
  const neg = units < 0;
  const abs = Math.abs(units);
  const whole = Math.floor(abs / UNIT);
  const frac = String(abs % UNIT).padStart(DECIMALS, "0").replace(/0+$/, "");
  return (neg ? "-" : "") + whole + (frac ? "." + frac : "");
}

/** a * b / c, tam sayı aritmetiğiyle (taşma olmadan). Varsayılan aşağı yuvarlar. */
function mulDiv(a, b, c, roundUp = false) {
  const n = BigInt(a) * BigInt(b);
  const d = BigInt(c);
  let q = n / d;
  if (roundUp && n % d !== 0n) q += 1n;
  return assertSafe(Number(q));
}

module.exports = { DECIMALS, UNIT, BPS, toUnits, fromUnits, mulDiv, assertSafe };
