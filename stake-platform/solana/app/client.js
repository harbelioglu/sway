// Tarayıcı istemcisi: sitenin "Zincir" ekranı MST programıyla bunun üzerinden konuşur.
// `npm run build:web` bu dosyayı ../public/chain.js olarak paketler; window.MstChain olarak açılır.
// Fiyat ve ödül hesapları programdaki tam sayı formülleriyle birebir aynıdır.
import { BN, BorshCoder, Program } from "@coral-xyz/anchor";
import { Connection, PublicKey, Transaction } from "@solana/web3.js";
import {
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import IDL from "../target/idl/mst_protocol.json";

import Curve from "../../src/chain/curve.js";

const { toUnits, tokensForReserve, reserveForTokens, spotPrice, quoteBuy, quoteSell, pendingReward } = Curve;
const { BPS, DAY } = Curve;
export { toUnits, tokensForReserve, reserveForTokens, spotPrice, quoteBuy, quoteSell, pendingReward };
export const fromUnits = (u) => Number(u) / 1e6;

/** Kurucu payı: kilit boyunca biriken ödül ve kilit açılınca basılacak toplam (programdaki formül) */
function founderInfo(f) {
  const amount = BigInt(f.amount.toString());
  const startTs = f.startTs.toNumber(), unlockTs = f.unlockTs.toNumber();
  const reward = (amount * BigInt(f.dailyBps) * BigInt(Math.max(0, unlockTs - startTs))) / (BPS * DAY);
  return { beneficiary: f.beneficiary.toBase58(), amount, dailyBps: f.dailyBps, startTs, unlockTs, released: f.released, reward, total: amount + reward };
}

const big = (bn) => BigInt(bn.toString());
// Cüzdan eklentileri kendi PublicKey sınıflarını kullanır; işlemlerde bu paketin sınıfına çevrilir.
const pk = (wallet) => new PublicKey(wallet.publicKey.toString());

/** Cüzdan eklentisini bulur (Phantom, Solflare ya da Solana standardını izleyen başka bir cüzdan). */
export function findWallet() {
  if (typeof window === "undefined") return null;
  const w = window.phantom?.solana ?? window.solflare ?? window.solana;
  return w && typeof w.connect === "function" ? w : null;
}

export function createClient({ rpcUrl, programId }) {
  const connection = new Connection(rpcUrl, "confirmed");
  const program = new Program({ ...IDL, address: programId }, { connection });
  const pid = program.programId;
  const pda = (...seeds) => PublicKey.findProgramAddressSync(seeds, pid)[0];
  const configPda = pda(Buffer.from("config"));
  const mint = pda(Buffer.from("mint"));
  const reserveVault = pda(Buffer.from("reserve"));
  const founderPda = pda(Buffer.from("founder"));
  const mstAta = (owner) => getAssociatedTokenAddressSync(mint, owner, false, TOKEN_2022_PROGRAM_ID);
  const positionPda = (owner, nonce) => pda(Buffer.from("position"), owner.toBuffer(), new BN(nonce.toString()).toArrayLike(Buffer, "le", 8));
  const referralPda = (owner) => pda(Buffer.from("referral"), owner.toBuffer());
  const referralAuthPda = pda(Buffer.from("referral_auth"));
  const errors = new Map((IDL.errors ?? []).map((e) => [e.code, e.msg]));
  let cfg = null;

  async function state() {
    const c = await program.account.config.fetch(configPda);
    cfg = c;
    const [vault, sup, f] = await Promise.all([
      connection.getTokenAccountBalance(reserveVault),
      connection.getTokenSupply(mint),
      program.account.founderStake.fetchNullable(founderPda),
    ]);
    const reserve = BigInt(vault.value.amount);
    const supply = BigInt(sup.value.amount);
    const virtualSupply = big(c.virtualSupply);
    return {
      programId: pid.toBase58(),
      mint: mint.toBase58(),
      reserveMint: c.reserveMint.toBase58(),
      reserveVault: reserveVault.toBase58(),
      feeRecipient: c.feeRecipient.toBase58(),
      reserve,
      supply,
      virtualSupply,
      price: spotPrice(reserve, supply, virtualSupply),
      feeBps: c.feeBps,
      paused: c.paused,
      seeded: c.liquiditySeeded,
      totalStaked: big(c.totalStaked),
      adminRenounced: c.admin.equals(PublicKey.default),
      founder: f && founderInfo(f),
      plans: c.plans.map((p, index) => ({
        index,
        lockDays: p.lockDays,
        dailyBps: p.dailyBps,
        penaltyBps: p.penaltyBps,
        minAmount: big(p.minAmount),
        active: p.active,
      })),
    };
  }

  const reserveAta = (owner) => getAssociatedTokenAddressSync(cfg.reserveMint, owner, false, TOKEN_PROGRAM_ID);
  // MST hesabı yoksa aynı işlemde açar (ör. hiç alım yapmamış, yalnızca referans stake'i olan üye)
  const mstAtaIx = (owner) => createAssociatedTokenAccountIdempotentInstruction(owner, mstAta(owner), owner, mint, TOKEN_2022_PROGRAM_ID);
  async function balanceOf(addr) {
    try {
      return BigInt((await connection.getTokenAccountBalance(addr)).value.amount);
    } catch {
      return 0n; // hesap henüz yok
    }
  }

  async function user(ownerStr) {
    if (!cfg) await state();
    const owner = new PublicKey(ownerStr);
    const [usdt, mst, sol, raw] = await Promise.all([
      balanceOf(reserveAta(owner)),
      balanceOf(mstAta(owner)),
      connection.getBalance(owner),
      program.account.position.all([{ dataSize: program.account.position.size }, { memcmp: { offset: 8, bytes: owner.toBase58() } }]),
    ]);
    const positions = raw
      .map(({ publicKey, account: a }) => ({
        address: publicKey.toBase58(),
        nonce: big(a.nonce),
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
    return { usdt, mst, sol: sol / 1e9, positions };
  }

  const tradeAccounts = (owner) => ({
    reserveMint: cfg.reserveMint,
    feeRecipient: cfg.feeRecipient,
    reserveTokenProgram: TOKEN_PROGRAM_ID,
  });

  async function send(wallet, ixs) {
    const owner = pk(wallet);
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
    const tx = new Transaction({ feePayer: owner, blockhash, lastValidBlockHeight }).add(...ixs);
    const signed = await wallet.signTransaction(tx);
    let sig;
    try {
      sig = await connection.sendRawTransaction(signed.serialize());
    } catch (e) {
      throw new Error(explain(e));
    }
    await confirm(sig, lastValidBlockHeight);
    return sig;
  }

  /** İşlemin onayını sorgulayarak bekler; süresi dolarsa ya da başarısızsa hata verir. */
  async function confirm(sig, lastValidBlockHeight) {
    for (let i = 0; ; i++) {
      const st = (await connection.getSignatureStatuses([sig])).value[0];
      if (st?.err) throw new Error(explain(st.err));
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return;
      if (i % 5 === 4 && (await connection.getBlockHeight("confirmed")) > lastValidBlockHeight) throw new Error("İşlem zaman aşımına uğradı, tekrar deneyin");
      await new Promise((r) => setTimeout(r, 700));
    }
  }

  function explain(e) {
    const text = typeof e === "string" ? e : JSON.stringify(e?.logs ?? e?.message ?? e);
    const custom = text.match(/custom program error: 0x([0-9a-f]+)/i) ?? text.match(/"Custom":(\d+)/);
    if (custom) {
      const code = custom[0].includes("0x") ? parseInt(custom[1], 16) : Number(custom[1]);
      if (errors.has(code)) return errors.get(code);
    }
    const anchorMsg = text.match(/Error Message: ([^."]+)/);
    if (anchorMsg) return anchorMsg[1];
    if (/insufficient funds|0x1\b/.test(text)) return "Bakiye yetersiz";
    if (/no record of a prior credit|AccountNotFound/.test(text)) return "Cüzdanda işlem ücreti için SOL yok";
    return e?.message ?? "İşlem başarısız oldu";
  }

  return {
    connection,
    program,
    mintAddress: mint,
    mstAta,
    reserveAta,
    reserveMint: () => cfg?.reserveMint,
    send,
    confirm,
    state,
    user,
    explain,
    async buy(wallet, usdt, minTokens) {
      const ix = await program.methods
        .buy(new BN(usdt.toString()), new BN(minTokens.toString()))
        .accountsPartial({ buyer: pk(wallet), buyerReserve: reserveAta(pk(wallet)), ...tradeAccounts() })
        .instruction();
      return send(wallet, [ix]);
    },
    /** Zincirde kayıtlı referans yetkilisi (yoksa null) */
    async referralAuthority() {
      const a = await program.account.referralAuthority.fetchNullable(referralAuthPda);
      return a ? a.authority.toBase58() : null;
    },
    /** Yalnızca yönetici: davet kayıtlarına ortak imza atacak anahtarı belirler */
    async setReferralAuthority(adminWallet, authorityStr) {
      const ix = await program.methods
        .setReferralAuthority(new PublicKey(authorityStr))
        .accountsPartial({ admin: pk(adminWallet), referralAuthority: referralAuthPda })
        .instruction();
      return send(adminWallet, [ix]);
    },
    /** Üyenin zincirdeki davet kaydı: { referrer, rewarded } ya da null */
    async referral(ownerStr) {
      const r = await program.account.referral.fetchNullable(referralPda(new PublicKey(ownerStr)));
      return r ? { referrer: r.referrer.toBase58(), rewarded: r.rewarded } : null;
    },
    /**
     * Referanslı alım: davet kaydı yoksa aynı işlemde açılır; davet edene basılan MST'nin %2'si
     * kilitli stake olarak eklenir. Dönen nonce davet edenin yeni stake kaydını gösterir.
     */
    async buyReferred(wallet, usdt, minTokens, referrerStr, register, authority) {
      const buyer = pk(wallet);
      const referrer = new PublicKey(referrerStr);
      const nonce = BigInt(Date.now()) * 1000n + BigInt(Math.floor(Math.random() * 1000));
      const ixs = [];
      if (register) {
        // Davet kaydına sitenin referans yetkilisi ortak imza atar
        if (!authority) throw new Error("Referans yetkilisi anahtarı yok");
        ixs.push(
          await program.methods
            .registerReferrer(referrer)
            .accountsPartial({ buyer, referral: referralPda(buyer), authority: authority.publicKey, referralAuthority: referralAuthPda })
            .instruction(),
        );
        const inner = wallet;
        wallet = { publicKey: inner.publicKey, async signTransaction(tx) { tx.partialSign(authority); return inner.signTransaction(tx); } };
      }
      ixs.push(
        await program.methods
          .buyReferred(new BN(usdt.toString()), new BN(minTokens.toString()), new BN(nonce.toString()))
          .accountsPartial({ buyer, buyerReserve: reserveAta(buyer), referral: referralPda(buyer), position: positionPda(referrer, nonce), ...tradeAccounts() })
          .instruction(),
      );
      return send(wallet, ixs);
    },
    async sell(wallet, tokens, minUsdt, preIxs = []) {
      const owner = pk(wallet);
      const ata = createAssociatedTokenAccountIdempotentInstruction(owner, reserveAta(owner), owner, cfg.reserveMint, TOKEN_PROGRAM_ID);
      const ix = await program.methods
        .sell(new BN(tokens.toString()), new BN(minUsdt.toString()))
        .accountsPartial({ seller: owner, sellerToken: mstAta(owner), sellerReserve: reserveAta(owner), ...tradeAccounts() })
        .instruction();
      return send(wallet, [...preIxs, ata, ix]);
    },
    async stake(wallet, planIndex, amount) {
      const nonce = BigInt(Date.now());
      const ix = await program.methods
        .stake(new BN(nonce.toString()), planIndex, new BN(amount.toString()))
        .accountsPartial({ owner: pk(wallet), ownerToken: mstAta(pk(wallet)), position: positionPda(pk(wallet), nonce) })
        .instruction();
      return send(wallet, [ix]);
    },
    async claimIx(wallet, pos, compound) {
      return program.methods
        .claim(compound)
        .accountsPartial({ owner: pk(wallet), ownerToken: mstAta(pk(wallet)), position: new PublicKey(pos.address) })
        .instruction();
    },
    async claim(wallet, pos, compound) {
      return send(wallet, [mstAtaIx(pk(wallet)), await this.claimIx(wallet, pos, compound)]);
    },
    /** Ödülü bas ve aynı işlemde USDT'ye çevir. `tokens` işlem anında birikmiş ödülden azdır. */
    async claimToUsdt(wallet, pos, tokens, minUsdt) {
      return this.sell(wallet, tokens, minUsdt, [mstAtaIx(pk(wallet)), await this.claimIx(wallet, pos, false)]);
    },
    /** Herhangi bir token hesabının bakiyesi (hesap yoksa 0) */
    tokenBalance: (addr) => balanceOf(new PublicKey(addr)),
    async releaseFounder(wallet) {
      const ix = await program.methods.releaseFounder().accountsPartial({ beneficiary: pk(wallet), founder: founderPda }).instruction();
      return send(wallet, [ix]);
    },
    async unstake(wallet, pos) {
      const ix = await program.methods
        .unstake()
        .accountsPartial({ owner: pk(wallet), ownerToken: mstAta(pk(wallet)), position: new PublicKey(pos.address) })
        .instruction();
      return send(wallet, [mstAtaIx(pk(wallet)), ix]);
    },
  };
}
