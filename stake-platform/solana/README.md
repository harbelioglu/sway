# MST Solana programı

Zincir üstünde çalışan token ve stake programı (Anchor 0.31, Solana).

## Nasıl çalışır

- **Basma yetkisi programda.** MST'yi yalnızca bu programın kuralları basar veya yakar; hiçbir kişi,
  yönetici dahil, elle token basamaz. Dondurma yetkisi yoktur.
- **Alım:** Kullanıcı USDT gönderir. USDT programın kasasına girer, program fiyat formülüne göre MST basar.
- **Satım:** Kullanıcının MST'si yakılır, karşılığı USDT kasadan ödenir.
- **Fiyat formülü:** Kasa (R), arz (S) ve ilk likiditede bir kez belirlenen sanal arz (V) arasında
  `R = k × ((S + V)² − V²)` ilişkisi korunur; anlık fiyat `2R(S + V) / (S(S + 2V))`.
  V büyüdükçe eğri yatıklaşır ve her alım-satım fiyatı daha az oynatır. V = 0 iken fiyat `2R / S` olur.
  V sonradan değiştirilemez. Alım fiyatı yükseltir, satım düşürür. Ödemeler her zaman kasadan karşılanır: arzın tamamı satılsa
  bile ödenen toplam kasadaki USDT'yi aşamaz.
- **Stake:** Kullanıcı MST'yi programa kilitler; ödül günlük orana göre program tarafından basılır.
  Kilitli planlarda ödül vade sonunda durur. Vadeden önce çıkışta cayma bedeli ana paradan kesilip
  yakılır ve biriken ödül iptal olur.
  **Basılan ödül arzı artırır ama kasaya USDT eklemez; bu yüzden ödül basıldıkça fiyat düşer.**
- **Varsayılan plan:** 90 gün kilit, günlük %1, cayma bedeli %45, en az 100 MST.
  Program en fazla 4 plan tutar.
- **Ücret:** Alım ve satımda %1 (en fazla %5), belirlenen USDT hesabına gider.
- **Kurucu payı:** İlk likiditeden önce, yalnızca bir kez ve en az 180 gün kilitli bir kurucu stake'i
  açılabilir (`create_founder_stake`). Kilit bitene kadar hiçbir token basılmaz; arz ve fiyat etkilenmez.
  Kilit sürerken `claim_founder_reward` ile biriken ödül, kilit bitince `release_founder` ile pay ve kalan ödül basılır. Fiyat sert düşmesin diye her basım dolaşımdaki arzın en fazla %1'i kadardır ve saatte bir yapılabilir (`FOUNDER_MINT_CAP_BPS`, `FOUNDER_MINT_INTERVAL`).
  Varsayılan: 1.000.000 MST, 365 gün, günlük %1; kilit açılınca 4.650.000 MST basılır.
  **Bu basım arzı artırır ama kasaya USDT eklemez; o anda fiyat düşer ve satılırsa ödeme kullanıcıların
  kasaya yatırdığı USDT'den yapılır.** Alıcılara açıkça duyurulmalıdır.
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
SOLANA_PROGRAM_ID=4CJmhwVj423Nhwz1p8FVBAZZt8bd1gm31PmdNXvi546v
SOLANA_CLUSTER=devnet
```

| | Adres |
|---|---|
| Program | `4CJmhwVj423Nhwz1p8FVBAZZt8bd1gm31PmdNXvi546v` |
| MST token | `DcNgTh6zy1c6RMkBHyKbZjYSLhpUmm2G1hvQpKR4Xk11` |
| Test USDT (6 ondalık) | `3n2MPygb3rjLcfd4d9ug9H3SCYav5sA1y2paW1xF7XWs` |
| Yönetici / yükleyici cüzdan | `6Hiy3zC1bwYtpWHkrDvVtxLiPonfLXHgzMfZT5urwMz5` |

Başlangıç: kasada 9.900 test USDT, 100.000 MST, sanal arz 4.900.000, fiyat 0,1.
Plan: 90 gün, günlük %1, %45 cayma bedeli.
Kurucu payı: 1.000.000 MST, 365 gün kilitli, günlük %1 (yönetici cüzdanı adına; kilit 9 Aralık 2027'de açılır,
o gün 4.650.000 MST basılır).

Devnet'te ölçülen (gerçek işlemle):

| İşlem | Token | Fiyat |
|---|---|---|
| 500 USDT alım | 4.947,55 MST basıldı | 0,100000 → 0,100099 (+%0,099) |
| Net 250 USDT satış | 2.523,39 MST yakıldı | 0,100099 → 0,100048 (−%0,050) |
Devnet'teki USDT gerçek değil; test için oluşturuldu ve yalnızca yönetici cüzdanı basabilir.

**Derleme notu:** Solana ağları artık yalnızca SBPF v3 biçimindeki yeni programları kabul ediyor.
Agave 4.x araçlarıyla derleyin: `cargo-build-sbf --arch v3` (programs/mst_protocol klasöründe).
Eski araçlarla (2.x) derlenen dosya yüklemede "sbpf_version ... not enabled" hatası verir.

## Yayına alma

1. **Test ağı (devnet) ile başlayın.** `solana config set --url devnet`, cüzdanınıza test SOL'u alın.
2. Kendi program adresinizi oluşturun ve yükleyin: `anchor keys sync && anchor build && anchor deploy --provider.cluster devnet`
3. Token'ı oluşturup ilk likiditeyi ekleyin:
   ```bash
   ANCHOR_PROVIDER_URL=https://api.devnet.solana.com ANCHOR_WALLET=~/.config/solana/id.json \
   RESERVE_MINT=<test USDT adresi> SEED_USDT=9900 SEED_MST=100000 SEED_VIRTUAL=4900000 npx ts-node scripts/init.ts
   ```
   Aynı betik ilk likiditeden önce kurucu payını da açar: `FOUNDER_MST=1000000 FOUNDER_LOCK_DAYS=365
   FOUNDER_DAILY_BPS=100 FOUNDER_WALLET=<kurucu cüzdanı>` (varsayılanlar bunlar; cüzdan verilmezse
   yönetici cüzdanı kullanılır, `FOUNDER_MST=0` kurucu payı açmaz).
   İşlem ücretleri varsayılan olarak yönetici cüzdanının USDT hesabına gider; geliri ayrı izlemek için
   `FEE_ACCOUNT=<ücretler için ayrı bir USDT token hesabı>` verin (sonradan değiştirilemez).
   Başlangıç fiyatı = 2 × SEED_USDT × (SEED_MST + V) / (SEED_MST × (SEED_MST + 2V)); bu değerlerle 0,1.
   Fiyatın bir alımda ne kadar oynayacağı yaklaşık `alınan MST / (S + V)` kadardır: bu değerlerle
   500 USDT'lik alım fiyatı ~%0,1, 50.000 USDT'lik toplam alım ~%10 yükseltir. Daha hızlı hareket eden
   bir fiyat için SEED_VIRTUAL'ı küçültün (0 = eski, en dik eğri).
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
