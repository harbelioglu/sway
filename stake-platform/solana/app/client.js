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

const U = 1_000_000n;
const BPS = 10_000n;
const DAY = 86_400n;

/** "12,5" ya da "12.5" -> 12500000n (6 ondalık). Geçersizse null. */
export function toUnits(text) {
  const s = String(text ?? "").trim().replace(",", ".");
  if (!/^\d+(\.\d{0,6})?$/.test(s)) return null;
  const [i, f = ""] = s.split(".");
  return BigInt(i) * U + BigInt((f + "000000").slice(0, 6));
}
export const fromUnits = (u) => Number(u) / 1e6;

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
export function tokensForReserve(r, s, v, net) {
  if (r <= 0n || s <= 0n) return 0n;
  const w = s + v;
  return isqrt(w * w + (net * area(s, v)) / r) - w;
}
/** Programdaki reserve_for_tokens: R' = R × S'(S'+2V) / (S(S+2V)), R' yukarı yuvarlanır */
export function reserveForTokens(r, s, v, tokens) {
  if (r <= 0n || s <= 0n || tokens >= s) return null;
  let newR = divUp(r * area(s - tokens, v), area(s, v));
  if (newR > r) newR = r;
  if (newR <= 0n) return null;
  return r - newR;
}
/** Anlık fiyat (USDT / MST): 2R(S+V) / (S(S+2V)) */
export function spotPrice(r, s, v) {
  if (s <= 0n) return 0;
  const [R, S, V] = [Number(r), Number(s), Number(v)];
  return (2 * R * (S + V)) / (S * (S + 2 * V));
}
export function quoteBuy(st, usdt) {
  const fee = (usdt * BigInt(st.feeBps)) / BPS;
  const tokens = tokensForReserve(st.reserve, st.supply, st.virtualSupply ?? 0n, usdt - fee);
  return { fee, tokens };
}
export function quoteSell(st, tokens) {
  const gross = reserveForTokens(st.reserve, st.supply, st.virtualSupply ?? 0n, tokens);
  if (gross === null) return null;
  const fee = (gross * BigInt(st.feeBps)) / BPS;
  return { fee, out: gross - fee };
}
/** Kurucu payı: kilit boyunca biriken ödül ve kilit açılınca basılacak toplam (programdaki formül) */
function founderInfo(f) {
  const amount = BigInt(f.amount.toString());
  const startTs = f.startTs.toNumber(), unlockTs = f.unlockTs.toNumber();
  const reward = (amount * BigInt(f.dailyBps) * BigInt(Math.max(0, unlockTs - startTs))) / (BPS * DAY);
  return { beneficiary: f.beneficiary.toBase58(), amount, dailyBps: f.dailyBps, startTs, unlockTs, released: f.released, reward, total: amount + reward };
}
export function pendingReward(p, nowSec) {
  const end = p.unlockTs > p.startTs ? (nowSec < p.unlockTs ? nowSec : p.unlockTs) : nowSec;
  if (end <= p.lastTs) return 0n;
  return (p.amount * BigInt(p.dailyBps) * BigInt(end - p.lastTs)) / (BPS * DAY);
}

const big = (bn) => BigInt(bn.toString());
// Cüzdan eklentileri kendi PublicKey sınıflarını kullanır; işlemlerde bu paketin sınıfına çevrilir.
const pk = (wallet) => new PublicKey(wallet.publicKey.toString());

/** Cüzdan eklentisini bulur (Phantom, Solflare ya da Solana standardını izleyen başka bir cüzdan). */
export function findWallet() {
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
      program.account.position.all([{ memcmp: { offset: 8, bytes: owner.toBase58() } }]),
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
    const res = await connection.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
    if (res.value.err) throw new Error(explain(res.value.err));
    return sig;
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
      return send(wallet, [await this.claimIx(wallet, pos, compound)]);
    },
    /** Ödülü bas ve aynı işlemde USDT'ye çevir. `tokens` işlem anında birikmiş ödülden azdır. */
    async claimToUsdt(wallet, pos, tokens, minUsdt) {
      return this.sell(wallet, tokens, minUsdt, [await this.claimIx(wallet, pos, false)]);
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
      return send(wallet, [ix]);
    },
  };
}
