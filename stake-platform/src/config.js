const env = (k, d) => (process.env[k] !== undefined && process.env[k] !== "" ? process.env[k] : d);
const bool = (k, d) => ["1", "true", "yes"].includes(String(env(k, d)).toLowerCase());

const demoMode = bool("DEMO_MODE", false);

module.exports = {
  port: Number(env("PORT", 3000)),
  dbPath: env("DB_PATH", "data/stake.db"),
  demoMode,
  // Demo: token kurulum sihirbazıyla boş başla (white label denemesi)
  setupDemo: bool("SETUP_DEMO", false),
  // Simülasyon modunda arka planda alıp satan simüle alıcılar (tahta hareketli kalsın diye)
  simBots: bool("SIM_BOTS", demoMode),
  secureCookies: bool("SECURE_COOKIES", false),
  trustProxy: bool("TRUST_PROXY", false),
  sessionDays: Number(env("SESSION_DAYS", 7)),

  // Simülasyon (DEMO_MODE=true, CHAIN_MODE=sim): havuz ve yöneticinin hayali USDT hazinesi.
  // 1 milyar token 8.500.000 USDT ile havuzda: fiyat = kasa ÷ havuzdaki token = 0,0085 USDT.
  // Alım-satımda token basılmaz ve yakılmaz (havuzdan çıkar, havuza döner).
  // SIM_REWARDS=mint: stake ve davet ödülleri yeni basılır, arz yalnızca ödüllerle artar.
  // SIM_REWARDS=reserve: ödüller arzın içinden ayrılan depodan ödenir (SIM_POOL_TOKENS < SIM_SUPPLY olmalı).
  simMarket: {
    supply: env("SIM_SUPPLY", "1000000000"),
    // Toplam arzın yönetici cüzdanında kalan yüzdesi (airdrop, dağıtım vb. için); kalanı havuza girer
    adminSharePct: env("SIM_ADMIN_SHARE_PCT", "10"),
    poolTokens: env("SIM_POOL_TOKENS", String(Number(env("SIM_SUPPLY", "1000000000")) * ((env("SIM_REWARDS", "mint") === "reserve" ? 90 : 100) - Number(env("SIM_ADMIN_SHARE_PCT", "10"))) / 100)),
    reserve: env("SIM_RESERVE_USDT", "8500000"),
    rewards: env("SIM_REWARDS", "mint"),
  },
  simTreasury: env("SIM_TREASURY_USDT", "1000000"),
  // Üyeler kendi kendine test USDT alabilsin mi (kapalıyken USDT'yi yalnızca yönetici aktarır)
  memberFaucet: bool("MEMBER_FAUCET", false),

  token: {
    symbol: env("TOKEN_SYMBOL", "MST"),
    name: env("TOKEN_NAME", "My Stake Token"),
  },
  admin: { email: env("ADMIN_EMAIL", ""), password: env("ADMIN_PASSWORD", "") },

  // Alım-satım, stake ve çekimlerin yürüdüğü Solana programı.
  //   CHAIN_MODE=solana : gerçek program (SOLANA_RPC_URL + SOLANA_PROGRAM_ID + CUSTODY_MASTER_SEED gerekir)
  //   CHAIN_MODE=sim    : programın veritabanında çalışan taklidi; yalnızca DEMO_MODE=true ile (gerçek para yok)
  chain: {
    mode: env("CHAIN_MODE", demoMode ? "sim" : "solana"),
    rpcUrl: env("SOLANA_RPC_URL", "https://api.devnet.solana.com"),
    programId: env("SOLANA_PROGRAM_ID", ""),
    cluster: env("SOLANA_CLUSTER", "devnet"), // devnet | mainnet-beta | localnet (gezgin bağlantıları için)
    // Token kurulum sihirbazının kullanacağı USDT (ana ağda boşsa gerçek USDT)
    reserveMint: env("SOLANA_USDT_MINT", ""),
    // Sihirbaz olmadan kurulmuş eski bir token için (boşsa token sihirbazla kurulur)
    market: env("SOLANA_MARKET", ""),
  },
  // Üyelerin Solana adresleri bu gizli anahtardan türetilir (64 karakter hex). Kaybolursa adreslerdeki
  // paraya erişilemez, sızarsa çalınabilir: gizli tutun ve yedekleyin. (Eski adı: DEPOSIT_MASTER_SEED)
  custody: {
    masterSeed: env("CUSTODY_MASTER_SEED", env("DEPOSIT_MASTER_SEED", "")),
    // Alım-satımda en fazla kabul edilen fiyat kayması (100 = %1)
    slippageBps: Number(env("SLIPPAGE_BPS", 100)),
    minPayout: { USDT: env("MIN_PAYOUT_USDT", "5"), MST: env("MIN_PAYOUT_MST", "10") },
  },
  // Erken alım haftası (giriş sayfası: /erken-alim). Tarihler ISO biçiminde, ör. 2026-12-15T20:00:00+03:00
  presale: {
    start: env("PRESALE_START", ""),
    end: env("PRESALE_END", ""),
  },
  siteUrl: env("SITE_URL", ""), // paylaşım kartı (Twitter/X) için tam adres, ör. https://mst.ornek.com
};
