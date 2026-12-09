# Stake Sitesi – Yol Haritası

Üyelik sistemli, kendi tokeninizin (TOKEN/USDT) alım-satım tahtası ve stake
ekranı olan tam bir platform. Kullanıcı bakiyeleri platformun veritabanında
tutulur (merkezi / emanetçi model, borsalardaki gibi).

## Mimari

- **Sunucu:** Node.js + Express, veritabanı SQLite (Node'un yerleşik `node:sqlite` modülü, ek kurulum yok)
- **Arayüz:** Tek sayfa uygulama, düz HTML/CSS/JS (derleme adımı yok)
- **Para birimleri:** Tüm tutarlar 6 ondalıklı tam sayı olarak saklanır (kayan nokta hatası yok)
- **Defter (ledger):** Her bakiye hareketi kayıt altına alınır, toplamlar her an denetlenebilir

## Adımlar

| # | Adım | İçerik |
|---|------|--------|
| 1 | Temel | Proje iskeleti, veritabanı şeması, para birimi yardımcıları |
| 2 | Üyelik | Kayıt, giriş, çıkış, oturum çerezi, şifre hash'leme, deneme sınırı |
| 3 | Cüzdan | Bakiyeler, defter, yatırma talebi, çekme talebi, (demo) test USDT |
| 4 | Alım-satım tahtası | Limit ve piyasa emirleri, eşleştirme motoru, emir defteri, işlem ücretleri, fiyat grafiği |
| 5 | Stake | Esnek ve kilitli planlar, saniye bazlı ödül, ödül çekme (token / USDT), ödülü stake'e ekleme, erken çıkış cezası |
| 6 | Yönetim paneli | Yatırma/çekme onayı, ödül havuzu, plan yönetimi, kullanıcılar, defter denetimi |
| 7 | Arayüz | Giriş/kayıt, Piyasa, Stake, Cüzdan, Yönetim ekranları |
| 8 | Test ve doküman | Otomatik testler, kurulum ve yayına alma rehberi |

## Sonraki aşamalar (bu sürümde yok)

- Blokzincirden otomatik yatırma algılama (şimdilik yönetici tx hash'i kontrol edip onaylıyor)
- Otomatik çekim gönderimi (şimdilik yönetici gönderip tx hash'i giriyor)
- E-posta doğrulama, şifre sıfırlama, iki adımlı doğrulama (2FA), KYC
