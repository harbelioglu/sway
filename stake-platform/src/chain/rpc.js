// Gerçek Solana bağlantısı: site, üyelerin adresleri adına MST programıyla konuşur.
// Taklitle (sim.js) aynı arayüzü sunar. Üyenin adresi işlemin hem imzalayanı hem ücret ödeyenidir;
// hesap açma kirası ve işlem ücreti için adreste SOL azalınca ücret cüzdanından otomatik eklenir.
const web3 = require("@solana/web3.js");
const spl = require("@solana/spl-token");
const M = require("./mst-client.cjs");

const { PublicKey, SystemProgram, Transaction, LAMPORTS_PER_SOL } = web3;
const DECIMALS = 6;
// Bir adreste en az bu kadar SOL bulunsun (MST hesabı ve stake kaydı kirası + ücretler)
const MIN_SOL = 0.006 * LAMPORTS_PER_SOL;
const TOPUP_SOL = 0.012 * LAMPORTS_PER_SOL;

function createRpcChain({ rpcUrl, programId, market, feePayer, referralAuthority }) {
  // Token kurulmadan önce market yoktur; kurulum sihirbazı tamamlanınca setMarket ile bağlanır.
  let current = market ? M.createClient({ rpcUrl, programId, market }) : null;
  const client = new Proxy({}, {
    get(_, k) {
      if (!current) throw new Error("Token henüz kurulmadı");
      return current[k];
    },
  });
  const connection = new web3.Connection(rpcUrl, "confirmed");
  let stateCache = null;

  const walletOf = (signer) => ({
    publicKey: signer.keypair.publicKey,
    async signTransaction(tx) {
      tx.partialSign(signer.keypair);
      return tx;
    },
  });
  const feeWallet = { publicKey: feePayer.publicKey, async signTransaction(tx) { tx.partialSign(feePayer); return tx; } };

  async function state() {
    const s = await client.state();
    stateCache = s;
    return { kind: "solana", ...s, plans: s.plans.map((p) => ({ ...p })) };
  }
  const ensureState = async () => stateCache ?? state();

  /** Adreste SOL azsa ücret cüzdanından ekler (hesap kirası ve işlem ücreti için). */
  async function topUp(owner) {
    const lamports = await connection.getBalance(owner, "confirmed");
    if (lamports >= MIN_SOL) return;
    const ix = SystemProgram.transfer({ fromPubkey: feePayer.publicKey, toPubkey: owner, lamports: TOPUP_SOL - lamports });
    try {
      await client.send(feeWallet, [ix]);
    } catch (e) {
      throw new Error(`Ücret cüzdanında yeterli SOL yok (${e.message})`);
    }
  }
  const withTopUp = async (signer, fn) => {
    await topUp(signer.keypair.publicKey);
    return fn(walletOf(signer));
  };
  const findPos = async (signer, address) => {
    const { positions } = await client.user(signer.address);
    const p = positions.find((x) => x.address === address);
    if (!p) throw new Error("Stake bulunamadı");
    return p;
  };

  async function tokenAmounts(addrs) {
    const out = [];
    for (let i = 0; i < addrs.length; i += 100) {
      const infos = await connection.getMultipleAccountsInfo(addrs.slice(i, i + 100), "confirmed");
      // SPL ve Token-2022 hesaplarında miktar 64. bayttan başlar (u64, little-endian)
      for (const inf of infos) out.push(inf && inf.data.length >= 72 ? inf.data.readBigUInt64LE(64) : 0n);
    }
    return out;
  }

  return {
    kind: "solana",
    get market() {
      return current?.market ?? null;
    },
    setMarket(m) {
      current = M.createClient({ rpcUrl, programId, market: m });
      stateCache = null;
    },
    /** Yeni bir token için başlatma işlemlerini hazırlar (yönetici cüzdanı imzalayacak) */
    async buildLaunch(market, params) {
      const c = M.createClient({ rpcUrl, programId, market });
      const r = await c.buildLaunch(params);
      return { ...r, txs: r.txs.map((t) => M.txToBase64(t)) };
    },
    /** Dış cüzdan için imzalanacak geliştirici payı işlemi (kind: "release" | "claim") */
    async buildFounder(kind, beneficiary) {
      return M.txToBase64(await client.buildFounder(kind, beneficiary));
    },
    /** Geliştirici cüzdanı sitedeki bir adresse sunucu imzalar */
    async founderAction(kind, signer) {
      const sig = await withTopUp(signer, (w) => (kind === "claim" ? client.claimFounder(w) : client.releaseFounder(w)));
      stateCache = null;
      return sig;
    },
    async sendRelease(signed) {
      const tx = M.txFromBase64(signed);
      if (!tx.instructions.length || tx.instructions.some((ix) => ix.programId.toBase58() !== programId)) throw new Error("Geçersiz işlem");
      const sigs = await client.sendSigned([signed]);
      stateCache = null;
      return sigs[0];
    },
    async sendLaunch(market, signed) {
      return M.createClient({ rpcUrl, programId, market }).sendSigned(signed);
    },
    /** Zincirdeki tokenin yöneticisi (yoksa null) */
    async launchedAdmin(market) {
      const c = M.createClient({ rpcUrl, programId, market });
      const cfg = await c.program.account.config.fetchNullable(c.configAddress);
      return cfg ? { admin: cfg.admin.toBase58(), seeded: cfg.liquiditySeeded } : null;
    },
    newMarket: () => M.newMarket(),
    async walletBalances(owner, reserveMint) {
      const o = new PublicKey(owner);
      const ata = spl.getAssociatedTokenAddressSync(new PublicKey(reserveMint), o, false, spl.TOKEN_PROGRAM_ID);
      const [sol, usdt] = await Promise.all([
        connection.getBalance(o, "confirmed"),
        connection.getTokenAccountBalance(ata).then((r) => BigInt(r.value.amount)).catch(() => 0n),
      ]);
      return { sol: sol / LAMPORTS_PER_SOL, usdt };
    },
    now: () => Math.floor(Date.now() / 1000),
    connection,
    state,
    feePayer: feePayer.publicKey.toBase58(),
    referralAuthority: referralAuthority?.publicKey.toBase58() ?? null,
    /** Zincirdeki referans yetkilisi bu sunucunun anahtarı mı? (değilse davet kaydı açılamaz) */
    async referralReady() {
      if (!referralAuthority) return false;
      return (await client.referralAuthority().catch(() => null)) === referralAuthority.publicKey.toBase58();
    },
    async feePayerSol() {
      return (await connection.getBalance(feePayer.publicKey, "confirmed")) / LAMPORTS_PER_SOL;
    },
    /** Birden çok adresin USDT, MST, SOL bakiyeleri ve stake'leri (tek seferde) */
    async accounts(owners) {
      const st = await ensureState();
      const keys = owners.map((o) => new PublicKey(o));
      const usdtAtas = keys.map((k) => client.reserveAta(k));
      const mstAtas = keys.map((k) => client.mstAta(k));
      const [usdt, mst, sols, positions] = await Promise.all([
        tokenAmounts(usdtAtas),
        tokenAmounts(mstAtas),
        (async () => {
          const r = [];
          for (let i = 0; i < keys.length; i += 100) r.push(...(await connection.getMultipleAccountsInfo(keys.slice(i, i + 100), "confirmed")));
          return r.map((a) => (a?.lamports ?? 0) / LAMPORTS_PER_SOL);
        })(),
        this.allPositions(),
      ]);
      void st;
      const out = new Map();
      owners.forEach((o, i) => out.set(o, { usdt: usdt[i], mst: mst[i], sol: sols[i], positions: [] }));
      for (const p of positions) out.get(p.owner)?.positions.push(p);
      return out;
    },
    async allPositions() {
      const all = await client.program.account.position.all(client.positionFilters());
      const big = (bn) => BigInt(bn.toString());
      return all
        .map(({ publicKey, account: a }) => ({
          address: publicKey.toBase58(),
          owner: a.owner.toBase58(),
          planIndex: a.planIndex,
          amount: big(a.amount),
          dailyBps: a.dailyBps,
          penaltyBps: a.penaltyBps,
          startTs: a.startTs.toNumber(),
          unlockTs: a.unlockTs.toNumber(),
          lastTs: a.lastTs.toNumber(),
          claimed: big(a.claimed),
          locked: !!a.locked,
        }))
        .sort((x, y) => x.startTs - y.startTs);
    },
    async feeIncome() {
      const st = await ensureState();
      return client.tokenBalance(st.feeRecipient);
    },
    buy: (signer, usdt, minTokens) => withTopUp(signer, (w) => client.buy(w, usdt, minTokens)),
    referral: (owner) => client.referral(owner),
    buyReferred: (signer, usdt, minTokens, referrer, register) =>
      withTopUp(signer, (w) => client.buyReferred(w, usdt, minTokens, referrer, register, referralAuthority)),
    sell: (signer, tokens, minUsdt) => withTopUp(signer, (w) => client.sell(w, tokens, minUsdt)),
    stake: (signer, planIndex, amount) => withTopUp(signer, (w) => client.stake(w, planIndex, amount)),
    claim: async (signer, address, compound) => withTopUp(signer, async (w) => client.claim(w, await findPos(signer, address), compound)),
    claimToUsdt: async (signer, address, tokens, minUsdt) => withTopUp(signer, async (w) => client.claimToUsdt(w, await findPos(signer, address), tokens, minUsdt)),
    unstake: async (signer, address) => withTopUp(signer, async (w) => client.unstake(w, await findPos(signer, address))),
    /** Üyenin adresinden dış bir adrese USDT ya da MST gönderir (alıcının token hesabı yoksa açılır). */
    async transfer(signer, asset, to, amount) {
      const st = await ensureState();
      const dest = new PublicKey(to);
      const owner = signer.keypair.publicKey;
      const [mint, programIdTok] = asset === "USDT" ? [new PublicKey(st.reserveMint), spl.TOKEN_PROGRAM_ID] : [new PublicKey(st.mint), spl.TOKEN_2022_PROGRAM_ID];
      const from = spl.getAssociatedTokenAddressSync(mint, owner, false, programIdTok);
      const toAta = spl.getAssociatedTokenAddressSync(mint, dest, true, programIdTok);
      return withTopUp(signer, (w) =>
        client.send(w, [
          spl.createAssociatedTokenAccountIdempotentInstruction(owner, toAta, dest, mint, programIdTok),
          spl.createTransferCheckedInstruction(from, mint, toAta, owner, amount, DECIMALS, [], programIdTok),
        ]),
      );
    },
  };
}

module.exports = { createRpcChain, Transaction };
