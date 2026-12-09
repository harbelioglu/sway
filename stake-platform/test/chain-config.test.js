const test = require("node:test");
const assert = require("node:assert");
const { startApp } = require("./helpers");

test("program adresi yoksa zincir ekranı kapalı, CSP yalnızca kendi sunucusuna izin verir", async () => {
  const app = await startApp({ chain: { rpcUrl: "https://api.devnet.solana.com", programId: "", cluster: "devnet" } });
  try {
    const res = await fetch(app.base + "/api/config");
    assert.strictEqual((await res.json()).chain, null);
    assert.match(res.headers.get("content-security-policy"), /connect-src 'self';/);
  } finally {
    await app.close();
  }
});

test("program adresi verilince ayarlar açılır ve CSP RPC sunucusuna izin verir", async () => {
  const chain = { rpcUrl: "http://127.0.0.1:8899", programId: "5TET1mcBVV1FWr1S78iH74t3bg3MMNmtYTggp9Dyu32W", cluster: "localnet" };
  const app = await startApp({ chain });
  try {
    const res = await fetch(app.base + "/api/config");
    assert.deepStrictEqual((await res.json()).chain, chain);
    const csp = res.headers.get("content-security-policy");
    assert.match(csp, /connect-src 'self' http:\/\/127\.0\.0\.1:8899 ws:\/\/127\.0\.0\.1:8900;/);
  } finally {
    await app.close();
  }
});

test("https RPC için wss aynı adrese izin verilir", async () => {
  const app = await startApp({ chain: { rpcUrl: "https://api.devnet.solana.com", programId: "X", cluster: "devnet" } });
  try {
    const csp = (await fetch(app.base + "/")).headers.get("content-security-policy");
    assert.match(csp, /connect-src 'self' https:\/\/api\.devnet\.solana\.com wss:\/\/api\.devnet\.solana\.com;/);
  } finally {
    await app.close();
  }
});
