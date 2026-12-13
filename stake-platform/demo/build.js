// Tarayıcıda çalışan tek dosyalık demo üretir: node demo/build.js  ->  demo/dist/stake-demo.html
// Önce: npm install (geliştirme bağımlılıkları dahil)
const fs = require("fs");
const path = require("path");
const esbuild = require("esbuild");
const here = (...p) => path.join(__dirname, ...p);
// İsteğe bağlı: erken alım sayfasını da üretmek için dönem tarihleri (ör. Vercel yayını).
const PRESALE = process.env.DEMO_PRESALE_START && process.env.DEMO_PRESALE_END
  ? { start: process.env.DEMO_PRESALE_START, end: process.env.DEMO_PRESALE_END } : null;

(async () => {
const backend = (await esbuild.build({
  entryPoints: [here("entry.js")], bundle: true, format: "iife", platform: "browser", target: "es2022",
  loader: { ".wasm": "binary" }, minify: true, write: false, inject: [here("shim/buffer-inject.js")],
  external: ["@solana/web3.js", "@solana/spl-token"], alias: { "node:sqlite": here("shim/sqlite.js"), crypto: here("shim/crypto.js"), express: here("shim/express.js"), fs: here("shim/node.js"), path: here("shim/node.js") },
  plugins: [{ name: "no-rpc", setup(b) { b.onResolve({ filter: /chain\/rpc$/ }, () => ({ path: here("shim/rpc.js") })); } }],
  define: { __dirname: '"/"', "process.env.NODE_ENV": '"production"', __DEMO_PRESALE__: JSON.stringify(PRESALE) },
})).outputFiles[0].text;

const esc = (s) => s.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");
const read = (p) => fs.readFileSync(p, "utf8");
const html = `<!doctype html>
<html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>MST Stake Demo</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:ital,wght@0,300..800;1,400&display=swap">
<style>${read(here("../public/style.css"))}${read(here("bar.css"))}</style></head><body>
<header class="topbar" id="topbar" hidden></header>
<main id="app" class="app"><p class="boot">Yükleniyor…</p></main>
<div class="toasts" id="toasts" aria-live="polite"></div>
<dialog id="dialog"></dialog>
<script>${esc(backend)}</script>
<script>${esc(read(here("../public/i18n.js")))}</script>
<script>${esc(read(here("../src/chain/curve.js")))}</script>
<script>${esc(read(here("../public/rain.js")))}</script>
<script>${esc(read(here("../public/chart.js")))}</script>
<script>${esc(read(here("../public/app.js")))}</script>
${read(here("bar.html"))}
</body></html>`;
fs.mkdirSync(here("dist"), { recursive: true });
fs.writeFileSync(here("dist/stake-demo.html"), html);
console.log("demo/dist/stake-demo.html", (html.length / 1024).toFixed(0) + " KB");

if (PRESALE) {
  // Statik yayın: ana demo index.html olur; erken alım sayfası sunucusuz, tek dosya olarak üretilir.
  fs.writeFileSync(here("dist/index.html"), html);
  const site = (process.env.SITE_URL || "").replace(/\/$/, "");
  let lp = read(here("../public/erken-alim.html")).replaceAll("{{SITE_URL}}", site);
  const swap = (a, b) => { if (!lp.includes(a)) throw new Error("erken-alim.html: " + a); lp = lp.replace(a, () => b); };
  swap('  <link rel="stylesheet" href="/style.css">\n  <link rel="stylesheet" href="/erken.css">',
    `<style>${read(here("../public/style.css"))}${read(here("../public/erken.css"))}</style>`);
  swap('  <script src="/i18n.js"></script>\n  <script src="/rain.js"></script>\n  <script src="/erken.js"></script>',
    `<script>window.__LP_CONFIG=${JSON.stringify({ presale: PRESALE, chain: { kind: "sim" } })};</script>\n` +
    ["i18n.js", "rain.js", "erken.js"].map((f) => `<script>${esc(read(here("../public/" + f)))}</script>`).join("\n"));
  fs.writeFileSync(here("dist/erken-alim.html"), lp);
  fs.copyFileSync(here("../public/og-erken.png"), here("dist/og-erken.png"));
  console.log("demo/dist/index.html, erken-alim.html, og-erken.png");
}
})();
