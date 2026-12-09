// Tarayıcı paketini üretir: ../public/chain.js
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
const here = (p) => fileURLToPath(new URL(p, import.meta.url));
await build({
  entryPoints: [here("./web.js")],
  outfile: here("../../public/chain.js"),
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2022",
  minify: true,
  inject: [here("./buffer-inject.js")],
  define: { "process.env.NODE_ENV": '"production"', global: "globalThis" },
  legalComments: "none",
  logLevel: "warning",
});
console.log("public/chain.js hazır");

// Sunucu paketi: ../src/chain/mst-client.cjs (sitenin sunucusu üyeler adına programla bunun üzerinden konuşur)
await build({
  entryPoints: [here("./client.js")],
  outfile: here("../../src/chain/mst-client.cjs"),
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "node22",
  minify: true,
  external: ["@solana/web3.js", "@solana/spl-token"],
  legalComments: "none",
  logLevel: "warning",
});
console.log("src/chain/mst-client.cjs hazır");
