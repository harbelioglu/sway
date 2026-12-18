# Stake Platformu

Kendi tokeniniz (MST) için üyelikli bir **alım-satım** ve **stake** sitesi. Bütün para hareketleri
`solana/` klasöründeki Solana programında yürür.

## Nasıl çalışır

1. **Kayıt:** Her üyeye kendine ait bir Solana adresi verilir (Cüzdan ekranında görünür).
   Adresin anahtarı sunucudaki ana anahtardan (`CUSTODY_MASTER_SEED`) türetilir; veritabanında anahtar tutulmaz.
2. **Para yatırma:** Üye bu adrese Solana ağında USDT gönderir. Bakiye doğrudan adresten okunur;
   onay beklemez, kimsenin kontrol etmesi gerekmez.
3. **Alım:** USDT üyenin adresinden programın likidite kasasına gider, program karşılığında yeni MST
   basıp üyenin adresine gönderir. Fiyat eğriyle yükselir.
4. **Satım:** MST yakılır, karşılığı USDT kasadan üyenin adresine ödenir. Fiyat eğriyle düşer.
5. **Stake:** MST programa kilitlenir. Ödül saniye saniye birikir ve program tarafından basılır;
   ödül deposu yoktur, stok bitmez. **Ödülü çek**, **USDT olarak çek** (ödül basılıp aynı işlemde satılır),
   **Stake'e ekle** ve **Stake'i bitir** (vadeden önce cayma bedeli yakılır, ödül ödenmez).
6. **Çekim:** Üye kendi dış adresini (Phantom, borsa vb.) ve tutarı yazar. Tutar bakiyesinde ayrılır.
   Yönetici **Onayla ve gönder** deyince sunucu tutarı üyenin adresinden o adrese Solana'da gönderir.
   Reddedilirse ya da üye iptal ederse tutar bakiyede kalır.

Üyelerin işlem ücretlerini (SOL) sunucunun **ağ ücreti cüzdanı** öder; gerekince üye adresine az miktarda
SOL aktarır. Adresi yönetim panelinde görünür, SOL azalınca panel uyarır.

## Özellikler

**Üyelik**
- E-posta ve şifreyle kayıt, giriş, çıkış
- Şifreler scrypt ile hash'lenir; oturumlar HttpOnly ve SameSite=Strict çerezde tutulur
- Hatalı giriş denemesi sınırı, CSRF koruması, güvenlik başlıkları (CSP vb.)

**Piyasa:** fiyat grafiği (24 saat / 7 gün), al-sat formu (alınacak miktar, ortalama fiyat, işlemden sonraki
fiyat ve ücret programın formülüyle birebir hesaplanır), fiyat kayması sınırı, son işlemler.

**Stake:** planlar programdan okunur (varsayılan: 90 gün kilit, günlük %1, vadeden önce %45 cayma bedeli).
Ödül ekranda canlı sayar.

**Cüzdan:** size özel Solana adresi, bakiyeler (kullanılabilir / çekim bekleyen), çekim talebi ve iptali, hareketler.

**Yönetim paneli**
- **Çekim talepleri:** onayla ve gönder / reddet
- **Üyeler ve stake:** her üyenin adresi, stake miktarı, günlük ödülü, birikmiş ve çektiği ödül, bakiyeleri
- **Kasa ve gelir:** likidite kasası, ücret geliri, fiyat, arz, ağ ücreti cüzdanının SOL bakiyesi
- **Planlar:** programdaki planlar (yalnızca programın yönetici cüzdanı değiştirebilir)

**Dil ve tema**
- Türkçe ve İngilizce. İlk açılışta tarayıcı dili Türkçe ise Türkçe, değilse İngilizce gelir;
  üst çubuktaki **EN / TR** düğmesiyle değiştirilir ve seçim tarayıcıda hatırlanır.
- Metinler kaynakta iki dilli yazılır: `L("Türkçe", "English")` (`public/i18n.js`). Sunucunun ve
  Solana programının Türkçe hata mesajları aynı dosyadaki sözlükle İngilizceye çevrilir; yeni bir
  hata mesajı eklerseniz İngilizcesini de oraya ekleyin.
- Açık ve koyu tema; seçim tarayıcıda hatırlanır.

## Referans ödülü

- Her üyenin 8 haneli bir davet kodu ve davet bağlantısı var (menüde **Davet et**). Kayıt formundaki "Davet kodu" alanı bağlantıdan otomatik dolar.
- Davetle gelen üye **ilk alımını** yaptığında, o alımda basılan MST'nin **%10'u** kadar MST'yi Solana programı basar ve davet edenin adına **90 günlük plana kilitli stake** olarak açar (`buy_referred` talimatı).
- Bu stake günlük %1 kazandırır; kazancı her an çekilebilir. Stake'in kendisi vade dolmadan bozdurulamaz (`StakeLocked`), vade dolunca normal stake gibi serbest kalır.
- Ödül her davetli için bir kez verilir; zincirdeki `referral` hesabı bunu garanti eder. Kişi kendini davet edemez.
- Yönetim → Üyeler sekmesinde kimin kimi davet ettiği ve toplam referans ödülü görünür.
- **Referans yetkilisi (kurulumda bir kez):** Davet kaydını Solana programı yalnızca sitenin "referans yetkilisi" anahtarı ortak imza atarsa açar. Böylece kimse programı doğrudan çağırıp kendi cüzdanlarıyla ödül toplayamaz. Bu anahtar `CUSTODY_MASTER_SEED`'den türetilir ve yalnızca davet kaydına imza atabilir, para hareket ettiremez. Sunucu açılırken adresini yazar; yönetici cüzdanıyla bir kez şunu çalıştırın:
  `node scripts/set-referral-authority.js <yönetici-anahtar-dosyası.json> <yazılan-adres>`
  Ayarlanmamışsa alımlar yine çalışır ama referans ödülü verilmez; Yönetim → Referanslar'da uyarı görünür.
- **Sınırlama:** Aynı kişi ikinci bir e-postayla hesap açıp kendi kodunu kullanırsa, o hesabın ilk alımından %10 alır. Kimlik doğrulama olmadan bu tamamen engellenemez.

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

İlk çalıştırmada yönetici hesabı oluşturulur. `ADMIN_PASSWORD` boşsa geçici bir şifre üretilir ve
konsola yazılır.

### Solana ayarları

`solana/` klasöründeki program yüklenip başlatıldıktan sonra (bkz. `solana/README.md`) `.env` içinde:

```bash
CHAIN_MODE=solana
SOLANA_PROGRAM_ID=<program adresi>
SOLANA_RPC_URL=https://api.devnet.solana.com   # ana ağda kendi RPC sağlayıcınızın adresi
SOLANA_CLUSTER=devnet                          # devnet | mainnet-beta
CUSTODY_MASTER_SEED=<openssl rand -hex 32 çıktısı>
```

Sunucu açılırken ağ ücreti cüzdanının adresini konsola yazar; o adrese biraz SOL gönderin
(0,1 SOL birkaç yüz üye işlemine yeter).

### Token kurulumu (white label)

Her müşteri kendi sunucusunda sitenin bir kopyasını çalıştırır. Solana programı hepsi için ortaktır;
her tokenin kendi kasası, arzı, stake'leri ve davet kayıtları ayrıdır.

1. `.env` dosyasında `SOLANA_USDT_MINT` (ana ağda boş bırakın) ve `SITE_URL` ayarlayın,
   `SOLANA_MARKET` boş kalsın.
2. Siteyi açıp yönetici hesabıyla girin. Site kurulum sihirbazını açar; üyeler kurulum bitene kadar
   "Site hazırlanıyor" görür.
3. Phantom ya da Solflare cüzdanınızı bağlayın. Bu cüzdan tokenin yöneticisi olur.
4. Token adını, sembolünü ve logosunu, başlangıç fiyatını, başlangıç arzını, fiyatın ne kadar
   hareket edeceğini ve geliştirici payını seçin. Sağdaki özet kasaya konacak USDT'yi gösterir.
5. "Tokeni oluştur" deyin ve cüzdanınızda iki işlemi imzalayın. Ağ ücreti yaklaşık 0,03 SOL;
   başlangıç arzının karşılığı olan USDT cüzdanınızdan kasaya geçer.

Sonrasında her şey kendiliğinden çalışır: alımda basım, satımda yakım, 90 günlük stake ve davet ödülü.

**Geliştirici payı** 90 gün kilitli stake olarak başlar ve günlük %1 kazanır. Kilit açılınca pay ve
ödülü birlikte basılır; o güne kadar arz ve fiyat etkilenmez. Miktar, cüzdan ve açılış tarihi
Piyasa sayfasında herkese açık görünür. Üst sınırı yoktur: büyük bir pay kilit açıldığında satılırsa
ödemesi alıcıların kasaya koyduğu USDT'den yapılır ve fiyat sert düşer.

Kurulum sihirbazını demoda denemek için alttaki şeritte "Kendi tokenini kur" düğmesine iki kez basın
(ya da sunucuyu `DEMO_MODE=true SETUP_DEMO=true` ile başlatın).

### Hızlı deneme (demo modu)

```bash
npm run dev
```

`DEMO_MODE=true` ile Solana programının veritabanında çalışan bir taklidi kullanılır (`CHAIN_MODE=sim`).
Aynı formüller ve kurallar geçerlidir; Cüzdan ekranında **"Test USDT al"** düğmesi çıkar. Gerçek para yoktur.

### Tek dosyalık tarayıcı demosu

```bash
npm run demo     # demo/dist/stake-demo.html
```

Sunucu gerektirmeyen, tarayıcıda açılan bir gösterim sürümü üretir. Taklit zincirle çalışır; veriler yalnızca
o tarayıcıda tutulur. Örnek hesaplar, "Simüle alıcı" hesaplarının alım-satımları ve zamanı ileri alma düğmeleri içerir.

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
- Sunucuya ulaşılamazsa sayfa örnek rakamlarla "önizleme" olarak açılır.

## Testler

```bash
npm test
```

Taklit zincirle: üye adresleri, alım (basım), satım (yakım), stake, ödülün üç şekilde çekilmesi, erken ve vadeli
çıkış, çekim talebi / onay / ret / iptal, aynı çekimin iki kez gönderilememesi, yetkilendirme ve yönetim paneli.
Programın kendi testleri `solana/` klasöründedir.

## Yayına alma

1. Bir sunucu (VPS) kiralayın, Node.js 22 kurun.
2. `.env` içinde `DEMO_MODE=false`, `SECURE_COOKIES=true`, güçlü bir `ADMIN_PASSWORD` ve yukarıdaki Solana ayarlarını yapın.
3. Uygulamayı bir süreç yöneticisiyle (pm2 veya systemd) çalıştırın, önüne HTTPS'li bir ters
   vekil (Nginx veya Caddy) koyun ve `.env` içinde `TRUST_PROXY=true` yapın.
4. `data/` klasörünü (veritabanı) ve `CUSTODY_MASTER_SEED` değerini ayrı ve güvenli yerlerde yedekleyin.

## Güvenlik

- **Birden fazla sunucu süreci:** Aynı makinede, aynı veritabanı dosyasıyla birden fazla süreç çalıştırılabilir (ör. pm2 cluster). Bir üyenin para işlemleri veritabanındaki ortak kilitle sıraya girer (`user_locks`); çekim talebinin bakiye kontrolü ve kaydı tek SQL komutunda yapılır; giriş/kayıt deneme sınırları da veritabanında ortak sayılır (`rate_hits`). Bir süreç işlem ortasında çökerse kilit en geç 60 saniyede düşer. SQLite dosyası ağ üzerinden birden fazla makineyle paylaşılmamalıdır; birden fazla makine gerekirse veritabanını PostgreSQL gibi bir sunucuya taşımak gerekir.

- `CUSTODY_MASTER_SEED` bütün üye adreslerinin anahtarıdır. Kaybolursa adreslerdeki paraya erişilemez,
  sızarsa çalınabilir. Sunucuya erişimi sıkı tutun, değeri şifreli bir yerde yedekleyin.
- Likidite kasasına sunucu da yönetici de dokunamaz; kasadan yalnızca satış yapan üyelere ödeme yapılır.
- Çekimler yalnızca yönetici onayıyla gönderilir. Gönderim sırasında talep "Gönderiliyor" durumuna geçer;
  aynı talep iki kez gönderilemez. Sunucu tam gönderim anında kapanırsa talep bu durumda kalır: işlem
  imzasını Solana gezgininde kontrol edip veritabanında elle düzeltin.
- Üyeler yalnızca **Solana ağında USDT** göndermeli; başka ağdan gönderilen para adrese ulaşmaz.

## Bu sürümde olmayanlar

- E-posta doğrulama, şifre sıfırlama, iki adımlı doğrulama (2FA), KYC
- Çekimlerde otomatik risk kontrolü (her çekim yönetici onayından geçer)

## Önemli uyarılar

- Üyelerin parası, anahtarı sizin sunucunuzda duran adreslerde durur. Yani bu, kullanıcı parasını
  sizin tuttuğunuz (emanetçi) bir platformdur; anahtarın güvenliği tamamen sizin sorumluluğunuzdadır.
- Gerçek kullanıcılara açmadan önce bağımsız bir güvenlik denetimi yaptırın.
- Kullanıcılardan para toplayan, alım-satım ve getiri hizmeti sunan platformlar Türkiye'de
  SPK'nın kripto varlık hizmet sağlayıcı düzenlemelerine ve MASAK yükümlülüklerine tabidir.
  Yayına almadan önce hukuki danışmanlık alın.

## Simülasyon modu (havuz)

`DEMO_MODE=true` ve `CHAIN_MODE=sim` ile site gerçek para ve blokzincir olmadan çalışır:

- **Havuz:** `SIM_SUPPLY` (varsayılan 1.000.000.000) tokenin yönetici payı dışında kalanı, `SIM_RESERVE_USDT` (varsayılan 8.500.000) USDT ile havuza konur. Fiyat = kasadaki USDT ÷ havuzdaki token (varsayılanla 8.500.000 ÷ 900.000.000 ≈ 0,00944).
- **Yönetici payı:** `SIM_ADMIN_SHARE_PCT` (varsayılan 10) toplam arzın yüzdesi yöneticinin token cüzdanında kalır. Yönetim → Üyeler ve stake sekmesinden bir üyeye ya da tüm üyelere (airdrop) gönderilir; yönetici bu tokenleri satabilir ya da stake edebilir. "Kendi tokenini kur" sihirbazında toplam arz, likidite ve yönetici payı seçilir. Alım-satımda token basılmaz ve yakılmaz: alımda havuzdan çıkar, satışta havuza döner; kasa × havuz sabit kalır. 500 USDT'lik işlem fiyatı yaklaşık %0,012, 10.000 USDT'lik işlem yaklaşık %0,24 oynatır.
- **Simüle alıcılar:** `SIM_BOTS` (`DEMO_MODE=true` iken varsayılan açık) arka planda 0,7–2,3 saniyede bir alıp satan üç hesap çalıştırır; tahta sürekli hareket eder. Token kurulunca grafik için son 7 günün işlemleri bir kez üretilir. Bu hesaplar yönetim panelinde üye listesinde, airdrop'ta, ücret gelirinde ve işlem sayılarında görünmez; yalnızca Yönetim → Simülasyon sekmesinde listelenir. Kapatmak için `SIM_BOTS=false`.
- **Ödüller (`SIM_REWARDS`):**
  - `mint` (varsayılan): stake ve davet ödülleri yeni basılır; arz yalnızca ödüllerle artar, vadesinden önce bitirilen stake'in cayma bedeli yakılır. Ödül basıldıkça havuz değişmez, ama ödül alanlar sattıkça fiyat düşer.
  - `reserve`: ödüller arzın içinden ayrılan depodan ödenir; `SIM_POOL_TOKENS` (ör. 900.000.000) havuza, kalanı depoya gider. Toplam arz hiç değişmez; depo bitince ödül çekilemez.
- **Yöneticinin hayali USDT cüzdanı:** `SIM_TREASURY_USDT` (varsayılan 1.000.000). Üyelere USDT buradan aktarılır, yatırma bildirimleri buradan onaylanır.
- **Kayıtlı USDT adresi:** Üye kayıt olurken USDT adresini girer; çekimler yalnızca bu adrese yapılır, yatırma bildirimleri bu adresten tanınır.

