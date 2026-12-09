const env = (k, d) => (process.env[k] !== undefined && process.env[k] !== "" ? process.env[k] : d);
const bool = (k, d) => ["1", "true", "yes"].includes(String(env(k, d)).toLowerCase());

module.exports = {
  port: Number(env("PORT", 3000)),
  dbPath: env("DB_PATH", "data/stake.db"),
  demoMode: bool("DEMO_MODE", false),
  secureCookies: bool("SECURE_COOKIES", false),
  trustProxy: bool("TRUST_PROXY", false),
  sessionDays: Number(env("SESSION_DAYS", 7)),

  token: {
    symbol: env("TOKEN_SYMBOL", "MST"),
    name: env("TOKEN_NAME", "My Stake Token"),
    supply: env("TOKEN_SUPPLY", "100000000"),
  },
  admin: { email: env("ADMIN_EMAIL", ""), password: env("ADMIN_PASSWORD", "") },
  rewardPoolInitial: env("REWARD_POOL_INITIAL", "10000000"),

  fees: {
    makerBps: Number(env("MAKER_FEE_BPS", 10)), // %0,10
    takerBps: Number(env("TAKER_FEE_BPS", 20)), // %0,20
    withdraw: { USDT: env("WITHDRAW_FEE_USDT", "1"), TOKEN: env("WITHDRAW_FEE_TOKEN", "10") },
  },
  minOrderQty: env("MIN_ORDER_QTY", "0.01"),
  // Piyasa yapıcı (tahtayı son fiyatın etrafında kademeli emirlerle dolu tutar)
  marketMaker: {
    enabled: bool("MM_ENABLED", false),
    email: env("MM_EMAIL", ""), // boşsa yönetici hesabı
    startPrice: env("MM_START_PRICE", "0.1"), // henüz işlem yokken referans fiyat
    levels: Number(env("MM_LEVELS", 8)),
    spreadBps: Number(env("MM_SPREAD_BPS", 60)), // alış-satış arası toplam fark (60 = %0,6)
    stepBps: Number(env("MM_STEP_BPS", 40)), // kademeler arası fark
    levelQty: env("MM_LEVEL_QTY", "5000"),
    sizeGrowth: Number(env("MM_SIZE_GROWTH", 0.35)), // uzak kademelerde miktar artışı
    intervalSec: Number(env("MM_INTERVAL_SEC", 5)),
  },
  // Solana programı (zincir üstü alım/satım ve stake). Program adresi boşsa "Zincir" ekranı gizlenir.
  chain: {
    rpcUrl: env("SOLANA_RPC_URL", "https://api.devnet.solana.com"),
    programId: env("SOLANA_PROGRAM_ID", ""),
    cluster: env("SOLANA_CLUSTER", "devnet"), // devnet | mainnet-beta | localnet (yalnızca bilgi ve gezgin bağlantıları için)
  },
  // Erken alım haftası (giriş sayfası: /erken-alim). Tarihler ISO biçiminde, ör. 2026-12-15T20:00:00+03:00
  presale: {
    start: env("PRESALE_START", ""),
    end: env("PRESALE_END", ""),
  },
  siteUrl: env("SITE_URL", ""), // paylaşım kartı (Twitter/X) için tam adres, ör. https://mst.ornek.com
  // Otomatik yatırma (Solana): her kullanıcıya ayrı USDT yatırma adresi. Ayrıntılar README'de.
  deposit: {
    mode: env("DEPOSIT_MODE", "manual"), // manual | solana
    masterSeed: env("DEPOSIT_MASTER_SEED", ""), // 64 karakter hex, gizli tutun
    usdtMint: env("DEPOSIT_USDT_MINT", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"), // Solana ana ağ USDT
    treasury: env("DEPOSIT_TREASURY", ""), // paranın toplanacağı ana cüzdan adresi (anahtarı sunucuda olmaz)
    minUsdt: env("DEPOSIT_MIN_USDT", "1"),
    pollSec: Number(env("DEPOSIT_POLL_SEC", 15)),
  },
  depositAddress: env("DEPOSIT_ADDRESS", ""),
  depositNetwork: env("DEPOSIT_NETWORK", "BNB Smart Chain (BEP20)"),
};
