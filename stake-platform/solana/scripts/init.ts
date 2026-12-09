// Program yüklendikten sonra bir kez çalıştırılır: token'ı oluşturur ve ilk likiditeyi ekler.
// Kullanım (kendi cüzdanınızla):
//   ANCHOR_PROVIDER_URL=https://api.devnet.solana.com ANCHOR_WALLET=~/.config/solana/id.json \
//   RESERVE_MINT=<USDT mint adresi> SEED_USDT=9900 SEED_MST=100000 SEED_VIRTUAL=4900000 npx ts-node scripts/init.ts
// SEED_VIRTUAL (sanal arz) eğrinin yatıklığını belirler: büyüdükçe alım-satım fiyatı daha az oynatır.
// Başlangıç fiyatı = 2 × SEED_USDT × (SEED_MST + V) / (SEED_MST × (SEED_MST + 2V)).
import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { MstProtocol } from "../target/types/mst_protocol";
import IDL from "../target/idl/mst_protocol.json";

// Solana ana ağındaki USDT: Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB
const env = (k: string, d?: string) => {
  const v = process.env[k] ?? d;
  if (v === undefined) throw new Error(`${k} ortam değişkeni gerekli`);
  return v;
};
const units = (x: string) => new BN(Math.round(Number(x) * 1_000_000));

async function main() {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = new Program<MstProtocol>(IDL as MstProtocol, provider);
  const admin = provider.wallet.publicKey;
  const reserveMint = new PublicKey(env("RESERVE_MINT"));
  const adminReserve = getAssociatedTokenAddressSync(reserveMint, admin, false, TOKEN_PROGRAM_ID);
  const off = { lockDays: 0, dailyBps: 0, penaltyBps: 0, minAmount: new BN(0), active: false };
  const plans = [
    // 90 gün kilit, günlük %1, vadeden önce çıkışta %45 cayma bedeli, en az 100 MST
    { lockDays: 90, dailyBps: 100, penaltyBps: 4500, minAmount: units("100"), active: true },
    off, off, off,
  ];

  console.log("Token oluşturuluyor...");
  await program.methods
    .initialize({
      name: env("TOKEN_NAME", "My Stake Token"),
      symbol: env("TOKEN_SYMBOL", "MST"),
      uri: env("TOKEN_URI", ""),
      feeBps: Number(env("FEE_BPS", "100")),
      plans,
    })
    .accountsPartial({
      payer: admin,
      reserveMint,
      // Ücretlerin gideceği USDT token hesabı; geliri ayrı izlemek için ayrı bir hesap verin (FEE_ACCOUNT)
      feeRecipient: process.env.FEE_ACCOUNT ? new PublicKey(process.env.FEE_ACCOUNT) : adminReserve,
      reserveTokenProgram: TOKEN_PROGRAM_ID,
    })
    .rpc();

  // Kurucu payı ilk likiditeden önce açılmalı; sonradan eklenemez. FOUNDER_MST=0 ise açılmaz.
  const founderMst = env("FOUNDER_MST", "1000000");
  if (Number(founderMst) > 0) {
    const beneficiary = new PublicKey(env("FOUNDER_WALLET", admin.toBase58()));
    console.log(`Kurucu payı açılıyor: ${founderMst} MST, ${env("FOUNDER_LOCK_DAYS", "365")} gün kilitli...`);
    await program.methods
      .createFounderStake(beneficiary, units(founderMst), Number(env("FOUNDER_LOCK_DAYS", "365")), Number(env("FOUNDER_DAILY_BPS", "100")))
      .accountsPartial({ admin })
      .rpc();
  }

  console.log("İlk likidite ekleniyor...");
  await program.methods
    .seedLiquidity(units(env("SEED_USDT")), units(env("SEED_MST")), units(env("SEED_VIRTUAL", "0")))
    .accountsPartial({ admin, reserveMint, adminReserve, reserveTokenProgram: TOKEN_PROGRAM_ID })
    .rpc();

  const [mint] = PublicKey.findProgramAddressSync([Buffer.from("mint")], program.programId);
  console.log("Tamam. Token adresi:", mint.toBase58());
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
