// Aynı veritabanını kullanan iki sunucu süreci: bir üye iki sürece aynı anda tüm bakiyesi kadar
// çekim talebi gönderse bile yalnızca bir talep kabul edilmeli (veritabanı kilidi).
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function startServer(port, db) {
  const p = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "src/server.js"], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: String(port), DB_PATH: db, DEMO_MODE: "true", CHAIN_MODE: "sim", SIM_LATENCY_MS: "250", ADMIN_EMAIL: "admin@test.dev", ADMIN_PASSWORD: "Admin12345", MEMBER_FAUCET: "true" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return new Promise((ok, fail) => {
    p.stdout.on("data", (d) => String(d).includes("çalışıyor") && ok(p));
    p.on("exit", (c) => fail(new Error(`sunucu kapandı: ${c}`)));
  });
}

test("iki sunucu süreci: aynı bakiyeyle birden fazla çekim talebi kabul edilmez", { timeout: 60_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mst-mp-"));
  const db = path.join(dir, "db.sqlite");
  const port = 20000 + Math.floor(Math.random() * 20000);
  const s1 = await startServer(port, db);
  const s2 = await startServer(port + 1, db);
  t.after(() => { s1.kill(); s2.kill(); fs.rmSync(dir, { recursive: true, force: true }); });

  let cookie = "";
  const call = async (p, method, url, body) => {
    const r = await fetch(`http://localhost:${p}${url}`, { method, headers: { "Content-Type": "application/json", "X-Requested-With": "fetch", cookie }, body: body && JSON.stringify(body) });
    const sc = r.headers.get("set-cookie"); if (sc) cookie = sc.split(";")[0];
    return { status: r.status, data: await r.json() };
  };
  await call(port, "POST", "/api/auth/register", { name: "Çoklu Süreç", email: "mp@test.dev", password: "Sifre12345", payoutAddress: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin" });
  await call(port, "POST", "/api/wallet/faucet");
  for (let round = 0; round < 3; round++) {
    const rs = await Promise.all(Array.from({ length: 10 }, (_, i) =>
      call(port + (i % 2), "POST", "/api/payouts", { asset: "USDT", amount: "1000", address: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin" })));
    const ok = rs.filter((r) => r.status === 200);
    assert.equal(ok.length, 1, `tur ${round + 1}: ${ok.length} talep kabul edildi`);
    await call(port, "DELETE", `/api/payouts/${ok[0].data.id}`);
  }
});
