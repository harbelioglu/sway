const test = require("node:test");
const assert = require("node:assert/strict");
const { startApp, client, registered } = require("./helpers");

test("kayıt, oturum, çıkış ve tekrar giriş", async (t) => {
  const app = await startApp();
  t.after(app.close);
  const c = client(app.base);

  assert.equal((await c.get("/api/me/account")).status, 401);
  const reg = await c.post("/api/auth/register", { email: "Ali@Test.dev", name: "Ali Veli", password: "Sifre12345", payoutAddress: "TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf" });
  assert.equal(reg.status, 200);
  assert.equal(reg.data.user.email, "ali@test.dev");
  assert.equal((await c.get("/api/auth/me")).data.user.name, "Ali Veli");

  await c.post("/api/auth/logout");
  assert.equal((await c.get("/api/auth/me")).data.user, null);

  const bad = await c.post("/api/auth/login", { email: "ali@test.dev", password: "yanlis12345" });
  assert.equal(bad.status, 401);
  const ok = await c.post("/api/auth/login", { email: "ALI@test.dev", password: "Sifre12345" });
  assert.equal(ok.status, 200);
});

test("kayıt doğrulaması ve aynı e-postayla ikinci kayıt", async (t) => {
  const app = await startApp();
  t.after(app.close);
  const c = client(app.base);
  assert.equal((await c.post("/api/auth/register", { email: "x", name: "Ad", password: "Sifre12345" })).status, 400);
  assert.equal((await c.post("/api/auth/register", { email: "a@b.dev", name: "Ad", password: "kisa" })).status, 400);
  assert.equal((await c.post("/api/auth/register", { email: "a@b.dev", name: "Ad", password: "sadeceharf" })).status, 400);
  await registered(app.base, "a@b.dev");
  assert.equal((await client(app.base).post("/api/auth/register", { email: "A@B.dev", name: "Ad", password: "Sifre12345", payoutAddress: "0x52908400098527886E0F7030069857D2E4169EE7" })).status, 409);
});

test("CSRF başlığı olmayan istek reddedilir, olmayan hesapla giriş yapılamaz", async (t) => {
  const app = await startApp();
  t.after(app.close);
  const res = await fetch(app.base + "/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "admin@test.dev", password: "AdminPass123" }),
  });
  assert.equal(res.status, 403);
  const sys = await client(app.base).post("/api/auth/login", { email: "yok@system.local", password: "x" });
  assert.equal(sys.status, 401);
});

test("çok fazla hatalı girişte geçici engel", async (t) => {
  const app = await startApp();
  t.after(app.close);
  await registered(app.base, "b@b.dev");
  const c = client(app.base);
  let last;
  for (let i = 0; i < 11; i++) last = await c.post("/api/auth/login", { email: "b@b.dev", password: "Yanlis1234" });
  assert.equal(last.status, 429);
});

test("normal kullanıcı yönetim API'sine erişemez", async (t) => {
  const app = await startApp();
  t.after(app.close);
  const u = await registered(app.base, "c@c.dev");
  assert.equal((await u.get("/api/admin/overview")).status, 403);
  assert.equal((await client(app.base).get("/api/admin/overview")).status, 401);
});

test("oturum süresi dolunca yeniden giriş gerekir", async (t) => {
  const app = await startApp({ sessionDays: 7 });
  t.after(app.close);
  const c = await registered(app.base, "s@s.dev");
  assert.equal((await c.get("/api/me/account")).status, 200);
  app.clock.t += 8 * 86400;
  assert.equal((await c.get("/api/me/account")).status, 401);
});
