# MST Solana programı

Zincir üstünde çalışan token ve stake programı (Anchor 0.31, Solana).

## Nasıl çalışır

- **Basma yetkisi programda.** MST'yi yalnızca bu programın kuralları basar veya yakar; hiçbir kişi,
  yönetici dahil, elle token basamaz. Dondurma yetkisi yoktur.
- **Alım:** Kullanıcı USDT gönderir. USDT programın kasasına girer, program fiyat formülüne göre MST basar.
- **Satım:** Kullanıcının MST'si yakılır, karşılığı USDT kasadan ödenir.
- **Fiyat formülü:** Kasa (R) ile arz (S) arasında R ∝ S² ilişkisi korunur; anlık fiyat `2R / S`.
  Alım fiyatı yükseltir, satım düşürür. Ödemeler her zaman kasadan karşılanır: arzın tamamı satılsa
  bile ödenen toplam kasadaki USDT'yi aşamaz.
- **Stake:** Kullanıcı MST'yi programa kilitler; ödül günlük orana göre program tarafından basılır.
  Kilitli planlarda ödül vade sonunda durur. Vadeden önce çıkışta cayma bedeli ana paradan kesilip
  yakılır ve biriken ödül iptal olur.
  **Basılan ödül arzı artırır ama kasaya USDT eklemez; bu yüzden ödül basıldıkça fiyat düşer.**
- **Varsayılan plan:** 90 gün kilit, günlük %1, cayma bedeli %45, en az 100 MST.
  Program en fazla 4 plan tutar.
- **Ücret:** Alım ve satımda %1 (en fazla %5), belirlenen USDT hesabına gider.
- **Yönetici** yalnızca planları, ücreti ve alım/yeni stake duraklatmayı değiştirebilir. Token basamaz,
  kasadan para çekemez. Satış, ödül çekme ve stake bitirme duraklatılamaz.
  `transfer_admin` ile yönetici yetkisi `11111111111111111111111111111111` adresine devredilirse
  yetki kalıcı olarak ortadan kalkar.

## Derleme ve test

Gerekenler: Rust, Solana CLI 2.1, Anchor CLI 0.31.1, Node.js 20+.

```bash
npm install
anchor build
npm test          # 10 uçtan uca test (solana-bankrun ile, ağ gerektirmez)
cargo test --lib  # formül birim testleri
```

## Devnet'teki kurulum (test ağı)

Program test ağında çalışıyor. Siteyi buna bağlamak için `.env` dosyasına:

```
SOLANA_RPC_URL=https://api.devnet.solana.com
SOLANA_PROGRAM_ID=5TET1mcBVV1FWr1S78iH74t3bg3MMNmtYTggp9Dyu32W
SOLANA_CLUSTER=devnet
```

| | Adres |
|---|---|
| Program | `5TET1mcBVV1FWr1S78iH74t3bg3MMNmtYTggp9Dyu32W` |
| MST token | `DPGJuG6tcG6AQauHxjZpPNkzHJJAW97MxcAuKWJMHGRV` |
| Test USDT (6 ondalık) | `3n2MPygb3rjLcfd4d9ug9H3SCYav5sA1y2paW1xF7XWs` |
| Yönetici / yükleyici cüzdan | `6Hiy3zC1bwYtpWHkrDvVtxLiPonfLXHgzMfZT5urwMz5` |

Başlangıç: kasada 5.000 test USDT, 100.000 MST, fiyat 0,1. Plan: 90 gün, günlük %1, %45 cayma bedeli.
Devnet'teki USDT gerçek değil; test için oluşturuldu ve yalnızca yönetici cüzdanı basabilir.

**Derleme notu:** Solana ağları artık yalnızca SBPF v3 biçimindeki yeni programları kabul ediyor.
Agave 4.x araçlarıyla derleyin: `cargo-build-sbf --arch v3` (programs/mst_protocol klasöründe).
Eski araçlarla (2.x) derlenen dosya yüklemede "sbpf_version ... not enabled" hatası verir.

## Yayına alma

1. **Test ağı (devnet) ile başlayın.** `solana config set --url devnet`, cüzdanınıza test SOL'u alın.
2. Kendi program adresinizi oluşturun ve yükleyin: `anchor keys sync && anchor build && anchor deploy --provider.cluster devnet`
3. Token'ı oluşturup ilk likiditeyi ekleyin (başlangıç fiyatı = 2 × SEED_USDT / SEED_MST):
   ```bash
   ANCHOR_PROVIDER_URL=https://api.devnet.solana.com ANCHOR_WALLET=~/.config/solana/id.json \
   RESERVE_MINT=<test USDT adresi> SEED_USDT=5000 SEED_MST=100000 npx ts-node scripts/init.ts
   ```
   Devnet için 2. ve 3. adımları tek komutla yapan betik: `WALLET=~/.config/solana/id.json bash scripts/devnet-deploy.sh`
   (test USDT'yi de kendisi oluşturur; cüzdanda yaklaşık 4 devnet SOL olmalı, https://faucet.solana.com).
4. Ana ağda aynı adımlar; `RESERVE_MINT=Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB` (USDT).
5. **Programı kilitleyin:** her şey doğruysa
   `solana program set-upgrade-authority <PROGRAM_ID> --final`. Bundan sonra programın kodu kimse
   tarafından değiştirilemez; kuralların gerçekten kalıcı olması için bu adım gereklidir.

6. Sitenin `.env` dosyasına `SOLANA_PROGRAM_ID`, `SOLANA_RPC_URL` ve `SOLANA_CLUSTER` değerlerini yazın;
   menüde **Zincir** ekranı açılır. Program değiştiyse `npm run build:web` ile `public/chain.js` dosyasını yenileyin.

Program kodu kilitlenmeden önce mutlaka bağımsız bir güvenlik denetiminden (audit) geçmelidir.
Hatalı bir program kilitlendikten sonra düzeltilemez.
