import { build } from "esbuild";
import { readdirSync } from "node:fs";
const base = { bundle: true, platform: "node", target: "node22", external: ["electron"], logLevel: "warning" };
if (process.argv.includes("--test")) {
  const entryPoints = readdirSync("test").filter((f) => f.endsWith(".test.ts")).map((f) => `test/${f}`).concat("src/endpoint.ts");
  await build({ ...base, entryPoints, outdir: "dist/test", entryNames: "[name]", format: "esm", outExtension: { ".js": ".mjs" },
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" } });
} else {
  await build({ ...base, entryPoints: ["src/main.ts"], outfile: "dist/main.cjs", format: "cjs", minify: true });
  await build({ ...base, entryPoints: ["src/preload.ts"], outfile: "dist/preload.cjs", format: "cjs" });
}
