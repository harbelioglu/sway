# Stake Platformu

Kendi tokeniniz için üyelikli bir **alım-satım tahtası** ve **stake** sitesi.

Kullanıcı kayıt olur, USDT yatırır, tahtadan token alır. Alımdan sonra tek tıkla stake
ekranına geçer, bir plan seçip stake eder. Ödülünü token veya USDT olarak çekebilir ya da
stake'ine ekleyebilir. Yönetici yatırma ve çekim taleplerini onaylar, ödül havuzunu ve
planları yönetir.

## Özellikler

**Üyelik**
- E-posta ve şifreyle kayıt, giriş, çıkış
- Şifreler scrypt ile hash'lenir; oturumlar HttpOnly ve SameSite=Strict çerezde tutulur
- Hatalı giriş denemesi sınırı, CSRF koruması, güvenlik başlıkları (CSP vb.)

**Alım-satım tahtası (TOKEN/USDT)**
- Limit ve piyasa emirleri; piyasa alışta harcanacak USDT tutarı girilir
- Fiyat-zaman öncelikli eşleştirme motoru; kullanıcının kendi emriyle eşleşmesi engellenir
- Maker / taker işlem ücretleri ayrı ücret hesabında toplanır
- Emir defteri, son işlemler, 15 dakikalık mum grafiği, 24 saatlik özet
- Açık emirler, emir geçmişi, işlem geçmişi ve emir iptali
- Alım sonrası "Stake ekranına geç" kısayolu (alınan miktar hazır gelir)

**Stake**
- Oranlar günlük tanımlanır. Varsayılan tek plan: 90 gün kilit, günlük %1, vadeden önce çıkışta %45 cayma bedeli
- Ödül saniye bazında birikir, ekranda canlı sayar
- **Ödülü çek** (token), **USDT olarak çek** (ödül tahtada otomatik satılır), **Stake'e ekle** (compound)
- Kilitli planda erken çıkış cezası; vade sonunda ana para ve ödül birlikte iade edilir
- Ödüller ayrı bir ödül havuzundan ödenir. Kullanıcıların stake ettiği tokenler ayrı bir
  emanet hesabında durur ve asla ödül olarak dağıtılmaz.
- Plan değişiklikleri yalnızca yeni stake'lere uygulanır

**Cüzdan**
- Bakiyeler (kullanılabilir / kilitli), tüm hesap hareketleri
- Yatırma: kullanıcı platform adresine gönderir ve tx hash'ini bildirir, yönetici onaylar
- Çekim: kullanıcı talep oluşturur, tutar kilitlenir; yönetici gönderip tx hash'ini girer ya da reddeder

**Yönetim paneli**
- Bekleyen yatırma ve çekim talepleri
- Ödül havuzuna ekleme ve havuzdan çekme
- Stake planı ekleme, düzenleme, açma/kapatma
- Kullanıcı listesi ve bakiyeleri
- **Defter denetimi:** tüm bakiyelerin toplamı her an defter kayıtlarıyla karşılaştırılır ("Defter tutarlı")

**Dil ve tema**
- Türkçe ve İngilizce. İlk açılışta tarayıcı dili Türkçe ise Türkçe, değilse İngilizce gelir;
  üst çubuktaki **EN / TR** düğmesiyle değiştirilir ve seçim tarayıcıda hatırlanır.
- Metinler kaynakta iki dilli yazılır: `L("Türkçe", "English")` (`public/i18n.js`). Sunucunun ve
  Solana programının Türkçe hata mesajları aynı dosyadaki sözlükle İngilizceye çevrilir; yeni bir
  hata mesajı eklerseniz İngilizcesini de oraya ekleyin.
- Açık ve koyu tema; seçim tarayıcıda hatırlanır.

## Kurulum

Gereken tek şey **Node.js 22.13 veya üstü** (https://nodejs.org). Ayrı bir veritabanı kurmanız
gerekmez; SQLite Node.js'in içinde gelir.

```bash
cd stake-platform
npm install
cp .env.example .env      # ayarları düzenleyin
npm start                 # http://localhost:3000
```

`.env` dosyasını okutmak için Node'un yerleşik desteğini kullanabilirsiniz:
`node --env-file=.env --disable-warning=ExperimentalWarning src/server.js`

İlk çalıştırmada yönetici hesabı, token arzı, ödül havuzu ve varsayılan planlar oluşturulur.
`ADMIN_PASSWORD` boşsa geçici bir şifre üretilir ve konsola yazılır.

### Hızlı deneme (demo modu)

```bash
npm run dev
```

Demo modunda Cüzdan ekranında **"Test USDT al"** düğmesi çıkar; gerçek para yatırmadan her şeyi
deneyebilirsiniz.

### Tek dosyalık tarayıcı demosu

```bash
npm run demo     # demo/dist/stake-demo.html
```

Sunucu gerektirmeyen, tarayıcıda açılan bir gösterim sürümü üretir. Aynı kodu kullanır; veritabanı
tarayıcının içinde (SQLite/WebAssembly) çalışır ve veriler yalnızca o tarayıcıda tutulur. Örnek
hesaplar, son 24 saatin işlemleri, simüle edilmiş alıcı-satıcılar ve zamanı ileri alma düğmeleri içerir. Gerçek kullanım için değildir.

### Tahtaya likidite: piyasa yapıcı

Tüm token arzı ilk kurulumda yönetici hesabına yazılır. `.env` içinde `MM_ENABLED=true` yaparsanız
**piyasa yapıcı** yönetici hesabıyla (veya `MM_EMAIL` hesabıyla) tahtayı son işlem fiyatının iki
yanında kademeli alış ve satış emirleriyle sürekli dolu tutar:

- Kullanıcılar aldıkça satış kademeleri tükenir, son fiyat yükselir; birkaç saniye içinde kademeler
  yeni fiyatın etrafına taşınır. Satışlarda fiyat aynı şekilde düşer. Yani fiyat arz ve talebe göre hareket eder.
- Ayarlar: `MM_START_PRICE` (ilk fiyat), `MM_LEVELS` (kademe sayısı), `MM_SPREAD_BPS` (alış-satış farkı),
  `MM_STEP_BPS` (kademe aralığı), `MM_LEVEL_QTY` (kademe miktarı), `MM_SIZE_GROWTH`, `MM_INTERVAL_SEC`.
- Alış kademeleri için piyasa yapıcı hesabında USDT bulunmalıdır; bakiyesi yetmeyen kademe atlanır.
- Piyasa yapıcı **sahte işlem üretmez**, yalnızca emir koyar. Kendi hesaplarınız arasında işlem yaparak
  hacim veya fiyat oluşturmak (wash trading) kullanıcıları yanıltır ve hukuken piyasa dolandırıcılığı sayılır.

İsterseniz piyasa yapıcıyı kapatıp yönetici hesabıyla **Piyasa → Sat → Limit** üzerinden emirleri elle de girebilirsiniz.

### Zincir ekranı (Solana programına bağlanma)

`solana/` klasöründeki program yüklenip başlatıldıktan sonra `.env` içine program adresini yazın:

```bash
SOLANA_PROGRAM_ID=<program adresi>
SOLANA_RPC_URL=https://api.devnet.solana.com   # ana ağda kendi RPC sağlayıcınızın adresi
SOLANA_CLUSTER=devnet                          # devnet | mainnet-beta | localnet
```

Menüde **Zincir** ekranı açılır. Kullanıcı Phantom veya Solflare cüzdanını bağlar ve işlemleri
doğrudan programla yapar; site kullanıcının parasına dokunmaz:

- **Al:** USDT programın kasasına girer, program fiyat eğrisine göre yeni MST basar. **Sat:** MST yakılır,
  USDT kasadan ödenir. Teklif ekranındaki miktar programın formülüyle birebir aynı hesaplanır; fiyat
  kayması sınırı (%0,5 / %1 / %3) aşılırsa işlem zincirde reddedilir.
- **Stake:** plan seçilir, MST programa kilitlenir. **Ödülü çek** (cüzdana basılır), **Stake'e ekle**,
  **USDT olarak çek** (ödül basılıp aynı işlemde satılır) ve **Stake'i bitir** (vadeden önce cayma bedeli yakılır).
- İşlem ücreti için kullanıcının cüzdanında biraz SOL bulunmalıdır.

Ekranın kullandığı tarayıcı kütüphanesi `public/chain.js` dosyasıdır. Program değişirse
`cd solana && npm run build:web` ile yeniden üretin. Sitenin kendi bakiyeleri (Piyasa, Stake, Cüzdan
ekranları) ile Zincir ekranındaki cüzdan bakiyeleri birbirinden ayrıdır.

### Erken alım haftası sayfası (Twitter/X tanıtımı için)

`/erken-alim` adresi, tanıtımda paylaşacağınız ayrı bir giriş sayfasıdır. `.env` içinde:

```bash
PRESALE_START=2026-12-15T20:00:00+03:00
PRESALE_END=2026-12-22T20:00:00+03:00
SITE_URL=https://alanadiniz.com     # paylaşım kartının görseli bu adresten yüklenir
```

- Sayfada dönemin tarihleri ve geri sayım, programdan canlı okunan fiyat, fiyat eğrisi, "şu an X USDT ile
  kaç MST alırım" hesaplayıcısı, stake koşulları, paranın nerede durduğu, riskler ve sık sorulanlar yer alır.
- Erken alım için ayrı bir fiyat veya bonus yoktur; fiyat eğrisi zaten erken alanı daha düşük fiyattan sokar.
  Dönem bitince alım-satım aynı kurallarla sürer.
- Link Twitter/X'te paylaşıldığında `public/og-erken.png` büyük kart görseli olarak görünür.
- Giriş sayfasında dönem bitene kadar "Erken alım haftası" bağlantısı çıkar.
- Program adresi (`SOLANA_PROGRAM_ID`) girilmemişse sayfa örnek rakamlarla "önizleme" olarak açılır.

## Testler

```bash
npm test
```

Üyelik, yetkilendirme, eşleştirme motoru, ücretler, stake ödülleri, erken çıkış, ödül havuzu
yetersizliği, yatırma/çekim akışı ve defter tutarlılığı test edilir.

## Yayına alma

1. Bir sunucu (VPS) kiralayın, Node.js 22 kurun.
2. `.env` içinde `DEMO_MODE=false`, `SECURE_COOKIES=true`, güçlü bir `ADMIN_PASSWORD` ve
   `DEPOSIT_ADDRESS` ayarlayın.
3. Uygulamayı bir süreç yöneticisiyle (pm2 veya systemd) çalıştırın, önüne HTTPS'li bir ters
   vekil (Nginx veya Caddy) koyun ve `.env` içinde `TRUST_PROXY=true` yapın (deneme
   sınırının gerçek IP adresine göre çalışması için).
4. `data/` klasörünü (veritabanı) düzenli olarak yedekleyin.

## Otomatik USDT yatırma (Solana)

`.env` içinde `DEPOSIT_MODE=solana` yapınca:

1. Her üyeye kendine özel bir Solana yatırma adresi verilir (Cüzdan ekranında görünür).
   Adresler `DEPOSIT_MASTER_SEED` gizli anahtarından türetilir; veritabanında anahtar tutulmaz.
2. Sunucu bu adresleri `DEPOSIT_POLL_SEC` saniyede bir kontrol eder. `DEPOSIT_MIN_USDT` ve
   üstü USDT gelince parayı `DEPOSIT_TREASURY` cüzdanına aktarır.
3. Aktarım zincirde onaylanınca tutar üyenin bakiyesine **bir kez** yazılır (not: "Otomatik (Solana)").
   Aktarım başarısız olursa para adreste kalır ve bir sonraki turda yeniden denenir.

Ağ ücretlerini "ücret cüzdanı" öder; adresi yönetim panelinde görünür. İçinde biraz SOL
(ör. 0,1 SOL ≈ birkaç bin aktarım) bulundurun, azalınca panel uyarır.

Güvenlik:
- `DEPOSIT_MASTER_SEED` bütün yatırma adreslerinin anahtarıdır. Gizli tutun ve yedekleyin;
  kaybolursa adreslerde kalan paraya erişilemez, sızarsa adreslerdeki para çalınabilir.
  Para birkaç saniye içinde ana cüzdana aktarıldığı için risk adreslerde bekleyen tutarla sınırlıdır.
- Ana cüzdanın (`DEPOSIT_TREASURY`) anahtarı sunucuya hiç girmez.
- Üyeler yalnızca **Solana ağında USDT** göndermeli. Başka ağdan veya başka token gönderilirse otomatik algılanmaz.

## Bu sürümde olmayanlar

- Otomatik çekim gönderimi (çekimleri yönetici gönderir ve işlem imzasını girer); MST yatırma elle onaylanır
- E-posta doğrulama, şifre sıfırlama, iki adımlı doğrulama (2FA), KYC

## Önemli uyarılar

- Bu sistem kullanıcı parasını **sizin** cüzdanınızda tutan merkezi bir platformdur. Yatırma
  adresinin özel anahtarının güvenliği tamamen sizin sorumluluğunuzdadır.
- Gerçek kullanıcılara açmadan önce bağımsız bir güvenlik denetimi yaptırın.
- Kullanıcılardan para toplayan, alım-satım ve getiri hizmeti sunan platformlar Türkiye'de
  SPK'nın kripto varlık hizmet sağlayıcı düzenlemelerine ve MASAK yükümlülüklerine tabidir.
  Yayına almadan önce hukuki danışmanlık alın.
