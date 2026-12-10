// Solana programına, davet kayıtlarına ortak imza atacak anahtarı tanıtır (yalnızca yönetici).
// Kullanım: node scripts/set-referral-authority.js <yönetici-anahtar-dosyası.json> <referans-yetkilisi-adresi>
// Adres, sunucu açılırken konsolda ve Yönetim → Referanslar sekmesinde yazar.
const fs = require("fs");
const { Keypair } = require("@solana/web3.js");
const config = require("../src/config");
const M = require("../src/chain/mst-client.cjs");

(async () => {
  const [keyFile, authority] = process.argv.slice(2);
  if (!keyFile || !authority) throw new Error("Kullanım: node scripts/set-referral-authority.js <yönetici-anahtar-dosyası> <adres>");
  const admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(keyFile, "utf8"))));
  const client = M.createClient({ rpcUrl: config.chain.rpcUrl, programId: config.chain.programId });
  const wallet = { publicKey: admin.publicKey, async signTransaction(tx) { tx.partialSign(admin); return tx; } };
  const sig = await client.setReferralAuthority(wallet, authority);
  console.log("Referans yetkilisi ayarlandı:", authority, "\nİşlem:", sig);
})().catch((e) => { console.error("Hata:", e.message); process.exit(1); });
