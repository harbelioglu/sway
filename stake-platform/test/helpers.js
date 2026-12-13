const { openDb } = require("../src/db");
const { seed } = require("../src/seed");
const { createApp } = require("../src/app");
const baseConfig = require("../src/config");
const custody = require("../src/custody");

async function startApp(overrides = {}) {
  const clock = { t: 1_800_000_000 };
  const config = {
    ...baseConfig,
    demoMode: true,
    sessionDays: 3650,
    admin: { email: "admin@test.dev", password: "AdminPass123" },
    chain: { ...baseConfig.chain, mode: "sim" },
    custody: { ...baseConfig.custody, masterSeed: "" },
    // Testler programın varsayılan piyasasıyla (100.000 MST, 9.900 USDT) çalışır
    simMarket: null,
    simTreasury: 0,
    memberFaucet: true,
    ...overrides,
  };
  const ctx = { db: openDb(":memory:"), config, now: () => clock.t };
  custody.init(ctx);
  seed(ctx, () => {});
  const server = createApp(ctx).listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { ctx, clock, base, close: () => new Promise((r) => server.close(r)) };
}

/** Çerezleri saklayan basit API istemcisi. */
function client(base) {
  let cookie = "";
  async function call(method, path, body) {
    const res = await fetch(base + path, {
      method,
      headers: { "Content-Type": "application/json", "X-Requested-With": "fetch", ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0].endsWith("=") ? "" : set.split(";")[0];
    const data = await res.json().catch(() => null);
    return { status: res.status, data };
  }
  return {
    get: (p) => call("GET", p),
    post: (p, b = {}) => call("POST", p, b),
    patch: (p, b = {}) => call("PATCH", p, b),
    del: (p) => call("DELETE", p),
    raw: call,
  };
}

/** E-postadan türetilen, her üyeye ayrı, Solana biçiminde örnek USDT adresi */
function testAddress(seed) {
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const h = require("crypto").createHash("sha256").update(String(seed)).digest();
  let s = "";
  for (let i = 0; i < 44; i++) s += A[(h[i % 32] + i) % 58];
  return s;
}

async function registered(base, email, name = "Test Kullanıcı", refCode) {
  const c = client(base);
  const r = await c.post("/api/auth/register", { email, name, password: "Sifre12345", refCode, payoutAddress: testAddress(email) });
  if (r.status !== 200) throw new Error(JSON.stringify(r.data));
  return c;
}

async function adminClient(base) {
  const c = client(base);
  const r = await c.post("/api/auth/login", { email: "admin@test.dev", password: "AdminPass123" });
  if (r.status !== 200) throw new Error(JSON.stringify(r.data));
  return c;
}

module.exports = { startApp, client, registered, adminClient, testAddress };
