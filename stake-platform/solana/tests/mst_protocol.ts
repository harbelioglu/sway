import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import { BankrunProvider, startAnchor } from "anchor-bankrun";
import { Clock, ProgramTestContext } from "solana-bankrun";
import {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import {
  ACCOUNT_SIZE,
  AccountLayout,
  MINT_SIZE,
  MintLayout,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
  unpackMint,
} from "@solana/spl-token";
import { expect } from "chai";
import { MstProtocol } from "../target/types/mst_protocol";
import IDL from "../target/idl/mst_protocol.json";

const DAY = 86_400;
const U = 1_000_000; // 6 ondalık
const units = (x: number) => new BN(Math.round(x * U));
const num = (b: bigint | BN | number) => Number(b.toString()) / U;

describe("MST protokolü", () => {
  let context: ProgramTestContext;
  let provider: BankrunProvider;
  let program: Program<MstProtocol>;
  const admin = Keypair.generate();
  const user = Keypair.generate();
  const other = Keypair.generate();
  const usdtMint = Keypair.generate().publicKey;

  // Her token kendi `market` anahtarıyla ayrı bir config hesabına sahiptir; diğer hesaplar config'e bağlıdır.
  const market = Keypair.generate().publicKey;
  const find = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, program.programId)[0];
  const pda = (seed: string) => find(Buffer.from(seed), config.toBuffer());
  let config: PublicKey, mint: PublicKey, reserveVault: PublicKey, stakeVault: PublicKey;
  const usdtAta = (owner: PublicKey) => getAssociatedTokenAddressSync(usdtMint, owner, false, TOKEN_PROGRAM_ID);
  const mstAta = (owner: PublicKey) => getAssociatedTokenAddressSync(mint, owner, false, TOKEN_2022_PROGRAM_ID);
  const positionPda = (owner: PublicKey, nonce: number) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("position"), config.toBuffer(), owner.toBuffer(), new BN(nonce).toArrayLike(Buffer, "le", 8)],
      program.programId
    )[0];

  async function tokenBalance(addr: PublicKey): Promise<number> {
    const acc = await context.banksClient.getAccount(addr);
    if (!acc) return 0;
    return num(AccountLayout.decode(Buffer.from(acc.data).subarray(0, ACCOUNT_SIZE)).amount);
  }
  async function supply(): Promise<number> {
    const acc = await context.banksClient.getAccount(mint);
    return num(unpackMint(mint, { ...acc, data: Buffer.from(acc.data) } as any, TOKEN_2022_PROGRAM_ID).supply);
  }
  const V = 4_900_000; // sanal arz
  async function price(): Promise<number> {
    const [r, s] = [await tokenBalance(reserveVault), await supply()];
    return (2 * r * (s + V)) / (s * (s + 2 * V));
  }
  async function now(): Promise<number> {
    return Number((await context.banksClient.getClock()).unixTimestamp);
  }
  async function warp(seconds: number) {
    const c = await context.banksClient.getClock();
    context.setClock(new Clock(c.slot + 1n, c.epochStartTimestamp, c.epoch, c.leaderScheduleEpoch, c.unixTimestamp + BigInt(seconds)));
  }
  async function expectError(p: Promise<unknown>, code: string) {
    try {
      await p;
    } catch (e) {
      expect(String(e)).to.contain(code);
      return;
    }
    throw new Error(`"${code}" hatası bekleniyordu`);
  }

  // Test için USDT yerine geçen klasik SPL token ve hesapları doğrudan yazılır.
  function setUsdtAccount(owner: PublicKey, amount: number) {
    const data = Buffer.alloc(ACCOUNT_SIZE);
    AccountLayout.encode(
      {
        mint: usdtMint,
        owner,
        amount: BigInt(Math.round(amount * U)),
        delegateOption: 0,
        delegate: PublicKey.default,
        state: 1,
        isNativeOption: 0,
        isNative: 0n,
        delegatedAmount: 0n,
        closeAuthorityOption: 0,
        closeAuthority: PublicKey.default,
      },
      data
    );
    context.setAccount(usdtAta(owner), { lamports: LAMPORTS_PER_SOL, data, owner: TOKEN_PROGRAM_ID, executable: false });
  }

  const plans = [
    { lockDays: 90, dailyBps: 100, penaltyBps: 4500, minAmount: units(100), active: true },
    { lockDays: 0, dailyBps: 0, penaltyBps: 0, minAmount: new BN(0), active: false },
    { lockDays: 0, dailyBps: 0, penaltyBps: 0, minAmount: new BN(0), active: false },
    { lockDays: 0, dailyBps: 0, penaltyBps: 0, minAmount: new BN(0), active: false },
  ];

  before(async () => {
    context = await startAnchor(".", [], []);
    provider = new BankrunProvider(context, new anchor.Wallet(admin));
    program = new Program<MstProtocol>(IDL as MstProtocol, provider);
    for (const k of [admin, user, other])
      context.setAccount(k.publicKey, { lamports: 100 * LAMPORTS_PER_SOL, data: Buffer.alloc(0), owner: SystemProgram.programId, executable: false });

    const mintData = Buffer.alloc(MINT_SIZE);
    MintLayout.encode(
      { mintAuthorityOption: 0, mintAuthority: PublicKey.default, supply: 0n, decimals: 6, isInitialized: true, freezeAuthorityOption: 0, freezeAuthority: PublicKey.default },
      mintData
    );
    context.setAccount(usdtMint, { lamports: LAMPORTS_PER_SOL, data: mintData, owner: TOKEN_PROGRAM_ID, executable: false });
    setUsdtAccount(admin.publicKey, 100_000);
    setUsdtAccount(user.publicKey, 10_000);
    setUsdtAccount(other.publicKey, 10_000);

    config = find(Buffer.from("config"), market.toBuffer());
    mint = pda("mint");
    reserveVault = pda("reserve");
    stakeVault = pda("stake_vault");
  });

  it("token'ı oluşturur: basma yetkisi programda, ad ve sembol token içinde", async () => {
    await program.methods
      .initialize({ market, name: "My Stake Token", symbol: "MST", uri: "https://example.com/mst.json", feeBps: 100, plans })
      .accountsPartial({ config,
        payer: admin.publicKey,
        reserveMint: usdtMint,
        feeRecipient: usdtAta(admin.publicKey),
        reserveTokenProgram: TOKEN_PROGRAM_ID,
      })
      .rpc();
    const acc = await context.banksClient.getAccount(mint);
    const m = unpackMint(mint, { ...acc, data: Buffer.from(acc.data) } as any, TOKEN_2022_PROGRAM_ID);
    expect(m.mintAuthority.toBase58()).to.equal(config.toBase58());
    expect(m.freezeAuthority).to.equal(null);
    expect(Buffer.from(acc.data).toString("latin1")).to.contain("My Stake Token").and.contain("MST");
    expect((await program.account.config.fetch(config)).admin.toBase58()).to.equal(admin.publicKey.toBase58());
  });

  const createFounder = (signer: Keypair, lockDays: number, amount = 1_000_000) =>
    program.methods
      .createFounderStake(other.publicKey, units(amount), lockDays, 100)
      .accountsPartial({ config, admin: signer.publicKey })
      .signers([signer])
      .rpc();

  it("aynı programda ikinci token: kendi config, basım ve kasa hesaplarıyla ayrı kurulur", async () => {
    const market2 = Keypair.generate().publicKey;
    const config2 = find(Buffer.from("config"), market2.toBuffer());
    await program.methods
      .initialize({ market: market2, name: "Second Token", symbol: "TWO", uri: "https://example.com/two.json", feeBps: 50, plans })
      .accountsPartial({ config: config2, payer: user.publicKey, reserveMint: usdtMint, feeRecipient: usdtAta(user.publicKey), reserveTokenProgram: TOKEN_PROGRAM_ID })
      .signers([user])
      .rpc();
    const c2 = await program.account.config.fetch(config2);
    expect(c2.admin.toBase58()).to.equal(user.publicKey.toBase58());
    expect(c2.market.toBase58()).to.equal(market2.toBase58());
    expect(c2.mint.toBase58()).to.not.equal(mint.toBase58());
    expect(c2.reserveVault.toBase58()).to.not.equal(reserveVault.toBase58());
    // ikinci tokenin yöneticisi birinci tokeni yönetemez
    await expectError(program.methods.setPaused(true).accountsPartial({ config, admin: user.publicKey }).signers([user]).rpc(), "Unauthorized");
    // varsayılan anahtar kabul edilmez
    await expectError(
      program.methods
        .initialize({ market: PublicKey.default, name: "X", symbol: "X", uri: "", feeBps: 50, plans })
        .accountsPartial({ config: find(Buffer.from("config"), PublicKey.default.toBuffer()), payer: user.publicKey, reserveMint: usdtMint, feeRecipient: usdtAta(user.publicKey), reserveTokenProgram: TOKEN_PROGRAM_ID })
        .signers([user])
        .rpc(),
      "InvalidMarket"
    );
  });

  it("kurucu payı: yalnızca yönetici, en az 90 gün kilitle, bir kez açar; şimdi token basılmaz", async () => {
    await expectError(createFounder(user, 365), "Unauthorized");
    await expectError(createFounder(admin, 60), "InvalidFounderStake");
    await createFounder(admin, 365);
    const f = await program.account.founderStake.fetch(pda("founder"));
    expect(f.beneficiary.toBase58()).to.equal(other.publicKey.toBase58());
    expect(Number(f.amount) / 1e6).to.equal(1_000_000);
    expect(Number(f.unlockTs) - Number(f.startTs)).to.equal(365 * DAY);
    expect(await supply()).to.equal(0); // kilit bitene kadar arz değişmez
    let failed = false;
    try {
      await createFounder(admin, 365);
    } catch {
      failed = true;
    }
    expect(failed, "ikinci kurucu payı açılamamalı").to.equal(true);
  });

  it("ilk likidite: 9.900 USDT, 100.000 MST ve 4,9 milyon sanal arzla fiyat 0,1; ikinci kez eklenemez", async () => {
    await expectError(
      program.methods
        .seedLiquidity(units(9_900), units(100_000), new BN("18446744073709551615"))
        .accountsPartial({ config, admin: admin.publicKey, reserveMint: usdtMint, adminReserve: usdtAta(admin.publicKey), reserveTokenProgram: TOKEN_PROGRAM_ID })
        .rpc(),
      "InvalidCurve"
    );
    await program.methods
      .seedLiquidity(units(9_900), units(100_000), units(V))
      .accountsPartial({ config, admin: admin.publicKey, reserveMint: usdtMint, adminReserve: usdtAta(admin.publicKey), reserveTokenProgram: TOKEN_PROGRAM_ID })
      .rpc();
    expect(await price()).to.be.closeTo(0.1, 1e-9);
    await expectError(
      program.methods
        .seedLiquidity(units(1), units(1), units(0))
        .accountsPartial({ config, admin: admin.publicKey, reserveMint: usdtMint, adminReserve: usdtAta(admin.publicKey), reserveTokenProgram: TOKEN_PROGRAM_ID })
        .rpc(),
      "AlreadySeeded"
    );
  });

  const buy = (who: Keypair, usdt: number, minOut = 0) =>
    program.methods
      .buy(units(usdt), units(minOut))
      .accountsPartial({ config,
        buyer: who.publicKey,
        reserveMint: usdtMint,
        feeRecipient: usdtAta(admin.publicKey),
        buyerReserve: usdtAta(who.publicKey),
        reserveTokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([who])
      .rpc();
  const sell = (who: Keypair, tokens: number, minOut = 0) =>
    program.methods
      .sell(units(tokens), units(minOut))
      .accountsPartial({ config,
        seller: who.publicKey,
        reserveMint: usdtMint,
        feeRecipient: usdtAta(admin.publicKey),
        sellerToken: mstAta(who.publicKey),
        sellerReserve: usdtAta(who.publicKey),
        reserveTokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([who])
      .rpc();

  it("alım: USDT kasaya girer, MST basılır, fiyat yükselir, %1 ücret ayrılır", async () => {
    const feeBefore = await tokenBalance(usdtAta(admin.publicKey));
    const p0 = await price();
    await expectError(buy(user, 1_000, 10_000), "Slippage"); // 0,1'den ucuza alınamaz
    await buy(user, 1_000, 9_000);
    const got = await tokenBalance(mstAta(user.publicKey));
    expect(got).to.be.within(9_880, 9_900); // 990 USDT, 0,1'in çok az üstünde ortalama fiyat
    expect(await tokenBalance(reserveVault)).to.be.closeTo(10_890, 1e-6);
    expect((await tokenBalance(usdtAta(admin.publicKey))) - feeBefore).to.be.closeTo(10, 1e-6);
    expect(await price()).to.be.greaterThan(p0);
    expect(await price() / p0 - 1).to.be.within(0.0019, 0.0021); // 1.000 USDT: fiyat ~%0,2
  });

  it("satım: MST yakılır, USDT kasadan formüle göre ödenir, fiyat düşer", async () => {
    const usdtBefore = await tokenBalance(usdtAta(user.publicKey));
    const supplyBefore = await supply();
    const p0 = await price();
    const r0 = await tokenBalance(reserveVault);
    await sell(user, 1_000);
    const received = (await tokenBalance(usdtAta(user.publicKey))) - usdtBefore;
    // Beklenen: R × (1 − S'(S'+2V) / (S(S+2V))), %1 ücret düşülür
    const s2 = supplyBefore - 1_000;
    const expected = r0 * (1 - (s2 * (s2 + 2 * V)) / (supplyBefore * (supplyBefore + 2 * V))) * 0.99;
    expect(received).to.be.closeTo(expected, 0.01);
    expect(received).to.be.lessThan(1_000 * p0); // fiyat satış boyunca düşer
    expect(await supply()).to.be.closeTo(supplyBefore - 1_000, 1e-6);
    expect(await price()).to.be.lessThan(p0);
  });

  it("stake: günlük %1 ödül basılır; cüzdana çekilir veya stake'e eklenir", async () => {
    await program.methods
      .stake(new BN(1), 0, units(5_000))
      .accountsPartial({ config, owner: user.publicKey, ownerToken: mstAta(user.publicKey) })
      .signers([user])
      .rpc();
    await expectError(
      program.methods.stake(new BN(9), 0, units(50)).accountsPartial({ config, owner: user.publicKey, ownerToken: mstAta(user.publicKey) }).signers([user]).rpc(),
      "BelowMinimum"
    );
    expect(await tokenBalance(stakeVault)).to.be.closeTo(5_000, 1e-6);

    await warp(10 * DAY);
    const before = await tokenBalance(mstAta(user.publicKey));
    await program.methods.claim(false).accountsPartial({ config, owner: user.publicKey, ownerToken: mstAta(user.publicKey), position: positionPda(user.publicKey, 1) }).signers([user]).rpc();
    expect((await tokenBalance(mstAta(user.publicKey))) - before).to.be.closeTo(500, 0.01); // 5.000 × %1 × 10

    await warp(10 * DAY);
    await program.methods.claim(true).accountsPartial({ config, owner: user.publicKey, ownerToken: mstAta(user.publicKey), position: positionPda(user.publicKey, 1) }).signers([user]).rpc();
    const pos = await program.account.position.fetch(positionPda(user.publicKey, 1));
    expect(num(pos.amount)).to.be.closeTo(5_500, 0.01);
    expect(await tokenBalance(stakeVault)).to.be.closeTo(5_500, 0.01);
  });

  it("başkası sizin stake'inize dokunamaz", async () => {
    await expectError(
      program.methods
        .unstake()
        .accountsPartial({ config, owner: other.publicKey, ownerToken: mstAta(user.publicKey), position: positionPda(user.publicKey, 1) })
        .signers([other])
        .rpc(),
      "Error"
    );
  });

  it("vadeden önce çıkış: %45 cayma bedeli yakılır, biriken ödül iptal olur", async () => {
    await buy(other, 500);
    const bal = await tokenBalance(mstAta(other.publicKey));
    await program.methods.stake(new BN(7), 0, units(2_000)).accountsPartial({ config, owner: other.publicKey, ownerToken: mstAta(other.publicKey) }).signers([other]).rpc();
    await warp(5 * DAY);
    const supplyBefore = await supply();
    await program.methods.unstake().accountsPartial({ config, owner: other.publicKey, ownerToken: mstAta(other.publicKey), position: positionPda(other.publicKey, 7) }).signers([other]).rpc();
    expect(await tokenBalance(mstAta(other.publicKey))).to.be.closeTo(bal - 900, 1e-6); // 2.000'in %45'i
    expect(await supply()).to.be.closeTo(supplyBefore - 900, 1e-6);
    expect(await context.banksClient.getAccount(positionPda(other.publicKey, 7))).to.equal(null);
  });

  it("vade sonunda: ana para + vadeye kadar biriken ödül; vadeden sonra ödül işlemez", async () => {
    await warp(200 * DAY); // vade (90 gün) çoktan geçti
    const before = await tokenBalance(mstAta(user.publicKey));
    const pos = await program.account.position.fetch(positionPda(user.publicKey, 1));
    const daysLeft = (Number(pos.unlockTs) - Number(pos.lastTs)) / DAY;
    await program.methods.unstake().accountsPartial({ config, owner: user.publicKey, ownerToken: mstAta(user.publicKey), position: positionPda(user.publicKey, 1) }).signers([user]).rpc();
    const gained = (await tokenBalance(mstAta(user.publicKey))) - before;
    expect(gained).to.be.closeTo(5_500 + 5_500 * 0.01 * daysLeft, 0.01);
    expect(await tokenBalance(stakeVault)).to.be.closeTo(0, 1e-6);
  });

  it("referans: davet edilenin ilk alımında basılan MST'nin %2'si davet edene kilitli stake olur", async () => {
    const invited = Keypair.generate();
    context.setAccount(invited.publicKey, { lamports: 10 * LAMPORTS_PER_SOL, data: Buffer.alloc(0), owner: SystemProgram.programId, executable: false });
    setUsdtAccount(invited.publicKey, 2_000);
    const referral = find(Buffer.from("referral"), config.toBuffer(), invited.publicKey.toBuffer());
    const refAuth = Keypair.generate();
    const register = (ref: PublicKey, auth: Keypair = refAuth) =>
      program.methods.registerReferrer(ref).accountsPartial({ config, buyer: invited.publicKey, referral, authority: auth.publicKey }).signers([invited, auth]).rpc();
    // yetkili ayarlanmadan kayıt açılamaz; yalnızca yönetici ayarlayabilir
    await expectError(register(other.publicKey), "Error");
    await expectError(
      program.methods.setReferralAuthority(refAuth.publicKey).accountsPartial({ config, admin: user.publicKey }).signers([user]).rpc(),
      "Unauthorized"
    );
    await program.methods.setReferralAuthority(refAuth.publicKey).accountsPartial({ config, admin: admin.publicKey }).rpc();
    await expectError(register(other.publicKey, Keypair.generate()), "Unauthorized"); // başka anahtarla olmaz
    await expectError(register(invited.publicKey), "SelfReferral");
    await register(other.publicKey);
    await expectError(register(user.publicKey), "Error"); // ikinci kez kaydedilemez

    const buyReferred = (usdt: number, nonce: number) =>
      program.methods
        .buyReferred(units(usdt), new BN(0), new BN(nonce))
        .accountsPartial({ config,
          buyer: invited.publicKey,
          reserveMint: usdtMint,
          feeRecipient: usdtAta(admin.publicKey),
          buyerReserve: usdtAta(invited.publicKey),
          referral,
          position: positionPda(other.publicKey, nonce),
          reserveTokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([invited])
        .rpc();
    const staked0 = await tokenBalance(stakeVault);
    const supply0 = await supply();
    await buyReferred(1_000, 42);
    const minted = await tokenBalance(mstAta(invited.publicKey));
    const pos = await program.account.position.fetch(positionPda(other.publicKey, 42));
    expect(pos.owner.toBase58()).to.equal(other.publicKey.toBase58());
    expect(pos.locked).to.equal(true);
    expect(num(pos.amount)).to.be.closeTo(Math.floor(minted * U * 0.02) / U, 1e-6);
    expect(Number(pos.unlockTs) - Number(pos.startTs)).to.equal(90 * DAY);
    expect((await tokenBalance(stakeVault)) - staked0).to.be.closeTo(num(pos.amount), 1e-6);
    expect((await supply()) - supply0).to.be.closeTo(minted + num(pos.amount), 1e-6);
    await expectError(buyReferred(100, 43), "ReferralUsed"); // ödül bir kez verilir

    const unstake = () =>
      program.methods.unstake().accountsPartial({ config, owner: other.publicKey, ownerToken: mstAta(other.publicKey), position: positionPda(other.publicKey, 42) }).signers([other]).rpc();
    await warp(DAY);
    await expectError(unstake(), "StakeLocked"); // vadeden önce bozdurulamaz
    const before = await tokenBalance(mstAta(other.publicKey));
    await program.methods.claim(false).accountsPartial({ config, owner: other.publicKey, ownerToken: mstAta(other.publicKey), position: positionPda(other.publicKey, 42) }).signers([other]).rpc();
    expect((await tokenBalance(mstAta(other.publicKey))) - before).to.be.closeTo(num(pos.amount) * 0.01, 1e-4); // ödülü çekilebilir
    await warp(90 * DAY);
    const before2 = await tokenBalance(mstAta(other.publicKey));
    await unstake();
    expect((await tokenBalance(mstAta(other.publicKey))) - before2).to.be.closeTo(num(pos.amount) * (1 + 0.01 * 89), 1e-3);
  });

  it("GÜVENLİK: siteyi kullanmadan, kendi cüzdanlarıyla referans ödülü toplanamaz", async () => {
    // Saldırgan: her alımı yeni bir cüzdandan yapıp kendi "kasa" cüzdanını davet eden yazar.
    const attackerVault = Keypair.generate();
    let got = 0;
    for (let i = 0; i < 3; i++) {
      const w = Keypair.generate();
      context.setAccount(w.publicKey, { lamports: 10 * LAMPORTS_PER_SOL, data: Buffer.alloc(0), owner: SystemProgram.programId, executable: false });
      setUsdtAccount(w.publicKey, 1_000);
      const referral = find(Buffer.from("referral"), config.toBuffer(), w.publicKey.toBuffer());
      try {
        // saldırganın elinde referans yetkilisinin anahtarı yok; kendi anahtarıyla imzalamayı dener
        await program.methods.registerReferrer(attackerVault.publicKey).accountsPartial({ config, buyer: w.publicKey, referral, authority: w.publicKey }).signers([w]).rpc();
        await program.methods
          .buyReferred(units(1_000), new BN(0), new BN(900 + i))
          .accountsPartial({ config, buyer: w.publicKey, reserveMint: usdtMint, feeRecipient: usdtAta(admin.publicKey), buyerReserve: usdtAta(w.publicKey), referral, position: positionPda(attackerVault.publicKey, 900 + i), reserveTokenProgram: TOKEN_PROGRAM_ID })
          .signers([w])
          .rpc();
        got++;
      } catch {
        /* engellendi */
      }
    }
    expect(got, "saldırganın topladığı referans ödülü sayısı").to.equal(0);
  });

  it("kasa her zaman yeter: herkes her şeyini satsa bile ödeme kasayı aşmaz", async () => {
    await sell(user, await tokenBalance(mstAta(user.publicKey)));
    await sell(other, await tokenBalance(mstAta(other.publicKey)));
    const adminTokens = await tokenBalance(mstAta(admin.publicKey));
    const reserve = await tokenBalance(reserveVault);
    await sell(admin, adminTokens - 0.000001);
    expect(await tokenBalance(reserveVault)).to.be.at.least(0);
    expect(await tokenBalance(reserveVault)).to.be.lessThan(reserve);
  });

  it("yönetim: yetkisiz kişi plan değiştiremez; yönetici yetkisi bırakılınca kimse değiştiremez", async () => {
    await expectError(
      program.methods.setPaused(true).accountsPartial({ config, admin: user.publicKey }).signers([user]).rpc(),
      "Unauthorized"
    );
    await program.methods.setPlan(0, { ...plans[0], dailyBps: 120 }).accountsPartial({ config, admin: admin.publicKey }).rpc();
    expect((await program.account.config.fetch(config)).plans[0].dailyBps).to.equal(120);
    await program.methods.transferAdmin(PublicKey.default).accountsPartial({ config, admin: admin.publicKey }).rpc();
    await expectError(program.methods.setPaused(true).accountsPartial({ config, admin: admin.publicKey }).rpc(), "Unauthorized");
  });

  // Aynı işlem iki kez gönderilince bankrun "already processed" der; her işleme farklı öncelik ücreti eklenir.
  let nonce = 1;
  const uniq = () => [anchor.web3.ComputeBudgetProgram.setComputeUnitPrice({ microLamports: nonce++ })];
  const release = (who: Keypair) =>
    program.methods.releaseFounder().accountsPartial({ config, beneficiary: who.publicKey, founder: pda("founder") }).preInstructions(uniq()).signers([who]).rpc();

  const claimFounder = (who: Keypair) =>
    program.methods.claimFounderReward().accountsPartial({ config, beneficiary: who.publicKey, founder: pda("founder") }).preInstructions(uniq()).signers([who]).rpc();

  it("kurucu payı: ödül kilit sürerken çekilir; basımlar arzın %1'iyle ve saatte bir sınırlı; toplam pay + ödül", async () => {
    await expectError(release(other), "FounderLocked");
    await expectError(release(user), "Unauthorized");
    await expectError(claimFounder(user), "Unauthorized");
    const f = await program.account.founderStake.fetch(pda("founder"));
    const start = await tokenBalance(mstAta(other.publicKey));
    const supply0 = await supply();
    // kilit sürerken: biriken ödül basılır ama tek seferde en fazla arzın %1'i
    await claimFounder(other);
    const got = (await tokenBalance(mstAta(other.publicKey))) - start;
    expect(got).to.be.greaterThan(0);
    expect(got).to.be.at.most(supply0 * 0.01 + 1e-6);
    // aynı saat içinde ikinci basım yok
    await expectError(claimFounder(other), "MintCooldown");
    await warp(Number(f.unlockTs) - (await now()));
    // kilit açıldı: kalan ödül ve pay saatte bir, her seferinde arzın en fazla %1'i kadar basılır
    let rounds = 0;
    for (;;) {
      const before = await supply();
      await release(other);
      const minted = (await supply()) - before;
      expect(minted).to.be.at.most(before * 0.01 + 1e-6);
      rounds++;
      const fs = await program.account.founderStake.fetch(pda("founder"));
      if (fs.released) break;
      await expectError(release(other), "MintCooldown");
      await warp(3600);
    }
    expect(rounds).to.be.greaterThan(10);
    // toplam: 1.000.000 pay + 365 günlük ödül, ne eksik ne fazla
    expect((await tokenBalance(mstAta(other.publicKey))) - start).to.be.closeTo(4_650_000, 1e-6);
    expect((await supply()) - supply0).to.be.closeTo(4_650_000, 1e-6);
    await warp(3600);
    await expectError(release(other), "FounderReleased");
    await expectError(claimFounder(other), "FounderReleased");
  });
});
