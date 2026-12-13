"use strict";
// Dil seçimi (Türkçe / İngilizce). Ana uygulama, erken alım sayfası ve demo bu dosyayı kullanır.
// Metinler kaynakta iki dilli yazılır: L("Türkçe", "English").
// Sunucu ve Solana programından gelen Türkçe hata mesajları tx() ile çevrilir.
(function () {
  const KEY = "lang";
  const read = () => {
    try {
      return localStorage.getItem(KEY);
    } catch {
      return null;
    }
  };
  const saved = read();
  const browser = (navigator.languages?.[0] || navigator.language || "tr").toLowerCase();
  const lang = saved === "tr" || saved === "en" ? saved : browser.startsWith("tr") ? "tr" : "en";
  document.documentElement.lang = lang;
  const en = lang === "en";

  // Sunucu / program hata mesajları: Türkçe metin -> İngilizce
  const ERR = {
    "Otomatik (Solana)": "Automatic (Solana)",
    "Ad soyad 2–60 karakter olmalı.": "Full name must be 2–60 characters.",
    "Beklenmeyen bir hata oluştu. Lütfen tekrar deneyin.": "Something went wrong. Please try again.",
    "Bu e-posta adresiyle kayıtlı bir hesap var.": "An account with this email already exists.",
    "Bu emir artık açık değil.": "This order is no longer open.",
    "Bu işlem hash'i daha önce bildirilmiş.": "This transaction hash has already been reported.",
    "Bu plan şu an kullanılamıyor.": "This plan isn't available right now.",
    "Bu sayfa için yetkiniz yok.": "You don't have access to this page.",
    "Bu stake kapatılmış.": "This stake is already closed.",
    "Bu talep zaten sonuçlandırılmış.": "This request has already been settled.",
    "Bulunamadı.": "Not found.",
    "Cüzdan adresi 0x ile başlayan 42 karakter olmalı.": "The wallet address must be 42 characters starting with 0x.",
    "Defterde karşı emir yok, piyasa emri gerçekleşmedi.": "No matching orders in the book; the market order didn't fill.",
    "E-posta (ya da kullanıcı adı) veya şifre hatalı.": "Wrong email (or username) or password.",
    "Emir bulunamadı.": "Order not found.",
    "Emir tipi 'limit' veya 'market' olmalı.": "Order type must be 'limit' or 'market'.",
    "Emir tutarı çok küçük.": "The order amount is too small.",
    "Emir yönü 'buy' veya 'sell' olmalı.": "Order side must be 'buy' or 'sell'.",
    "Erken çıkış cezası %0 ile %50 arasında olmalı.": "The early-exit fee must be between 0% and 50%.",
    "Fiyat sıfırdan büyük olmalı.": "Price must be greater than zero.",
    "Getiri oranı geçersiz.": "Invalid reward rate.",
    "Geçerli bir e-posta adresi girin.": "Enter a valid email address.",
    "Geçersiz JSON.": "Invalid JSON.",
    "Geçersiz istek.": "Invalid request.",
    "Geçersiz varlık.": "Invalid asset.",
    "Geçersiz çekim şekli.": "Invalid claim type.",
    "Gönderim işleminin hash'ini girin.": "Enter the hash of the payout transaction.",
    "İşlem imzası geçersiz (Solana işlem imzası girin).": "Invalid transaction signature (enter a Solana transaction signature).",
    "Geçerli bir Solana cüzdan adresi girin.": "Enter a valid Solana wallet address.",
    "Günlük getiri %0 ile %10 arasında olmalı (en fazla 2 ondalık).": "The daily reward must be between 0% and 10% (at most 2 decimals).",
    "Harcanacak USDT tutarını girin.": "Enter the USDT amount to spend.",
    "Kayıt bulunamadı.": "Record not found.",
    "Kilit süresi 0–1825 gün olmalı.": "The lock period must be 0–1825 days.",
    "Lütfen giriş yapın.": "Please log in.",
    "Miktar sıfırdan büyük olmalı.": "Amount must be greater than zero.",
    "Plan adı 2–40 karakter olmalı.": "Plan name must be 2–40 characters.",
    "Plan bulunamadı.": "Plan not found.",
    "Stake bulunamadı.": "Stake not found.",
    "Test USDT yalnızca demo modunda kullanılabilir.": "Test USDT is only available in demo mode.",
    "Tutar çok büyük.": "The amount is too large.",
    "Çekilecek ödül yok.": "There's no reward to claim.",
    "Ödül havuzu şu an boş. Lütfen daha sonra tekrar deneyin.": "The reward pool is empty right now. Please try again later.",
    "İşlem hash'i 0x ile başlayan 66 karakter olmalı.": "The transaction hash must be 66 characters starting with 0x.",
    "Şifre en az 8 karakter olmalı.": "The password must be at least 8 characters.",
    "Şifre en az bir harf ve bir rakam içermeli.": "The password must contain at least one letter and one number.",
    "Yönetici": "Admin",
    "Bir hata oluştu. Lütfen tekrar deneyin.": "Something went wrong. Please try again.",
    // Solana programı
    "Bu işlem için yetkiniz yok": "You're not allowed to do this",
    "Ücret en fazla %5 olabilir": "The fee can be at most 5%",
    "Plan ayarları geçersiz": "Invalid plan settings",
    "Token adı, sembolü veya adresi çok uzun": "Token name, symbol or URI is too long",
    "İlk likidite zaten eklendi": "Initial liquidity was already added",
    "Henüz likidite yok": "No liquidity yet",
    "Miktar sıfırdan büyük olmalı": "Amount must be greater than zero",
    "Fiyat kayması sınırı aşıldı": "Slippage limit exceeded",
    "Alım ve yeni stake geçici olarak durduruldu": "Buying and new stakes are paused for now",
    "Plan bulunamadı veya kapalı": "Plan not found or closed",
    "Plan için en az miktarın altında": "Below the plan's minimum amount",
    "Çekilecek ödül yok": "There's no reward to claim",
    "Arzın tamamı satılamaz": "The entire supply can't be sold",
    "Hesaplama taşması": "Calculation overflow",
    "Bakiye yetersiz": "Insufficient balance",
    "Cüzdanda işlem ücreti için SOL yok": "The wallet has no SOL for the network fee",
    "İşlem başarısız oldu": "The transaction failed",
    "Kendinizi davet edemezsiniz": "You can't invite yourself",
    "Bu üyenin referans ödülü zaten verildi": "This member's referral reward was already given",
    "Bu stake vade dolmadan bozdurulamaz": "This stake can't be ended before it matures",
    "Bu stake vade dolmadan bozdurulamaz.": "This stake can't be ended before it matures.",
    "Davet kodu bulunamadı. Kodu kontrol edin ya da boş bırakın.": "Invite code not found. Check the code or leave it empty.",
  };
  const FIELD = { Miktar: "Amount", Tutar: "Amount", Fiyat: "Price", "En az miktar": "Minimum amount", "Başlangıç fiyatı": "Start price", "Kademe miktarı": "Level size" };
  const PATTERNS = [
    [/^(.+) geçerli bir sayı olmalı\.$/, (m) => `${FIELD[m[1]] ?? m[1]} must be a valid number.`],
    [/^(.+) en fazla (\d+) ondalık basamak içerebilir\.$/, (m) => `${FIELD[m[1]] ?? m[1]} can have at most ${m[2]} decimals.`],
    [/^(.+) çok büyük\.$/, (m) => `${FIELD[m[1]] ?? m[1]} is too large.`],
    [/^Bu plan için en az (.+) stake etmelisiniz\.$/, (m) => `This plan needs at least ${m[1]}.`],
    [/^Çok fazla deneme yapıldı\. (\d+) dakika sonra tekrar deneyin\.$/, (m) => `Too many attempts. Try again in ${m[1]} minutes.`],
    [/^(\d+) gün$/, (m) => `${m[1]} days`],
  ];

  function tx(msg) {
    if (!en || typeof msg !== "string") return msg;
    if (ERR[msg]) return ERR[msg];
    for (const [re, f] of PATTERNS) {
      const m = msg.match(re);
      if (m) return f(m);
    }
    return msg;
  }

  function set(next) {
    try {
      localStorage.setItem(KEY, next);
    } catch {
      /* depolama kapalıysa seçim yalnızca adres parametresiyle taşınır */
    }
    location.reload();
  }

  // Dil düğmesi: diğer dili gösterir (TR iken "EN").
  function button(cls = "") {
    const other = en ? "tr" : "en";
    return `<button type="button" class="lang-btn ${cls}" data-lang="${other}" lang="${other}" aria-label="${en ? "Türkçe'ye geç" : "Switch to English"}" title="${en ? "Türkçe" : "English"}">${other.toUpperCase()}</button>`;
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-lang]");
    if (b) set(b.dataset.lang);
  });

  window.I18N = { lang, en, locale: en ? "en-US" : "tr-TR", tx, set, button };
  window.L = (tr, eng) => (en ? eng : tr);
})();
