const test = require("node:test");
const assert = require("node:assert/strict");
const { Keypair, Transaction } = require("@solana/web3.js");
const { startApp, registered, adminClient } = require("./helpers");
const deposits = require("../src/solana-deposits");

const MINT = Keypair.generate().publicKey.toBase58();
const TREASURY = Keypair.generate().publicKey.toBase58();
const deposit = { mode: "solana", masterSeed: "ab".repeat(32), usdtMint: MINT, treasury: TREASURY, minUsdt: "1", pollSec: 15 };

/** Solana ağını taklit eder: adres bakiyeleri, gönderilen işlemler ve onay durumları. */
function fakeChain(ctx) {
  const balances = new Map(); // token hesabı adresi -> birim (bigint)
  const sent = [];
  const status = new Map(); // imza -> durum
  let height = 100;
  return {
    balances,
    sent,
    status,
    setHeight: (h) => (height = h),
    async tokenAmounts(addrs) {
      return addrs.map((a) => balances.get(a.toBase58()) ?? 0n);
    },
    latestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: height + 150 }),
    blockHeight: async () => height,
    async sendRaw(raw) {
      const t = Transaction.from(raw);
      assert.ok(t.verifySignatures(), "işlem imzaları geçerli olmalı");
      sent.push(t);
      return deposits.base58(t.signature);
    },
    statuses: async (sigs) => sigs.map((s) => status.get(s) ?? null),
    solBalance: async () => 1e9,
  };
}
const userAta = (ctx, id) => deposits.ataOf(ctx, deposits.userKey(ctx, id).publicKey).toBase58();
const lastSig = (chain) => deposits.base58(chain.sent.at(-1).signature);

test("otomatik yatırma: kullanıcıya özel adres, ana cüzdana aktarım, onaydan sonra bir kez bakiyeye yazılır", async (t) => {
  const app = await startApp({ demoMode: false, deposit });
  t.after(app.close);
  const { ctx } = app;
  const u = await registered(app.base, "auto@test.dev");
  const v = await registered(app.base, "auto2@test.dev");
  const w = (await u.get("/api/wallet")).data;
  const w2 = (await v.get("/api/wallet")).data;
  assert.ok(w.autoDeposit.address.length >= 32);
  assert.notEqual(w.autoDeposit.address, w2.autoDeposit.address, "her kullanıcının adresi farklı");
  const me = (await u.get("/api/auth/me")).data;
  const id = me.user?.id ?? me.id;

  const chain = fakeChain(ctx);
  chain.balances.set(userAta(ctx, id), 250_500_000n); // 250,5 USDT geldi
  let r = await deposits.tick(ctx, chain);
  assert.equal(r.sent, 1);
  // Aktarım: kullanıcı adresinden ana cüzdana, tutarın tamamı
  const ix = chain.sent[0].instructions.at(-1);
  assert.equal(ix.keys[0].pubkey.toBase58(), userAta(ctx, id));
  assert.equal(ix.keys[2].pubkey.toBase58(), deposits.ataOf(ctx, new (require("@solana/web3.js").PublicKey)(TREASURY)).toBase58());
  assert.equal(chain.sent[0].feePayer.toBase58(), deposits.feePayerKey(ctx).publicKey.toBase58());
  // Onay gelmeden bakiye değişmez ve aynı adres yeniden aktarılmaz
  assert.equal((await u.get("/api/me/balances")).data.USDT.available, "0");
  r = await deposits.tick(ctx, chain);
  assert.equal(r.sent, 0);
  // Onaylanınca bir kez yazılır
  chain.status.set(lastSig(chain), { confirmationStatus: "confirmed", err: null });
  chain.balances.set(userAta(ctx, id), 0n);
  await deposits.tick(ctx, chain);
  await deposits.tick(ctx, chain);
  assert.equal((await u.get("/api/me/balances")).data.USDT.available, "250.5");
  const hist = (await u.get("/api/wallet")).data.deposits;
  assert.equal(hist.length, 1);
  assert.equal(hist[0].status, "approved");
  // Yönetim: defter tutarlı, para özetinde giriş görünür
  const admin = await adminClient(app.base);
  const ov = (await admin.get("/api/admin/overview")).data;
  assert.equal(ov.money.depositsApproved.USDT, "250.5");
  assert.ok(ov.audit.USDT.ok, JSON.stringify(ov.audit.USDT));
});

test("otomatik yatırma: başarısız ya da süresi dolan aktarım bakiyeye yazılmaz, para yeniden aktarılır; en az tutarın altı beklenir", async (t) => {
  const app = await startApp({ demoMode: false, deposit });
  t.after(app.close);
  const { ctx } = app;
  const u = await registered(app.base, "retry@test.dev");
  const me = (await u.get("/api/auth/me")).data;
  const id = me.user?.id ?? me.id;
  const chain = fakeChain(ctx);

  chain.balances.set(userAta(ctx, id), 500_000n); // 0,5 USDT: en az 1 USDT'nin altında
  assert.equal((await deposits.tick(ctx, chain)).sent, 0);

  chain.balances.set(userAta(ctx, id), 40_000_000n);
  await deposits.tick(ctx, chain);
  chain.status.set(lastSig(chain), { confirmationStatus: "confirmed", err: { InstructionError: [1, "Custom"] } });
  await deposits.tick(ctx, chain); // hata: düşer ve aynı turda yeniden gönderilir
  assert.equal(chain.sent.length, 2);
  chain.setHeight(10_000); // ikinci işlemin süresi doldu, ağda hiç görünmedi
  await deposits.tick(ctx, chain); // düşer, yeniden gönderilir
  assert.equal(chain.sent.length, 3);
  assert.equal((await u.get("/api/me/balances")).data.USDT.available, "0");
  chain.status.set(lastSig(chain), { confirmationStatus: "finalized", err: null });
  chain.balances.set(userAta(ctx, id), 0n);
  await deposits.tick(ctx, chain);
  assert.equal((await u.get("/api/me/balances")).data.USDT.available, "40");
  const rows = ctx.db.prepare("SELECT status, COUNT(*) AS n FROM sweeps GROUP BY status ORDER BY status").all();
  assert.deepEqual(rows.map((r) => [r.status, r.n]), [["confirmed", 1], ["failed", 2]]);
});

test("otomatik yatırma açıkken çekim adresi Solana biçiminde olmalı", async (t) => {
  const app = await startApp({ demoMode: true, deposit });
  t.after(app.close);
  const u = await registered(app.base, "sol-wd@test.dev");
  await u.post("/api/wallet/faucet");
  assert.equal((await u.post("/api/wallet/withdrawals", { asset: "USDT", amount: "10", address: "0x" + "b".repeat(40) })).status, 400);
  assert.equal((await u.post("/api/wallet/withdrawals", { asset: "USDT", amount: "10", address: TREASURY })).status, 200);
});
