// Güvenlik denemesi: çalışan bir sunucuya karşı saldırı senaryoları (çoklu çekim talebi, çift onay,
// yarışlar, yetki atlama, tuhaf tutarlar, oturum ve CSRF). Yalnızca kendi test sunucunuzda çalıştırın.
// Kullanım (demo sunucusu, DEMO_MODE=true): node scripts/security-check.js http://localhost:3000 sim
const BASE = process.argv[2];
const MODE = process.argv[3] || "sim";
let pass = 0, fail = 0;
const results = [];
const ok = (name, cond, detail = "") => { (cond ? pass++ : fail++); results.push(`${cond ? "GÜVENLİ " : "AÇIK!!! "} ${name}${detail ? "  — " + detail : ""}`); };

function client(extra = {}) {
  let cookie = "";
  const c = async (method, p, body, opts = {}) => {
    const headers = { "Content-Type": "application/json", cookie, ...(opts.noXhr ? {} : { "X-Requested-With": "fetch" }), ...extra };
    const r = await fetch(BASE + p, { method, headers, body: body === undefined ? undefined : (typeof body === "string" ? body : JSON.stringify(body)) });
    const sc = r.headers.get("set-cookie"); if (sc && !opts.keepCookie) cookie = sc.split(";")[0];
    let j = null; try { j = await r.json(); } catch {}
    return { status: r.status, data: j };
  };
  c.cookie = () => cookie;
  c.setCookie = (v) => (cookie = v);
  return c;
}
const n = Date.now() % 1000000;
async function member(tag, refCode) {
  const c = client();
  const r = await c("POST", "/api/auth/register", { name: `Test ${tag}`, email: `${tag}${n}@sec.dev`, password: "Sifre12345", ...(refCode ? { refCode } : {}) });
  if (r.status !== 200) throw new Error(`kayıt ${tag}: ${r.status} ${JSON.stringify(r.data)}`);
  return c;
}
const acct = async (c) => (await c("GET", "/api/me/account")).data;
const usdt = async (c) => +(await acct(c)).balances.USDT.total;
const mst = async (c) => +(await acct(c)).balances.MST.total;
const outside = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin"; // herhangi bir dış Solana adresi

(async () => {
  const admin = client();
  const al = await admin("POST", "/api/auth/login", { email: process.env.ADMIN_EMAIL || "admin@test.dev", password: process.env.ADMIN_PASSWORD || "Admin12345" });
  if (al.status !== 200) throw new Error("admin girişi olmadı");

  const A = await member("saldirgan");
  const B = await member("kurban");
  if (MODE === "sim") { await A("POST", "/api/wallet/faucet"); await B("POST", "/api/wallet/faucet"); }
  else await global.fund(A, B);
  const startA = await usdt(A);

  // 1) Aynı anda 30 çekim talebi, her biri bakiyenin tamamı kadar
  const amt = String(startA);
  const rs = await Promise.all(Array.from({ length: 30 }, () => A("POST", "/api/payouts", { asset: "USDT", amount: amt, address: outside })));
  const accepted = rs.filter((r) => r.status === 200);
  ok("Aynı anda 30 çekim talebi (her biri tüm bakiye)", accepted.length === 1, `${accepted.length} kabul, ${rs.length - accepted.length} red (${rs.find((r) => r.status !== 200)?.data?.error})`);

  // 2) Bekleyen çekim varken aynı parayla alım
  const buyWhilePending = await A("POST", "/api/trade/buy", { usdt: "10" });
  ok("Bekleyen çekimdeki parayla alım yapmak", buyWhilePending.status === 400, buyWhilePending.data?.error);

  // 3) Aynı talebi aynı anda 10 kez onaylamak (yönetici iki sekmede iki kez basarsa)
  const pid = accepted[0].data.id;
  const before = await usdt(A);
  const approvals = await Promise.all(Array.from({ length: 10 }, () => admin("POST", `/api/admin/payouts/${pid}`, { approve: true })));
  const sent = approvals.filter((r) => r.status === 200);
  const after = await usdt(A);
  ok("Aynı çekim talebini aynı anda 10 kez onaylamak", sent.length === 1 && Math.abs(before - after - startA) < 1e-6, `${sent.length} gönderim; üyeden çıkan ${(before - after).toFixed(6)} USDT (talep ${startA})`);

  // 4) Gönderilmiş talebi tekrar onaylamak / iptal etmek
  const again = await admin("POST", `/api/admin/payouts/${pid}`, { approve: true });
  ok("Gönderilmiş talebi yeniden onaylamak", again.status === 400, again.data?.error);
  const cancelSent = await A("DELETE", `/api/payouts/${pid}`);
  ok("Gönderilmiş talebi üyenin iptal etmesi", cancelSent.status >= 400, cancelSent.data?.error);

  // 5) Onay ile iptal aynı anda (yarış)
  const bUsdt = await usdt(B);
  const p2 = await B("POST", "/api/payouts", { asset: "USDT", amount: "100", address: outside });
  const [ap, cn] = await Promise.all([admin("POST", `/api/admin/payouts/${p2.data.id}`, { approve: true }), B("DELETE", `/api/payouts/${p2.data.id}`)]);
  const bAfter = await usdt(B);
  const list = (await B("GET", "/api/me/history")).data;
  const st = (list.payouts ?? list).find((x) => x.id === p2.data.id)?.status;
  const spent = bUsdt - bAfter;
  ok("Onay ve iptal aynı anda", (st === "sent" && Math.abs(spent - 100) < 1e-6) || (st === "rejected" && spent < 1e-6), `onay ${ap.status}, iptal ${cn.status}, son durum ${st}, üyeden çıkan ${spent.toFixed(2)}`);

  // 6) Başkasının çekim talebini iptal etmek / onaylamak (yetki)
  const p3 = await B("POST", "/api/payouts", { asset: "USDT", amount: "50", address: outside });
  const idor1 = await A("DELETE", `/api/payouts/${p3.data.id}`);
  ok("Başkasının çekim talebini iptal etmek", idor1.status === 404, idor1.data?.error);
  const idor2 = await A("POST", `/api/admin/payouts/${p3.data.id}`, { approve: true });
  ok("Üyenin yönetici onay adresini çağırması", idor2.status === 403, idor2.data?.error);
  await B("DELETE", `/api/payouts/${p3.data.id}`);

  // 7) Tuhaf tutarlar
  for (const v of ["-100", "0", "1e9", "0.0000001", "NaN", "Infinity", "100000000000000000000", " 5 ", "5,5", "0x10", "1.0000005"]) {
    const r = await B("POST", "/api/payouts", { asset: "USDT", amount: v, address: outside });
    const bad = r.status === 200 && !["1e9"].includes(v);
    if (r.status === 200) await B("DELETE", `/api/payouts/${r.data.id}`);
    ok(`Çekim tutarı "${v}"`, !bad && !(r.status === 200 && +v > bUsdt), `${r.status} ${r.data?.error ?? ""}`);
  }
  const weirdAsset = await B("POST", "/api/payouts", { asset: "SOL", amount: "1", address: outside });
  ok("Var olmayan varlık (SOL) çekmek", weirdAsset.status === 400, weirdAsset.data?.error);
  const weirdAddr = await B("POST", "/api/payouts", { asset: "USDT", amount: "10", address: "<script>alert(1)</script>" });
  ok("Geçersiz/zararlı adres", weirdAddr.status === 400, weirdAddr.data?.error);
  const typeConf = await B("POST", "/api/payouts", { asset: "USDT", amount: { $gt: 0 }, address: outside });
  ok("Tutar yerine nesne göndermek", typeConf.status === 400, typeConf.data?.error);

  // 8) Aynı anda 20 alım, toplamı bakiyeyi aşan
  const bal = await usdt(B);
  const each = (bal / 5).toFixed(2);
  const buys = await Promise.all(Array.from({ length: 20 }, () => B("POST", "/api/trade/buy", { usdt: each })));
  const nb = buys.filter((r) => r.status === 200).length;
  const bLeft = await usdt(B);
  ok("Aynı anda 20 alım (toplam bakiyenin 4 katı)", nb <= 5 && bLeft >= -1e-6, `${nb} alım geçti, kalan ${bLeft.toFixed(2)} USDT`);

  // 9) Aynı anda 20 satış, toplamı MST bakiyesini aşan
  const m = await mst(B);
  const sells = await Promise.all(Array.from({ length: 20 }, () => B("POST", "/api/trade/sell", { mst: (m / 4).toFixed(2) })));
  const ns = sells.filter((r) => r.status === 200).length;
  ok("Aynı anda 20 satış (toplam MST'nin 5 katı)", ns <= 4 && (await mst(B)) >= -1e-6, `${ns} satış geçti`);

  // 10) Stake: aynı anda ödül çekme, başkasının stake'i
  await B("POST", "/api/trade/buy", { usdt: "50" });
  const mm = await mst(B);
  const sk = await B("POST", "/api/staking", { planIndex: 0, amount: String(Math.floor(mm)) });
  ok("Stake açma", sk.status === 200, sk.data?.error);
  const pos = (await acct(B)).staking.positions[0];
  if (MODE === "sim") await new Promise((r) => setTimeout(r, 4000));
  else await new Promise((r) => setTimeout(r, 8000));
  const pend = +(await acct(B)).staking.positions[0].pendingReward;
  const m0 = await mst(B);
  const claims = await Promise.all(Array.from({ length: 15 }, () => B("POST", `/api/staking/${pos.address}/claim`, { mode: "token" })));
  const got = (await mst(B)) - m0;
  ok("Aynı anda 15 kez ödül çekme", got <= pend * 1.05 + 0.01, `birikmiş ~${pend.toFixed(6)}, cüzdana gelen ${got.toFixed(6)} (${claims.filter((r) => r.status === 200).length} istek başarılı)`);
  const idor3 = await A("POST", `/api/staking/${pos.address}/claim`, { mode: "token" });
  ok("Başkasının stake ödülünü çekmek", idor3.status === 404, idor3.data?.error);
  const idor4 = await A("POST", `/api/staking/${pos.address}/unstake`);
  ok("Başkasının stake'ini bozdurmak", idor4.status === 404, idor4.data?.error);
  const uns = await Promise.all(Array.from({ length: 8 }, () => B("POST", `/api/staking/${pos.address}/unstake`)));
  ok("Aynı stake'i aynı anda 8 kez bozdurmak", uns.filter((r) => r.status === 200).length === 1, `${uns.filter((r) => r.status === 200).length} başarılı`);

  // 11) Oturum ve istek sahteciliği
  const anon = client();
  const r1 = await anon("POST", "/api/payouts", { asset: "USDT", amount: "10", address: outside });
  ok("Giriş yapmadan çekim talebi", r1.status === 401, r1.data?.error);
  const csrf = await B("POST", "/api/payouts", { asset: "USDT", amount: "10", address: outside }, { noXhr: true });
  ok("Başka siteden istek (CSRF, başlık yok)", csrf.status === 403, csrf.data?.error);
  const forged = client(); forged.setCookie("sid=" + "a".repeat(64));
  const r2 = await forged("GET", "/api/me/account");
  ok("Uydurma oturum çerezi", r2.status === 401, r2.data?.error);
  const adminAsUser = await B("GET", "/api/admin/users");
  ok("Üyenin yönetici verisini okuması", adminAsUser.status === 403, adminAsUser.data?.error);
  const roleEsc = client();
  const re = await roleEsc("POST", "/api/auth/register", { name: "Rol Deneme", email: `rol${n}@sec.dev`, password: "Sifre12345", role: "admin" });
  const reAdm = await roleEsc("GET", "/api/admin/overview");
  ok("Kayıtta role=admin göndermek", re.status === 200 && reAdm.status === 403, `kayıt ${re.status}, yönetim ${reAdm.status}`);
  const sqli = await anon("POST", "/api/auth/login", { email: "admin@test.dev' OR '1'='1", password: "x' OR '1'='1" });
  ok("Girişte SQL enjeksiyonu", sqli.status === 401 || sqli.status === 400, `${sqli.status} ${sqli.data?.error}`);
  // çıkıştan sonra eski çerez
  const C2 = await member("cikis"); const old = C2.cookie();
  await C2("POST", "/api/auth/logout");
  const reuse = client(); reuse.setCookie(old);
  ok("Çıkış yaptıktan sonra eski çerezi kullanmak", (await reuse("GET", "/api/me/account")).status === 401);

  // 12) Kaba kuvvet şifre denemesi
  const brute = client();
  let blocked = 0;
  for (let i = 0; i < 14; i++) { const r = await brute("POST", "/api/auth/login", { email: `saldirgan${n}@sec.dev`, password: "Yanlis" + i }); if (r.status === 429) blocked++; }
  ok("Kaba kuvvet şifre denemesi (14 yanlış)", blocked > 0, `${blocked} deneme engellendi`);

  // 13) Referans kötüye kullanımı
  const code = (await A("GET", "/api/me/referrals")).data.code;
  const self = await A("POST", "/api/auth/register", { name: "Kendim", email: `saldirgan${n}b@sec.dev`, password: "Sifre12345", refCode: code });
  // Not: ikinci hesabı aynı kişi açarsa sistem bunu ayırt edemez (bilinen sınırlama), aşağıda ölçülür.
  results.push(`BİLGİ    Saldırganın kendi koduyla ikinci hesap açması: ${self.status === 200 ? "mümkün (e-posta başına bir hesap; kimlik doğrulama yok)" : "engellendi"}`);

  console.log(results.join("\n"));
  console.log(`\nToplam: ${pass} güvenli, ${fail} açık`);
})().catch((e) => { console.error("HATA", e); process.exit(1); });
